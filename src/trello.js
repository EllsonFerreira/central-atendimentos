// Cliente da API REST do Trello (funciona no plano gratuito).
// Credenciais: TRELLO_KEY/TRELLO_TOKEN no ambiente ou salvas pela tela de Configurações.
const db = require('./db');
const { STATUSES, PRIORITIES, TECH_LABEL_COLORS } = require('./constants');

const BASE = 'https://api.trello.com/1';
const memberCache = new Map();

async function credentials() {
  return {
    key: process.env.TRELLO_KEY || (await db.getSetting('trello_key')),
    token: process.env.TRELLO_TOKEN || (await db.getSetting('trello_token')),
  };
}

async function api(method, path, body) {
  const { key, token } = await credentials();
  if (!key || !token) throw new Error('Trello não configurado (chave/token ausentes).');
  const headers = {
    Authorization: `OAuth oauth_consumer_key="${key}", oauth_token="${token}"`,
    Accept: 'application/json',
  };
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(BASE + path, { method, headers, body: payload });
  const text = await res.text();
  if (!res.ok) throw new Error(`Trello ${method} ${path.split('?')[0]} → ${res.status}: ${text.slice(0, 200)}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function boardId() {
  return db.getSetting('trello_board_id');
}

// Pronto para uso = credenciais + quadro configurado.
async function isReady() {
  const { key, token } = await credentials();
  return !!(key && token && (await boardId()));
}

const normalize = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

// Cria o quadro (ou adota um existente) com as listas de status e etiquetas de prioridade.
async function setupBoard({ name, existingBoardId }) {
  const board = existingBoardId
    ? await api('GET', `/boards/${encodeURIComponent(existingBoardId)}?fields=name,url`)
    : await api('POST', '/boards/', { name, defaultLists: false, defaultLabels: false, prefs_permissionLevel: 'private' });

  const lists = await api('GET', `/boards/${board.id}/lists?filter=open`);
  for (const s of STATUSES) {
    let list = lists.find((l) => normalize(l.name) === normalize(s.trello));
    if (!list) list = await api('POST', '/lists', { name: s.trello, idBoard: board.id, pos: 'bottom' });
    await db.setSetting(`trello_list_${s.key}`, list.id);
  }

  const labels = await api('GET', `/boards/${board.id}/labels`);
  for (const p of PRIORITIES) {
    const name = `Prioridade ${p.label}`;
    let label = labels.find((l) => normalize(l.name) === normalize(name));
    if (!label) label = await api('POST', '/labels', { name, color: p.trelloColor, idBoard: board.id });
    await db.setSetting(`trello_label_${p.key}`, label.id);
  }

  await db.setSetting('trello_board_id', board.id);
  await db.setSetting('trello_board_url', board.url || `https://trello.com/b/${board.id}`);
  return { id: board.id, url: board.url, name: board.name };
}

async function listIdFor(status) {
  return db.getSetting(`trello_list_${status}`);
}

async function labelIdFor(priority) {
  return db.getSetting(`trello_label_${priority}`);
}

// Etiqueta "Técnico: <nome>" do responsável; criada no quadro na primeira vez.
async function techLabelId(user) {
  if (!user || !user.name) return null;
  const board = await boardId();
  const name = `Técnico: ${user.name}`;
  const labels = await api('GET', `/boards/${board}/labels?fields=name`);
  const found = labels.find((l) => normalize(l.name) === normalize(name));
  if (found) return found.id;
  const color = TECH_LABEL_COLORS[(Number(user.id) - 1) % TECH_LABEL_COLORS.length];
  return (await api('POST', '/labels', { name, color, idBoard: board })).id;
}

// Etiquetas do card: prioridade + técnico responsável.
async function cardLabels({ priority, assignee }) {
  return [await labelIdFor(priority), await techLabelId(assignee)].filter(Boolean);
}

async function createCard({ status, priority, assignee, name, desc }) {
  const idList = await listIdFor(status);
  if (!idList) throw new Error(`Lista do Trello para o status "${status}" não configurada.`);
  return api('POST', '/cards', { idList, name, desc, idLabels: await cardLabels({ priority, assignee }), pos: 'top' });
}

// `labels` = { priority, assignee } recalcula as etiquetas do card.
async function updateCard(cardId, { status, labels, name, desc }) {
  const body = {};
  if (name) body.name = name;
  if (desc) body.desc = desc;
  if (status) body.idList = await listIdFor(status);
  if (labels) body.idLabels = await cardLabels(labels);
  return api('PUT', `/cards/${cardId}`, body);
}

async function addComment(cardId, text) {
  return api('POST', `/cards/${cardId}/actions/comments`, { text: text.slice(0, 16000) });
}

async function uploadAttachment(cardId, { filename, mime, data }) {
  const fd = new FormData();
  fd.append('file', new Blob([data], { type: mime }), filename);
  fd.append('name', filename);
  fd.append('mimeType', mime);
  return api('POST', `/cards/${cardId}/attachments`, fd);
}

async function memberId(username) {
  const u = String(username).replace(/^@/, '').trim();
  if (memberCache.has(u)) return memberCache.get(u);
  const m = await api('GET', `/members/${encodeURIComponent(u)}?fields=id,username`);
  memberCache.set(u, m.id);
  return m.id;
}

// Adiciona a pessoa ao card (acompanhamento) somente se ela já for membro do quadro.
// Ninguém é convidado automaticamente: o plano grátis do Trello aceita só 10 colaboradores.
async function addMemberToCard(cardId, username) {
  let id;
  try {
    id = await memberId(username);
  } catch {
    console.warn(`[trello] usuário "${username}" não encontrado; ignorado.`);
    return false;
  }
  const members = await api('GET', `/boards/${await boardId()}/members?fields=id`);
  if (!members.some((m) => m.id === id)) return false;
  const card = await api('GET', `/cards/${cardId}?fields=idMembers`);
  if (!card.idMembers.includes(id)) await api('POST', `/cards/${cardId}/idMembers`, { value: id });
  return true;
}

// Baixa o conteúdo de um anexo do card (a URL de download exige autenticação).
async function downloadAttachment(cardId, attachmentId) {
  const att = await api('GET', `/cards/${cardId}/attachments/${attachmentId}?fields=url`);
  const { key, token } = await credentials();
  const res = await fetch(att.url, { headers: { Authorization: `OAuth oauth_consumer_key="${key}", oauth_token="${token}"` } });
  if (!res.ok) throw new Error(`Trello download → ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function removeMemberFromCard(cardId, username) {
  const id = await memberId(username);
  const card = await api('GET', `/cards/${cardId}?fields=idMembers`);
  if (card.idMembers.includes(id)) await api('DELETE', `/cards/${cardId}/idMembers/${id}`);
}

// Retorna { cardId: status } de acordo com a lista em que cada card está no Trello.
async function cardStatuses() {
  const board = await boardId();
  const listToStatus = {};
  for (const s of STATUSES) {
    const id = await listIdFor(s.key);
    if (id) listToStatus[id] = s.key;
  }
  const cards = await api('GET', `/boards/${board}/cards?fields=idList`);
  const result = {};
  for (const c of cards) if (listToStatus[c.idList]) result[c.id] = listToStatus[c.idList];
  return result;
}

const whoAmI = () => api('GET', '/members/me?fields=username,fullName');

module.exports = {
  credentials,
  whoAmI,
  isReady,
  setupBoard,
  createCard,
  updateCard,
  addComment,
  uploadAttachment,
  downloadAttachment,
  addMemberToCard,
  removeMemberFromCard,
  cardStatuses,
  memberId,
};
