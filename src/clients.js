// Cadastro e importação em massa de clientes (planilha ou API de integração).
const crypto = require('crypto');
const db = require('./db');

const CLIENT_FIELDS = ['nome_fantasia', 'razao_social', 'cnpj', 'contato', 'telefone', 'email', 'observacoes'];

const digits = (s) => String(s || '').replace(/\D/g, '');
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim().replace(/\s+/g, ' ');

// CNPJ/CPF formatado; outros valores ficam como vieram.
function formatDoc(value) {
  let d = digits(value);
  // Excel guarda CNPJ/CPF como número e perde zeros à esquerda.
  if (/^\d+$/.test(String(value).trim())) {
    if (d.length === 12 || d.length === 13) d = d.padStart(14, '0');
    else if (d.length === 9 || d.length === 10) d = d.padStart(11, '0');
  }
  if (d.length === 14) return d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  if (d.length === 11) return d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
  return String(value || '').trim() || null;
}

// Limpa um registro vindo de fora: só os campos conhecidos, texto aparado.
function clean(raw) {
  const c = {};
  for (const f of CLIENT_FIELDS) {
    const v = raw[f] === undefined || raw[f] === null ? '' : String(raw[f]).trim();
    c[f] = v ? v.slice(0, f === 'observacoes' ? 2000 : 300) : null;
  }
  if (c.cnpj) c.cnpj = formatDoc(c.cnpj);
  if (!c.nome_fantasia && c.razao_social) c.nome_fantasia = c.razao_social;
  return c;
}

/**
 * Importa/atualiza clientes. Casa por CNPJ (só dígitos) e, sem CNPJ, por nome fantasia.
 * `update`: atualiza os existentes (campos vazios no arquivo não apagam dados já cadastrados).
 */
async function importClients(rows, { update = true } = {}) {
  const result = { inserted: 0, updated: 0, unchanged: 0, skipped: 0, errors: [] };
  const existing = await db.all(`SELECT id, ${CLIENT_FIELDS.join(', ')} FROM clients`);
  const byDoc = new Map();
  const byName = new Map();
  for (const c of existing) {
    if (digits(c.cnpj)) byDoc.set(digits(c.cnpj), c);
    byName.set(norm(c.nome_fantasia), c);
  }

  const toInsert = [];
  const seen = new Map();
  rows.forEach((raw, i) => {
    const c = clean(raw || {});
    if (!c.nome_fantasia) {
      result.skipped++;
      if (result.errors.length < 50) result.errors.push(`Linha ${i + 1}: sem nome fantasia/razão social.`);
      return;
    }
    const key = digits(c.cnpj) ? 'doc:' + digits(c.cnpj) : 'nome:' + norm(c.nome_fantasia);
    seen.set(key, c); // repetidos no mesmo arquivo: vale o último
  });

  const updates = [];
  for (const [key, c] of seen) {
    const match = key.startsWith('doc:') ? byDoc.get(key.slice(4)) || byName.get(norm(c.nome_fantasia)) : byName.get(key.slice(5));
    if (!match) {
      toInsert.push(c);
      continue;
    }
    if (!update) {
      result.unchanged++;
      continue;
    }
    const merged = {};
    let changed = false;
    for (const f of CLIENT_FIELDS) {
      merged[f] = c[f] !== null ? c[f] : match[f];
      if ((merged[f] || null) !== (match[f] || null)) changed = true;
    }
    if (changed) updates.push({ id: match.id, ...merged });
    else result.unchanged++;
  }

  // Inserção em lotes (poucas idas ao banco).
  const now = new Date().toISOString();
  const cols = [...CLIENT_FIELDS, 'created_at'];
  for (let i = 0; i < toInsert.length; i += 100) {
    const chunk = toInsert.slice(i, i + 100);
    const placeholders = chunk.map(() => `(${cols.map(() => '?').join(', ')})`).join(', ');
    await db.all(
      `INSERT INTO clients (${cols.join(', ')}) VALUES ${placeholders}`,
      chunk.flatMap((c) => [...CLIENT_FIELDS.map((f) => c[f]), now])
    );
    result.inserted += chunk.length;
  }
  for (const u of updates) {
    await db.all(`UPDATE clients SET ${CLIENT_FIELDS.map((f) => `${f} = ?`).join(', ')} WHERE id = ?`, [
      ...CLIENT_FIELDS.map((f) => u[f]),
      u.id,
    ]);
    result.updated++;
  }
  return result;
}

// Token da API de integração: guardado só como hash; o valor aparece uma única vez ao gerar.
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

async function generateApiToken() {
  const token = 'ca_' + crypto.randomBytes(24).toString('base64url');
  await db.setSetting('api_token_hash', hashToken(token));
  await db.setSetting('api_token_created', new Date().toISOString());
  return token;
}

async function checkApiToken(header) {
  const token = String(header || '').replace(/^Bearer\s+/i, '').trim();
  const stored = await db.getSetting('api_token_hash');
  if (!token || !stored) return false;
  const a = Buffer.from(hashToken(token));
  const b = Buffer.from(stored);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { CLIENT_FIELDS, clean, importClients, generateApiToken, checkApiToken, formatDoc };
