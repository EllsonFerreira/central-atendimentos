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
const catalog = require('./src/catalog');
const reports = require('./src/reports');
const mailer = require('./src/mailer');
const shares = require('./src/shares');
const logmein = require('./src/logmein');
const rescue = require('./src/rescue');
const conectdesk = require('./src/conectdesk');
const lmialert = require('./src/lmialert');
const { STATUSES, PRIORITIES, CLOSED_SQL, REVENDA_INFO, REVENDA_RESOLUCAO } = require('./src/constants');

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
  const user = uid && (await db.one('SELECT id, name, username, email, role, trello_username, active, sector_id FROM users WHERE id = ?', [uid]));
  if (!user || !user.active) return res.status(401).json({ error: 'Não autenticado.' });
  req.user = user;
  next();
}
const requireAdmin = (req, res, next) => (req.user.role === 'admin' ? next() : res.status(403).json({ error: 'Apenas administradores.' }));

// Setor visível: agente sempre o próprio; administrador o pedido em ?sector= (ou todos).
const sectorScope = (req) => (req.user.role === 'admin' ? Number(req.query.sector) || null : Number(req.user.sector_id));
// Tickets visíveis: administradores filtram por setor; agentes veem só os que abriram ou de que são responsáveis.
function ticketScope(req, alias = 't.') {
  if (req.user.role !== 'admin')
    return {
      sql: `(${alias}created_by = ? OR ${alias}assignee_id = ? OR ${alias}id IN (SELECT ticket_id FROM ticket_followers WHERE user_id = ?))`,
      params: [req.user.id, req.user.id, req.user.id],
    };
  const sector = sectorScope(req);
  return sector ? { sql: `${alias}sector_id = ?`, params: [sector] } : null;
}

// Carrega o ticket da rota garantindo que o usuário pode acessá-lo.
async function ticketFor(req) {
  const t = await tickets.getTicket(req.params.number);
  if (!t || !tickets.canAccess(req.user, t)) throw fail(404, 'Ticket não encontrado.');
  return t;
}

// Usuário de login: 3 a 30 caracteres (letras, números, ponto, hífen, sublinhado).
function validUsername(raw) {
  const u = db.normalizeUsername(raw);
  if (u.length < 3 || u !== String(raw || '').trim().toLowerCase()) {
    throw fail(400, 'Usuário inválido: use de 3 a 30 caracteres, só letras sem acento, números, ponto, hífen ou sublinhado.');
  }
  return u;
}

async function usernameFree(username, exceptId = 0) {
  if (await db.one('SELECT id FROM users WHERE username = ? AND id <> ?', [username, exceptId])) throw fail(400, `O usuário "${username}" já está em uso.`);
}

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
  if (!name || !email || !password || password.length < 8) throw fail(400, 'Preencha nome, usuário, e-mail e uma senha de no mínimo 8 caracteres.');
  const username = validUsername(req.body.username);
  const first = await db.one('SELECT id FROM sectors ORDER BY sort, id');
  const u = await db.one(
    `INSERT INTO users (name, username, email, password_hash, role, sector_id, created_at) VALUES (?, ?, ?, ?, 'admin', ?, ?) RETURNING id`,
    [name.trim(), username, email.trim().toLowerCase(), auth.hashPassword(password), first ? first.id : null, now()]
  );
  auth.setSession(res, u.id);
  res.json({ ok: true });
}));

// Login pelo USUÁRIO (não pelo e-mail).
app.post('/api/login', wrap(async (req, res) => {
  const entry = checkRate(req.ip);
  const { username, password } = req.body;
  const u = await db.one('SELECT id, password_hash, active FROM users WHERE username = ?', [db.normalizeUsername(username)]);
  if (!u || !u.active || !auth.verifyPassword(String(password || ''), u.password_hash)) {
    entry.count++;
    if (entry.count >= 8) Object.assign(entry, { count: 0, until: Date.now() + 5 * 60000 });
    loginAttempts.set(req.ip, entry);
    throw fail(401, 'Usuário ou senha inválidos.');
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

// ---------- consulta pública do ticket (link compartilhado com a revenda) ----------
// Somente leitura, sem login. Sem indexação, sem cache e sem scripts.
const PUBLIC_HEADERS = {
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};
app.get('/p/:token', wrap(async (req, res) => {
  res.set(PUBLIC_HEADERS);
  const found = await shares.byToken(req.params.token);
  if (!found) return res.status(404).type('html').send(shares.expiredPage);
  res.type('html').send(shares.renderPage(found));
}));
app.get('/p/:token/anexo/:id', wrap(async (req, res) => {
  res.set(PUBLIC_HEADERS);
  let a;
  try {
    a = await shares.attachment(req.params.token, req.params.id);
  } catch (err) {
    throw err.status ? err : fail(502, 'Não foi possível buscar o anexo.');
  }
  if (!a) return res.status(404).type('html').send(shares.expiredPage);
  if (a.redirect) return res.redirect(a.redirect);
  const inlineSafe = /^image\/(png|jpe?g|gif|webp|bmp)$/i.test(a.mime) || a.mime === 'application/pdf';
  res.setHeader('Content-Type', inlineSafe ? a.mime : 'application/octet-stream');
  res.setHeader('Content-Disposition', `${inlineSafe ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.filename)}`);
  res.send(a.data);
}));

// ---------- LogMeIn Rescue (Post-to-URL) ----------
// O Rescue não faz login: o endereço leva um código secreto (Configurações → LogMeIn).
// Aceita formulário HTTP POST ou XML; responde só "OK" para não expor nada.
const LOGMEIN_PATH = '/integracoes/logmein/';
app.post(
  LOGMEIN_PATH + ':secret',
  express.urlencoded({ extended: false, limit: '2mb' }),
  express.text({ type: ['text/xml', 'application/xml', 'text/plain'], limit: '2mb' }),
  wrap(async (req, res) => {
    if (!(await logmein.checkSecret(req.params.secret))) {
      await logmein.logRejected(req.params.secret, req.get('content-type'), req.body);
      return res.status(404).type('text').send('Not found');
    }
    await logmein.receive(req.body);
    lmialert.received().catch((e) => console.error('[logmein alerta]', e.message));
    res.type('text').send('OK');
  })
);
// Endereço colado sem o código (cortado): registra a tentativa para diagnóstico.
app.post(['/integracoes/logmein', LOGMEIN_PATH], express.urlencoded({ extended: false, limit: '2mb' }), wrap(async (req, res) => {
  await logmein.logRejected('', req.get('content-type'), req.body);
  res.status(404).type('text').send('Not found');
}));
app.get(LOGMEIN_PATH + ':secret', wrap(async (req, res) => {
  if (!(await logmein.checkSecret(req.params.secret))) return res.status(404).type('text').send('Not found');
  res.type('text').send('Central de Atendimentos: endereço do LogMeIn Rescue ativo (use POST).');
}));

app.use('/api', wrap(requireAuth));

// Sessões do LogMeIn que viraram rascunho de ticket.
app.get('/api/logmein', wrap(async (req, res) =>
  res.json(
    await logmein.list(req.user, {
      all: req.query.todos === '1',
      status: ['pendente', 'descartado', 'auto'].includes(req.query.status) ? req.query.status : req.query.descartadas === '1' ? 'descartado' : 'pendente',
      from: String(req.query.from || ''),
      to: String(req.query.to || ''),
    })
  )
));
app.post('/api/logmein/:id/restore', wrap(async (req, res) => res.json(await logmein.restore(req.params.id, req.user))));
app.get('/api/logmein/config', requireAdmin, wrap(async (req, res) => {
  res.json({ url: originOf(req) + LOGMEIN_PATH + (await logmein.secret()), recent: await logmein.recent(), rejected: await logmein.rejected() });
}));
app.post('/api/logmein/config/rotate', requireAdmin, wrap(async (req, res) => {
  res.json({ url: originOf(req) + LOGMEIN_PATH + (await logmein.rotateSecret()) });
}));
app.get('/api/logmein/:id', wrap(async (req, res) => res.json(await logmein.get(req.params.id, req.user))));
app.delete('/api/logmein/:id', wrap(async (req, res) => res.json(await logmein.discard(req.params.id, req.user))));
app.put('/api/logmein/:id/assign', requireAdmin, wrap(async (req, res) => res.json(await logmein.assign(req.params.id, req.body && req.body.user_id))));

// Compartilhar o ticket com a revenda (qualquer pessoa que tem acesso ao ticket).
const originOf = (req) => `${req.protocol}://${req.get('host')}`;
app.get('/api/tickets/:number/share', wrap(async (req, res) => {
  await ticketFor(req);
  res.json(await shares.info(req.params.number, originOf(req)));
}));
app.post('/api/tickets/:number/share', wrap(async (req, res) => {
  await ticketFor(req);
  res.json(await shares.share(req.params.number, req.user, originOf(req)));
}));
app.delete('/api/tickets/:number/share', wrap(async (req, res) => {
  await ticketFor(req);
  res.json(await shares.revoke(req.params.number, req.user));
}));
app.post('/api/tickets/:number/share/email', wrap(async (req, res) => {
  await ticketFor(req);
  res.json(await shares.email(req.params.number, req.body && req.body.to, req.user, originOf(req)));
}));

app.get('/api/me', (req, res) => res.json(req.user));

app.get('/api/meta', wrap(async (req, res) => {
  // `categories`/`channels` (só nomes) mantidos para telas abertas antes da atualização.
  const c = await catalog.list();
  res.json({
    statuses: STATUSES,
    priorities: PRIORITIES,
    revendaInfo: REVENDA_INFO,
    revendaResolucao: REVENDA_RESOLUCAO,
    channels: c.channels.map((x) => x.name),
    categories: c.categories.filter((x) => x.sector_id === Number(req.user.sector_id)).map((x) => x.name),
  });
}));

// ---------- cadastros: setores, canais, categorias, subcategorias ----------
app.get('/api/catalog', wrap(async (req, res) => res.json(await catalog.list())));
app.post('/api/catalog', requireAdmin, wrap(async (req, res) => res.json(await catalog.create(req.body))));
app.put('/api/catalog/:id', requireAdmin, wrap(async (req, res) => {
  await catalog.rename(req.params.id, req.body.name);
  res.json({ ok: true });
}));
app.post('/api/catalog/:id/move', requireAdmin, wrap(async (req, res) => {
  await catalog.move(req.params.id, req.body.dir);
  res.json({ ok: true });
}));
app.delete('/api/catalog/:id', requireAdmin, wrap(async (req, res) => {
  await catalog.remove(req.params.id);
  res.json({ ok: true });
}));
app.post('/api/sectors', requireAdmin, wrap(async (req, res) => res.json(await catalog.createSector(req.body.name))));
app.put('/api/sectors/:id', requireAdmin, wrap(async (req, res) => {
  await catalog.renameSector(req.params.id, req.body.name);
  res.json({ ok: true });
}));

// ---------- usuários ----------
app.get('/api/users', wrap(async (req, res) => {
  res.json(await db.all('SELECT id, name, username, email, role, trello_username, active, sector_id, teams, logmein_tech_id, conectdesk_name FROM users ORDER BY name'));
}));

// ID do técnico no LogMeIn Rescue: único por pessoa (é por ele que a sessão chega ao técnico certo).
async function cleanLogmeinId(v, exceptId = 0) {
  const id = String(v || '').trim().slice(0, 50);
  if (!id) return null;
  if (await db.one('SELECT id FROM users WHERE logmein_tech_id = ? AND id <> ?', [id, exceptId])) throw fail(400, `O ID do LogMeIn ${id} já está em outro cadastro da equipe.`);
  return id;
}

// Nome do técnico no ConectDesk (a API identifica o técnico só pelo nome); vazio = usa o nome do cadastro.
const cleanCdName = (v) => String(v || '').trim().slice(0, 120) || null;

// Equipes que recebem por e-mail os tickets encaminhados (Qualidade / Desenvolvimento).
const TEAM_KEYS = ['qualidade', 'desenvolvimento'];
const cleanTeams = (v) => {
  const list = (Array.isArray(v) ? v : String(v || '').split(',')).map((s) => String(s).trim()).filter((s) => TEAM_KEYS.includes(s));
  return list.length ? [...new Set(list)].join(',') : null;
};

async function validSector(id) {
  if (!Number(id) || !(await catalog.sectorExists(id))) throw fail(400, 'Selecione o setor.');
  return Number(id);
}

app.post('/api/users', requireAdmin, wrap(async (req, res) => {
  const { name, email, password, role, trello_username, sector_id } = req.body;
  if (!name || !email || !password || password.length < 8) throw fail(400, 'Preencha nome, usuário, e-mail e senha (mín. 8 caracteres).');
  const username = validUsername(req.body.username);
  await usernameFree(username);
  if (await db.one('SELECT id FROM users WHERE email = ?', [email.trim().toLowerCase()])) throw fail(400, 'E-mail já cadastrado.');
  const sid = await validSector(sector_id);
  if (trello_username) await validateTrelloUser(trello_username);
  const logmeinId = await cleanLogmeinId(req.body.logmein_tech_id);
  await db.all(
    'INSERT INTO users (name, username, email, password_hash, role, trello_username, sector_id, teams, logmein_tech_id, conectdesk_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [name.trim(), username, email.trim().toLowerCase(), auth.hashPassword(password), role === 'admin' ? 'admin' : 'agente', cleanTrello(trello_username), sid, cleanTeams(req.body.teams), logmeinId, cleanCdName(req.body.conectdesk_name), now()]
  );
  conectdesk.clearUserCache();
  res.json({ ok: true });
}));

app.put('/api/users/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const isSelf = id === req.user.id;
  if (!isSelf && req.user.role !== 'admin') throw fail(403, 'Apenas administradores.');
  const { name, role, trello_username, active, password, sector_id } = req.body;
  if (trello_username) await validateTrelloUser(trello_username);
  const u = await db.one('SELECT * FROM users WHERE id = ?', [id]);
  if (!u) throw fail(404, 'Usuário não encontrado.');
  const canAdmin = req.user.role === 'admin' && !isSelf;
  // Setor: administradores definem o de qualquer pessoa (inclusive o próprio, que é só o padrão de visão).
  const sid = req.user.role === 'admin' && sector_id !== undefined ? await validSector(sector_id) : u.sector_id;
  // Usuário de login: só administradores alteram.
  if (req.user.role === 'admin' && req.body.username !== undefined) {
    const username = validUsername(req.body.username);
    if (username !== u.username) {
      await usernameFree(username, id);
      await db.all('UPDATE users SET username = ? WHERE id = ?', [username, id]);
    }
  }
  // E-mail: só administradores alteram (é por ele que o técnico do ConectDesk é reconhecido).
  if (req.user.role === 'admin' && req.body.email !== undefined) {
    const email = String(req.body.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw fail(400, 'E-mail inválido.');
    if (email !== String(u.email || '').toLowerCase()) {
      if (await db.one('SELECT id FROM users WHERE email = ? AND id <> ?', [email, id])) throw fail(400, 'E-mail já cadastrado para outra pessoa.');
      await db.all('UPDATE users SET email = ? WHERE id = ?', [email, id]);
    }
  }
  await db.all('UPDATE users SET name = ?, trello_username = ?, role = ?, active = ?, sector_id = ? WHERE id = ?', [
    (name || u.name).trim(),
    trello_username !== undefined ? cleanTrello(trello_username) : u.trello_username,
    canAdmin && role ? (role === 'admin' ? 'admin' : 'agente') : u.role,
    canAdmin && active !== undefined ? (active ? 1 : 0) : u.active,
    sid,
    id,
  ]);
  if (req.user.role === 'admin' && req.body.teams !== undefined) await db.all('UPDATE users SET teams = ? WHERE id = ?', [cleanTeams(req.body.teams), id]);
  if (req.user.role === 'admin' && req.body.logmein_tech_id !== undefined)
    await db.all('UPDATE users SET logmein_tech_id = ? WHERE id = ?', [await cleanLogmeinId(req.body.logmein_tech_id, id), id]);
  if (req.user.role === 'admin' && req.body.conectdesk_name !== undefined) await db.all('UPDATE users SET conectdesk_name = ? WHERE id = ?', [cleanCdName(req.body.conectdesk_name), id]);
  conectdesk.clearUserCache();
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
  const scope = ticketScope(req);
  if (scope) where.push(scope.sql) && params.push(...scope.params);
  if (status) where.push('t.status = ?') && params.push(status);
  if (open === '1') where.push(`t.status NOT IN (${CLOSED_SQL})`);
  if (priority) where.push('t.priority = ?') && params.push(priority);
  if (assignee === 'me') where.push('t.assignee_id = ?') && params.push(req.user.id);
  else if (assignee === 'none') where.push('t.assignee_id IS NULL');
  else if (assignee) where.push('t.assignee_id = ?') && params.push(Number(assignee));
  if (client) where.push('t.client_id = ?') && params.push(Number(client));
  if (req.query.revenda === '1') where.push('t.is_revenda = 1');
  // Período pela data de abertura (AAAA-MM-DD, horário de Brasília).
  const { from, to } = req.query;
  if (/^\d{4}-\d{2}-\d{2}$/.test(from || '')) where.push('t.created_at >= ?') && params.push(new Date(`${from}T00:00:00-03:00`).toISOString());
  if (/^\d{4}-\d{2}-\d{2}$/.test(to || '')) where.push('t.created_at <= ?') && params.push(new Date(`${to}T23:59:59.999-03:00`).toISOString());
  if (q) {
    const like = `%${String(q).trim().toLowerCase()}%`;
    const conds = ['t.number LIKE ?', 'LOWER(t.title) LIKE ?', 'LOWER(c.nome_fantasia) LIKE ?', 'LOWER(c.razao_social) LIKE ?', 'LOWER(t.requester_name) LIKE ?', 'LOWER(t.session_id) LIKE ?'];
    params.push(like, like, like, like, like, like);
    // CNPJ: com ou sem pontuação (04.352.416/0001-20 ou 04352416000120), também parcial.
    const digits = String(q).replace(/\D/g, '');
    if (digits.length >= 5 && /^[\d.\/\-\s]+$/.test(String(q).trim())) {
      conds.push("REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(c.cnpj, ''), '.', ''), '/', ''), '-', ''), ' ', '') LIKE ?");
      params.push(`%${digits}%`);
    }
    where.push(`(${conds.join(' OR ')})`);
  }
  const rows = await db.all(
    `SELECT t.id, t.number, t.title, t.status, t.priority, t.category, t.subcategory, t.created_at, t.updated_at, t.trello_card_url,
            t.sector_id, t.is_revenda, t.end_client, c.nome_fantasia, c.cnpj, a.name AS assignee_name
       FROM tickets t JOIN clients c ON c.id = t.client_id LEFT JOIN users a ON a.id = t.assignee_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY t.updated_at DESC LIMIT 500`,
    params
  );
  res.json(rows);
}));

app.get('/api/tickets/stats', wrap(async (req, res) => {
  const scope = ticketScope(req, '');
  const sw = scope ? ` AND ${scope.sql}` : '';
  const sp = scope ? scope.params : [];
  const rows = await db.all(`SELECT status, CAST(COUNT(*) AS INTEGER) AS n FROM tickets WHERE 1 = 1${sw} GROUP BY status`, sp);
  const mine = await db.one(`SELECT CAST(COUNT(*) AS INTEGER) AS n FROM tickets WHERE assignee_id = ? AND status NOT IN (${CLOSED_SQL})${sw}`, [req.user.id, ...sp]);
  const unassigned = await db.one(`SELECT CAST(COUNT(*) AS INTEGER) AS n FROM tickets WHERE assignee_id IS NULL AND status NOT IN (${CLOSED_SQL})${sw}`, sp);
  const today = await db.one(`SELECT CAST(COUNT(*) AS INTEGER) AS n FROM tickets WHERE number LIKE ?${sw}`, [dayPrefix() + '%', ...sp]);
  const byAssignee = await db.all(
    `SELECT assignee_id, status, CAST(COUNT(*) AS INTEGER) AS n FROM tickets WHERE 1 = 1${sw} GROUP BY assignee_id, status`,
    sp
  );
  res.json({
    byStatus: Object.fromEntries(rows.map((r) => [r.status, r.n])),
    byAssignee,
    mine: mine.n,
    unassigned: unassigned.n,
    today: today.n,
    logmein: await logmein.pendingCount(req.user),
    ...(req.user.role === 'admin' ? { lmiAlert: await lmialert.status().then((a) => (a.active ? { since: a.since, rescueCount: a.rescueCount } : null)).catch(() => null) } : {}),
  });
}));

function dayPrefix() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: process.env.APP_TZ || 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date())
    .replace(/-/g, '');
}

// ---------- administração: relatórios e encerramento em lote ----------
app.get('/api/reports', requireAdmin, wrap(async (req, res) => {
  const { from, to, assignee } = req.query;
  res.json(await reports.report({ from, to, assignee, sector: sectorScope(req) }));
}));
// Relatórios da gestão (7 abas). revenda=separar (padrão) deixa os atendimentos de revenda fora dos números do suporte.
app.get('/api/reports/gestao', requireAdmin, wrap(async (req, res) => {
  const { from, to, assignee, module, channel, revenda, origem } = req.query;
  res.json(
    await reports.gestao({
      from,
      to,
      assignee,
      module,
      channel,
      revenda: revenda === 'incluir' ? 'incluir' : 'separar',
      origem: ['logmein', 'conectdesk'].includes(origem) ? origem : '',
      sector: sectorScope(req),
    })
  );
}));

// ---------- API de relatórios do LogMeIn Rescue (desistências e histórico das sessões) ----------
// A senha do Rescue é usada só para pedir o código de acesso e não é guardada.
app.get('/api/settings/rescue', requireAdmin, wrap(async (req, res) => res.json(await rescue.config())));
app.post('/api/settings/rescue', requireAdmin, wrap(async (req, res) => {
  const { email, pwd, node } = req.body || {};
  res.json(await rescue.authorize(email, pwd, node));
}));
app.put('/api/settings/rescue/node', requireAdmin, wrap(async (req, res) => res.json(await rescue.setNode(req.body && req.body.node))));
app.post('/api/settings/rescue/sync', requireAdmin, wrap(async (req, res) => {
  rescue.queue();
  res.json({ ok: true });
}));
// Alerta de sessões do LogMeIn paradas (horário de atendimento, tempo sem sessões).
app.get('/api/settings/lmi-alert', requireAdmin, wrap(async (req, res) => res.json(await lmialert.status())));
app.put('/api/settings/lmi-alert', requireAdmin, wrap(async (req, res) => {
  await lmialert.saveConfig(req.body || {});
  res.json(await lmialert.status());
}));
app.delete('/api/settings/rescue', requireAdmin, wrap(async (req, res) => res.json(await rescue.disconnect())));

// ---------- ConectDesk (API de integração, somente leitura) ----------
// A chave é colada pelo administrador, testada e guardada no banco; nunca volta para a tela.
app.get('/api/settings/conectdesk', requireAdmin, wrap(async (req, res) => res.json(await conectdesk.config())));
app.post('/api/settings/conectdesk', requireAdmin, wrap(async (req, res) => res.json(await conectdesk.connect(req.body && req.body.key, req.body && req.body.base))));
app.post('/api/settings/conectdesk/sync', requireAdmin, wrap(async (req, res) => {
  conectdesk.queue();
  res.json({ ok: true });
}));
app.delete('/api/settings/conectdesk', requireAdmin, wrap(async (req, res) => res.json(await conectdesk.disconnect())));

// Dashboards escolhidos por usuário (Painel e Relatórios): lista ordenada de ids de widgets,
// o formato de cada um (ex.: { serie: 'linhas' }) e a largura (ex.: { serie: 'half' }).
const PREF_PAGES = ['painel', 'relatorios'];
const WIDGET_IDS = ['serie', 'matriz', 'tecnico', 'status', 'aging', 'categoria', 'canal', 'clientes', 'recentes'];
const prefKey = (req, kind) => `${kind}:${req.user.id}:${req.params.page}`;
app.get('/api/prefs/:page', wrap(async (req, res) => {
  if (!PREF_PAGES.includes(req.params.page)) throw fail(404, 'Página inválida.');
  const raw = await db.getSetting(prefKey(req, 'prefs'));
  const views = await db.getSetting(prefKey(req, 'views'));
  const sizes = await db.getSetting(prefKey(req, 'sizes'));
  res.json({ widgets: raw ? JSON.parse(raw) : null, views: views ? JSON.parse(views) : {}, sizes: sizes ? JSON.parse(sizes) : {} });
}));
app.put('/api/prefs/:page', wrap(async (req, res) => {
  if (!PREF_PAGES.includes(req.params.page)) throw fail(404, 'Página inválida.');
  const body = req.body || {};
  if (body.views !== undefined) {
    if (!body.views || typeof body.views !== 'object' || Array.isArray(body.views)) throw fail(400, 'Formato inválido.');
    const clean = {};
    for (const [id, v] of Object.entries(body.views)) if (WIDGET_IDS.includes(id) && /^[a-z]{3,12}$/.test(v)) clean[id] = v;
    await db.setSetting(prefKey(req, 'views'), JSON.stringify(clean));
  }
  if (body.sizes !== undefined) {
    if (!body.sizes || typeof body.sizes !== 'object' || Array.isArray(body.sizes)) throw fail(400, 'Tamanho inválido.');
    const clean = {};
    for (const [id, v] of Object.entries(body.sizes)) if (WIDGET_IDS.includes(id) && (v === 'full' || v === 'half')) clean[id] = v;
    await db.setSetting(prefKey(req, 'sizes'), JSON.stringify(clean));
  }
  if (body.widgets === null) {
    await db.all('DELETE FROM settings WHERE key IN (?, ?, ?)', [prefKey(req, 'prefs'), prefKey(req, 'views'), prefKey(req, 'sizes')]);
  } else if (body.widgets !== undefined) {
    if (!Array.isArray(body.widgets)) throw fail(400, 'Lista inválida.');
    const clean = [...new Set(body.widgets.filter((w) => WIDGET_IDS.includes(w)))];
    await db.setSetting(prefKey(req, 'prefs'), JSON.stringify(clean));
  }
  res.json({ ok: true });
}));

app.get('/api/admin/bulk/preview', requireAdmin, wrap(async (req, res) => {
  res.json(
    await tickets.bulkPreview({
      sector: sectorScope(req),
      statuses: String(req.query.statuses || '').split(',').filter(Boolean),
      days: req.query.days,
      assignee: req.query.assignee,
    })
  );
}));

app.post('/api/admin/bulk/close', requireAdmin, wrap(async (req, res) => {
  const { numbers, target, reason } = req.body || {};
  if (!Array.isArray(numbers) || !numbers.length) throw fail(400, 'Nenhum ticket selecionado.');
  if (numbers.length > 50) throw fail(400, 'Envie no máximo 50 tickets por vez.');
  res.json(await tickets.bulkClose(numbers, target, reason, req.user));
}));

// Reserva o próximo número ao abrir a tela de novo ticket (aparece no formulário).
app.post('/api/tickets/reserve', wrap(async (req, res) => {
  res.json({ number: await tickets.reserveTicketNumber(req.user) });
}));

// Descarta a reserva (abertura cancelada / saiu da tela). O número não é reutilizado.
app.post('/api/tickets/reserve/release', wrap(async (req, res) => {
  await tickets.releaseTicketNumber(req.body && req.body.number, req.user);
  res.json({ ok: true });
}));

app.post('/api/tickets', upload.array('files'), wrap(async (req, res) => {
  // Aberto a partir de uma sessão do LogMeIn: o rascunho precisa ser do usuário e estar pendente.
  const draft = req.body.logmein_draft ? await logmein.checkDraft(req.body.logmein_draft, req.user) : null;
  const number = await tickets.createTicket(req.body, fixNames(req.files), req.user);
  if (draft) await logmein.markConverted(draft.id, number);
  else await logmein.linkManual(req.user, number);
  res.json({ number, reserved: String(req.body.reserved_number || '') === number });
}));

app.get('/api/tickets/:number', wrap(async (req, res) => {
  res.json(await ticketFor(req));
}));

app.put('/api/tickets/:number', wrap(async (req, res) => {
  await ticketFor(req);
  await tickets.updateTicket(req.params.number, req.body, req.user);
  res.json({ ok: true });
}));

app.post('/api/tickets/:number/actions', upload.array('files'), wrap(async (req, res) => {
  await ticketFor(req);
  await tickets.addAction(
    req.params.number,
    { body: req.body.body, internal: req.body.internal === '1', status: req.body.status || null, links: req.body.links },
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
  const current = await ticketFor(req);
  if (!(await trello.isReady(current.sector_id))) throw fail(400, 'O quadro do Trello deste setor não está configurado. Veja Configurações.');
  await tickets.createTrelloCard(req.params.number);
  const t = await tickets.getTicket(req.params.number);
  if (!t.trello_card_id) throw fail(502, t.trello_error || 'Falha ao criar o card.');
  res.json({ ok: true });
}));

app.get('/api/attachments/:id', wrap(async (req, res) => {
  const ref = await db.one('SELECT t.number FROM attachments a JOIN tickets t ON t.id = a.ticket_id WHERE a.id = ?', [Number(req.params.id)]);
  const owner = ref && (await tickets.getTicket(ref.number));
  if (!owner || !tickets.canAccess(req.user, owner)) throw fail(404, 'Anexo não encontrado.');
  const link = owner.attachments.find((x) => x.id === Number(req.params.id) && x.url);
  if (link) return res.redirect(link.url); // anexo do tipo link (vídeo no OneDrive etc.)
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
  const scope = ticketScope(req);
  // Filtros opcionais: período de abertura (from/to, AAAA-MM-DD, horário de Brasília) e responsável.
  const exportWhere = [];
  const exportParams = [];
  if (scope) exportWhere.push(scope.sql) && exportParams.push(...scope.params);
  if (req.query.revenda === '1') exportWhere.push('t.is_revenda = 1');
  const { from, to, assignee } = req.query;
  if (/^\d{4}-\d{2}-\d{2}$/.test(from || '')) exportWhere.push('t.created_at >= ?') && exportParams.push(new Date(`${from}T00:00:00-03:00`).toISOString());
  if (/^\d{4}-\d{2}-\d{2}$/.test(to || '')) exportWhere.push('t.created_at <= ?') && exportParams.push(new Date(`${to}T23:59:59.999-03:00`).toISOString());
  if (assignee === 'none') exportWhere.push('t.assignee_id IS NULL');
  else if (Number(assignee)) exportWhere.push('t.assignee_id = ?') && exportParams.push(Number(assignee));
  const rows = await db.all(
    `SELECT t.number, s.name AS setor, c.nome_fantasia, t.title, t.status, t.priority, t.category, t.subcategory, t.channel,
            t.session_id, t.requester_name, a.name AS responsavel, t.created_at, t.closed_at, t.trello_card_url,
            t.is_revenda, t.end_client, t.revenda_info, t.revenda_resolucao
       FROM tickets t JOIN clients c ON c.id = t.client_id LEFT JOIN users a ON a.id = t.assignee_id
       LEFT JOIN sectors s ON s.id = t.sector_id
      ${exportWhere.length ? 'WHERE ' + exportWhere.join(' AND ') : ''} ORDER BY t.number`,
    exportParams
  );
  const header = ['Ticket', 'Setor', 'Cliente', 'Título', 'Status', 'Prioridade', 'Categoria', 'Subcategoria', 'Canal', 'ID sessão (LogMeIn/ConectDesk)', 'Solicitante', 'Responsável', 'Aberto em', 'Concluído em', 'Card Trello', 'Atendimento de revenda', 'Cliente final', 'Revenda trouxe o problema e o que já tentou', 'Como foi resolvido'];
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const date = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { timeZone: process.env.APP_TZ || 'America/Sao_Paulo' }) : '');
  const label = (list, k) => (list.find((x) => x.key === k) || { label: k }).label;
  const data = rows.map((r) => ({
    ...r,
    status: label(STATUSES, r.status),
    priority: label(PRIORITIES, r.priority),
    created_at: date(r.created_at),
    closed_at: date(r.closed_at),
    is_revenda: Number(r.is_revenda) ? 'Sim' : 'Não',
    revenda_info: r.revenda_info ? label(REVENDA_INFO, r.revenda_info) : '',
    revenda_resolucao: r.revenda_resolucao ? label(REVENDA_RESOLUCAO, r.revenda_resolucao) : '',
  }));
  const csv = [header, ...data.map((r) => Object.values(r))].map((r) => r.map(esc).join(';')).join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="atendimentos-${dayPrefix()}.csv"`);
  res.send('﻿' + csv);
}));

// ---------- e-mails (Brevo) ----------
app.get('/api/settings/email', requireAdmin, wrap(async (req, res) => {
  const c = await mailer.config();
  const teams = await db.all("SELECT name, teams FROM users WHERE active = 1 AND teams IS NOT NULL AND teams <> '' ORDER BY name");
  res.json({ configured: !!(c.key && c.senderEmail), keySet: !!c.key, senderEmail: c.senderEmail, senderName: c.senderName, fromEnv: c.fromEnv, teams });
}));
app.put('/api/settings/email', requireAdmin, wrap(async (req, res) => {
  res.json(await mailer.save(req.body || {}));
}));
app.post('/api/settings/email/test', requireAdmin, wrap(async (req, res) => {
  await mailer.send({
    to: [{ email: req.user.email, name: req.user.name }],
    subject: 'Teste de e-mail — Central de Atendimentos',
    html: '<p>Este é um e-mail de teste da <b>Central de Atendimentos</b>. Se chegou, o envio para as equipes de Qualidade e Desenvolvimento está funcionando.</p>',
    text: 'E-mail de teste da Central de Atendimentos. Se chegou, o envio para as equipes de Qualidade e Desenvolvimento está funcionando.',
  });
  res.json({ ok: true, to: req.user.email });
}));

// ---------- Trello ----------
app.get('/api/settings/trello', wrap(async (req, res) => {
  const { key, token } = await trello.credentials();
  const boards = [];
  for (const s of await db.all('SELECT id, name FROM sectors ORDER BY sort, id')) boards.push({ sector_id: s.id, sector_name: s.name, ...(await trello.boardInfo(s.id)) });
  res.json({
    keySet: !!key,
    tokenSet: !!token,
    fromEnv: !!(process.env.TRELLO_KEY && process.env.TRELLO_TOKEN),
    key: req.user.role === 'admin' ? key || '' : '',
    lastSync: await db.getSetting('trello_last_sync'),
    boards,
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
  const sid = await validSector(req.body.sector_id);
  const sector = await db.one('SELECT name FROM sectors WHERE id = ?', [sid]);
  const name = String(req.body.name || `${sector.name} — Atendimentos`).trim();
  // Aceita o ID, o link curto ou a URL completa (trello.com/b/<link>/nome).
  const raw = String(req.body.existingBoardId || '').trim();
  const existingBoardId = (raw.match(/trello\.com\/b\/([^/?#]+)/) || [])[1] || raw || null;
  const board = await trello.setupBoard({ name, existingBoardId, sid });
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
  // Status novos ganham sua lista nos quadros já configurados (ex.: "Atendimentos externos concluídos").
  db.all('SELECT id FROM sectors')
    .then(async (sectors) => {
      for (const s of sectors) {
        const created = await trello.ensureLists(s.id);
        if (created.length) console.log(`[trello] setor ${s.id}: lista(s) criada(s): ${created.join(', ')}`);
        const renamed = await trello.renameLegacyLists(s.id);
        if (renamed.length) console.log(`[trello] setor ${s.id}: lista(s) renomeada(s): ${renamed.join('; ')}`);
      }
    })
    .catch((e) => console.error('[trello] listas:', e.message));
  // Anexos que já estão no Trello não ocupam mais espaço no banco.
  tickets
    .purgeUploadedAttachments()
    .then((n) => n && console.log(`[anexos] ${n} anexo(s) já no Trello removidos do banco.`))
    .catch((e) => console.error('[anexos]', e.message));
  const minutes = Number(process.env.TRELLO_SYNC_MINUTES || 2);
  if (minutes > 0) {
    setInterval(() => tickets.syncFromTrello().catch((e) => console.error('[trello sync]', e.message)), minutes * 60000);
  }
  // Sessões do LogMeIn sem registro há 7 dias sem movimentação: descarte automático (ao iniciar e a cada hora).
  const expire = () =>
    logmein
      .expireStale()
      .then((n) => n && console.log(`[logmein] ${n} sessão(ões) sem registro há 7 dias descartada(s) automaticamente.`))
      .catch((e) => console.error('[logmein]', e.message));
  expire();
  setInterval(expire, 3600000);
  // API do Rescue: sessões e desistências (últimos 2 dias; na primeira vez, histórico de 60 dias) a cada hora.
  // Sessões do LogMeIn paradas no horário de atendimento: confere a cada 10 minutos.
  const lmiCheck = () => lmialert.check().catch((e) => console.error('[logmein alerta]', e.message));
  setTimeout(lmiCheck, 60000);
  setInterval(lmiCheck, 600000);
  setTimeout(rescue.queue, 30000);
  setInterval(rescue.queue, 3600000);
  // ConectDesk: atendimentos alterados (rascunhos, conversa e relatórios) a cada 2 minutos; na primeira vez, 60 dias.
  // Atendimento novo também conta como sessão recebida para o alerta de sessões paradas.
  conectdesk.setOnArrival(() => lmialert.received().catch((e) => console.error('[logmein alerta]', e.message)));
  setTimeout(conectdesk.queue, 20000);
  setInterval(conectdesk.queue, Number(process.env.CONECTDESK_SYNC_MINUTES || 2) * 60000);
});
