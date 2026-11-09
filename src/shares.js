// Compartilhamento de ticket com a revenda: link de consulta (somente leitura, sem login),
// válido por 45 dias e renovável. Mostra dados do ticket, descrição, registros (sem notas internas),
// mudanças de status e anexos/vídeos. Pode ser cancelado a qualquer momento.
const crypto = require('crypto');
const db = require('./db');
const tickets = require('./tickets');
const mailer = require('./mailer');
const RichText = require('../public/richtext');
const { statusByKey, priorityByKey } = require('./constants');

const DAYS = 45;
const TZ = process.env.APP_TZ || 'America/Sao_Paulo';
const fail = (status, message) => Object.assign(new Error(message), { status });
const now = () => new Date().toISOString();
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' }) : '-');
const fmtDay = (iso) => new Date(iso).toLocaleDateString('pt-BR', { timeZone: TZ });
const baseUrl = (origin) => (process.env.APP_URL || origin || '').replace(/\/$/, '');

async function ticketOrFail(number) {
  const t = await tickets.getTicket(number);
  if (!t) throw fail(404, 'Ticket não encontrado.');
  return t;
}

async function activeShare(ticketId) {
  return db.one('SELECT * FROM ticket_shares WHERE ticket_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY id DESC LIMIT 1', [ticketId, now()]);
}

const view = (s, origin) => (s ? { url: `${baseUrl(origin)}/p/${s.token}`, created_at: s.created_at, expires_at: s.expires_at } : null);

async function info(number, origin) {
  const t = await ticketOrFail(number);
  return { share: view(await activeShare(t.id), origin), client_email: t.client_email || '' };
}

// Gera o link (ou renova por mais 45 dias o que já existe).
async function share(number, user, origin) {
  const t = await ticketOrFail(number);
  const expires = new Date(Date.now() + DAYS * 86400000).toISOString();
  const current = await activeShare(t.id);
  if (current) {
    await db.all('UPDATE ticket_shares SET expires_at = ? WHERE id = ?', [expires, current.id]);
    await tickets.addSystemAction(t.id, user.id, `Link de compartilhamento renovado por ${user.name} (válido até ${fmtDay(expires)}).`);
  } else {
    const token = crypto.randomBytes(24).toString('base64url');
    await db.all('INSERT INTO ticket_shares (ticket_id, token, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)', [t.id, token, user.id, now(), expires]);
    await tickets.addSystemAction(t.id, user.id, `Link de compartilhamento gerado por ${user.name} (válido até ${fmtDay(expires)}).`);
  }
  return view(await activeShare(t.id), origin);
}

async function revoke(number, user) {
  const t = await ticketOrFail(number);
  const current = await activeShare(t.id);
  if (!current) return { ok: true };
  await db.all('UPDATE ticket_shares SET revoked_at = ? WHERE ticket_id = ? AND revoked_at IS NULL', [now(), t.id]);
  await tickets.addSystemAction(t.id, user.id, `Link de compartilhamento cancelado por ${user.name}.`);
  return { ok: true };
}

// Envia o link por e-mail (Brevo) — normalmente para o e-mail da revenda no cadastro de cliente.
async function email(number, to, user, origin) {
  const address = String(to || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) throw fail(400, 'Informe um e-mail válido.');
  const t = await ticketOrFail(number);
  const s = (await activeShare(t.id)) ? view(await activeShare(t.id), origin) : await share(number, user, origin);
  const subject = `Ticket ${t.number} — ${t.title} (${t.nome_fantasia})`;
  const html = `<div style="font-family:Poppins,Segoe UI,Arial,sans-serif;font-size:14px;color:#1d1d1f;max-width:620px;border-top:4px solid #E30613;padding-top:10px">
    <p style="margin:0 0 12px;font-weight:700;color:#333136">ACS · Central de Atendimentos</p>
    <p>Olá,</p>
    <p>Segue o acompanhamento do atendimento <b>${esc(t.number)}</b> — ${esc(t.title)}.</p>
    <p>Status atual: <b>${esc(statusByKey(t.status)?.label || t.status)}</b>.</p>
    <p><a href="${esc(s.url)}" style="background:#E30613;color:#fff;padding:9px 16px;border-radius:8px;text-decoration:none;display:inline-block;font-weight:600">Ver o atendimento</a></p>
    <p style="color:#6b6b70;font-size:12px">O link mostra a descrição, os registros do atendimento e os anexos. Válido até ${esc(fmtDay(s.expires_at))}.</p>
    <p>Atenciosamente,<br>${esc(user.name)} — Central de Atendimentos</p>
    <p style="margin:16px 0 0;padding-top:10px;border-top:1px solid #e6e6e8;font-weight:700;color:#333136;font-size:12px">Seja <span style="color:#E30613">ACS</span>ertivo!</p></div>`;
  const text = `Olá,\n\nSegue o acompanhamento do atendimento ${t.number} — ${t.title}.\nStatus atual: ${statusByKey(t.status)?.label || t.status}.\n\nVer o atendimento: ${s.url}\n(válido até ${fmtDay(s.expires_at)})\n\n${user.name} — Central de Atendimentos`;
  await mailer.send({ to: [{ email: address }], subject, html, text });
  await tickets.addSystemAction(t.id, user.id, `Link do atendimento enviado por e-mail para ${address} por ${user.name}.`);
  return { ok: true, to: address, share: s };
}

// ---------- página pública (somente leitura) ----------
async function byToken(token) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(String(token || ''))) return null;
  const s = await db.one('SELECT s.*, t.number FROM ticket_shares s JOIN tickets t ON t.id = s.ticket_id WHERE s.token = ?', [token]);
  if (!s || s.revoked_at || s.expires_at <= now()) return null;
  const t = await tickets.getTicket(s.number);
  if (!t) return null;
  // Nada de notas internas (nem os anexos delas).
  const internal = new Set(t.actions.filter((a) => a.internal && a.type !== 'sistema').map((a) => a.id));
  t.attachments = t.attachments.filter((a) => !internal.has(a.action_id));
  return { share: s, ticket: t };
}

function attLinks(list, token) {
  if (!list.length) return '';
  return `<div class="atts">${list
    .map((a) =>
      a.url
        ? `<a class="att" href="${esc(a.url)}" target="_blank" rel="noopener noreferrer">🎬 ${esc(a.filename)} <small>abrir ↗</small></a>`
        : /^image\//i.test(a.mime)
          ? `<a href="/p/${esc(token)}/anexo/${a.id}" target="_blank"><img src="/p/${esc(token)}/anexo/${a.id}" alt="${esc(a.filename)}" loading="lazy"></a>`
          : `<a class="att" href="/p/${esc(token)}/anexo/${a.id}">📄 ${esc(a.filename)}</a>`
    )
    .join('')}</div>`;
}

function renderPage({ share: s, ticket: t }) {
  const st = statusByKey(t.status) || { label: t.status, color: '#64748b' };
  const opening = t.actions.find((a) => a.type === 'abertura');
  const attsOf = (id) => t.attachments.filter((a) => a.action_id === id);
  const items = t.actions
    .filter((a) => (a.type === 'nota' && !a.internal) || (a.type === 'sistema' && /^(Status alterado|Card movido no Trello)/.test(a.body)))
    .map((a) =>
      a.type === 'sistema'
        ? `<div class="sys">⚙️ ${esc(a.body.replace(/^Card movido no Trello:/, 'Status alterado:'))} · ${esc(fmt(a.created_at))}</div>`
        : `<div class="card"><div class="who"><b>${esc(a.user_name || 'Suporte')}</b><span>${esc(fmt(a.created_at))}</span></div><div class="body">${esc(a.body)}</div>${attLinks(attsOf(a.id), s.token)}</div>`
    )
    .join('');
  const rows = [
    ['Cliente', t.nome_fantasia],
    ['Cliente final', t.end_client],
    ['Categoria', [t.category, t.subcategory].filter(Boolean).join(' › ')],
    ['Prioridade', priorityByKey(t.priority)?.label],
    ['Canal', t.channel],
    ['ID sessão', t.session_id],
    ['Aberto em', fmt(t.created_at)],
    ['Concluído em', t.closed_at ? fmt(t.closed_at) : null],
  ].filter(([, v]) => v);
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>Ticket ${esc(t.number)} — Central de Atendimentos</title>
<style>
:root{color-scheme:light dark;--brand:#E30613;--bg:#f6f6f7;--card:#fff;--text:#1d1d1f;--muted:#6b6b70;--line:#e6e6e8;--link:#c4040f}
@media (prefers-color-scheme:dark){:root{--bg:#26252a;--card:#302f35;--text:#f0f0f2;--muted:#a9a9af;--line:#403f46;--link:#ff6b73}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.55 'Poppins','Segoe UI',system-ui,Arial,sans-serif;border-top:4px solid var(--brand)}
.wrap{max-width:860px;margin:0 auto;padding:20px 16px 40px}a{color:var(--link)}
.top{display:flex;justify-content:space-between;align-items:center;gap:12px;padding-bottom:14px;margin-bottom:18px;border-bottom:1px solid var(--line)}
.logo{background:#fff;border-radius:8px;padding:4px 8px;display:inline-flex}.logo img{height:44px;display:block}
.brand{color:var(--muted);font-size:12px;text-align:right;line-height:1.5}
h1{font-size:20px;margin:0 0 4px}h1:after{content:'';display:block;width:44px;height:4px;border-radius:2px;background:var(--brand);margin:8px 0 12px}
h2{font-size:15px;margin:22px 0 8px;display:flex;align-items:center;gap:8px}h2:before{content:'';width:8px;height:8px;border-radius:50%;background:var(--brand)}
.badge{display:inline-block;padding:2px 10px;border-radius:12px;font-size:12px;font-weight:600;color:${esc(st.color)};border:1px solid ${esc(st.color)}}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:14px 16px;margin-bottom:10px}
.kv{display:grid;grid-template-columns:130px 1fr;gap:4px 10px;font-size:13px}.kv dt{color:var(--muted)}.kv dd{margin:0}
.who{display:flex;justify-content:space-between;gap:10px;font-size:13px;margin-bottom:6px}.who span{color:var(--muted)}
.body{white-space:pre-wrap;word-break:break-word}.sys{color:var(--muted);font-size:12px;margin:0 0 10px 4px}
.md h1,.md h2,.md h3{margin:10px 0 6px}.md p{margin:0 0 8px}.md pre{white-space:pre-wrap;background:var(--bg);padding:8px;border-radius:6px}
.atts{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}.atts img{height:110px;max-width:220px;object-fit:cover;border-radius:6px;border:1px solid var(--line)}
.att{border:1px solid var(--line);border-radius:6px;padding:6px 10px;font-size:13px;text-decoration:none}.att small{color:var(--muted)}
.foot{color:var(--muted);font-size:12px;margin-top:28px;padding-top:12px;border-top:1px solid var(--line);display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap}
.slogan{font-weight:700;color:var(--text)}.slogan em{color:var(--brand);font-style:normal}
</style></head><body><div class="wrap">
<div class="top"><span class="logo"><img src="/logo-acs.png" alt="ACS — Automação Comercial e Sistemas"></span><div class="brand">Central de Atendimentos<br>consulta do atendimento</div></div>
<h1>Ticket ${esc(t.number)} — ${esc(t.title)}</h1>
<div style="margin-bottom:14px"><span class="badge">${esc(st.label)}</span>${Number(t.is_revenda) ? ' <span class="badge" style="color:var(--muted);border-color:var(--line)">Atendimento de revenda</span>' : ''}</div>
<div class="card"><dl class="kv">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl></div>
<h2>Descrição do problema</h2>
<div class="card md">${RichText.toHtml(t.description)}${opening ? attLinks(attsOf(opening.id), s.token) : ''}</div>
<h2>Registros do atendimento</h2>
${items || '<div class="sys">Nenhum registro ainda.</div>'}
<div class="foot"><span>Página somente para consulta, gerada pela Central de Atendimentos da ACS. Link válido até ${esc(fmtDay(s.expires_at))}.</span><span class="slogan">Seja <em>ACS</em>ertivo!</span></div>
</div></body></html>`;
}

// Anexo pela página pública: só do ticket do link e fora de notas internas.
async function attachment(token, attId) {
  const found = await byToken(token);
  if (!found) return null;
  const a = found.ticket.attachments.find((x) => x.id === Number(attId));
  if (!a) return null;
  if (a.url) return { redirect: a.url };
  return tickets.attachmentContent(a.id);
}

const expiredPage = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Link indisponível</title></head>
<body style="font:15px Poppins,'Segoe UI',Arial,sans-serif;color:#1d1d1f;background:#f6f6f7;display:grid;place-items:center;min-height:100vh;margin:0;border-top:4px solid #E30613">
<div style="background:#fff;border:1px solid #e6e6e8;border-radius:12px;padding:28px;max-width:420px;text-align:center"><img src="/logo-acs.png" alt="ACS" style="height:56px;margin-bottom:12px"><h1 style="font-size:18px;margin:0 0 8px">Link indisponível</h1>
<p style="color:#6b6b70;margin:0">Este link de consulta expirou ou foi cancelado. Peça um novo link ao suporte.</p></div></body></html>`;

module.exports = { DAYS, info, share, revoke, email, byToken, renderPage, attachment, expiredPage };
