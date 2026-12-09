// Relatórios de acompanhamento (administração).
// Período por data local (America/Sao_Paulo, UTC-3 fixo — o Brasil não tem horário de verão desde 2019).
const db = require('./db');
const { STATUSES, isClosed, CLOSED_SQL } = require('./constants');

const OFFSET = '-03:00';
const normName = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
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

// ======================================================================================
// Relatórios da gestão (7 abas): visão geral, clientes, técnicos, horários de pico, bugs,
// tempo de atendimento (LogMeIn) e revendas.
// - Atendimentos de revenda ficam fora dos números do suporte (revenda = 'separar'), com aba própria.
// - Tempo real de atendimento vem do LogMeIn: espera na fila e duração da sessão ativa (o tempo
//   "abertura → conclusão" do ticket não mede o atendimento, porque o ticket é registrado depois).
// - Sessões: API de relatórios do Rescue (inclui desistências) + envios automáticos das sessões.
// ======================================================================================
const { REVENDA_INFO, REVENDA_RESOLUCAO } = require('./constants');
const QA_DEV = ['qualidade', 'desenvolvimento'];
const statusLabel = (k) => (STATUSES.find((s) => s.key === k) || { label: k }).label;
const FORWARD_RE = /→ (Encaminhado p\/ (Qualidade|Desenvolvimento))\s*$/;
const LABEL_TO_KEY = Object.fromEntries(STATUSES.map((s) => [s.label, s.key]));
const median = (v) => {
  if (!v.length) return null;
  const a = [...v].sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
const mean = (v) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
// Dia da semana (0 = domingo) e hora no horário de Brasília (-03:00).
const brt = (iso) => new Date(new Date(iso).getTime() - 3 * 3600000);
const weekday = (iso) => brt(iso).getUTCDay();
const hourOf = (iso) => brt(iso).getUTCHours();
const bands = (values, limits, labels) => {
  const out = labels.map((name) => ({ name, n: 0 }));
  for (const v of values) out[limits.findIndex((l) => v <= l)].n++;
  return out;
};
const rawOf = (r) => {
  try {
    return JSON.parse(r.raw || '{}');
  } catch {
    return {};
  }
};
const num = (v) => (/^\d+$/.test(String(v || '')) ? Number(v) : null);
const countBy = (list, keyOf) => list.reduce((m, x) => (inc(m, keyOf(x)), m), new Map());

async function gestao({ from, to, sector, assignee, module: mod, channel, revenda = 'separar', origem = '' }) {
  const useLmi = origem !== 'conectdesk';
  const useCd = origem !== 'logmein';
  if (!isDate(from) || !isDate(to) || from > to) throw fail(400, 'Período inválido.');
  const start = new Date(`${from}T00:00:00${OFFSET}`).toISOString();
  const end = new Date(`${to}T23:59:59.999${OFFSET}`).toISOString();
  const spanDays = Math.round((new Date(to) - new Date(from)) / 86400000) + 1;
  if (spanDays > 366) throw fail(400, 'Período máximo: 1 ano.');
  const inPeriod = (iso) => !!iso && iso >= start && iso <= end;
  const users = await db.all('SELECT id, name, email, logmein_tech_id, conectdesk_name FROM users');
  const userName = new Map(users.map((u) => [u.id, u.name]));
  const userByTech = new Map(users.filter((u) => u.logmein_tech_id).map((u) => [String(u.logmein_tech_id), u]));
  const userIdByName = new Map(users.map((u) => [u.name, u.id]));
  // Técnicos do ConectDesk: pelo e-mail (igual ao do cadastro); sem ele, pelo "Nome no ConectDesk" ou nome (sem acento/maiúsculas).
  const userIdByEmail = new Map(users.filter((u) => u.email).map((u) => [String(u.email).trim().toLowerCase(), u.id]));
  const userIdByCdName = new Map();
  for (const u of users) if (u.name && !userIdByCdName.has(normName(u.name))) userIdByCdName.set(normName(u.name), u.id);
  for (const u of users) if (u.conectdesk_name) userIdByCdName.set(normName(u.conectdesk_name), u.id);

  // ---------- tickets (abertos/concluídos no período + bugs ainda em Qualidade/DEV) ----------
  const filters = [];
  const fparams = [];
  if (sector) filters.push('t.sector_id = ?') && fparams.push(Number(sector));
  if (mod) filters.push('t.category = ?') && fparams.push(mod);
  if (channel) filters.push('t.channel = ?') && fparams.push(channel);
  if (Number(assignee)) filters.push('t.assignee_id = ?') && fparams.push(Number(assignee));
  const all = await db.all(
    `SELECT t.id, t.number, t.title, t.status, t.category, t.subcategory, t.channel, t.session_id, t.created_at, t.closed_at,
            t.assignee_id, t.client_id, t.is_revenda, t.revenda_info, t.revenda_resolucao, c.nome_fantasia
       FROM tickets t JOIN clients c ON c.id = t.client_id
      WHERE ((t.created_at BETWEEN ? AND ?) OR (t.closed_at BETWEEN ? AND ?) OR t.status IN (?, ?))${filters.length ? ' AND ' + filters.join(' AND ') : ''}`,
    [start, end, start, end, ...QA_DEV, ...fparams]
  );
  const isRev = (t) => Number(t.is_revenda) === 1;
  const support = revenda === 'incluir' ? all : all.filter((t) => !isRev(t));
  const opened = support.filter((t) => inPeriod(t.created_at));

  // período anterior de mesmo tamanho (comparação na visão geral)
  const prevStart = new Date(new Date(start).getTime() - spanDays * 86400000).toISOString();
  const prev = await db.one(
    `SELECT CAST(COUNT(*) AS INTEGER) AS n FROM tickets t WHERE t.created_at >= ? AND t.created_at < ?${revenda === 'incluir' ? '' : ' AND t.is_revenda = 0'}${filters.length ? ' AND ' + filters.join(' AND ') : ''}`,
    [prevStart, start, ...fparams]
  );

  // ---------- sessões do LogMeIn: API do Rescue + envios automáticos, uma por ID de sessão ----------
  const facts = new Map();
  const rescueRows = await db.all(
    "SELECT session_id, start_at, status, tech_id, tech_name, waiting_sec, active_sec, work_sec FROM rescue_sessions WHERE area = 'session' AND start_at BETWEEN ? AND ?",
    [start, end]
  );
  for (const r of useLmi ? rescueRows : []) {
    if (facts.has(r.session_id)) continue;
    // "Work Time" do Rescue = worktime do envio automático (tempo de atendimento). "Active Time" é bem maior
    // (conferido em produção: mediana 52 min × 6 min) e não mede o atendimento.
    facts.set(r.session_id, { id: r.session_id, entry: r.start_at, wait: r.waiting_sec, active: r.work_sec || null, techId: r.tech_id, techName: r.tech_name, source: 'api' });
  }
  const lmiRows = await db.all(
    'SELECT session_id, source, tech_id, tech_name, user_id, raw, started_at, ended_at, status, discard_reason FROM logmein_sessions WHERE started_at BETWEEN ? AND ? ORDER BY id',
    [start, end]
  ).then((rows) => rows.filter((r) => (r.source === 'conectdesk' ? useCd : useLmi)));
  for (const r of lmiRows) {
    if (String(r.session_id).startsWith('TESTE')) continue;
    if (r.source === 'conectdesk') continue; // os tempos do ConectDesk vêm da API (abaixo)
    const f = rawOf(r);
    const waitSec = num(f.waitingtime);
    const pick = f.pickuptime ? Date.parse(String(f.pickuptime).replace(' ', 'T') + 'Z') : null;
    const close = f.closingtime ? Date.parse(String(f.closingtime).replace(' ', 'T') + 'Z') : null;
    // worktime = tempo de atendimento ("Tempo Total" − espera); fechamento − pickup só se o LogMeIn não mandar o worktime
    const active = num(f.worktime) || (pick && close && close > pick ? Math.round((close - pick) / 1000) : null);
    const ex = facts.get(r.session_id);
    if (ex) {
      // mesma sessão (transferência): a duração vem do envio de fim, que pode estar em outra linha
      if (ex.source === 'post' && r.ended_at && active && (!ex.active || active > ex.active)) ex.active = active;
      // sessão também recebida pelo envio automático: vale o worktime dele (já conferido com o LogMeIn)
      if (ex.source === 'api' && r.ended_at && num(f.worktime)) ex.active = num(f.worktime);
      continue;
    }
    const entry = new Date(new Date(r.started_at).getTime() - (waitSec || 0) * 1000).toISOString();
    facts.set(r.session_id, { id: r.session_id, entry, wait: waitSec, active: r.ended_at ? active : null, techId: r.tech_id, techName: r.tech_name, source: 'post' });
  }
  // ---------- atendimentos do ConectDesk (API de integração): espera, duração e desistências ----------
  const cdRows = useCd
    ? await db.all('SELECT id, numero, status, tecnico, tecnico_email, criado_em, inicio, fim, espera_sec, atendimento_sec, avaliacao, encerrado_por FROM conectdesk_sessions WHERE criado_em BETWEEN ? AND ?', [start, end])
    : [];
  const cdMissed = [];
  let cdDropped = 0; // encerrados sem atendimento pelo sistema (queda) ou pelo técnico: não são desistência do cliente
  const ratings = [];
  for (const r of cdRows) {
    if (r.status === 'aguardando') continue;
    if (!r.inicio) {
      // encerrado sem nenhum técnico ter atendido: desistência do cliente (ou fila expirada); sem motivo = dados antigos
      if (r.fim && (r.encerrado_por === 'sistema' || r.encerrado_por === 'tecnico')) cdDropped++;
      else if (r.fim) cdMissed.push({ session_id: `cd:${r.id}`, start_at: r.criado_em, waiting_sec: r.espera_sec, total_sec: r.espera_sec });
      continue;
    }
    const id = r.numero || `cd:${r.id}`;
    facts.set(id, { id, entry: r.criado_em, wait: r.espera_sec, active: r.fim ? r.atendimento_sec || null : null, techId: null, techName: r.tecnico, techEmail: r.tecnico_email, cdTech: true, source: 'conectdesk' });
    if (r.avaliacao) {
      try {
        const a = JSON.parse(r.avaliacao);
        if (a && a.nota !== null && a.nota !== undefined) ratings.push(a);
      } catch {}
    }
  }
  const sessions = [...facts.values()];
  const waits = sessions.map((s) => s.wait).filter((v) => v !== null && v !== undefined && v >= 0);
  const actives = sessions.map((s) => s.active).filter((v) => v && v > 0);
  const missed = [...(useLmi ? await db.all("SELECT session_id, start_at, waiting_sec, total_sec FROM rescue_sessions WHERE area = 'missed' AND start_at BETWEEN ? AND ?", [start, end]) : []), ...cdMissed];
  const missedIds = new Set(missed.map((m) => m.session_id));
  const missedWait = missed.map((m) => m.waiting_sec ?? m.total_sec).filter((v) => v !== null && v !== undefined);
  const cdOn = !!(await db.getSetting('conectdesk_key')) || cdRows.length > 0;
  const apiOn = (useLmi && !!(await db.getSetting('rescue_authcode'))) || (useCd && cdOn);
  // Taxa de desistência só sobre as origens que informam desistências (API do Rescue ligada; ConectDesk sempre).
  const lmiApi = useLmi && !!(await db.getSetting('rescue_authcode'));
  const attendedLmi = lmiApi ? sessions.filter((s) => s.source !== 'conectdesk' && !missedIds.has(s.id)).length : 0;
  const attendedCd = sessions.filter((s) => s.source === 'conectdesk').length;
  const missedCount = (lmiApi ? missed.length - cdMissed.length : 0) + cdMissed.length;
  const abandonBase = missedCount + attendedLmi + attendedCd;
  const abandonRate = apiOn && abandonBase ? missedCount / abandonBase : null;
  const ticketBySession = new Map();
  for (const t of all) if (t.session_id) ticketBySession.set(String(t.session_id).trim(), t);
  const sessionOf = (t) => (t.session_id ? facts.get(String(t.session_id).trim()) : null);

  // ---------- bugs: tickets que passaram por Qualidade / Desenvolvimento (pelo histórico) ----------
  const ids = all.map((t) => t.id);
  const statusActs = ids.length
    ? await db.all(
        `SELECT ticket_id, body, created_at FROM ticket_actions WHERE type = 'sistema' AND (body LIKE 'Status alterado:%' OR body LIKE 'Card movido no Trello:%')
          AND ticket_id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at`,
        ids
      )
    : [];
  const actsBy = new Map();
  for (const a of statusActs) (actsBy.get(a.ticket_id) || actsBy.set(a.ticket_id, []).get(a.ticket_id)).push(a);
  const bugInfo = (t) => {
    const acts = actsBy.get(t.id) || [];
    const fwd = acts.filter((a) => FORWARD_RE.test(a.body));
    let first = fwd.length ? fwd[0].created_at : null;
    // criado direto em Qualidade/DEV: o status inicial é o "de" da primeira mudança (ou o atual, se nunca mudou)
    const initialLabel = acts.length ? (acts[0].body.match(/:\s*(.+?)\s*→/) || [])[1] : null;
    const initial = initialLabel ? LABEL_TO_KEY[initialLabel] : t.status;
    if (QA_DEV.includes(initial)) first = t.created_at;
    if (!first) return null;
    const last = fwd.length ? fwd[fwd.length - 1].created_at : first;
    return { first, last, stage: QA_DEV.includes(t.status) ? t.status : null };
  };
  const bugs = support.map((t) => ({ t, b: bugInfo(t) })).filter((x) => x.b).map(({ t, b }) => ({ ...t, ...b }));
  const bugsReported = bugs.filter((b) => inPeriod(b.first));
  const bugsResolved = bugs.filter((b) => isClosed(b.status) && inPeriod(b.closed_at));
  const bugsOpen = bugs.filter((b) => b.stage);
  const days = (a, b) => (new Date(b) - new Date(a)) / 86400000;

  // ---------- clientes ----------
  const byClient = new Map();
  for (const t of opened) {
    const c = byClient.get(t.client_id) || { name: t.nome_fantasia, n: 0, modules: new Map(), bugs: 0, sessions: 0, activeSec: 0, last: t.created_at };
    c.n++;
    inc(c.modules, t.category || 'Sem categoria');
    if (t.created_at > c.last) c.last = t.created_at;
    const s = sessionOf(t);
    if (s) {
      c.sessions++;
      c.activeSec += s.active || 0;
    }
    byClient.set(t.client_id, c);
  }
  for (const b of bugsReported) if (byClient.get(b.client_id)) byClient.get(b.client_id).bugs++;
  const clientIds = [...byClient.keys()];
  const firstEver = clientIds.length
    ? await db.all(`SELECT client_id, MIN(created_at) AS first FROM tickets WHERE client_id IN (${clientIds.map(() => '?').join(',')}) GROUP BY client_id`, clientIds)
    : [];
  const clients = [...byClient.values()]
    .sort((a, b) => b.n - a.n)
    .map((c) => ({ name: c.name, n: c.n, module: [...c.modules.entries()].sort((a, b) => b[1] - a[1])[0][0], bugs: c.bugs, sessions: c.sessions, activeHours: c.activeSec / 3600, last: c.last }));

  // ---------- técnicos ----------
  const techs = new Map();
  const techRow = (uid, name) => {
    const k = uid ? `u${uid}` : `n${name || '?'}`;
    if (!techs.has(k)) techs.set(k, { name: uid ? userName.get(uid) || `#${uid}` : name || 'Sem responsável', tickets: 0, sessions: 0, active: [], waits: [], drafts: 0, registered: 0, pending: 0, autoDiscarded: 0 });
    return techs.get(k);
  };
  for (const t of opened) techRow(t.assignee_id).tickets++;
  for (const s of sessions) {
    const u = s.techId && userByTech.get(String(s.techId));
    const uid = u ? u.id : s.cdTech ? (s.techEmail && userIdByEmail.get(s.techEmail)) || userIdByCdName.get(normName(s.techName)) : userIdByName.get(s.techName);
    if (!uid && !s.techName) continue;
    const r = techRow(uid, s.techName);
    r.sessions++;
    if (s.active) r.active.push(s.active);
    if (s.wait !== null && s.wait !== undefined) r.waits.push(s.wait);
  }
  for (const d of lmiRows) {
    if (!d.user_id) continue;
    const r = techRow(d.user_id);
    r.drafts++;
    if (d.status === 'convertido') r.registered++;
    if (d.status === 'pendente') r.pending++;
    if (d.status === 'descartado' && d.discard_reason === 'auto') r.autoDiscarded++;
  }
  const techList = [...techs.values()]
    .filter((t) => t.tickets || t.sessions || t.drafts)
    .map(({ active, waits, ...t }) => ({ ...t, activeAvg: mean(active), waitAvg: mean(waits), registrationRate: t.drafts ? t.registered / t.drafts : null }))
    .sort((a, b) => b.tickets + b.sessions - (a.tickets + a.sessions));

  // ---------- horários de pico (hora em que o cliente entrou na fila) ----------
  const heat = Array.from({ length: 7 }, () => Array(24).fill(0));
  const waitByHour = Array.from({ length: 24 }, () => []);
  for (const s of sessions) {
    heat[weekday(s.entry)][hourOf(s.entry)]++;
    if (s.wait !== null && s.wait !== undefined) waitByHour[hourOf(s.entry)].push(s.wait);
  }
  const missedHeat = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const m of missed) missedHeat[weekday(m.start_at)][hourOf(m.start_at)]++;
  // quantas vezes cada dia da semana aparece no período (para "média por dia")
  const weekdayCount = Array(7).fill(0);
  for (let d = new Date(`${from}T12:00:00${OFFSET}`); localDay(d.toISOString()) <= to; d = new Date(d.getTime() + 86400000)) weekdayCount[weekday(d.toISOString())]++;

  // ---------- revendas: quem traz para o suporte o trabalho que seria dela ----------
  const revTickets = all.filter((t) => isRev(t) && inPeriod(t.created_at));
  const revMap = new Map();
  for (const t of revTickets) {
    const r = revMap.get(t.client_id) || { name: t.nome_fantasia, n: 0, info: {}, reso: {}, sessionSec: 0, modules: new Map(), bugs: 0, tickets: [] };
    r.n++;
    if (t.revenda_info) r.info[t.revenda_info] = (r.info[t.revenda_info] || 0) + 1;
    if (t.revenda_resolucao) r.reso[t.revenda_resolucao] = (r.reso[t.revenda_resolucao] || 0) + 1;
    const s = sessionOf(t);
    if (s && s.active) r.sessionSec += s.active;
    inc(r.modules, t.category || 'Sem categoria');
    if (bugInfo(t)) r.bugs++;
    r.tickets.push({ number: t.number, title: t.title, module: t.category, status: statusLabel(t.status), info: t.revenda_info, reso: t.revenda_resolucao, created_at: t.created_at, minutes: s && s.active ? s.active / 60 : null });
    revMap.set(t.client_id, r);
  }
  const revendas = [...revMap.values()]
    .map((r) => ({
      name: r.name,
      n: r.n,
      answered: (r.reso.fizemos || 0) + (r.reso.orientamos || 0),
      fizemos: r.reso.fizemos || 0,
      orientamos: r.reso.orientamos || 0,
      semInfo: r.info.nao || 0,
      parcial: r.info.parcial || 0,
      comInfo: r.info.sim || 0,
      hours: r.sessionSec / 3600,
      bugs: r.bugs,
      modules: top(r.modules, 5),
      tickets: r.tickets.sort((a, b) => b.created_at.localeCompare(a.created_at)),
    }))
    .sort((a, b) => b.fizemos - a.fizemos || b.semInfo - a.semInfo || b.n - a.n);

  // ---------- resultado ----------
  const weekKey = (iso) => {
    const d = brt(iso);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  };
  const weekly = new Map();
  const wk = (k) => weekly.get(k) || weekly.set(k, { week: k, reported: 0, resolved: 0 }).get(k);
  for (const b of bugsReported) wk(weekKey(b.first)).reported++;
  for (const b of bugsResolved) wk(weekKey(b.closed_at)).resolved++;
  const moduleTime = new Map();
  for (const s of sessions) {
    const t = ticketBySession.get(String(s.id));
    if (!t || !s.active) continue;
    const k = t.category || 'Sem categoria';
    (moduleTime.get(k) || moduleTime.set(k, []).get(k)).push(s.active);
  }
  const drafts = lmiRows.filter((d) => d.user_id);
  return {
    from,
    to,
    spanDays,
    revenda,
    apiOn,
    origem,
    cdOn,
    bySource: { logmein: sessions.filter((s) => s.source !== 'conectdesk').length, conectdesk: attendedCd, cdMissed: cdMissed.length, cdDropped },
    rating: ratings.length
      ? { n: ratings.length, avg: mean(ratings.map((a) => Number(a.nota))), resolved: ratings.filter((a) => a.problema_resolvido === true).length / ratings.length }
      : null,
    cdSince: (await db.one('SELECT MIN(criado_em) AS d FROM conectdesk_sessions')).d,
    dataSince: (await db.one('SELECT MIN(started_at) AS d FROM logmein_sessions WHERE source IS NULL OR source <> ?', ['conectdesk'])).d,
    apiSince: (await db.one('SELECT MIN(start_at) AS d FROM rescue_sessions')).d,
    overview: {
      tickets: opened.length,
      ticketsPrev: prev.n,
      clients: byClient.size,
      recurring: clients.filter((c) => c.n >= 5).length,
      sessions: sessions.length,
      waitMedian: median(waits),
      waitAvg: mean(waits),
      activeAvg: mean(actives),
      activeMedian: median(actives),
      missed: missed.length,
      abandonRate,
      bugsReported: bugsReported.length,
      bugsQa: bugsOpen.filter((b) => b.stage === 'qualidade').length,
      bugsDev: bugsOpen.filter((b) => b.stage === 'desenvolvimento').length,
      registrationRate: drafts.length ? drafts.filter((d) => d.status === 'convertido').length / drafts.length : null,
      byModule: top(countBy(opened, (t) => t.category || 'Sem categoria'), 10),
      byClient: clients.slice(0, 10).map((c) => ({ name: c.name, n: c.n })),
    },
    clients: {
      list: clients.slice(0, 50),
      total: clients.length,
      recurring: clients.filter((c) => c.n >= 5).length,
      newClients: firstEver.filter((r) => inPeriod(r.first)).length,
      avg: clients.length ? opened.length / clients.length : null,
    },
    techs: techList,
    peak: { heat, missedHeat, weekdayCount, byHour: heat.reduce((acc, row) => acc.map((v, h) => v + row[h]), Array(24).fill(0)), waitByHour: waitByHour.map((v) => mean(v)) },
    bugs: {
      reported: bugsReported.length,
      resolved: bugsResolved.length,
      qa: bugsOpen.filter((b) => b.stage === 'qualidade').length,
      dev: bugsOpen.filter((b) => b.stage === 'desenvolvimento').length,
      avgDaysToResolve: mean(bugsResolved.map((b) => days(b.first, b.closed_at))),
      byModule: top(countBy(bugsReported, (b) => b.category || 'Sem categoria'), 10),
      byClient: top(countBy(bugsReported, (b) => b.nome_fantasia), 10),
      weekly: [...weekly.values()].sort((a, b) => a.week.localeCompare(b.week)),
      open: bugsOpen
        .map((b) => ({ number: b.number, title: b.title, module: b.category, client: b.nome_fantasia, stage: b.stage, stageLabel: statusLabel(b.stage), days: days(b.last, new Date().toISOString()) }))
        .sort((a, b) => b.days - a.days),
    },
    time: {
      sessions: sessions.length,
      waitAvg: mean(waits),
      waitMedian: median(waits),
      waitMax: waits.length ? Math.max(...waits) : null,
      waitOver15: waits.length ? waits.filter((v) => v > 900).length / waits.length : null,
      waitOver30: waits.length ? waits.filter((v) => v > 1800).length / waits.length : null,
      waitBands: bands(waits, [300, 900, 1800, 3600, Infinity], ['até 5 min', '5 a 15 min', '15 a 30 min', '30 a 60 min', 'mais de 1 h']),
      activeAvg: mean(actives),
      activeMedian: median(actives),
      activeBands: bands(actives, [300, 600, 1200, 3600, Infinity], ['até 5 min', '5 a 10 min', '10 a 20 min', '20 a 60 min', 'mais de 1 h']),
      byModule: [...moduleTime.entries()].map(([name, v]) => ({ name, n: v.length, avg: mean(v) })).sort((a, b) => b.avg - a.avg).slice(0, 12),
      missed: missed.length,
      missedWaitAvg: mean(missedWait),
      missedWaitMedian: median(missedWait),
      abandonRate,
      missedByHour: missed.reduce((acc, m) => (acc[hourOf(m.start_at)]++, acc), Array(24).fill(0)),
      missedByWeekday: missed.reduce((acc, m) => (acc[weekday(m.start_at)]++, acc), Array(7).fill(0)),
    },
    revendas: {
      tickets: revTickets.length,
      revendas: revendas.length,
      answered: revTickets.filter((t) => t.revenda_info && t.revenda_resolucao).length,
      fizemos: revTickets.filter((t) => t.revenda_resolucao === 'fizemos').length,
      semInfo: revTickets.filter((t) => t.revenda_info === 'nao').length,
      hours: revendas.reduce((a, r) => a + r.hours, 0),
      bugs: revendas.reduce((a, r) => a + r.bugs, 0),
      list: revendas,
      modules: top(countBy(revTickets, (t) => t.category || 'Sem categoria'), 10),
      infoLabels: REVENDA_INFO,
      resoLabels: REVENDA_RESOLUCAO,
    },
  };
}

module.exports = { report, gestao };
