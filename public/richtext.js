// Editor de texto com formatação para a descrição do problema.
// O texto é guardado em Markdown (o mesmo formato que o Trello exibe no card), então negrito, títulos, listas
// etc. aparecem iguais na plataforma e no Trello. A exibição converte Markdown -> HTML escapando tudo antes
// (nenhum HTML digitado ou colado é executado).
(function () {
  const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const SAFE_URL = /^(https?:\/\/|mailto:)/i;

  // ---------- Markdown -> HTML (subconjunto: títulos, listas, citação, código, negrito, itálico, tachado, link) ----------
  function inline(text) {
    const keep = [];
    const hold = (html) => `\u0000${keep.push(html) - 1}\u0000`;
    // Caracteres escapados com "\" ficam literais; depois todo o resto é escapado como HTML.
    let s = escHtml(String(text ?? '').replace(/\\([\\`*_~\[\]#>+\-.!()])/g, (_, c) => hold(escHtml(c))));
    s = s.replace(/`([^`\n]+)`/g, (_, c) => hold(`<code>${c}</code>`));
    s = s.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (m, label, url) => {
      const raw = url.replace(/&amp;/g, '&');
      return SAFE_URL.test(raw) ? hold(`<a href="${escHtml(raw)}" target="_blank" rel="noopener">`) + label + hold('</a>') : m;
    });
    s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1<strong>$2</strong>');
    s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<s>$1</s>');
    s = s.replace(/\*(?=\S)([^*\n]*?\S)\*/g, '<em>$1</em>');
    s = s.replace(/(^|[^\w])_(?=\S)([^_\n]*?\S)_(?!\w)/g, '$1<em>$2</em>');
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[Number(i)]);
  }

  const BLOCK_START = /^(#{1,6}\s|>|```|[-*+]\s|\d+[.)]\s)/;
  function toHtml(md) {
    const lines = String(md ?? '').replace(/\r\n?/g, '\n').split('\n');
    let html = '';
    let i = 0;
    while (i < lines.length) {
      const l = lines[i];
      let m;
      if (!l.trim()) {
        i++;
        continue;
      }
      if (/^```/.test(l)) {
        const buf = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
        i++;
        html += `<pre><code>${escHtml(buf.join('\n'))}</code></pre>`;
      } else if ((m = l.match(/^(#{1,6})\s+(.*)$/))) {
        const n = Math.min(3, m[1].length);
        html += `<h${n}>${inline(m[2].replace(/\s+#+\s*$/, ''))}</h${n}>`;
        i++;
      } else if (/^>/.test(l)) {
        const buf = [];
        while (i < lines.length && /^>/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
        html += `<blockquote>${toHtml(buf.join('\n'))}</blockquote>`;
      } else if (/^[-*+]\s+/.test(l)) {
        const items = [];
        while (i < lines.length && /^[-*+]\s+/.test(lines[i])) items.push(lines[i++].replace(/^[-*+]\s+/, ''));
        html += `<ul>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</ul>`;
      } else if (/^\d+[.)]\s+/.test(l)) {
        const items = [];
        while (i < lines.length && /^\d+[.)]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\d+[.)]\s+/, ''));
        html += `<ol>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</ol>`;
      } else {
        const buf = [];
        while (i < lines.length && lines[i].trim() && !(buf.length && BLOCK_START.test(lines[i]))) buf.push(lines[i++]);
        html += `<p>${buf.map(inline).join('<br>')}</p>`;
      }
    }
    return html;
  }

  // ---------- HTML do editor -> Markdown ----------
  const BLOCKS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'TABLE', 'TR', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER']);
  const escMd = (t) => t.replace(/([\\`*_~\[\]])/g, '\\$1');
  const wrap = (text, mark) =>
    text
      .split('\n')
      .map((line) => {
        const m = line.match(/^(\s*)([\s\S]*?)(\s*)$/);
        return m[2] ? `${m[1]}${mark}${m[2]}${mark}${m[3]}` : line;
      })
      .join('\n');

  function inlineMd(node) {
    let s = '';
    for (const n of node.childNodes) {
      if (n.nodeType === 3) {
        s += escMd(n.nodeValue.replace(/ /g, ' ').replace(/[\r\n]+/g, ' '));
        continue;
      }
      if (n.nodeType !== 1) continue;
      const tag = n.tagName;
      const st = n.style || {};
      if (tag === 'BR') s += '\n';
      else if (tag === 'IMG') continue;
      else if (tag === 'CODE' && n.parentNode && n.parentNode.tagName !== 'PRE') s += '`' + n.textContent.replace(/`/g, "'") + '`';
      else if (BLOCKS.has(tag)) s += '\n' + inlineMd(n).trim() + '\n';
      else {
        let inner = inlineMd(n);
        if (tag === 'A' && SAFE_URL.test(n.getAttribute('href') || '') && inner.trim())
          inner = `[${inner.trim()}](${n.getAttribute('href').replace(/[()\s]/g, encodeURIComponent)})`;
        if (tag === 'B' || tag === 'STRONG' || /^(bold|bolder|[6-9]00)$/.test(st.fontWeight)) inner = wrap(inner, '**');
        if (tag === 'I' || tag === 'EM' || st.fontStyle === 'italic') inner = wrap(inner, '*');
        if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL' || /line-through/.test(st.textDecoration || st.textDecorationLine || '')) inner = wrap(inner, '~~');
        s += inner;
      }
    }
    return s;
  }

  // Linhas de parágrafo que começariam um bloco em Markdown (#, >, -, 1.) recebem "\" para continuarem texto.
  const guardLine = (line) => line.replace(/^(\s*)([#>+-])(?=\s|$)/, '$1\\$2').replace(/^(\s*)(\d+)([.)])(?=\s|$)/, '$1$2\\$3');

  function blocksMd(node, out) {
    let buf = '';
    const flush = () => {
      const text = buf.replace(/^\n+|\n+$/g, '');
      if (text.trim()) out.push(text.split('\n').map(guardLine).join('\n'));
      buf = '';
    };
    for (const n of node.childNodes) {
      if (n.nodeType === 1 && BLOCKS.has(n.tagName)) {
        flush();
        const tag = n.tagName;
        if (/^H[1-6]$/.test(tag)) {
          const text = inlineMd(n).replace(/\n+/g, ' ').trim();
          if (text) out.push('#'.repeat(Math.min(3, Number(tag[1]))) + ' ' + text);
        } else if (tag === 'UL' || tag === 'OL') {
          let k = 1;
          const items = [...n.children]
            .filter((li) => li.tagName === 'LI')
            .map((li) => inlineMd(li).replace(/\n+/g, ' ').trim())
            .filter(Boolean)
            .map((t) => (tag === 'OL' ? `${k++}. ` : '- ') + t);
          if (items.length) out.push(items.join('\n'));
        } else if (tag === 'BLOCKQUOTE') {
          const sub = [];
          blocksMd(n, sub);
          if (sub.length) out.push(sub.join('\n\n').split('\n').map((l) => '> ' + l).join('\n'));
        } else if (tag === 'PRE') {
          if (n.textContent.trim()) out.push('```\n' + n.textContent.replace(/```/g, "'''").replace(/\n+$/, '') + '\n```');
        } else blocksMd(n, out);
      } else buf += n.nodeType === 3 ? escMd(n.nodeValue.replace(/ /g, ' ')) : inlineMd({ childNodes: [n] });
    }
    flush();
  }

  function fromHtml(root) {
    const out = [];
    blocksMd(root, out);
    return out.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  // Texto puro (sem marcações) — usado para checar se está vazio.
  const toPlain = (md) =>
    String(md ?? '')
      .replace(/^```.*$/gm, '')
      .replace(/^(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/(\*\*|__|~~|`|\*|_)/g, '')
      .replace(/\\(.)/g, '$1')
      .trim();

  // ---------- editor ----------
  const ICONS = {
    bold: '<path d="M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z"/>',
    italic: '<path d="M10 5h8M6 19h8M14 5l-4 14"/>',
    strike: '<path d="M4 12h16M16 6.5A4 4 0 0 0 12.5 5h-1A3.5 3.5 0 0 0 8 8.5c0 1.4.8 2.3 2 2.9M8 17.5A4 4 0 0 0 11.5 19h1a3.5 3.5 0 0 0 3.5-3.5c0-.6-.1-1.1-.4-1.5"/>',
    ul: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
    ol: '<path d="M10 6h10M10 12h10M10 18h10M4 5h1v4M4 9h2M4 14.5c0-.8.7-1.5 1.5-1.5S7 13.7 7 14.5c0 1-3 2-3 3.5h3"/>',
    quote: '<path d="M7 7H4v5h3v-1.5C7 9 6 8 5 8M17 7h-3v5h3v-1.5c0-1.5-1-2.5-2-2.5"/><path d="M4 16h16M4 20h10"/>',
    code: '<path d="M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    clear: '<path d="M6 5h12M12 5l-3 14M4 20l16-16"/>',
    undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
    redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>',
  };
  const icon = (k) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[k]}</svg>`;
  const BTN = [
    ['bold', 'Negrito (Ctrl+B)'],
    ['italic', 'Itálico (Ctrl+I)'],
    ['strike', 'Tachado'],
    '|',
    ['ul', 'Lista com marcadores'],
    ['ol', 'Lista numerada'],
    ['quote', 'Citação'],
    ['code', 'Código / mensagem de erro'],
    ['link', 'Inserir link'],
    '|',
    ['clear', 'Limpar formatação'],
    ['undo', 'Desfazer (Ctrl+Z)'],
    ['redo', 'Refazer (Ctrl+Y)'],
  ];

  function editor(host, opts = {}) {
    host.classList.add('rte');
    host.innerHTML = `
      <div class="rte-bar" role="toolbar" aria-label="Formatação do texto">
        <select class="rte-size" title="Tamanho do texto" aria-label="Tamanho do texto">
          <option value="P">Texto normal</option><option value="H1">Título grande</option><option value="H2">Título médio</option><option value="H3">Título pequeno</option>
        </select>
        ${BTN.map((b) => (b === '|' ? '<span class="rte-sep"></span>' : `<button type="button" data-cmd="${b[0]}" title="${b[1]}" aria-label="${b[1]}">${icon(b[0])}</button>`)).join('')}
      </div>
      <div class="rte-area md" contenteditable="true" role="textbox" aria-multiline="true" spellcheck="true"
        aria-label="${escHtml(opts.label || 'Texto')}" data-placeholder="${escHtml(opts.placeholder || '')}"></div>`;
    const area = host.querySelector('.rte-area');
    const size = host.querySelector('.rte-size');
    area.innerHTML = toHtml(opts.markdown || '');
    try {
      document.execCommand('defaultParagraphSeparator', false, 'p');
      document.execCommand('styleWithCSS', false, false);
    } catch {}

    const exec = (cmd, val) => {
      area.focus();
      document.execCommand(cmd, false, val);
      sync();
    };
    const inCode = () => {
      const sel = getSelection();
      const n = sel && sel.anchorNode;
      return n && (n.nodeType === 1 ? n : n.parentNode).closest && (n.nodeType === 1 ? n : n.parentNode).closest('code');
    };
    const actions = {
      bold: () => exec('bold'),
      italic: () => exec('italic'),
      strike: () => exec('strikeThrough'),
      ul: () => exec('insertUnorderedList'),
      ol: () => exec('insertOrderedList'),
      quote: () => exec('formatBlock', document.queryCommandValue('formatBlock').toLowerCase() === 'blockquote' ? 'P' : 'BLOCKQUOTE'),
      code: () => {
        const sel = getSelection();
        const text = sel ? sel.toString() : '';
        if (text.includes('\n')) exec('insertHTML', `<pre>${escHtml(text)}</pre><p><br></p>`);
        else exec('insertHTML', `<code>${escHtml(text || 'código')}</code>&#8203;`);
      },
      link: () => {
        const sel = getSelection();
        const range = sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
        const url = prompt('Endereço do link (https://…):', 'https://');
        if (!url || !SAFE_URL.test(url.trim())) return;
        area.focus();
        if (range) {
          sel.removeAllRanges();
          sel.addRange(range);
        }
        if (sel && sel.toString()) exec('createLink', url.trim());
        else exec('insertHTML', `<a href="${escHtml(url.trim())}">${escHtml(url.trim())}</a>`);
      },
      clear: () => {
        exec('removeFormat');
        exec('unlink');
        exec('formatBlock', 'P');
      },
      undo: () => exec('undo'),
      redo: () => exec('redo'),
    };
    host.querySelector('.rte-bar').addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) e.preventDefault(); // mantém a seleção do texto
    });
    host.querySelectorAll('[data-cmd]').forEach((b) => (b.onclick = () => actions[b.dataset.cmd]()));
    size.onchange = () => exec('formatBlock', size.value);

    // Botões acesos conforme o trecho onde está o cursor.
    function sync() {
      if (!area.contains(getSelection()?.anchorNode)) return;
      for (const [cmd, q] of [['bold', 'bold'], ['italic', 'italic'], ['strike', 'strikeThrough'], ['ul', 'insertUnorderedList'], ['ol', 'insertOrderedList']]) {
        let on = false;
        try {
          on = document.queryCommandState(q);
        } catch {}
        const b = host.querySelector(`[data-cmd="${cmd}"]`);
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
      }
      const block = (document.queryCommandValue('formatBlock') || '').toUpperCase();
      size.value = ['H1', 'H2', 'H3'].includes(block) ? block : 'P';
      host.querySelector('[data-cmd="quote"]').classList.toggle('on', block === 'BLOCKQUOTE');
      host.querySelector('[data-cmd="code"]').classList.toggle('on', !!inCode());
      host.classList.toggle('empty', !toPlain(fromHtml(area)));
    }
    document.addEventListener('selectionchange', sync);
    area.addEventListener('input', sync);

    // Colar: imagens viram anexo (tratado por quem usa o editor); texto entra com a formatação básica preservada.
    area.addEventListener('paste', (e) => {
      const dt = e.clipboardData;
      if (!dt) return;
      const html = dt.getData('text/html');
      const text = dt.getData('text/plain');
      if (!html && !text) return; // só arquivos (print): o picker de anexos cuida
      e.preventDefault();
      if (html) {
        const tmp = document.createElement('div');
        tmp.innerHTML = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|meta|link|title|head)[\s\S]*?<\/\1>/gi, '');
        document.execCommand('insertHTML', false, toHtml(fromHtml(tmp)) || escHtml(text).replace(/\n/g, '<br>'));
      } else document.execCommand('insertText', false, text);
      sync();
    });
    // Arquivos arrastados para o texto viram anexo (em vez de imagem solta dentro do texto).
    area.addEventListener('drop', (e) => {
      if (e.dataTransfer && e.dataTransfer.files.length) {
        e.preventDefault();
        if (opts.onFiles) opts.onFiles(e.dataTransfer.files);
      }
    });
    sync();

    return {
      el: area,
      getMarkdown: () => fromHtml(area),
      isEmpty: () => !toPlain(fromHtml(area)),
      focus: () => area.focus(),
      destroy: () => document.removeEventListener('selectionchange', sync),
    };
  }

  const api = { editor, toHtml, fromHtml, toPlain };
  // No navegador vira window.RichText; no servidor (Node) é usado para montar o e-mail (toHtml/toPlain).
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.RichText = api;
})();
