// Integração com o ConectDesk (plataforma de acesso remoto da ACS), pela API de integração v1 (somente leitura).
// O ConectDesk não avisa a Central (não há webhook): a Central consulta /atendimentos a cada 2 minutos, só o que mudou
// (alterados_desde + cursor). Cada atendimento:
//  - fica guardado em conectdesk_sessions (relatórios: espera, duração, desistências, avaliação);
//  - atendido a partir da conexão: vira rascunho de ticket de cada técnico que passou por ele, na mesma lista das
//    sessões do LogMeIn (logmein_sessions com source = 'conectdesk'); ao terminar, a conversa vai para o ticket.
// O técnico é reconhecido pelo e-mail (tecnico_email = e-mail do cadastro); sem ele, pelo "Nome no ConectDesk" da Equipe ou pelo nome.
const db = require('./db');
const logmein = require('./logmein');

const DEFAULT_BASE = 'https://acs.conectdesk.com.br/api/integracao/v1';
const DAY = 86400000;
const HISTORY_DAYS = 60;
const CALLS_PER_RUN = 40; // limite da API: 60 consultas por minuto por chave
const fail = (status, message) => Object.assign(new Error(message), { status });
const now = () => new Date().toISOString();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = async (k, d) => {
  try {
    return JSON.parse((await db.getSetting(k)) || '') ?? d;
  } catch {
    return d;
  }
};

async function settings() {
  return {
    key: await db.getSetting('conectdesk_key'),
    base: (await db.getSetting('conectdesk_base')) || DEFAULT_BASE,
    since: await db.getSetting('conectdesk_since'),
    draftsFrom: await db.getSetting('conectdesk_drafts_from'),
  };
}

async function call(path, { key, base }) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    let res;
    try {
      res = await fetch(base + path, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
    } catch (e) {
      if (attempt === 3) throw fail(502, `ConectDesk sem resposta (${e.message}).`);
      await wait(3000 * attempt);
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      if (attempt === 3) throw fail(502, `ConectDesk respondeu ${res.status}. Tente de novo em alguns minutos.`);
      await wait((Number(res.headers.get('retry-after')) || 5 * attempt) * 1000);
      continue;
    }
    let body = {};
    try {
      body = await res.json();
    } catch {}
    if (res.status === 401) throw fail(400, 'Chave do ConectDesk inválida, incompleta ou revogada.');
    if (res.status === 403) throw fail(400, 'A chave do ConectDesk não tem a permissão necessária (marque "Histórico de atendimentos" e "Conversas").');
    if (!res.ok) throw fail(400, `ConectDesk ${res.status}: ${body.erro || 'erro'}`);
    return body;
  }
}

// ---------- configuração ----------
async function config() {
  const s = await settings();
  const rows = await db.one('SELECT CAST(COUNT(*) AS INTEGER) AS n, MIN(criado_em) AS first FROM conectdesk_sessions');
  return {
    connected: !!s.key,
    keyHint: s.key ? s.key.slice(0, 8) + '…' : null,
    base: s.base,
    rows: rows.n,
    since: rows.first,
    lastSync: await db.getSetting('conectdesk_last_sync'),
    lastError: await db.getSetting('conectdesk_last_error'),
    draftsFrom: s.draftsFrom,
    running,
    backfillPending: !!s.key && !(await db.getSetting('conectdesk_backfill_done')),
    unmatched: await stillUnmatched(),
  };
}

// A chave é colada pelo administrador; testada antes de salvar e nunca devolvida pela API da Central.
async function connect(rawKey, rawBase) {
  const key = String(rawKey || '').trim();
  if (!/^cdk_[A-Za-z0-9_-]{16,}$/.test(key)) throw fail(400, 'Cole a chave completa do ConectDesk (começa com cdk_).');
  const base = String(rawBase || '').trim().replace(/\/+$/, '') || DEFAULT_BASE;
  if (!/^https:\/\/[^\s/]+\/\S*$/.test(base + '/') && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(base + '/')) throw fail(400, 'Endereço da API inválido (use https://…/api/integracao/v1).');
  const first = await call('/atendimentos?limite=1', { key, base });
  const any = first.itens && first.itens[0];
  if (any) {
    try {
      await call(`/atendimentos/${encodeURIComponent(any.id)}/chat?limite=1`, { key, base });
    } catch (e) {
      throw fail(400, `A chave lê os atendimentos, mas não as conversas. ${e.message}`);
    }
  }
  await db.setSetting('conectdesk_key', key);
  await db.setSetting('conectdesk_base', base);
  await db.setSetting('conectdesk_last_error', '');
  // Rascunhos só para atendimentos iniciados a partir de agora (o histórico vai só para os relatórios).
  if (!(await db.getSetting('conectdesk_drafts_from'))) await db.setSetting('conectdesk_drafts_from', now());
  queue();
  return config();
}

async function disconnect() {
  await db.setSetting('conectdesk_key', '');
  return config();
}

// ---------- técnicos ----------
// O técnico é reconhecido pelo e-mail (tecnico_email = e-mail do cadastro na Central); sem e-mail igual, pelo nome
// ("Nome no ConectDesk" da Equipe ou o nome do cadastro).
let userCache = null;
async function techUsers() {
  if (userCache && userCache.at > Date.now() - 60000) return userCache;
  const byName = new Map();
  const byEmail = new Map();
  const users = await db.all('SELECT id, name, email, conectdesk_name FROM users WHERE active = 1');
  for (const u of users) if (u.name && !byName.has(logmein.norm(u.name))) byName.set(logmein.norm(u.name), u.id);
  for (const u of users) if (u.conectdesk_name) byName.set(logmein.norm(u.conectdesk_name), u.id); // o nome no ConectDesk prevalece
  for (const u of users) if (u.email) byEmail.set(String(u.email).trim().toLowerCase(), u.id);
  userCache = { at: Date.now(), byName, byEmail };
  return userCache;
}
const clearUserCache = () => (userCache = null);
const emailOf = (t) => String((t && t.tecnico_email) || '').trim().toLowerCase();
async function userFor(t) {
  const u = await techUsers();
  return (emailOf(t) && u.byEmail.get(emailOf(t))) || u.byName.get(logmein.norm(t.tecnico)) || null;
}
// Aviso da configuração: só quem continua sem cadastro (quem já foi ligado na Equipe sai da lista).
async function stillUnmatched() {
  const out = [];
  for (const x of await getJson('conectdesk_unmatched', [])) if (!(await userFor({ tecnico: x.name, tecnico_email: x.email }))) out.push(x);
  return out;
}

async function noteUnmatched(t) {
  const list = await getJson('conectdesk_unmatched', []);
  if (list.some((x) => x.name === t.tecnico)) return;
  list.unshift({ name: t.tecnico, email: emailOf(t) || null, at: now() });
  await db.setSetting('conectdesk_unmatched', JSON.stringify(list.slice(0, 30)));
}

// ---------- atendimento → dados no formato dos rascunhos ----------
const hmsShort = (s) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.max(1, Math.round(s / 60))} min`);
const sessionIdOf = (a) => (a.ticket && a.ticket.numero) || a.id;
const brTime = (iso) => new Date(new Date(iso).getTime() - 3 * 3600000).toISOString().slice(11, 16);
const chatText = (items) => items.map((m) => `${brTime(m.enviado_em)} ${m.nome_remetente || (m.remetente === 'cliente' ? 'Cliente' : 'Técnico')}: ${m.mensagem || ''}`).join('\n');
// Mesmos campos do formulário do LogMeIn (cfield0..4), para a descrição pré-pronta e o reconhecimento do cliente.
function fieldsOf(a) {
  const c = a.cliente || {};
  return {
    source: 'conectdesk',
    cd_id: a.id,
    sessionid: sessionIdOf(a),
    cfield0: c.nome || '',
    cfield1: c.empresa || (c.cadastro && (c.cadastro.razao_social || c.cadastro.nome)) || '',
    cfield2: c.telefone || '',
    cfield3: a.problema || '',
    cfield4: c.cnpj || '',
    waitingtime: String(a.tempo_espera_segundos || 0),
    worktime: String(a.tempo_atendimento_segundos || 0),
    setor: a.setor || '',
    grupo: a.grupo || '',
    techname: a.tecnico || '',
  };
}
const CUSTOMER_LABELS = [['cfield0', 'Seu nome'], ['cfield1', 'Empresa'], ['cfield2', 'Telefone para contato'], ['cfield3', 'Descreva o problema'], ['cfield4', 'Seu CNPJ']];
const customerFields = (f) => CUSTOMER_LABELS.filter(([k]) => f[k]).map(([k, l]) => `${l}: ${f[k]}`);

async function saveSession(a) {
  const ts = now();
  const vals = [
    a.ticket && a.ticket.numero ? String(a.ticket.numero) : null,
    a.status || null,
    a.setor || null,
    a.grupo || null,
    a.tecnico || null,
    JSON.stringify(a.cliente || {}),
    a.problema || null,
    a.entrou_na_fila_em || a.criado_em,
    a.primeiro_atendimento_em || null,
    a.encerrado_em || null,
    a.tempo_espera_segundos ?? null,
    a.tempo_atendimento_segundos ?? null,
    a.avaliacao ? JSON.stringify(a.avaliacao) : null,
    a.alterado_em || null,
    ts,
    a.encerrado_por || null,
    emailOf(a) || null,
  ];
  await db.all(
    `INSERT INTO conectdesk_sessions (id, numero, status, setor, grupo, tecnico, cliente, problema, criado_em, inicio, fim, espera_sec, atendimento_sec, avaliacao, alterado_em, synced_at, encerrado_por, tecnico_email)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET numero = excluded.numero, status = excluded.status, setor = excluded.setor, grupo = excluded.grupo,
       tecnico = excluded.tecnico, cliente = excluded.cliente, problema = excluded.problema, criado_em = excluded.criado_em, inicio = excluded.inicio,
       fim = excluded.fim, espera_sec = excluded.espera_sec, atendimento_sec = excluded.atendimento_sec, avaliacao = excluded.avaliacao,
       alterado_em = excluded.alterado_em, synced_at = excluded.synced_at, encerrado_por = excluded.encerrado_por, tecnico_email = excluded.tecnico_email`,
    [a.id, ...vals]
  );
}

// Um rascunho por técnico que passou pelo atendimento (como nas transferências do LogMeIn).
async function syncDrafts(a, detail, ctx) {
  const f = fieldsOf(a);
  const sid = String(f.sessionid);
  const ended = a.status === 'encerrado' || a.status === 'desconectado' ? a.encerrado_em || now() : null;
  const segs = (detail.tecnicos || []).filter((t) => t.tecnico);
  if (!segs.length && a.tecnico) segs.push({ tecnico: a.tecnico, tecnico_email: a.tecnico_email, tecnico_id: a.tecnico_id, iniciado_em: a.primeiro_atendimento_em });
  const order = [];
  for (const s of segs) if (!order.some((o) => o.tecnico === s.tecnico)) order.push(s);
  const rows = await db.all("SELECT * FROM logmein_sessions WHERE session_id = ? AND source = 'conectdesk' ORDER BY id", [sid]);
  const ts = now();
  let changed = false;
  for (const [i, s] of order.entries()) {
    const techKey = `cd:${logmein.norm(s.tecnico)}`;
    const mine = (detail.tecnicos || []).filter((t) => t.tecnico === s.tecnico);
    const workSec = mine.reduce((n, t) => n + (Number(t.duracao_segundos) || 0), 0) || Number(a.tempo_atendimento_segundos) || 0;
    // Transferência: quem passou e o comentário (mesmo formato do LogMeIn: "Nome: comentário").
    const prevSeg = i > 0 ? segs.slice(0, segs.indexOf(s)).reverse().find((t) => t.tecnico !== s.tecnico) : null;
    const transfer = prevSeg ? (prevSeg.comentario_transferencia ? `${prevSeg.tecnico}: ${prevSeg.comentario_transferencia}` : prevSeg.tecnico) : '';
    const raw = { ...f, techname: s.tecnico, tech_email: emailOf(s) || undefined, tech_cd_id: s.tecnico_id ?? undefined, worktime: String(workSec), ...(transfer ? { transferido: transfer } : {}) };
    const existing = rows.find((r) => r.tech_id === techKey);
    if (!existing) {
      const userId = await userFor(s);
      if (!userId) await noteUnmatched(s);
      await db.all(
        `INSERT INTO logmein_sessions (session_id, source, tech_id, tech_name, user_id, customer_name, customer_fields, client_id, notes, work_time, raw, status, transferred_by, started_at, ended_at, created_at, updated_at)
         VALUES (?, 'conectdesk', ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          sid,
          techKey,
          s.tecnico,
          userId,
          f.cfield1 || f.cfield0 || null,
          JSON.stringify(customerFields(f)),
          await logmein.suggestClient([f.cfield4, f.cfield1].filter(Boolean)),
          ended && workSec ? hmsShort(workSec) : null,
          JSON.stringify(raw),
          userId ? 'pendente' : 'ignorado',
          prevSeg ? prevSeg.tecnico : null,
          s.iniciado_em || a.primeiro_atendimento_em || ts,
          ended,
          ts,
          ts,
        ]
      );
      ctx.drafts++;
      changed = true;
      continue;
    }
    // Técnico ligado depois (ex.: "Nome no ConectDesk" preenchido na Equipe): o rascunho passa a ser dele.
    const linked = existing.status === 'ignorado' ? await userFor(s) : null;
    if (linked) {
      await db.all("UPDATE logmein_sessions SET user_id = ?, status = 'pendente', updated_at = ? WHERE id = ?", [linked, ts, existing.id]);
      existing.status = 'pendente';
    }
    const justEnded = ended && !existing.ended_at;
    const prevRaw = (() => {
      try {
        return JSON.parse(existing.raw || '{}');
      } catch {
        return {};
      }
    })();
    await db.all('UPDATE logmein_sessions SET raw = ?, work_time = ?, ended_at = ?, updated_at = ? WHERE id = ?', [
      JSON.stringify({ ...prevRaw, ...raw, chatlog: prevRaw.chatlog || raw.chatlog }),
      ended && workSec ? hmsShort(workSec) : existing.work_time,
      existing.ended_at || ended,
      justEnded ? ts : existing.updated_at,
      existing.id,
    ]);
    if (justEnded && existing.status === 'convertido' && existing.ticket_number)
      await logmein.logEndOnTicket({ ...existing, source: 'conectdesk', work_time: workSec ? hmsShort(workSec) : existing.work_time });
    changed = changed || justEnded;
  }
  return { ended, changed, sid };
}

// Conversa do atendimento encerrado: fica no rascunho (vai para o ticket quando ele for aberto) e entra nos tickets já abertos.
async function syncChat(a, sid, opts, ctx) {
  const rows = await db.all("SELECT * FROM logmein_sessions WHERE session_id = ? AND source = 'conectdesk' ORDER BY id", [sid]);
  const hasChat = (r) => {
    try {
      return !!JSON.parse(r.raw || '{}').chatlog;
    } catch {
      return false;
    }
  };
  // Só busca se algum rascunho ainda não tem a conversa ou algum ticket aberto ainda não a registrou.
  if (!rows.some((r) => !hasChat(r) || (r.status === 'convertido' && !Number(r.chat_logged)))) return true;
  const stored = rows.map((r) => (hasChat(r) ? JSON.parse(r.raw).chatlog : null)).find(Boolean);
  if (stored) {
    for (const r of rows) {
      if (!hasChat(r)) await db.all('UPDATE logmein_sessions SET raw = ? WHERE id = ?', [JSON.stringify({ ...JSON.parse(r.raw || '{}'), chatlog: stored }), r.id]);
      if (r.status === 'convertido') await logmein.logChat({ ...r, source: 'conectdesk' }, stored);
    }
    return true;
  }
  const items = [];
  let cursor = null;
  do {
    if (ctx.calls >= CALLS_PER_RUN) return false;
    ctx.calls++;
    const b = await call(`/atendimentos/${encodeURIComponent(a.id)}/chat?limite=500${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`, opts);
    items.push(...(b.itens || []));
    cursor = b.tem_mais ? b.proximo_cursor : null;
  } while (cursor && items.length < 5000);
  const chat = chatText(items);
  if (!chat) return true;
  for (const r of rows) {
    let raw = {};
    try {
      raw = JSON.parse(r.raw || '{}');
    } catch {}
    if (!raw.chatlog) await db.all('UPDATE logmein_sessions SET raw = ? WHERE id = ?', [JSON.stringify({ ...raw, chatlog: chat }), r.id]);
    if (r.status === 'convertido') await logmein.logChat({ ...r, source: 'conectdesk' }, chat);
  }
  return true;
}

// ---------- sincronização ----------
let running = false;
let lastStats = null;
async function sync() {
  const s = await settings();
  if (!s.key || running) return { skipped: true };
  running = true;
  const opts = { key: s.key, base: s.base };
  const ctx = { calls: 0, items: 0, drafts: 0 };
  // Primeira vez: histórico de 60 dias (só relatórios). Depois: o que mudou desde a última data vista.
  let since = s.since || new Date(Date.now() - HISTORY_DAYS * DAY).toISOString();
  const draftsFrom = s.draftsFrom || now();
  const recentCut = new Date(Date.now() - 2 * DAY).toISOString();
  const arrivalCut = new Date(Date.now() - 15 * 60000).toISOString();
  let newArrival = false;
  try {
    let cursor = null;
    let stopped = false; // sem consultas sobrando nesta rodada: continua na próxima a partir do último item tratado
    for (;;) {
      if (ctx.calls >= CALLS_PER_RUN) {
        stopped = true;
        break;
      }
      ctx.calls++;
      const page = await call(`/atendimentos?limite=100&alterados_desde=${encodeURIComponent(since)}${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`, opts);
      for (const a of page.itens || []) {
        // Rascunhos: atendimentos com técnico, iniciados depois da conexão e alterados nos últimos 2 dias.
        const attended = a.primeiro_atendimento_em && a.primeiro_atendimento_em >= draftsFrom && (a.alterado_em || '') >= recentCut;
        if (attended && ctx.calls >= CALLS_PER_RUN) {
          stopped = true;
          break;
        }
        await saveSession(a);
        ctx.items++;
        if ((a.criado_em || '') >= arrivalCut) newArrival = true;
        if (attended) {
          ctx.calls++;
          const detail = (await call(`/atendimentos/${encodeURIComponent(a.id)}`, opts)).item || {};
          const r = await syncDrafts(a, detail, ctx);
          if (r.ended && (await syncChat(a, r.sid, opts, ctx)) === false) {
            stopped = true;
            break; // conversa fica para a próxima rodada (o item volta, pois a data não avançou)
          }
        }
        if (a.alterado_em && a.alterado_em > since) since = a.alterado_em;
      }
      // alterados_desde inclui a própria data: guardar a última vista é seguro (o item volta e só é atualizado).
      await db.setSetting('conectdesk_since', since);
      if (stopped) break;
      cursor = page.tem_mais ? page.proximo_cursor : null;
      if (!cursor) break;
    }
    if (!stopped) await db.setSetting('conectdesk_backfill_done', '1');
    await db.setSetting('conectdesk_last_sync', now());
    await db.setSetting('conectdesk_last_error', '');
    lastStats = { ...ctx, at: now() };
    return { ok: true, ...ctx, newArrival };
  } catch (e) {
    await db.setSetting('conectdesk_last_error', `${new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}: ${e.message}`);
    console.error('[conectdesk]', e.message);
    return { ok: false, error: e.message, ...ctx };
  } finally {
    running = false;
  }
}

let onArrival = null;
function queue() {
  sync()
    .then((r) => r && r.newArrival && onArrival && onArrival())
    .catch((e) => console.error('[conectdesk]', e.message));
}
const setOnArrival = (fn) => (onArrival = fn);

module.exports = { DEFAULT_BASE, config, connect, disconnect, sync, queue, setOnArrival, clearUserCache, fieldsOf, chatText, stats: () => lastStats };
