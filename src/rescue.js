// API de relatórios do LogMeIn Rescue: sessões (espera, tempo ativo, situação) e sessões perdidas (desistências).
// O administrador autoriza uma vez com e-mail e senha do Rescue; a Central guarda só o código de acesso (authcode),
// nunca a senha. A sincronização roda de hora em hora (últimos 2 dias) e, na primeira vez, busca os últimos 60 dias.
// O Rescue só permite um relatório por minuto: as buscas são feitas em fila, com 61 s entre uma e outra.
const db = require('./db');

const API = process.env.RESCUE_API_URL || 'https://secure.logmeinrescue.com/API/';
const DAY = 86400000;
const GAP_MS = Number(process.env.RESCUE_REPORT_GAP_MS || 61000);
const BACKFILL_DAYS = 60;
const CHUNK_DAYS = 7;
const AREAS = { session: 0, missed: 3 };
const fail = (status, message) => Object.assign(new Error(message), { status });
const now = () => new Date().toISOString();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, params) {
  const r = await fetch(API + method + '.aspx', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  return (await r.text()).replace(/^﻿/, '').trim();
}

// ---------- configuração ----------
async function config() {
  const [authcode, email, node, lastSync, lastError, backfill, count] = await Promise.all([
    db.getSetting('rescue_authcode'),
    db.getSetting('rescue_email'),
    db.getSetting('rescue_node'),
    db.getSetting('rescue_last_sync'),
    db.getSetting('rescue_last_error'),
    db.getSetting('rescue_backfill_from'),
    db.one('SELECT CAST(COUNT(*) AS INTEGER) AS n FROM rescue_sessions'),
  ]);
  return { connected: !!authcode, email, node, lastSync, lastError, backfillPending: !!backfill, running: busy, rows: count.n };
}

async function authorize(email, pwd, node) {
  email = String(email || '').trim().toLowerCase();
  if (!email || !pwd) throw fail(400, 'Informe o e-mail e a senha de administrador do Rescue.');
  if (!/^\d+$/.test(String(node || '').trim())) throw fail(400, 'Informe o ID do grupo de técnicos no Rescue (só números).');
  const t = await call('requestAuthCode', { email, pwd });
  const m = t.match(/AUTHCODE:\s*(\S+)/);
  if (!/^OK/.test(t) || !m) throw fail(400, /^INVALID/.test(t) ? 'E-mail ou senha do Rescue não conferem.' : `O Rescue não autorizou: ${t.slice(0, 80)}`);
  await db.setSetting('rescue_authcode', m[1]);
  await db.setSetting('rescue_email', email);
  await db.setSetting('rescue_node', String(node).trim());
  await db.setSetting('rescue_last_error', '');
  await db.setSetting('rescue_backfill_from', new Date(Date.now() - BACKFILL_DAYS * DAY).toISOString());
  queue(); // histórico + período recente, em segundo plano
  return { ok: true };
}

async function setNode(node) {
  if (!/^\d+$/.test(String(node || '').trim())) throw fail(400, 'Informe o ID do grupo de técnicos no Rescue (só números).');
  await db.setSetting('rescue_node', String(node).trim());
  return { ok: true };
}

async function disconnect() {
  for (const k of ['rescue_authcode', 'rescue_backfill_from', 'rescue_last_error']) await db.setSetting(k, '');
  return { ok: true };
}

// ---------- leitura dos relatórios ----------
// Datas do Rescue vêm em D/M/AAAA ou M/D/AAAA (conforme a conta), com ou sem AM/PM. Com setTimeZone=0 estão em UTC.
// A ordem dia/mês é descoberta pelo conjunto: um número > 12 decide; se nenhum decidir, vale a ordem que cai no período pedido.
function dateParser(values, from, to) {
  const parts = values.map((v) => String(v).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i)).filter(Boolean);
  const build = (m, dayFirst) => {
    let h = Number(m[4]);
    if (m[7]) h = (h % 12) + (/PM/i.test(m[7]) ? 12 : 0);
    const [d, mo] = dayFirst ? [m[1], m[2]] : [m[2], m[1]];
    return Date.UTC(Number(m[3]), Number(mo) - 1, Number(d), h, Number(m[5]), Number(m[6] || 0));
  };
  let dayFirst;
  if (parts.some((m) => Number(m[1]) > 12)) dayFirst = true;
  else if (parts.some((m) => Number(m[2]) > 12)) dayFirst = false;
  else {
    const inRange = (df) => parts.every((m) => { const t = build(m, df); return t >= from - DAY && t <= to + DAY; });
    dayFirst = inRange(true) || !inRange(false);
  }
  return (v) => {
    const m = String(v || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i);
    return m ? new Date(build(m, dayFirst)).toISOString() : null;
  };
}
const seconds = (v) => {
  const m = String(v || '').trim().match(/^(?:(\d+)\.)?(\d+):(\d{2}):(\d{2})$/);
  return m ? Number(m[1] || 0) * 86400 + Number(m[2]) * 3600 + Number(m[3]) * 60 + Number(m[4]) : null;
};

// Texto "OK" + cabeçalho + linhas separadas por "|". Aceita linhas quebradas ou tudo numa linha só.
function parseReport(text) {
  if (!/^OK/.test(text)) throw new Error(text.slice(0, 120) || 'resposta vazia');
  const body = text.replace(/^OK\s*/, '');
  let lines = body.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  let head;
  let rows;
  if (lines.length === 1) {
    const tokens = lines[0].split('|');
    const firstData = tokens.findIndex((t) => /^\s*\d{1,2}\/\d{1,2}\/\d{4}/.test(t));
    if (firstData < 0) return [];
    head = tokens.slice(0, firstData).map((s) => s.trim());
    rows = [];
    for (let i = firstData; i + head.length <= tokens.length; i += head.length) rows.push(tokens.slice(i, i + head.length));
  } else {
    head = lines[0].split('|').map((s) => s.trim());
    rows = lines.slice(1).map((l) => l.split('|'));
  }
  return rows.map((c) => Object.fromEntries(head.map((h, i) => [h, String(c[i] || '').trim()]))).filter((r) => r['Session ID']);
}

const fmtDate = (ms) => {
  const d = new Date(ms);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}/${d.getUTCFullYear()} ${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, '0')}:00`;
};

let lastReportAt = 0;
async function fetchReport(area, fromMs, toMs) {
  const authcode = await db.getSetting('rescue_authcode');
  const node = await db.getSetting('rescue_node');
  if (!authcode || !node) throw fail(400, 'Integração com a API do Rescue não autorizada.');
  const set = async (method, params) => {
    const t = await call(method, { ...params, authcode });
    if (!/^OK/.test(t)) {
      if (/INVALID_SECRETAUTHCODE|USER_DELETED_OR_DISABLED|NOTLOGGEDIN/.test(t)) {
        await db.setSetting('rescue_authcode', '');
        throw fail(401, 'O código de acesso do Rescue deixou de valer: autorize de novo em Configurações.');
      }
      throw new Error(`${method}: ${t.slice(0, 80)}`);
    }
  };
  await set('setOutput', { output: 'TEXT' });
  await set('setDelimiter', { delimiter: '|' });
  // O guia cita "reporttype", mas o Rescue responde INVALIDPARAM_REPORTTYPE e o exemplo do próprio guia usa "type".
  await set('setReportType', { type: 'LISTALL', reporttype: 'LISTALL' });
  await set('setTimeZone', { timezone: '0' });
  await set('setReportArea', { area: String(AREAS[area]) });
  await set('setReportDate_v2', { bdate: fmtDate(fromMs), edate: fmtDate(toMs) });
  const gap = lastReportAt + GAP_MS - Date.now();
  if (gap > 0) await wait(gap);
  let text = await call('getReport_v2', { node, nodetype: 'NODE', authcode });
  lastReportAt = Date.now();
  if (/^POLLRATEEXCEEDED/.test(text)) {
    await wait(GAP_MS);
    text = await call('getReport_v2', { node, nodetype: 'NODE', authcode });
    lastReportAt = Date.now();
  }
  if (/INVALID_SECRETAUTHCODE|USER_DELETED_OR_DISABLED/.test(text)) {
    await db.setSetting('rescue_authcode', '');
    throw fail(401, 'O código de acesso do Rescue deixou de valer: autorize de novo em Configurações.');
  }
  if (/^INVALIDPARAM_NODE/.test(text)) throw fail(400, 'O ID do grupo de técnicos informado não existe no Rescue.');
  return parseReport(text);
}

async function store(area, rows, fromMs, toMs) {
  if (!rows.length) return 0;
  const toIso = dateParser(rows.flatMap((r) => [r['Start Time'], r['End Time']]).filter(Boolean), fromMs, toMs);
  const ts = now();
  let n = 0;
  for (const r of rows) {
    const start = toIso(r['Start Time']);
    if (!start) continue;
    const wait = area === 'missed' ? seconds(r['Total Time']) : seconds(r['Waiting Time']);
    await db.all(
      `INSERT INTO rescue_sessions (area, session_id, start_at, end_at, status, tech_id, tech_name, channel, waiting_sec, active_sec, work_sec, total_sec, raw, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (area, session_id, start_at) DO UPDATE SET end_at = excluded.end_at, status = excluded.status, tech_id = excluded.tech_id,
         tech_name = excluded.tech_name, channel = excluded.channel, waiting_sec = excluded.waiting_sec, active_sec = excluded.active_sec,
         work_sec = excluded.work_sec, total_sec = excluded.total_sec, raw = excluded.raw, synced_at = excluded.synced_at`,
      [
        area,
        r['Session ID'],
        start,
        toIso(r['End Time']),
        r.Status || null,
        r['Technician ID'] || null,
        r['Technician Name'] || null,
        r['Channel Name'] || r.Channel || r['Technician Group'] || null,
        wait,
        seconds(r['Active Time']),
        seconds(r['Work Time']),
        seconds(r['Total Time']),
        JSON.stringify(r).slice(0, 4000),
        ts,
      ]
    );
    n++;
  }
  return n;
}

async function syncRange(fromMs, toMs) {
  let n = 0;
  for (const area of ['session', 'missed']) n += await store(area, await fetchReport(area, fromMs, toMs), fromMs, toMs);
  return n;
}

// Uma execução por vez: histórico pendente (em blocos de 7 dias, do mais antigo) e depois os últimos 2 dias.
let busy = false;
async function run() {
  if (busy || !(await db.getSetting('rescue_authcode'))) return { skipped: true };
  busy = true;
  let n = 0;
  try {
    // Fim do histórico fixado no início: o relógio andando não pode criar blocos novos sem fim.
    const recentFrom = Date.now() - 2 * DAY;
    let back = await db.getSetting('rescue_backfill_from');
    while (back) {
      const from = new Date(back).getTime();
      const to = Math.min(from + CHUNK_DAYS * DAY, recentFrom);
      if (to > from) n += await syncRange(from, to);
      back = to < recentFrom ? new Date(to).toISOString() : '';
      await db.setSetting('rescue_backfill_from', back);
    }
    n += await syncRange(recentFrom, Date.now());
    await db.setSetting('rescue_last_sync', now());
    await db.setSetting('rescue_last_error', '');
    return { ok: true, rows: n };
  } catch (err) {
    await db.setSetting('rescue_last_error', `${now()} · ${err.message}`.slice(0, 300));
    return { ok: false, error: err.message };
  } finally {
    busy = false;
  }
}
const queue = () => run().catch((e) => console.error('[rescue]', e.message));

module.exports = { config, authorize, setNode, disconnect, run, queue, parseReport, dateParser, seconds };
