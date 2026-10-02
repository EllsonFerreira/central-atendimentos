'use strict';
// Central de Atendimentos — SPA sem framework.

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const S = { me: null, meta: null, users: [], clients: [], stats: null };
const MAX_FILE = 10 * 1024 * 1024;

// ---------- utilitários ----------
async function api(method, url, body) {
  const opt = { method, headers: {} };
  if (body instanceof FormData) opt.body = body;
  else if (body !== undefined) {
    opt.headers['Content-Type'] = 'application/json';
    opt.body = JSON.stringify(body);
  }
  const res = await fetch(url, opt);
  const data = (res.headers.get('content-type') || '').includes('json') ? await res.json() : null;
  if (!res.ok) throw Object.assign(new Error((data && data.error) || `Erro ${res.status}`), { status: res.status });
  return data;
}

function toast(msg, type = 'ok') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), type === 'err' ? 6000 : 3000);
}

const fail = (err) => {
  if (err.status === 401) return showAuth();
  toast(err.message, 'err');
};

const statusOf = (k) => S.meta.statuses.find((s) => s.key === k) || { key: k, label: k, color: '#64748b' };
const prioOf = (k) => S.meta.priorities.find((p) => p.key === k) || { key: k, label: k, color: '#64748b' };
const badge = (k) => `<span class="badge" style="--c:${statusOf(k).color}">${esc(statusOf(k).label)}</span>`;
const prio = (k) => `<span class="prio" style="--c:${prioOf(k).color}">${esc(prioOf(k).label)}</span>`;
const fmt = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '-');
const size = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
function rel(iso) {
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  if (m < 1) return 'agora';
  if (m < 60) return `há ${m} min`;
  if (m < 1440) return `há ${Math.round(m / 60)} h`;
  return fmt(iso);
}
const opts = (items, selected, empty) =>
  (empty !== undefined ? `<option value="">${esc(empty)}</option>` : '') +
  items.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(selected ?? '') ? 'selected' : ''}>${esc(l)}</option>`).join('');
const statusOpts = (sel, empty) => opts(S.meta.statuses.map((s) => [s.key, s.label]), sel, empty);
const prioOpts = (sel, empty) => opts(S.meta.priorities.map((p) => [p.key, p.label]), sel, empty);
const userOpts = (sel, empty) => opts(S.users.filter((u) => u.active).map((u) => [u.id, u.name]), sel, empty);
const formData = (form) => Object.fromEntries(new FormData(form));

async function busy(btn, fn) {
  btn.disabled = true;
  try {
    return await fn();
  } finally {
    btn.disabled = false;
  }
}

// Seletor de anexos: clique, arrastar-e-soltar e colar print (Ctrl+V) no texto.
function attachPicker(root, pasteTarget) {
  const zone = $('.drop', root);
  const input = $('input[type=file]', root);
  const list = $('.chips', root);
  const files = [];
  const draw = () => {
    list.innerHTML = files
      .map((f, i) => `<span class="chip">${esc(f.name)} <small>${size(f.size)}</small><button type="button" data-i="${i}" title="Remover">×</button></span>`)
      .join('');
  };
  const add = (fl) => {
    for (const f of fl) {
      if (f.size > MAX_FILE) toast(`${f.name}: acima de 10 MB`, 'err');
      else files.push(f);
    }
    draw();
  };
  zone.onclick = () => input.click();
  input.onchange = () => {
    add(input.files);
    input.value = '';
  };
  zone.ondragover = (e) => {
    e.preventDefault();
    zone.classList.add('over');
  };
  zone.ondragleave = () => zone.classList.remove('over');
  zone.ondrop = (e) => {
    e.preventDefault();
    zone.classList.remove('over');
    add(e.dataTransfer.files);
  };
  pasteTarget.addEventListener('paste', (e) => {
    const items = [...(e.clipboardData?.items || [])];
    const imgs = items.filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter(Boolean);
    if (!imgs.length) return;
    if (!items.some((i) => i.type === 'text/plain')) e.preventDefault();
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    add(imgs.map((f, k) => new File([f], `print-${stamp}${k ? '-' + k : ''}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: f.type })));
    toast('Imagem colada como anexo.');
  });
  list.onclick = (e) => {
    const b = e.target.closest('button[data-i]');
    if (b) {
      files.splice(Number(b.dataset.i), 1);
      draw();
    }
  };
  return { files, clear: () => (files.splice(0), draw()) };
}
const pickerHtml = `<div class="picker"><div class="drop">📎 Clique, arraste arquivos aqui ou cole um print (Ctrl+V) no texto — até 10 MB por arquivo</div><input type="file" multiple hidden><div class="chips"></div></div>`;

function dialog(html, onSubmit) {
  const dlg = $('#dlg');
  dlg.innerHTML = `<form method="dialog">${html}</form>`;
  const form = $('form', dlg);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('button[type=submit]', form);
    try {
      await busy(btn, () => onSubmit(formData(form), form));
      dlg.close();
    } catch (err) {
      fail(err);
    }
  };
  $$('[data-close]', form).forEach((b) => (b.onclick = () => dlg.close()));
  dlg.showModal();
  return form;
}

// ---------- autenticação ----------
async function showAuth() {
  S.me = null;
  const { needsSetup } = await api('GET', '/api/setup-status');
  $('#app').innerHTML = `
    <div class="auth"><div class="card">
      <h1>Central de Atendimentos</h1>
      <p>${needsSetup ? 'Primeiro acesso: crie o usuário administrador.' : 'Entre com sua conta da equipe.'}</p>
      <form id="authForm">
        ${needsSetup ? '<div class="field"><label>Nome</label><input name="name" required autocomplete="name"></div>' : ''}
        <div class="field"><label>E-mail</label><input name="email" type="email" required autocomplete="username"></div>
        <div class="field"><label>Senha${needsSetup ? ' (mín. 8 caracteres)' : ''}</label><input name="password" type="password" required minlength="${needsSetup ? 8 : 1}" autocomplete="${needsSetup ? 'new-password' : 'current-password'}"></div>
        <button class="btn" type="submit">${needsSetup ? 'Criar administrador' : 'Entrar'}</button>
      </form>
    </div></div>`;
  $('#authForm').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await busy($('#authForm button'), () => api('POST', needsSetup ? '/api/setup' : '/api/login', formData(e.target)));
      boot();
    } catch (err) {
      toast(err.message, 'err');
    }
  };
}

async function boot() {
  try {
    S.me = await api('GET', '/api/me');
  } catch {
    return showAuth();
  }
  S.meta = await api('GET', '/api/meta');
  await refreshRefs();
  renderShell();
  route();
}

async function refreshRefs() {
  [S.users, S.clients] = await Promise.all([api('GET', '/api/users'), api('GET', '/api/clients')]);
}

async function refreshCounts() {
  try {
    S.stats = await api('GET', '/api/tickets/stats');
  } catch {
    return;
  }
  for (const s of S.meta.statuses) {
    const el = $(`[data-count="${s.key}"]`);
    if (el) el.textContent = S.stats.byStatus[s.key] || 0;
  }
  const mine = $('[data-count="mine"]');
  if (mine) mine.textContent = S.stats.mine;
}

// ---------- layout ----------
function renderShell() {
  const admin = S.me.role === 'admin';
  $('#app').innerHTML = `
    <div class="shell">
      <aside class="side">
        <div class="brand"><i>✓</i> Central de Atendimentos</div>
        <nav>
          <a href="#/" data-nav="painel">Painel</a>
          <a href="#/novo" data-nav="novo">+ Novo ticket</a>
          <a href="#/tickets?assignee=me&open=1" data-nav="meus">Meus tickets <span class="count" data-count="mine">0</span></a>
          <a href="#/tickets" data-nav="tickets">Todos os tickets</a>
          ${S.meta.statuses
            .map((s) => `<a class="sub" href="#/tickets?status=${s.key}" data-nav="st-${s.key}"><span><span class="dot" style="background:${s.color}"></span>${esc(s.label)}</span><span class="count" data-count="${s.key}">0</span></a>`)
            .join('')}
          <div class="sep">Cadastros</div>
          <a href="#/clientes" data-nav="clientes">Clientes</a>
          ${admin ? '<a href="#/usuarios" data-nav="usuarios">Equipe</a>' : ''}
          ${admin ? '<a href="#/config" data-nav="config">Configurações / Trello</a>' : ''}
          <a href="#/perfil" data-nav="perfil">Meu perfil</a>
        </nav>
        <div class="foot"><b>${esc(S.me.name)}</b>${admin ? 'Administrador' : 'Agente'} · <a href="#" id="logout" style="color:#9cc9ef">Sair</a></div>
      </aside>
      <div class="main">
        <header class="top">
          <form id="searchForm"><input name="q" placeholder="Buscar por nº do ticket, título, cliente ou solicitante…"></form>
          <span class="grow"></span>
          <a class="btn" href="#/novo">+ Novo ticket</a>
        </header>
        <section id="main"></section>
      </div>
    </div>`;
  $('#logout').onclick = async (e) => {
    e.preventDefault();
    await api('POST', '/api/logout');
    showAuth();
  };
  $('#searchForm').onsubmit = (e) => {
    e.preventDefault();
    const q = e.target.q.value.trim();
    if (/^\d{12,}$/.test(q)) location.hash = `#/tickets/${q}`;
    else location.hash = `#/tickets?q=${encodeURIComponent(q)}`;
  };
}

function setNav(key) {
  $$('.side nav a').forEach((a) => a.classList.toggle('on', a.dataset.nav === key));
}

// ---------- roteamento ----------
async function route() {
  if (!S.me) return;
  const [path, qs] = location.hash.replace(/^#/, '').split('?');
  const params = new URLSearchParams(qs || '');
  const main = $('#main');
  refreshCounts();
  try {
    let m;
    if (!path || path === '/') await pageDashboard(main);
    else if (path === '/novo') await pageNewTicket(main);
    else if ((m = path.match(/^\/tickets\/(\d+)$/))) await pageTicket(main, m[1]);
    else if (path === '/tickets') await pageTickets(main, params);
    else if (path === '/clientes') await pageClients(main);
    else if (path === '/usuarios') await pageUsers(main);
    else if (path === '/config') await pageConfig(main);
    else if (path === '/perfil') await pageProfile(main);
    else main.innerHTML = '<div class="empty">Página não encontrada.</div>';
  } catch (err) {
    fail(err);
  }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);

// ---------- painel ----------
async function pageDashboard(main) {
  setNav('painel');
  const [stats, recent] = await Promise.all([api('GET', '/api/tickets/stats'), api('GET', '/api/tickets?open=1')]);
  const open = S.meta.statuses.filter((s) => s.key !== 'concluido').reduce((n, s) => n + (stats.byStatus[s.key] || 0), 0);
  main.innerHTML = `
    <div class="head"><h1>Painel</h1><span class="muted">${new Date().toLocaleDateString('pt-BR', { dateStyle: 'full' })}</span></div>
    <div class="kpis">
      <div class="card kpi"><div class="l">Abertos hoje</div><div class="n">${stats.today}</div></div>
      <a class="card kpi" href="#/tickets?open=1" style="color:inherit"><div class="l">Em aberto (todos)</div><div class="n">${open}</div></a>
      <a class="card kpi" href="#/tickets?assignee=me&open=1" style="color:inherit"><div class="l">Meus em aberto</div><div class="n">${stats.mine}</div></a>
      <a class="card kpi" href="#/tickets?assignee=none&open=1" style="color:inherit"><div class="l">Sem responsável</div><div class="n">${stats.unassigned}</div></a>
    </div>
    <div class="status-tiles">
      ${S.meta.statuses
        .map((s) => `<a class="card tile" style="--c:${s.color}" href="#/tickets?status=${s.key}"><div class="muted small">${esc(s.label)}</div><div class="n">${stats.byStatus[s.key] || 0}</div></a>`)
        .join('')}
    </div>
    ${techMatrix(stats.byAssignee)}
    <div class="card"><div class="head" style="padding:14px 16px 0"><h2>Em aberto — atualizados recentemente</h2></div>${ticketTable(recent.slice(0, 15))}</div>`;
}

// Tabela técnico × status, cada número abre a lista filtrada.
function techMatrix(byAssignee) {
  const count = (uid, st) => (byAssignee.find((r) => (r.assignee_id ?? null) === uid && r.status === st) || { n: 0 }).n;
  const people = S.users.filter((u) => u.active || byAssignee.some((r) => r.assignee_id === u.id)).map((u) => ({ id: u.id, name: u.name }));
  if (byAssignee.some((r) => r.assignee_id == null)) people.push({ id: null, name: 'Sem responsável' });
  const cell = (uid, st) => {
    const n = count(uid, st);
    const href = `#/tickets?assignee=${uid ?? 'none'}${st ? '&status=' + st : ''}`;
    return `<td style="text-align:center">${n ? `<a href="${href}"><b>${n}</b></a>` : '<span class="muted">0</span>'}</td>`;
  };
  return `<div class="card" style="margin-bottom:18px"><div class="head" style="padding:14px 16px 0"><h2>Tickets por técnico</h2></div>
    <div class="table-wrap"><table class="table"><thead><tr><th>Técnico</th>
      ${S.meta.statuses.map((s) => `<th style="text-align:center"><span class="prio" style="--c:${s.color}">${esc(s.label)}</span></th>`).join('')}
      <th style="text-align:center">Em aberto</th></tr></thead><tbody>
    ${people
      .map((p) => {
        const open = S.meta.statuses.filter((s) => s.key !== 'concluido').reduce((n, s) => n + count(p.id, s.key), 0);
        return `<tr><td><b>${esc(p.name)}</b></td>${S.meta.statuses.map((s) => cell(p.id, s.key)).join('')}
          <td style="text-align:center">${open ? `<a href="#/tickets?assignee=${p.id ?? 'none'}&open=1"><b>${open}</b></a>` : '<span class="muted">0</span>'}</td></tr>`;
      })
      .join('')}
    </tbody></table></div></div>`;
}

function ticketTable(rows) {
  if (!rows.length) return '<div class="empty">Nenhum ticket encontrado.</div>';
  return `<div class="table-wrap"><table class="table"><thead><tr>
      <th>Ticket</th><th>Assunto / Cliente</th><th>Status</th><th class="hide-sm">Prioridade</th><th class="hide-sm">Responsável</th><th class="hide-sm">Atualizado</th><th></th>
    </tr></thead><tbody>
    ${rows
      .map(
        (t) => `<tr class="click" data-go="#/tickets/${t.number}">
        <td class="mono">${t.number}</td>
        <td><div class="t-title">${esc(t.title)}</div><div class="muted small">${esc(t.nome_fantasia)}${t.category ? ' · ' + esc(t.category) : ''}</div></td>
        <td>${badge(t.status)}</td>
        <td class="hide-sm">${prio(t.priority)}</td>
        <td class="hide-sm">${esc(t.assignee_name || '—')}</td>
        <td class="hide-sm muted small" title="${fmt(t.updated_at)}">${rel(t.updated_at)}</td>
        <td>${t.trello_card_url ? `<a href="${esc(t.trello_card_url)}" target="_blank" rel="noopener" title="Abrir card no Trello" onclick="event.stopPropagation()">Trello ↗</a>` : ''}</td>
      </tr>`
      )
      .join('')}
    </tbody></table></div>`;
}
document.addEventListener('click', (e) => {
  const row = e.target.closest('[data-go]');
  if (row && !e.target.closest('a,button')) location.hash = row.dataset.go;
});

// ---------- lista de tickets ----------
async function pageTickets(main, params) {
  const status = params.get('status') || '';
  const assignee = params.get('assignee') || '';
  const navKey = status ? `st-${status}` : assignee === 'me' ? 'meus' : 'tickets';
  setNav(navKey);
  const rows = await api('GET', '/api/tickets?' + params.toString());
  const client = params.get('client') ? S.clients.find((c) => String(c.id) === params.get('client')) : null;
  const tech = S.users.find((u) => String(u.id) === assignee);
  const who = assignee === 'me' ? 'Meus tickets' : assignee === 'none' ? 'Sem responsável' : tech ? tech.name : client ? `Tickets — ${client.nome_fantasia}` : '';
  const title = [who, status ? statusOf(status).label : ''].filter(Boolean).join(' · ') || 'Tickets';
  main.innerHTML = `
    <div class="head"><h1>${esc(title)} <span class="muted small">(${rows.length})</span></h1>
      <div class="actions"><a class="btn ghost" href="/api/export.csv">Exportar CSV</a><a class="btn" href="#/novo">+ Novo ticket</a></div></div>
    <div class="card">
      <form class="filters" id="filters">
        <input name="q" placeholder="Buscar…" value="${esc(params.get('q') || '')}">
        <select name="status"><option value="">Todos os status</option><option value="__open" ${params.get('open') === '1' && !status ? 'selected' : ''}>Somente em aberto</option>${statusOpts(status)}</select>
        <select name="priority">${prioOpts(params.get('priority'), 'Todas as prioridades')}</select>
        <select name="assignee"><option value="">Todos os responsáveis</option><option value="me" ${assignee === 'me' ? 'selected' : ''}>Meus</option><option value="none" ${assignee === 'none' ? 'selected' : ''}>Sem responsável</option>${userOpts(assignee)}</select>
        <button class="btn ghost" type="submit">Filtrar</button>
      </form>
      ${ticketTable(rows)}
    </div>`;
  const form = $('#filters');
  const apply = () => {
    const d = formData(form);
    const p = new URLSearchParams();
    if (d.q) p.set('q', d.q);
    if (d.status === '__open') p.set('open', '1');
    else if (d.status) p.set('status', d.status);
    if (d.priority) p.set('priority', d.priority);
    if (d.assignee) p.set('assignee', d.assignee);
    if (params.get('client')) p.set('client', params.get('client'));
    location.hash = '#/tickets' + (p.toString() ? '?' + p : '');
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    apply();
  };
  $$('select', form).forEach((s) => (s.onchange = apply));
}

// ---------- novo ticket ----------
// Busca de cliente por parte do nome fantasia, razão social ou CNPJ (com ou sem pontuação).
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
function searchClients(q) {
  const text = norm(q).trim();
  const digits = q.replace(/\D/g, '');
  if (text.length < 2 && digits.length < 3) return [];
  return S.clients
    .filter(
      (c) =>
        norm(c.nome_fantasia).includes(text) ||
        norm(c.razao_social).includes(text) ||
        (digits.length >= 3 && String(c.cnpj || '').replace(/\D/g, '').includes(digits))
    )
    .slice(0, 10);
}

function clientAutocomplete(root, onChange) {
  const input = $('.ac input[type=search]', root);
  const hidden = $('.ac input[type=hidden]', root);
  const list = $('.ac-list', root);
  let items = [];
  let active = -1;
  const close = () => {
    list.hidden = true;
    active = -1;
  };
  const draw = () => {
    if (!items.length) {
      list.innerHTML = `<div class="ac-empty">Nenhum cliente encontrado. Use “+ Cliente” para cadastrar.</div>`;
    } else {
      list.innerHTML = items
        .map(
          (c, i) => `<div class="ac-item ${i === active ? 'on' : ''}" data-i="${i}"><b>${esc(c.nome_fantasia)}</b>
            <span class="muted small">${esc([c.razao_social, c.cnpj].filter(Boolean).join(' · ') || 'sem razão social / CNPJ')}</span></div>`
        )
        .join('');
    }
    list.hidden = false;
  };
  const pick = (c) => {
    hidden.value = c ? c.id : '';
    input.value = c ? c.nome_fantasia : '';
    close();
    onChange(c);
  };
  input.oninput = () => {
    if (hidden.value) {
      hidden.value = '';
      onChange(null);
    }
    items = searchClients(input.value);
    active = items.length ? 0 : -1;
    if (input.value.trim().length < 2) return close();
    draw();
  };
  input.onkeydown = (e) => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      draw();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (items[active]) pick(items[active]);
    } else if (e.key === 'Escape') close();
  };
  list.onmousedown = (e) => {
    const el = e.target.closest('[data-i]');
    if (el) {
      e.preventDefault();
      pick(items[Number(el.dataset.i)]);
    }
  };
  input.onblur = () => setTimeout(close, 100);
  return { pick };
}

async function pageNewTicket(main) {
  setNav('novo');
  const admin = S.me.role === 'admin';
  const trelloTag = (u) => (u.trello_username ? `<span class="muted small">@${esc(u.trello_username)}</span>` : '<span class="muted small">(sem Trello)</span>');
  main.innerHTML = `
    <div class="head"><h1>Novo ticket</h1><span class="muted small">O número (AAAAMMDD + sequencial) é gerado ao salvar.</span></div>
    <form id="newForm" class="new-grid">
      <div class="card pad">
        <div class="field"><label>Cliente *</label>
          <div style="display:flex;gap:8px">
            <div class="ac"><input type="search" placeholder="Digite parte do nome fantasia, razão social ou CNPJ…" autocomplete="off" autofocus>
              <input type="hidden" name="client_id"><div class="ac-list" hidden></div></div>
            <button type="button" class="btn ghost" id="newClient">+ Cliente</button></div>
          <div id="clientInfo" class="client-info muted small"></div></div>
        <div class="field"><label>Título do problema *</label><input name="title" required maxlength="200" placeholder="Ex.: Erro ao emitir NF-e no módulo fiscal"></div>
        <div class="field"><label>Descrição completa do problema *</label>
          <textarea name="description" required rows="10" placeholder="Descreva o problema, passos para reproduzir, mensagens de erro, o que já foi testado… Cole prints com Ctrl+V."></textarea></div>
        ${pickerHtml}
      </div>
      <div class="card pad">
        <div class="row"><div class="field"><label>Canal</label><select name="channel">${opts(S.meta.channels.map((c) => [c, c]), '', '—')}</select></div>
          <div class="field"><label>Categoria</label><select name="category">${opts(S.meta.categories.map((c) => [c, c]), '', '—')}</select></div></div>
        <div class="row"><div class="field"><label>Prioridade</label><select name="priority">${prioOpts('media')}</select></div>
          <div class="field"><label>Status inicial</label><select name="status">${statusOpts('em_analise')}</select></div></div>
        ${
          admin
            ? `<div class="field"><label>Responsável</label><select name="assignee_id">${userOpts(S.me.id, 'Sem responsável')}</select></div>
        <div class="field"><label>Acompanhamento (vira membro do card no Trello)</label>
          <div class="followers-box">${S.users
            .filter((u) => u.active)
            .map((u) => `<label class="check"><input type="checkbox" name="followers" value="${u.id}" ${u.id === S.me.id ? 'checked' : ''}> ${esc(u.name)} ${trelloTag(u)}</label>`)
            .join('')}</div></div>`
            : `<div class="field"><label>Responsável e acompanhamento no Trello</label>
          <div class="followers-box">${esc(S.me.name)} ${trelloTag(S.me)}</div>
          <div class="muted small" style="margin-top:4px">Definido pelo seu login. Só administradores podem alterar.</div></div>`
        }
        <div class="actions"><a class="btn ghost" href="#/tickets">Cancelar</a><button class="btn" type="submit">Abrir ticket</button></div>
      </div>
    </form>`;
  const form = $('#newForm');
  const picker = attachPicker($('.picker', form), form.description);
  const showClient = (c) => {
    $('#clientInfo').innerHTML = c
      ? `✔ ${esc([c.razao_social, c.cnpj].filter(Boolean).join(' · '))}${c.razao_social || c.cnpj ? '<br>' : ''}
         Solicitante: <b>${esc(c.contato || '—')}</b> · Contato: <b>${esc(c.telefone || c.email || '—')}</b>
         <span>(do cadastro do cliente)</span>`
      : '';
  };
  const ac = clientAutocomplete(form, showClient);
  $('#newClient').onclick = () =>
    clientDialog(null, async (id) => {
      await refreshRefs();
      ac.pick(S.clients.find((c) => c.id === id));
    });
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!form.client_id.value) {
      toast('Selecione o cliente na lista de sugestões.', 'err');
      return $('.ac input', form).focus();
    }
    const fd = new FormData(form);
    picker.files.forEach((f) => fd.append('files', f, f.name));
    try {
      const { number } = await busy($('button[type=submit]', form), () => api('POST', '/api/tickets', fd));
      toast(`Ticket ${number} aberto.`);
      location.hash = `#/tickets/${number}`;
    } catch (err) {
      fail(err);
    }
  };
}

// ---------- detalhe do ticket ----------
async function pageTicket(main, number) {
  setNav('');
  const t = await api('GET', `/api/tickets/${number}`);
  const admin = S.me.role === 'admin';
  const attsOf = (actionId) => t.attachments.filter((a) => a.action_id === actionId);
  const attHtml = (list) =>
    list.length
      ? `<div class="atts">${list
          .map((a) =>
            /^image\/(png|jpe?g|gif|webp|bmp)$/i.test(a.mime)
              ? `<a href="/api/attachments/${a.id}" target="_blank" title="${esc(a.filename)}"><img src="/api/attachments/${a.id}" alt="${esc(a.filename)}" loading="lazy"></a>`
              : `<a class="att-file" href="/api/attachments/${a.id}" target="_blank">📄 ${esc(a.filename)} <span class="muted">${size(a.size)}</span></a>`
          )
          .join('')}</div>`
      : '';
  const actHtml = (a) => {
    if (a.type === 'sistema') return `<div class="act sys"><span>⚙️</span><span>${esc(a.body)} — ${esc(a.user_name || 'Trello')} · ${fmt(a.created_at)}</span></div>`;
    const opening = a.type === 'abertura';
    return `<div class="card act ${opening ? 'opening' : ''} ${a.internal ? 'internal' : ''}">
      <div class="who"><span><b>${esc(a.user_name || '—')}</b>${opening ? '<span class="tag">Abertura · descrição do problema</span>' : a.internal ? '<span class="tag int">Nota interna</span>' : '<span class="tag">Registro</span>'}</span>
        <span class="muted">${fmt(a.created_at)}${opening ? ' <button type="button" class="btn ghost sm" id="editDesc">✎ Editar</button>' : ''}</span></div>
      <div class="body" ${opening ? 'id="descBody"' : ''}>${esc(a.body)}</div>${attHtml(attsOf(a.id))}</div>`;
  };
  const notFollowing = S.users.filter((u) => u.active && !t.followers.some((f) => f.id === u.id));

  main.innerHTML = `
    <div class="card t-head">
      <div>
        <div class="num mono">#${t.number}</div>
        <h1>${esc(t.title)}</h1>
        <div class="muted">${esc(t.nome_fantasia)} · aberto por ${esc(t.created_by_name || '—')} em ${fmt(t.created_at)}${t.closed_at ? ` · concluído em ${fmt(t.closed_at)}` : ''}</div>
      </div>
      <div style="text-align:right">
        <div style="margin-bottom:8px">${badge(t.status)} ${prio(t.priority)}</div>
        ${t.trello_card_url ? `<a class="btn ghost sm" href="${esc(t.trello_card_url)}" target="_blank" rel="noopener">Abrir card no Trello ↗</a>` : `<button class="btn ghost sm" id="toTrello">Enviar ao Trello</button>`}
        ${t.trello_error ? `<div class="trello-err">Última falha no Trello: ${esc(t.trello_error)}</div>` : ''}
      </div>
    </div>
    <div class="t-grid">
      <div>
        <div class="timeline">${t.actions.map(actHtml).join('')}</div>
        <form class="card composer" id="actForm">
          <h2 style="margin-bottom:10px">Registrar atendimento</h2>
          <textarea name="body" rows="5" placeholder="Descreva o que foi feito, retorno ao cliente, próximos passos… Cole prints com Ctrl+V."></textarea>
          ${pickerHtml}
          <div class="bar">
            <label class="check"><input type="checkbox" name="internal" value="1"> Nota interna</label>
            <span class="grow"></span>
            <label class="check">Mover para <select name="status">${statusOpts('', 'manter status atual')}</select></label>
            <button class="btn" type="submit">Registrar</button>
          </div>
        </form>
      </div>
      <aside class="side-panel">
        <form class="card pad" id="propForm">
          <h3>Propriedades</h3>
          <div class="field"><label>Título</label><input name="title" value="${esc(t.title)}"></div>
          <div class="field"><label>Status</label><select name="status">${statusOpts(t.status)}</select></div>
          <div class="row"><div class="field"><label>Prioridade</label><select name="priority">${prioOpts(t.priority)}</select></div>
            <div class="field"><label>Categoria</label><select name="category">${opts(S.meta.categories.map((c) => [c, c]), t.category, '—')}</select></div></div>
          ${
            admin
              ? `<div class="field"><label>Responsável</label><select name="assignee_id">${userOpts(t.assignee_id, 'Sem responsável')}</select></div>`
              : `<div class="field"><label>Responsável</label><input value="${esc(t.assignee_name || 'Sem responsável')}" disabled></div>`
          }
          <div class="actions"><button class="btn" type="submit">Salvar</button></div>
        </form>
        <div class="card pad">
          <h3>Cliente</h3>
          <dl class="kv">
            <dt>Fantasia</dt><dd><b>${esc(t.nome_fantasia)}</b></dd>
            ${t.razao_social ? `<dt>Razão social</dt><dd>${esc(t.razao_social)}</dd>` : ''}
            ${t.cnpj ? `<dt>CNPJ</dt><dd>${esc(t.cnpj)}</dd>` : ''}
            ${t.client_telefone ? `<dt>Telefone</dt><dd>${esc(t.client_telefone)}</dd>` : ''}
            ${t.client_email ? `<dt>E-mail</dt><dd>${esc(t.client_email)}</dd>` : ''}
            <dt>Solicitante</dt><dd>${esc(t.requester_name || '—')}${t.requester_contact ? `<br><span class="muted">${esc(t.requester_contact)}</span>` : ''}</dd>
            <dt>Canal</dt><dd>${esc(t.channel || '—')}</dd>
          </dl>
          <div style="margin-top:10px"><a href="#/tickets?client=${t.client_id}" class="small">Ver todos os tickets do cliente →</a></div>
        </div>
        <div class="card pad">
          <h3>Acompanhamento</h3>
          ${t.followers.length ? t.followers.map((f) => `<div class="follower"><span>${esc(f.name)} ${f.trello_username ? `<span class="muted small">@${esc(f.trello_username)}</span>` : ''}</span>${admin ? `<button data-unfollow="${f.id}" title="Remover">×</button>` : ''}</div>`).join('') : '<div class="muted small">Ninguém acompanhando.</div>'}
          ${admin && notFollowing.length ? `<div style="display:flex;gap:6px;margin-top:10px"><select id="addFollower">${opts(notFollowing.map((u) => [u.id, u.name]), '', 'Adicionar pessoa…')}</select><button class="btn ghost sm" id="addFollowerBtn">Adicionar</button></div>` : ''}
          <div class="muted small" style="margin-top:8px">Quem tem usuário do Trello é adicionado como membro do card.${admin ? '' : ' Só administradores podem incluir ou remover pessoas.'}</div>
        </div>
      </aside>
    </div>`;

  const reload = () => pageTicket(main, number).then(refreshCounts).catch(fail);
  const editDesc = $('#editDesc');
  if (editDesc)
    editDesc.onclick = () => {
      editDesc.hidden = true;
      const body = $('#descBody');
      body.outerHTML = `<form id="descForm"><textarea name="description" rows="10" required>${esc(t.description)}</textarea>
        <div class="actions" style="margin-top:8px"><button type="button" class="btn ghost" id="descCancel">Cancelar</button><button class="btn" type="submit">Salvar descrição</button></div></form>`;
      const form = $('#descForm');
      form.description.focus();
      $('#descCancel').onclick = reload;
      form.onsubmit = async (e) => {
        e.preventDefault();
        try {
          await busy($('button[type=submit]', form), () => api('PUT', `/api/tickets/${number}`, { description: form.description.value }));
          toast('Descrição atualizada (também no Trello).');
          reload();
        } catch (err) {
          fail(err);
        }
      };
    };
  const actForm = $('#actForm');
  const picker = attachPicker($('.picker', actForm), actForm.body);
  actForm.onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(actForm);
    picker.files.forEach((f) => fd.append('files', f, f.name));
    try {
      await busy($('button[type=submit]', actForm), () => api('POST', `/api/tickets/${number}/actions`, fd));
      toast('Registro adicionado.');
      reload();
    } catch (err) {
      fail(err);
    }
  };
  $('#propForm').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await busy($('#propForm button'), () => api('PUT', `/api/tickets/${number}`, formData(e.target)));
      toast('Ticket atualizado.');
      reload();
    } catch (err) {
      fail(err);
    }
  };
  $$('[data-unfollow]').forEach(
    (b) =>
      (b.onclick = () =>
        api('DELETE', `/api/tickets/${number}/followers/${b.dataset.unfollow}`).then(reload).catch(fail))
  );
  const addBtn = $('#addFollowerBtn');
  if (addBtn)
    addBtn.onclick = () => {
      const id = $('#addFollower').value;
      if (id) api('POST', `/api/tickets/${number}/followers`, { user_id: id }).then(reload).catch(fail);
    };
  const toTrello = $('#toTrello');
  if (toTrello)
    toTrello.onclick = () =>
      busy(toTrello, () => api('POST', `/api/tickets/${number}/trello`))
        .then(() => {
          toast('Card criado no Trello.');
          reload();
        })
        .catch(fail);
}

// ---------- clientes ----------
function clientDialog(c, after) {
  c = c || {};
  const f = (name, label, attrs = '') => `<div class="field"><label>${label}</label><input name="${name}" value="${esc(c[name] || '')}" ${attrs}></div>`;
  dialog(
    `<h2>${c.id ? 'Editar cliente' : 'Novo cliente'}</h2>
     ${f('nome_fantasia', 'Nome fantasia *', 'required')}
     <div class="row">${f('razao_social', 'Razão social')}${f('cnpj', 'CNPJ')}</div>
     <div class="row">${f('contato', 'Contato principal')}${f('telefone', 'Telefone')}</div>
     ${f('email', 'E-mail', 'type="email"')}
     <div class="field"><label>Observações</label><textarea name="observacoes" rows="3">${esc(c.observacoes || '')}</textarea></div>
     <div class="actions"><button type="button" class="btn ghost" data-close>Cancelar</button><button class="btn" type="submit">Salvar</button></div>`,
    async (data) => {
      const res = c.id ? await api('PUT', `/api/clients/${c.id}`, data) : await api('POST', '/api/clients', data);
      toast('Cliente salvo.');
      await after(c.id || res.id);
    }
  );
}

async function pageClients(main) {
  setNav('clientes');
  S.clients = await api('GET', '/api/clients');
  main.innerHTML = `
    <div class="head"><h1>Clientes <span class="muted small">(${S.clients.length})</span></h1>
      <div class="actions"><input id="cFilter" placeholder="Filtrar…" style="width:220px"><button class="btn" id="addClient">+ Novo cliente</button></div></div>
    <div class="card">${
      S.clients.length
        ? `<div class="table-wrap"><table class="table"><thead><tr><th>Nome fantasia</th><th class="hide-sm">Razão social</th><th>CNPJ</th><th class="hide-sm">Contato</th><th>Tickets</th><th></th></tr></thead><tbody>
      ${S.clients
        .map(
          (c) => `<tr data-client="${c.id}" data-search="${esc((c.nome_fantasia + ' ' + (c.razao_social || '') + ' ' + (c.cnpj || '')).toLowerCase())}">
          <td><b>${esc(c.nome_fantasia)}</b></td><td class="hide-sm">${esc(c.razao_social || '—')}</td><td>${esc(c.cnpj || '—')}</td>
          <td class="hide-sm">${esc(c.contato || '')}${c.telefone ? ' · ' + esc(c.telefone) : ''}</td>
          <td><a href="#/tickets?client=${c.id}">${c.total_tickets}</a></td>
          <td><button class="btn ghost sm" data-edit="${c.id}">Editar</button></td></tr>`
        )
        .join('')}</tbody></table></div>`
        : '<div class="empty">Nenhum cliente cadastrado ainda.</div>'
    }</div>`;
  $('#addClient').onclick = () => clientDialog(null, () => pageClients(main));
  $$('[data-edit]').forEach((b) => (b.onclick = () => clientDialog(S.clients.find((c) => String(c.id) === b.dataset.edit), () => pageClients(main))));
  $('#cFilter').oninput = (e) => {
    const q = e.target.value.toLowerCase();
    $$('[data-client]').forEach((tr) => (tr.style.display = tr.dataset.search.includes(q) ? '' : 'none'));
  };
}

// ---------- equipe ----------
function userDialog(u, after) {
  const editing = !!u;
  u = u || { role: 'agente', active: 1 };
  dialog(
    `<h2>${editing ? 'Editar membro da equipe' : 'Novo membro da equipe'}</h2>
     <div class="field"><label>Nome *</label><input name="name" required value="${esc(u.name || '')}"></div>
     ${editing ? `<div class="field"><label>E-mail</label><input value="${esc(u.email)}" disabled></div>` : '<div class="field"><label>E-mail (login) *</label><input name="email" type="email" required></div>'}
     <div class="row">
       <div class="field"><label>Perfil</label><select name="role">${opts([['agente', 'Agente'], ['admin', 'Administrador']], u.role)}</select></div>
       <div class="field"><label>Usuário do Trello</label><input name="trello_username" value="${esc(u.trello_username || '')}" placeholder="ex.: joaosilva"></div>
     </div>
     <div class="field"><label>${editing ? 'Nova senha (deixe em branco para manter)' : 'Senha inicial * (mín. 8)'}</label><input name="password" type="password" minlength="8" ${editing ? '' : 'required'} autocomplete="new-password"></div>
     ${editing ? `<label class="check" style="margin-bottom:14px"><input type="checkbox" name="active" value="1" ${u.active ? 'checked' : ''}> Ativo</label>` : ''}
     <p class="muted small">O usuário do Trello aparece no perfil da pessoa em trello.com (após o @). Ele é usado para adicioná-la aos cards que acompanha.</p>
     <div class="actions"><button type="button" class="btn ghost" data-close>Cancelar</button><button class="btn" type="submit">Salvar</button></div>`,
    async (data) => {
      if (editing) await api('PUT', `/api/users/${u.id}`, { ...data, active: data.active === '1' });
      else await api('POST', '/api/users', data);
      toast('Equipe atualizada.');
      await refreshRefs();
      after();
    }
  );
}

async function pageUsers(main) {
  setNav('usuarios');
  S.users = await api('GET', '/api/users');
  main.innerHTML = `
    <div class="head"><h1>Equipe</h1><button class="btn" id="addUser">+ Novo membro</button></div>
    <div class="card"><div class="table-wrap"><table class="table"><thead><tr><th>Nome</th><th>E-mail</th><th>Perfil</th><th>Trello</th><th>Situação</th><th></th></tr></thead><tbody>
    ${S.users
      .map(
        (u) => `<tr><td><b>${esc(u.name)}</b></td><td>${esc(u.email)}</td><td>${u.role === 'admin' ? 'Administrador' : 'Agente'}</td>
        <td>${u.trello_username ? '@' + esc(u.trello_username) : '<span class="muted">—</span>'}</td>
        <td>${u.active ? 'Ativo' : '<span class="muted">Inativo</span>'}</td>
        <td><button class="btn ghost sm" data-edit="${u.id}">Editar</button></td></tr>`
      )
      .join('')}
    </tbody></table></div></div>`;
  $('#addUser').onclick = () => userDialog(null, () => pageUsers(main));
  $$('[data-edit]').forEach((b) => (b.onclick = () => userDialog(S.users.find((u) => String(u.id) === b.dataset.edit), () => pageUsers(main))));
}

async function pageProfile(main) {
  setNav('perfil');
  main.innerHTML = `
    <div class="head"><h1>Meu perfil</h1></div>
    <form class="card pad" id="profForm" style="max-width:520px">
      <div class="field"><label>Nome</label><input name="name" value="${esc(S.me.name)}" required></div>
      <div class="field"><label>E-mail</label><input value="${esc(S.me.email)}" disabled></div>
      <div class="field"><label>Usuário do Trello</label><input name="trello_username" value="${esc(S.me.trello_username || '')}" placeholder="ex.: joaosilva"></div>
      <div class="field"><label>Nova senha (opcional)</label><input name="password" type="password" minlength="8" autocomplete="new-password"></div>
      <div class="actions"><button class="btn" type="submit">Salvar</button></div>
    </form>`;
  $('#profForm').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await busy($('#profForm button'), () => api('PUT', `/api/users/${S.me.id}`, formData(e.target)));
      S.me = await api('GET', '/api/me');
      await refreshRefs();
      toast('Perfil atualizado.');
      renderShell();
      route();
    } catch (err) {
      fail(err);
    }
  };
}

// ---------- configurações / Trello ----------
async function pageConfig(main) {
  setNav('config');
  const cfg = await api('GET', '/api/settings/trello');
  const ready = cfg.keySet && cfg.tokenSet;
  const tokenUrl = cfg.key
    ? `https://trello.com/1/authorize?expiration=never&scope=read,write&response_type=token&name=${encodeURIComponent('Central de Atendimentos')}&key=${encodeURIComponent(cfg.key)}`
    : null;
  main.innerHTML = `
    <div class="head"><h1>Configurações / Trello</h1></div>
    <div class="steps">
      <form class="card pad" id="credForm">
        <h2>1. Conectar ao Trello ${ready ? '<span class="badge" style="--c:#16a34a">conectado</span>' : ''}</h2>
        <ol>
          <li>Entre em <a href="https://trello.com/power-ups/admin" target="_blank" rel="noopener">trello.com/power-ups/admin</a> e clique em <b>Novo</b> para criar uma integração (pode chamar de "Central de Atendimentos").</li>
          <li>Na integração criada, abra <b>Chave da API</b> e copie a <b>API Key</b>. Cole abaixo e salve.</li>
          <li>Depois de salvar a chave, clique em ${tokenUrl ? `<a href="${esc(tokenUrl)}" target="_blank" rel="noopener"><b>Gerar token</b></a>` : '<b>Gerar token</b> (aparece após salvar a chave)'}, autorize e cole o token abaixo.</li>
        </ol>
        ${cfg.fromEnv ? '<p class="muted">As credenciais estão definidas nas variáveis de ambiente do servidor (TRELLO_KEY / TRELLO_TOKEN).</p>' : `
        <div class="row">
          <div class="field"><label>API Key</label><input name="key" value="${esc(cfg.key)}" autocomplete="off"></div>
          <div class="field"><label>Token ${cfg.tokenSet ? '(já salvo — preencha só para trocar)' : ''}</label><input name="token" type="password" autocomplete="off"></div>
        </div>
        <div class="actions"><button class="btn" type="submit">Salvar e testar</button></div>`}
      </form>

      <div class="card pad">
        <h2>2. Quadro de atendimentos</h2>
        ${cfg.boardId ? `<p>Quadro configurado: <a href="${esc(cfg.boardUrl)}" target="_blank" rel="noopener">${esc(cfg.boardUrl)}</a></p>` : '<p class="muted">Nenhum quadro configurado ainda.</p>'}
        <div class="lists-ok">${S.meta.statuses.map((s) => `<div>${cfg.lists[s.key] ? '✅' : '⬜'} ${esc(s.trello)}</div>`).join('')}</div>
        <form id="boardForm" style="margin-top:14px">
          <div class="row">
            <div class="field"><label>Nome do novo quadro</label><input name="name" value="Suporte Técnico — Atendimentos"></div>
            <div class="field"><label>…ou ID/link curto de um quadro existente</label><input name="existingBoardId" placeholder="ex.: AbC123xY (trello.com/b/AbC123xY)"></div>
          </div>
          <div class="actions"><button class="btn" type="submit" ${ready ? '' : 'disabled title="Conecte ao Trello primeiro"'}>${cfg.boardId ? 'Recriar / reconfigurar quadro' : 'Criar quadro com as listas'}</button></div>
        </form>
        <p class="muted small">Cria (ou completa) as 6 listas de status e as etiquetas de prioridade. Mover um card de lista no Trello atualiza o status aqui automaticamente (a cada ~2 min).</p>
      </div>

      <div class="card pad">
        <h2>3. Sincronização e exportação</h2>
        <p class="muted">Última sincronização do Trello: ${cfg.lastSync ? fmt(cfg.lastSync) : 'nunca'}</p>
        <div class="actions" style="justify-content:flex-start"><button class="btn ghost" id="syncNow" ${cfg.boardId ? '' : 'disabled'}>Sincronizar agora</button><button class="btn ghost" id="relabel" ${cfg.boardId ? '' : 'disabled'}>Aplicar etiquetas de técnico nos cards existentes</button><a class="btn ghost" href="/api/export.csv">Exportar todos os tickets (CSV)</a></div>
      </div>
    </div>`;

  const credForm = $('#credForm');
  if (!cfg.fromEnv)
    credForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const r = await busy($('button', credForm), () => api('PUT', '/api/settings/trello', formData(credForm)));
        toast(`Conectado ao Trello como @${r.username}.`);
      } catch (err) {
        fail(err);
      }
      pageConfig(main);
    };
  $('#boardForm').onsubmit = async (e) => {
    e.preventDefault();
    const d = formData(e.target);
    if (!d.existingBoardId) delete d.existingBoardId;
    try {
      const b = await busy($('#boardForm button'), () => api('POST', '/api/settings/trello/board', d));
      toast(`Quadro "${b.name}" pronto.`);
      pageConfig(main);
    } catch (err) {
      fail(err);
    }
  };
  $('#relabel').onclick = (e) =>
    busy(e.target, () => api('POST', '/api/trello/relabel'))
      .then((r) => toast(`Etiquetas aplicadas em ${r.updated} de ${r.total} card(s).`))
      .catch(fail);
  $('#syncNow').onclick = (e) =>
    busy(e.target, () => api('POST', '/api/trello/sync'))
      .then((r) => {
        toast(`${r.updated} ticket(s) atualizados pelo Trello.`);
        pageConfig(main);
      })
      .catch(fail);
}

boot();
