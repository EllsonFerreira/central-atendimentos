// Alerta "sem sessões do LogMeIn": se o Rescue para de enviar as sessões (ex.: as URLs de exportação somem ao salvar
// o grupo no Admin Center), a Central avisa os administradores — aviso no topo da tela e e-mail — em vez de o problema
// só aparecer dias depois. Conta só o horário de atendimento (padrão: segunda a sábado, 6h às 23h, horário de Brasília).
// Com a API de relatórios do Rescue conectada, diz também se o Rescue teve sessões que não chegaram (URL apagada).
const db = require('./db');
const mailer = require('./mailer');

const OFFSET_MS = 3 * 3600000; // horário de Brasília (UTC-3, sem horário de verão)
const DEFAULTS = { enabled: true, hours: 2, days: [1, 2, 3, 4, 5, 6], start: '06:00', end: '23:00' };
const DAY_NAMES = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const fail = (status, message) => Object.assign(new Error(message), { status });
const isTime = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || ''));
const minutesOf = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (iso) => new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

async function config() {
  let saved = {};
  try {
    saved = JSON.parse((await db.getSetting('lmi_alert_config')) || '{}');
  } catch {}
  return { ...DEFAULTS, ...saved };
}

async function saveConfig(body = {}) {
  const hours = Number(body.hours);
  if (!(hours >= 0.5 && hours <= 24)) throw fail(400, 'Tempo sem sessões: de 0,5 a 24 horas.');
  const days = [...new Set((Array.isArray(body.days) ? body.days : []).map(Number))].filter((d) => d >= 0 && d <= 6).sort();
  if (!days.length) throw fail(400, 'Escolha ao menos um dia da semana.');
  if (!isTime(body.start) || !isTime(body.end)) throw fail(400, 'Horário inválido (use HH:MM).');
  if (minutesOf(body.end) <= minutesOf(body.start)) throw fail(400, 'O horário final deve ser depois do inicial.');
  const cfg = { enabled: body.enabled !== false && body.enabled !== '0', hours, days, start: body.start, end: body.end };
  await db.setSetting('lmi_alert_config', JSON.stringify(cfg));
  if (!cfg.enabled) await clearState();
  return cfg;
}

// Início da janela de atendimento de hoje (ms) se "agora" está dentro dela; senão null.
function windowStart(cfg, nowMs) {
  const local = new Date(nowMs - OFFSET_MS);
  if (!cfg.days.includes(local.getUTCDay())) return null;
  const min = local.getUTCHours() * 60 + local.getUTCMinutes();
  if (min < minutesOf(cfg.start) || min >= minutesOf(cfg.end)) return null;
  return Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) + minutesOf(cfg.start) * 60000 + OFFSET_MS;
}

async function lastReceived() {
  const [mark, row] = await Promise.all([db.getSetting('lmi_last_received'), db.one('SELECT MAX(created_at) AS d FROM logmein_sessions')]);
  const v = [mark, row && row.d].filter(Boolean).sort();
  return v.length ? v[v.length - 1] : null;
}

async function state() {
  const since = await db.getSetting('lmi_alert_since');
  if (!since) return { active: false };
  return { active: true, since, at: await db.getSetting('lmi_alert_at'), rescueCount: Number((await db.getSetting('lmi_alert_rescue')) || 0) };
}
async function clearState() {
  for (const k of ['lmi_alert_since', 'lmi_alert_at', 'lmi_alert_rescue']) await db.setSetting(k, '');
}

async function admins() {
  return db.all("SELECT name, email FROM users WHERE active = 1 AND role = 'admin' AND email IS NOT NULL AND email <> ''");
}
const appUrl = () => (process.env.APP_URL || '').replace(/\/$/, '');
function mail(kind, { since, rescueCount, hours }) {
  const url = appUrl() ? `${appUrl()}/#/config` : null;
  const alert = kind === 'alerta';
  const subject = alert
    ? `[Central de Atendimentos] Nenhuma sessão do LogMeIn desde ${fmt(since)}`
    : '[Central de Atendimentos] Sessões do LogMeIn voltaram a chegar';
  const lines = alert
    ? [
        `Nenhuma sessão do LogMeIn chegou à Central desde ${fmt(since)} (mais de ${String(hours).replace('.', ',')} h no horário de atendimento).`,
        rescueCount
          ? `O Rescue registrou ${rescueCount} sessão(ões) nesse período e nenhuma chegou: as URLs de exportação provavelmente foram apagadas.`
          : 'Pode ser só um período sem atendimento, mas confira se as URLs de exportação continuam cadastradas no grupo de técnicos do Rescue.',
        'No Admin Center do Rescue: grupo de técnicos → Configurações → Exportação de dados da sessão (início e fim da sessão).',
      ]
    : [`Uma sessão do LogMeIn chegou agora. O alerta aberto desde ${fmt(since)} foi encerrado.`];
  const html = `<div style="font-family:Poppins,Segoe UI,Arial,sans-serif;font-size:14px;color:#1d1d1f;max-width:640px;border-top:4px solid ${alert ? '#E30613' : '#16a34a'};padding-top:10px">
  <p style="margin:0 0 4px;color:#333136;font-size:12px;font-weight:700">ACS · Central de Atendimentos</p>
  <h2 style="margin:0 0 10px;font-size:18px">${esc(alert ? 'Sessões do LogMeIn pararam de chegar' : 'Sessões do LogMeIn normalizadas')}</h2>
  ${lines.map((l) => `<p style="margin:0 0 10px">${esc(l)}</p>`).join('')}
  ${url && alert ? `<p style="margin:0"><a href="${esc(url)}" style="background:#E30613;color:#fff;padding:8px 14px;border-radius:8px;text-decoration:none;display:inline-block;font-weight:600">Abrir as configurações</a></p>` : ''}
</div>`;
  return { subject, html, text: lines.join('\n\n') + (url && alert ? `\n\nConfigurações: ${url}` : '') };
}
async function notify(kind, info) {
  try {
    if (!(await mailer.isConfigured())) return;
    const to = await admins();
    if (to.length) await mailer.send({ to, ...mail(kind, info) });
  } catch (e) {
    console.error('[logmein alerta] e-mail:', e.message);
  }
}

// Roda a cada 10 minutos. Abre o alerta uma vez (um e-mail) e o mantém até chegar uma sessão.
async function check(nowMs = Date.now()) {
  const cfg = await config();
  if (!cfg.enabled) return { skipped: 'desligado' };
  const current = await state();
  const last = await lastReceived();
  if (current.active) {
    if (last && last > current.since) return received(); // chegou sessão e o aviso de recebimento não rodou
    return { active: true };
  }
  const ws = windowStart(cfg, nowMs);
  if (ws === null) return { skipped: 'fora do horário' };
  const lastMs = last ? new Date(last).getTime() : 0;
  if (nowMs - Math.max(lastMs, ws) < cfg.hours * 3600000) return { ok: true };
  const since = last || new Date(ws).toISOString();
  const rescue = await db.one("SELECT CAST(COUNT(*) AS INTEGER) AS n FROM rescue_sessions WHERE area = 'session' AND start_at > ?", [since]);
  await db.setSetting('lmi_alert_since', since);
  await db.setSetting('lmi_alert_at', new Date(nowMs).toISOString());
  await db.setSetting('lmi_alert_rescue', String(rescue.n || 0));
  console.warn(`[logmein alerta] nenhuma sessão desde ${since}`);
  await notify('alerta', { since, rescueCount: rescue.n || 0, hours: cfg.hours });
  return { alert: true, since };
}

// Chamado a cada envio do LogMeIn: marca o horário e encerra um alerta aberto.
async function received() {
  await db.setSetting('lmi_last_received', new Date().toISOString());
  const current = await state();
  if (!current.active) return { ok: true };
  await clearState();
  console.log('[logmein alerta] sessões voltaram a chegar');
  await notify('normalizado', { since: current.since });
  return { cleared: true };
}

const describe = (cfg) => {
  const d = cfg.days;
  const days = d.length === 7 ? 'todos os dias' : d.length > 1 && d.every((x, i) => i === 0 || x === d[i - 1] + 1) ? `${DAY_NAMES[d[0]]} a ${DAY_NAMES[d[d.length - 1]]}` : d.map((x) => DAY_NAMES[x]).join(', ');
  return `${days}, das ${cfg.start} às ${cfg.end}`;
};

async function status() {
  const cfg = await config();
  return { config: cfg, schedule: describe(cfg), lastReceived: await lastReceived(), ...(await state()) };
}

module.exports = { config, saveConfig, check, received, status, windowStart, DEFAULTS };
