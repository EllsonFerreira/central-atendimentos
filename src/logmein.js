// Integração com o LogMeIn Rescue (Post-to-URL).
// O Rescue envia os dados da sessão no início e no fim; cada sessão vira um rascunho de ticket
// do técnico (identificado pelo "ID do técnico no LogMeIn" do cadastro da equipe), que ele completa e confirma.
// Rascunhos não têm número, não vão ao Trello e não entram nos relatórios até virarem ticket.
const crypto = require('crypto');
const db = require('./db');

const fail = (status, message) => Object.assign(new Error(message), { status });
const now = () => new Date().toISOString();
const MAX_FIELD = 20000;

// ---------- código secreto do endereço (o Rescue não faz login) ----------
async function secret() {
  let s = await db.getSetting('logmein_secret');
  if (!s) {
    s = crypto.randomBytes(24).toString('base64url');
    await db.setSetting('logmein_secret', s);
  }
  return s;
}
async function rotateSecret() {
  const s = crypto.randomBytes(24).toString('base64url');
  await db.setSetting('logmein_secret', s);
  return s;
}
async function checkSecret(given) {
  const s = await secret();
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(s);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Tentativas com código errado (diagnóstico): guarda só hora, tamanho do código, se o início confere e os nomes dos campos.
async function logRejected(given, contentType, body) {
  const s = await secret();
  const g = String(given || '');
  let list = [];
  try {
    list = JSON.parse((await db.getSetting('logmein_rejected')) || '[]');
  } catch {}
  list.unshift({
    at: now(),
    code_length: g.length,
    start_matches: g.slice(0, 6) === s.slice(0, 6),
    content_type: String(contentType || '').slice(0, 80),
    fields: body && typeof body === 'object' ? Object.keys(body).slice(0, 30) : typeof body === 'string' ? ['(texto/XML)'] : [],
  });
  await db.setSetting('logmein_rejected', JSON.stringify(list.slice(0, 10)));
}
async function rejected() {
  try {
    return JSON.parse((await db.getSetting('logmein_rejected')) || '[]');
  } catch {
    return [];
  }
}

// ---------- leitura do envio (formulário HTTP POST ou XML) ----------
const decodeXml = (s) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&');

// Campos com nome em minúsculas; valores como texto aparado.
function parse(body) {
  const out = {};
  if (typeof body === 'string' && /^\s*</.test(body)) {
    for (const m of body.matchAll(/<([A-Za-z_][\w.-]*)(?:\s[^>]*)?>([^<]*(?:<!\[CDATA\[[\s\S]*?\]\]>[^<]*)*)<\/\1>/g)) out[m[1].toLowerCase()] = decodeXml(m[2]).trim();
  } else if (body && typeof body === 'object') {
    for (const [k, v] of Object.entries(body)) out[String(k).toLowerCase()] = String(Array.isArray(v) ? v[0] : v ?? '').trim();
  }
  // A conversa vai inteira para o ticket (prova em caso de contestação); os demais campos têm limite.
  for (const k of Object.keys(out)) {
    const max = k === 'chatlog' ? 500000 : MAX_FIELD;
    if (out[k].length > max) out[k] = out[k].slice(0, max) + '…';
  }
  return out;
}

const pick = (f, ...keys) => keys.map((k) => f[k]).find((v) => v) || '';
// Formulário do cliente no canal "Canal Suporte ACS" (confirmado na sessão de teste de 02/11/2026).
// Os nomes são os mesmos do Console Técnico ("Copiar na área de transferência → Tudo").
const FIELD_LABELS = { cfield0: 'Seu nome', cfield1: 'Empresa', cfield2: 'Telefone para contato', cfield3: 'Descreva o problema', cfield4: 'Seu CNPJ' };
const hms = (sec) => {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, '0')).join(':');
};
// Campo de transferência enviado pelo Rescue, se houver (o nome exato não é documentado; "transmitted" é outra coisa).
const transferField = (f) => {
  const k = Object.keys(f).find((x) => /transf/.test(x) && f[x]);
  return k ? f[k] : '';
};
// O Rescue não manda "Transferido por" como campo: a transferência aparece no registro da conversa, por exemplo
// "17:09 Sessão de entrada a partir de: Ellson Ferreira. Comentário: fiscal - nota de duplicidade".
// Vira "Ellson Ferreira: fiscal - nota de duplicidade", como na coluna do Console Técnico (vale a última transferência).
function transferFromChat(chat) {
  const lines = String(chat || '')
    .split(/\r?\n/)
    .filter((l) => /(Sess[aã]o de entrada a partir de|Incoming session from)\s*:/i.test(l));
  if (!lines.length) return '';
  const l = lines[lines.length - 1].replace(/^.*?(Sess[aã]o de entrada a partir de|Incoming session from)\s*:\s*/i, '');
  const m = l.match(/^(.+?)\.\s*(?:Coment[aá]rio|Comment)\s*:\s*(.*)$/i);
  if (m) return m[2].trim() ? `${m[1].trim()}: ${m[2].trim()}` : m[1].trim();
  return l.replace(/\.\s*$/, '').trim();
}
// Bloco de dados da sessão no mesmo formato que a equipe cola manualmente na descrição do ticket.
// Tempo Total/Hora: tempo de espera do cliente até o técnico iniciar a sessão (+ tempo de trabalho, se já encerrou).
function rescueLines(s) {
  let f = {};
  try {
    f = JSON.parse(s.raw || '{}');
  } catch {}
  const wait = /^\d+$/.test(f.waitingtime || '') ? Number(f.waitingtime) : 0;
  const work = /^\d+$/.test(f.worktime || '') ? Number(f.worktime) : 0;
  return [
    ['Seu nome', f.cfield0],
    ['Seu CNPJ', f.cfield4],
    ['ID da Sessão', s.session_id],
    ['Status', s.ended_at ? 'Encerrado' : 'Ativo'],
    ['Tempo Total', hms(wait + work)],
    ['Hora', hms(wait)],
    ['Empresa', f.cfield1],
    ['Telefone para contato', f.cfield2],
    ['Descreva o problema', f.cfield3],
    ['Transferido por', transferField(f) || transferFromChat(f.chatlog) || s.transferred_by || ''],
  ].map(([k, v]) => [k, v || '']);
}
// Campos que o cliente preencheu, já com o nome do campo ("Empresa: Posto X").
const customerFields = (f) =>
  Object.keys(f)
    .filter((k) => /^cfield\d+$/.test(k) && f[k])
    .sort()
    .map((k) => (FIELD_LABELS[k] ? `${FIELD_LABELS[k]}: ${f[k]}` : f[k]));
// Para reconhecer o cliente: CNPJ primeiro, depois a empresa, depois o restante.
// (o nome da pessoa não entra, para não confundir com o nome de um cliente)
const matchValues = (f) => (f.cfield4 || f.cfield1 ? [f.cfield4, f.cfield1] : Object.keys(f).filter((k) => /^cfield\d+$/.test(k)).map((k) => f[k])).filter(Boolean);

const norm = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

// Sugere o cliente da Central pelos campos da sessão: CNPJ, nome fantasia ou razão social.
async function suggestClient(values) {
  if (!values.length) return null;
  const clients = await db.all('SELECT id, nome_fantasia, razao_social, cnpj FROM clients');
  for (const v of values) {
    const digits = v.replace(/\D/g, '');
    if (digits.length === 14) {
      const c = clients.find((x) => String(x.cnpj || '').replace(/\D/g, '') === digits);
      if (c) return c.id;
    }
  }
  for (const v of values.map(norm).filter((x) => x.length >= 3)) {
    const exact = clients.filter((c) => norm(c.nome_fantasia) === v || norm(c.razao_social) === v);
    if (exact.length === 1) return exact[0].id;
  }
  for (const v of values.map(norm).filter((x) => x.length >= 5)) {
    const part = clients.filter((c) => norm(c.nome_fantasia).includes(v) || norm(c.razao_social).includes(v));
    if (part.length === 1) return part[0].id;
  }
  return null;
}

async function techUser(f) {
  const techId = pick(f, 'techid');
  if (techId) {
    const u = await db.one('SELECT id FROM users WHERE logmein_tech_id = ? AND active = 1', [techId]);
    if (u) return u.id;
  }
  // Sem ID cadastrado: tenta pelo login único (SSO) ou e-mail do técnico no Rescue.
  const sso = pick(f, 'techssoid', 'techemail').toLowerCase();
  if (sso) {
    const u = await db.one('SELECT id FROM users WHERE (LOWER(email) = ? OR username = ?) AND active = 1', [sso, sso]);
    if (u) return u.id;
  }
  return null;
}

const zero = (v) => !v || /^[0:.\s]*$/.test(v);
const duration = (f) => {
  const w = pick(f, 'worktime');
  if (zero(w)) return '';
  if (/^\d+$/.test(w)) {
    const s = Number(w);
    return s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.max(1, Math.round(s / 60))} min`;
  }
  return w;
};

// ---------- recebimento ----------
async function receive(body) {
  const f = parse(body);
  const sessionId = pick(f, 'sessionid', 'session_id', 'sessid').slice(0, 100);
  if (!sessionId) throw fail(400, 'SessionID ausente.');
  const ts = now();
  // O Rescue preenche ClosingTime só no envio do fim (no início e numa transferência vem vazio).
  // Sem esse campo (outro formato), usa os sinais de fim: anotações ou tempo de trabalho.
  const ended = 'closingtime' in f ? !!f.closingtime : !!pick(f, 'endtime', 'notes', 'note') || !zero(f.worktime);
  // Um rascunho por técnico em cada sessão. Quando a sessão passa para outro técnico (transferência ou devolvida à
  // fila e outro pegou), ele ganha o próprio rascunho e o anterior continua com o seu: cada um registra o que fez
  // (ex.: técnico registra a diferença de caixa, fiscal registra a nota de devolução) ou descarta manualmente.
  const techId = pick(f, 'techid') || null;
  const rows = await db.all('SELECT * FROM logmein_sessions WHERE session_id = ? ORDER BY id', [sessionId]);
  const existing = rows.find((r) => (r.tech_id || null) === techId);
  if (!existing) {
    const prev = rows[rows.length - 1];
    // Dados do cliente que vieram no envio anterior e faltarem neste.
    let base = {};
    try {
      base = prev ? JSON.parse(prev.raw || '{}') : {};
    } catch {}
    for (const [k, v] of Object.entries(base)) if (/^cfield\d+$/.test(k) && v && !f[k]) f[k] = v;
    const userId = await techUser(f);
    // Técnico sem ID cadastrado na Equipe (não registra tickets aqui): a sessão é só registrada, sem rascunho.
    await db.all(
      `INSERT INTO logmein_sessions (session_id, tech_id, tech_name, user_id, customer_name, customer_fields, client_id, notes, work_time, raw, status, transferred_by, started_at, ended_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        sessionId,
        techId,
        pick(f, 'techname', 'techdescr', 'techssoid') || null,
        userId,
        pick(f, 'cfield1', 'cfield0', 'customername', 'name') || null,
        JSON.stringify(customerFields(f)),
        await suggestClient(matchValues(f)),
        pick(f, 'notes', 'note') || null,
        duration(f) || null,
        JSON.stringify(f),
        userId ? 'pendente' : 'ignorado',
        transferField(f) || transferFromChat(f.chatlog) || (prev ? prev.tech_name || `ID ${prev.tech_id || '?'}` : null),
        ts,
        ended ? ts : null,
        ts,
        ts,
      ]
    );
    return { ok: true, created: true };
  }
  // Envio repetido do início (mesmo técnico, sem fim): só atualiza os dados.
  if (!ended) {
    let merged = {};
    try {
      merged = JSON.parse(existing.raw || '{}');
    } catch {}
    for (const [k, v] of Object.entries(f)) if (v) merged[k] = v;
    await db.all('UPDATE logmein_sessions SET raw = ?, updated_at = ? WHERE id = ?', [JSON.stringify(merged), ts, existing.id]);
    return { ok: true, created: false };
  }
  // Envio do fim da sessão: completa o rascunho; se já virou ticket, registra no ticket.
  const notes = pick(f, 'notes', 'note') || existing.notes;
  const work = duration(f) || existing.work_time;
  // Junta com o envio do início: campos vazios no fim não apagam os do início.
  let merged = {};
  try {
    merged = JSON.parse(existing.raw || '{}');
  } catch {}
  for (const [k, v] of Object.entries(f)) if (v) merged[k] = v;
  await db.all('UPDATE logmein_sessions SET notes = ?, work_time = ?, raw = ?, ended_at = ?, updated_at = ? WHERE id = ?', [
    notes || null,
    work || null,
    JSON.stringify(merged),
    existing.ended_at || ts,
    ts,
    existing.id,
  ]);
  if (existing.status === 'convertido' && existing.ticket_number && !existing.ended_at)
    await logEndOnTicket({ ...existing, notes, work_time: work, raw: JSON.stringify(merged) });
  // A sessão terminou: os rascunhos dos técnicos anteriores também passam a "encerrada" (continuam na lista de cada um).
  await db.all('UPDATE logmein_sessions SET ended_at = ?, updated_at = ? WHERE session_id = ? AND id <> ? AND ended_at IS NULL', [ts, ts, sessionId, existing.id]);
  // Conversa completa em cada ticket já aberto a partir desta sessão (os rascunhos recebem ao virar ticket).
  if (merged.chatlog)
    for (const row of await db.all("SELECT * FROM logmein_sessions WHERE session_id = ? AND status = 'convertido'", [sessionId])) await logChat(row, merged.chatlog);
  return { ok: true, created: false };
}

// Registro comum no ticket (aparece também no link do cliente; não vai para o Trello), uma vez por ticket.
async function logChat(row, chat) {
  if (!chat || Number(row.chat_logged) || !row.ticket_number) return;
  const t = await db.one('SELECT id FROM tickets WHERE number = ?', [row.ticket_number]);
  if (!t) return;
  const ts = now();
  await db.all("INSERT INTO ticket_actions (ticket_id, user_id, type, internal, body, created_at) VALUES (?, ?, 'nota', 0, ?, ?)", [
    t.id,
    row.user_id,
    `Registro da conversa do ${row.source === 'conectdesk' ? 'ConectDesk' : 'LogMeIn Rescue'} (sessão ${row.session_id}):\n\n${chat}`,
    ts,
  ]);
  await db.all('UPDATE tickets SET updated_at = ? WHERE id = ?', [ts, t.id]);
  await db.all('UPDATE logmein_sessions SET chat_logged = 1 WHERE id = ?', [row.id]);
}

async function logEndOnTicket(s) {
  const t = await db.one('SELECT id FROM tickets WHERE number = ?', [s.ticket_number]);
  if (!t) return;
  // A transferência só chega no fim (registro da conversa): se o ticket já foi aberto, fica no histórico.
  const transferred = Object.fromEntries(rescueLines(s))['Transferido por'];
  const body = [
    `Sessão ${platform(s)} ${s.session_id} encerrada${s.work_time ? ` · duração ${s.work_time}` : ''}.`,
    transferred ? `Transferido por: ${transferred}` : '',
    s.notes ? `Anotações do técnico no ${platform(s)}: ${s.notes}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  await db.all("INSERT INTO ticket_actions (ticket_id, user_id, type, internal, body, created_at) VALUES (?, ?, 'sistema', 1, ?, ?)", [t.id, s.user_id, body, now()]);
}

// Nome da plataforma da sessão (rascunhos e registros no ticket).
const platform = (s) => (s && s.source === 'conectdesk' ? 'ConectDesk' : 'LogMeIn');

// ---------- rascunhos ----------
const view = (s) => ({
  id: s.id,
  session_id: s.session_id,
  source: s.source || 'logmein',
  tech_id: s.tech_id,
  tech_name: s.tech_name,
  user_id: s.user_id,
  user_name: s.user_name || null,
  customer_name: s.customer_name,
  customer_fields: JSON.parse(s.customer_fields || '[]'),
  rescue_lines: rescueLines(s),
  // Linhas da conversa já recebidas (o formulário avisa que ela será registrada no ticket).
  chat_lines: (() => {
    try {
      const c = JSON.parse(s.raw || '{}').chatlog;
      return c ? c.split(/\r?\n/).filter((l) => l.trim()).length : 0;
    } catch {
      return 0;
    }
  })(),
  client_id: s.client_id,
  client_name: s.client_name || null,
  notes: s.notes,
  work_time: s.work_time,
  status: s.status,
  ticket_number: s.ticket_number,
  started_at: s.started_at,
  ended_at: s.ended_at,
  updated_at: s.updated_at,
  discard_reason: s.discard_reason || null,
});
const SELECT = `SELECT s.*, u.name AS user_name, c.nome_fantasia AS client_name
  FROM logmein_sessions s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN clients c ON c.id = s.client_id`;

// Cada um vê os próprios rascunhos pendentes; o administrador pode ver os de todos os técnicos (para cobrar o registro).
// status: 'pendente' (padrão), 'descartado' (qualquer motivo) ou 'auto' (descartadas por 7 dias sem movimentação).
// Descartadas sem período: só as dos últimos 7 dias (para restaurar um descarte feito por engano).
// from/to (AAAA-MM-DD, horário de Brasília) filtram pelo início da sessão.
const DAY = 86400000;
async function list(user, { all = false, status = 'pendente', from = '', to = '' } = {}) {
  const where = [];
  const params = [];
  if (status === 'pendente') where.push("s.status = 'pendente'");
  else {
    where.push("s.status = 'descartado'");
    if (status === 'auto') where.push("s.discard_reason = 'auto'");
    if (!from && !to) where.push('s.updated_at >= ?') && params.push(new Date(Date.now() - 7 * DAY).toISOString());
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(from)) where.push('s.started_at >= ?') && params.push(new Date(`${from}T00:00:00-03:00`).toISOString());
  if (/^\d{4}-\d{2}-\d{2}$/.test(to)) where.push('s.started_at < ?') && params.push(new Date(new Date(`${to}T00:00:00-03:00`).getTime() + DAY).toISOString());
  if (!(user.role === 'admin' && all)) where.push('s.user_id = ?') && params.push(user.id);
  const rows = await db.all(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY s.started_at DESC LIMIT 2000`, params);
  return rows.map(view);
}

// Sessões não registradas há 7 dias sem movimentação (de todos os técnicos) são descartadas sozinhas,
// para a lista não crescer sem fim. Continuam restauráveis por mais 7 dias em "Descartadas recentemente".
async function expireStale() {
  const ts = now();
  const cutoff = new Date(Date.now() - 7 * DAY).toISOString();
  const r = await db.one("SELECT CAST(COUNT(*) AS INTEGER) AS n FROM logmein_sessions WHERE status = 'pendente' AND updated_at < ?", [cutoff]);
  if (r.n) await db.all("UPDATE logmein_sessions SET status = 'descartado', discard_reason = 'auto', updated_at = ? WHERE status = 'pendente' AND updated_at < ?", [ts, cutoff]);
  return r.n;
}

async function pendingCount(user) {
  const r = await db.one("SELECT CAST(COUNT(*) AS INTEGER) AS n FROM logmein_sessions WHERE status = 'pendente' AND user_id = ?", [user.id]);
  return r.n;
}

async function draftFor(id, user) {
  const s = await db.one(`${SELECT} WHERE s.id = ?`, [Number(id)]);
  if (!s || (user.role !== 'admin' && s.user_id !== user.id)) throw fail(404, 'Sessão do LogMeIn não encontrada.');
  return s;
}

async function get(id, user) {
  return view(await draftFor(id, user));
}

async function discard(id, user) {
  const s = await draftFor(id, user);
  if (s.status !== 'pendente') throw fail(400, 'Esta sessão já foi resolvida.');
  await db.all("UPDATE logmein_sessions SET status = 'descartado', discard_reason = 'manual', updated_at = ? WHERE id = ?", [now(), s.id]);
  return { ok: true };
}

// Desfazer um descarte: a sessão volta para a lista de quem a descartou (só o dono ou administrador).
async function restore(id, user) {
  const s = await draftFor(id, user);
  if (s.status !== 'descartado') throw fail(400, s.status === 'convertido' ? `Esta sessão já virou o ticket ${s.ticket_number}.` : 'Esta sessão não está descartada.');
  await db.all("UPDATE logmein_sessions SET status = 'pendente', discard_reason = NULL, updated_at = ? WHERE id = ?", [now(), s.id]);
  return { ok: true };
}

async function assign(id, userId) {
  const u = await db.one('SELECT id FROM users WHERE id = ? AND active = 1', [Number(userId)]);
  if (!u) throw fail(400, 'Selecione o técnico.');
  await db.all("UPDATE logmein_sessions SET user_id = ?, updated_at = ? WHERE id = ? AND status = 'pendente'", [u.id, now(), Number(id)]);
  return { ok: true };
}

// Antes de abrir o ticket: confere que o rascunho é do usuário e ainda está pendente.
async function checkDraft(id, user) {
  const s = await draftFor(id, user);
  if (s.status !== 'pendente') throw fail(400, `Esta sessão remota já ${s.status === 'convertido' ? `virou o ticket ${s.ticket_number}` : 'foi descartada'}.`);
  return s;
}

// Depois de aberto: liga o rascunho ao ticket; se a sessão já terminou, registra duração e anotações.
async function markConverted(id, number) {
  const s = await db.one('SELECT * FROM logmein_sessions WHERE id = ?', [Number(id)]);
  if (!s) return;
  await db.all("UPDATE logmein_sessions SET status = 'convertido', ticket_number = ?, updated_at = ? WHERE id = ?", [number, now(), s.id]);
  if (s.ended_at && (s.notes || s.work_time)) await logEndOnTicket({ ...s, ticket_number: number });
  // Sessão já encerrada: a conversa (que chega no envio do fim, no registro de quem encerrou) vai para o ticket.
  if (s.ended_at) {
    const rows = await db.all('SELECT raw FROM logmein_sessions WHERE session_id = ? ORDER BY updated_at DESC', [s.session_id]);
    const chat = rows.map((r) => {
      try {
        return JSON.parse(r.raw || '{}').chatlog;
      } catch {
        return '';
      }
    }).find(Boolean);
    await logChat({ ...s, ticket_number: number }, chat);
  }
}

// Ticket aberto manualmente (sem usar o rascunho) com o ID de uma sessão do próprio técnico: o rascunho dele sai da
// lista e fica ligado ao ticket (a conversa e a duração entram nele quando a sessão terminar). Só o rascunho de quem
// abriu o ticket e só com o mesmo ID de sessão; os de outros técnicos da mesma sessão continuam como estão.
async function linkManual(user, number) {
  const t = await db.one('SELECT session_id FROM tickets WHERE number = ?', [number]);
  const sid = String((t && t.session_id) || '').trim();
  if (!sid) return;
  const row = await db.one("SELECT id FROM logmein_sessions WHERE session_id = ? AND user_id = ? AND status = 'pendente' ORDER BY id DESC", [sid, user.id]);
  if (row) await markConverted(row.id, number);
}

// Últimos envios recebidos (diagnóstico na tela de Configurações).
async function recent(limit = 10) {
  return (await db.all(`${SELECT} ORDER BY s.updated_at DESC LIMIT ${Number(limit) || 10}`)).map((s) => ({ ...view(s), raw: JSON.parse(s.raw || '{}') }));
}

module.exports = { suggestClient, logChat, logEndOnTicket, norm, secret, rotateSecret, checkSecret, logRejected, rejected, parse, receive, list, pendingCount, get, discard, restore, expireStale, assign, checkDraft, markConverted, linkManual, recent };
