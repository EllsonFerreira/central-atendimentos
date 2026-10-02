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
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
`;

const all = (sql, params) => driver.all(sql, params);
const one = async (sql, params) => (await driver.all(sql, params))[0] || null;

async function init() {
  await driver.exec(SCHEMA);
}

async function getSetting(key) {
  const row = await one('SELECT value FROM settings WHERE key = ?', [key]);
  return row ? row.value : null;
}

async function setSetting(key, value) {
  await all('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [key, value]);
}

module.exports = { init, all, one, getSetting, setSetting, usePg };
