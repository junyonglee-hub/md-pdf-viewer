(() => {
  'use strict';

  const $ = (s) => document.querySelector(s);
  let content = null;            // the active tab's <article>
  const scroller = $('#scroller');
  const tocEl = $('#toc');
  const host = window.chrome && window.chrome.webview ? window.chrome.webview : null;
  const send = (msg) => { if (host) host.postMessage(JSON.stringify(msg)); };

  const store = {
    get(k, d) { try { const v = localStorage.getItem('mdv.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('mdv.' + k, JSON.stringify(v)); } catch (e) { /* ignore */ } },
  };

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isRelative = (v) => !!v && !/^([a-z][a-z0-9+.-]*:|\/\/|#|\/)/i.test(v);

  // ================= Markdown + math =================

  let katexMacros = {};
  let slugCounts = {};
  let fnOrder = [];
  let fnDefs = {};

  function tex(src, display) {
    try {
      return katex.renderToString(src, {
        displayMode: display, throwOnError: false, strict: 'ignore', trust: false,
        macros: katexMacros, globalGroup: true, output: 'htmlAndMathml',
      });
    } catch (e) {
      return `<code class="math-error" title="${esc(e.message)}">${esc(src)}</code>`;
    }
  }

  function slug(raw) {
    let s = String(raw).toLowerCase().trim()
      .replace(/<[^>]+>/g, '')
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s+/g, '-') || 'section';
    if (slugCounts[s] != null) s += '-' + (++slugCounts[s]); else slugCounts[s] = 0;
    return s;
  }

  const mathBlock = {
    name: 'mathBlock',
    level: 'block',
    start(src) {
      const m = /(?:^|\n) {0,3}(?:\$\$|\\\[|\\begin\{)/.exec(src);
      return m ? m.index + (m[0][0] === '\n' ? 1 : 0) : undefined;
    },
    tokenizer(src) {
      const m = /^ {0,3}\$\$([\s\S]+?)\$\$[ \t]*(?:\n+|$)/.exec(src)
        || /^ {0,3}\\\[([\s\S]+?)\\\][ \t]*(?:\n+|$)/.exec(src)
        || /^ {0,3}(\\begin\{([a-zA-Z]+\*?)\}[\s\S]+?\\end\{\2\})[ \t]*(?:\n+|$)/.exec(src);
      if (m) return { type: 'mathBlock', raw: m[0], text: m[1].trim() };
    },
    renderer(t) { return `<div class="math-display">${tex(t.text, true)}</div>\n`; },
  };

  const mathInline = {
    name: 'mathInline',
    level: 'inline',
    start(src) {
      const i = src.search(/\\?\$|\\[(\[]/);
      return i < 0 ? undefined : i;
    },
    tokenizer(src) {
      let m;
      if ((m = /^\$\$((?:\\[\s\S]|[^$\\])+?)\$\$/.exec(src))) return { type: 'mathInline', raw: m[0], text: m[1], display: true };
      if ((m = /^\\\(([\s\S]+?)\\\)/.exec(src))) return { type: 'mathInline', raw: m[0], text: m[1], display: false };
      // \[...\] inline only when it plainly looks like math (so "\[1\]" stays a literal "[1]")
      if ((m = /^\\\[([\s\S]+?)\\\]/.exec(src)) && /[\\^_=]/.test(m[1])) return { type: 'mathInline', raw: m[0], text: m[1], display: true };
      // $...$ — no space just inside the dollars, not followed by a digit ("$5 and $10" stays text)
      if ((m = /^\$(?![\s$])((?:\\[\s\S]|[^\\$\n]|\n(?!\n))+?)(?<![\s\\])\$(?!\d)/.exec(src))) return { type: 'mathInline', raw: m[0], text: m[1], display: false };
    },
    renderer(t) {
      return t.display ? `<span class="math-display">${tex(t.text, true)}</span>` : tex(t.text, false);
    },
  };

  const footnoteRef = {
    name: 'footnoteRef',
    level: 'inline',
    start(src) { const i = src.indexOf('[^'); return i < 0 ? undefined : i; },
    tokenizer(src) {
      const m = /^\[\^([^\]\s]+)\](?!:)/.exec(src);
      if (m) return { type: 'footnoteRef', raw: m[0], id: m[1] };
    },
    renderer(t) {
      let n = fnOrder.indexOf(t.id);
      if (n < 0) { fnOrder.push(t.id); n = fnOrder.length - 1; }
      const id = esc(t.id);
      return `<sup class="fn"><a href="#fn-${id}" id="fnref-${id}">${n + 1}</a></sup>`;
    },
  };

  const footnoteDef = {
    name: 'footnoteDef',
    level: 'block',
    start(src) { const m = /(?:^|\n)\[\^[^\]\s]+\]:/.exec(src); return m ? m.index + (m[0][0] === '\n' ? 1 : 0) : undefined; },
    tokenizer(src) {
      const m = /^\[\^([^\]\s]+)\]:[ \t]+([^\n]*(?:\n(?: {2,}|\t)[^\n]*)*)(?:\n+|$)/.exec(src);
      if (m) return { type: 'footnoteDef', raw: m[0], id: m[1], tokens: this.lexer.inlineTokens(m[2].replace(/\n\s+/g, ' ')) };
    },
    renderer(t) { fnDefs[t.id] = this.parser.parseInline(t.tokens); return ''; },
  };

  marked.use({
    gfm: true,
    extensions: [mathBlock, mathInline, footnoteRef, footnoteDef],
    renderer: {
      code(code, info) {
        const lang = (info || '').trim().split(/\s+/)[0].toLowerCase();
        if (lang === 'mermaid') return `<pre class="mermaid">${esc(code)}</pre>\n`;
        if (lang === 'math' || lang === 'katex') return `<div class="math-display">${tex(code, true)}</div>\n`;
        let html = esc(code);
        if (lang && window.hljs && hljs.getLanguage(lang)) {
          try { html = hljs.highlight(code, { language: lang, ignoreIllegals: true }).value; } catch (e) { /* plain */ }
        }
        return `<div class="code-block"><div class="code-head"><span>${esc(lang || 'text')}</span>`
          + `<button class="copy" type="button">Copy</button></div><pre><code class="hljs">${html}</code></pre></div>\n`;
      },
      heading(text, level, raw) {
        const id = slug(raw);
        return `<h${level} id="${esc(id)}"><a class="anchor" href="#${esc(id)}" aria-hidden="true">#</a>${text}</h${level}>\n`;
      },
    },
  });

  function footnotesHtml() {
    const ids = fnOrder.concat(Object.keys(fnDefs).filter((k) => !fnOrder.includes(k)));
    if (!ids.length) return '';
    const items = ids.map((id) => {
      const e = esc(id);
      const back = fnOrder.includes(id) ? ` <a class="fn-back" href="#fnref-${e}" aria-label="Back">↩</a>` : '';
      return `<li id="fn-${e}"><p>${fnDefs[id] != null ? fnDefs[id] : '<em>missing footnote</em>'}</p>${back}</li>`;
    });
    return `<section class="footnotes"><ol>${items.join('')}</ol></section>`;
  }

  function postProcess(frag, stamp, base) {
    // Light sanitising of raw HTML in the document
    frag.querySelectorAll('script, iframe, object, embed, base, meta, link').forEach((n) => n.remove());
    frag.querySelectorAll('*').forEach((el) => {
      for (const a of Array.from(el.attributes)) {
        if (/^on/i.test(a.name) || (/^(href|src|xlink:href)$/i.test(a.name) && /^\s*javascript:/i.test(a.value))) el.removeAttribute(a.name);
      }
    });
    // Relative images resolve against the document's own folder
    frag.querySelectorAll('img[src], video[src], source[src]').forEach((el) => {
      const v = el.getAttribute('src');
      if (base && isRelative(v)) {
        const u = new URL(v, base);
        u.searchParams.set('v', stamp);
        el.setAttribute('src', u.href);
      }
    });
    frag.querySelectorAll('img').forEach((img) => { img.loading = 'lazy'; });
    frag.querySelectorAll('table').forEach((t) => {
      const w = document.createElement('div');
      w.className = 'table-wrap';
      t.replaceWith(w);
      w.appendChild(t);
    });
    frag.querySelectorAll('li > input[type=checkbox]:first-child').forEach((cb) => {
      cb.parentElement.classList.add('task-list-item');
      cb.parentElement.parentElement.classList.add('contains-task-list');
    });
    // GitHub-style callouts:  > [!NOTE]
    frag.querySelectorAll('blockquote').forEach((bq) => {
      const p = bq.firstElementChild;
      if (!p || p.tagName !== 'P') return;
      const m = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i.exec(p.innerHTML);
      if (!m) return;
      const kind = m[1].toLowerCase();
      p.innerHTML = p.innerHTML.slice(m[0].length);
      if (!p.innerHTML.trim()) p.remove();
      bq.classList.add('callout', kind);
      const title = document.createElement('div');
      title.className = 'callout-title';
      title.textContent = kind;
      bq.prepend(title);
    });
  }

  // ================= Rendering =================
  // Every tab keeps its own rendered <article> inside the scroller; only the active one is shown.
  // Lookups by id are scoped to the active article, because hidden tabs can hold the same heading ids.

  const byId = (id) => (content ? content.querySelector('#' + CSS.escape(id)) : null);

  function render(t, keepScroll) {
    if (!keepScroll) t.scrollTop = 0;
    katexMacros = {}; slugCounts = {}; fnOrder = []; fnDefs = {};

    let body = t.text.replace(/^﻿/, '');
    let front = '';
    const fm = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(body);
    if (fm) {
      front = `<details class="frontmatter"><summary>Front matter</summary><pre>${esc(fm[1])}</pre></details>`;
      body = body.slice(fm[0].length);
    }

    let html;
    try {
      html = front + marked.parse(body) + footnotesHtml();
    } catch (e) {
      html = `<div class="error-box">Could not render this document:\n${esc(e.message)}</div><pre>${esc(t.text)}</pre>`;
    }
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    postProcess(tpl.content, Date.now(), t.base);
    t.el.replaceChildren(tpl.content);
    // mermaid needs a visible element to measure text, so diagrams in background tabs wait until shown
    t.mermaidPending = !!t.el.querySelector('pre.mermaid');
    if (t === active) showActive();
  }

  // Called when the active tab was just shown or re-rendered
  function showActive() {
    const t = active;
    buildToc();
    scroller.scrollTop = t.scrollTop;
    if (t.mermaidPending) {
      t.mermaidPending = false;
      const st = t.scrollTop, stamp = ++t.mermaidStamp;
      renderMermaid(t.el).then(() => { if (st > 0 && active === t && t.mermaidStamp === stamp) scroller.scrollTop = st; });
    }
  }

  let mermaidLoading = null;
  function loadMermaid() {
    if (!mermaidLoading) {
      mermaidLoading = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'lib/mermaid.min.js';
        s.onload = resolve;
        s.onerror = reject;
        document.head.appendChild(s);
      });
    }
    return mermaidLoading;
  }

  async function renderMermaid(el) {
    const nodes = el.querySelectorAll('pre.mermaid');
    if (!nodes.length) return;
    try {
      await loadMermaid();
      mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: isDark() ? 'dark' : 'default', fontFamily: 'Segoe UI, Malgun Gothic, sans-serif' });
      await mermaid.run({ nodes, suppressErrors: true });
    } catch (e) {
      console.warn('mermaid', e);
    }
  }

  // ================= Table of contents =================

  let headings = [];

  function buildToc() {
    headings = content ? Array.from(content.querySelectorAll('h1, h2, h3, h4')) : [];
    tocEl.replaceChildren();
    if (headings.length < 2) {
      headings = [];
      document.body.classList.add('toc-empty');
      applyTocVisibility();
      return;
    }
    document.body.classList.remove('toc-empty');
    const title = document.createElement('div');
    title.className = 'toc-title';
    title.textContent = 'Contents';
    tocEl.appendChild(title);
    const minLevel = Math.min(...headings.map((h) => +h.tagName[1]));
    for (const h of headings) {
      const clone = h.cloneNode(true);
      clone.querySelectorAll('.anchor, .katex-mathml, sup.fn').forEach((n) => n.remove());
      const a = document.createElement('a');
      a.href = '#' + h.id;
      a.textContent = clone.textContent.trim();
      a.title = a.textContent;
      a.className = 'l' + (+h.tagName[1] - minLevel + 1);
      a.dataset.target = h.id;
      tocEl.appendChild(a);
    }
    applyTocVisibility();
    updateActiveToc();
  }

  let tocRaf = 0;
  function updateActiveToc() {
    tocRaf = 0;
    if (!headings.length) return;
    const top = scroller.getBoundingClientRect().top + 90;
    let current = headings[0];
    for (const h of headings) {
      if (h.getBoundingClientRect().top <= top) current = h; else break;
    }
    if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4) current = headings[headings.length - 1];
    let activeLink = null;
    tocEl.querySelectorAll('a').forEach((a) => {
      const on = a.dataset.target === current.id;
      a.classList.toggle('active', on);
      if (on) activeLink = a;
    });
    if (activeLink) {
      const r = activeLink.getBoundingClientRect(), t = tocEl.getBoundingClientRect();
      if (r.top < t.top + 30 || r.bottom > t.bottom - 30) tocEl.scrollTop += r.top - t.top - t.height / 3;
    }
  }
  scroller.addEventListener('scroll', () => { if (!tocRaf) tocRaf = requestAnimationFrame(updateActiveToc); }, { passive: true });

  let tocWanted = store.get('toc', true);
  function applyTocVisibility() {
    const show = tocWanted && !document.body.classList.contains('toc-empty');
    document.body.classList.toggle('toc-hidden', !show);
    $('#btn-toc').classList.toggle('on', show);
  }
  function toggleToc() { tocWanted = !tocWanted; store.set('toc', tocWanted); applyTocVisibility(); }

  // ================= Theme, size, width =================

  const themeModes = ['auto', 'light', 'dark'];
  let themeMode = store.get('theme', 'auto');
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const isDark = () => document.documentElement.dataset.theme === 'dark';

  function applyTheme(rerender) {
    const dark = themeMode === 'dark' || (themeMode === 'auto' && mq.matches);
    const changed = isDark() !== dark;
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    $('#hl-light').disabled = dark;
    $('#hl-dark').disabled = !dark;
    $('#btn-theme').title = 'Theme: ' + themeMode + ' (click to change)';
    send({ type: 'theme', dark });
    if (!rerender || !changed) return;
    // Mermaid diagrams are drawn in the theme's colours: redraw them (background tabs when next shown)
    for (const t of tabs) {
      if (t.text == null || !t.el.querySelector('pre.mermaid')) continue;
      if (t === active) { t.scrollTop = scroller.scrollTop; render(t, true); } else t.stale = true;
    }
  }
  mq.addEventListener('change', () => applyTheme(true));

  let fontSize = store.get('fontSize', 16);
  function applyFontSize() {
    fontSize = Math.max(11, Math.min(30, fontSize));
    document.documentElement.style.setProperty('--font-size', fontSize + 'px');
    $('#font-size').textContent = fontSize;
    store.set('fontSize', fontSize);
  }

  let wide = store.get('wide', false);
  function applyWidth() {
    document.body.classList.toggle('wide', wide);
    $('#btn-width').classList.toggle('on', wide);
    store.set('wide', wide);
  }

  // ================= Tabs =================

  const tabsEl = $('#tabs');
  let tabs = [];
  let active = null;
  let nextId = 1;
  let dragTab = null;

  function makeTab() {
    const el = document.createElement('article');
    el.className = 'md';
    el.hidden = true;
    scroller.appendChild(el);
    const t = { id: nextId++, path: null, name: 'New tab', text: null, modified: '', base: '', el,
                scrollTop: 0, mermaidPending: false, mermaidStamp: 0, stale: false };
    t.tabEl = makeTabEl(t);
    return t;
  }

  function makeHomeTab() {
    const t = makeTab();
    t.el.innerHTML = `
      <div class="welcome">
        <div class="logo">M↓</div>
        <h1>MD Viewer</h1>
        <div>Open a Markdown file, or drag one onto this window.</div>
        <button class="primary welcome-open" type="button">Open file…</button>
        <div><div class="keys">
          <kbd>Ctrl+O</kbd><span>Open file</span>
          <kbd>Ctrl+T</kbd><span>New tab</span>
          <kbd>Ctrl+W</kbd><span>Close tab</span>
          <kbd>Ctrl+Tab</kbd><span>Next tab</span>
          <kbd>Ctrl+B</kbd><span>Show / hide contents</span>
          <kbd>Ctrl+F</kbd><span>Find in document</span>
          <kbd>Ctrl+ = / −</kbd><span>Text size</span>
          <kbd>Ctrl+D</kbd><span>Theme: auto / light / dark</span>
          <kbd>Ctrl+P</kbd><span>Print or save as PDF</span>
          <kbd>F5</kbd><span>Reload from disk</span>
        </div></div>
      </div>`;
    t.el.querySelector('.welcome-open').addEventListener('click', openFile);
    labelTab(t);
    return t;
  }

  function makeTabEl(t) {
    const el = document.createElement('div');
    el.className = 'tab';
    el.setAttribute('role', 'tab');
    el.draggable = true;
    el.innerHTML = '<span class="name"></span><button class="x" type="button" tabindex="-1" title="Close tab (Ctrl+W)">'
      + '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg></button>';
    el.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); }); // no autoscroll on middle click
    el.addEventListener('click', (e) => { if (e.target.closest('.x')) closeTab(t); else activate(t); });
    el.addEventListener('auxclick', (e) => { if (e.button === 1) closeTab(t); });
    el.addEventListener('dblclick', (e) => { if (t.path && !e.target.closest('.x')) send({ type: 'reveal', path: t.path }); });
    // drag a tab sideways to reorder
    el.addEventListener('dragstart', (e) => { dragTab = t; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/x-mdv-tab', ''); });
    el.addEventListener('dragend', () => { dragTab = null; syncOrder(); });
    el.addEventListener('dragover', (e) => {
      if (!dragTab) return;
      e.preventDefault();
      if (dragTab === t) return;
      const r = el.getBoundingClientRect();
      tabsEl.insertBefore(dragTab.tabEl, e.clientX > r.left + r.width / 2 ? el.nextSibling : el);
    });
    return el;
  }

  function labelTab(t) {
    t.tabEl.querySelector('.name').textContent = t.name;
    t.tabEl.title = t.path ? t.path + (t.modified ? '\nModified ' + t.modified : '') + '\nDouble-click: show in Explorer' : '';
  }

  function syncOrder() {
    const order = Array.from(tabsEl.children);
    tabs.sort((a, b) => order.indexOf(a.tabEl) - order.indexOf(b.tabEl));
    syncTabs();
  }

  // Tell the host which files are open, so it watches exactly those for changes
  function syncTabs() {
    send({ type: 'tabs', paths: tabs.filter((t) => t.path).map((t) => t.path) });
  }

  function insertTab(t) {
    const i = active ? tabs.indexOf(active) + 1 : tabs.length;
    tabs.splice(i, 0, t);
    tabsEl.insertBefore(t.tabEl, active ? active.tabEl.nextSibling : null);
  }

  function activate(t) {
    if (active === t) return;
    if (active) {
      active.scrollTop = scroller.scrollTop;
      active.el.hidden = true;
      active.tabEl.classList.remove('active');
    }
    active = t;
    content = t.el;
    t.el.hidden = false;
    t.tabEl.classList.add('active');
    t.tabEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    announce(t);
    if (t.stale) { t.stale = false; render(t, true); } else showActive();
  }

  function announce(t) {
    document.title = (t.path ? t.name + ' - ' : '') + 'MD Viewer';
    send({ type: 'active', path: t.path });
  }

  function closeTab(t) {
    const i = tabs.indexOf(t);
    if (i < 0) return;
    if (tabs.length === 1) {
      if (!t.path) { send({ type: 'close' }); return; }  // closing the last, empty tab closes the window
      const home = makeHomeTab();                         // closing the last document leaves a start tab
      insertTab(home);
      activate(home);
    }
    tabs.splice(tabs.indexOf(t), 1);
    t.el.remove();
    t.tabEl.remove();
    if (active === t) { active = null; activate(tabs[Math.min(i, tabs.length - 1)]); }
    syncTabs();
  }

  function newTab() {
    const t = makeHomeTab();
    insertTab(t);
    activate(t);
  }

  function cycle(step) {
    if (tabs.length < 2) return;
    activate(tabs[(tabs.indexOf(active) + step + tabs.length) % tabs.length]);
  }

  // A document arrives from the host (or from a dropped file outside the app)
  function showDoc(m) {
    const key = String(m.path).toLowerCase();
    let t = tabs.find((x) => x.path && x.path.toLowerCase() === key);
    const existing = !!t;
    if (!t) {
      if (m.reload) return;                         // a late reload for a tab that was closed
      if (active && !active.path) t = active;       // reuse an empty start tab
      else { t = makeTab(); insertTab(t); }
    }
    t.path = m.path; t.name = m.name; t.text = m.text; t.modified = m.modified || ''; t.base = m.base || '';
    t.stale = false;
    labelTab(t);
    if (t === active) t.scrollTop = scroller.scrollTop;
    render(t, existing);
    if (m.reload) {
      if (t === active) toast('Reloaded — file changed on disk');
    } else if (t !== active) activate(t);
    else announce(t);
    syncTabs();
  }

  // ================= UI wiring =================

  let toastTimer = 0;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 1600);
  }

  function openFile() {
    if (host) send({ type: 'open' }); else $('#file-input').click();
  }

  function readLocalFile(file) {
    const r = new FileReader();
    r.onload = () => showDoc({ path: file.name, name: file.name, text: String(r.result), modified: '' });
    r.readAsText(file);
  }

  $('#btn-open').addEventListener('click', openFile);
  $('#btn-new').addEventListener('click', newTab);
  $('#btn-toc').addEventListener('click', toggleToc);
  $('#btn-smaller').addEventListener('click', () => { fontSize--; applyFontSize(); });
  $('#btn-larger').addEventListener('click', () => { fontSize++; applyFontSize(); });
  $('#btn-width').addEventListener('click', () => { wide = !wide; applyWidth(); });
  function cycleTheme() {
    themeMode = themeModes[(themeModes.indexOf(themeMode) + 1) % themeModes.length];
    store.set('theme', themeMode);
    applyTheme(true);
    toast('Theme: ' + themeMode);
  }
  $('#btn-theme').addEventListener('click', cycleTheme);
  $('#btn-print').addEventListener('click', () => window.print());
  $('#file-input').addEventListener('change', (e) => { Array.from(e.target.files).forEach(readLocalFile); e.target.value = ''; });
  // when there are more tabs than fit, the mouse wheel scrolls the strip sideways
  tabsEl.addEventListener('wheel', (e) => { tabsEl.scrollLeft += e.deltaY || e.deltaX; e.preventDefault(); }, { passive: false });
  // double-click the empty part of the tab strip for a new tab
  $('#tabstrip').addEventListener('dblclick', (e) => { if (e.target.id === 'tabs' || e.target.id === 'tabstrip') newTab(); });

  // Print in light colours regardless of the screen theme
  let themeBeforePrint = null;
  window.addEventListener('beforeprint', () => {
    if (!isDark()) return;
    themeBeforePrint = themeMode;
    themeMode = 'light';
    applyTheme(false);
  });
  window.addEventListener('afterprint', () => {
    if (themeBeforePrint == null) return;
    themeMode = themeBeforePrint;
    themeBeforePrint = null;
    applyTheme(false);
  });

  scroller.addEventListener('click', (e) => {
    const copyBtn = e.target.closest('button.copy');
    if (copyBtn) {
      const code = copyBtn.closest('.code-block').querySelector('pre').innerText;
      navigator.clipboard.writeText(code).then(() => {
        copyBtn.textContent = 'Copied';
        setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1200);
      });
      return;
    }
    const a = e.target.closest('a[href]');
    if (!a) return;
    const href = a.getAttribute('href');
    e.preventDefault();
    if (href.startsWith('#')) {
      const t = byId(decodeURIComponent(href.slice(1)));
      if (t) t.scrollIntoView({ block: 'start' });
    } else if (/^(https?|mailto):/i.test(href)) {
      if (host) send({ type: 'external', url: a.href }); else window.open(a.href, '_blank', 'noopener');
    } else if (isRelative(href) && active && active.path) {
      send({ type: 'openRelative', href, from: active.path });
    }
  });

  tocEl.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-target]');
    if (!a) return;
    e.preventDefault();
    const t = byId(a.dataset.target);
    if (t) t.scrollIntoView({ block: 'start' });
  });

  document.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (k === 'f5' || (e.ctrlKey && !e.altKey && k === 'r')) {
      // reload the document from disk, not the whole page (which would close the tabs)
      e.preventDefault();
      if (active && active.path) send({ type: 'reload', path: active.path });
      return;
    }
    if (e.ctrlKey && !e.altKey) {
      if (k === 'tab') { e.preventDefault(); cycle(e.shiftKey ? -1 : 1); }
      else if (k === 'pagedown') { e.preventDefault(); cycle(1); }
      else if (k === 'pageup') { e.preventDefault(); cycle(-1); }
      else if (/^[1-9]$/.test(k) && !e.shiftKey) { e.preventDefault(); const n = +k; activate(n === 9 ? tabs[tabs.length - 1] : tabs[Math.min(n, tabs.length) - 1]); }
      else if (k === 'o') { e.preventDefault(); openFile(); }
      else if (k === 't') { e.preventDefault(); newTab(); }
      else if (k === 'n') { e.preventDefault(); send({ type: 'newWindow' }); }
      else if (k === 'w' || k === 'f4') { e.preventDefault(); if (active) closeTab(active); }
      else if (k === 'b') { e.preventDefault(); toggleToc(); }
      else if (k === 'd') { e.preventDefault(); cycleTheme(); }
      else if (k === '=' || k === '+') { e.preventDefault(); fontSize++; applyFontSize(); }
      else if (k === '-' || k === '_') { e.preventDefault(); fontSize--; applyFontSize(); }
      else if (k === '0') { e.preventDefault(); fontSize = 16; applyFontSize(); }
    } else if (!e.ctrlKey && !e.altKey && !e.metaKey && document.activeElement === document.body) {
      if (k === 'home') { scroller.scrollTop = 0; e.preventDefault(); }
      else if (k === 'end') { scroller.scrollTop = scroller.scrollHeight; e.preventDefault(); }
    }
  });

  // Drag & drop files (any number; each opens in a tab)
  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    document.body.classList.add('dragging');
  });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  window.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('dragging');
    const files = e.dataTransfer && e.dataTransfer.files;
    if (!files || !files.length) return;
    if (host && host.postMessageWithAdditionalObjects) host.postMessageWithAdditionalObjects(JSON.stringify({ type: 'drop' }), files);
    else Array.from(files).forEach(readLocalFile);
  });

  // Messages from the host window
  if (host) {
    host.addEventListener('message', (e) => {
      const m = e.data;
      if (!m || typeof m !== 'object') return;
      if (m.type === 'doc') showDoc(m);
      else if (m.type === 'error') toast(m.message);
    });
  }

  applyTheme(false);
  applyFontSize();
  applyWidth();
  newTab();
  send({ type: 'ready' });

  // Outside the app (plain browser over http): viewer.html?src=some.md
  const src = new URLSearchParams(location.search).get('src');
  if (!host && src) {
    fetch(src).then((r) => r.text()).then((text) => showDoc({ path: src, name: src.split('/').pop(), text, modified: '' }));
  }
})();
