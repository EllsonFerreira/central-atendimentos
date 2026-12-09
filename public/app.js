'use strict';
// Central de Atendimentos — SPA sem framework.

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const S = { me: null, meta: null, users: [], clients: [], stats: null };
const MAX_FILE = 10 * 1024 * 1024;
// Usuário de login: 3 a 30 caracteres, letras minúsculas sem acento, números, ponto, hífen ou sublinhado.
const USERNAME_ATTRS =
  'pattern="[a-z0-9._\\-]{3,30}" maxlength="30" autocapitalize="none" spellcheck="false" autocomplete="off" title="3 a 30 caracteres: letras minúsculas sem acento, números, ponto, hífen ou sublinhado" oninput="this.value=this.value.toLowerCase()"';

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

// action (opcional): { label, run } vira um botão no aviso, ex.: "Desfazer"; o aviso fica mais tempo na tela.
function toast(msg, type = 'ok', action = null) {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  const close = () => {
    if (!el.isConnected) return;
    el.classList.add('out'); // sai deslizando (instantâneo com as animações desligadas)
    setTimeout(() => el.remove(), motionOn() ? 220 : 0);
  };
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'toast-action';
    b.textContent = action.label;
    b.onclick = () => {
      close();
      action.run();
    };
    el.append(b);
  }
  $('#toasts').append(el);
  setTimeout(close, action ? 8000 : type === 'err' ? 6000 : 3000);
}

const fail = (err) => {
  if (err.status === 401) return showAuth();
  toast(err.message, 'err');
};

// ID da sessão (LogMeIn) por canal — mesma regra do servidor: obrigatório no acesso remoto,
// opcional em visita técnica, inexistente nos demais canais.
const sessionRule = (name) => (/remot|logmein/.test(norm(name)) ? 'required' : /visita/.test(norm(name)) ? 'optional' : null);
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
// Atendimento de revenda: duas perguntas obrigatórias, exibidas só quando a caixa "Atendimento de revenda" está marcada.
const REV_INFO_Q = 'A revenda trouxe o problema e o que já tentou?';
const REV_RESO_Q = 'Como foi resolvido?';
const revList = (k) => (S.meta && S.meta[k]) || [];
const revLabel = (k, v) => (revList(k).find((x) => x.key === v) || { label: v || '—' }).label;
const revendaQuestions = (t = {}) => `<div class="rev-questions">
    <div class="field"><label>${REV_INFO_Q} *</label><select name="revenda_info">${opts(revList('revendaInfo').map((x) => [x.key, x.label]), t.revenda_info || '', 'Selecione…')}</select></div>
    <div class="field"><label>${REV_RESO_Q} *</label><select name="revenda_resolucao">${opts(revList('revendaResolucao').map((x) => [x.key, x.label]), t.revenda_resolucao || '', 'Selecione…')}</select></div></div>`;
const formData = (form) => Object.fromEntries(new FormData(form));

// ---------- setores e cadastros ----------
const isAdmin = () => !!S.me && S.me.role === 'admin';
const sectorName = (id) => (S.catalog.sectors.find((s) => s.id === Number(id)) || {}).name || '—';
const sectorOpts = (sel, empty) => opts(S.catalog.sectors.map((s) => [s.id, s.name]), sel, empty);
// Setor em exibição: agente = o dele; administrador = o escolhido no menu ('' = todos).
const viewSector = () => (isAdmin() ? S.viewSector : String(S.me.sector_id));
const withSector = (qs = '') => {
  const p = new URLSearchParams(qs);
  if (isAdmin() && S.viewSector) p.set('sector', S.viewSector);
  return p.toString();
};
// Pessoas que atendem um setor (agentes dele + administradores).
const sectorUsers = (sid) => S.users.filter((u) => u.active && (!sid || u.role === 'admin' || Number(u.sector_id) === Number(sid)));
const userOpts = (sel, empty, sid) => opts(sectorUsers(sid).map((u) => [u.id, u.name]), sel, empty);
// Mantém na lista um valor antigo que não existe mais no cadastro (tickets antigos).
const namesWith = (names, sel) => (sel && !names.includes(sel) ? [...names, sel] : names);
const channelOpts = (sel) => opts(namesWith(S.catalog.channels.map((c) => c.name), sel).map((n) => [n, n]), sel, '—');
const categoriesOf = (sid) => S.catalog.categories.filter((c) => c.sector_id === Number(sid));
const categoryOpts = (sid, sel) => opts(namesWith(categoriesOf(sid).map((c) => c.name), sel).map((n) => [n, n]), sel, '—');
function subcategoryOpts(sid, category, sel) {
  const cat = categoriesOf(sid).find((c) => c.name === category);
  return opts(namesWith(cat ? cat.subs.map((s) => s.name) : [], sel).map((n) => [n, n]), sel, '—');
}
// Liga os selects Categoria → Subcategoria (e Setor → Categoria, quando houver).
// `requireSub`: subcategoria obrigatória quando a categoria tem subcategorias (abertura do ticket).
function bindCategorySelects(form, getSector, currentSub = '', requireSub = false) {
  const refreshSubs = (sel = '') => {
    form.subcategory.innerHTML = subcategoryOpts(getSector(), form.category.value, sel);
    const none = form.subcategory.options.length <= 1; // só "—": sem subcategorias
    form.subcategory.closest('.field').hidden = none;
    form.subcategory.required = requireSub && !none;
  };
  form.category.addEventListener('change', () => refreshSubs());
  refreshSubs(currentSub);
  return {
    sectorChanged() {
      form.category.innerHTML = categoryOpts(getSector(), '');
      refreshSubs();
    },
  };
}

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
  const links = []; // vídeos/arquivos grandes: link de compartilhamento (OneDrive etc.)
  const draw = () => {
    list.innerHTML =
      files.map((f, i) => `<span class="chip">${esc(f.name)} <small>${size(f.size)}</small><button type="button" data-i="${i}" title="Remover">×</button></span>`).join('') +
      links.map((l, i) => `<span class="chip chip-link" title="${esc(l.url)}">🎬 ${esc(l.name)} <small>link</small><button type="button" data-l="${i}" title="Remover">×</button></span>`).join('');
  };
  const add = (fl) => {
    const big = [];
    for (const f of fl) {
      if (f.size > MAX_FILE) big.push(f);
      else files.push(f);
    }
    draw();
    if (big.length) askLink(big[0], big.length);
  };
  // Arquivo acima de 10 MB (limite do Trello grátis): pede o link de compartilhamento do OneDrive.
  const askLink = (file, count = 1) => {
    const form = dialog(
      `<h2>${file ? 'Arquivo grande demais para anexar' : 'Adicionar link de vídeo ou arquivo grande'}</h2>
       ${file ? `<p class="muted" style="margin-top:-6px"><b>${esc(file.name)}</b> tem ${size(file.size)}${count > 1 ? ` (e mais ${count - 1} arquivo(s) acima do limite)` : ''}. O limite para anexar direto é 10 MB.</p>` : ''}
       <ol class="small" style="margin:0 0 12px;padding-left:18px;line-height:1.6">
         <li>Suba o arquivo no seu <b>OneDrive</b> (de preferência na pasta "Vídeos de atendimento").</li>
         <li>Clique com o botão direito no arquivo → <b>Compartilhar</b> → <b>Copiar link</b>.</li>
         <li>Confira se o link está como <b>"Pessoas em ACS…"</b> (pessoas da empresa) e cole abaixo.</li>
       </ol>
       <div class="field"><label>Link de compartilhamento *</label><input name="url" type="url" required placeholder="https://…sharepoint.com/…" autocomplete="off"></div>
       <div class="field"><label>Nome do arquivo</label><input name="name" value="${esc(file ? file.name : '')}" placeholder="Ex.: vídeo do erro no caixa 2" maxlength="200"></div>
       <div class="actions"><button type="button" class="btn ghost" data-close>Cancelar</button><button class="btn" type="submit">Adicionar link</button></div>`,
      async (d) => {
        const url = String(d.url || '').trim();
        if (!/^https:\/\/\S+$/i.test(url)) throw new Error('Cole o endereço completo do link, começando com https://');
        links.push({ url, name: String(d.name || '').trim() || 'Vídeo' });
        draw();
        toast('Link adicionado como anexo.');
      }
    );
    form.url.focus();
  };
  $('.link-btn', root).onclick = () => askLink(null);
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
    const l = e.target.closest('button[data-l]');
    if (b) files.splice(Number(b.dataset.i), 1);
    if (l) links.splice(Number(l.dataset.l), 1);
    if (b || l) draw();
  };
  // Inclui arquivos e links no envio do formulário.
  const appendTo = (fd) => {
    files.forEach((f) => fd.append('files', f, f.name));
    if (links.length) fd.append('links', JSON.stringify(links));
  };
  return { files, links, add, appendTo, clear: () => (files.splice(0), links.splice(0), draw()) };
}
const pickerHtml = `<div class="picker"><div class="drop">📎 Clique, arraste arquivos aqui ou cole um print (Ctrl+V) no texto — até 10 MB por arquivo</div>
  <button type="button" class="link-btn">🎬 Vídeo ou arquivo maior que 10 MB? Adicionar link do OneDrive</button><input type="file" multiple hidden><div class="chips"></div></div>`;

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
    <div class="auth">
      <span class="deco d1"></span><span class="deco l1"></span><span class="deco l2"></span><span class="deco d2"></span>
      <svg class="deco diag" viewBox="0 0 260 280" aria-hidden="true"><line x1="0" y1="100" x2="180" y2="280"/><line x1="0" y1="135" x2="145" y2="280"/><line x1="0" y1="170" x2="110" y2="280"/></svg>
      <div class="card">
      <div class="auth-logo"><img src="/logo-acs.png" alt="ACS — Automação Comercial e Sistemas"></div>
      <h1>Central de Atendimentos</h1>
      <p>${needsSetup ? 'Primeiro acesso: crie o usuário administrador.' : 'Entre com sua conta da equipe.'}</p>
      <form id="authForm">
        ${needsSetup ? '<div class="field"><label>Nome</label><input name="name" required autocomplete="name"></div>' : ''}
        <div class="field"><label>Usuário</label><input name="username" required autocomplete="username" autocapitalize="none" spellcheck="false" ${needsSetup ? USERNAME_ATTRS : ''}></div>
        ${needsSetup ? '<div class="field"><label>E-mail</label><input name="email" type="email" required autocomplete="email"></div>' : ''}
        <div class="field"><label>Senha${needsSetup ? ' (mín. 8 caracteres)' : ''}</label><input name="password" type="password" required minlength="${needsSetup ? 8 : 1}" autocomplete="${needsSetup ? 'new-password' : 'current-password'}"></div>
        <button class="btn" type="submit">${needsSetup ? 'Criar administrador' : 'Entrar'}</button>
      </form>
      <div class="auth-foot">Seja <em>ACS</em>ertivo!</div>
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
  // Administrador: lembra o setor escolhido no menu (padrão: o próprio setor).
  let saved = null;
  try {
    saved = localStorage.getItem('ca_sector');
  } catch {}
  S.viewSector = isAdmin() ? (saved !== null ? saved : String(S.me.sector_id || '')) : String(S.me.sector_id);
  if (S.viewSector && !S.catalog.sectors.some((s) => String(s.id) === S.viewSector)) S.viewSector = '';
  renderShell();
  route();
  // Contadores do menu (inclusive novas sessões do LogMeIn) se atualizam sozinhos a cada minuto.
  if (!S.countTimer) S.countTimer = setInterval(() => S.me && !document.hidden && refreshCounts(), 60000);
}

async function refreshRefs() {
  [S.users, S.clients, S.catalog] = await Promise.all([api('GET', '/api/users'), api('GET', '/api/clients'), api('GET', '/api/catalog')]);
}

async function refreshCounts() {
  try {
    S.stats = await api('GET', '/api/tickets/stats?' + withSector());
  } catch {
    return;
  }
  // Contador que aumentou "pula" para chamar a atenção.
  const setCount = (el, n) => {
    if (!el) return;
    const prev = Number(el.textContent);
    el.textContent = n;
    if (motionOn() && el.dataset.ready && n > prev) {
      el.classList.remove('bump');
      void el.offsetWidth;
      el.classList.add('bump');
    }
    el.dataset.ready = '1';
  };
  for (const s of S.meta.statuses) setCount($(`[data-count="${s.key}"]`), S.stats.byStatus[s.key] || 0);
  setCount($('[data-count="mine"]'), S.stats.mine);
  const lmi = $('[data-count="logmein"]');
  if (lmi) {
    setCount(lmi, S.stats.logmein || 0);
    lmi.classList.toggle('hot', S.stats.logmein > 0);
  }
  if (S.lastLogmein !== undefined && S.stats.logmein > S.lastLogmein && !/^#\/logmein(\?|$)/.test(location.hash))
    toast(`Nova sessão para registrar (${S.stats.logmein} em Sessões remotas).`);
  S.lastLogmein = S.stats.logmein;
  // Alerta para administradores: sessões do LogMeIn pararam de chegar no horário de atendimento.
  const banner = $('#lmiBanner');
  if (banner) {
    const a = S.stats.lmiAlert;
    banner.hidden = !a;
    banner.innerHTML = a
      ? `<b>Nenhuma sessão do LogMeIn chega desde ${esc(fmt(a.since))}.</b> ${
          a.rescueCount
            ? `O Rescue teve ${a.rescueCount} sessão(ões) nesse período e nenhuma chegou: as URLs de exportação provavelmente foram apagadas.`
            : 'Confira se as URLs de exportação continuam cadastradas no grupo de técnicos do Rescue.'
        } <a href="#/config">Ver configuração</a>`
      : '';
  }
}

// ---------- layout ----------
// Ícones do menu (traço, herdam a cor do texto).
const ICONS = {
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  home: '<path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v10h13V10"/><path d="M10 20v-5h4v5"/>',
  plus: '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>',
  mine: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/>',
  list: '<path d="M9 6h12M9 12h12M9 18h12"/><path d="M4 6h.01M4 12h.01M4 18h.01" stroke-width="3"/>',
  chart: '<path d="M3 20h18"/><path d="M6 16v-5M11 16V6M16 16v-8"/>',
  archive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v11h14V9M10 13h4"/>',
  remote: '<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M8 20h8M12 16v4"/><path d="M10 8.5 13 10l-3 1.5z"/>',
  building: '<rect x="4" y="3" width="16" height="18" rx="1"/><path d="M9 7h1M14 7h1M9 11h1M14 11h1M9 15h1M14 15h1"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c1-3.5 3.5-5 6.5-5s5.5 1.5 6.5 5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 15c2 .6 3.2 2.2 3.8 5"/>',
  tag: '<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.5"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9 7 7M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/>',
  profile: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="10" r="3"/><path d="M6.5 18.5c1.3-2 3.2-3 5.5-3s4.2 1 5.5 3"/>',
  logout: '<path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
  widen: '<path d="M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4"/>',
  narrow: '<path d="M2 12h7M15 12h7M6 8l4 4-4 4M18 8l-4 4 4 4"/>',
};
const ic = (name) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
const navLink = (href, key, icon, label, extra = '') =>
  `<a href="${href}" data-nav="${key}" data-label="${esc(label)}">${ic(icon)}<span class="lbl">${esc(label)}</span>${extra}</a>`;

// Menu lateral retrátil: no computador alterna entre completo e só ícones (lembrado no navegador);
// no celular abre por cima da tela e fecha ao navegar.
const SIDE_KEY = 'ca_side';
const isMobile = () => matchMedia('(max-width: 760px)').matches;
function applySide() {
  const shell = $('.shell');
  if (!shell) return;
  let mini = false;
  try {
    mini = !isMobile() && localStorage.getItem(SIDE_KEY) === 'mini';
  } catch {}
  shell.classList.toggle('mini', mini);
  if (!isMobile()) shell.classList.remove('open');
  $$('.side [data-label]').forEach((a) => (mini ? (a.title = a.dataset.label) : a.removeAttribute('title')));
  const btn = $('#sideToggle');
  btn.setAttribute('aria-expanded', String(isMobile() ? shell.classList.contains('open') : !mini));
  btn.title = isMobile() ? 'Menu' : mini ? 'Mostrar menu' : 'Recolher menu';
}
function toggleSide() {
  const shell = $('.shell');
  if (isMobile()) shell.classList.toggle('open');
  else
    try {
      localStorage.setItem(SIDE_KEY, shell.classList.contains('mini') ? 'full' : 'mini');
    } catch {
      shell.classList.toggle('mini');
      return;
    }
  applySide();
}
window.addEventListener('resize', applySide);

// Tema: "auto" segue o sistema; "light"/"dark" ficam fixos (lembrado neste navegador).
const THEME_KEY = 'ca_theme';
const THEMES = [['auto', 'Automático (segue o sistema)'], ['light', 'Claro'], ['dark', 'Escuro']];
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
function themePref() {
  try {
    const t = localStorage.getItem(THEME_KEY);
    return t === 'light' || t === 'dark' ? t : 'auto';
  } catch {
    return 'auto';
  }
}
const isDark = () => (themePref() === 'auto' ? darkQuery.matches : themePref() === 'dark');
function setTheme(pref) {
  try {
    if (pref === 'auto') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, pref);
  } catch {}
  if (pref === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', pref);
  updateThemeButton();
}
function updateThemeButton() {
  const b = $('#themeToggle');
  if (!b) return;
  const dark = isDark();
  b.innerHTML = ic(dark ? 'sun' : 'moon');
  b.title = dark ? 'Usar tema claro' : 'Usar tema escuro';
  b.setAttribute('aria-label', b.title);
  const sel = $('#themeSel'); // Meu perfil aberto: acompanha a troca feita pelo botão
  if (sel) sel.value = themePref();
}
darkQuery.addEventListener('change', updateThemeButton);

// ---------- animações ----------
// Tudo no navegador (nenhum custo para servidor ou banco). Preferências de cada pessoa, guardadas neste navegador:
// ligadas/desligadas (padrão: ligadas, mesmo com as animações do Windows desligadas), estilo da troca de tema e duração.
const MOTION_KEY = 'ca_motion';
const THEME_ANIM_KEY = 'ca_theme_anim';
const THEME_DUR_KEY = 'ca_theme_dur';
const THEME_ANIMS = [['circle', 'Círculo'], ['wipe', 'Cortina'], ['fade', 'Fade'], ['diagonal', 'Diagonal ACS'], ['none', 'Sem animação']];
const THEME_DUR_DEFAULT = 600;
function lsGet(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v;
  } catch {
    return fallback;
  }
}
function lsSet(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {}
}
const motionOn = () => lsGet(MOTION_KEY, 'on') !== 'off';
const themeAnim = () => {
  const v = lsGet(THEME_ANIM_KEY, 'circle');
  return THEME_ANIMS.some(([k]) => k === v) ? v : 'circle';
};
const themeDur = () => Math.min(1500, Math.max(250, Number(lsGet(THEME_DUR_KEY, THEME_DUR_DEFAULT)) || THEME_DUR_DEFAULT));
const applyMotion = () => document.documentElement.classList.toggle('no-motion', !motionOn());
applyMotion();

// Troca de tema animada a partir do botão ☀/☾ (ou do campo em Meu perfil).
let themeBusy = false;
async function switchTheme(pref, origin) {
  const root = document.documentElement;
  const willDark = pref === 'auto' ? darkQuery.matches : pref === 'dark';
  const style = themeAnim();
  if (themeBusy || !motionOn() || style === 'none' || !document.startViewTransition || willDark === isDark()) return setTheme(pref);
  themeBusy = true;
  const dur = themeDur();
  root.style.setProperty('--theme-dur', dur + 'ms');
  root.classList.toggle('vt-fade', style === 'fade');
  const r = (origin || $('#themeToggle') || document.body).getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  const R = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  const vt = document.startViewTransition(() => setTheme(pref));
  try {
    await vt.ready;
    const btn = $('#themeToggle');
    if (btn) {
      btn.classList.remove('spin');
      void btn.offsetWidth;
      btn.classList.add('spin');
    }
    const clips = {
      circle: [`circle(0px at ${x}px ${y}px)`, `circle(${R}px at ${x}px ${y}px)`],
      wipe: ['inset(0 0 100% 0)', 'inset(0 0 0 0)'],
      // do canto superior direito, no ângulo das linhas diagonais da identidade ACS
      diagonal: ['polygon(100% 0, 100% 0, 100% 0)', 'polygon(100% 0, -100% 0, 100% 200%)'],
    };
    const easing = 'cubic-bezier(.65, 0, .35, 1)';
    if (clips[style]) root.animate({ clipPath: clips[style] }, { duration: dur, easing, pseudoElement: '::view-transition-new(root)' });
    if (style === 'diagonal') {
      // faixa vermelha acompanhando a borda da diagonal
      const s = document.createElement('div');
      s.className = 'acs-stripe';
      document.body.append(s);
      const ang = (Math.atan2(innerHeight, innerWidth) * 180) / Math.PI;
      const at = (px, py) => ({ transform: `translate(${px}px, ${py}px) translate(-50%, -50%) rotate(${ang}deg)` });
      s.animate([at(innerWidth, 0), at(0, innerHeight)], { duration: dur, easing }).finished.then(() => s.remove(), () => s.remove());
    }
    await vt.finished;
  } catch {
    // se a animação falhar, o tema já foi trocado
  } finally {
    root.classList.remove('vt-fade');
    themeBusy = false;
  }
}

// Entrada de cada tela: conteúdo sobe suavemente; no Painel e nos Relatórios, cartões em sequência,
// números contando e gráficos crescendo. Só na navegação (as atualizações automáticas não animam).
function animatePage(main) {
  if (!motionOn()) return;
  main.classList.remove('page-in', 'charts-in');
  void main.offsetWidth;
  main.classList.add('page-in');
  const cards = $$('.kpis > .card, .status-tiles > .card, .rep-grid > .card', main);
  if (!cards.length) return;
  cards.forEach((el, i) => {
    el.style.setProperty('--i', Math.min(i, 14));
    el.classList.add('rise');
  });
  main.classList.add('charts-in');
  $$('.chart polyline.ln', main).forEach((l) => {
    const len = Math.ceil(l.getTotalLength ? l.getTotalLength() : 0);
    if (!len) return;
    l.style.strokeDasharray = len;
    l.style.setProperty('--len', len);
    l.classList.add('draw');
  });
  countUp($$('.kpi .n, .tile .n', main));
  setTimeout(() => main.classList.remove('charts-in'), 1600); // trocar a visão de um gráfico depois não reanima
}
// Números inteiros contando de 0 até o valor (cerca de 0,7 s).
function countUp(els) {
  els.forEach((el, i) => {
    const text = el.textContent.trim();
    if (!/^\d{1,6}$/.test(text) || text === '0') return;
    const end = Number(text);
    const start = performance.now() + i * 45;
    const step = (now) => {
      const p = Math.min(1, Math.max(0, (now - start) / 700));
      el.textContent = Math.round(end * (1 - Math.pow(1 - p, 3)));
      if (p < 1) requestAnimationFrame(step);
      else el.textContent = text;
    };
    el.textContent = '0';
    requestAnimationFrame(step);
  });
}
// Enquanto os dados não chegam (ex.: servidor "acordando"), blocos esqueleto no lugar da tela anterior.
const SKELETON = `<div class="head"><div class="sk" style="width:220px;height:26px"></div></div>
  <div class="kpis">${'<div class="card kpi"><div class="sk" style="width:60%;height:12px;margin-bottom:10px"></div><div class="sk" style="width:40%;height:26px"></div></div>'.repeat(3)}</div>
  <div class="card pad">${'<div class="sk" style="height:14px;margin:10px 0"></div>'.repeat(6)}</div>`;
window.addEventListener('hashchange', () => $('.shell') && $('.shell').classList.remove('open'));

function renderShell() {
  const admin = S.me.role === 'admin';
  const initials = S.me.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
  $('#app').innerHTML = `
    <div class="shell">
      <aside class="side" id="side">
        <div class="brand">
          <div class="logo-plate"><img src="/logo-acs.png" alt="ACS — Automação Comercial e Sistemas"></div>
          <span class="lbl">Central de Atendimentos</span>
          <span class="mark" title="ACS · Central de Atendimentos">ACS</span>
        </div>
        <div class="sector-pick">${
          admin
            ? `<select id="sectorSel" title="Setor em exibição">${sectorOpts(S.viewSector, 'Todos os setores')}</select>`
            : `<span>${esc(sectorName(S.me.sector_id))}</span>`
        }</div>
        <nav>
          ${navLink('#/', 'painel', 'home', 'Painel')}
          ${navLink('#/novo', 'novo', 'plus', 'Novo ticket')}
          ${navLink('#/logmein', 'logmein', 'remote', 'Sessões remotas', '<span class="count" data-count="logmein">0</span>')}
          ${navLink('#/tickets?assignee=me&open=1', 'meus', 'mine', 'Meus tickets', '<span class="count" data-count="mine">0</span>')}
          ${navLink('#/tickets', 'tickets', 'list', 'Todos os tickets')}
          ${S.meta.statuses
            .map((s) => `<a class="sub" href="#/tickets?status=${s.key}" data-nav="st-${s.key}"><span class="dot" style="background:${s.color}"></span><span class="lbl">${esc(s.label)}</span><span class="count" data-count="${s.key}">0</span></a>`)
            .join('')}
          ${admin ? `<div class="sep"><span>Gestão</span></div>${navLink('#/relatorios', 'relatorios', 'chart', 'Relatórios')}${navLink('#/encerramento', 'encerramento', 'archive', 'Encerramento em lote')}` : ''}
          <div class="sep"><span>Cadastros</span></div>
          ${navLink('#/clientes', 'clientes', 'building', 'Clientes')}
          ${admin ? navLink('#/usuarios', 'usuarios', 'users', 'Equipe') : ''}
          ${admin ? navLink('#/cadastros', 'cadastros', 'tag', 'Categorias e canais') : ''}
          ${admin ? navLink('#/config', 'config', 'gear', 'Configurações / Trello') : ''}
          ${navLink('#/perfil', 'perfil', 'profile', 'Meu perfil')}
        </nav>
        <div class="slogan">Seja <em>ACS</em>ertivo!</div>
        <div class="foot">
          <span class="avatar" title="${esc(S.me.name)}">${esc(initials)}</span>
          <span class="who lbl"><b>${esc(S.me.name)}</b>${admin ? 'Administrador' : 'Agente'}</span>
          <a href="#" id="logout" class="logout" data-label="Sair" aria-label="Sair">${ic('logout')}</a>
        </div>
      </aside>
      <div class="side-backdrop" id="sideBackdrop"></div>
      <div class="main">
        <header class="top">
          <button type="button" class="icon-btn" id="sideToggle" aria-controls="side" aria-label="Mostrar ou ocultar o menu">${ic('menu')}</button>
          <form id="searchForm"><input name="q" placeholder="Buscar por nº do ticket, CNPJ, cliente, ID sessão, título ou solicitante…"></form>
          <span class="grow"></span>
          <button type="button" class="icon-btn" id="themeToggle"></button>
          <a class="btn" href="#/novo">+ Novo ticket</a>
        </header>
        <div id="lmiBanner" class="sys-alert no-print" role="alert" hidden></div>
        <section id="main"></section>
        <footer class="app-foot no-print"><span class="l">ACS · Automação Comercial e Sistemas</span><span class="slogan">Seja <em>ACS</em>ertivo!</span><span class="r">www.acssoft.com.br</span></footer>
      </div>
    </div>`;
  $('#sideToggle').onclick = toggleSide;
  // As cores vêm de variáveis CSS: a troca vale na hora, sem redesenhar (não perde o que está sendo digitado).
  $('#themeToggle').onclick = (e) => switchTheme(isDark() ? 'light' : 'dark', e.currentTarget);
  updateThemeButton();
  $('#sideBackdrop').onclick = () => $('.shell').classList.remove('open');
  applySide();
  $('#logout').onclick = async (e) => {
    e.preventDefault();
    releaseReservation();
    painelPeriod = 'hoje';
    await api('POST', '/api/logout');
    showAuth();
  };
  const sel = $('#sectorSel');
  if (sel)
    sel.onchange = () => {
      S.viewSector = sel.value;
      try {
        localStorage.setItem('ca_sector', sel.value);
      } catch {}
      route();
    };
  $('#searchForm').onsubmit = (e) => {
    e.preventDefault();
    const q = e.target.q.value.trim();
    if (/^202\d{9}$/.test(q)) location.hash = `#/tickets/${q}`; // nº do ticket: AAAAMMDDNNNN; CNPJ e nº do ConectDesk (DDMMAAAA…) viram busca
    else location.hash = `#/tickets?p=todos&q=${encodeURIComponent(q)}`;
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
  releaseReservation(); // saiu (ou reabriu) a tela de novo ticket sem salvar
  refreshCounts();
  // Tela anterior: para onde o "OK" do aviso de ticket aberto volta.
  if (S.curHash !== location.hash) [S.prevHash, S.curHash] = [S.curHash, location.hash];
  // Se os dados demorarem, mostra blocos esqueleto (só se a tela ainda não tiver sido desenhada).
  const before = main.innerHTML;
  const skeleton = setTimeout(() => motionOn() && main.innerHTML === before && (main.innerHTML = SKELETON), 350);
  try {
    let m;
    if (!path || path === '/') await pageDashboard(main);
    else if (path === '/novo') await pageNewTicket(main, params);
    else if (path === '/logmein') await pageLogmein(main, params);
    else if ((m = path.match(/^\/tickets\/(\d+)$/))) await pageTicket(main, m[1]);
    else if (path === '/tickets') await pageTickets(main, params);
    else if (path === '/clientes') await pageClients(main);
    else if (path === '/clientes/importar') await pageImportClients(main);
    else if (path === '/usuarios') await pageUsers(main);
    else if (path === '/cadastros') await pageCatalog(main);
    else if (path === '/relatorios') await pageReports(main, params);
    else if (path === '/encerramento') await pageBulkClose(main, params);
    else if (path === '/config') await pageConfig(main);
    else if (path === '/perfil') await pageProfile(main);
    else main.innerHTML = '<div class="empty">Página não encontrada.</div>';
    clearTimeout(skeleton);
    animatePage(main);
  } catch (err) {
    clearTimeout(skeleton);
    if (main.innerHTML === SKELETON) main.innerHTML = '';
    fail(err);
  }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);

// ---------- painel ----------
const PAINEL_PERIODS = [['hoje', 'Hoje'], ['7d', 'Últimos 7 dias'], ['30d', 'Últimos 30 dias'], ['mes', 'Este mês']];
const PERIOD_TEXT = { hoje: 'hoje', '7d': 'últimos 7 dias', '30d': 'últimos 30 dias', mes: 'este mês', mes_ant: 'mês passado' };
// Os gráficos do Painel abrem sempre em "Hoje"; a troca vale enquanto a página estiver aberta.
let painelPeriod = 'hoje';

async function pageDashboard(main) {
  setNav('painel');
  const admin = isAdmin();
  const period = painelPeriod;
  const [from, to] = periodRange(period);
  const [stats, recent, report, prefs] = await Promise.all([
    api('GET', '/api/tickets/stats?' + withSector()),
    api('GET', '/api/tickets?' + withSector('open=1')),
    admin ? api('GET', '/api/reports?' + withSector(new URLSearchParams({ from, to }))) : null,
    admin ? loadWidgetPrefs('painel') : { widgets: ['recentes'], views: {}, sizes: {} },
  ]);
  const widgets = prefs.widgets;
  const open = S.meta.statuses.filter((s) => !s.closed).reduce((n, s) => n + (stats.byStatus[s.key] || 0), 0);
  main.innerHTML = `
    <div class="head"><h1>Painel <span class="muted small">· ${esc(viewSector() ? sectorName(viewSector()) : 'Todos os setores')}</span></h1>
      <div class="actions">${
        admin
          ? `<label class="check muted small">Gráficos: <select id="painelPeriod" style="width:auto">${opts(PAINEL_PERIODS, period)}</select></label>
             <button class="btn ghost sm" id="customize">Personalizar</button>`
          : `<span class="muted">${new Date().toLocaleDateString('pt-BR', { dateStyle: 'full' })}</span>`
      }</div></div>
    <div class="kpis">
      <div class="card kpi"><div class="l">Abertos hoje</div><div class="n">${stats.today}</div></div>
      <a class="card kpi" href="#/tickets?p=todos&open=1" style="color:inherit"><div class="l">${admin ? 'Em aberto (todos)' : 'Em aberto'}</div><div class="n">${open}</div></a>
      <a class="card kpi" href="#/tickets?p=todos&assignee=me&open=1" style="color:inherit"><div class="l">Meus em aberto</div><div class="n">${stats.mine}</div></a>
      ${admin ? `<a class="card kpi" href="#/tickets?p=todos&assignee=none&open=1" style="color:inherit"><div class="l">Sem responsável</div><div class="n">${stats.unassigned}</div></a>` : ''}
    </div>
    <div class="status-tiles">
      ${S.meta.statuses
        .map((s) => `<a class="card tile" style="--c:${s.color}" href="#/tickets?p=todos&status=${s.key}"><div class="muted small">${esc(s.label)}</div><div class="n">${stats.byStatus[s.key] || 0}</div></a>`)
        .join('')}
    </div>
    <div class="rep-grid" id="widgets"></div>`;
  // Agentes veem só a lista de recentes, sempre na largura toda (sem personalização).
  const ctx = { recent, period: PERIOD_TEXT[period], page: 'painel', views: prefs.views, sizes: prefs.sizes, fixed: !admin };
  renderWidgets($('#widgets'), widgets, report, ctx);
  if (admin) {
    $('#painelPeriod').onchange = (e) => {
      painelPeriod = e.target.value;
      route();
    };
    $('#customize').onclick = () => customizeWidgets('painel', { widgets, views: ctx.views, sizes: ctx.sizes }, () => route());
  }
}

const revTag = (t) => (Number(t.is_revenda) ? ' <span class="tag tag-revenda">Revenda</span>' : '');
// Data de abertura (fixa) — diferente de "Atualizado", que muda a cada registro/alteração.
const openedAt = (iso) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
function ticketTable(rows, opts = {}) {
  if (!rows.length) return '<div class="empty">Nenhum ticket encontrado.</div>';
  // Versão enxuta (card de meia largura no Painel): ticket/responsável, assunto/cliente, status/atualizado.
  if (opts.compact)
    return `<div class="table-wrap"><table class="table compact"><thead><tr><th>Ticket</th><th>Assunto / Cliente</th><th>Status</th></tr></thead><tbody>
    ${rows
      .map(
        (t) => `<tr class="click" data-go="#/tickets/${t.number}">
        <td><span class="mono">${t.number}</span><div class="muted small">${esc(t.assignee_name || 'Sem responsável')}</div></td>
        <td><div class="t-title">${esc(t.title)}${revTag(t)}</div><div class="muted small">${esc(t.nome_fantasia)}</div></td>
        <td>${badge(t.status)}<div class="muted small" title="Aberto em ${fmt(t.created_at)} · atualizado em ${fmt(t.updated_at)}">aberto ${openedAt(t.created_at)} · atualiz. ${rel(t.updated_at)}</div></td></tr>`
      )
      .join('')}</tbody></table></div>`;
  return `<div class="table-wrap"><table class="table"><thead><tr>
      <th>Ticket</th><th>Assunto / Cliente</th><th>Status</th><th class="hide-sm">Prioridade</th><th class="hide-sm">Responsável</th><th class="hide-sm">Aberto em</th><th class="hide-sm">Atualizado</th><th></th>
    </tr></thead><tbody>
    ${rows
      .map(
        (t) => `<tr class="click" data-go="#/tickets/${t.number}">
        <td class="mono">${t.number}</td>
        <td><div class="t-title">${esc(t.title)}${revTag(t)}</div><div class="muted small">${esc(t.nome_fantasia)}${t.end_client ? ' → ' + esc(t.end_client) : ''}${t.category ? ' · ' + esc(t.category) : ''}${t.subcategory ? ' › ' + esc(t.subcategory) : ''}${isAdmin() && !viewSector() ? ` · <b>${esc(sectorName(t.sector_id))}</b>` : ''}</div></td>
        <td>${badge(t.status)}</td>
        <td class="hide-sm">${prio(t.priority)}</td>
        <td class="hide-sm">${esc(t.assignee_name || '—')}</td>
        <td class="hide-sm small" style="white-space:nowrap" title="${fmt(t.created_at)}">${openedAt(t.created_at)}</td>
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
const TICKET_PERIODS = [
  ['hoje', 'Abertos hoje'],
  ['ontem', 'Abertos ontem'],
  ['7d', 'Últimos 7 dias'],
  ['30d', 'Últimos 30 dias'],
  ['mes', 'Este mês'],
  ['todos', 'Todas as datas'],
  ['custom', 'Escolher datas…'],
];
const TICKET_PERIOD_TEXT = { hoje: 'hoje', ontem: 'ontem', '7d': 'nos últimos 7 dias', '30d': 'nos últimos 30 dias', mes: 'neste mês' };

async function pageTickets(main, params) {
  const status = params.get('status') || '';
  const assignee = params.get('assignee') || '';
  const navKey = status ? `st-${status}` : assignee === 'me' ? 'meus' : 'tickets';
  setNav(navKey);
  const admin = isAdmin();
  // Período pela data de abertura do ticket. Padrão: hoje (os links do Painel/relatórios abrem com "todos").
  const period = TICKET_PERIODS.some(([k]) => k === params.get('p')) ? params.get('p') : params.get('from') ? 'custom' : 'hoje';
  const [from, to] = period === 'custom' ? [params.get('from') || ymd(new Date()), params.get('to') || ymd(new Date())] : period === 'todos' ? [null, null] : periodRange(period);
  const query = new URLSearchParams(params);
  ['p', 'from', 'to'].forEach((k) => query.delete(k));
  // Agente não filtra por responsável (só vê os próprios tickets); "Meus tickets" continua valendo.
  if (!admin && assignee !== 'me') query.delete('assignee');
  if (from) query.set('from', from), query.set('to', to);
  const rows = await api('GET', '/api/tickets?' + withSector(query));
  const client = params.get('client') ? S.clients.find((c) => String(c.id) === params.get('client')) : null;
  const tech = S.users.find((u) => String(u.id) === assignee);
  const who = assignee === 'me' ? 'Meus tickets' : assignee === 'none' ? 'Sem responsável' : tech ? tech.name : client ? `Tickets — ${client.nome_fantasia}` : '';
  const title = [who, status ? statusOf(status).label : ''].filter(Boolean).join(' · ') || 'Tickets';
  const periodText =
    period === 'todos' ? 'em todas as datas' : period === 'custom' ? (from === to ? `em ${fmtDay(from)}` : `de ${fmtDay(from)} a ${fmtDay(to)}`) : TICKET_PERIOD_TEXT[period];
  main.innerHTML = `
    <div class="head"><h1>${esc(title)} <span class="muted small">(${rows.length}${rows.length >= 500 ? '+' : ''} · abertos ${esc(periodText)})</span></h1>
      <div class="actions"><a class="btn ghost" href="/api/export.csv?${withSector(new URLSearchParams({ ...(from ? { from, to } : {}), ...(params.get('revenda') === '1' ? { revenda: '1' } : {}) }))}">Exportar CSV</a><a class="btn" href="#/novo">+ Novo ticket</a></div></div>
    <div class="card">
      <form class="filters" id="filters">
        <input name="q" placeholder="Nº do ticket, CNPJ ou cliente" inputmode="search" value="${esc(params.get('q') || '')}" aria-label="Número do ticket, CNPJ ou cliente">
        <select name="status" aria-label="Status"><option value="">Todos os status</option><option value="__open" ${params.get('open') === '1' && !status ? 'selected' : ''}>Somente em aberto</option>${statusOpts(status)}</select>
        <select name="priority" aria-label="Prioridade">${prioOpts(params.get('priority'), 'Todas as prioridades')}</select>
        ${
          admin
            ? `<select name="assignee" aria-label="Responsável"><option value="">Todos os responsáveis</option><option value="me" ${assignee === 'me' ? 'selected' : ''}>Meus</option><option value="none" ${assignee === 'none' ? 'selected' : ''}>Sem responsável</option>${userOpts(assignee, undefined, viewSector())}</select>`
            : assignee === 'me' ? '<input type="hidden" name="assignee" value="me">' : ''
        }
        <select name="revenda" aria-label="Tipo de atendimento"><option value="">Todos os atendimentos</option><option value="1" ${params.get('revenda') === '1' ? 'selected' : ''}>Somente revenda</option></select>
        <select name="p" aria-label="Data de abertura">${opts(TICKET_PERIODS, period)}</select>
        <span class="f-dates" ${period === 'custom' ? '' : 'hidden'}><input type="date" name="from" value="${from || ''}" aria-label="De"><input type="date" name="to" value="${to || ''}" aria-label="Até"></span>
        <button class="btn ghost" type="submit">Filtrar</button>
      </form>
      ${rows.length ? ticketTable(rows) : `<div class="empty">Nenhum ticket aberto ${esc(periodText)} com esses filtros.${period !== 'todos' ? ' Use o filtro de data para ver outros dias.' : ''}</div>`}
    </div>`;
  const form = $('#filters');
  const apply = () => {
    const d = formData(form);
    const q = String(d.q || '').trim();
    if (/^202\d{9}$/.test(q)) return (location.hash = `#/tickets/${q}`); // número completo (AAAAMMDDNNNN): abre o ticket direto
    // Busca por CNPJ procura em todas as datas (o padrão "hoje" esconderia os tickets antigos do cliente).
    const isCnpj = q.replace(/\D/g, '').length >= 5 && /^[\d.\/\-\s]+$/.test(q);
    const p = new URLSearchParams();
    if (q) p.set('q', q);
    if (d.status === '__open') p.set('open', '1');
    else if (d.status) p.set('status', d.status);
    if (d.priority) p.set('priority', d.priority);
    if (d.assignee) p.set('assignee', d.assignee);
    if (d.revenda) p.set('revenda', '1');
    if (params.get('client')) p.set('client', params.get('client'));
    if (d.p === 'custom') p.set('from', d.from || ymd(new Date())), p.set('to', d.to || d.from || ymd(new Date()));
    else if (d.p !== 'hoje') p.set('p', d.p);
    else if (isCnpj && q !== (params.get('q') || '')) p.set('p', 'todos');
    location.hash = '#/tickets' + (p.toString() ? '?' + p : '');
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    apply();
  };
  $$('select', form).forEach((s) => (s.onchange = apply));
  // "Personalizado": mostra De/Até e só filtra ao escolher as datas.
  form.p.onchange = () => {
    if (form.p.value === 'custom') {
      $('.f-dates', form).hidden = false;
      form.from.value = form.from.value || ymd(new Date());
      form.to.value = form.to.value || form.from.value;
      form.from.focus();
    } else apply();
  };
  form.from.onchange = form.to.onchange = () => form.from.value && form.to.value && apply();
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

// ---------- reserva do número do novo ticket ----------
// Ao abrir a tela, o próximo número é reservado para quem abriu. Saindo sem salvar, a reserva é
// descartada (o número fica sem uso e não é reaproveitado, evitando duplicidade).
function releaseReservation(viaBeacon) {
  const number = S.reservation;
  if (!number) return;
  S.reservation = null;
  const body = JSON.stringify({ number });
  if (viaBeacon && navigator.sendBeacon) navigator.sendBeacon('/api/tickets/reserve/release', new Blob([body], { type: 'application/json' }));
  else fetch('/api/tickets/reserve/release', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
}
window.addEventListener('pagehide', () => releaseReservation(true));

// Texto inicial da descrição quando o ticket vem de uma sessão do LogMeIn: os dados da sessão no mesmo formato
// que a equipe copia do Console Técnico ("Copiar na área de transferência → Tudo"), uma linha por campo.
const mdText = (s) => String(s ?? '').replace(/[\\`*_~[\]]/g, '\\$&');
const logmeinDescription = (d) => d.rescue_lines.map(([k, v]) => `${k}: ${mdText(v)}`.trimEnd()).join('\n');

async function pageNewTicket(main, params = new URLSearchParams()) {
  setNav('novo');
  const admin = S.me.role === 'admin';
  const sectorId = viewSector() || String(S.me.sector_id || (S.catalog.sectors[0] || {}).id);
  const trelloTag = (u) => (u.trello_username ? `<span class="muted small">@${esc(u.trello_username)}</span>` : '');
  // Aberto a partir de uma sessão do LogMeIn: já vem com canal, ID da sessão, cliente sugerido e responsável.
  const draft = params.get('logmein') ? await api('GET', `/api/logmein/${encodeURIComponent(params.get('logmein'))}`) : null;
  if (draft && draft.status !== 'pendente') {
    main.innerHTML = `<div class="empty">Esta sessão do ${srcName(draft.source)} já ${draft.ticket_number ? `virou o ticket <a href="#/tickets/${esc(draft.ticket_number)}">${esc(draft.ticket_number)}</a>` : 'foi descartada'}.
      <br><a href="#/logmein">Voltar para Sessões remotas</a></div>`;
    return;
  }
  const { number: reserved } = await api('POST', '/api/tickets/reserve');
  S.reservation = reserved;
  main.innerHTML = `
    <div class="head"><h1>Novo ticket</h1><span class="muted small">O número é reservado ao abrir esta tela. Se cancelar, ele é descartado.</span></div>
    <form id="newForm" class="new-grid">
      <div class="card pad">
        <div class="ticket-num"><span>Ticket nº</span> <b class="mono">${esc(reserved)}</b></div>
        <input type="hidden" name="reserved_number" value="${esc(reserved)}">
        ${
          draft
            ? `<input type="hidden" name="logmein_draft" value="${draft.id}">
          <div class="card pad box-ok small" style="margin-bottom:14px">🖥 <b>Sessão ${srcName(draft.source)} ${esc(draft.session_id)}</b> · iniciada ${esc(fmt(draft.started_at))}
            ${draft.ended_at ? ` · encerrada${draft.work_time ? ` (${esc(draft.work_time)})` : ''}` : ' · em andamento'}
            ${draft.customer_fields.length ? `<br>Cliente informou: <b>${esc(draft.customer_fields.join(' · '))}</b>` : ''}
            <br>💬 ${
              draft.chat_lines
                ? `<b>Conversa do chat recebida (${draft.chat_lines} linhas):</b> será registrada no ticket ao clicar em Abrir ticket.`
                : `A conversa do chat será registrada no ticket quando a sessão for encerrada no ${srcName(draft.source)}.`
            }
            <br><span class="muted">Já preenchido: canal, ID da sessão${draft.client_id ? ', cliente (confira)' : ''} e responsável. Complete categoria, status e o problema.</span></div>`
            : ''
        }
        <div class="field"><label>Cliente *</label>
          <div style="display:flex;gap:8px">
            <div class="ac"><input type="search" placeholder="Digite parte do nome fantasia, razão social ou CNPJ…" autocomplete="off" autofocus>
              <input type="hidden" name="client_id"><div class="ac-list" hidden></div></div>
            <button type="button" class="btn ghost" id="newClient">+ Cliente</button></div>
          <div id="clientInfo" class="client-info muted small"></div></div>
        <div class="field revenda-box">
          <label class="check"><input type="checkbox" name="is_revenda" value="1"> <b>Atendimento de revenda</b> <span class="muted small">(selecione a revenda no campo Cliente)</span></label>
          <div id="endClientBox" hidden style="margin-top:8px">${revendaQuestions()}<label>Cliente final atendido <span class="muted">(opcional)</span></label>
            <input name="end_client" maxlength="200" placeholder="Nome ou CNPJ do cliente da revenda, se for o caso"></div></div>
        <div class="field" id="sessionField" hidden><label>ID sessão (LogMeIn/ConectDesk) <span id="sessionReq">*</span></label><input name="session_id" maxlength="100" autocomplete="off" placeholder="Código da sessão de acesso remoto"></div>
        <div class="field"><label>Título do problema <span class="muted">(opcional)</span></label><input name="title" maxlength="200" placeholder="Se ficar em branco, usa a categoria › subcategoria"></div>
        <div class="field"><label id="descLabel">Descrição completa do problema *</label>
          <div id="descEditor"></div><input type="hidden" name="description"></div>
        <label>Anexos <span class="muted">(opcional)</span></label>
        ${pickerHtml}
      </div>
      <div class="card pad">
        ${
          admin
            ? `<div class="field"><label>Setor</label><select name="sector_id">${sectorOpts(sectorId)}</select></div>`
            : `<div class="field"><label>Setor</label><input value="${esc(sectorName(sectorId))}" disabled></div>`
        }
        <div class="row"><div class="field"><label>Canal *</label><select name="channel" required>${channelOpts('')}</select></div>
          <div class="field"><label>Prioridade *</label><select name="priority" required>${prioOpts('media')}</select></div></div>
        <div class="row"><div class="field"><label>Categoria *</label><select name="category" required>${categoryOpts(sectorId, '')}</select></div>
          <div class="field"><label>Subcategoria *</label><select name="subcategory"></select></div></div>
        <div class="field"><label>Status *</label><select name="status" required>${statusOpts('', 'Selecione o status…')}</select></div>
        <div id="peopleBox"></div>
        <div class="actions"><a class="btn ghost" href="#/tickets">Cancelar</a><button class="btn" type="submit">Abrir ticket</button></div>
      </div>
    </form>`;
  const form = $('#newForm');
  const currentSector = () => (admin ? form.sector_id.value : sectorId);
  const people = () => {
    $('#peopleBox').innerHTML = admin
      ? `<div class="field"><label>Responsável *</label><select name="assignee_id" required>${userOpts(S.me.id, 'Selecione…', currentSector())}</select></div>
        <div class="field"><label>Acompanhamento</label>
          <div class="followers-box">${sectorUsers(currentSector())
            .map((u) => `<label class="check"><input type="checkbox" name="followers" value="${u.id}" ${u.id === S.me.id ? 'checked' : ''}> ${esc(u.name)} ${trelloTag(u)}</label>`)
            .join('')}</div></div>`
      : `<div class="field"><label>Responsável e acompanhamento no Trello</label>
          <div class="followers-box">${esc(S.me.name)} ${trelloTag(S.me)}</div>
          <div class="muted small" style="margin-top:4px">Definido pelo seu login. Só administradores podem alterar.</div></div>`;
  };
  people();
  const cats = bindCategorySelects(form, currentSector, '', true);
  if (admin)
    form.sector_id.onchange = () => {
      cats.sectorChanged();
      people();
    };
  // Descrição com formatação (negrito, títulos, listas…), guardada em Markdown — o Trello mostra igual.
  let picker;
  const desc = RichText.editor($('#descEditor'), {
    markdown: draft ? logmeinDescription(draft) : '',
    label: 'Descrição completa do problema',
    placeholder: 'Descreva o problema, passos para reproduzir, mensagens de erro, o que já foi testado… Cole prints com Ctrl+V.',
    onFiles: (fl) => picker.add(fl),
  });
  picker = attachPicker($('.picker', form), desc.el);
  // ID da sessão: obrigatório no acesso remoto (LogMeIn), opcional em visita técnica, oculto nos demais canais.
  const syncSession = () => {
    const rule = sessionRule(form.channel.value);
    $('#sessionField').hidden = !rule;
    form.session_id.required = rule === 'required';
    $('#sessionReq').innerHTML = rule === 'required' ? '*' : '<span class="muted">(opcional)</span>';
    if (!rule) form.session_id.value = '';
  };
  form.channel.addEventListener('change', syncSession);
  syncSession();
  form.is_revenda.onchange = () => {
    const on = form.is_revenda.checked;
    $('#endClientBox').hidden = !on;
    form.revenda_info.required = on;
    form.revenda_resolucao.required = on;
    if (!on) form.end_client.value = form.revenda_info.value = form.revenda_resolucao.value = '';
  };
  const showClient = (c) => {
    $('#clientInfo').innerHTML = c
      ? `✔ ${esc([c.razao_social, c.cnpj].filter(Boolean).join(' · '))}${c.razao_social || c.cnpj ? '<br>' : ''}
         Solicitante: <b>${esc(c.contato || '—')}</b> · Contato: <b>${esc(c.telefone || c.email || '—')}</b>
         <span>(do cadastro do cliente)</span>`
      : '';
  };
  const ac = clientAutocomplete(form, showClient);
  if (draft) {
    // Canal de acesso remoto (o que exige o ID da sessão), ID da sessão, cliente sugerido e técnico da sessão.
    const remote = [...form.channel.options].find((o) => o.value && sessionRule(o.value) === 'required');
    if (remote) form.channel.value = remote.value;
    syncSession();
    form.session_id.value = draft.session_id;
    const c = draft.client_id && S.clients.find((x) => x.id === draft.client_id);
    if (c) ac.pick(c);
    else if (draft.customer_name) {
      // Sem cliente reconhecido: já pesquisa pela empresa que o cliente digitou no LogMeIn.
      const inp = $('.ac input', form);
      inp.value = draft.customer_name;
      inp.dispatchEvent(new Event('input'));
    }
    if (admin && draft.user_id && form.assignee_id) form.assignee_id.value = String(draft.user_id);
  }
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
    if (desc.isEmpty()) {
      toast('Descreva o problema.', 'err');
      return desc.focus();
    }
    form.description.value = desc.getMarkdown();
    const fd = new FormData(form);
    picker.appendTo(fd);
    const btn = $('button[type=submit]', form);
    const label = btn.innerHTML;
    btn.innerHTML = '<span class="spin-dot"></span> Abrindo…';
    try {
      const { number, reserved: usedReservation } = await busy(btn, () => api('POST', '/api/tickets', fd));
      S.reservation = null; // número consumido: não liberar ao sair da tela
      btn.disabled = true;
      btn.classList.add('ok');
      btn.innerHTML = '✓ Ticket aberto';
      // "OK" volta para a tela de onde a pessoa veio (Painel, Sessões LogMeIn, lista…).
      const back = S.prevHash && !/^#\/novo/.test(S.prevHash) ? S.prevHash : draft ? '#/logmein' : '#/';
      await ticketOpenedDialog(number, back, !usedReservation);
    } catch (err) {
      btn.innerHTML = label;
      fail(err);
    }
  };
}

// Aviso "Ticket aberto!": número em destaque e os dados principais do cabeçalho, para copiar e repassar ao cliente.
async function ticketOpenedDialog(number, back, renumbered) {
  let t;
  try {
    t = await api('GET', `/api/tickets/${number}`);
  } catch {
    t = { number };
  }
  const rows = [
    ['Cliente', t.nome_fantasia],
    ['CNPJ', t.cnpj],
    ['Assunto', t.title],
    ['Status', t.status && statusOf(t.status).label],
    ['Prioridade', t.priority && prioOf(t.priority).label],
  ].filter(([, v]) => v);
  const text = [`Ticket nº ${number}`, ...rows.map(([k, v]) => `${k}: ${v}`)].join('\n');
  const dlg = $('#dlg');
  // Retangular: número em destaque à esquerda, dados e botões à direita.
  dlg.classList.add('dlg-wide');
  dlg.innerHTML = `<div class="opened">
    <div class="opened-l">
      <div class="ok-ic">✓</div>
      <h2>Ticket aberto!</h2>
      <div class="opened-num"><span>Ticket nº</span><b class="mono stamp ring">${esc(number)}</b></div>
      ${renumbered ? '<p class="muted small" style="margin:0">A reserva do número expirou; o ticket recebeu este número.</p>' : ''}
    </div>
    <div class="opened-r">
      <dl class="kv">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${k === 'Status' ? badge(t.status) : k === 'Prioridade' ? prio(t.priority) : esc(v)}</dd>`).join('')}</dl>
      <div class="actions">
        <button type="button" class="btn ghost" id="opCopy">📋 Copiar dados</button>
        <button type="button" class="btn ghost" id="opView">Ver ticket</button>
        <button type="button" class="btn" id="opOk">OK</button>
      </div>
    </div></div>`;
  let target = back;
  $('#opCopy', dlg).onclick = () =>
    navigator.clipboard.writeText(text).then(
      () => toast('Dados do ticket copiados.'),
      () => toast('Não foi possível copiar: selecione o texto e use Ctrl+C.', 'err')
    );
  $('#opView', dlg).onclick = () => ((target = `#/tickets/${number}`), dlg.close());
  $('#opOk', dlg).onclick = () => dlg.close();
  dlg.showModal();
  $('#opOk', dlg).focus();
  // OK, Esc ou "Ver ticket": fecha e segue para a tela escolhida.
  await new Promise((resolve) => dlg.addEventListener('close', resolve, { once: true }));
  dlg.classList.remove('dlg-wide');
  if (location.hash === target) route();
  else location.hash = target;
}

// ---------- sessões remotas: LogMeIn Rescue e ConectDesk (rascunhos de ticket) ----------
function srcName(s) {
  return s === 'conectdesk' ? 'ConectDesk' : 'LogMeIn';
}
function srcTag(s) {
  return `<span class="tag ${s === 'conectdesk' ? 'tag-cd' : 'tag-lmi'}">${srcName(s)}</span>`;
}
// Cada sessão aberta no Rescue chega aqui; o técnico abre o ticket de cada uma (pode abrir várias em abas).
let logmeinTimer = null;
let logmeinDiscardedOpen = false;
async function pageLogmein(main, params = new URLSearchParams()) {
  setNav('logmein');
  // Cada um vê as próprias sessões; o administrador pode ver as de todos para cobrar o registro dos atendimentos.
  const all = isAdmin() && params.get('todos') === '1';
  const admin = all;
  // Filtros do administrador ("Ver de todos os técnicos"): situação, período (início da sessão), técnico e cliente.
  const f = { sit: params.get('sit') || 'pendente', de: params.get('de') || '', ate: params.get('ate') || '', tec: params.get('tec') || '', cli: params.get('cli') || '' };
  const q = all ? new URLSearchParams({ todos: '1', status: f.sit, ...(f.de ? { from: f.de } : {}), ...(f.ate ? { to: f.ate } : {}) }) : null;
  const [rawList, discarded] = await Promise.all([api('GET', '/api/logmein' + (q ? '?' + q : '')), all ? [] : api('GET', '/api/logmein?descartadas=1')]);
  const cliTerm = norm(f.cli).trim();
  const cliDigits = f.cli.replace(/\D/g, '');
  const matchesClient = (d) => {
    const text = [d.client_name, d.customer_name, ...d.customer_fields].join(' ');
    return norm(text).includes(cliTerm) || (cliDigits.length >= 5 && text.replace(/\D/g, '').includes(cliDigits)); // CNPJ com ou sem pontuação
  };
  const list = rawList.filter((d) => (!f.tec || String(d.user_id) === f.tec) && (!cliTerm || matchesClient(d)));
  const pending = !all || f.sit === 'pendente';
  const SIT_OPTS = [['pendente', 'Pendentes (sem registro)'], ['auto', 'Descartadas automaticamente (7 dias sem registro)'], ['descartado', 'Todas as descartadas']];
  const techs = S.users.filter((u) => u.active && u.logmein_tech_id);
  const techOpts = (sel) => `<option value="">Técnico…</option>${S.users.filter((u) => u.active).map((u) => `<option value="${u.id}" ${u.id === sel ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}`;
  const perTech = Object.entries(list.reduce((acc, d) => ((acc[d.user_name || 'Sem técnico'] = (acc[d.user_name || 'Sem técnico'] || 0) + 1), acc), {})).sort((a, b) => b[1] - a[1]);
  const discardedWhen = (d) => `${d.discard_reason === 'auto' ? 'Descartada automaticamente' : 'Descartada'} em ${esc(fmt(d.updated_at))}`;
  main.innerHTML = `
    <div class="head"><h1>Sessões remotas <span class="muted small">(${list.length} ${pending ? 'para registrar' : 'descartada(s)'}${all ? ' · todos os técnicos' : ''})</span></h1>
      <div class="actions">${isAdmin() ? `<a class="btn ghost" href="${all ? '#/logmein' : '#/logmein?todos=1'}">${all ? 'Ver só as minhas' : 'Ver de todos os técnicos'}</a>` : ''}<button class="btn ghost" id="lmiRefresh">Atualizar</button></div></div>
    <p class="muted small" style="margin-top:-6px">${
      all
        ? 'Sessões do LogMeIn e do ConectDesk de todos os técnicos. Sessões sem registro há 7 dias sem movimentação são descartadas automaticamente — use a situação "Descartadas automaticamente" para ver quem as deixou vencer.'
        : 'Cada sessão que você atender no LogMeIn Rescue ou no ConectDesk aparece aqui com canal, ID da sessão e cliente já preenchidos (as do ConectDesk chegam em até 2 minutos). Sessões sem registro há 7 dias sem movimentação são descartadas automaticamente.'
    }
      Use <b>Abrir ticket</b> para completar, ou <b>↗</b> para abrir em outra aba e registrar vários atendimentos ao mesmo tempo.</p>
    ${
      all
        ? `<form class="card filters" id="lmiFilter" style="margin-bottom:12px">
        <select name="sit" title="Situação">${opts(SIT_OPTS, f.sit)}</select>
        <div class="f-dates"><input type="date" name="de" value="${esc(f.de)}" title="Início da sessão a partir de"><input type="date" name="ate" value="${esc(f.ate)}" title="Início da sessão até"></div>
        <select name="tec" title="Técnico"><option value="">Todos os técnicos</option>${(techs.length ? techs : S.users.filter((u) => u.active)).map((u) => `<option value="${u.id}" ${String(u.id) === f.tec ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select>
        <input name="cli" value="${esc(f.cli)}" placeholder="Cliente (nome, empresa ou CNPJ)">
        <button class="btn" type="submit">Filtrar</button><a class="btn ghost" href="#/logmein?todos=1">Limpar</a>
      </form>
      ${!pending && !f.de && !f.ate ? '<p class="muted small" style="margin:-4px 0 10px">Sem período escolhido, mostra as descartadas dos últimos 7 dias.</p>' : ''}`
        : ''
    }
    ${all && perTech.length ? `<div class="card pad small" style="margin-bottom:12px"><b>${pending ? 'Pendentes' : f.sit === 'auto' ? 'Descartadas automaticamente' : 'Descartadas'} por técnico:</b> ${perTech.map(([n, c]) => `${esc(n)} <b>${c}</b>`).join(' · ')}</div>` : ''}
    ${
      list.length
        ? `<div class="card"><div class="table-wrap"><table class="table"><thead><tr><th>Início</th><th>Sessão</th><th>Cliente</th>${admin ? '<th>Técnico</th>' : ''}<th>Situação</th><th></th></tr></thead><tbody>
      ${list
        .map(
          (d) => `<tr>
          <td style="white-space:nowrap">${esc(fmt(d.started_at))}</td>
          <td><span class="mono">${esc(d.session_id)}</span><div>${srcTag(d.source)}</div></td>
          <td>${d.client_name ? `<b>${esc(d.client_name)}</b>` : '<span class="muted">não identificado</span>'}
            ${d.customer_fields.length ? `<div class="muted small">no ${srcName(d.source)}: ${esc(d.customer_fields.join(' · '))}</div>` : ''}</td>
          ${admin ? `<td>${d.user_id ? esc(d.user_name) : `<select class="lmi-assign" data-id="${d.id}" style="width:auto;font-size:12px">${techOpts(null)}</select><div class="danger-text small">${d.source === 'conectdesk' ? `${esc(d.tech_name || '?')} sem cadastro` : `ID ${esc(d.tech_id || '?')} sem cadastro`}</div>`}</td>` : ''}
          ${
            pending
              ? `<td style="white-space:nowrap">${d.ended_at ? `Encerrada${d.work_time ? ` · ${esc(d.work_time)}` : ''}` : '<span class="badge" style="--c:#16a34a">em andamento</span>'}</td>
          <td style="white-space:nowrap;text-align:right">
            <a class="btn sm" href="#/novo?logmein=${d.id}">Abrir ticket</a>
            <a class="btn ghost sm" href="#/novo?logmein=${d.id}" target="_blank" rel="noopener" title="Abrir em outra aba">↗</a>
            <button class="btn ghost sm" data-discard="${d.id}" title="Descartar esta sessão">Descartar</button></td>`
              : `<td class="small ${d.discard_reason === 'auto' ? 'danger-text' : 'muted'}">${discardedWhen(d)}</td>
          <td style="text-align:right"><button class="btn ghost sm" data-restore="${d.id}">↩ Restaurar</button></td>`
          }</tr>`
        )
        .join('')}
    </tbody></table></div></div>`
        : `<div class="card"><div class="empty">${pending ? 'Nenhuma sessão aguardando registro.' : 'Nenhuma sessão descartada com esses filtros.'}${isAdmin() && !all ? '<br><span class="small">As integrações são configuradas em <a href="#/config">Configurações</a> → LogMeIn Rescue e ConectDesk.</span>' : ''}</div></div>`
    }
    ${
      discarded.length
        ? `<details class="card pad" id="lmiDiscarded" style="margin-top:14px" ${logmeinDiscardedOpen ? 'open' : ''}>
        <summary><b>Descartadas recentemente</b> <span class="muted small">(${discarded.length} nos últimos 7 dias — restaure se descartou por engano)</span></summary>
        <div class="table-wrap" style="margin-top:10px"><table class="table compact"><thead><tr><th>Início</th><th>Sessão</th><th>Cliente</th>${admin ? '<th>Técnico</th>' : ''}<th>Descartada em</th><th></th></tr></thead><tbody>
        ${discarded
          .map(
            (d) => `<tr><td style="white-space:nowrap">${esc(fmt(d.started_at))}</td><td class="mono">${esc(d.session_id)}</td>
            <td>${esc(d.client_name || d.customer_name || '—')}</td>${admin ? `<td>${esc(d.user_name || '—')}</td>` : ''}
            <td class="small ${d.discard_reason === 'auto' ? 'danger-text' : 'muted'}">${discardedWhen(d)}</td>
            <td style="text-align:right"><button class="btn ghost sm" data-restore="${d.id}">↩ Restaurar</button></td></tr>`
          )
          .join('')}
        </tbody></table></div></details>`
        : ''
    }`;
  const reload = () => (refreshCounts(), pageLogmein(main, params).catch(fail));
  $('#lmiRefresh').onclick = reload;
  const filter = $('#lmiFilter');
  if (filter)
    filter.onsubmit = (e) => {
      e.preventDefault();
      const p = new URLSearchParams({ todos: '1' });
      for (const k of ['sit', 'de', 'ate', 'tec', 'cli']) {
        const v = String(filter[k].value || '').trim();
        if (v && !(k === 'sit' && v === 'pendente')) p.set(k, v);
      }
      location.hash = '#/logmein?' + p;
    };
  const restore = (id) =>
    api('POST', `/api/logmein/${id}/restore`)
      .then(() => {
        toast('Sessão restaurada: voltou para a lista.');
        if (/^#\/logmein(\?|$)/.test(location.hash)) reload(); // "Desfazer" clicado já em outra tela: só atualiza o contador
        else refreshCounts();
      })
      .catch(fail);
  // Sem pergunta de confirmação: o aviso traz "Desfazer" e a sessão fica em "Descartadas recentemente".
  $$('[data-discard]').forEach(
    (b) =>
      (b.onclick = async () => {
        try {
          await busy(b, () => api('DELETE', `/api/logmein/${b.dataset.discard}`));
          toast('Sessão descartada.', 'ok', { label: 'Desfazer', run: () => restore(b.dataset.discard) });
          reload();
        } catch (err) {
          fail(err);
        }
      })
  );
  $$('[data-restore]').forEach((b) => (b.onclick = () => busy(b, () => restore(b.dataset.restore))));
  const det = $('#lmiDiscarded');
  if (det) det.ontoggle = () => (logmeinDiscardedOpen = det.open); // continua aberta nas atualizações automáticas
  $$('.lmi-assign').forEach(
    (s) =>
      (s.onchange = () =>
        s.value &&
        api('PUT', `/api/logmein/${s.dataset.id}/assign`, { user_id: s.value })
          .then(() => (toast('Sessão atribuída.'), reload()))
          .catch(fail))
  );
  // Novas sessões chegam sozinhas: atualiza a lista a cada 30 s enquanto a tela estiver aberta.
  clearInterval(logmeinTimer);
  logmeinTimer = setInterval(() => {
    if (!/^#\/logmein(\?|$)/.test(location.hash)) return clearInterval(logmeinTimer);
    if (!document.hidden && !$('#dlg').open) reload();
  }, 30000);
}

// ---------- compartilhar com o cliente / revenda ----------
// Link de consulta (somente leitura, sem login), válido por 45 dias e renovável; pode ir por e-mail.
async function shareDialog(t, after) {
  const info = await api('GET', `/api/tickets/${t.number}/share`);
  let share = info.share;
  const day = (iso) => new Date(iso).toLocaleDateString('pt-BR');
  const form = dialog(
    `<h2>${Number(t.is_revenda) ? 'Compartilhar com a revenda' : 'Compartilhar com o cliente'}</h2>
     <p class="muted small" style="margin-top:-6px">Quem recebe o link abre sem login e vê a descrição, os registros do atendimento (sem as notas internas) e os anexos.</p>
     <div id="shareBox"></div>
     <div class="box-warn card pad small" style="margin:10px 0">🎬 <b>Vídeos no OneDrive:</b> para quem é de fora da empresa conseguir abrir, o link do vídeo precisa estar como
       <b>"Qualquer pessoa com o link"</b> (links "Pessoas em ACS…" só abrem para quem é da empresa).</div>
     <div class="field"><label>Enviar o link por e-mail para</label>
       <div style="display:flex;gap:6px"><input name="to" type="email" value="${esc(info.client_email)}" placeholder="email@cliente.com.br"><button type="button" class="btn ghost" id="shareMail">Enviar</button></div></div>
     <div class="actions" style="justify-content:space-between"><button type="button" class="btn ghost danger-text" id="shareRevoke">Cancelar link</button><button type="button" class="btn" data-close>Fechar</button></div>`,
    async () => {}
  );
  const draw = () => {
    $('#shareBox', form).innerHTML = share
      ? `<div style="display:flex;gap:6px"><input id="shareUrl" readonly value="${esc(share.url)}" class="mono" style="font-size:12px"><button type="button" class="btn" id="shareCopy">Copiar</button></div>
         <div class="muted small" style="margin-top:6px">Válido até <b>${day(share.expires_at)}</b>. <a href="#" id="shareRenew">Renovar por mais 45 dias</a></div>`
      : `<button type="button" class="btn" id="shareCreate">Gerar link de consulta (válido por 45 dias)</button>`;
    $('#shareRevoke', form).hidden = !share;
    const create = $('#shareCreate', form);
    if (create) create.onclick = () => busy(create, () => api('POST', `/api/tickets/${t.number}/share`)).then((s) => ((share = s), draw(), toast('Link gerado.'))).catch(fail);
    const copy = $('#shareCopy', form);
    if (copy) copy.onclick = () => navigator.clipboard.writeText(share.url).then(() => toast('Link copiado.'), () => ($('#shareUrl', form).select(), toast('Selecionado: use Ctrl+C.')));
    const renew = $('#shareRenew', form);
    if (renew)
      renew.onclick = (e) => {
        e.preventDefault();
        api('POST', `/api/tickets/${t.number}/share`).then((s) => ((share = s), draw(), toast(`Renovado até ${day(s.expires_at)}.`))).catch(fail);
      };
  };
  draw();
  $('#shareMail', form).onclick = (e) =>
    busy(e.target, () => api('POST', `/api/tickets/${t.number}/share/email`, { to: form.to.value }))
      .then((r) => ((share = r.share), draw(), toast(`Link enviado para ${r.to}.`)))
      .catch(fail);
  $('#shareRevoke', form).onclick = () => {
    if (!confirm('Cancelar o link? Quem tiver o link não conseguirá mais abrir o atendimento.')) return;
    api('DELETE', `/api/tickets/${t.number}/share`).then(() => ((share = null), draw(), toast('Link cancelado.'))).catch(fail);
  };
  $('#dlg').addEventListener('close', after, { once: true });
}

// ---------- detalhe do ticket ----------
// Para agentes as propriedades são só leitura: depois de salvo, só a gestão altera status, responsável etc.
function agentProps(t) {
  const row = (label, value) => `<dt>${label}</dt><dd>${value}</dd>`;
  return `<div class="card pad">
    <h3>Propriedades</h3>
    <dl class="kv">
      ${row('Título', esc(t.title))}
      ${t.session_id ? row('ID sessão', `<span class="mono">${esc(t.session_id)}</span>`) : ''}
      ${row('Status', badge(t.status))}
      ${row('Prioridade', prio(t.priority))}
      ${row('Categoria', esc([t.category, t.subcategory].filter(Boolean).join(' › ') || '—'))}
      ${row('Responsável', esc(t.assignee_name || 'Sem responsável'))}
      ${Number(t.is_revenda) ? row('Revenda', `Sim${t.end_client ? ` · cliente final ${esc(t.end_client)}` : ''}`) : ''}
      ${Number(t.is_revenda) ? row('Trouxe o problema e o que já tentou?', esc(t.revenda_info ? revLabel('revendaInfo', t.revenda_info) : 'não informado')) : ''}
      ${Number(t.is_revenda) ? row('Como foi resolvido', esc(t.revenda_resolucao ? revLabel('revendaResolucao', t.revenda_resolucao) : 'não informado')) : ''}
    </dl>
    <div class="muted small" style="margin-top:10px">Você pode editar a descrição (✎ Editar), registrar o atendimento e incluir anexos.
      Status, responsável e os demais campos são alterados pela gestão.</div>
  </div>`;
}

async function pageTicket(main, number) {
  setNav('');
  const t = await api('GET', `/api/tickets/${number}`);
  const admin = S.me.role === 'admin';
  const attsOf = (actionId) => t.attachments.filter((a) => a.action_id === actionId);
  const attHtml = (list) =>
    list.length
      ? `<div class="atts">${list
          .map((a) =>
            a.url
              ? `<a class="att-file att-link" href="${esc(a.url)}" target="_blank" rel="noopener" title="Abrir no OneDrive / link externo">🎬 ${esc(a.filename)} <span class="muted">link ↗</span></a>`
              : /^image\/(png|jpe?g|gif|webp|bmp)$/i.test(a.mime)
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
      ${opening ? `<div class="body md" id="descBody">${RichText.toHtml(a.body)}</div>` : `<div class="body">${esc(a.body)}</div>`}${attHtml(attsOf(a.id))}</div>`;
  };
  const notFollowing = S.users.filter((u) => u.active && !t.followers.some((f) => f.id === u.id));

  main.innerHTML = `
    <div class="card t-head">
      <div>
        <div class="num mono">#${t.number}</div>
        <h1>${esc(t.title)}</h1>
        <div class="muted"><span class="tag">${esc(t.sector_name || '—')}</span>${Number(t.is_revenda) ? ' <span class="tag tag-revenda">Revenda</span>' : ''} ${esc(t.nome_fantasia)}${t.end_client ? ` · cliente final <b>${esc(t.end_client)}</b>` : ''}${t.session_id ? ` · Sessão <b class="mono">${esc(t.session_id)}</b>` : ''} · aberto por ${esc(t.created_by_name || '—')} em ${fmt(t.created_at)}${t.closed_at ? ` · concluído em ${fmt(t.closed_at)}` : ''}</div>
      </div>
      <div style="text-align:right">
        <div style="margin-bottom:8px">${badge(t.status)} ${prio(t.priority)}</div>
        <div style="display:flex;gap:6px;justify-content:flex-end;flex-wrap:wrap">
          <button class="btn sm" id="shareBtn">🔗 ${Number(t.is_revenda) ? 'Compartilhar com a revenda' : 'Compartilhar com o cliente'}</button>
          ${t.trello_card_url ? `<a class="btn ghost sm" href="${esc(t.trello_card_url)}" target="_blank" rel="noopener">Abrir card no Trello ↗</a>` : `<button class="btn ghost sm" id="toTrello">Enviar ao Trello</button>`}
        </div>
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
            ${admin ? `<label class="check">Mover para <select name="status">${statusOpts('', 'manter status atual')}</select></label>` : ''}
            <button class="btn" type="submit">Registrar</button>
          </div>
        </form>
      </div>
      <aside class="side-panel">
        ${admin ? '' : agentProps(t)}
        <form class="card pad" id="propForm" ${admin ? '' : 'hidden'}>
          <h3>Propriedades</h3>
          <div class="field"><label>Título</label><input name="title" value="${esc(t.title)}"></div>
          ${
            t.session_id || sessionRule(t.channel)
              ? `<div class="field"><label>ID sessão (LogMeIn/ConectDesk)</label><input name="session_id" value="${esc(t.session_id || '')}" maxlength="100" autocomplete="off" ${t.session_id ? 'required' : ''}></div>`
              : ''
          }
          ${
            admin
              ? `<div class="field"><label>Setor <span class="muted">(transferir)</span></label><select name="sector_id">${sectorOpts(t.sector_id)}</select></div>`
              : ''
          }
          <div class="row"><div class="field"><label>Status</label><select name="status">${statusOpts(t.status)}</select></div>
            <div class="field"><label>Prioridade</label><select name="priority">${prioOpts(t.priority)}</select></div></div>
          <div class="field"><label class="check"><input type="checkbox" name="is_revenda" value="1" ${Number(t.is_revenda) ? 'checked' : ''}> Atendimento de revenda</label>
            <div id="propRevenda" ${Number(t.is_revenda) ? '' : 'hidden'} style="margin-top:6px">${revendaQuestions(t)}
            <input name="end_client" maxlength="200" value="${esc(t.end_client || '')}" placeholder="Cliente final (opcional)"></div></div>
          <div class="field"><label>Categoria</label><select name="category">${categoryOpts(t.sector_id, t.category)}</select></div>
          <div class="field"><label>Subcategoria</label><select name="subcategory"></select></div>
          ${
            admin
              ? `<div class="field"><label>Responsável</label><select name="assignee_id">${userOpts(t.assignee_id, 'Sem responsável', t.sector_id)}</select></div>`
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
          <div style="margin-top:10px"><a href="#/tickets?p=todos&client=${t.client_id}" class="small">Ver todos os tickets do cliente →</a></div>
        </div>
        <div class="card pad">
          <h3>Acompanhamento</h3>
          ${t.followers.length ? t.followers.map((f) => `<div class="follower"><span>${esc(f.name)} ${f.trello_username ? `<span class="muted small">@${esc(f.trello_username)}</span>` : ''}</span>${admin ? `<button data-unfollow="${f.id}" title="Remover">×</button>` : ''}</div>`).join('') : '<div class="muted small">Ninguém acompanhando.</div>'}
          ${admin && notFollowing.length ? `<div style="display:flex;gap:6px;margin-top:10px"><select id="addFollower">${opts(notFollowing.map((u) => [u.id, u.name]), '', 'Adicionar pessoa…')}</select><button class="btn ghost sm" id="addFollowerBtn">Adicionar</button></div>` : ''}
          <div class="muted small" style="margin-top:8px">Quem tem usuário do Trello e já faz parte do quadro entra como membro do card.${admin ? '' : ' Só administradores podem incluir ou remover pessoas.'}</div>
        </div>
      </aside>
    </div>`;

  const reload = () => pageTicket(main, number).then(refreshCounts).catch(fail);
  const editDesc = $('#editDesc');
  if (editDesc)
    editDesc.onclick = () => {
      editDesc.hidden = true;
      const body = $('#descBody');
      body.outerHTML = `<form id="descForm"><div id="descEditEditor"></div>
        <div class="actions" style="margin-top:8px"><button type="button" class="btn ghost" id="descCancel">Cancelar</button><button class="btn" type="submit">Salvar descrição</button></div></form>`;
      const form = $('#descForm');
      const editor = RichText.editor($('#descEditEditor'), { markdown: t.description, label: 'Descrição do problema' });
      editor.focus();
      $('#descCancel').onclick = () => (editor.destroy(), reload());
      form.onsubmit = async (e) => {
        e.preventDefault();
        if (editor.isEmpty()) return toast('A descrição do problema não pode ficar vazia.', 'err');
        try {
          await busy($('button[type=submit]', form), () => api('PUT', `/api/tickets/${number}`, { description: editor.getMarkdown() }));
          editor.destroy();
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
    picker.appendTo(fd);
    try {
      await busy($('button[type=submit]', actForm), () => api('POST', `/api/tickets/${number}/actions`, fd));
      toast('Registro adicionado.');
      await reload();
      // o registro novo entra deslizando e fica destacado por um instante
      const acts = $$('.timeline > .card.act', main);
      const last = acts[acts.length - 1];
      if (last && motionOn()) {
        last.classList.add('new-in');
        last.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    } catch (err) {
      fail(err);
    }
  };
  const propForm = $('#propForm');
  const propSector = () => (admin ? propForm.sector_id.value : t.sector_id);
  const cats = bindCategorySelects(propForm, propSector, t.subcategory || '');
  if (admin)
    propForm.sector_id.onchange = () => {
      cats.sectorChanged();
      propForm.assignee_id.innerHTML = userOpts(propForm.assignee_id.value, 'Sem responsável', propSector());
    };
  const syncPropRevenda = () => {
    const on = propForm.is_revenda.checked;
    $('#propRevenda').hidden = !on;
    propForm.revenda_info.required = on;
    propForm.revenda_resolucao.required = on;
  };
  propForm.is_revenda.onchange = syncPropRevenda;
  syncPropRevenda();
  const shareBtn = $('#shareBtn');
  if (shareBtn) shareBtn.onclick = () => shareDialog(t, reload);
  propForm.onsubmit = async (e) => {
    e.preventDefault();
    const data = formData(e.target);
    data.is_revenda = propForm.is_revenda.checked ? '1' : '0'; // caixa desmarcada não entra no formulário
    if (admin && Number(data.sector_id) !== Number(t.sector_id)) {
      if (!confirm(`Transferir o ticket para o setor ${sectorName(data.sector_id)}? O card vai para o quadro do Trello desse setor.`)) return;
    }
    try {
      await busy($('#propForm button'), () => api('PUT', `/api/tickets/${number}`, data));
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
      <div class="actions"><input id="cFilter" placeholder="Filtrar…" style="width:220px">${S.me.role === 'admin' ? '<a class="btn ghost" href="#/clientes/importar">Importar planilha</a>' : ''}<button class="btn" id="addClient">+ Novo cliente</button></div></div>
    <div class="card">${
      S.clients.length
        ? `<div class="table-wrap"><table class="table"><thead><tr><th>Nome fantasia</th><th class="hide-sm">Razão social</th><th>CNPJ</th><th class="hide-sm">Contato</th><th>Tickets</th><th></th></tr></thead><tbody>
      ${S.clients
        .map(
          (c) => `<tr data-client="${c.id}" data-search="${esc((c.nome_fantasia + ' ' + (c.razao_social || '') + ' ' + (c.cnpj || '')).toLowerCase())}">
          <td><b>${esc(c.nome_fantasia)}</b></td><td class="hide-sm">${esc(c.razao_social || '—')}</td><td>${esc(c.cnpj || '—')}</td>
          <td class="hide-sm">${esc(c.contato || '')}${c.telefone ? ' · ' + esc(c.telefone) : ''}</td>
          <td><a href="#/tickets?p=todos&client=${c.id}">${c.total_tickets}</a></td>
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

// ---------- importação de clientes ----------
const IMPORT_FIELDS = [
  { key: 'nome_fantasia', label: 'Nome fantasia *', names: ['nome fantasia', 'fantasia', 'nome', 'cliente', 'nome do cliente', 'apelido'] },
  { key: 'razao_social', label: 'Razão social', names: ['razao social', 'razao', 'nome empresarial', 'empresa'] },
  { key: 'cnpj', label: 'CNPJ / CPF', names: ['cnpj', 'cpf', 'cnpj cpf', 'cpf cnpj', 'documento', 'doc', 'cnpj ou cpf'] },
  { key: 'contato', label: 'Contato (solicitante)', names: ['contato', 'responsavel', 'nome contato', 'nome do contato', 'pessoa de contato', 'solicitante'] },
  { key: 'telefone', label: 'Telefone', names: ['telefone', 'fone', 'celular', 'whatsapp', 'tel', 'telefone 1', 'telefone principal'] },
  { key: 'email', label: 'E-mail', names: ['email', 'e mail', 'mail', 'email principal'] },
  { key: 'observacoes', label: 'Observações', names: ['observacoes', 'observacao', 'obs', 'notas'] },
];
const headerKey = (s) => norm(s).replace(/[^a-z0-9]+/g, ' ').trim();

// Sugere a coluna da planilha para cada campo (nome exato primeiro, depois "contém").
function guessMapping(headers) {
  const keys = headers.map(headerKey);
  const used = new Set();
  const map = {};
  for (const pass of ['exact', 'contains']) {
    for (const f of IMPORT_FIELDS) {
      if (map[f.key] !== undefined) continue;
      const idx = keys.findIndex((k, i) => !used.has(i) && k && f.names.some((n) => (pass === 'exact' ? k === n : k.includes(n))));
      if (idx >= 0) {
        map[f.key] = idx;
        used.add(idx);
      }
    }
  }
  return map;
}

// CSV simples com aspas; detecta ";" ou "," (Excel brasileiro usa ";").
function parseCsv(text) {
  const first = text.split(/\r?\n/, 1)[0];
  const sep = (first.match(/;/g) || []).length >= (first.match(/,/g) || []).length ? ';' : ',';
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) row.push(cell), (cell = '');
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell), rows.push(row), (row = []), (cell = '');
    } else cell += ch;
  }
  if (cell || row.length) row.push(cell), rows.push(row);
  return rows;
}

function decodeText(buf) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(buf); // CSV salvo pelo Excel em português
  }
}

function loadSheetJs() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
    s.onload = () => resolve(window.XLSX);
    s.onerror = () => reject(new Error('Não foi possível carregar o leitor de Excel. Salve a planilha como CSV e tente de novo.'));
    document.head.append(s);
  });
}

async function readSpreadsheet(file) {
  const buf = await file.arrayBuffer();
  let rows;
  if (/\.(csv|txt)$/i.test(file.name)) rows = parseCsv(decodeText(buf));
  else {
    const XLSX = await loadSheetJs();
    const wb = XLSX.read(buf, { type: 'array' });
    rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '' });
  }
  rows = rows.map((r) => r.map((v) => (v === null || v === undefined ? '' : String(v).trim()))).filter((r) => r.some(Boolean));
  if (rows.length < 2) throw new Error('A planilha precisa ter uma linha de cabeçalho e ao menos um cliente.');
  return { headers: rows[0], data: rows.slice(1) };
}

function downloadTemplate() {
  const csv = '﻿' + 'Nome fantasia;Razão social;CNPJ;Contato;Telefone;E-mail;Observações\r\nPadaria Exemplo;Exemplo Alimentos LTDA;12.345.678/0001-90;Maria;(11) 99999-0000;contato@exemplo.com.br;Revenda X\r\n';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = 'modelo-importacao-clientes.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function pageImportClients(main) {
  setNav('clientes');
  if (S.me.role !== 'admin') return (main.innerHTML = '<div class="empty">Apenas administradores importam clientes.</div>');
  main.innerHTML = `
    <div class="head"><h1>Importar clientes</h1><a class="btn ghost" href="#/clientes">Voltar para clientes</a></div>
    <div class="steps">
      <div class="card pad">
        <h2>1. Escolha a planilha</h2>
        <p class="muted">Excel (.xlsx, .xls), OpenDocument (.ods) ou CSV. A primeira linha deve ter os nomes das colunas.
          A plataforma pega só o que precisa (nome fantasia, razão social, CNPJ/CPF, contato, telefone, e-mail, observações) e ignora o resto.</p>
        <div class="actions" style="justify-content:flex-start">
          <label class="btn" style="margin:0">Selecionar arquivo<input type="file" id="impFile" accept=".xlsx,.xls,.ods,.csv,.txt" hidden></label>
          <button class="btn ghost" type="button" id="impTemplate">Baixar planilha modelo</button>
          <span class="muted small" id="impName"></span>
        </div>
      </div>
      <div id="impStep2"></div>
    </div>`;
  $('#impTemplate').onclick = downloadTemplate;
  $('#impFile').onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    $('#impName').textContent = file.name;
    try {
      const sheet = await readSpreadsheet(file);
      renderImportMapping($('#impStep2'), sheet);
    } catch (err) {
      toast(err.message, 'err');
    }
  };
}

function renderImportMapping(box, { headers, data }) {
  const map = guessMapping(headers);
  const colOpts = (sel) => `<option value="">— não importar —</option>` + headers.map((h, i) => `<option value="${i}" ${sel === i ? 'selected' : ''}>${esc(h || `Coluna ${i + 1}`)}</option>`).join('');
  box.innerHTML = `
    <div class="card pad">
      <h2>2. Confira as colunas <span class="muted small">(${data.length} linhas encontradas)</span></h2>
      <p class="muted small">Reconhecemos as colunas automaticamente pelo nome. Ajuste se algo estiver errado.</p>
      <div class="row" id="impMap">${IMPORT_FIELDS.map((f) => `<div class="field"><label>${f.label}</label><select data-field="${f.key}">${colOpts(map[f.key])}</select></div>`).join('')}</div>
      <h3 style="margin:8px 0">Prévia (primeiras 8 linhas)</h3>
      <div class="table-wrap" id="impPreview"></div>
      <label class="check" style="margin:14px 0"><input type="checkbox" id="impUpdate" checked> Atualizar clientes já cadastrados (mesmo CNPJ, ou mesmo nome fantasia quando não há CNPJ). Campos vazios na planilha não apagam dados existentes.</label>
      <div class="actions" style="justify-content:flex-start"><button class="btn" id="impGo">Importar</button><span class="muted small" id="impProgress"></span></div>
      <div id="impResult"></div>
    </div>`;
  const current = () => Object.fromEntries($$('#impMap select').map((s) => [s.dataset.field, s.value === '' ? null : Number(s.value)]));
  const mapped = () => {
    const m = current();
    return data.map((r) => Object.fromEntries(IMPORT_FIELDS.map((f) => [f.key, m[f.key] === null ? '' : r[m[f.key]] || ''])));
  };
  const preview = () => {
    const rows = mapped().slice(0, 8);
    $('#impPreview').innerHTML = `<table class="table"><thead><tr>${IMPORT_FIELDS.map((f) => `<th>${esc(f.label.replace(' *', ''))}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((r) => `<tr>${IMPORT_FIELDS.map((f) => `<td>${esc(r[f.key])}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    const valid = mapped().filter((r) => r.nome_fantasia || r.razao_social).length;
    $('#impGo').textContent = `Importar ${valid} cliente(s)`;
    $('#impGo').disabled = !valid;
  };
  $$('#impMap select').forEach((s) => (s.onchange = preview));
  preview();

  $('#impGo').onclick = async (e) => {
    const rows = mapped();
    const total = { inserted: 0, updated: 0, unchanged: 0, skipped: 0, errors: [] };
    try {
      await busy(e.target, async () => {
        for (let i = 0; i < rows.length; i += 500) {
          $('#impProgress').textContent = `Enviando ${Math.min(i + 500, rows.length)} de ${rows.length}…`;
          const r = await api('POST', '/api/clients/import', { clientes: rows.slice(i, i + 500), atualizar: $('#impUpdate').checked });
          for (const k of ['inserted', 'updated', 'unchanged', 'skipped']) total[k] += r[k];
          total.errors.push(...r.errors.map((m) => m.replace(/Linha (\d+)/, (_, n) => `Linha ${Number(n) + i + 1}`)));
        }
      });
      $('#impProgress').textContent = '';
      await refreshRefs();
      $('#impResult').innerHTML = `<div class="card pad box-ok" style="margin-top:14px">
        <b>Importação concluída.</b> ${total.inserted} novo(s), ${total.updated} atualizado(s), ${total.unchanged} sem alteração, ${total.skipped} ignorado(s).
        ${total.errors.length ? `<ul class="small">${total.errors.slice(0, 20).map((m) => `<li>${esc(m)}</li>`).join('')}</ul>` : ''}
        <div style="margin-top:8px"><a href="#/clientes">Ver clientes →</a></div></div>`;
      toast('Clientes importados.');
    } catch (err) {
      $('#impProgress').textContent = '';
      fail(err);
    }
  };
}

// ---------- equipe ----------
const TEAM_OPTS = [['qualidade', 'Qualidade'], ['desenvolvimento', 'Desenvolvimento']];
const teamLabels = (teams) => TEAM_OPTS.filter(([k]) => String(teams || '').split(',').includes(k)).map(([, l]) => l);
function userDialog(u, after) {
  const editing = !!u;
  u = u || { role: 'agente', active: 1, sector_id: viewSector() || S.me.sector_id };
  dialog(
    `<h2>${editing ? 'Editar membro da equipe' : 'Novo membro da equipe'}</h2>
     <div class="field"><label>Nome *</label><input name="name" required value="${esc(u.name || '')}"></div>
     <div class="row">
       <div class="field"><label>Usuário (login) *</label><input name="username" required value="${esc(u.username || '')}" ${USERNAME_ATTRS} placeholder="ex.: joao.silva"></div>
       <div class="field"><label>E-mail *</label><input name="email" type="email" required value="${esc(u.email || '')}"></div>
     </div>
     <div class="row">
       <div class="field"><label>Setor *</label><select name="sector_id" required>${sectorOpts(u.sector_id)}</select></div>
       <div class="field"><label>Perfil</label><select name="role">${opts([['agente', 'Agente'], ['admin', 'Administrador']], u.role)}</select></div>
     </div>
     <p class="muted small" style="margin-top:-4px">Agentes veem só os tickets que abriram, de que são responsáveis ou que acompanham. Administradores veem todos (o setor é só o padrão ao entrar).</p>
     <div class="field"><label>Equipe de análise <span class="muted">(recebe por e-mail os tickets encaminhados)</span></label>
       <div style="display:flex;gap:18px;flex-wrap:wrap">${TEAM_OPTS.map(([k, l]) => `<label class="check"><input type="checkbox" name="teams" value="${k}" ${String(u.teams || '').split(',').includes(k) ? 'checked' : ''}> ${l}</label>`).join('')}</div>
       <div class="muted small" style="margin-top:4px">Quando um ticket for aberto ou movido para "Encaminhado p/ Qualidade" ou "p/ Desenvolvimento", quem estiver marcado entra no acompanhamento e recebe um e-mail.</div></div>
     <div class="row">
       <div class="field"><label>Usuário do Trello <span class="muted">(opcional)</span></label><input name="trello_username" value="${esc(u.trello_username || '')}" placeholder="deixe em branco se não usa o Trello"></div>
       <div class="field"><label>ID do técnico no LogMeIn Rescue <span class="muted">(opcional)</span></label><input name="logmein_tech_id" value="${esc(u.logmein_tech_id || '')}" maxlength="50" autocomplete="off" placeholder="ex.: 12345678"></div>
     </div>
     <p class="muted small" style="margin-top:-4px">Com o ID do LogMeIn, cada sessão que o técnico abrir no Rescue chega aqui como um ticket pré-pronto em <b>Sessões remotas</b>.
       O ID fica no Admin Center do Rescue, na guia <b>Organização</b>, ao selecionar o técnico.</p>
     <div class="field"><label>Nome no ConectDesk <span class="muted">(só se for diferente do nome acima)</span></label><input name="conectdesk_name" value="${esc(u.conectdesk_name || '')}" maxlength="120" autocomplete="off" placeholder="como aparece no cadastro de usuários do ConectDesk"></div>
     <p class="muted small" style="margin-top:-4px">O técnico do ConectDesk é reconhecido pelo <b>e-mail</b> (use o mesmo do cadastro no ConectDesk). Sem e-mail igual, vale o nome (sem diferenciar acentos e maiúsculas): se o nome lá for diferente do nome aqui, informe-o acima.</p>
     <div class="field"><label>${editing ? 'Nova senha (deixe em branco para manter)' : 'Senha inicial * (mín. 8)'}</label><input name="password" type="password" minlength="8" ${editing ? '' : 'required'} autocomplete="new-password"></div>
     ${editing ? `<label class="check" style="margin-bottom:14px"><input type="checkbox" name="active" value="1" ${u.active ? 'checked' : ''}> Ativo</label>` : ''}
     <p class="muted small">Usuário do Trello é opcional: o técnico usa a plataforma normalmente sem ele, e os cards já recebem a etiqueta "Técnico: nome".
       Se preenchido (nome após o @ no perfil do Trello) e a pessoa já fizer parte do quadro, ela também entra como membro dos cards que acompanha.
       Ninguém é convidado para o quadro automaticamente.</p>
     <div class="actions"><button type="button" class="btn ghost" data-close>Cancelar</button><button class="btn" type="submit">Salvar</button></div>`,
    async (data, form) => {
      data.teams = $$('[name=teams]:checked', form).map((i) => i.value); // pode ser das duas equipes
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
    <div class="card"><div class="table-wrap"><table class="table"><thead><tr><th>Nome</th><th>Usuário</th><th>E-mail</th><th>Setor</th><th>Perfil</th><th>Equipe de análise</th><th>Trello</th><th>LogMeIn</th><th>Situação</th><th></th></tr></thead><tbody>
    ${S.users
      .map(
        (u) => `<tr><td><b>${esc(u.name)}</b></td><td class="mono">${esc(u.username || '—')}</td><td>${esc(u.email)}</td><td>${esc(sectorName(u.sector_id))}</td><td>${u.role === 'admin' ? 'Administrador' : 'Agente'}</td>
        <td>${teamLabels(u.teams).map((l) => `<span class="tag" style="margin:0 4px 0 0">${l}</span>`).join('') || '<span class="muted">—</span>'}</td>
        <td>${u.trello_username ? '@' + esc(u.trello_username) : '<span class="muted">—</span>'}</td>
        <td class="mono">${u.logmein_tech_id ? esc(u.logmein_tech_id) : '<span class="muted">—</span>'}</td>
        <td>${u.active ? 'Ativo' : '<span class="muted">Inativo</span>'}</td>
        <td><button class="btn ghost sm" data-edit="${u.id}">Editar</button></td></tr>`
      )
      .join('')}
    </tbody></table></div></div>`;
  $('#addUser').onclick = () => userDialog(null, () => pageUsers(main));
  $$('[data-edit]').forEach((b) => (b.onclick = () => userDialog(S.users.find((u) => String(u.id) === b.dataset.edit), () => pageUsers(main))));
}

// ---------- relatórios (administração) ----------
const ymd = (d) => d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
function periodRange(preset) {
  const today = new Date();
  const t = ymd(today);
  const [y, m] = t.split('-').map(Number);
  const pad = (n) => String(n).padStart(2, '0');
  if (preset === 'hoje') return [t, t];
  if (preset === 'ontem') {
    const d = ymd(new Date(today - 86400000));
    return [d, d];
  }
  if (preset === '7d') return [ymd(new Date(today - 6 * 86400000)), t];
  if (preset === '30d') return [ymd(new Date(today - 29 * 86400000)), t];
  if (preset === 'mes') return [`${y}-${pad(m)}-01`, t];
  if (preset === 'mes_ant') {
    const py = m === 1 ? y - 1 : y;
    const pm = m === 1 ? 12 : m - 1;
    return [`${py}-${pad(pm)}-01`, `${py}-${pad(pm)}-${pad(new Date(py, pm, 0).getDate())}`];
  }
  return null;
}
const fmtHours = (h) => (h == null ? '—' : h < 24 ? `${h.toFixed(1).replace('.', ',')} h` : `${(h / 24).toFixed(1).replace('.', ',')} dias`);
const fmtDay = (k) => (k.length === 7 ? `${k.slice(5)}/${k.slice(0, 4)}` : `${k.slice(8)}/${k.slice(5, 7)}`);

// ---------- gráficos ----------
// Cores: série 1 (azul) e série 2 (laranja) validadas; uma série só usa o azul. Rótulos em tinta de texto.
const GRAN_TEXT = { hour: 'hora', day: 'dia', month: 'mês' };
const granOf = (r) => r.granularity || (r.byMonth ? 'month' : 'day');
const fmtKey = (k, g) => (g === 'hour' ? `${k.slice(11)}h` : g === 'month' ? `${k.slice(5)}/${k.slice(0, 4)}` : `${k.slice(8)}/${k.slice(5, 7)}`);
const fmtKeyLong = (k, g) =>
  g === 'hour'
    ? `${k.slice(11)}:00 – ${k.slice(11)}:59`
    : g === 'month'
      ? fmtKey(k, g)
      : new Date(k + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' });
const tipAttr = (html) => `data-tip="${esc(html)}"`;
const pctOf = (n, total) => (total ? Math.round((n / total) * 100) : 0);
const noData = (msg) => `<div class="muted small">${msg || 'Sem dados no período.'}</div>`;
function yScale(max) {
  const step = Math.max(1, Math.ceil(max / 4));
  return { step, yMax: step * 4 };
}
// Coluna com topo arredondado e base reta no eixo.
function colPath(x, w, top, base, cls) {
  const h = base - top;
  if (h <= 0) return '';
  const r = Math.min(4, w / 2, h);
  return `<path class="${cls}" d="M${x},${base} V${top + r} Q${x},${top} ${x + r},${top} H${x + w - r} Q${x + w},${top} ${x + w},${top + r} V${base} Z"/>`;
}
function gridLines(W, pad, y, step) {
  let svg = '';
  for (let i = 0; i <= 4; i++) {
    const v = step * i;
    svg += `<line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${pad.l - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  }
  return svg;
}
const chartWrap = (svg, W, H, label) =>
  `<div class="chart-wrap"><svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="${esc(label)}">${svg}</svg><div class="tip" hidden></div></div>`;

// Tooltip: qualquer elemento com data-tip dentro de .chart-wrap.
function bindTips(root) {
  $$('.chart-wrap', root).forEach((wrap) => {
    const tip = $('.tip', wrap);
    $$('[data-tip]', wrap).forEach((el) => {
      el.addEventListener('mousemove', (e) => {
        tip.innerHTML = el.dataset.tip;
        tip.hidden = false;
        const box = wrap.getBoundingClientRect();
        const x = e.clientX - box.left;
        tip.style.left = `${Math.max(4, Math.min(x + 12, box.width - tip.offsetWidth - 4))}px`;
        tip.style.top = `${e.clientY - box.top - tip.offsetHeight - 10}px`;
      });
      el.addEventListener('mouseleave', () => (tip.hidden = true));
    });
  });
}

// --- uma série (status, tempo parado, categoria, canal, clientes) ---
function barsView(rows, empty) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  const total = rows.reduce((s, r) => s + r.n, 0);
  if (!rows.length || !total) return noData(empty);
  return `<table class="bar-table"><tbody>${rows
    .map(
      (r) => `<tr><td class="bt-name">${r.href ? `<a href="${r.href}">${esc(r.name)}</a>` : esc(r.name)}</td>
      <td class="bt-bar"><span style="width:${Math.max(2, (r.n / max) * 100)}%" title="${esc(r.name)}: ${r.n}"></span></td>
      <td class="bt-n">${r.n}</td><td class="bt-pct muted">${pctOf(r.n, total)}%</td></tr>`
    )
    .join('')}</tbody></table>`;
}
function colsView(rows, empty, label, size) {
  const total = rows.reduce((s, r) => s + r.n, 0);
  if (!rows.length || !total) return noData(empty);
  const W = size === 'full' ? 920 : 520;
  const H = 250;
  const pad = { l: 32, r: 8, t: 18, b: 74 };
  const { step, yMax } = yScale(Math.max(...rows.map((r) => r.n)));
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const base = pad.t + ih;
  const gw = iw / rows.length;
  const bw = Math.max(4, Math.min(30, gw - 10));
  const y = (v) => pad.t + ih - (v / yMax) * ih;
  let svg = gridLines(W, pad, y, step);
  rows.forEach((r, i) => {
    const cx = pad.l + i * gw + gw / 2;
    const short = r.name.length > 16 ? r.name.slice(0, 15) + '…' : r.name;
    const g = `<g class="hov-g" ${tipAttr(`<b>${esc(r.name)}</b><div>${r.n} · ${pctOf(r.n, total)}%</div>`)}>
      <rect class="hit" x="${pad.l + i * gw}" y="${pad.t}" width="${gw}" height="${ih}"/>
      ${colPath(cx - bw / 2, bw, y(r.n), base, 's1')}
      ${rows.length <= 8 && r.n ? `<text class="val" x="${cx}" y="${y(r.n) - 5}" text-anchor="middle">${r.n}</text>` : ''}</g>`;
    svg += r.href ? `<a href="${r.href}">${g}</a>` : g;
    svg += `<text class="axis" text-anchor="end" transform="translate(${cx + 4},${base + 12}) rotate(-35)">${esc(short)}</text>`;
  });
  svg += `<line class="base" x1="${pad.l}" x2="${W - pad.r}" y1="${base}" y2="${base}"/>`;
  return chartWrap(svg, W, H, label);
}
function tableView(rows, empty, head = 'Item') {
  const total = rows.reduce((s, r) => s + r.n, 0);
  if (!rows.length || !total) return noData(empty);
  return `<div class="table-wrap tbl-scroll"><table class="table"><thead><tr><th>${esc(head)}</th><th class="num">Qtd.</th><th class="num">%</th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${r.href ? `<a href="${r.href}">${esc(r.name)}</a>` : esc(r.name)}</td><td class="num">${r.n}</td><td class="num muted">${pctOf(r.n, total)}%</td></tr>`).join('')}
    <tr class="total"><td>Total</td><td class="num">${total}</td><td class="num"></td></tr></tbody></table></div>`;
}
const SINGLE_VIEWS = [['barras', 'Barras'], ['colunas', 'Colunas'], ['tabela', 'Tabela']];
function singleWidget(title, rowsOf, opts = {}) {
  return {
    title,
    views: SINGLE_VIEWS,
    render: (r, ctx, view, size) => {
      const rows = rowsOf(r);
      if (view === 'colunas') return colsView(rows, opts.empty, title, size);
      if (view === 'tabela') return tableView(rows, opts.empty, opts.head);
      return barsView(rows, opts.empty);
    },
  };
}

// --- abertos × concluídos no tempo (2 séries) ---
function seriesView(r, view, size) {
  const series = r.series;
  const half = size === 'half';
  const g = granOf(r);
  if (view === 'tabela')
    return `<div class="table-wrap tbl-scroll"><table class="table"><thead><tr><th>${g === 'hour' ? 'Hora' : g === 'month' ? 'Mês' : 'Dia'}</th><th class="num">Abertos</th><th class="num">Concluídos</th></tr></thead><tbody>
      ${series.map((s) => `<tr><td>${esc(fmtKeyLong(s.key, g))}</td><td class="num">${s.opened}</td><td class="num">${s.closed}</td></tr>`).join('')}
      <tr class="total"><td>Total</td><td class="num">${series.reduce((a, s) => a + s.opened, 0)}</td><td class="num">${series.reduce((a, s) => a + s.closed, 0)}</td></tr></tbody></table></div>`;
  // Na meia largura o desenho é mais estreito para o texto não encolher.
  const W = half ? 520 : 920;
  const H = 240;
  const pad = { l: 36, r: 8, t: 12, b: 28 };
  const { step, yMax } = yScale(Math.max(1, ...series.flatMap((s) => [s.opened, s.closed])));
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const base = pad.t + ih;
  const gw = iw / series.length;
  const bw = Math.max(2, Math.min(18, (gw - 6) / 2));
  const y = (v) => pad.t + ih - (v / yMax) * ih;
  const labelEvery = Math.ceil(series.length / (half ? 8 : 15));
  const cx = (i) => pad.l + i * gw + gw / 2;
  let svg = gridLines(W, pad, y, step);
  if (view === 'linhas') {
    const line = (k, cls) => `<polyline class="ln ${cls}" points="${series.map((s, i) => `${cx(i)},${y(s[k])}`).join(' ')}"/>`;
    svg += line('opened', 's1') + line('closed', 's2');
  }
  series.forEach((s, i) => {
    const tip = `<b>${esc(fmtKeyLong(s.key, g))}</b><div><i class="sw s1"></i>Abertos <b>${s.opened}</b></div><div><i class="sw s2"></i>Concluídos <b>${s.closed}</b></div>`;
    let marks;
    if (view === 'linhas')
      marks = `<line class="xh hov" x1="${cx(i)}" x2="${cx(i)}" y1="${pad.t}" y2="${base}"/>
        <circle class="dot s1 hov" cx="${cx(i)}" cy="${y(s.opened)}" r="4"/><circle class="dot s2 hov" cx="${cx(i)}" cy="${y(s.closed)}" r="4"/>`;
    else {
      const x0 = pad.l + i * gw + (gw - (bw * 2 + 2)) / 2;
      marks = colPath(x0, bw, y(s.opened), base, 's1') + colPath(x0 + bw + 2, bw, y(s.closed), base, 's2');
    }
    svg += `<g class="hov-g" ${tipAttr(tip)}><rect class="hit" x="${pad.l + i * gw}" y="${pad.t}" width="${gw}" height="${ih}"/>${marks}</g>`;
    if (i % labelEvery === 0) svg += `<text class="axis" x="${cx(i)}" y="${H - 8}" text-anchor="middle">${fmtKey(s.key, g)}</text>`;
  });
  svg += `<line class="base" x1="${pad.l}" x2="${W - pad.r}" y1="${base}" y2="${base}"/>`;
  return chartWrap(svg, W, H, `Tickets abertos e concluídos por ${GRAN_TEXT[g]}`);
}
const seriesLegend = (r) => {
  const sum = (k) => r.series.reduce((a, s) => a + s[k], 0);
  return `<div class="legend"><span><i class="sw s1"></i>Abertos <b>${sum('opened')}</b></span><span><i class="sw s2"></i>Concluídos <b>${sum('closed')}</b></span></div>`;
};

// --- por técnico ---
function techView(r, view) {
  if (!r.byTech.length) return noData();
  if (view === 'barras') {
    const max = Math.max(1, ...r.byTech.flatMap((x) => [x.opened, x.closed]));
    const w = (n) => (n ? Math.max(2, (n / max) * 100) : 0);
    return `<table class="bar-table tech-bars"><tbody>${r.byTech
      .map(
        (x) => `<tr><td class="bt-name"><b>${esc(x.name)}</b><div class="muted small">${x.openNow} em aberto · ${fmtHours(x.avgHours)}</div></td>
        <td class="bt-bar"><span class="s1" style="width:${w(x.opened)}%" title="Abertos: ${x.opened}"></span><span class="s2" style="width:${w(x.closed)}%" title="Concluídos: ${x.closed}"></span></td>
        <td class="bt-n"><div>${x.opened}</div><div>${x.closed}</div></td></tr>`
      )
      .join('')}</tbody></table>`;
  }
  return `<div class="table-wrap"><table class="table"><thead><tr><th>Técnico</th><th class="num">Abertos no período</th><th class="num">Concluídos no período</th><th class="num">Em aberto agora</th><th class="num">Tempo médio de resolução</th></tr></thead><tbody>
    ${r.byTech
      .map((x) => `<tr><td><b>${esc(x.name)}</b></td><td class="num">${x.opened}</td><td class="num">${x.closed}</td><td class="num">${x.openNow}</td><td class="num">${fmtHours(x.avgHours)}</td></tr>`)
      .join('')}</tbody></table></div>`;
}

// --- técnico × status: colunas em aberto = agora; colunas de conclusão = concluídos no período ---
// No mapa de calor a intensidade (um tom só) segue a quantidade; aberto e concluído têm escalas próprias.
function matrixView(r, ctx, view) {
  if (!r.matrix.length) return noData('Sem dados.');
  const open = S.meta.statuses.filter((s) => !s.closed);
  const closed = S.meta.statuses.filter((s) => s.closed);
  const heat = view === 'calor';
  const maxOpen = Math.max(1, ...r.matrix.flatMap((row) => open.map((s) => row.counts[s.key] || 0)));
  const maxClosed = Math.max(1, ...r.matrix.flatMap((row) => closed.map((s) => row.counts[s.key] || 0)));
  const cell = (row, s) => {
    const n = row.counts[s.key] || 0;
    let style = '';
    if (heat && n) {
      const p = Math.round(12 + 78 * (n / (s.closed ? maxClosed : maxOpen)));
      style = ` style="background:color-mix(in srgb, var(--brand) ${p}%, transparent)${p > 55 ? ';color:#fff' : ''}"`;
    }
    if (!n) return `<td class="num${heat ? ' heat' : ''}"><span class="muted">0</span></td>`;
    const href = s.closed ? null : `#/tickets?p=todos&assignee=${row.id ?? 'none'}&status=${s.key}`;
    return `<td class="num${heat ? ' heat' : ''}"${style}>${href ? `<a href="${href}"><b>${n}</b></a>` : `<b>${n}</b>`}</td>`;
  };
  const head = (s) => `<th class="num"><span class="prio" style="--c:${s.color}">${esc(s.label)}</span></th>`;
  return `<div class="table-wrap"><table class="table matrix${heat ? ' heatmap' : ''}"><thead><tr><th>Técnico</th>${open.map(head).join('')}<th class="num">Total em aberto</th>${closed.map(head).join('')}</tr></thead><tbody>
    ${r.matrix
      .map((row) => {
        const total = open.reduce((n, s) => n + (row.counts[s.key] || 0), 0);
        return `<tr><td><b>${esc(row.name)}</b></td>${open.map((s) => cell(row, s)).join('')}
          <td class="num sep-col">${total ? `<a href="#/tickets?p=todos&assignee=${row.id ?? 'none'}&open=1"><b>${total}</b></a>` : '<span class="muted">0</span>'}</td>
          ${closed.map((s) => cell(row, s)).join('')}</tr>`;
      })
      .join('')}</tbody></table></div>
    <div class="muted small" style="margin-top:6px">Status em aberto: situação atual. ${closed.map((s) => esc(s.label)).join(' e ')}: concluídos em ${esc(ctx.period || 'período')}.</div>`;
}
const heatLegend = (r, view) =>
  view === 'calor'
    ? `<div class="legend heat-legend">Menos ${[12, 31, 51, 70, 90].map((p) => `<i class="sw" style="background:color-mix(in srgb, var(--brand) ${p}%, transparent)"></i>`).join('')} Mais</div>`
    : '';

// ---------- dashboards (widgets) do Painel e dos Relatórios ----------
// Cada widget recebe o relatório (/api/reports), um contexto e o formato escolhido;
// quais aparecem, em que ordem e em que formato é escolhido por usuário.
const WIDGETS = {
  serie: {
    label: 'Abertos × concluídos no tempo',
    title: (r) => `Abertos × concluídos por ${GRAN_TEXT[granOf(r)]}`,
    wide: true,
    views: [['colunas', 'Colunas'], ['linhas', 'Linhas'], ['tabela', 'Tabela']],
    legend: (r, view) => (view === 'tabela' ? '' : seriesLegend(r)),
    render: (r, ctx, view, size) => seriesView(r, view, size),
  },
  matriz: {
    title: 'Tickets por técnico × status',
    wide: true,
    views: [['tabela', 'Tabela'], ['calor', 'Mapa de calor']],
    legend: heatLegend,
    render: matrixView,
  },
  tecnico: {
    title: 'Desempenho por técnico',
    wide: true,
    views: [['tabela', 'Tabela'], ['barras', 'Barras']],
    legend: (r, view) => (view === 'barras' ? '<div class="legend"><span><i class="sw s1"></i>Abertos</span><span><i class="sw s2"></i>Concluídos</span></div>' : ''),
    render: (r, ctx, view) => techView(r, view),
  },
  status: singleWidget('Em aberto agora, por status', (r) => r.statusNow.map((s) => ({ name: statusOf(s.key).label, n: s.n, href: `#/tickets?p=todos&status=${s.key}` })), {
    empty: 'Nenhum ticket em aberto.',
    head: 'Status',
  }),
  aging: singleWidget('Em aberto: tempo sem movimentação', (r) => r.aging.map((a) => ({ name: a.label, n: a.n, href: a.minDays ? `#/encerramento?days=${a.minDays}` : null })), {
    empty: 'Nenhum ticket em aberto.',
    head: 'Sem movimentação',
  }),
  categoria: singleWidget('Abertos por categoria › subcategoria', (r) => r.byCategory, { head: 'Categoria' }),
  canal: singleWidget('Abertos por canal', (r) => r.byChannel, { head: 'Canal' }),
  clientes: singleWidget('Clientes com mais tickets abertos', (r) => r.byClient, { head: 'Cliente' }),
  recentes: {
    title: 'Em aberto — atualizados recentemente',
    wide: true,
    render: (r, ctx, view, size) =>
      size === 'half'
        ? `<div class="rec-box">${ticketTable((ctx.recent || []).slice(0, 15), { compact: true })}</div><div class="small" style="margin-top:8px"><a href="#/tickets?p=todos&open=1">Ver todos em aberto →</a></div>`
        : ticketTable((ctx.recent || []).slice(0, 15)),
  },
};
const DEFAULT_WIDGETS = {
  painel: ['serie', 'recentes', 'status', 'aging'],
  relatorios: ['serie', 'tecnico', 'matriz', 'status', 'aging', 'categoria', 'canal', 'clientes'],
};
// Largura padrão: no Painel o gráfico no tempo e a lista de recentes ficam lado a lado.
const DEFAULT_SIZES = { painel: { serie: 'half', recentes: 'half' }, relatorios: {} };
function sizeOf(id, ctx) {
  if (ctx.fixed) return WIDGETS[id].wide ? 'full' : 'half';
  const s = ctx.sizes && ctx.sizes[id];
  if (s === 'full' || s === 'half') return s;
  return DEFAULT_SIZES[ctx.page]?.[id] || (WIDGETS[id].wide ? 'full' : 'half');
}
// "Atualizados recentemente" só faz sentido no Painel (lista ao vivo, sem período).
const widgetsFor = (page) => Object.keys(WIDGETS).filter((id) => page === 'painel' || id !== 'recentes');
const widgetLabel = (id) => WIDGETS[id].label || WIDGETS[id].title;
function viewOf(id, views) {
  const w = WIDGETS[id];
  if (!w.views) return null;
  const v = views && views[id];
  return w.views.some(([k]) => k === v) ? v : w.views[0][0];
}

async function loadWidgetPrefs(page) {
  try {
    const { widgets, views, sizes } = await api('GET', `/api/prefs/${page}`);
    return { widgets: Array.isArray(widgets) ? widgets.filter((w) => widgetsFor(page).includes(w)) : DEFAULT_WIDGETS[page], views: views || {}, sizes: sizes || {} };
  } catch {
    return { widgets: DEFAULT_WIDGETS[page], views: {}, sizes: {} };
  }
}

const SIZE_OPTS = [['full', 'Tela inteira'], ['half', 'Meia tela']];
function widgetHtml(id, report, ctx) {
  const w = WIDGETS[id];
  const view = viewOf(id, ctx.views);
  const size = sizeOf(id, ctx);
  const title = typeof w.title === 'function' ? w.title(report) : w.title;
  const seg =
    w.views && w.views.length > 1
      ? `<div class="seg no-print" role="group" aria-label="Formato do gráfico">${w.views
          .map(([k, l]) => `<button type="button" data-view="${k}" aria-pressed="${k === view}"${k === view ? ' class="on"' : ''}>${l}</button>`)
          .join('')}</div>`
      : '';
  const sizeBtn = ctx.fixed
    ? ''
    : `<button type="button" class="icon-btn sm no-print w-size" data-size="${size === 'half' ? 'full' : 'half'}"
    title="${size === 'half' ? 'Ocupar a tela inteira' : 'Ocupar meia tela'}" aria-label="${size === 'half' ? 'Ocupar a tela inteira' : 'Ocupar meia tela'}">${ic(size === 'half' ? 'widen' : 'narrow')}</button>`;
  return `<div class="card pad rep-card${size === 'full' ? ' rep-wide' : ''}" data-wid="${id}">
    <div class="chart-head"><h2>${esc(title)}</h2><div class="w-tools">${w.legend ? w.legend(report, view) : ''}${seg}${sizeBtn}</div></div>
    ${w.render(report, ctx, view, size)}</div>`;
}

function renderWidgets(box, ids, report, ctx) {
  box.innerHTML = ids.length
    ? ids.map((id) => widgetHtml(id, report, ctx)).join('')
    : '<div class="card pad rep-wide muted">Nenhum dashboard selecionado. Use "Personalizar" para escolher.</div>';
  bindWidgets(box, report, ctx);
}

// Troca de formato ou de largura direto no card: redesenha só ele e salva a escolha.
function bindWidgets(root, report, ctx) {
  bindTips(root);
  const change = async (b, kind, value, focusSel) => {
    const card = b.closest('[data-wid]');
    const id = card.dataset.wid;
    ctx[kind] = { ...ctx[kind], [id]: value };
    const tmp = document.createElement('div');
    tmp.innerHTML = widgetHtml(id, report, ctx);
    const fresh = tmp.firstElementChild;
    card.replaceWith(fresh);
    bindWidgets(fresh, report, ctx);
    const f = $(focusSel, fresh);
    if (f) f.focus();
    try {
      await api('PUT', `/api/prefs/${ctx.page}`, { [kind]: ctx[kind] });
    } catch (err) {
      fail(err);
    }
  };
  $$('[data-view]', root).forEach((b) => (b.onclick = () => change(b, 'views', b.dataset.view, `[data-view="${b.dataset.view}"]`)));
  $$('[data-size]', root).forEach((b) => (b.onclick = () => change(b, 'sizes', b.dataset.size, '[data-size]')));
}

// Escolha, ordem, formato e largura dos dashboards (salvo no servidor, por usuário).
function customizeWidgets(page, prefs, after) {
  const all = widgetsFor(page);
  const current = prefs.widgets;
  const views = { ...prefs.views };
  const sizes = {};
  for (const id of all) sizes[id] = sizeOf(id, { page, sizes: prefs.sizes });
  let order = [...current, ...all.filter((id) => !current.includes(id))];
  const on = new Set(current);
  const draw = (form) => {
    $('#wList', form).innerHTML = order
      .map((id, i) => {
        const w = WIDGETS[id];
        const pick =
          w.views && w.views.length > 1
            ? `<select data-v="${id}" aria-label="Formato de ${esc(widgetLabel(id))}">${opts(w.views, viewOf(id, views))}</select>`
            : '';
        const width = `<select data-s="${id}" aria-label="Largura de ${esc(widgetLabel(id))}">${opts(SIZE_OPTS, sizes[id])}</select>`;
        return `<div class="cat-row"><label class="check"><input type="checkbox" data-w="${id}" ${on.has(id) ? 'checked' : ''}> ${esc(widgetLabel(id))}</label>
        <span class="cat-tools">${pick}${width}<button type="button" data-up="${i}" ${i === 0 ? 'disabled' : ''} title="Subir">↑</button><button type="button" data-down="${i}" ${i === order.length - 1 ? 'disabled' : ''} title="Descer">↓</button></span></div>`;
      })
      .join('');
    $$('[data-w]', form).forEach((c) => (c.onchange = () => (c.checked ? on.add(c.dataset.w) : on.delete(c.dataset.w))));
    $$('[data-v]', form).forEach((s) => (s.onchange = () => (views[s.dataset.v] = s.value)));
    $$('[data-s]', form).forEach((s) => (s.onchange = () => (sizes[s.dataset.s] = s.value)));
    const swap = (i, j) => (([order[i], order[j]] = [order[j], order[i]]), draw(form));
    $$('[data-up]', form).forEach((b) => (b.onclick = () => swap(+b.dataset.up, +b.dataset.up - 1)));
    $$('[data-down]', form).forEach((b) => (b.onclick = () => swap(+b.dataset.down, +b.dataset.down + 1)));
  };
  const form = dialog(
    `<h2>Personalizar ${page === 'painel' ? 'o Painel' : 'os Relatórios'}</h2>
     <p class="muted small" style="margin-top:-6px">Marque os dashboards que quer ver, escolha o formato e a largura e ajuste a ordem.
       Dois dashboards de meia tela seguidos ficam lado a lado. Vale só para você; formato e largura também podem ser trocados direto no card.</p>
     <div id="wList" class="w-list"></div>
     <div class="actions" style="margin-top:14px;justify-content:space-between">
       <button type="button" class="btn ghost" id="wReset">Restaurar padrão</button>
       <span><button type="button" class="btn ghost" data-close>Cancelar</button> <button class="btn" type="submit">Salvar</button></span></div>`,
    async () => {
      await api('PUT', `/api/prefs/${page}`, { widgets: order.filter((id) => on.has(id)), views, sizes });
      toast('Dashboards atualizados.');
      after();
    }
  );
  draw(form);
  $('#wReset', form).onclick = async () => {
    await api('PUT', `/api/prefs/${page}`, { widgets: null });
    $('#dlg').close();
    toast('Padrão restaurado.');
    after();
  };
}

// ---------- relatórios da gestão (7 abas) ----------
// Números do suporte sem os atendimentos de revenda (filtro "Atendimentos de revenda": separar/incluir).
// Tempo real de atendimento vem do LogMeIn: espera na fila e duração da sessão ativa ficam separadas,
// porque a espera infla a média; desistências vêm da API de relatórios do Rescue.
const REP_TABS = [
  ['visao', 'Visão geral'],
  ['clientes', 'Clientes'],
  ['tecnicos', 'Técnicos'],
  ['pico', 'Horários de pico'],
  ['bugs', 'Bugs (Qualidade/DEV)'],
  ['tempo', 'Tempo de atendimento'],
  ['revendas', 'Revendas'],
];
const WEEKDAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const nf = (v, d = 0) => (v == null || Number.isNaN(v) ? '—' : Number(v).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d }));
const pctTxt = (v, d = 0) => (v == null ? '—' : `${nf(v * 100, d)}%`);
// segundos → "45 s", "12 min", "1 h 05 min"
function fmtDur(sec) {
  if (sec == null || Number.isNaN(sec)) return '—';
  sec = Math.round(sec);
  if (sec < 60) return `${sec} s`;
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}
const fmtHrs = (h) => (h == null ? '—' : `${nf(h, h < 10 ? 1 : 0)} h`);
const kpiBox = (label, value, sub = '', cls = '') => `<div class="card kpi ${cls}"><div class="l">${label}</div><div class="n">${value}</div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>`;
const insight = (html) => `<div class="insight"><span class="ic">i</span><div>${html}</div></div>`;
const repCard = (title, body, wide, note) => `<div class="card pad rep-card${wide ? ' rep-wide' : ''}"><h2>${title}</h2>${body}${note ? `<div class="note">${note}</div>` : ''}</div>`;
const tableHtml = (head, rows, empty = 'Sem dados no período.') =>
  rows.length
    ? `<div class="table-wrap tbl-scroll"><table class="table compact-rep"><thead><tr>${head.map(([h, num]) => `<th${num ? ' class="num"' : ''}>${h}</th>`).join('')}</tr></thead>
        <tbody>${rows.map((r) => `<tr${r.attrs || ''}>${r.cells.map((c, i) => `<td${head[i][1] ? ' class="num"' : ''}>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
    : noData(empty);
// mapa de calor dia da semana × hora (um tom só; intensidade = quantidade)
function heatView(grid, { perDay, weekdayCount, unit = 'sessões' }) {
  const val = (d, h) => (perDay ? (weekdayCount[d] ? grid[d][h] / weekdayCount[d] : 0) : grid[d][h]);
  const max = Math.max(0.0001, ...grid.flatMap((row, d) => row.map((_, h) => val(d, h))));
  const hours = Array.from({ length: 24 }, (_, h) => h).filter((h) => grid.some((row, d) => val(d, h) > 0) || (h >= 7 && h <= 19));
  if (!grid.some((row) => row.some((n) => n))) return noData();
  const order = [1, 2, 3, 4, 5, 6, 0];
  return `<div class="table-wrap"><table class="hm"><thead><tr><th></th>${hours.map((h) => `<th>${h}h</th>`).join('')}</tr></thead><tbody>
    ${order
      .map(
        (d) => `<tr><th>${WEEKDAYS[d]}</th>${hours
          .map((h) => {
            const v = val(d, h);
            const p = v ? Math.round(10 + 80 * (v / max)) : 0;
            const txt = v ? (perDay ? nf(v, v < 10 ? 1 : 0) : v) : '';
            return `<td style="${p ? `background:color-mix(in srgb, var(--brand) ${p}%, var(--soft))${p > 50 ? ';color:#fff' : ''}` : 'background:var(--soft)'}" title="${WEEKDAYS[d]} ${h}h: ${txt || 0} ${unit}${perDay ? ' por dia' : ''}">${txt}</td>`;
          })
          .join('')}</tr>`
      )
      .join('')}</tbody></table></div>`;
}
// colunas por hora (0–23h), com rótulo opcional por valor
const hourCols = (values, label = '') =>
  colsView(values.map((n, h) => ({ name: `${h}h`, n: n || 0 })).filter((r, h) => r.n || (h >= 7 && h <= 19)), 'Sem dados no período.', label);
function csvDownload(name, head, rows) {
  const esc2 = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = [head, ...rows].map((r) => r.map(esc2).join(';')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const durMin = (s) => (s == null ? '' : (s / 60).toFixed(1).replace('.', ','));
const dec = (v, d = 1) => (v == null ? '' : Number(v).toFixed(d).replace('.', ','));

async function pageReports(main, params) {
  setNav('relatorios');
  if (!isAdmin()) return (main.innerHTML = '<div class="empty">Apenas administradores.</div>');
  const preset = params.get('p') || (params.get('from') ? 'custom' : '30d');
  const [from, to] = preset === 'custom' ? [params.get('from') || ymd(new Date()), params.get('to') || ymd(new Date())] : periodRange(preset);
  const tab = REP_TABS.some(([k]) => k === params.get('tab')) ? params.get('tab') : 'visao';
  const f = { assignee: params.get('assignee') || '', module: params.get('module') || '', channel: params.get('channel') || '', revenda: params.get('revenda') === 'incluir' ? 'incluir' : 'separar', origem: ['logmein', 'conectdesk'].includes(params.get('origem')) ? params.get('origem') : '' };
  const q = withSector(new URLSearchParams({ from, to, ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)) }));
  const r = await api('GET', '/api/reports/gestao?' + q);
  const sectorLabel = viewSector() ? sectorName(viewSector()) : 'Todos os setores';
  const periodLabel = `${fmtDay(from)}/${from.slice(0, 4)} a ${fmtDay(to)}/${to.slice(0, 4)}`;
  const modules = [...new Set((viewSector() ? categoriesOf(viewSector()) : S.catalog.categories).map((c) => c.name))].sort((a, b) => a.localeCompare(b));
  const filterTxt = [
    sectorLabel,
    f.assignee && (S.users.find((u) => String(u.id) === f.assignee) || {}).name,
    f.module && `módulo ${f.module}`,
    f.channel && `canal ${f.channel}`,
    f.revenda === 'incluir' ? 'revenda incluída no suporte' : 'revenda separada',
    f.origem && `sessões ${f.origem === 'conectdesk' ? 'ConectDesk' : 'LogMeIn'}`,
  ]
    .filter(Boolean)
    .join(' · ');
  main.innerHTML = `
    <div class="print-head print-only"><img src="/logo-acs.png" alt="ACS"><div><h1>Relatório de atendimentos — ${esc(REP_TABS.find(([k]) => k === tab)[1])}</h1>
      <div class="bar"></div><div class="muted small">Período ${periodLabel} · ${esc(filterTxt)} · gerado em ${fmt(new Date().toISOString())}</div></div></div>
    <div class="head no-print"><h1>Relatórios <span class="muted small">· gestão do suporte · ${esc(sectorLabel)}</span></h1>
      <div class="actions"><button class="btn ghost" id="repCsv">Exportar CSV desta aba</button><button class="btn ghost" id="repPdf">📄 Relatório em PDF (padrão ACS)</button>
        <a class="btn ghost" href="/api/export.csv?${withSector(new URLSearchParams({ from, to }))}">Tickets do período (CSV)</a></div></div>
    <form class="card pad rep-filters no-print" id="repForm">
      <div class="field"><label>Período</label><select name="p">${opts(
        [['hoje', 'Hoje'], ['7d', 'Últimos 7 dias'], ['30d', 'Últimos 30 dias'], ['mes', 'Este mês'], ['mes_ant', 'Mês passado'], ['custom', 'Personalizado']],
        preset
      )}</select></div>
      <div class="field"><label>De</label><input type="date" name="from" value="${from}"></div>
      <div class="field"><label>Até</label><input type="date" name="to" value="${to}"></div>
      <div class="field"><label>Técnico</label><select name="assignee"><option value="">Todos</option>${opts(sectorUsers(viewSector()).map((u) => [u.id, u.name]), f.assignee)}</select></div>
      <div class="field"><label>Módulo do sistema</label><select name="module"><option value="">Todos</option>${opts(modules.map((n) => [n, n]), f.module)}</select></div>
      <div class="field"><label>Canal</label><select name="channel"><option value="">Todos</option>${opts(S.catalog.channels.map((c) => [c.name, c.name]), f.channel)}</select></div>
      <div class="field"><label>Atendimentos de revenda</label><select name="revenda">${opts([['separar', 'Separados (aba Revendas)'], ['incluir', 'Incluir no suporte']], f.revenda)}</select></div>
      <div class="field"><label>Origem das sessões</label><select name="origem">${opts([['', 'Todas'], ['logmein', 'LogMeIn'], ['conectdesk', 'ConectDesk']], f.origem)}</select></div>
      <div class="field"><label>&nbsp;</label><button class="btn" type="submit">Atualizar</button></div>
    </form>
    <div class="rtabs no-print" role="tablist">${REP_TABS.map(([k, l]) => `<button type="button" role="tab" data-tab="${k}" class="${k === tab ? 'on' : ''}" aria-selected="${k === tab}">${l}${k === 'bugs' && r.bugs.qa + r.bugs.dev ? `<span class="n">${r.bugs.qa + r.bugs.dev}</span>` : ''}${k === 'revendas' && r.revendas.tickets ? `<span class="n">${r.revendas.tickets}</span>` : ''}</button>`).join('')}</div>
    <div id="repTab"></div>`;

  const form = $('#repForm');
  form.p.onchange = () => {
    const range = periodRange(form.p.value);
    if (range) [form.from.value, form.to.value] = range;
  };
  form.from.onchange = form.to.onchange = () => (form.p.value = 'custom');
  const go = (overrides = {}) => {
    const p = new URLSearchParams();
    if (form.p.value === 'custom') p.set('from', form.from.value), p.set('to', form.to.value);
    else p.set('p', form.p.value);
    for (const k of ['assignee', 'module', 'channel', 'origem']) if (form[k].value) p.set(k, form[k].value);
    if (form.revenda.value === 'incluir') p.set('revenda', 'incluir');
    p.set('tab', overrides.tab || tab);
    location.hash = '#/relatorios?' + p;
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    go();
  };
  $$('.rtabs button').forEach((b) => (b.onclick = () => go({ tab: b.dataset.tab })));
  $('#repPdf').onclick = () => window.print();

  const ctx = { r, from, to, periodLabel, heatMode: localStorage.getItem('ca_heat_mode') === 'dia' ? 'dia' : 'total' };
  const view = REP_VIEWS[tab];
  const paint = () => {
    $('#repTab').innerHTML = view.html(ctx);
    bindTips($('#repTab'));
    if (view.bind) view.bind(ctx, paint);
  };
  paint();
  $('#repCsv').onclick = () => {
    const [head, rows] = view.csv(ctx);
    csvDownload(`relatorio-${tab}-${from}-a-${to}.csv`, head, rows);
  };
}

const sourceNote = (r) => {
  const parts = [];
  if (r.origem !== 'conectdesk')
    parts.push(`LogMeIn${r.apiOn && r.origem !== 'conectdesk' && r.apiSince ? ' (API de relatórios do Rescue + envios automáticos)' : ' (envios automáticos)'}${r.dataSince ? `, desde ${fmt(r.apiSince && r.apiSince < r.dataSince ? r.apiSince : r.dataSince).slice(0, 10)}` : ''}`);
  if (r.origem !== 'logmein' && r.cdOn) parts.push(`ConectDesk (API de integração)${r.cdSince ? `, desde ${fmt(r.cdSince).slice(0, 10)}` : ''}`);
  const bs = r.bySource || {};
  const counts = r.origem ? '' : bs.logmein != null || bs.conectdesk != null ? ` Sessões no período: ${nf(bs.logmein || 0)} LogMeIn · ${nf(bs.conectdesk || 0)} ConectDesk.` : '';
  const dropped = r.origem !== 'logmein' && bs.cdDropped ? ` ${nf(bs.cdDropped)} atendimento(s) do ConectDesk encerrados sem atendimento pelo sistema ou pelo técnico ficaram fora das desistências.` : '';
  return `Sessões remotas: ${parts.join(' + ') || 'nenhuma fonte conectada'}.${counts}${dropped}`;
};
const apiOffNote = (r) =>
  r.apiOn
    ? ''
    : `<div class="insight warn"><span class="ic">!</span><div><b>Desistências indisponíveis:</b> conecte a API de relatórios do Rescue (Configurações → LogMeIn Rescue) ou o ConectDesk (Configurações → ConectDesk) em <a href="#/config">Configurações</a> para ver os clientes que desistiram da fila.</div></div>`;

const REP_VIEWS = {
  // ---------------- visão geral ----------------
  visao: {
    html: ({ r }) => {
      const o = r.overview;
      const diff = o.ticketsPrev ? (o.tickets - o.ticketsPrev) / o.ticketsPrev : null;
      return `<div class="kpis">
        ${kpiBox('Tickets abertos', nf(o.tickets), diff == null ? 'sem período anterior' : `<span class="${diff > 0 ? 'down' : 'up'}">${diff > 0 ? '▲' : '▼'} ${pctTxt(Math.abs(diff))}</span> vs. período anterior (${nf(o.ticketsPrev)})`)}
        ${kpiBox('Clientes atendidos', nf(o.clients), `${nf(o.recurring)} recorrentes (5+ tickets)`)}
        ${kpiBox('Sessões remotas', nf(o.sessions), `taxa de registro ${pctTxt(o.registrationRate)}`)}
        ${kpiBox('Espera média na fila', fmtDur(o.waitAvg), `mediana ${fmtDur(o.waitMedian)}`)}
        ${kpiBox('Sessão ativa (média)', fmtDur(o.activeAvg), `mediana ${fmtDur(o.activeMedian)} · sem a espera`)}
        ${kpiBox('Desistências na fila', r.apiOn ? nf(o.missed) : '—', r.apiOn ? `${pctTxt(o.abandonRate, 1)} dos clientes que entraram` : 'conecte o Rescue ou o ConectDesk')}
        ${r.rating && r.rating.n ? kpiBox('Avaliação dos clientes', `${r.rating.avg.toFixed(1).replace('.', ',')} / 5`, `${nf(r.rating.n)} ${r.rating.n === 1 ? 'avaliação' : 'avaliações'} ConectDesk${r.rating.resolved != null ? ` · ${pctTxt(r.rating.resolved)} resolvido` : ''}`) : ''}
        ${kpiBox('Bugs reportados', nf(o.bugsReported), `abertos: ${o.bugsQa} em Qualidade · ${o.bugsDev} em DEV`)}
      </div>
      ${apiOffNote(r)}
      <div class="rep-grid">
        ${repCard('Tickets por módulo do sistema', barsView(o.byModule))}
        ${repCard('Clientes que mais abriram tickets', barsView(o.byClient))}
      </div>
      <div class="note">${sourceNote(r)} ${r.revenda === 'separar' ? 'Atendimentos de revenda ficam fora destes números (aba Revendas).' : 'Atendimentos de revenda incluídos.'}</div>`;
    },
    csv: ({ r }) => {
      const o = r.overview;
      return [
        ['Indicador', 'Valor'],
        [
          ['Tickets abertos', o.tickets],
          ['Tickets no período anterior', o.ticketsPrev],
          ['Clientes atendidos', o.clients],
          ['Clientes recorrentes (5+)', o.recurring],
          ['Sessões remotas', o.sessions],
          ['Espera média (min)', durMin(o.waitAvg)],
          ['Espera mediana (min)', durMin(o.waitMedian)],
          ['Sessão ativa média (min)', durMin(o.activeAvg)],
          ['Sessão ativa mediana (min)', durMin(o.activeMedian)],
          ['Desistências', r.apiOn ? o.missed : ''],
          ['Taxa de desistência (%)', o.abandonRate == null ? '' : dec(o.abandonRate * 100)],
          ['Bugs reportados', o.bugsReported],
          ['Bugs em Qualidade', o.bugsQa],
          ['Bugs em Desenvolvimento', o.bugsDev],
          ['Taxa de registro das sessões (%)', o.registrationRate == null ? '' : dec(o.registrationRate * 100)],
          ...o.byModule.map((m) => [`Módulo: ${m.name}`, m.n]),
        ],
      ];
    },
  },

  // ---------------- clientes ----------------
  clientes: {
    html: ({ r }) => {
      const c = r.clients;
      const top3 = c.list.slice(0, 3);
      return `<div class="kpis">
        ${kpiBox('Clientes atendidos', nf(c.total))}
        ${kpiBox('Recorrentes (5+ tickets)', nf(c.recurring), c.total ? `${pctTxt(c.recurring / c.total)} dos clientes` : '')}
        ${kpiBox('Novos no período', nf(c.newClients), 'primeiro ticket da história')}
        ${kpiBox('Tickets por cliente', nf(c.avg, 1), 'média')}
      </div>
      ${top3.length ? insight(`Os 3 clientes que mais entraram no suporte somam <b>${nf(top3.reduce((a, x) => a + x.n, 0))}</b> tickets: ${top3.map((x) => `<b>${esc(x.name)}</b> (${x.n})`).join(', ')}.`) : ''}
      ${repCard(
        'Clientes que mais entram no suporte',
        tableHtml(
          [['Cliente'], ['Tickets', 1], ['Módulo mais frequente'], ['Bugs', 1], ['Sessões', 1], ['Horas de sessão', 1], ['Último ticket']],
          c.list.map((x) => ({
            cells: [esc(x.name) + (x.n >= 5 ? ' <span class="pill warn">recorrente</span>' : ''), x.n, esc(x.module), x.bugs || '<span class="muted">0</span>', x.sessions, fmtHrs(x.activeHours), fmt(x.last).slice(0, 10)],
          }))
        ),
        true,
        `Mostra até 50 clientes. Sessões e horas: sessões do LogMeIn ligadas aos tickets pelo ID da sessão.`
      )}`;
    },
    csv: ({ r }) => [
      ['Cliente', 'Tickets', 'Módulo mais frequente', 'Bugs', 'Sessões', 'Horas de sessão', 'Último ticket'],
      r.clients.list.map((x) => [x.name, x.n, x.module, x.bugs, x.sessions, dec(x.activeHours), fmt(x.last)]),
    ],
  },

  // ---------------- técnicos ----------------
  tecnicos: {
    html: ({ r }) => `${repCard(
      'Quem mais atende',
      tableHtml(
        [['Técnico'], ['Tickets', 1], ['Sessões remotas', 1], ['Sessão ativa (média)', 1], ['Espera dos clientes (média)', 1], ['Sessões recebidas', 1], ['Registradas', 1], ['Pendentes', 1], ['Descartadas auto.', 1], ['Taxa de registro', 1]],
        r.techs.map((t) => ({
          cells: [
            `<b>${esc(t.name)}</b>`,
            t.tickets,
            t.sessions,
            fmtDur(t.activeAvg),
            fmtDur(t.waitAvg),
            t.drafts,
            t.registered,
            t.pending ? `<span class="pill warn">${t.pending}</span>` : '0',
            t.autoDiscarded ? `<span class="pill bad">${t.autoDiscarded}</span>` : '0',
            t.registrationRate == null ? '—' : `<span class="pill ${t.registrationRate >= 0.9 ? 'ok' : t.registrationRate >= 0.7 ? 'warn' : 'bad'}">${pctTxt(t.registrationRate)}</span>`,
          ],
        }))
      ),
      true,
      'Tickets: abertos no período com o técnico como responsável. Sessões: atendimentos no LogMeIn (técnico ligado pelo ID do LogMeIn em Usuários). Taxa de registro: sessões recebidas que viraram ticket.'
    )}
    <div class="rep-grid">${repCard('Tickets por técnico', barsView(r.techs.filter((t) => t.tickets).map((t) => ({ name: t.name, n: t.tickets }))))}
      ${repCard('Sessões LogMeIn por técnico', barsView(r.techs.filter((t) => t.sessions).map((t) => ({ name: t.name, n: t.sessions }))))}</div>`,
    csv: ({ r }) => [
      ['Técnico', 'Tickets', 'Sessões remotas', 'Sessão ativa média (min)', 'Espera média dos clientes (min)', 'Sessões recebidas', 'Registradas', 'Pendentes', 'Descartadas automaticamente', 'Taxa de registro (%)'],
      r.techs.map((t) => [t.name, t.tickets, t.sessions, durMin(t.activeAvg), durMin(t.waitAvg), t.drafts, t.registered, t.pending, t.autoDiscarded, t.registrationRate == null ? '' : dec(t.registrationRate * 100)]),
    ],
  },

  // ---------------- horários de pico ----------------
  pico: {
    html: ({ r, heatMode }) => {
      const p = r.peak;
      const perDay = heatMode === 'dia';
      const total = p.byHour.reduce((a, b) => a + b, 0);
      const peakHour = total ? p.byHour.indexOf(Math.max(...p.byHour)) : null;
      const dayTotals = p.heat.map((row) => row.reduce((a, b) => a + b, 0));
      const peakDay = total ? dayTotals.indexOf(Math.max(...dayTotals)) : null;
      const worstWait = p.waitByHour.reduce((best, v, h) => (v != null && (best == null || v > p.waitByHour[best]) ? h : best), null);
      return `${
        total
          ? insight(`Maior volume às <b>${peakHour}h</b> e na <b>${['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'][peakDay]}</b>.${worstWait != null ? ` Maior espera média na fila: <b>${fmtDur(p.waitByHour[worstWait])}</b> para quem entra às <b>${worstWait}h</b>.` : ''}`)
          : ''
      }
      <div class="card pad rep-card"><div class="chart-head"><h2>Sessões por dia da semana × hora</h2>
        <div class="seg" id="heatMode"><button type="button" data-m="total" class="${perDay ? '' : 'on'}">Total no período</button><button type="button" data-m="dia" class="${perDay ? 'on' : ''}">Média por dia</button></div></div>
        ${heatView(p.heat, { perDay, weekdayCount: p.weekdayCount })}
        <div class="note">Hora em que o cliente <b>entrou na fila</b> do LogMeIn (horário de Brasília), no período ${r.from.split('-').reverse().join('/')} a ${r.to.split('-').reverse().join('/')}. "Média por dia" divide pelo número de vezes que cada dia da semana aparece no período.</div></div>
      <div class="rep-grid">
        ${repCard('Sessões por hora de entrada na fila', hourCols(p.byHour, 'Sessões por hora'))}
        ${repCard('Espera média na fila por hora (min)', hourCols(p.waitByHour.map((v) => (v == null ? 0 : Math.round(v / 60))), 'Espera por hora'))}
      </div>
      ${r.apiOn ? `<div class="card pad rep-card"><h2>Desistências por dia da semana × hora</h2>${heatView(p.missedHeat, { perDay, weekdayCount: p.weekdayCount, unit: 'desistências' })}</div>` : apiOffNote(r)}`;
    },
    bind: (ctx, paint) =>
      $$('#heatMode button').forEach(
        (b) =>
          (b.onclick = () => {
            ctx.heatMode = b.dataset.m;
            try {
              localStorage.setItem('ca_heat_mode', b.dataset.m);
            } catch {}
            paint();
          })
      ),
    csv: ({ r }) => {
      const rows = [];
      for (let d = 0; d < 7; d++)
        for (let h = 0; h < 24; h++)
          if (r.peak.heat[d][h] || r.peak.missedHeat[d][h])
            rows.push([WEEKDAYS[d], `${h}h`, r.peak.heat[d][h], r.peak.weekdayCount[d] ? dec(r.peak.heat[d][h] / r.peak.weekdayCount[d], 2) : '', r.apiOn ? r.peak.missedHeat[d][h] : '', durMin(r.peak.waitByHour[h])]);
      return [['Dia da semana', 'Hora', 'Sessões no período', 'Média por dia', 'Desistências', 'Espera média nessa hora (min)'], rows];
    },
  },

  // ---------------- bugs ----------------
  bugs: {
    html: ({ r }) => {
      const b = r.bugs;
      return `<div class="kpis">
        ${kpiBox('Bugs reportados', nf(b.reported), 'enviados para Qualidade/DEV no período')}
        ${kpiBox('Resolvidos', nf(b.resolved), 'concluídos no período')}
        ${kpiBox('Em Qualidade agora', nf(b.qa))}
        ${kpiBox('Em Desenvolvimento agora', nf(b.dev))}
        ${kpiBox('Tempo médio até resolver', b.avgDaysToResolve == null ? '—' : `${nf(b.avgDaysToResolve, 1)} dias`, 'do envio à conclusão')}
      </div>
      <div class="rep-grid">
        ${repCard('Bugs por módulo do sistema', barsView(b.byModule))}
        ${repCard('Clientes com mais bugs', barsView(b.byClient))}
        ${repCard(
          'Reportados × resolvidos por semana',
          tableHtml([['Semana (início)'], ['Reportados', 1], ['Resolvidos', 1]], b.weekly.map((w) => ({ cells: [w.week.split('-').reverse().join('/'), w.reported, w.resolved] }))),
          true
        )}
        ${repCard(
          'Em aberto em Qualidade / Desenvolvimento',
          tableHtml(
            [['Ticket'], ['Título'], ['Cliente'], ['Módulo'], ['Etapa'], ['Dias na etapa', 1]],
            b.open.map((x) => ({
              cells: [`<a href="#/ticket/${x.number}">#${x.number}</a>`, esc(x.title), esc(x.client), esc(x.module || '—'), badge(x.stage), `<span class="pill ${x.days > 30 ? 'bad' : x.days > 10 ? 'warn' : 'ok'}">${nf(x.days)}</span>`],
            })),
            'Nenhum bug em aberto.'
          ),
          true
        )}
      </div>
      <div class="note">Bug = ticket que passou pelo status Encaminhado p/ Qualidade ou p/ Desenvolvimento (pelo histórico do ticket ou criado já nesses status).</div>`;
    },
    csv: ({ r }) => [
      ['Ticket', 'Título', 'Cliente', 'Módulo', 'Etapa', 'Dias na etapa'],
      r.bugs.open.map((x) => [x.number, x.title, x.client, x.module, x.stageLabel, dec(x.days)]),
    ],
  },

  // ---------------- tempo de atendimento ----------------
  tempo: {
    html: ({ r }) => {
      const t = r.time;
      const msg = [];
      if (t.waitOver15 != null) msg.push(`<b>${pctTxt(t.waitOver15)}</b> dos clientes esperaram mais de 15 min na fila (mais de 30 min: <b>${pctTxt(t.waitOver30)}</b>).`);
      if (r.apiOn) msg.push(`<b>${nf(t.missed)}</b> cliente(s) desistiram antes de serem atendidos${t.abandonRate != null ? ` (<b>${pctTxt(t.abandonRate, 1)}</b> de quem entrou na fila)` : ''}${t.missedWaitAvg != null ? `, depois de esperar em média <b>${fmtDur(t.missedWaitAvg)}</b>` : ''}.`);
      return `${msg.length ? insight(msg.join(' ')) : ''}${apiOffNote(r)}
      <h3 class="rep-sub">Espera na fila <span class="muted small">(do cliente entrar até o técnico assumir)</span></h3>
      <div class="kpis">
        ${kpiBox('Espera média', fmtDur(t.waitAvg))}
        ${kpiBox('Espera mediana', fmtDur(t.waitMedian), 'metade esperou menos que isso')}
        ${kpiBox('Maior espera', fmtDur(t.waitMax))}
        ${kpiBox('Esperaram + de 15 min', pctTxt(t.waitOver15), `mais de 30 min: ${pctTxt(t.waitOver30)}`)}
      </div>
      <h3 class="rep-sub">Sessão ativa <span class="muted small">(do técnico assumir até encerrar — sem a espera)</span></h3>
      <div class="kpis">
        ${kpiBox('Duração média da sessão', fmtDur(t.activeAvg), 'média das sessões ativas', 'kpi-main')}
        ${kpiBox('Mediana', fmtDur(t.activeMedian))}
        ${kpiBox('Sessões medidas', nf(t.sessions))}
      </div>
      <h3 class="rep-sub">Desistências <span class="muted small">(cliente saiu da fila sem ser atendido)</span></h3>
      <div class="kpis">
        ${kpiBox('Desistências', r.apiOn ? nf(t.missed) : '—')}
        ${kpiBox('Taxa de desistência', r.apiOn ? pctTxt(t.abandonRate, 1) : '—', 'desistências ÷ (desistências + atendidos)')}
        ${kpiBox('Espera até desistir', r.apiOn ? fmtDur(t.missedWaitAvg) : '—', r.apiOn ? `mediana ${fmtDur(t.missedWaitMedian)}` : '')}
      </div>
      <div class="rep-grid">
        ${repCard('Faixas de espera na fila', barsView(t.waitBands))}
        ${repCard('Faixas de duração da sessão ativa', barsView(t.activeBands))}
        ${r.apiOn ? repCard('Desistências por hora', hourCols(t.missedByHour, 'Desistências por hora')) : ''}
        ${r.apiOn ? repCard('Desistências por dia da semana', barsView([1, 2, 3, 4, 5, 6, 0].map((d) => ({ name: WEEKDAYS[d], n: t.missedByWeekday[d] })))) : ''}
        ${repCard(
          'Duração média da sessão por módulo',
          tableHtml([['Módulo'], ['Sessões', 1], ['Duração média', 1]], t.byModule.map((m) => ({ cells: [esc(m.name), m.n, fmtDur(m.avg)] }))),
          true,
          'Sessões ligadas a tickets pelo ID da sessão.'
        )}
      </div>
      <div class="note">${sourceNote(r)} A espera e a sessão ativa são medidas separadamente: somar as duas inflaria a média de atendimento. O tempo "abertura → conclusão" do ticket não é usado porque o ticket é registrado depois do atendimento.</div>`;
    },
    csv: ({ r }) => {
      const t = r.time;
      return [
        ['Indicador', 'Valor'],
        [
          ['Sessões medidas', t.sessions],
          ['Espera média (min)', durMin(t.waitAvg)],
          ['Espera mediana (min)', durMin(t.waitMedian)],
          ['Maior espera (min)', durMin(t.waitMax)],
          ['% espera > 15 min', t.waitOver15 == null ? '' : dec(t.waitOver15 * 100)],
          ['% espera > 30 min', t.waitOver30 == null ? '' : dec(t.waitOver30 * 100)],
          ['Sessão ativa média (min)', durMin(t.activeAvg)],
          ['Sessão ativa mediana (min)', durMin(t.activeMedian)],
          ['Desistências', r.apiOn ? t.missed : ''],
          ['Taxa de desistência (%)', t.abandonRate == null ? '' : dec(t.abandonRate * 100)],
          ['Espera média até desistir (min)', durMin(t.missedWaitAvg)],
          ...t.waitBands.map((b) => [`Espera ${b.name}`, b.n]),
          ...t.activeBands.map((b) => [`Sessão ${b.name}`, b.n]),
          ...t.byModule.map((m) => [`Sessão média (min) · ${m.name}`, durMin(m.avg)]),
        ],
      ];
    },
  },

  // ---------------- revendas ----------------
  revendas: {
    html: ({ r, revSel }) => {
      const v = r.revendas;
      const top = v.list[0];
      const sel = revSel != null ? v.list[revSel] : null;
      return `<div class="kpis">
        ${kpiBox('Atendimentos de revenda', nf(v.tickets), `${nf(v.revendas)} revenda(s)`)}
        ${kpiBox('Fizemos pela revenda', nf(v.fizemos), v.answered ? `${pctTxt(v.fizemos / v.answered)} dos respondidos` : '')}
        ${kpiBox('Vieram sem informação', nf(v.semInfo), 'não trouxeram o problema nem o que tentaram')}
        ${kpiBox('Horas de sessão', fmtHrs(v.hours), 'tempo do suporte em sessões de revenda')}
        ${kpiBox('Bugs vindos de revenda', nf(v.bugs))}
      </div>
      ${top && top.fizemos ? insight(`<b>${esc(top.name)}</b> é a revenda que mais transfere trabalho: fizemos por ela <b>${top.fizemos}</b> de ${top.n} atendimento(s)${top.hours ? `, somando <b>${fmtHrs(top.hours)}</b> de sessão` : ''}.`) : ''}
      ${v.tickets > v.answered ? `<div class="insight warn"><span class="ic">!</span><div><b>${v.tickets - v.answered}</b> atendimento(s) de revenda sem as respostas das perguntas (tickets anteriores às perguntas ou não respondidos).</div></div>` : ''}
      ${repCard(
        'Revendas que transferem trabalho para o suporte',
        tableHtml(
          [['Revenda'], ['Atend.', 1], ['Fizemos', 1], ['Orientamos', 1], ['Sem info', 1], ['Parcial', 1], ['Com info', 1], ['Horas de sessão', 1], ['Bugs', 1], ['Módulos']],
          v.list.map((x, i) => ({
            attrs: ` class="rev-row${revSel === i ? ' on' : ''}" data-rev="${i}" title="Ver os atendimentos desta revenda"`,
            cells: [
              `<b>${esc(x.name)}</b>`,
              x.n,
              x.fizemos ? `<span class="pill bad">${x.fizemos}</span>` : '0',
              x.orientamos ? `<span class="pill ok">${x.orientamos}</span>` : '0',
              x.semInfo ? `<span class="pill warn">${x.semInfo}</span>` : '0',
              x.parcial,
              x.comInfo,
              fmtHrs(x.hours),
              x.bugs,
              `<span class="small">${esc(x.modules.slice(0, 3).map((m) => m.name).join(', '))}</span>`,
            ],
          })),
          'Nenhum atendimento de revenda no período.'
        ),
        true,
        'Ordenado por "Fizemos pela revenda". Clique numa revenda para ver os atendimentos e gerar o PDF dela.'
      )}
      ${
        sel
          ? `<div class="card pad rep-card" id="revDetail"><div class="chart-head"><h2>${esc(sel.name)} — atendimentos no período</h2>
            <button class="btn ghost sm no-print" id="revPdf">📄 PDF desta revenda</button></div>
            <div class="kpis">${kpiBox('Atendimentos', sel.n)}${kpiBox('Fizemos pela revenda', sel.fizemos)}${kpiBox('Orientamos', sel.orientamos)}${kpiBox('Sem informação', sel.semInfo)}${kpiBox('Horas de sessão', fmtHrs(sel.hours))}</div>
            ${tableHtml(
              [['Ticket'], ['Data'], ['Título'], ['Módulo'], ['Trouxe o problema e o que tentou?'], ['Como foi resolvido'], ['Sessão', 1]],
              sel.tickets.map((t) => ({
                cells: [`<a href="#/ticket/${t.number}">#${t.number}</a>`, fmt(t.created_at).slice(0, 10), esc(t.title), esc(t.module || '—'), esc(t.info ? revLabel('revendaInfo', t.info) : '—'), esc(t.reso ? revLabel('revendaResolucao', t.reso) : '—'), t.minutes ? `${nf(t.minutes)} min` : '—'],
              }))
            )}</div>`
          : ''
      }
      <div class="rep-grid">${repCard('Módulos mais pedidos pelas revendas', barsView(v.modules))}</div>
      <div class="note">Perguntas feitas no ticket quando "Atendimento de revenda" é marcado: "${REV_INFO_Q}" e "${REV_RESO_Q}". O cliente final não é obrigatório.</div>`;
    },
    bind: (ctx, paint) => {
      $$('.rev-row').forEach(
        (tr) =>
          (tr.onclick = (e) => {
            if (e.target.closest('a')) return;
            ctx.revSel = ctx.revSel === Number(tr.dataset.rev) ? null : Number(tr.dataset.rev);
            paint();
            if (ctx.revSel != null) $('#revDetail').scrollIntoView({ behavior: motionOn() ? 'smooth' : 'auto', block: 'start' });
          })
      );
      const pdf = $('#revPdf');
      if (pdf)
        pdf.onclick = () => {
          const sel = ctx.r.revendas.list[ctx.revSel];
          const h1 = $('.print-head h1');
          const old = h1.textContent;
          h1.textContent = `Atendimentos da revenda ${sel.name}`;
          document.body.classList.add('print-one');
          const done = () => {
            document.body.classList.remove('print-one');
            h1.textContent = old;
            window.removeEventListener('afterprint', done);
          };
          window.addEventListener('afterprint', done);
          window.print();
        };
    },
    csv: ({ r }) => [
      ['Revenda', 'Atendimentos', 'Fizemos pela revenda', 'Orientamos a revenda', 'Sem informação', 'Parcialmente', 'Com informação', 'Horas de sessão', 'Bugs', 'Módulos'],
      r.revendas.list.map((x) => [x.name, x.n, x.fizemos, x.orientamos, x.semInfo, x.parcial, x.comInfo, dec(x.hours), x.bugs, x.modules.map((m) => `${m.name} (${m.n})`).join(', ')]),
    ],
  },
};

// ---------- encerramento em lote (administração) ----------
const BULK_DEFAULT = ['em_analise', 'pendente', 'aguardando_externo'];
const BULK_WARN = ['qualidade', 'desenvolvimento'];

async function pageBulkClose(main, params) {
  setNav('encerramento');
  if (!isAdmin()) return (main.innerHTML = '<div class="empty">Apenas administradores.</div>');
  const openStatuses = S.meta.statuses.filter((s) => !s.closed);
  const closedStatuses = S.meta.statuses.filter((s) => s.closed);
  const chosen = params.get('statuses') ? params.get('statuses').split(',') : BULK_DEFAULT;
  const days = params.has('days') ? params.get('days') : '7';
  const assignee = params.get('assignee') || '';
  const sectorLabel = viewSector() ? sectorName(viewSector()) : 'Todos os setores';
  main.innerHTML = `
    <div class="head"><h1>Encerramento em lote <span class="muted small">· ${esc(sectorLabel)}</span></h1></div>
    <p class="muted" style="margin-top:-8px">Para encerrar de uma vez tickets que ficaram em aberto mas já foram resolvidos. O setor é o escolhido no menu lateral.</p>
    <form class="card pad" id="bulkForm">
      <h2 style="margin-bottom:10px">1. Quais tickets</h2>
      <label>Status a encerrar</label>
      <div class="bulk-status">${openStatuses
        .map(
          (s) => `<label class="check"><input type="checkbox" name="st" value="${s.key}" ${chosen.includes(s.key) ? 'checked' : ''}>
          <span class="badge" style="--c:${s.color}">${esc(s.label)}</span>${BULK_WARN.includes(s.key) ? ' <span class="muted small">(não recomendado)</span>' : ''}</label>`
        )
        .join('')}</div>
      <div class="row" style="margin-top:12px">
        <div class="field"><label>Sem movimentação há pelo menos (dias)</label><input type="number" name="days" min="0" max="3650" value="${esc(days)}"></div>
        <div class="field"><label>Técnico</label><select name="assignee"><option value="">Todos</option><option value="none" ${assignee === 'none' ? 'selected' : ''}>Sem responsável</option>${opts(
          sectorUsers(viewSector()).map((u) => [u.id, u.name]),
          assignee
        )}</select></div>
      </div>
      <div class="actions" style="justify-content:flex-start"><button class="btn" type="submit">Buscar tickets</button></div>
    </form>
    <div id="bulkResult"></div>`;

  const form = $('#bulkForm');
  form.onsubmit = (e) => {
    e.preventDefault();
    const st = $$('input[name=st]:checked', form).map((i) => i.value);
    if (!st.length) return toast('Escolha ao menos um status.', 'err');
    if (st.some((s) => BULK_WARN.includes(s)) && !confirm('Você incluiu Qualidade/Desenvolvimento. Esses tickets normalmente dependem de outra equipe. Continuar a busca?')) return;
    const p = new URLSearchParams({ statuses: st.join(','), days: form.days.value || '0' });
    if (form.assignee.value) p.set('assignee', form.assignee.value);
    if (location.hash === '#/encerramento?' + p) loadBulk(p);
    else location.hash = '#/encerramento?' + p;
  };
  if (params.has('statuses') || params.has('days')) {
    const p = new URLSearchParams({ statuses: chosen.join(','), days });
    if (assignee) p.set('assignee', assignee);
    await loadBulk(p);
  }

  async function loadBulk(p) {
    const rows = await api('GET', '/api/admin/bulk/preview?' + withSector(p));
    const box = $('#bulkResult');
    if (!rows.length) return (box.innerHTML = '<div class="card pad" style="margin-top:16px"><div class="muted">Nenhum ticket encontrado com esses filtros.</div></div>');
    box.innerHTML = `
      <div class="card" style="margin-top:16px">
        <div class="head" style="padding:14px 16px 0"><h2>2. Confira a lista <span class="muted small">(${rows.length}${rows.length >= 2000 ? '+' : ''} encontrados)</span></h2>
          <label class="check"><input type="checkbox" id="bulkAll" checked> Marcar todos</label></div>
        <div class="table-wrap bulk-list"><table class="table"><thead><tr><th></th><th>Ticket</th><th>Assunto / Cliente</th><th>Status</th><th class="hide-sm">Responsável</th><th class="hide-sm">Aberto em</th><th>Última movimentação</th></tr></thead><tbody>
        ${rows
          .map(
            (t) => `<tr><td><input type="checkbox" class="bulk-pick" value="${t.number}" checked></td>
            <td class="mono"><a href="#/tickets/${t.number}" target="_blank">${t.number}</a></td>
            <td><div class="t-title">${esc(t.title)}</div><div class="muted small">${esc(t.nome_fantasia)}${!viewSector() ? ' · <b>' + esc(sectorName(t.sector_id)) + '</b>' : ''}</div></td>
            <td>${badge(t.status)}</td><td class="hide-sm">${esc(t.assignee_name || '—')}</td>
            <td class="hide-sm muted small">${fmt(t.created_at)}</td><td class="small">${rel(t.updated_at)}</td></tr>`
          )
          .join('')}
        </tbody></table></div>
      </div>
      <form class="card pad" id="bulkApply" style="margin-top:16px">
        <h2 style="margin-bottom:10px">3. Encerrar</h2>
        <div class="row">
          <div class="field"><label>Encerrar como *</label><select name="target" required>${opts(closedStatuses.map((s) => [s.key, s.label]), 'concluido')}</select></div>
        </div>
        <div class="field"><label>Motivo (vai para o histórico de cada ticket e para o card no Trello) *</label>
          <textarea name="reason" rows="2" required maxlength="500">Atendimento já resolvido, encerrado conforme orientação da gestão.</textarea></div>
        <div class="actions" style="justify-content:flex-start"><button class="btn danger" type="submit" id="bulkGo"></button><span class="muted small" id="bulkProgress"></span></div>
      </form>`;
    const picks = () => $$('.bulk-pick:checked', box).map((i) => i.value);
    const label = () => {
      const n = picks().length;
      $('#bulkGo').textContent = `Encerrar ${n} ticket(s)`;
      $('#bulkGo').disabled = !n;
    };
    $('#bulkAll').onchange = (e) => ($$('.bulk-pick', box).forEach((i) => (i.checked = e.target.checked)), label());
    $$('.bulk-pick', box).forEach((i) => (i.onchange = label));
    label();
    $('#bulkApply').onsubmit = async (e) => {
      e.preventDefault();
      const numbers = picks();
      const target = e.target.target.value;
      const reason = e.target.reason.value.trim();
      if (!confirm(`Encerrar ${numbers.length} ticket(s) como "${statusOf(target).label}"?\n\nOs cards serão movidos no Trello. Para desfazer, será preciso reabrir cada ticket manualmente.`)) return;
      const total = { closed: 0, skipped: 0 };
      try {
        await busy($('#bulkGo'), async () => {
          for (let i = 0; i < numbers.length; i += 25) {
            $('#bulkProgress').textContent = `Encerrando ${Math.min(i + 25, numbers.length)} de ${numbers.length}…`;
            const r = await api('POST', '/api/admin/bulk/close', { numbers: numbers.slice(i, i + 25), target, reason });
            total.closed += r.closed.length;
            total.skipped += r.skipped.length;
          }
        });
        toast(`${total.closed} ticket(s) encerrado(s)${total.skipped ? `, ${total.skipped} já estavam encerrados` : ''}.`);
        refreshCounts();
        await loadBulk(p);
      } catch (err) {
        $('#bulkProgress').textContent = `Parou com erro depois de ${total.closed} encerrado(s).`;
        fail(err);
      }
    };
  }
}

// ---------- cadastros: canais, categorias, subcategorias e setores ----------
async function pageCatalog(main) {
  setNav('cadastros');
  if (!isAdmin()) return (main.innerHTML = '<div class="empty">Apenas administradores.</div>');
  S.catalog = await api('GET', '/api/catalog');
  if (!S.catTab || !S.catalog.sectors.some((s) => String(s.id) === S.catTab)) S.catTab = String(viewSector() || S.catalog.sectors[0].id);
  // Categorias e subcategorias ficam sempre em ordem alfabética; só os canais têm ordem manual (↑↓).
  const tools = (item, i, list, sortable = false) => `<span class="cat-tools">
      ${sortable ? `<button type="button" data-act="up" data-id="${item.id}" title="Subir" ${i === 0 ? 'disabled' : ''}>↑</button>
      <button type="button" data-act="down" data-id="${item.id}" title="Descer" ${i === list.length - 1 ? 'disabled' : ''}>↓</button>` : ''}
      <button type="button" data-act="rename" data-id="${item.id}" data-name="${esc(item.name)}" title="Renomear">✎</button>
      <button type="button" data-act="del" data-id="${item.id}" data-name="${esc(item.name)}" title="Remover">🗑</button></span>`;
  const addForm = (kind, extra, placeholder) =>
    `<form class="cat-add" data-kind="${kind}" ${extra}><input name="name" placeholder="${placeholder}" maxlength="120" required><button class="btn ghost sm" type="submit">Adicionar</button></form>`;
  const cats = categoriesOf(S.catTab);
  main.innerHTML = `
    <div class="head"><h1>Categorias e canais</h1></div>
    <p class="muted" style="margin-top:-8px">Alterações valem para novos tickets. Tickets antigos mantêm o nome que foi escolhido na época.
      Categorias e subcategorias aparecem sempre em ordem alfabética.</p>
    <div class="cat-grid">
      <div class="card pad">
        <h2>Categorias e subcategorias</h2>
        <div class="tabs">${S.catalog.sectors.map((s) => `<button type="button" class="tab ${String(s.id) === S.catTab ? 'on' : ''}" data-tab="${s.id}">${esc(s.name)}</button>`).join('')}</div>
        ${cats.length ? '' : '<p class="muted">Nenhuma categoria neste setor ainda.</p>'}
        ${cats
          .map(
            (c, i) => `<div class="cat-item">
          <div class="cat-row"><b>${esc(c.name)}</b>${tools(c, i, cats)}</div>
          <div class="cat-subs">
            ${c.subs.map((s, j) => `<div class="cat-row sub"><span>› ${esc(s.name)}</span>${tools(s, j, c.subs)}</div>`).join('')}
            ${addForm('subcategoria', `data-parent="${c.id}"`, `Nova subcategoria de "${esc(c.name)}"…`)}
          </div>
        </div>`
          )
          .join('')}
        <div style="margin-top:12px">${addForm('categoria', `data-sector="${S.catTab}"`, 'Nova categoria…')}</div>
      </div>
      <div>
        <div class="card pad">
          <h2>Canais de atendimento</h2>
          ${S.catalog.channels.map((c, i, l) => `<div class="cat-row"><span>${esc(c.name)}</span>${tools(c, i, l, true)}</div>`).join('')}
          <div style="margin-top:10px">${addForm('canal', '', 'Novo canal…')}</div>
        </div>
        <div class="card pad" style="margin-top:16px">
          <h2>Setores</h2>
          ${S.catalog.sectors
            .map((s) => `<div class="cat-row"><span>${esc(s.name)}</span><span class="cat-tools"><button type="button" data-sector-rename="${s.id}" data-name="${esc(s.name)}" title="Renomear">✎</button></span></div>`)
            .join('')}
          <form id="sectorAdd" class="cat-add" style="margin-top:10px"><input name="name" placeholder="Novo setor…" maxlength="80" required><button class="btn ghost sm" type="submit">Adicionar</button></form>
          <p class="muted small">Um setor novo precisa do seu quadro do Trello (Configurações) e de agentes vinculados (Equipe).</p>
        </div>
      </div>
    </div>`;

  const reload = () => pageCatalog(main).catch(fail);
  const run = (p) => p.then(reload).catch(fail);
  $$('[data-tab]').forEach((b) => (b.onclick = () => ((S.catTab = b.dataset.tab), reload())));
  $$('.cat-add[data-kind]').forEach(
    (f) =>
      (f.onsubmit = (e) => {
        e.preventDefault();
        run(api('POST', '/api/catalog', { kind: f.dataset.kind, name: f.elements.namedItem('name').value, parent_id: f.dataset.parent, sector_id: f.dataset.sector }));
      })
  );
  $$('[data-act]').forEach(
    (b) =>
      (b.onclick = () => {
        const id = b.dataset.id;
        if (b.dataset.act === 'up' || b.dataset.act === 'down') return run(api('POST', `/api/catalog/${id}/move`, { dir: b.dataset.act }));
        if (b.dataset.act === 'rename') {
          const name = prompt('Novo nome:', b.dataset.name);
          if (name && name.trim() && name.trim() !== b.dataset.name) run(api('PUT', `/api/catalog/${id}`, { name }));
          return;
        }
        if (confirm(`Remover "${b.dataset.name}"? (subcategorias dele também saem; tickets antigos não mudam)`)) run(api('DELETE', `/api/catalog/${id}`));
      })
  );
  $$('[data-sector-rename]').forEach(
    (b) =>
      (b.onclick = () => {
        const name = prompt('Novo nome do setor:', b.dataset.name);
        if (name && name.trim()) run(api('PUT', `/api/sectors/${b.dataset.sectorRename}`, { name }).then(() => refreshRefs()).then(() => renderShell()));
      })
  );
  $('#sectorAdd').onsubmit = (e) => {
    e.preventDefault();
    run(api('POST', '/api/sectors', { name: e.target.elements.namedItem('name').value }).then(() => refreshRefs()).then(() => renderShell()));
  };
}

async function pageProfile(main) {
  setNav('perfil');
  main.innerHTML = `
    <div class="head"><h1>Meu perfil</h1></div>
    <form class="card pad" id="profForm" style="max-width:520px">
      <div class="field"><label>Nome</label><input name="name" value="${esc(S.me.name)}" required></div>
      <div class="row"><div class="field"><label>Usuário (login)</label><input value="${esc(S.me.username || '')}" disabled></div>
        <div class="field"><label>E-mail</label><input value="${esc(S.me.email)}" disabled></div></div>
      <div class="field"><label>Usuário do Trello <span class="muted">(opcional)</span></label><input name="trello_username" value="${esc(S.me.trello_username || '')}" placeholder="deixe em branco se não usa o Trello"></div>
      <div class="field"><label>Nova senha (opcional)</label><input name="password" type="password" minlength="8" autocomplete="new-password"></div>
      <div class="actions"><button class="btn" type="submit">Salvar</button></div>
    </form>
    <div class="card pad" style="max-width:520px;margin-top:16px">
      <h3 style="margin-bottom:10px">Aparência</h3>
      <div class="field"><label for="themeSel">Tema</label><select id="themeSel">${opts(THEMES, themePref())}</select></div>
      <div class="field"><label for="motionSel">Animações</label><select id="motionSel">${opts([['on', 'Ligadas'], ['off', 'Desligadas']], motionOn() ? 'on' : 'off')}</select></div>
      <div class="row">
        <div class="field"><label for="themeAnimSel">Animação ao trocar o tema</label><select id="themeAnimSel">${opts(THEME_ANIMS, themeAnim())}</select></div>
        <div class="field"><label for="themeDurIn">Duração: <b id="themeDurLbl">${themeDur()} ms</b></label>
          <input type="range" id="themeDurIn" min="250" max="1500" step="50" value="${themeDur()}" style="padding:0;accent-color:var(--primary)"></div>
      </div>
      <div class="actions" style="justify-content:space-between;align-items:center">
        <span class="muted small">Padrão: ${THEME_DUR_DEFAULT} ms.</span>
        <span><button type="button" class="btn ghost sm" id="themeDurReset">Voltar ao padrão</button> <button type="button" class="btn sm" id="themeTry">Testar</button></span>
      </div>
      <p class="muted small" style="margin:8px 0 0">Vale para este navegador e muda na hora. O botão ☀/☾ na barra superior alterna entre claro e escuro.
        Com as animações desligadas, tudo aparece na hora, sem movimento.</p>
    </div>`;
  $('#themeSel').onchange = (e) => switchTheme(e.target.value, e.target);
  const syncMotion = () => {
    const on = motionOn();
    $('#themeAnimSel').disabled = !on;
    $('#themeDurIn').disabled = !on;
  };
  syncMotion();
  $('#motionSel').onchange = (e) => {
    lsSet(MOTION_KEY, e.target.value === 'off' ? 'off' : null);
    applyMotion();
    syncMotion();
  };
  $('#themeAnimSel').onchange = (e) => lsSet(THEME_ANIM_KEY, e.target.value);
  const durLbl = () => ($('#themeDurLbl').textContent = `${themeDur()} ms`);
  $('#themeDurIn').oninput = (e) => {
    lsSet(THEME_DUR_KEY, Number(e.target.value) === THEME_DUR_DEFAULT ? null : e.target.value);
    durLbl();
  };
  $('#themeDurReset').onclick = () => {
    lsSet(THEME_DUR_KEY, null);
    $('#themeDurIn').value = THEME_DUR_DEFAULT;
    durLbl();
  };
  $('#themeTry').onclick = (e) => switchTheme(isDark() ? 'light' : 'dark', e.currentTarget);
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
  const anyBoard = cfg.boards.some((b) => b.boardId);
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
        <h2>2. Quadros de atendimento (um por setor)</h2>
        <p class="muted small">Cada setor tem seu próprio quadro no Trello. Cria (ou completa) as 6 listas de status e as etiquetas de prioridade.
          Mover um card de lista no Trello atualiza o status aqui automaticamente (a cada ~2 min).</p>
        ${cfg.boards
          .map(
            (b) => `<div class="board-box">
          <h3 style="margin:0 0 8px;color:var(--text);text-transform:none;letter-spacing:0;font-size:15px">${esc(b.sector_name)}</h3>
          ${b.boardId ? `<p style="margin:0 0 6px">Quadro: <a href="${esc(b.boardUrl)}" target="_blank" rel="noopener">${esc(b.boardUrl)}</a></p>` : '<p class="muted" style="margin:0 0 6px">Nenhum quadro configurado ainda.</p>'}
          <div class="lists-ok">${S.meta.statuses.map((s) => `<div>${b.lists[s.key] ? '✅' : '⬜'} ${esc(s.trello)}</div>`).join('')}</div>
          <form class="board-form" data-sector="${b.sector_id}" style="margin-top:12px">
            <div class="row">
              <div class="field"><label>Nome do novo quadro</label><input name="name" value="${esc(b.sector_name)} — Atendimentos"></div>
              <div class="field"><label>…ou ID/link curto de um quadro existente</label><input name="existingBoardId" placeholder="ex.: AbC123xY (trello.com/b/AbC123xY)"></div>
            </div>
            <div class="actions"><button class="btn" type="submit" ${ready ? '' : 'disabled title="Conecte ao Trello primeiro"'}>${b.boardId ? 'Reconfigurar quadro' : 'Criar quadro com as listas'}</button></div>
          </form>
        </div>`
          )
          .join('')}
      </div>

      <div class="card pad">
        <h2>3. Sincronização e exportação</h2>
        <p class="muted">Última sincronização do Trello: ${cfg.lastSync ? fmt(cfg.lastSync) : 'nunca'}</p>
        <div class="actions" style="justify-content:flex-start"><button class="btn ghost" id="syncNow" ${anyBoard ? '' : 'disabled'}>Sincronizar agora</button><button class="btn ghost" id="relabel" ${anyBoard ? '' : 'disabled'}>Aplicar etiquetas de técnico nos cards existentes</button><a class="btn ghost" href="/api/export.csv">Exportar todos os tickets (CSV)</a></div>
      </div>

      <form class="card pad" id="mailForm">
        <h2>4. E-mails para Qualidade e Desenvolvimento <span id="mailBadge"></span></h2>
        <p class="muted">Quando um ticket é aberto ou movido para "Encaminhado p/ Qualidade" ou "p/ Desenvolvimento", as pessoas marcadas
          na equipe (em <a href="#/usuarios">Equipe</a>) entram no acompanhamento e recebem um e-mail com os dados do ticket. O envio usa o <b>Brevo</b> (grátis até 300 e-mails/dia).</p>
        <ol>
          <li>Crie uma conta grátis em <a href="https://www.brevo.com" target="_blank" rel="noopener">brevo.com</a>.</li>
          <li>Em <b>Remetentes e IP → Remetentes</b>, cadastre e confirme o e-mail que vai enviar (ex.: suporte@suaempresa.com.br).</li>
          <li>Em <b>SMTP e API → Chaves de API</b>, gere uma chave e cole abaixo. Clique em <b>Salvar e testar</b>.</li>
        </ol>
        <div class="row">
          <div class="field"><label>Chave da API do Brevo <span id="mailKeyHint" class="muted"></span></label><input name="key" type="password" autocomplete="off"></div>
          <div class="field"><label>E-mail remetente (confirmado no Brevo)</label><input name="senderEmail" type="email" autocomplete="off"></div>
          <div class="field"><label>Nome do remetente</label><input name="senderName" placeholder="Central de Atendimentos"></div>
        </div>
        <div class="actions" style="justify-content:flex-start"><button class="btn" type="submit">Salvar e testar</button><button class="btn ghost" type="button" id="mailTest">Enviar e-mail de teste para mim</button></div>
        <p class="small muted" id="mailTeams" style="margin:10px 0 0"></p>
      </form>

      <div class="card pad" id="integration">
        <h2>5. Integração de clientes (API)</h2>
        <p class="muted">Para o sistema interno enviar os clientes automaticamente, sem planilha. Os clientes são criados ou atualizados pelo CNPJ (ou pelo nome fantasia, quando não há CNPJ).</p>
        <p id="apiTokenStatus" class="small muted">Carregando…</p>
        <div class="actions" style="justify-content:flex-start"><button class="btn ghost" id="apiToken">Gerar token de integração</button></div>
        <div id="apiTokenShow"></div>
        <details style="margin-top:12px"><summary><b>Como chamar (para a equipe de TI)</b></summary>
          <pre class="code">POST ${esc(location.origin)}/api/integracao/clientes
Authorization: Bearer SEU_TOKEN
Content-Type: application/json

[
  { "nome_fantasia": "Padaria Exemplo", "razao_social": "Exemplo Alimentos LTDA",
    "cnpj": "12.345.678/0001-90", "contato": "Maria", "telefone": "(11) 99999-0000",
    "email": "contato@exemplo.com.br", "observacoes": "Revenda X" }
]</pre>
          <p class="small muted">Só <code>nome_fantasia</code> (ou <code>razao_social</code>) é obrigatório. Aceita até 20.000 clientes por envio.
            Resposta: <code>{"inserted":10,"updated":3,"unchanged":480,"skipped":0,"errors":[]}</code>.
            Para não atualizar os existentes, envie <code>{"clientes":[...],"atualizar":false}</code>.</p>
        </details>
      </div>

      <div class="card pad" id="logmeinCfg">
        <h2>6. LogMeIn Rescue (sessões viram tickets pré-prontos)</h2>
        <p class="muted">Cada sessão iniciada no Rescue chega em <a href="#/logmein">Sessões remotas</a> do técnico, com canal, ID da sessão e cliente já preenchidos.
          O técnico é identificado pelo <b>ID do técnico no LogMeIn</b> do cadastro da <a href="#/usuarios">Equipe</a>.</p>
        <ol>
          <li>No <b>Admin Center</b> do Rescue, selecione o grupo de técnicos e abra a guia <b>Configurações</b> → <b>Exportação de dados da sessão</b>.</li>
          <li>Marque o envio dos dados da sessão para uma URL <b>no início</b> e <b>no fim</b> da sessão, cole o endereço abaixo nas duas e salve.</li>
          <li>Abra uma sessão de teste: ela deve aparecer em "Últimos envios recebidos" logo abaixo.</li>
        </ol>
        <div class="field"><label>Endereço para o LogMeIn (contém um código secreto — não divulgue)</label>
          <div style="display:flex;gap:6px"><input id="lmiUrl" readonly class="mono" style="font-size:12px" value="Carregando…"><button type="button" class="btn" id="lmiCopy">Copiar</button></div></div>
        <div class="actions" style="justify-content:flex-start"><button type="button" class="btn ghost" id="lmiRotate">Gerar novo código (invalida o endereço atual)</button></div>
        <details style="margin-top:12px"><summary><b>Últimos envios recebidos</b> <span id="lmiCount" class="muted small"></span></summary><div id="lmiRecent" class="small" style="margin-top:8px"></div></details>
        <hr style="margin:18px 0;border:0;border-top:1px solid var(--line)">
        <h3>Alerta de sessões paradas <span id="lmaBadge"></span></h3>
        <p class="muted small">Se nenhuma sessão chegar no horário de atendimento pelo tempo definido, os administradores recebem um aviso no topo da
          Central e um e-mail (uma vez por ocorrência). Quando uma sessão volta a chegar, o aviso some e vai um e-mail de "normalizado".</p>
        <div id="lmaStatus" class="small" style="margin-bottom:10px"></div>
        <form id="lmaForm">
          <label class="check"><input type="checkbox" name="enabled" value="1"> Alerta ligado</label>
          <div class="row" style="margin-top:8px">
            <div class="field"><label>Sem sessões por (horas)</label><input name="hours" type="number" min="0.5" max="24" step="0.5" required></div>
            <div class="field"><label>Das</label><input name="start" type="time" required></div>
            <div class="field"><label>Até</label><input name="end" type="time" required></div>
          </div>
          <div class="field"><label>Dias de atendimento</label><div class="lma-days">${['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb']
            .map((d, i) => `<label class="check"><input type="checkbox" name="day" value="${i}"> ${d}</label>`)
            .join('')}</div></div>
          <div class="actions" style="justify-content:flex-start"><button class="btn">Salvar alerta</button></div>
        </form>
        <hr style="margin:18px 0;border:0;border-top:1px solid var(--line)">
        <h3>API de relatórios do Rescue <span id="rscBadge"></span></h3>
        <p class="muted small">Traz para os <a href="#/relatorios?tab=tempo">Relatórios</a> o tempo de espera, a duração das sessões e as <b>desistências</b> (clientes que saíram da fila sem atendimento).
          Atualiza de hora em hora; na primeira vez busca os últimos 60 dias (o Rescue libera um relatório por minuto, então o histórico leva alguns minutos).
          A senha é usada só para gerar o código de acesso e <b>não é guardada</b>.</p>
        <div id="rscStatus" class="small" style="margin-bottom:10px"></div>
        <form id="rscForm" class="row" autocomplete="off">
          <div class="field"><label>E-mail do administrador no Rescue</label><input name="email" type="email" autocomplete="off" required></div>
          <div class="field"><label>Senha do Rescue</label><input name="pwd" type="password" autocomplete="new-password" required></div>
          <div class="field"><label>ID do grupo de técnicos</label><input name="node" inputmode="numeric" pattern="[0-9]+" title="Só números" value="15859053" required></div>
          <div class="field"><label>&nbsp;</label><button class="btn">Conectar</button></div>
        </form>
        <div class="actions" id="rscActions" style="justify-content:flex-start;display:none"><button type="button" class="btn ghost" id="rscSync">Sincronizar agora</button><button type="button" class="btn ghost" id="rscNode">Trocar ID do grupo</button><button type="button" class="btn ghost danger" id="rscOff">Desconectar</button></div>
      </div>

      <div class="card pad" id="cdCfg">
        <h2>7. ConectDesk (sessões viram tickets pré-prontos) <span id="cdBadge"></span></h2>
        <p class="muted">A Central consulta a API do ConectDesk <b>a cada 2 minutos</b>. Cada atendimento vira rascunho em <a href="#/logmein">Sessões remotas</a>
          de cada técnico que passou por ele (reconhecido pelo nome, ou pelo <b>Nome no ConectDesk</b> da <a href="#/usuarios">Equipe</a>); ao terminar, a conversa vai para o ticket.
          Espera, duração, desistências e avaliações entram nos <a href="#/relatorios?tab=tempo">Relatórios</a>. Na primeira vez, traz o histórico de 60 dias (só para os relatórios).</p>
        <ol class="small">
          <li>No <b>Admin do ConectDesk</b>, vá em <b>Configurações → Integrações</b> e crie uma chave chamada "Central de Atendimentos".</li>
          <li>Marque só as permissões <b>Histórico de atendimentos</b> e <b>Conversas (chat)</b>, confirme e copie a chave (ela aparece uma vez só).</li>
          <li>Cole abaixo e clique em <b>Conectar</b>. A chave é testada e guardada no servidor; ela não aparece de novo nesta tela.</li>
        </ol>
        <div id="cdStatus" class="small" style="margin-bottom:10px"></div>
        <form id="cdForm" class="row" autocomplete="off">
          <div class="field" style="flex:2"><label>Chave da API (cdk_…)</label><input name="key" type="password" autocomplete="new-password" required placeholder="cdk_…"></div>
          <div class="field" style="flex:2"><label>Endereço da API</label><input name="base" class="mono" style="font-size:12px" placeholder="https://acs.conectdesk.com.br/api/integracao/v1"></div>
          <div class="field"><label>&nbsp;</label><button class="btn">Conectar</button></div>
        </form>
        <div class="actions" id="cdActions" style="justify-content:flex-start;display:none"><button type="button" class="btn ghost" id="cdSync">Sincronizar agora</button><button type="button" class="btn ghost" id="cdChange">Trocar chave</button><button type="button" class="btn ghost danger" id="cdOff">Desconectar</button></div>
        <div id="cdUnmatched" class="small" style="margin-top:10px"></div>
      </div>
    </div>`;

  // ConectDesk (API de integração, somente leitura)
  const loadCd = () =>
    api('GET', '/api/settings/conectdesk')
      .then((c) => {
        $('#cdBadge').innerHTML = c.connected ? (c.lastError ? '<span class="badge" style="--c:#dc2626">com erro</span>' : '<span class="badge" style="--c:#16a34a">conectado</span>') : '';
        $('#cdForm').style.display = c.connected ? 'none' : '';
        $('#cdActions').style.display = c.connected ? '' : 'none';
        $('#cdForm').base.value = c.base || '';
        $('#cdStatus').innerHTML = c.connected
          ? `Chave <b class="mono">${esc(c.keyHint)}</b> · ${nf(c.rows)} atendimento(s) importado(s)${c.since ? ` desde ${esc(fmt(c.since).slice(0, 10))}` : ''}
             · ${c.running ? '<b>sincronizando…</b>' : c.lastSync ? `última consulta ${esc(fmt(c.lastSync))}` : 'aguardando a primeira consulta'}${c.backfillPending ? ' · buscando o histórico de 60 dias' : ''}
             ${c.draftsFrom ? `<br><span class="muted">Rascunhos para atendimentos iniciados a partir de ${esc(fmt(c.draftsFrom))}.</span>` : ''}
             ${c.lastError ? `<div class="trello-err">Último erro: ${esc(c.lastError)}</div>` : ''}`
          : '<span class="muted">Não conectado.</span>';
        $('#cdUnmatched').innerHTML = c.connected && c.unmatched.length
          ? `<div class="insight warn"><span class="ic">!</span><div><b>Técnicos do ConectDesk sem cadastro na Equipe</b> (as sessões deles não viram rascunho):
              ${c.unmatched.map((x) => `<b>${esc(x.name)}</b>`).join(', ')}. Cadastre a pessoa ou preencha o <b>Nome no ConectDesk</b> em <a href="#/usuarios">Equipe</a>.</div></div>`
          : '';
        if (c.running || c.backfillPending) setTimeout(() => location.hash.startsWith('#/config') && loadCd(), 15000);
      })
      .catch(() => {});
  loadCd();
  $('#cdForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      await busy($('button', f), () => api('POST', '/api/settings/conectdesk', { key: f.key.value, base: f.base.value }));
      f.key.value = '';
      toast('ConectDesk conectado. Os atendimentos começam a chegar em instantes.');
      loadCd();
    } catch (err) {
      f.key.value = '';
      fail(err);
    }
  };
  $('#cdSync').onclick = async (e) => {
    try {
      await busy(e.target, () => api('POST', '/api/settings/conectdesk/sync'));
      toast('Consulta ao ConectDesk iniciada.');
      setTimeout(loadCd, 2000);
    } catch (err) {
      fail(err);
    }
  };
  $('#cdChange').onclick = () => {
    $('#cdForm').style.display = '';
    $('#cdForm').key.focus();
  };
  $('#cdOff').onclick = async (e) => {
    if (!confirm('Desconectar o ConectDesk? A chave é apagada da Central e as consultas param. Os dados já importados continuam nos relatórios.')) return;
    try {
      await busy(e.target, () => api('DELETE', '/api/settings/conectdesk'));
      toast('ConectDesk desconectado. Revogue também a chave no Admin do ConectDesk.');
      loadCd();
    } catch (err) {
      fail(err);
    }
  };

  // Alerta de sessões do LogMeIn paradas
  const lmaForm = $('#lmaForm');
  const fillLma = (a) => {
    lmaForm.enabled.checked = a.config.enabled;
    lmaForm.hours.value = a.config.hours;
    lmaForm.start.value = a.config.start;
    lmaForm.end.value = a.config.end;
    $$('input[name=day]', lmaForm).forEach((c) => (c.checked = a.config.days.includes(Number(c.value))));
    $('#lmaBadge').innerHTML = !a.config.enabled
      ? '<span class="badge" style="--c:#64748b">desligado</span>'
      : a.active
        ? '<span class="badge" style="--c:#dc2626">em alerta</span>'
        : '<span class="badge" style="--c:#16a34a">ligado</span>';
    $('#lmaStatus').innerHTML = `Horário: <b>${esc(a.schedule)}</b> · última sessão recebida: <b>${a.lastReceived ? esc(fmt(a.lastReceived)) : 'nenhuma'}</b>${
      a.active ? ` · <span class="trello-err" style="display:inline">sem sessões desde ${esc(fmt(a.since))}</span>` : ''
    }`;
  };
  api('GET', '/api/settings/lmi-alert').then(fillLma).catch(() => {});
  lmaForm.onsubmit = async (e) => {
    e.preventDefault();
    const body = {
      enabled: lmaForm.enabled.checked,
      hours: Number(lmaForm.hours.value),
      start: lmaForm.start.value,
      end: lmaForm.end.value,
      days: $$('input[name=day]:checked', lmaForm).map((c) => Number(c.value)),
    };
    try {
      fillLma(await busy($('button', lmaForm), () => api('PUT', '/api/settings/lmi-alert', body)));
      toast('Alerta salvo.');
      refreshCounts();
    } catch (err) {
      fail(err);
    }
  };

  // API de relatórios do Rescue (desistências e histórico das sessões)
  const loadRescue = () =>
    api('GET', '/api/settings/rescue')
      .then((c) => {
        $('#rscBadge').innerHTML = c.connected ? '<span class="badge" style="--c:#16a34a">conectada</span>' : c.lastError ? '<span class="badge" style="--c:#dc2626">desconectada</span>' : '';
        $('#rscForm').style.display = c.connected ? 'none' : '';
        $('#rscActions').style.display = c.connected ? '' : 'none';
        $('#rscStatus').innerHTML = c.connected
          ? `Conta <b>${esc(c.email || '—')}</b> · grupo <b class="mono">${esc(c.node || '—')}</b> · ${c.rows} registro(s) importado(s)
             · ${c.running ? '<b>sincronizando…</b>' : c.lastSync ? `última sincronização ${esc(fmt(c.lastSync))}` : 'aguardando a primeira sincronização'}${c.backfillPending ? ' · buscando o histórico de 60 dias' : ''}
             ${c.lastError ? `<div class="trello-err">Último erro: ${esc(c.lastError)}</div>` : ''}`
          : c.lastError
            ? `<div class="trello-err">${esc(c.lastError)}</div>`
            : '<span class="muted">Não conectada.</span>';
        if (c.running) setTimeout(() => location.hash.startsWith('#/config') && loadRescue(), 15000);
      })
      .catch(() => {});
  loadRescue();
  $('#rscForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      await busy($('button', f), () => api('POST', '/api/settings/rescue', { email: f.email.value, pwd: f.pwd.value, node: f.node.value }));
      f.pwd.value = '';
      toast('API do Rescue conectada. Os dados chegam em alguns minutos.');
      loadRescue();
    } catch (err) {
      f.pwd.value = '';
      fail(err);
    }
  };
  $('#rscSync').onclick = async (e) => {
    try {
      await busy(e.target, () => api('POST', '/api/settings/rescue/sync'));
      toast('Sincronização iniciada.');
      setTimeout(loadRescue, 1500);
    } catch (err) {
      fail(err);
    }
  };
  $('#rscNode').onclick = async () => {
    const node = prompt('ID do grupo de técnicos no Rescue (só números):');
    if (!node) return;
    try {
      await api('PUT', '/api/settings/rescue/node', { node });
      toast('ID do grupo atualizado.');
      loadRescue();
    } catch (err) {
      fail(err);
    }
  };
  $('#rscOff').onclick = async (e) => {
    if (!confirm('Desconectar a API do Rescue? Os dados já importados continuam nos relatórios.')) return;
    try {
      await busy(e.target, () => api('DELETE', '/api/settings/rescue'));
      toast('API do Rescue desconectada.');
      loadRescue();
    } catch (err) {
      fail(err);
    }
  };

  // LogMeIn Rescue
  const loadLogmein = () =>
    api('GET', '/api/logmein/config')
      .then((c) => {
        $('#lmiUrl').value = c.url;
        $('#lmiCount').textContent = `(${c.recent.length})`;
        $('#lmiRecent').innerHTML = c.recent.length
          ? c.recent
              .map(
                (r) => `<div class="cat-item"><b class="mono">${esc(r.session_id)}</b> · ${esc(fmt(r.started_at))} · técnico ${esc(r.user_name || `ID ${r.tech_id || '?'} sem cadastro`)}
                  · ${esc({ pendente: 'aguardando registro', convertido: `ticket ${r.ticket_number}`, descartado: 'descartada', ignorado: 'ignorada (técnico sem ID na Equipe)' }[r.status] || r.status)}${r.ended_at ? ' · encerrada' : ''}
                  <pre class="code" style="margin:6px 0 0;max-height:160px">${esc(Object.entries(r.raw).filter(([, v]) => v).map(([k, v]) => `${k}: ${String(v).slice(0, 200)}`).join('\n'))}</pre></div>`
              )
              .join('')
          : '<span class="muted">Nenhum envio recebido ainda.</span>';
        // Tentativas com o código errado ou faltando: indicam endereço colado errado no LogMeIn.
        $('#lmiRecent').innerHTML += c.rejected.length
          ? `<div class="box-warn card pad" style="margin-top:10px"><b>Tentativas recusadas (código do endereço não confere):</b>
              ${c.rejected.map((r) => `<div>${esc(fmt(r.at))} · código com ${r.code_length} caracteres${r.code_length ? (r.start_matches ? ' (o início confere: provavelmente cortado ou com algo a mais)' : ' (diferente do atual)') : ' (sem código)'} · campos: ${esc(r.fields.join(', ') || '—')}</div>`).join('')}
              <div class="muted">Copie de novo o endereço acima e cole nos dois campos do LogMeIn.</div></div>`
          : '';
      })
      .catch(() => {});
  loadLogmein();
  $('#lmiCopy').onclick = () => navigator.clipboard.writeText($('#lmiUrl').value).then(() => toast('Endereço copiado.'), () => ($('#lmiUrl').select(), toast('Selecionado: use Ctrl+C.')));
  $('#lmiRotate').onclick = async (e) => {
    if (!confirm('Gerar um novo código? O endereço atual para de funcionar e precisa ser trocado no LogMeIn.')) return;
    try {
      await busy(e.target, () => api('POST', '/api/logmein/config/rotate'));
      toast('Novo endereço gerado. Atualize no LogMeIn.');
      loadLogmein();
    } catch (err) {
      fail(err);
    }
  };

  // E-mails (Brevo)
  const mailForm = $('#mailForm');
  const loadMail = () =>
    api('GET', '/api/settings/email')
      .then((m) => {
        $('#mailBadge').innerHTML = m.configured ? '<span class="badge" style="--c:#16a34a">configurado</span>' : '';
        mailForm.senderEmail.value = m.senderEmail || '';
        mailForm.senderName.value = m.senderName || '';
        $('#mailKeyHint').textContent = m.fromEnv ? '(definida no servidor)' : m.keySet ? '(já salva — preencha só para trocar)' : '';
        mailForm.key.disabled = m.fromEnv;
        $('#mailTest').disabled = !m.configured;
        const byTeam = TEAM_OPTS.map(([k, l]) => `${l}: ${m.teams.filter((u) => String(u.teams).split(',').includes(k)).map((u) => esc(u.name)).join(', ') || '<i>ninguém marcado</i>'}`);
        $('#mailTeams').innerHTML = `Recebem hoje — ${byTeam.join(' · ')}`;
      })
      .catch(() => {});
  loadMail();
  mailForm.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await busy($('button[type=submit]', mailForm), () => api('PUT', '/api/settings/email', formData(mailForm)));
      mailForm.key.value = '';
      toast(`Brevo conectado (${r.account}).`);
      await loadMail();
    } catch (err) {
      fail(err);
    }
  };
  $('#mailTest').onclick = (e) =>
    busy(e.target, () => api('POST', '/api/settings/email/test'))
      .then((r) => toast(`E-mail de teste enviado para ${r.to}.`))
      .catch(fail);

  api('GET', '/api/settings/integration')
    .then((s) => {
      $('#apiTokenStatus').textContent = s.hasToken ? `Token ativo, gerado em ${fmt(s.createdAt)}. Gerar outro invalida o anterior.` : 'Nenhum token gerado ainda.';
      if (s.hasToken) $('#apiToken').textContent = 'Gerar novo token (substitui o atual)';
    })
    .catch(() => {});
  $('#apiToken').onclick = async (e) => {
    if ($('#apiToken').textContent.includes('substitui') && !confirm('O token atual deixará de funcionar. Continuar?')) return;
    try {
      const { token } = await busy(e.target, () => api('POST', '/api/settings/integration/token'));
      $('#apiTokenShow').innerHTML = `<div class="card pad box-warn" style="margin-top:10px">
        <b>Copie agora — este token não será mostrado de novo:</b>
        <div style="display:flex;gap:8px;margin-top:6px"><input id="apiTokenValue" readonly value="${esc(token)}" class="mono"><button class="btn ghost" id="apiTokenCopy">Copiar</button></div></div>`;
      $('#apiTokenCopy').onclick = () => navigator.clipboard.writeText(token).then(() => toast('Token copiado.'));
      $('#apiTokenStatus').textContent = 'Token ativo, gerado agora.';
    } catch (err) {
      fail(err);
    }
  };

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
  $$('.board-form').forEach(
    (form) =>
      (form.onsubmit = async (e) => {
        e.preventDefault();
        const d = { ...formData(form), sector_id: form.dataset.sector };
        if (!d.existingBoardId) delete d.existingBoardId;
        try {
          const b = await busy($('button', form), () => api('POST', '/api/settings/trello/board', d));
          toast(`Quadro "${b.name}" pronto.`);
          pageConfig(main);
        } catch (err) {
          fail(err);
        }
      })
  );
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
