// Relatórios de acompanhamento (administração).
// Período por data local (America/Sao_Paulo, UTC-3 fixo — o Brasil não tem horário de verão desde 2019).
const db = require('./db');
const { STATUSES, isClosed, CLOSED_SQL } = require('./constants');

const OFFSET = '-03:00';
const TZ = process.env.APP_TZ || 'America/Sao_Paulo';
const fail = (status, message) => Object.assign(new Error(message), { status });
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const localDay = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: TZ });
const localHour = (iso) => new Date(iso).toLocaleString('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' });

function top(map, limit) {
  const all = [...map.entries()].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
  if (all.length <= limit) return all;
  const rest = all.slice(limit).reduce((s, x) => s + x.n, 0);
  return [...all.slice(0, limit), { name: `Outros (${all.length - limit})`, n: rest, other: true }];
}

const inc = (map, key, by = 1) => map.set(key, (map.get(key) || 0) + by);
const inc2 = (obj, key) => (obj[key] = (obj[key] || 0) + 1);
const hours = (r) => (new Date(r.closed_at) - new Date(r.created_at)) / 3600000;

async function report({ from, to, sector, assignee }) {
  if (!isDate(from) || !isDate(to) || from > to) throw fail(400, 'Período inválido.');
  const start = new Date(`${from}T00:00:00${OFFSET}`).toISOString();
  const end = new Date(`${to}T23:59:59.999${OFFSET}`).toISOString();
  const spanDays = Math.round((new Date(to) - new Date(from)) / 86400000) + 1;
  if (spanDays > 366) throw fail(400, 'Período máximo: 1 ano.');

  const scope = [];
  const params = [];
  if (sector) scope.push('t.sector_id = ?') && params.push(Number(sector));
  if (assignee === 'none') scope.push('t.assignee_id IS NULL');
  else if (assignee) scope.push('t.assignee_id = ?') && params.push(Number(assignee));
  const rows = await db.all(
    `SELECT t.status, t.created_at, t.updated_at, t.closed_at, t.assignee_id, t.category, t.subcategory, t.channel,
            c.nome_fantasia
       FROM tickets t JOIN clients c ON c.id = t.client_id
      WHERE ${scope.length ? scope.join(' AND ') + ' AND ' : ''}
            ((t.created_at BETWEEN ? AND ?) OR (t.closed_at BETWEEN ? AND ?) OR t.status NOT IN (${CLOSED_SQL}))`,
    [...params, start, end, start, end]
  );
  const users = new Map((await db.all('SELECT id, name FROM users')).map((u) => [u.id, u.name]));
  const inPeriod = (iso) => iso && iso >= start && iso <= end;
  const opened = rows.filter((r) => inPeriod(r.created_at));
  const closed = rows.filter((r) => isClosed(r.status) && inPeriod(r.closed_at));
  const openNow = rows.filter((r) => !isClosed(r.status));
  const avg = (list) => (list.length ? list.reduce((s, r) => s + hours(r), 0) / list.length : null);
  const median = (list) => {
    if (!list.length) return null;
    const v = list.map(hours).sort((a, b) => a - b);
    const m = Math.floor(v.length / 2);
    return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
  };

  // Série no tempo: por hora (um dia só), por dia (até 62 dias) ou por mês.
  const byMonth = spanDays > 62;
  const byHour = spanDays === 1;
  const granularity = byHour ? 'hour' : byMonth ? 'month' : 'day';
  const keyOf = (iso) => (byHour ? `${localDay(iso)}T${localHour(iso)}` : byMonth ? localDay(iso).slice(0, 7) : localDay(iso));
  const buckets = new Map();
  if (byHour) {
    // Dia de hoje: só até a hora atual (horas futuras apareceriam como zero).
    const nowIso = new Date().toISOString();
    const lastHour = from === localDay(nowIso) ? Number(localHour(nowIso)) : 23;
    for (let h = 0; h <= lastHour; h++) {
      const k = `${from}T${String(h).padStart(2, '0')}`;
      buckets.set(k, { key: k, opened: 0, closed: 0 });
    }
  } else {
    for (let d = new Date(`${from}T12:00:00${OFFSET}`); localDay(d.toISOString()) <= to; d = new Date(d.getTime() + 86400000)) {
      const k = keyOf(d.toISOString());
      if (!buckets.has(k)) buckets.set(k, { key: k, opened: 0, closed: 0 });
    }
  }
  for (const r of opened) buckets.get(keyOf(r.created_at)) && buckets.get(keyOf(r.created_at)).opened++;
  for (const r of closed) buckets.get(keyOf(r.closed_at)) && buckets.get(keyOf(r.closed_at)).closed++;

  // Por técnico
  const tech = new Map();
  const techRow = (id) => {
    const k = id || 0;
    if (!tech.has(k)) tech.set(k, { name: id ? users.get(id) || `#${id}` : 'Sem responsável', opened: 0, closed: 0, openNow: 0, h: [] });
    return tech.get(k);
  };
  for (const r of opened) techRow(r.assignee_id).opened++;
  for (const r of closed) (techRow(r.assignee_id).closed++, techRow(r.assignee_id).h.push(hours(r)));
  for (const r of openNow) techRow(r.assignee_id).openNow++;
  const byTech = [...tech.values()]
    .map(({ h, ...t }) => ({ ...t, avgHours: h.length ? h.reduce((a, b) => a + b, 0) / h.length : null }))
    .sort((a, b) => b.closed - a.closed || b.opened - a.opened);

  // Técnico × status: status em aberto = situação atual; status de conclusão = concluídos no período.
  const matrixMap = new Map();
  const mrow = (id) => {
    const k = id || 0;
    if (!matrixMap.has(k)) matrixMap.set(k, { id: id || null, name: id ? users.get(id) || `#${id}` : 'Sem responsável', counts: {} });
    return matrixMap.get(k);
  };
  for (const r of openNow) inc2(mrow(r.assignee_id).counts, r.status);
  for (const r of closed) inc2(mrow(r.assignee_id).counts, r.status);
  const matrix = [...matrixMap.values()].sort((a, b) => (a.id === null) - (b.id === null) || a.name.localeCompare(b.name));

  const cats = new Map();
  const chans = new Map();
  const clients = new Map();
  for (const r of opened) {
    inc(cats, r.category ? (r.subcategory ? `${r.category} › ${r.subcategory}` : r.category) : 'Sem categoria');
    inc(chans, r.channel || 'Sem canal');
    inc(clients, r.nome_fantasia);
  }

  // Em aberto: por status e por tempo sem movimentação (para achar acúmulos).
  const statusNow = STATUSES.filter((s) => !s.closed).map((s) => ({ key: s.key, n: openNow.filter((r) => r.status === s.key).length }));
  const AGING = [
    { label: 'até 1 dia', max: 1 },
    { label: '2 a 3 dias', max: 3 },
    { label: '4 a 7 dias', max: 7 },
    { label: '8 a 15 dias', max: 15 },
    { label: '16 a 30 dias', max: 30 },
    { label: 'mais de 30 dias', max: Infinity },
  ];
  const aging = AGING.map((a) => ({ label: a.label, n: 0, minDays: 0 }));
  AGING.forEach((a, i) => (aging[i].minDays = i ? AGING[i - 1].max : 0));
  for (const r of openNow) {
    const idle = (Date.now() - new Date(r.updated_at)) / 86400000;
    aging[AGING.findIndex((a) => idle <= a.max)].n++;
  }

  return {
    from,
    to,
    byMonth,
    granularity,
    totals: {
      opened: opened.length,
      closed: closed.length,
      closedRemote: closed.filter((r) => r.status === 'concluido').length,
      closedVisit: closed.filter((r) => r.status === 'externo_concluido').length,
      openNow: openNow.length,
      avgHours: avg(closed),
      medianHours: median(closed),
    },
    series: [...buckets.values()],
    byTech,
    matrix,
    byCategory: top(cats, 12),
    byChannel: top(chans, 8),
    byClient: top(clients, 10),
    statusNow,
    aging,
  };
}

module.exports = { report };
