const path = require('path');
try {
  process.loadEnvFile(path.join(__dirname, '.env'));
} catch {}

const express = require('express');
const multer = require('multer');
const db = require('./src/db');
const auth = require('./src/auth');
const trello = require('./src/trello');
const tickets = require('./src/tickets');
const clients = require('./src/clients');
const { STATUSES, PRIORITIES, CATEGORIES, CHANNELS } = require('./src/constants');

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '10mb' }));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 10 } });
// Multer entrega nomes de arquivo em latin1; corrige acentuação.
const fixNames = (files) => (files || []).map((f) => ({ ...f, originalname: Buffer.from(f.originalname, 'latin1').toString('utf8') }));

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const fail = (status, message) => Object.assign(new Error(message), { status });
const now = () => new Date().toISOString();

// ---------- autenticação ----------
async function requireAuth(req, res, next) {
  const uid = auth.readSession(req);
  const user = uid && (await db.one('SELECT id, name, email, role, trello_username, active FROM users WHERE id = ?', [uid]));
  if (!user || !user.active) return res.status(401).json({ error: 'Não autenticado.' });
  req.user = user;
  next();
}
const requireAdmin = (req, res, next) => (req.user.role === 'admin' ? next() : res.status(403).json({ error: 'Apenas administradores.' }));

const loginAttempts = new Map();
function checkRate(ip) {
  const entry = loginAttempts.get(ip) || { count: 0, until: 0 };
  if (entry.until > Date.now()) throw fail(429, 'Muitas tentativas. Aguarde alguns minutos.');
  return entry;
}

app.get('/api/setup-status', wrap(async (req, res) => {
  const row = await db.one('SELECT CAST(COUNT(*) AS INTEGER) AS n FROM users');
  res.json({ needsSetup: row.n === 0 });
}));

app.post('/api/setup', wrap(async (req, res) => {
  const row = await db.one('SELECT CAST(COUNT(*) AS INTEGER) AS n FROM users');
  if (row.n > 0) throw fail(400, 'A plataforma já foi configurada.');
  const { name, email, password } = req.body;
  if (!name || !email || !password || password.length < 8) throw fail(400, 'Preencha nome, e-mail e uma senha de no mínimo 8 caracteres.');
  const u = await db.one(
    `INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, 'admin', ?) RETURNING id`,
    [name.trim(), email.trim().toLowerCase(), auth.hashPassword(password), now()]
  );
  auth.setSession(res, u.id);
  res.json({ ok: true });
}));

app.post('/api/login', wrap(async (req, res) => {
  const entry = checkRate(req.ip);
  const { email, password } = req.body;
  const u = await db.one('SELECT id, password_hash, active FROM users WHERE email = ?', [String(email || '').trim().toLowerCase()]);
  if (!u || !u.active || !auth.verifyPassword(String(password || ''), u.password_hash)) {
    entry.count++;
    if (entry.count >= 8) Object.assign(entry, { count: 0, until: Date.now() + 5 * 60000 });
    loginAttempts.set(req.ip, entry);
    throw fail(401, 'E-mail ou senha inválidos.');
  }
  loginAttempts.delete(req.ip);
  auth.setSession(res, u.id);
  res.json({ ok: true });
}));

app.post('/api/logout', (req, res) => {
  auth.clearSession(res);
  res.json({ ok: true });
});

// ---------- API de integração (sistema interno → plataforma) ----------
// POST /api/integracao/clientes  Authorization: Bearer <token>
// Corpo: [{ nome_fantasia, razao_social, cnpj, contato, telefone, email, observacoes }, ...]
//        ou { clientes: [...], atualizar: true }
app.post('/api/integracao/clientes', wrap(async (req, res) => {
  if (!(await clients.checkApiToken(req.headers.authorization))) throw fail(401, 'Token de integração inválido.');
  const list = Array.isArray(req.body) ? req.body : req.body && req.body.clientes;
  if (!Array.isArray(list) || !list.length) throw fail(400, 'Envie uma lista de clientes (array JSON).');
  if (list.length > 20000) throw fail(400, 'Máximo de 20.000 clientes por envio.');
  res.json(await clients.importClients(list, { update: !(req.body && req.body.atualizar === false) }));
}));

app.use('/api', wrap(requireAuth));

app.get('/api/me', (req, res) => res.json(req.user));

app.get('/api/meta', (req, res) => res.json({ statuses: STATUSES, priorities: PRIORITIES, categories: CATEGORIES, channels: CHANNELS }));

// ---------- usuários ----------
app.get('/api/users', wrap(async (req, res) => {
  res.json(await db.all('SELECT id, name, email, role, trello_username, active FROM users ORDER BY name'));
}));

app.post('/api/users', requireAdmin, wrap(async (req, res) => {
  const { name, email, password, role, trello_username } = req.body;
  if (!name || !email || !password || password.length < 8) throw fail(400, 'Preencha nome, e-mail e senha (mín. 8 caracteres).');
  if (await db.one('SELECT id FROM users WHERE email = ?', [email.trim().toLowerCase()])) throw fail(400, 'E-mail já cadastrado.');
  if (trello_username) await validateTrelloUser(trello_username);
  await db.all(
    'INSERT INTO users (name, email, password_hash, role, trello_username, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [name.trim(), email.trim().toLowerCase(), auth.hashPassword(password), role === 'admin' ? 'admin' : 'agente', cleanTrello(trello_username), now()]
  );
  res.json({ ok: true });
}));

app.put('/api/users/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const isSelf = id === req.user.id;
  if (!isSelf && req.user.role !== 'admin') throw fail(403, 'Apenas administradores.');
  const { name, role, trello_username, active, password } = req.body;
  if (trello_username) await validateTrelloUser(trello_username);
  const u = await db.one('SELECT * FROM users WHERE id = ?', [id]);
  if (!u) throw fail(404, 'Usuário não encontrado.');
  const canAdmin = req.user.role === 'admin' && !isSelf;
  await db.all('UPDATE users SET name = ?, trello_username = ?, role = ?, active = ? WHERE id = ?', [
    (name || u.name).trim(),
    trello_username !== undefined ? cleanTrello(trello_username) : u.trello_username,
    canAdmin && role ? (role === 'admin' ? 'admin' : 'agente') : u.role,
    canAdmin && active !== undefined ? (active ? 1 : 0) : u.active,
    id,
  ]);
  if (password) {
    if (password.length < 8) throw fail(400, 'Senha deve ter no mínimo 8 caracteres.');
    await db.all('UPDATE users SET password_hash = ? WHERE id = ?', [auth.hashPassword(password), id]);
  }
  res.json({ ok: true });
}));

const cleanTrello = (u) => (u ? String(u).replace(/^@/, '').trim() : null);
async function validateTrelloUser(username) {
  const { key, token } = await trello.credentials();
  if (!key || !token) return;
  try {
    await trello.memberId(username);
  } catch {
    throw fail(400, `Usuário do Trello "${username}" não encontrado.`);
  }
}

// ---------- clientes ----------
app.get('/api/clients', wrap(async (req, res) => {
  res.json(await db.all(
    `SELECT c.*, (SELECT CAST(COUNT(*) AS INTEGER) FROM tickets t WHERE t.client_id = c.id) AS total_tickets
       FROM clients c ORDER BY c.nome_fantasia`
  ));
}));

const { CLIENT_FIELDS } = clients;
app.post('/api/clients', wrap(async (req, res) => {
  if (!String(req.body.nome_fantasia || '').trim()) throw fail(400, 'Informe o nome fantasia.');
  const c = clients.clean(req.body);
  const row = await db.one(
    `INSERT INTO clients (${CLIENT_FIELDS.join(', ')}, created_at) VALUES (${CLIENT_FIELDS.map(() => '?').join(', ')}, ?) RETURNING id`,
    [...CLIENT_FIELDS.map((f) => c[f]), now()]
  );
  res.json({ id: row.id });
}));

app.put('/api/clients/:id', wrap(async (req, res) => {
  if (!String(req.body.nome_fantasia || '').trim()) throw fail(400, 'Informe o nome fantasia.');
  const c = clients.clean(req.body);
  await db.all(`UPDATE clients SET ${CLIENT_FIELDS.map((f) => `${f} = ?`).join(', ')} WHERE id = ?`, [
    ...CLIENT_FIELDS.map((f) => c[f]),
    Number(req.params.id),
  ]);
  res.json({ ok: true });
}));

// Importação por planilha: o navegador lê o arquivo e envia as linhas já mapeadas.
app.post('/api/clients/import', requireAdmin, wrap(async (req, res) => {
  const list = req.body && req.body.clientes;
  if (!Array.isArray(list) || !list.length) throw fail(400, 'Nenhum cliente para importar.');
  if (list.length > 20000) throw fail(400, 'Máximo de 20.000 clientes por importação.');
  res.json(await clients.importClients(list, { update: req.body.atualizar !== false }));
}));

app.get('/api/settings/integration', requireAdmin, wrap(async (req, res) => {
  res.json({ hasToken: !!(await db.getSetting('api_token_hash')), createdAt: await db.getSetting('api_token_created') });
}));

app.post('/api/settings/integration/token', requireAdmin, wrap(async (req, res) => {
  res.json({ token: await clients.generateApiToken() });
}));

// ---------- tickets ----------
app.get('/api/tickets', wrap(async (req, res) => {
  const where = [];
  const params = [];
  const { status, priority, assignee, client, q, open } = req.query;
  if (status) where.push('t.status = ?') && params.push(status);
  if (open === '1') where.push("t.status <> 'concluido'");
  if (priority) where.push('t.priority = ?') && params.push(priority);
  if (assignee === 'me') where.push('t.assignee_id = ?') && params.push(req.user.id);
  else if (assignee === 'none') where.push('t.assignee_id IS NULL');
  else if (assignee) where.push('t.assignee_id = ?') && params.push(Number(assignee));
  if (client) where.push('t.client_id = ?') && params.push(Number(client));
  if (q) {
    where.push('(t.number LIKE ? OR LOWER(t.title) LIKE ? OR LOWER(c.nome_fantasia) LIKE ? OR LOWER(t.requester_name) LIKE ?)');
    const like = `%${String(q).toLowerCase()}%`;
    params.push(like, like, like, like);
  }
  const rows = await db.all(
    `SELECT t.id, t.number, t.title, t.status, t.priority, t.category, t.created_at, t.updated_at, t.trello_card_url,
            c.nome_fantasia, a.name AS assignee_name
       FROM tickets t JOIN clients c ON c.id = t.client_id LEFT JOIN users a ON a.id = t.assignee_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY t.updated_at DESC LIMIT 500`,
    params
  );
  res.json(rows);
}));

app.get('/api/tickets/stats', wrap(async (req, res) => {
  const rows = await db.all('SELECT status, CAST(COUNT(*) AS INTEGER) AS n FROM tickets GROUP BY status');
  const mine = await db.one("SELECT CAST(COUNT(*) AS INTEGER) AS n FROM tickets WHERE assignee_id = ? AND status <> 'concluido'", [req.user.id]);
  const unassigned = await db.one("SELECT CAST(COUNT(*) AS INTEGER) AS n FROM tickets WHERE assignee_id IS NULL AND status <> 'concluido'");
  const today = await db.one('SELECT CAST(COUNT(*) AS INTEGER) AS n FROM tickets WHERE number LIKE ?', [dayPrefix() + '%']);
  const byAssignee = await db.all(
    'SELECT assignee_id, status, CAST(COUNT(*) AS INTEGER) AS n FROM tickets GROUP BY assignee_id, status'
  );
  res.json({
    byStatus: Object.fromEntries(rows.map((r) => [r.status, r.n])),
    byAssignee,
    mine: mine.n,
    unassigned: unassigned.n,
    today: today.n,
  });
}));

function dayPrefix() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: process.env.APP_TZ || 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date())
    .replace(/-/g, '');
}

app.post('/api/tickets', upload.array('files'), wrap(async (req, res) => {
  const number = await tickets.createTicket(req.body, fixNames(req.files), req.user);
  res.json({ number });
}));

app.get('/api/tickets/:number', wrap(async (req, res) => {
  const t = await tickets.getTicket(req.params.number);
  if (!t) throw fail(404, 'Ticket não encontrado.');
  res.json(t);
}));

app.put('/api/tickets/:number', wrap(async (req, res) => {
  await tickets.updateTicket(req.params.number, req.body, req.user);
  res.json({ ok: true });
}));

app.post('/api/tickets/:number/actions', upload.array('files'), wrap(async (req, res) => {
  await tickets.addAction(
    req.params.number,
    { body: req.body.body, internal: req.body.internal === '1', status: req.body.status || null },
    fixNames(req.files),
    req.user
  );
  res.json({ ok: true });
}));

app.post('/api/tickets/:number/followers', requireAdmin, wrap(async (req, res) => {
  await tickets.addFollower(req.params.number, req.body.user_id);
  res.json({ ok: true });
}));

app.delete('/api/tickets/:number/followers/:userId', requireAdmin, wrap(async (req, res) => {
  await tickets.removeFollower(req.params.number, req.params.userId);
  res.json({ ok: true });
}));

app.post('/api/tickets/:number/trello', wrap(async (req, res) => {
  if (!(await trello.isReady())) throw fail(400, 'Trello não configurado. Veja Configurações.');
  await tickets.createTrelloCard(req.params.number);
  const t = await tickets.getTicket(req.params.number);
  if (!t.trello_card_id) throw fail(502, t.trello_error || 'Falha ao criar o card.');
  res.json({ ok: true });
}));

app.get('/api/attachments/:id', wrap(async (req, res) => {
  let a;
  try {
    a = await tickets.attachmentContent(req.params.id);
  } catch (err) {
    throw err.status ? err : fail(502, 'Não foi possível buscar o anexo no Trello: ' + err.message);
  }
  const inlineSafe = /^image\/(png|jpe?g|gif|webp|bmp)$/i.test(a.mime) || a.mime === 'application/pdf';
  res.setHeader('Content-Type', inlineSafe ? a.mime : 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=86400'); // o navegador guarda e evita rebaixar do Trello
  res.setHeader('Content-Disposition', `${inlineSafe ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.filename)}`);
  res.send(a.data);
}));

app.get('/api/export.csv', wrap(async (req, res) => {
  const rows = await db.all(
    `SELECT t.number, c.nome_fantasia, t.title, t.status, t.priority, t.category, t.channel, t.requester_name,
            a.name AS responsavel, t.created_at, t.closed_at, t.trello_card_url
       FROM tickets t JOIN clients c ON c.id = t.client_id LEFT JOIN users a ON a.id = t.assignee_id ORDER BY t.number`
  );
  const header = ['Ticket', 'Cliente', 'Título', 'Status', 'Prioridade', 'Categoria', 'Canal', 'Solicitante', 'Responsável', 'Aberto em', 'Concluído em', 'Card Trello'];
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const date = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { timeZone: process.env.APP_TZ || 'America/Sao_Paulo' }) : '');
  const label = (list, k) => (list.find((x) => x.key === k) || { label: k }).label;
  const data = rows.map((r) => ({
    ...r,
    status: label(STATUSES, r.status),
    priority: label(PRIORITIES, r.priority),
    created_at: date(r.created_at),
    closed_at: date(r.closed_at),
  }));
  const csv = [header, ...data.map((r) => Object.values(r))].map((r) => r.map(esc).join(';')).join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="atendimentos-${dayPrefix()}.csv"`);
  res.send('﻿' + csv);
}));

// ---------- Trello ----------
app.get('/api/settings/trello', wrap(async (req, res) => {
  const { key, token } = await trello.credentials();
  const lists = {};
  for (const s of STATUSES) lists[s.key] = await db.getSetting(`trello_list_${s.key}`);
  res.json({
    keySet: !!key,
    tokenSet: !!token,
    fromEnv: !!(process.env.TRELLO_KEY && process.env.TRELLO_TOKEN),
    key: req.user.role === 'admin' ? key || '' : '',
    boardId: await db.getSetting('trello_board_id'),
    boardUrl: await db.getSetting('trello_board_url'),
    lastSync: await db.getSetting('trello_last_sync'),
    lists,
  });
}));

app.put('/api/settings/trello', requireAdmin, wrap(async (req, res) => {
  const { key, token } = req.body;
  if (key !== undefined) await db.setSetting('trello_key', String(key).trim() || null);
  if (token) await db.setSetting('trello_token', String(token).trim());
  try {
    const me = await trello.whoAmI();
    res.json({ ok: true, username: me.username, fullName: me.fullName });
  } catch (err) {
    throw fail(400, 'Credenciais salvas, mas o Trello recusou: ' + err.message.slice(0, 150));
  }
}));

app.post('/api/settings/trello/board', requireAdmin, wrap(async (req, res) => {
  const name = String(req.body.name || 'Suporte Técnico — Atendimentos').trim();
  // Aceita o ID, o link curto ou a URL completa (trello.com/b/<link>/nome).
  const raw = String(req.body.existingBoardId || '').trim();
  const existingBoardId = (raw.match(/trello\.com\/b\/([^/?#]+)/) || [])[1] || raw || null;
  const board = await trello.setupBoard({ name, existingBoardId });
  res.json(board);
}));

app.post('/api/trello/relabel', requireAdmin, wrap(async (req, res) => {
  res.json(await tickets.relabelAllCards());
}));

app.post('/api/trello/sync', wrap(async (req, res) => {
  res.json(await tickets.syncFromTrello());
}));

// ---------- front-end ----------
app.use(express.static(path.join(__dirname, 'public')));
app.get(/^\/(?!api\/).*/, (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    err.status = 400;
    err.message = err.code === 'LIMIT_FILE_SIZE' ? 'Arquivo acima de 10 MB (limite do Trello gratuito).' : err.message;
  }
  if (!err.status || err.status >= 500) console.error(err);
  res.status(err.status || 500).json({ error: err.message || 'Erro interno.' });
});

const PORT = Number(process.env.PORT) || 3000;
db.init().then(() => {
  app.listen(PORT, () => {
    console.log(`Central de Atendimentos em http://localhost:${PORT} (banco: ${db.usePg ? 'PostgreSQL' : 'SQLite local'})`);
    if (!db.usePg && process.env.NODE_ENV === 'production') {
      console.warn('[db] ATENÇÃO: sem DATABASE_URL em produção os dados ficam no disco local e podem ser perdidos.');
    }
  });
  // Anexos que já estão no Trello não ocupam mais espaço no banco.
  tickets
    .purgeUploadedAttachments()
    .then((n) => n && console.log(`[anexos] ${n} anexo(s) já no Trello removidos do banco.`))
    .catch((e) => console.error('[anexos]', e.message));
  const minutes = Number(process.env.TRELLO_SYNC_MINUTES || 2);
  if (minutes > 0) {
    setInterval(() => tickets.syncFromTrello().catch((e) => console.error('[trello sync]', e.message)), minutes * 60000);
  }
});
