// Cliente da API REST do Trello (funciona no plano gratuito).
// Credenciais: TRELLO_KEY/TRELLO_TOKEN no ambiente ou salvas pela tela de Configurações.
const db = require('./db');
const { STATUSES, PRIORITIES, TECH_LABEL_COLORS, LEGACY_TRELLO_NAMES } = require('./constants');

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
  // Trello limita ~100 chamadas/10 s por token: em 429 espera e tenta de novo (até 5 vezes).
  let res;
  for (let attempt = 1; ; attempt++) {
    res = await fetch(BASE + path, { method, headers, body: payload });
    if (res.status !== 429 || attempt >= 5) break;
    const wait = Number(res.headers && res.headers.get && res.headers.get('retry-after')) * 1000 || 1500 * attempt;
    await new Promise((r) => setTimeout(r, wait));
  }
  const text = await res.text();
  if (!res.ok) throw new Error(`Trello ${method} ${path.split('?')[0]} → ${res.status}: ${text.slice(0, 200)}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// Cada setor tem seu quadro. As chaves do 1º setor não têm sufixo (compatível com a versão sem setores).
const sk = (base, sid) => (Number(sid || 1) === 1 ? base : `${base}@${sid}`);

async function boardId(sid) {
  return db.getSetting(sk('trello_board_id', sid));
}

async function hasCredentials() {
  const { key, token } = await credentials();
  return !!(key && token);
}

// Pronto para uso = credenciais + quadro do setor configurado.
async function isReady(sid) {
  return (await hasCredentials()) && !!(await boardId(sid));
}

const normalize = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

// Cria o quadro do setor (ou adota um existente) com as listas de status e etiquetas de prioridade.
async function setupBoard({ name, existingBoardId, sid }) {
  const board = existingBoardId
    ? await api('GET', `/boards/${encodeURIComponent(existingBoardId)}?fields=name,url`)
    : await api('POST', '/boards/', { name, defaultLists: false, defaultLabels: false, prefs_permissionLevel: 'private' });

  const lists = await api('GET', `/boards/${board.id}/lists?filter=open`);
  for (const s of STATUSES) {
    let list = lists.find((l) => normalize(l.name) === normalize(s.trello));
    if (!list) list = await api('POST', '/lists', { name: s.trello, idBoard: board.id, pos: 'bottom' });
    await db.setSetting(sk(`trello_list_${s.key}`, sid), list.id);
  }

  const labels = await api('GET', `/boards/${board.id}/labels`);
  for (const p of PRIORITIES) {
    const name = `Prioridade ${p.label}`;
    let label = labels.find((l) => normalize(l.name) === normalize(name));
    if (!label) label = await api('POST', '/labels', { name, color: p.trelloColor, idBoard: board.id });
    await db.setSetting(sk(`trello_label_${p.key}`, sid), label.id);
  }

  await db.setSetting(sk('trello_board_id', sid), board.id);
  await db.setSetting(sk('trello_board_url', sid), board.url || `https://trello.com/b/${board.id}`);
  return { id: board.id, url: board.url, name: board.name };
}

// Garante uma lista para cada status (ex.: status novo adicionado depois). Não mexe nas já ligadas;
// adota uma lista aberta com o mesmo nome ou cria no fim do quadro.
async function ensureLists(sid) {
  const board = await boardId(sid);
  if (!board || !(await hasCredentials())) return [];
  const missing = [];
  for (const s of STATUSES) if (!(await listIdFor(s.key, sid))) missing.push(s);
  if (!missing.length) return [];
  const lists = await api('GET', `/boards/${board}/lists?filter=open`);
  const created = [];
  for (const s of missing) {
    let list = lists.find((l) => normalize(l.name) === normalize(s.trello));
    if (!list) {
      list = await api('POST', '/lists', { name: s.trello, idBoard: board, pos: 'bottom' });
      created.push(s.trello);
    }
    await db.setSetting(sk(`trello_list_${s.key}`, sid), list.id);
  }
  return created;
}

// Renomeia no Trello as listas ligadas que ainda estão com um nome antigo do status.
async function renameLegacyLists(sid) {
  const board = await boardId(sid);
  if (!board || !(await hasCredentials())) return [];
  const lists = await api('GET', `/boards/${board}/lists?filter=open`);
  const renamed = [];
  for (const s of STATUSES) {
    const old = (LEGACY_TRELLO_NAMES[s.key] || []).map(normalize);
    const id = await listIdFor(s.key, sid);
    const list = lists.find((l) => l.id === id);
    if (list && old.includes(normalize(list.name))) {
      await api('PUT', `/lists/${list.id}`, { name: s.trello });
      renamed.push(`${list.name} → ${s.trello}`);
    }
  }
  return renamed;
}

// Situação do quadro de um setor (tela de Configurações).
async function boardInfo(sid) {
  const lists = {};
  for (const s of STATUSES) lists[s.key] = await db.getSetting(sk(`trello_list_${s.key}`, sid));
  return { boardId: await boardId(sid), boardUrl: await db.getSetting(sk('trello_board_url', sid)), lists };
}

async function listIdFor(status, sid) {
  return db.getSetting(sk(`trello_list_${status}`, sid));
}

async function labelIdFor(priority, sid) {
  return db.getSetting(sk(`trello_label_${priority}`, sid));
}

// Etiqueta "Técnico: <nome>" do responsável; criada no quadro do setor na primeira vez.
async function techLabelId(user, sid) {
  if (!user || !user.name) return null;
  const board = await boardId(sid);
  const name = `Técnico: ${user.name}`;
  const labels = await api('GET', `/boards/${board}/labels?fields=name`);
  const found = labels.find((l) => normalize(l.name) === normalize(name));
  if (found) return found.id;
  const color = TECH_LABEL_COLORS[(Number(user.id) - 1) % TECH_LABEL_COLORS.length];
  return (await api('POST', '/labels', { name, color, idBoard: board })).id;
}

// Etiqueta "Revenda" (atendimento de revenda); criada no quadro do setor na primeira vez.
async function revendaLabelId(sid) {
  const key = sk('trello_label_revenda', sid);
  const saved = await db.getSetting(key);
  if (saved) return saved;
  const board = await boardId(sid);
  const labels = await api('GET', `/boards/${board}/labels?fields=name`);
  const found = labels.find((l) => normalize(l.name) === 'revenda');
  const id = found ? found.id : (await api('POST', '/labels', { name: 'Revenda', color: 'black', idBoard: board })).id;
  await db.setSetting(key, id);
  return id;
}

// Etiquetas do card: prioridade + técnico responsável (+ "Revenda" quando for atendimento de revenda).
async function cardLabels({ priority, assignee, revenda }, sid) {
  return [await labelIdFor(priority, sid), await techLabelId(assignee, sid), revenda ? await revendaLabelId(sid) : null].filter(Boolean);
}

async function createCard({ status, priority, assignee, revenda, name, desc, sid }) {
  const idList = await listIdFor(status, sid);
  if (!idList) throw new Error(`Lista do Trello para o status "${status}" não configurada neste setor.`);
  return api('POST', '/cards', { idList, name, desc, idLabels: await cardLabels({ priority, assignee, revenda }, sid), pos: 'top' });
}

// `labels` = { priority, assignee } recalcula as etiquetas do card.
async function updateCard(cardId, { status, labels, name, desc, sid }) {
  const body = {};
  if (name) body.name = name;
  if (desc) body.desc = desc;
  if (status) body.idList = await listIdFor(status, sid);
  if (labels) body.idLabels = await cardLabels(labels, sid);
  return api('PUT', `/cards/${cardId}`, body);
}

// Transferência de setor: o card vai para a lista equivalente no quadro do outro setor.
async function moveCardToSector(cardId, { status, labels, sid }) {
  const idBoard = await boardId(sid);
  const idList = await listIdFor(status, sid);
  if (!idBoard || !idList) throw new Error('O quadro do Trello do setor de destino não está configurado.');
  return api('PUT', `/cards/${cardId}`, { idBoard, idList, idLabels: await cardLabels(labels, sid) });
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

// Anexo do tipo link (ex.: vídeo no OneDrive): aparece nos anexos do card como link.
async function attachUrl(cardId, { url, filename }) {
  const fd = new FormData();
  fd.append('url', url);
  fd.append('name', filename);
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
async function addMemberToCard(cardId, username, sid) {
  let id;
  try {
    id = await memberId(username);
  } catch {
    console.warn(`[trello] usuário "${username}" não encontrado; ignorado.`);
    return false;
  }
  const members = await api('GET', `/boards/${await boardId(sid)}/members?fields=id`);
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
async function cardStatuses(sid) {
  const board = await boardId(sid);
  const listToStatus = {};
  for (const s of STATUSES) {
    const id = await listIdFor(s.key, sid);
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
  hasCredentials,
  setupBoard,
  ensureLists,
  renameLegacyLists,
  boardInfo,
  createCard,
  updateCard,
  moveCardToSector,
  addComment,
  uploadAttachment,
  attachUrl,
  downloadAttachment,
  addMemberToCard,
  removeMemberFromCard,
  cardStatuses,
  memberId,
};
