// Camada de banco: PostgreSQL quando DATABASE_URL existe (produção / Supabase),
// SQLite embutido do Node quando não existe (testes locais).
// As queries usam "?" como placeholder nos dois casos.
const path = require('path');
const fs = require('fs');

const usePg = !!process.env.DATABASE_URL;
let driver;

if (usePg) {
  const { Pool } = require('pg');
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.PGSSL === 'disable' ? false : { rejectUnauthorized: false },
    max: 5,
  });
  driver = {
    async all(sql, params = []) {
      let i = 0;
      const text = sql.replace(/\?/g, () => '$' + ++i);
      return (await pool.query(text, params)).rows;
    },
    async exec(sql) {
      await pool.query(sql);
    },
  };
} else {
  const { DatabaseSync } = require('node:sqlite');
  const file = process.env.SQLITE_FILE || path.join(__dirname, '..', 'data', 'suporte.db');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  const norm = (v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);
  driver = {
    async all(sql, params = []) {
      return db.prepare(sql).all(...params.map(norm));
    },
    async exec(sql) {
      db.exec(sql);
    },
  };
}

const ID = usePg ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
const BLOB = usePg ? 'BYTEA' : 'BLOB';

// Sessões do LogMeIn Rescue: um registro (rascunho) por técnico em cada sessão — o mesmo ID de sessão se repete
// quando ela passa de um técnico para outro.
const LOGMEIN_TABLE = `CREATE TABLE IF NOT EXISTS logmein_sessions (
  id ${ID},
  session_id TEXT NOT NULL,
  tech_id TEXT,
  tech_name TEXT,
  user_id INTEGER REFERENCES users(id),
  customer_name TEXT,
  customer_fields TEXT,
  client_id INTEGER REFERENCES clients(id),
  notes TEXT,
  work_time TEXT,
  raw TEXT,
  status TEXT NOT NULL DEFAULT 'pendente',
  ticket_number TEXT,
  transferred_by TEXT,
  chat_logged INTEGER NOT NULL DEFAULT 0,
  discard_reason TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id ${ID},
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'agente',
  trello_username TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS clients (
  id ${ID},
  nome_fantasia TEXT NOT NULL,
  razao_social TEXT,
  cnpj TEXT,
  contato TEXT,
  telefone TEXT,
  email TEXT,
  observacoes TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ticket_counters (
  day TEXT PRIMARY KEY,
  seq INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tickets (
  id ${ID},
  number TEXT NOT NULL UNIQUE,
  client_id INTEGER NOT NULL REFERENCES clients(id),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  category TEXT,
  priority TEXT NOT NULL DEFAULT 'media',
  status TEXT NOT NULL DEFAULT 'em_analise',
  channel TEXT,
  requester_name TEXT,
  requester_contact TEXT,
  assignee_id INTEGER REFERENCES users(id),
  created_by INTEGER REFERENCES users(id),
  trello_card_id TEXT,
  trello_card_url TEXT,
  trello_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status);
CREATE INDEX IF NOT EXISTS idx_tickets_client ON tickets(client_id);
CREATE TABLE IF NOT EXISTS ticket_followers (
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY (ticket_id, user_id)
);
CREATE TABLE IF NOT EXISTS ticket_actions (
  id ${ID},
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id),
  type TEXT NOT NULL,
  internal INTEGER NOT NULL DEFAULT 0,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_actions_ticket ON ticket_actions(ticket_id);
CREATE TABLE IF NOT EXISTS attachments (
  id ${ID},
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  action_id INTEGER REFERENCES ticket_actions(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  data ${BLOB} NOT NULL,
  trello_attachment_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attachments_ticket ON attachments(ticket_id);
CREATE TABLE IF NOT EXISTS ticket_shares (
  id ${ID},
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_ticket_shares_ticket ON ticket_shares(ticket_id);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS sectors (
  id ${ID},
  name TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ticket_reservations (
  number TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
${LOGMEIN_TABLE}
CREATE INDEX IF NOT EXISTS idx_logmein_user ON logmein_sessions(user_id, status);
CREATE TABLE IF NOT EXISTS rescue_sessions (
  id ${ID},
  area TEXT NOT NULL,
  session_id TEXT NOT NULL,
  start_at TEXT NOT NULL,
  end_at TEXT,
  status TEXT,
  tech_id TEXT,
  tech_name TEXT,
  channel TEXT,
  waiting_sec INTEGER,
  active_sec INTEGER,
  work_sec INTEGER,
  total_sec INTEGER,
  raw TEXT,
  synced_at TEXT NOT NULL,
  UNIQUE (area, session_id, start_at)
);
CREATE INDEX IF NOT EXISTS idx_rescue_start ON rescue_sessions(area, start_at);
CREATE TABLE IF NOT EXISTS conectdesk_sessions (
  id TEXT PRIMARY KEY,
  numero TEXT,
  status TEXT,
  setor TEXT,
  grupo TEXT,
  tecnico TEXT,
  cliente TEXT,
  problema TEXT,
  criado_em TEXT NOT NULL,
  inicio TEXT,
  fim TEXT,
  espera_sec INTEGER,
  atendimento_sec INTEGER,
  avaliacao TEXT,
  tecnicos TEXT,
  alterado_em TEXT,
  synced_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conectdesk_criado ON conectdesk_sessions(criado_em);
CREATE TABLE IF NOT EXISTS catalog (
  id ${ID},
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  parent_id INTEGER REFERENCES catalog(id) ON DELETE CASCADE,
  sector_id INTEGER REFERENCES sectors(id),
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
`;

const all = (sql, params) => driver.all(sql, params);
const one = async (sql, params) => (await driver.all(sql, params))[0] || null;

async function addColumn(table, column, type) {
  if (usePg) return driver.exec(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} ${type}`);
  const cols = await all(`PRAGMA table_info(${table})`);
  if (!cols.some((c) => c.name === column)) await driver.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}

// Cadastros iniciais (só quando as tabelas estão vazias).
const DEFAULT_SECTORS = ['Suporte Técnico', 'Suporte Fiscal'];
const DEFAULT_CHANNELS = ['Telefone', 'WhatsApp', 'E-mail', 'Chat', 'Acesso remoto', 'Presencial'];
const DEFAULT_CATEGORIES = {
  1: ['Dúvida', 'Erro / Falha', 'Instalação / Configuração', 'Solicitação', 'Melhoria', 'Treinamento', 'Outros'],
  2: ['SPED Fiscal (EFD ICMS/IPI)', 'SPED Contribuições', 'EFD-Reinf', 'DRE / Balanço', 'Lançamento de notas', 'Apuração de impostos', 'Dúvida fiscal', 'Outros'],
};

async function init() {
  await driver.exec(SCHEMA);
  await addColumn('tickets', 'sector_id', 'INTEGER');
  await addColumn('tickets', 'subcategory', 'TEXT');
  await addColumn('tickets', 'session_id', 'TEXT'); // ID da sessão de acesso remoto (LogMeIn)
  await addColumn('users', 'sector_id', 'INTEGER');
  await addColumn('users', 'username', 'TEXT'); // login (o e-mail continua no cadastro)
  await addColumn('attachments', 'url', 'TEXT'); // anexo do tipo link (ex.: vídeo grande no OneDrive)
  await addColumn('tickets', 'is_revenda', 'INTEGER NOT NULL DEFAULT 0'); // atendimento de revenda
  await addColumn('tickets', 'end_client', 'TEXT'); // cliente final atendido pela revenda (opcional)
  await addColumn('users', 'teams', 'TEXT'); // equipes que recebem tickets por e-mail: "qualidade,desenvolvimento"
  await addColumn('users', 'logmein_tech_id', 'TEXT'); // ID do técnico no LogMeIn Rescue (liga as sessões ao técnico)
  await addColumn('logmein_sessions', 'transferred_by', 'TEXT'); // técnico anterior quando a sessão muda de técnico
  await addColumn('logmein_sessions', 'chat_logged', 'INTEGER NOT NULL DEFAULT 0'); // conversa já registrada no ticket
  await addColumn('logmein_sessions', 'discard_reason', 'TEXT');
  await addColumn('tickets', 'revenda_info', 'TEXT'); // revenda trouxe o problema e o que já tentou: sim / parcial / nao
  await addColumn('logmein_sessions', 'source', 'TEXT'); // origem da sessão: NULL = LogMeIn, 'conectdesk' = ConectDesk
  await addColumn('users', 'conectdesk_name', 'TEXT'); // nome do técnico no ConectDesk, quando diferente do nome daqui
  await addColumn('tickets', 'revenda_resolucao', 'TEXT'); // orientamos a revenda / fizemos pela revenda // descarte: 'manual' ou 'auto' (7 dias sem movimentação)
  // A primeira versão exigia ID de sessão único; agora cada técnico da sessão tem o próprio registro.
  if (usePg)
    await driver.exec(`DO $$ DECLARE r record; BEGIN
      FOR r IN SELECT conname FROM pg_constraint WHERE conrelid = 'logmein_sessions'::regclass AND contype = 'u' LOOP
        EXECUTE 'ALTER TABLE logmein_sessions DROP CONSTRAINT ' || quote_ident(r.conname);
      END LOOP; END $$`);
  else if ((await all('PRAGMA index_list(logmein_sessions)')).some((i) => i.origin === 'u')) {
    const cols = (await all('PRAGMA table_info(logmein_sessions)')).map((c) => c.name).join(', ');
    await driver.exec(`BEGIN;
      ALTER TABLE logmein_sessions RENAME TO logmein_sessions_old;
      ${LOGMEIN_TABLE}
      INSERT INTO logmein_sessions (${cols}) SELECT ${cols} FROM logmein_sessions_old;
      DROP TABLE logmein_sessions_old;
      CREATE INDEX IF NOT EXISTS idx_logmein_user ON logmein_sessions(user_id, status);
      COMMIT;`);
  }
  await driver.exec('CREATE INDEX IF NOT EXISTS idx_logmein_session ON logmein_sessions(session_id)');
  const ts = new Date().toISOString();
  if (!(await one('SELECT id FROM sectors'))) {
    for (const [i, name] of DEFAULT_SECTORS.entries()) await all('INSERT INTO sectors (name, sort, created_at) VALUES (?, ?, ?)', [name, i, ts]);
  }
  if (!(await one('SELECT id FROM catalog'))) {
    for (const [i, name] of DEFAULT_CHANNELS.entries()) {
      await all("INSERT INTO catalog (kind, name, sort, created_at) VALUES ('canal', ?, ?, ?)", [name, i, ts]);
    }
    for (const [sid, names] of Object.entries(DEFAULT_CATEGORIES)) {
      for (const [i, name] of names.entries()) {
        await all("INSERT INTO catalog (kind, name, sector_id, sort, created_at) VALUES ('categoria', ?, ?, ?, ?)", [name, Number(sid), i, ts]);
      }
    }
  }
  // Dados anteriores aos setores pertencem ao Suporte Técnico.
  const first = await one('SELECT id FROM sectors ORDER BY sort, id');
  await all('UPDATE tickets SET sector_id = ? WHERE sector_id IS NULL', [first.id]);
  await all('UPDATE users SET sector_id = ? WHERE sector_id IS NULL', [first.id]);
  await driver.exec('CREATE INDEX IF NOT EXISTS idx_tickets_sector ON tickets(sector_id)');
  // Usuários antigos (sem login): usuário = parte do e-mail antes do @ (com sufixo se repetir).
  const taken = new Set((await all('SELECT username FROM users WHERE username IS NOT NULL')).map((u) => u.username));
  for (const u of await all('SELECT id, email FROM users WHERE username IS NULL ORDER BY id')) {
    const base = normalizeUsername(String(u.email).split('@')[0]) || `usuario${u.id}`;
    let name = base;
    for (let i = 2; taken.has(name); i++) name = `${base}${i}`;
    taken.add(name);
    await all('UPDATE users SET username = ? WHERE id = ?', [name, u.id]);
  }
  await driver.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(username)');
}

// Usuário de login: minúsculas, sem acento; letras, números, ponto, hífen e sublinhado.
function normalizeUsername(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9._-]/g, '')
    .slice(0, 30);
}

async function getSetting(key) {
  const row = await one('SELECT value FROM settings WHERE key = ?', [key]);
  return row ? row.value : null;
}

async function setSetting(key, value) {
  await all('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [key, value]);
}

module.exports = { init, all, one, getSetting, setSetting, usePg, normalizeUsername };
