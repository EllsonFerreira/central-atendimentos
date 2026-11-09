// Regras de negócio dos tickets + espelhamento no Trello.
const db = require('./db');
const trello = require('./trello');
const catalog = require('./catalog');
const { STATUSES, statusByKey, priorityByKey, isClosed, sessionRule, REVENDA_INFO, REVENDA_RESOLUCAO } = require('./constants');
const mailer = require('./mailer');
const RichText = require('../public/richtext');

const TZ = process.env.APP_TZ || 'America/Sao_Paulo';
const now = () => new Date().toISOString();
const fmtDate = (iso) => new Date(iso).toLocaleString('pt-BR', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' });
const fail = (status, message) => Object.assign(new Error(message), { status });

// Número AAAAMMDD + NNNN sequencial do dia (fuso America/Sao_Paulo). Atômico via UPSERT.
async function nextTicketNumber() {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date())
    .replace(/-/g, '');
  const row = await db.one(
    `INSERT INTO ticket_counters (day, seq) VALUES (?, 1)
     ON CONFLICT (day) DO UPDATE SET seq = ticket_counters.seq + 1
     RETURNING seq`,
    [day]
  );
  return day + String(row.seq).padStart(4, '0');
}

// ---------- reserva do número ao abrir a tela de novo ticket ----------
// O número sai do contador na hora (atômico), fica preso a quem abriu a tela e é usado ao salvar.
// Se a abertura for cancelada, a reserva é descartada e o número simplesmente não é reutilizado.
const RESERVATION_HOURS = 24;

async function reserveTicketNumber(user) {
  const limit = new Date(Date.now() - RESERVATION_HOURS * 3600000).toISOString();
  await db.all('DELETE FROM ticket_reservations WHERE created_at < ?', [limit]);
  const number = await nextTicketNumber();
  await db.all('INSERT INTO ticket_reservations (number, user_id, created_at) VALUES (?, ?, ?)', [number, user.id, now()]);
  return number;
}

async function releaseTicketNumber(number, user) {
  await db.all('DELETE FROM ticket_reservations WHERE number = ? AND user_id = ?', [String(number || ''), user.id]);
}

// Consome a reserva do usuário (se ainda válida); senão, gera o próximo número.
async function takeTicketNumber(reserved, user) {
  if (reserved) {
    const limit = new Date(Date.now() - RESERVATION_HOURS * 3600000).toISOString();
    const row = await db.one('DELETE FROM ticket_reservations WHERE number = ? AND user_id = ? AND created_at >= ? RETURNING number', [
      String(reserved),
      user.id,
      limit,
    ]);
    if (row) return row.number;
  }
  return nextTicketNumber();
}

async function getTicket(number) {
  const t = await db.one(
    `SELECT t.*, c.nome_fantasia, c.razao_social, c.cnpj, c.contato AS client_contato, c.telefone AS client_telefone,
            c.email AS client_email, a.name AS assignee_name, a.trello_username AS assignee_trello, u.name AS created_by_name,
            s.name AS sector_name
       FROM tickets t
       JOIN clients c ON c.id = t.client_id
       LEFT JOIN users a ON a.id = t.assignee_id
       LEFT JOIN users u ON u.id = t.created_by
       LEFT JOIN sectors s ON s.id = t.sector_id
      WHERE t.number = ?`,
    [number]
  );
  if (!t) return null;
  t.followers = await db.all(
    `SELECT u.id, u.name, u.trello_username FROM ticket_followers f JOIN users u ON u.id = f.user_id
      WHERE f.ticket_id = ? ORDER BY u.name`,
    [t.id]
  );
  t.actions = await db.all(
    `SELECT a.id, a.type, a.internal, a.body, a.created_at, a.user_id, u.name AS user_name
       FROM ticket_actions a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.ticket_id = ? ORDER BY a.id`,
    [t.id]
  );
  t.attachments = await db.all(
    'SELECT id, action_id, filename, mime, size, url, trello_attachment_id, created_at FROM attachments WHERE ticket_id = ? ORDER BY id',
    [t.id]
  );
  return t;
}

const cardName = (t) => `[${t.number}] ${t.nome_fantasia} — ${t.title}`;
const assigneeOf = (t) => (t.assignee_id ? { id: t.assignee_id, name: t.assignee_name } : null);
// Etiquetas do card no Trello: prioridade, técnico e "Revenda".
const labelsOf = (t) => ({ priority: t.priority, assignee: assigneeOf(t), revenda: !!Number(t.is_revenda) });

function cardDesc(t) {
  const lines = [
    `**Ticket:** ${t.number}`,
    Number(t.is_revenda) ? `**🔁 Atendimento de revenda**${t.end_client ? `  |  **Cliente final:** ${t.end_client}` : ''}` : null,
    `**Cliente (nome fantasia):** ${t.nome_fantasia}`,
    t.razao_social || t.cnpj ? `**Razão social / CNPJ:** ${t.razao_social || '-'} / ${t.cnpj || '-'}` : null,
    `**Solicitante:** ${t.requester_name || '-'}${t.requester_contact ? ` (${t.requester_contact})` : ''}`,
    `**Setor:** ${t.sector_name || '-'}  |  **Canal:** ${t.channel || '-'}${t.session_id ? `  |  **ID sessão (LogMeIn):** ${t.session_id}` : ''}`,
    `**Categoria:** ${t.category || '-'}${t.subcategory ? ` › ${t.subcategory}` : ''}  |  **Prioridade:** ${priorityByKey(t.priority)?.label || t.priority}`,
    `**Responsável:** ${t.assignee_name || 'Não atribuído'}`,
    `**Aberto em:** ${fmtDate(t.created_at)} por ${t.created_by_name || '-'}`,
    process.env.APP_URL ? `**Ver na plataforma:** ${process.env.APP_URL.replace(/\/$/, '')}/#/tickets/${t.number}` : null,
    '',
    '---',
    '',
    '**📝 DESCRIÇÃO DO PROBLEMA:**',
    '',
    t.description,
  ];
  return lines.filter((l) => l !== null).join('\n').slice(0, 16000);
}

// Executa uma operação no Trello sem derrubar a operação principal; guarda o erro no ticket.
// Com `sid`, só roda se o quadro daquele setor estiver configurado.
async function trelloSafe(ticketId, fn, sid) {
  if (!(sid === undefined ? await trello.hasCredentials() : await trello.isReady(sid))) return;
  try {
    await fn();
  } catch (err) {
    console.error(`[trello] ticket ${ticketId}:`, err.message);
    await db.all('UPDATE tickets SET trello_error = ? WHERE id = ?', [err.message.slice(0, 500), ticketId]);
  }
}

async function saveAttachments(ticketId, actionId, files) {
  const saved = [];
  for (const f of files || []) {
    const row = await db.one(
      `INSERT INTO attachments (ticket_id, action_id, filename, mime, size, data, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      [ticketId, actionId, f.originalname, f.mimetype || 'application/octet-stream', f.size, f.buffer, now()]
    );
    saved.push({ id: row.id, filename: f.originalname, mime: f.mimetype, data: f.buffer });
  }
  return saved;
}

// Anexos ficam só no Trello: depois do upload, o conteúdo sai do banco (fica nome, tipo e tamanho).
// Se o Trello falhar, o arquivo continua no banco até o próximo envio ("Enviar ao Trello").
const EMPTY = Buffer.alloc(0);
async function pushAttachments(cardId, attachments) {
  for (const a of attachments) {
    const res = a.url ? await trello.attachUrl(cardId, a) : await trello.uploadAttachment(cardId, a);
    await db.all('UPDATE attachments SET trello_attachment_id = ?, data = ? WHERE id = ?', [res.id, EMPTY, a.id]);
  }
}

// Links de arquivos grandes (vídeos no OneDrive etc.): ficam como anexos do tipo link.
// Chegam do formulário como JSON: [{ name, url }].
function parseLinks(raw) {
  let list = raw;
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw || '[]');
    } catch {
      throw fail(400, 'Links de anexo inválidos.');
    }
  }
  if (!Array.isArray(list)) return [];
  if (list.length > 10) throw fail(400, 'No máximo 10 links por envio.');
  return list.map((l) => {
    const url = String((l && l.url) || '').trim();
    if (!/^https:\/\/[^\s]+$/i.test(url) || url.length > 2000) throw fail(400, 'Link de anexo inválido: use o endereço https:// de compartilhamento.');
    const name = String((l && l.name) || '').trim().slice(0, 200) || decodeURIComponent(url.split('?')[0].split('/').pop() || 'Vídeo');
    return { name, url };
  });
}

async function saveLinks(ticketId, actionId, links) {
  const saved = [];
  for (const l of links) {
    const row = await db.one(
      `INSERT INTO attachments (ticket_id, action_id, filename, mime, size, data, url, created_at)
       VALUES (?, ?, ?, 'text/uri-list', 0, ?, ?, ?) RETURNING id`,
      [ticketId, actionId, l.name, EMPTY, l.url, now()]
    );
    saved.push({ id: row.id, filename: l.name, url: l.url });
  }
  return saved;
}

// Libera do banco o conteúdo de anexos que já estão no Trello (registros antigos).
async function purgeUploadedAttachments() {
  const rows = await db.all('SELECT id FROM attachments WHERE trello_attachment_id IS NOT NULL AND length(data) > 0');
  for (const r of rows) await db.all('UPDATE attachments SET data = ? WHERE id = ?', [EMPTY, r.id]);
  return rows.length;
}

// Conteúdo de um anexo: do banco (ainda não enviado) ou baixado do card no Trello.
async function attachmentContent(id) {
  const a = await db.one(
    `SELECT a.filename, a.mime, a.data, a.trello_attachment_id, t.trello_card_id
       FROM attachments a JOIN tickets t ON t.id = a.ticket_id WHERE a.id = ?`,
    [Number(id)]
  );
  if (!a) throw fail(404, 'Anexo não encontrado.');
  const local = a.data ? Buffer.from(a.data) : EMPTY;
  if (local.length || !a.trello_attachment_id) return { filename: a.filename, mime: a.mime, data: local };
  const data = await trello.downloadAttachment(a.trello_card_id, a.trello_attachment_id);
  return { filename: a.filename, mime: a.mime, data };
}

// Registro com a conversa do LogMeIn Rescue (gravado pela integração; não vai para o Trello).
const LOGMEIN_CHAT = /^Registro da conversa do LogMeIn Rescue/;

async function addSystemAction(ticketId, userId, body) {
  await db.all('INSERT INTO ticket_actions (ticket_id, user_id, type, internal, body, created_at) VALUES (?, ?, ?, 1, ?, ?)', [
    ticketId,
    userId,
    'sistema',
    body,
    now(),
  ]);
}

// Cria o card no Trello para um ticket que ainda não tem (abertura ou reenvio).
async function createTrelloCard(number) {
  const t = await getTicket(number);
  if (!t || t.trello_card_id) return;
  const sid = t.sector_id;
  await trelloSafe(t.id, async () => {
    const card = await trello.createCard({
      status: t.status,
      priority: t.priority,
      assignee: assigneeOf(t),
      revenda: !!Number(t.is_revenda),
      name: cardName(t),
      desc: cardDesc(t),
      sid,
    });
    await db.all('UPDATE tickets SET trello_card_id = ?, trello_card_url = ?, trello_error = NULL WHERE id = ?', [
      card.id,
      card.shortUrl || card.url,
      t.id,
    ]);
    // Anexos que ainda não subiram (abertura e ações anteriores, num reenvio).
    const pending = await db.all(
      'SELECT id, filename, mime, data, url FROM attachments WHERE ticket_id = ? AND trello_attachment_id IS NULL ORDER BY id',
      [t.id]
    );
    await pushAttachments(card.id, pending.map((a) => ({ ...a, data: Buffer.from(a.data) })));
    // Ações após a abertura viram comentários (relevante no reenvio). A conversa do LogMeIn fica só na Central.
    for (const a of t.actions.filter((x) => x.type !== 'abertura' && !LOGMEIN_CHAT.test(x.body || ''))) {
      await trello.addComment(card.id, commentText(a.user_name, a.type, a.internal, a.body, a.created_at));
    }
    const usernames = new Set([t.assignee_trello, ...t.followers.map((f) => f.trello_username)].filter(Boolean));
    for (const u of usernames) await trello.addMemberToCard(card.id, u, sid);
  }, sid);
}

// Agentes só acessam os tickets que abriram, dos quais são responsáveis ou que acompanham
// (ex.: equipe de Qualidade/DEV quando o ticket é encaminhado); administradores acessam todos.
const canAccess = (user, t) =>
  user.role === 'admin' ||
  Number(t.created_by) === Number(user.id) ||
  Number(t.assignee_id) === Number(user.id) ||
  (t.followers || []).some((f) => Number(f.id) === Number(user.id));

function commentText(userName, type, internal, body, createdAt) {
  const kind = type === 'sistema' ? '⚙️ Sistema' : internal ? '🔒 Nota interna' : '💬 Registro de atendimento';
  return `${kind} — ${userName || 'Sistema'} em ${fmtDate(createdAt)}\n\n${body}`;
}

// Título é opcional: sem ele, usa categoria › subcategoria ou o começo da descrição.
function autoTitle(category, subcategory, description) {
  if (category) return subcategory ? `${category} › ${subcategory}` : category;
  // A descrição vem em Markdown: tira as marcações para o título ficar limpo.
  const plain = description
    .replace(/^(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/\\(.)/g, '$1');
  const first = plain.split(/\r?\n/).find((l) => l.trim()) || plain;
  return first.trim().length > 80 ? first.trim().slice(0, 77) + '…' : first.trim();
}

const revendaValue = (list, v) => (list.some((x) => x.key === v) ? v : null);

async function createTicket(fields, files, user) {
  const description = String(fields.description || '').trim();
  const clientId = Number(fields.client_id);
  const channel = String(fields.channel || '').trim();
  // ID da sessão: obrigatório no acesso remoto (LogMeIn), opcional em visita técnica, inexistente nos demais canais.
  const sessionId = sessionRule(channel) ? String(fields.session_id || '').trim().slice(0, 100) : '';
  const category = String(fields.category || '').trim();
  const subcategory = String(fields.subcategory || '').trim();
  const links = parseLinks(fields.links);
  // Atendimento de revenda: a revenda é o cliente do ticket; "cliente final" é opcional.
  const isRevenda = ['1', 'true', 'on', true, 1].includes(fields.is_revenda);
  const endClient = isRevenda ? String(fields.end_client || '').trim().slice(0, 200) || null : null;
  const revInfo = isRevenda ? revendaValue(REVENDA_INFO, fields.revenda_info) : null;
  const revResolucao = isRevenda ? revendaValue(REVENDA_RESOLUCAO, fields.revenda_resolucao) : null;
  if (!clientId) throw fail(400, 'Selecione o cliente.');
  if (isRevenda && !revInfo) throw fail(400, 'Atendimento de revenda: informe se a revenda trouxe o problema e o que já tentou.');
  if (isRevenda && !revResolucao) throw fail(400, 'Atendimento de revenda: informe como foi resolvido.');
  if (!description) throw fail(400, 'Informe a descrição do problema.');
  if (sessionRule(channel) === 'required' && !sessionId) throw fail(400, 'Informe o ID da sessão (LogMeIn).');
  const client = await db.one('SELECT contato, telefone, email FROM clients WHERE id = ?', [clientId]);
  if (!client) throw fail(400, 'Selecione um cliente válido.');
  if (!statusByKey(fields.status)) throw fail(400, 'Selecione o status do ticket.');
  if (!priorityByKey(fields.priority)) throw fail(400, 'Selecione a prioridade.');
  const status = fields.status;
  const priority = fields.priority;
  // Responsável e acompanhamento: o próprio usuário logado; só administradores escolhem outros.
  const isAdmin = user.role === 'admin';
  const assigneeId = isAdmin ? Number(fields.assignee_id) || null : user.id;
  if (!assigneeId) throw fail(400, 'Selecione o responsável.');
  // Setor: o do agente; administradores escolhem.
  let sectorId = Number(user.sector_id) || null;
  if (isAdmin && Number(fields.sector_id)) sectorId = Number(fields.sector_id);
  if (!sectorId) sectorId = ((await db.one('SELECT id FROM sectors ORDER BY sort, id')) || {}).id; // usuário sem setor
  if (!sectorId || !(await db.one('SELECT id FROM sectors WHERE id = ?', [sectorId]))) throw fail(400, 'Setor inválido.');
  // Canal, categoria e subcategoria: obrigatórios e do cadastro (subcategoria só quando a categoria tem).
  const cat = await catalog.list();
  if (!cat.channels.some((c) => c.name === channel)) throw fail(400, 'Selecione o canal de atendimento.');
  const catItem = cat.categories.find((c) => c.sector_id === sectorId && c.name === category);
  if (!catItem) throw fail(400, 'Selecione a categoria.');
  if (catItem.subs.length && !catItem.subs.some((s) => s.name === subcategory)) throw fail(400, 'Selecione a subcategoria.');
  const title = String(fields.title || '').trim().slice(0, 200) || autoTitle(category, catItem.subs.length ? subcategory : '', description);
  // Solicitante/contato vêm do cadastro do cliente quando não informados.
  const requesterName = String(fields.requester_name || '').trim() || client.contato || null;
  const requesterContact = String(fields.requester_contact || '').trim() || client.telefone || client.email || null;

  const number = await takeTicketNumber(fields.reserved_number, user);
  const ts = now();
  const ticket = await db.one(
    `INSERT INTO tickets (number, client_id, title, description, category, priority, status, channel, requester_name,
                          requester_contact, assignee_id, created_by, created_at, updated_at, closed_at, sector_id, subcategory, session_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    [
      number,
      clientId,
      title,
      description,
      category,
      priority,
      status,
      channel,
      requesterName,
      requesterContact,
      assigneeId,
      user.id,
      ts,
      ts,
      isClosed(status) ? ts : null,
      sectorId,
      catItem.subs.length ? subcategory : null,
      sessionId || null,
    ]
  );
  const action = await db.one(
    `INSERT INTO ticket_actions (ticket_id, user_id, type, internal, body, created_at) VALUES (?, ?, 'abertura', 0, ?, ?) RETURNING id`,
    [ticket.id, user.id, description, ts]
  );
  await saveAttachments(ticket.id, action.id, files);
  await saveLinks(ticket.id, action.id, links);
  if (isRevenda)
    await db.all('UPDATE tickets SET is_revenda = 1, end_client = ?, revenda_info = ?, revenda_resolucao = ? WHERE id = ?', [endClient, revInfo, revResolucao, ticket.id]);

  const followerIds = new Set(isAdmin ? [].concat(fields.followers || []).map(Number).filter(Boolean) : [user.id]);
  if (assigneeId) followerIds.add(assigneeId);
  for (const uid of followerIds) {
    await db.all('INSERT INTO ticket_followers (ticket_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING', [ticket.id, uid]);
  }

  await createTrelloCard(number);
  await notifyTeam(number, status, user);
  return number;
}

// ---------- equipes de Qualidade e Desenvolvimento ----------
// Ticket aberto ou movido para "Encaminhado p/ Qualidade/Desenvolvimento": quem é da equipe entra no
// acompanhamento e recebe um e-mail com os dados do ticket. Falhas no e-mail não impedem a operação.
const TEAMS = { qualidade: 'Qualidade', desenvolvimento: 'Desenvolvimento' };
const teamsOf = (u) => String(u.teams || '').split(',').map((s) => s.trim()).filter((s) => TEAMS[s]);

function ticketEmail(t, teamLabel, byName) {
  const url = process.env.APP_URL ? `${process.env.APP_URL.replace(/\/$/, '')}/#/tickets/${t.number}` : null;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const lastNote = [...t.actions].reverse().find((a) => a.type === 'nota');
  const rows = [
    ['Cliente', t.nome_fantasia + (t.cnpj ? ` (${t.cnpj})` : '')],
    ['Setor', t.sector_name],
    ['Categoria', [t.category, t.subcategory].filter(Boolean).join(' › ')],
    ['Prioridade', priorityByKey(t.priority)?.label || t.priority],
    ['Canal', t.channel],
    ['ID sessão (LogMeIn)', t.session_id],
    ['Responsável', t.assignee_name || 'Sem responsável'],
    ['Aberto por', `${t.created_by_name || '-'} em ${fmtDate(t.created_at)}`],
    ['Encaminhado por', byName || 'Trello'],
  ].filter(([, v]) => v);
  const subject = `[Ticket ${t.number}] Encaminhado para ${teamLabel} — ${t.nome_fantasia} — ${t.title}`;
  const html = `<div style="font-family:Poppins,Segoe UI,Arial,sans-serif;font-size:14px;color:#1d1d1f;max-width:680px;border-top:4px solid #E30613;padding-top:10px">
  <p style="margin:0 0 4px;color:#333136;font-size:12px;font-weight:700">ACS · Central de Atendimentos</p>
  <h2 style="margin:0 0 4px;font-size:18px">Ticket ${esc(t.number)} encaminhado para ${esc(teamLabel)}</h2>
  <p style="margin:0 0 14px;font-size:15px"><b>${esc(t.title)}</b></p>
  <table style="border-collapse:collapse;font-size:13px;margin-bottom:16px">${rows
    .map(([k, v]) => `<tr><td style="padding:3px 14px 3px 0;color:#6b6b70;white-space:nowrap">${esc(k)}</td><td style="padding:3px 0">${esc(v)}</td></tr>`)
    .join('')}</table>
  <h3 style="margin:0 0 6px;font-size:14px">Descrição do problema</h3>
  <div style="border-left:3px solid #E30613;padding:6px 12px;background:#f6f6f7;margin-bottom:14px">${RichText.toHtml(t.description)}</div>
  ${lastNote ? `<h3 style="margin:0 0 6px;font-size:14px">Último registro (${esc(lastNote.user_name || '-')})</h3><div style="white-space:pre-wrap;margin-bottom:14px">${esc(lastNote.body)}</div>` : ''}
  ${t.attachments.length ? `<p style="margin:0 0 14px;color:#6b6b70">📎 ${t.attachments.length} anexo(s): ${t.attachments
    .map((a) => (a.url ? `<a href="${esc(a.url)}" style="color:#c4040f">🎬 ${esc(a.filename)}</a>` : esc(a.filename)))
    .join(', ')}</p>` : ''}
  <p style="margin:0">${url ? `<a href="${esc(url)}" style="background:#E30613;color:#fff;padding:8px 14px;border-radius:8px;text-decoration:none;display:inline-block;font-weight:600">Abrir o ticket</a>` : ''}
  ${t.trello_card_url ? ` &nbsp; <a href="${esc(t.trello_card_url)}" style="color:#c4040f">Ver card no Trello</a>` : ''}</p>
  <p style="margin:16px 0 0;color:#8a8a90;font-size:12px">Você recebeu este e-mail porque faz parte da equipe de ${esc(teamLabel)} na Central de Atendimentos.</p>
</div>`;
  const text = [
    `Ticket ${t.number} encaminhado para ${teamLabel}`,
    t.title,
    '',
    ...rows.map(([k, v]) => `${k}: ${v}`),
    '',
    'Descrição do problema:',
    RichText.toPlain(t.description),
    ...(lastNote ? ['', `Último registro (${lastNote.user_name || '-'}):`, lastNote.body] : []),
    ...(url ? ['', `Abrir o ticket: ${url}`] : []),
  ].join('\n');
  return { subject, html, text };
}

async function notifyTeam(number, status, byUser) {
  const team = TEAMS[status] ? status : null;
  if (!team) return { sent: 0 };
  const label = TEAMS[team];
  try {
    const members = (await db.all('SELECT id, name, email, teams FROM users WHERE active = 1 AND teams IS NOT NULL')).filter((u) => teamsOf(u).includes(team));
    if (!members.length) return { sent: 0 };
    for (const m of members) await addFollower(number, m.id).catch(() => {});
    const t = await getTicket(number);
    const names = members.map((m) => m.name).join(', ');
    if (!(await mailer.isConfigured())) {
      await addSystemAction(t.id, byUser ? byUser.id : null, `Equipe de ${label} adicionada ao acompanhamento (${names}). E-mail não enviado: envio não configurado.`);
      return { sent: 0 };
    }
    const mail = ticketEmail(t, label, byUser && byUser.name);
    try {
      await mailer.send({ to: members, ...mail });
      await addSystemAction(t.id, byUser ? byUser.id : null, `E-mail enviado para a equipe de ${label}: ${names}.`);
      return { sent: members.length };
    } catch (err) {
      console.error(`[e-mail] ticket ${number}:`, err.message);
      await addSystemAction(t.id, byUser ? byUser.id : null, `Falha ao enviar e-mail para a equipe de ${label}: ${err.message}`);
      return { sent: 0, error: err.message };
    }
  } catch (err) {
    console.error(`[equipe] ticket ${number}:`, err.message);
    return { sent: 0, error: err.message };
  }
}

async function changeStatus(t, newStatus, user) {
  if (!statusByKey(newStatus) || newStatus === t.status) return false;
  const ts = now();
  await db.all('UPDATE tickets SET status = ?, updated_at = ?, closed_at = ? WHERE id = ?', [
    newStatus,
    ts,
    isClosed(newStatus) ? ts : null,
    t.id,
  ]);
  await addSystemAction(t.id, user ? user.id : null, `Status alterado: ${statusByKey(t.status).label} → ${statusByKey(newStatus).label}`);
  if (TEAMS[newStatus]) pendingTeamNotices.push([t.number, newStatus, user]);
  return true;
}
// Avisos às equipes ficam na fila até o fim da operação (o e-mail leva o último registro e o card já movido).
const pendingTeamNotices = [];
async function flushTeamNotices() {
  while (pendingTeamNotices.length) await notifyTeam(...pendingTeamNotices.shift());
}

async function addAction(number, { body, internal, status, links: rawLinks }, files, user) {
  const t = await getTicket(number);
  if (!t) throw fail(404, 'Ticket não encontrado.');
  // Depois de salvo, só administradores mudam o status.
  if (status && user.role !== 'admin') throw fail(403, 'Apenas administradores podem alterar o status do ticket.');
  const text = String(body || '').trim();
  const links = parseLinks(rawLinks);
  const hasAttach = (files || []).length || links.length;
  if (!text && !hasAttach && !status) throw fail(400, 'Escreva o registro ou anexe um arquivo.');

  let saved = [];
  let ts = now();
  if (text || hasAttach) {
    const action = await db.one(
      `INSERT INTO ticket_actions (ticket_id, user_id, type, internal, body, created_at) VALUES (?, ?, 'nota', ?, ?, ?) RETURNING id`,
      [t.id, user.id, internal ? 1 : 0, text || '(anexo)', ts]
    );
    saved = [...(await saveAttachments(t.id, action.id, files)), ...(await saveLinks(t.id, action.id, links))];
    await db.all('UPDATE tickets SET updated_at = ? WHERE id = ?', [ts, t.id]);
  }
  const moved = status ? await changeStatus(t, status, user) : false;

  if (t.trello_card_id) {
    await trelloSafe(t.id, async () => {
      if (text || saved.length) {
        const names = saved.length ? `\n\n📎 Anexos: ${saved.map((a) => a.filename).join(', ')}` : '';
        await trello.addComment(t.trello_card_id, commentText(user.name, 'nota', internal, text || '(anexo)', ts) + names);
        await pushAttachments(t.trello_card_id, saved);
      }
      if (moved) await trello.updateCard(t.trello_card_id, { status, sid: t.sector_id });
    }, t.sector_id);
  }
  await flushTeamNotices();
}

async function updateTicket(number, fields, user) {
  const t = await getTicket(number);
  if (!t) throw fail(404, 'Ticket não encontrado.');
  // Agentes só editam a descrição depois de salvo; o resto (status, responsável, categoria…) é da gestão.
  if (user.role !== 'admin') {
    const others = Object.keys(fields || {}).filter((k) => k !== 'description');
    if (others.length) throw fail(403, 'Apenas administradores podem alterar esses campos. O agente edita somente a descrição do ticket.');
    fields = { description: fields.description };
  }
  const changes = [];
  const sets = [];
  const params = [];
  const set = (col, val, msg) => {
    sets.push(`${col} = ?`);
    params.push(val);
    changes.push(msg);
  };

  if (fields.title !== undefined && fields.title.trim() && fields.title.trim() !== t.title) set('title', fields.title.trim(), `Título alterado para "${fields.title.trim()}"`);
  if (fields.session_id !== undefined) {
    const sid = String(fields.session_id).trim().slice(0, 100);
    if (!sid && t.session_id) throw fail(400, 'O ID da sessão (LogMeIn) não pode ficar vazio.');
    if (sid && sid !== (t.session_id || '')) set('session_id', sid, `ID sessão (LogMeIn): ${t.session_id || '-'} → ${sid}`);
  }
  let descChanged = false;
  if (fields.description !== undefined) {
    const desc = String(fields.description).trim();
    if (!desc) throw fail(400, 'A descrição do problema não pode ficar vazia.');
    if (desc !== t.description) {
      // Guarda a versão anterior no histórico (auditoria).
      const old = t.description.length > 300 ? t.description.slice(0, 300) + '…' : t.description;
      set('description', desc, `Descrição do problema editada. Versão anterior: "${old}"`);
      descChanged = true;
    }
  }
  if (fields.priority && fields.priority !== t.priority && priorityByKey(fields.priority))
    set('priority', fields.priority, `Prioridade: ${priorityByKey(t.priority).label} → ${priorityByKey(fields.priority).label}`);
  // Atendimento de revenda (administradores ajustam depois, se o agente esquecer de marcar).
  if (fields.is_revenda !== undefined) {
    const on = ['1', 'true', 'on', true, 1].includes(fields.is_revenda) ? 1 : 0;
    if (on !== Number(t.is_revenda || 0)) set('is_revenda', on, on ? 'Marcado como atendimento de revenda' : 'Desmarcado como atendimento de revenda');
    const ec = on ? String(fields.end_client || '').trim().slice(0, 200) || null : null;
    if (ec !== (t.end_client || null)) set('end_client', ec, `Cliente final: ${ec || '-'}`);
    // As duas perguntas da revenda acompanham a marcação (desmarcar limpa; ao marcar, são obrigatórias).
    const info = on ? revendaValue(REVENDA_INFO, fields.revenda_info !== undefined ? fields.revenda_info : t.revenda_info) : null;
    const reso = on ? revendaValue(REVENDA_RESOLUCAO, fields.revenda_resolucao !== undefined ? fields.revenda_resolucao : t.revenda_resolucao) : null;
    if (on && (!info || !reso)) throw fail(400, 'Atendimento de revenda: responda se a revenda trouxe o problema e o que já tentou, e como foi resolvido.');
    const lbl = (list, k) => (list.find((x) => x.key === k) || { label: '-' }).label;
    if (info !== (t.revenda_info || null)) set('revenda_info', info, `Revenda trouxe o problema e o que já tentou: ${lbl(REVENDA_INFO, info)}`);
    if (reso !== (t.revenda_resolucao || null)) set('revenda_resolucao', reso, `Como foi resolvido: ${lbl(REVENDA_RESOLUCAO, reso)}`);
  }
  // Transferência de setor (só administradores): categoria/subcategoria do setor antigo deixam de valer.
  let transferTo = null;
  if (fields.sector_id !== undefined && Number(fields.sector_id) && Number(fields.sector_id) !== Number(t.sector_id)) {
    if (user.role !== 'admin') throw fail(403, 'Apenas administradores podem transferir o ticket de setor.');
    transferTo = await db.one('SELECT id, name FROM sectors WHERE id = ?', [Number(fields.sector_id)]);
    if (!transferTo) throw fail(400, 'Setor inválido.');
    set('sector_id', transferTo.id, `Transferido de setor: ${t.sector_name || '-'} → ${transferTo.name}`);
    if (fields.category === undefined) fields.category = '';
    if (fields.subcategory === undefined) fields.subcategory = '';
  }
  if (fields.category !== undefined && (fields.category || null) !== t.category) set('category', fields.category || null, `Categoria: ${fields.category || '-'}`);
  if (fields.subcategory !== undefined) {
    const sub = (fields.category !== undefined ? fields.category : t.category) ? fields.subcategory || null : null;
    if (sub !== (t.subcategory || null)) set('subcategory', sub, `Subcategoria: ${sub || '-'}`);
  }
  let newAssignee = null;
  if (fields.assignee_id !== undefined && (Number(fields.assignee_id) || null) !== t.assignee_id) {
    if (user.role !== 'admin') throw fail(403, 'Apenas administradores podem trocar o responsável.');
    newAssignee = Number(fields.assignee_id) ? await db.one('SELECT id, name, trello_username FROM users WHERE id = ?', [Number(fields.assignee_id)]) : null;
    set('assignee_id', newAssignee ? newAssignee.id : null, `Responsável: ${newAssignee ? newAssignee.name : 'ninguém'}`);
    if (newAssignee) await db.all('INSERT INTO ticket_followers (ticket_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING', [t.id, newAssignee.id]);
  }

  if (sets.length) {
    await db.all(`UPDATE tickets SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`, [...params, now(), t.id]);
    // A abertura na linha do tempo mostra a descrição atual.
    if (descChanged) await db.all("UPDATE ticket_actions SET body = ? WHERE ticket_id = ? AND type = 'abertura'", [String(fields.description).trim(), t.id]);
    for (const msg of changes) await addSystemAction(t.id, user.id, msg);
  }
  const moved = fields.status ? await changeStatus(t, fields.status, user) : false;

  const fresh = sets.length || moved ? await getTicket(number) : null;
  if (transferTo && !t.trello_card_id) {
    await createTrelloCard(number); // sem card ainda: cria direto no quadro do novo setor
  } else if (t.trello_card_id && fresh) {
    const sid = fresh.sector_id;
    await trelloSafe(t.id, async () => {
      if (transferTo) {
        await trello.moveCardToSector(t.trello_card_id, { status: fresh.status, labels: labelsOf(fresh), sid });
      }
      await trello.updateCard(t.trello_card_id, {
        name: cardName(fresh),
        desc: cardDesc(fresh),
        labels: transferTo ? undefined : labelsOf(fresh),
        status: moved && !transferTo ? fresh.status : undefined,
        sid,
      });
      if (transferTo) await trello.addComment(t.trello_card_id, commentText(user.name, 'sistema', true, `Ticket transferido para o setor ${transferTo.name}.`, now()));
      if (newAssignee && newAssignee.trello_username) await trello.addMemberToCard(t.trello_card_id, newAssignee.trello_username, sid);
      if (descChanged) await trello.addComment(t.trello_card_id, commentText(user.name, 'sistema', true, 'Descrição do problema editada (ver descrição do card).', now()));
    }, transferTo ? undefined : sid);
  }
  await flushTeamNotices();
}

async function addFollower(number, userId) {
  const t = await getTicket(number);
  if (!t) throw fail(404, 'Ticket não encontrado.');
  const u = await db.one('SELECT id, name, trello_username FROM users WHERE id = ?', [Number(userId)]);
  if (!u) throw fail(400, 'Usuário inválido.');
  await db.all('INSERT INTO ticket_followers (ticket_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING', [t.id, u.id]);
  if (t.trello_card_id && u.trello_username) await trelloSafe(t.id, () => trello.addMemberToCard(t.trello_card_id, u.trello_username, t.sector_id), t.sector_id);
}

async function removeFollower(number, userId) {
  const t = await getTicket(number);
  if (!t) throw fail(404, 'Ticket não encontrado.');
  const u = await db.one('SELECT id, trello_username FROM users WHERE id = ?', [Number(userId)]);
  await db.all('DELETE FROM ticket_followers WHERE ticket_id = ? AND user_id = ?', [t.id, Number(userId)]);
  if (t.trello_card_id && u && u.trello_username) await trelloSafe(t.id, () => trello.removeMemberFromCard(t.trello_card_id, u.trello_username), t.sector_id);
}

// Traz para a plataforma os cards que foram arrastados de lista no Trello.
async function syncFromTrello() {
  if (!(await trello.hasCredentials())) return { updated: 0 };
  const statuses = {};
  for (const s of await db.all('SELECT id FROM sectors')) {
    if (await trello.isReady(s.id)) Object.assign(statuses, await trello.cardStatuses(s.id));
  }
  const tickets = await db.all('SELECT id, status, trello_card_id FROM tickets WHERE trello_card_id IS NOT NULL');
  let updated = 0;
  for (const t of tickets) {
    const s = statuses[t.trello_card_id];
    if (s && s !== t.status) {
      const ts = now();
      await db.all('UPDATE tickets SET status = ?, updated_at = ?, closed_at = ? WHERE id = ?', [s, ts, isClosed(s) ? ts : null, t.id]);
      await addSystemAction(t.id, null, `Card movido no Trello: ${statusByKey(t.status).label} → ${statusByKey(s).label}`);
      if (TEAMS[s]) {
        const n = await db.one('SELECT number FROM tickets WHERE id = ?', [t.id]);
        pendingTeamNotices.push([n.number, s, null]);
      }
      updated++;
    }
  }
  await flushTeamNotices();
  await db.setSetting('trello_last_sync', now());
  await retryPendingAttachments();
  return { updated };
}

// Reaplica etiquetas (prioridade + técnico) e membro responsável em todos os cards existentes.
async function relabelAllCards() {
  if (!(await trello.hasCredentials())) throw Object.assign(new Error('Trello não configurado.'), { status: 400 });
  const rows = await db.all(
    `SELECT t.id, t.priority, t.trello_card_id, t.sector_id, t.assignee_id, a.name AS assignee_name, a.trello_username AS assignee_trello
       FROM tickets t LEFT JOIN users a ON a.id = t.assignee_id WHERE t.trello_card_id IS NOT NULL`
  );
  let updated = 0;
  for (const t of rows) {
    await trelloSafe(t.id, async () => {
      await trello.updateCard(t.trello_card_id, { labels: labelsOf(t), sid: t.sector_id });
      if (t.assignee_trello) await trello.addMemberToCard(t.trello_card_id, t.assignee_trello, t.sector_id);
      updated++;
    }, t.sector_id);
  }
  return { updated, total: rows.length };
}

// Reenvia ao Trello anexos que ficaram no banco por falha temporária (card já existe).
async function retryPendingAttachments() {
  if (!(await trello.hasCredentials())) return 0;
  const rows = await db.all(
    `SELECT a.id, a.ticket_id, a.filename, a.mime, a.data, a.url, t.trello_card_id
       FROM attachments a JOIN tickets t ON t.id = a.ticket_id
      WHERE a.trello_attachment_id IS NULL AND t.trello_card_id IS NOT NULL ORDER BY a.id LIMIT 50`
  );
  let sent = 0;
  for (const a of rows) {
    await trelloSafe(a.ticket_id, async () => {
      await pushAttachments(a.trello_card_id, [{ ...a, data: Buffer.from(a.data) }]);
      await db.all('UPDATE tickets SET trello_error = NULL WHERE id = ?', [a.ticket_id]);
      sent++;
    });
  }
  return sent;
}

// ---------- encerramento em lote (administração) ----------
// Lista tickets em aberto dos status escolhidos, sem movimentação há `days` dias (opcional).
async function bulkPreview({ sector, statuses, days, assignee }) {
  const allowed = (statuses || []).filter((s) => statusByKey(s) && !isClosed(s));
  if (!allowed.length) throw fail(400, 'Escolha ao menos um status.');
  const where = [`t.status IN (${allowed.map(() => '?').join(', ')})`];
  const params = [...allowed];
  if (sector) where.push('t.sector_id = ?') && params.push(Number(sector));
  if (assignee === 'none') where.push('t.assignee_id IS NULL');
  else if (assignee) where.push('t.assignee_id = ?') && params.push(Number(assignee));
  if (Number(days) > 0) where.push('t.updated_at < ?') && params.push(new Date(Date.now() - Number(days) * 86400000).toISOString());
  return db.all(
    `SELECT t.number, t.title, t.status, t.sector_id, t.created_at, t.updated_at, c.nome_fantasia, a.name AS assignee_name
       FROM tickets t JOIN clients c ON c.id = t.client_id LEFT JOIN users a ON a.id = t.assignee_id
      WHERE ${where.join(' AND ')} ORDER BY t.updated_at LIMIT 2000`,
    params
  );
}

// Encerra os tickets informados com o status de conclusão escolhido, registrando o motivo.
async function bulkClose(numbers, target, reason, user) {
  if (!isClosed(target)) throw fail(400, 'Escolha um status de conclusão.');
  reason = String(reason || '').trim().slice(0, 500);
  if (!reason) throw fail(400, 'Informe o motivo do encerramento.');
  const list = [...new Set((numbers || []).map(String))].slice(0, 50);
  const result = { closed: [], skipped: [] };
  for (const number of list) {
    const t = await db.one('SELECT id, status, sector_id, trello_card_id FROM tickets WHERE number = ?', [number]);
    if (!t || isClosed(t.status)) {
      result.skipped.push(number);
      continue;
    }
    await changeStatus(t, target, user);
    await addSystemAction(t.id, user.id, `Encerrado em lote por ${user.name}: ${reason}`);
    if (t.trello_card_id) {
      await trelloSafe(t.id, async () => {
        await trello.updateCard(t.trello_card_id, { status: target, sid: t.sector_id });
        await trello.addComment(t.trello_card_id, commentText(user.name, 'sistema', true, `Encerrado em lote: ${reason}`, now()));
      }, t.sector_id);
    }
    result.closed.push(number);
  }
  return result;
}

module.exports = {
  STATUSES,
  notifyTeam,
  bulkPreview,
  bulkClose,
  reserveTicketNumber,
  releaseTicketNumber,
  canAccess,
  relabelAllCards,
  attachmentContent,
  addSystemAction,
  purgeUploadedAttachments,
  retryPendingAttachments,
  getTicket,
  createTicket,
  addAction,
  updateTicket,
  addFollower,
  removeFollower,
  createTrelloCard,
  syncFromTrello,
  nextTicketNumber,
};
