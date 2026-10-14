// Cadastros editáveis: setores, canais, categorias (por setor) e subcategorias (por categoria).
// Os tickets guardam o NOME escolhido, então editar/remover um item não altera tickets antigos.
const db = require('./db');

const fail = (status, message) => Object.assign(new Error(message), { status });
const now = () => new Date().toISOString();
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
// Ordem alfabética em português: ignora acentos e maiúsculas; números em ordem natural ("Caixa 2" antes de "Caixa 10").
const collator = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true });
const byName = (a, b) => collator.compare(a.name, b.name) || a.id - b.id;

async function list() {
  const sectors = await db.all('SELECT id, name, sort FROM sectors ORDER BY sort, id');
  const items = await db.all('SELECT id, kind, name, parent_id, sector_id, sort FROM catalog ORDER BY sort, id');
  const channels = items.filter((i) => i.kind === 'canal').map(({ id, name }) => ({ id, name }));
  // Categorias e subcategorias sempre em ordem alfabética (inclusive as criadas depois).
  const categories = items
    .filter((i) => i.kind === 'categoria')
    .sort(byName)
    .map((c) => ({
      id: c.id,
      name: c.name,
      sector_id: c.sector_id,
      subs: items
        .filter((s) => s.kind === 'subcategoria' && s.parent_id === c.id)
        .sort(byName)
        .map(({ id, name }) => ({ id, name })),
    }));
  return { sectors, channels, categories };
}

async function siblings(kind, { parent_id = null, sector_id = null }) {
  if (kind === 'canal') return db.all("SELECT id, name, sort FROM catalog WHERE kind = 'canal' ORDER BY sort, id");
  if (kind === 'categoria') return db.all("SELECT id, name, sort FROM catalog WHERE kind = 'categoria' AND sector_id = ? ORDER BY sort, id", [sector_id]);
  return db.all("SELECT id, name, sort FROM catalog WHERE kind = 'subcategoria' AND parent_id = ? ORDER BY sort, id", [parent_id]);
}

async function create({ kind, name, parent_id, sector_id }) {
  name = String(name || '').trim().slice(0, 120);
  if (!['canal', 'categoria', 'subcategoria'].includes(kind)) throw fail(400, 'Tipo inválido.');
  if (!name) throw fail(400, 'Informe o nome.');
  let scope = {};
  if (kind === 'categoria') {
    if (!(await db.one('SELECT id FROM sectors WHERE id = ?', [Number(sector_id)]))) throw fail(400, 'Setor inválido.');
    scope = { sector_id: Number(sector_id) };
  }
  if (kind === 'subcategoria') {
    const parent = await db.one("SELECT id, sector_id FROM catalog WHERE id = ? AND kind = 'categoria'", [Number(parent_id)]);
    if (!parent) throw fail(400, 'Categoria inválida.');
    scope = { parent_id: parent.id, sector_id: parent.sector_id };
  }
  const sibs = await siblings(kind, scope);
  if (sibs.some((s) => norm(s.name) === norm(name))) throw fail(400, `"${name}" já existe.`);
  const sort = sibs.length ? Math.max(...sibs.map((s) => s.sort)) + 1 : 0;
  const row = await db.one(
    'INSERT INTO catalog (kind, name, parent_id, sector_id, sort, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
    [kind, name, scope.parent_id || null, scope.sector_id || null, sort, now()]
  );
  return { id: row.id };
}

async function rename(id, name) {
  name = String(name || '').trim().slice(0, 120);
  if (!name) throw fail(400, 'Informe o nome.');
  const item = await db.one('SELECT id, kind, parent_id, sector_id FROM catalog WHERE id = ?', [Number(id)]);
  if (!item) throw fail(404, 'Item não encontrado.');
  const sibs = await siblings(item.kind, item);
  if (sibs.some((s) => s.id !== item.id && norm(s.name) === norm(name))) throw fail(400, `"${name}" já existe.`);
  await db.all('UPDATE catalog SET name = ? WHERE id = ?', [name, item.id]);
}

// Sobe/desce um canal entre os irmãos (categorias e subcategorias são alfabéticas).
async function move(id, dir) {
  const item = await db.one('SELECT id, kind, parent_id, sector_id FROM catalog WHERE id = ?', [Number(id)]);
  if (!item) throw fail(404, 'Item não encontrado.');
  if (item.kind !== 'canal') throw fail(400, 'Categorias e subcategorias ficam sempre em ordem alfabética.');
  const sibs = await siblings(item.kind, item);
  const i = sibs.findIndex((s) => s.id === item.id);
  const j = dir === 'up' ? i - 1 : i + 1;
  if (j < 0 || j >= sibs.length) return;
  [sibs[i], sibs[j]] = [sibs[j], sibs[i]];
  for (const [k, s] of sibs.entries()) await db.all('UPDATE catalog SET sort = ? WHERE id = ?', [k, s.id]);
}

async function remove(id) {
  await db.all('DELETE FROM catalog WHERE parent_id = ?', [Number(id)]);
  await db.all('DELETE FROM catalog WHERE id = ?', [Number(id)]);
}

async function createSector(name) {
  name = String(name || '').trim().slice(0, 80);
  if (!name) throw fail(400, 'Informe o nome do setor.');
  const all = await db.all('SELECT name, sort FROM sectors');
  if (all.some((s) => norm(s.name) === norm(name))) throw fail(400, `O setor "${name}" já existe.`);
  const row = await db.one('INSERT INTO sectors (name, sort, created_at) VALUES (?, ?, ?) RETURNING id', [
    name,
    all.length ? Math.max(...all.map((s) => s.sort)) + 1 : 0,
    now(),
  ]);
  return { id: row.id };
}

async function renameSector(id, name) {
  name = String(name || '').trim().slice(0, 80);
  if (!name) throw fail(400, 'Informe o nome do setor.');
  await db.all('UPDATE sectors SET name = ? WHERE id = ?', [name, Number(id)]);
}

async function sectorExists(id) {
  return !!(await db.one('SELECT id FROM sectors WHERE id = ?', [Number(id)]));
}

module.exports = { list, create, rename, move, remove, createSector, renameSector, sectorExists };
