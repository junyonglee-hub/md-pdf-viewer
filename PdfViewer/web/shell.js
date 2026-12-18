// PDF Viewer shell: a tab strip, a home page, and one pdf.js viewer (in an iframe) per open PDF.
'use strict';

const host = window.chrome && window.chrome.webview;
const send = m => host && host.postMessage(JSON.stringify(m));

const tabsEl = document.getElementById('tabs');
const viewsEl = document.getElementById('views');
const homeEl = document.getElementById('home');
const SCROLL = { VERTICAL: 0, PAGE: 3 };

let tabs = [];          // { id, kind: 'home'|'pdf', el, frame?, path?, name?, url?, win? }
let active = null;
let nextId = 1;
let fullscreen = false;

function getMode() { return localStorage.getItem('scrollMode') === 'page' ? SCROLL.PAGE : SCROLL.VERTICAL; }
function setMode(mode) { localStorage.setItem('scrollMode', mode === SCROLL.PAGE ? 'page' : 'flow'); }

// ---------- tabs ----------

function makeTabEl(tab) {
  const el = document.createElement('div');
  el.className = 'tab ' + tab.kind;
  el.setAttribute('role', 'tab');
  el.draggable = true;
  el.innerHTML = '<span class="icon"></span><span class="label"></span><button class="close" title="Close tab (Ctrl+W)" aria-label="Close tab">&#x2715;</button>';
  el.addEventListener('mousedown', e => { if (e.button === 0 && !e.target.closest('.close')) activate(tab); });
  el.addEventListener('auxclick', e => { if (e.button === 1) { e.preventDefault(); closeTab(tab); } });
  el.querySelector('.close').addEventListener('click', e => { e.stopPropagation(); closeTab(tab); });
  // reorder by dragging
  el.addEventListener('dragstart', e => { dragTab = tab; el.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/x-pdfviewer-tab', ''); });
  el.addEventListener('dragend', e => {
    dragTab = null; el.classList.remove('dragging');
    // Let go somewhere that is not the tab strip: the host checks where the pointer is, and if it is
    // outside the window or well below the tab strip, it opens this PDF in a new window ('detached').
    if (e.dataTransfer.dropEffect === 'none' && tab.kind === 'pdf' && tabs.length > 1) {
      let page = 1;
      try { page = tab.win.PDFViewerApplication.page || 1; } catch (err) { }
      send({ type: 'tabDragEnd', path: tab.path, page });
    }
  });
  el.addEventListener('dragover', e => {
    if (!dragTab || dragTab === tab) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    const after = e.clientX > r.left + r.width / 2;
    tabsEl.insertBefore(dragTab.el, after ? el.nextSibling : el);
    tabs = Array.from(tabsEl.children).map(c => tabs.find(t => t.el === c));
  });
  tab.el = el;
  setLabel(tab);
  return el;
}
let dragTab = null;

function setLabel(tab) {
  const label = tab.kind === 'home' ? 'New tab' : tab.name;
  tab.el.querySelector('.label').textContent = label;
  tab.el.title = tab.kind === 'home' ? '' : tab.path;
}

function newHomeTab(after) {
  const tab = { id: nextId++, kind: 'home' };
  insertTab(tab, after);
  activate(tab);
  return tab;
}

function insertTab(tab, after) {
  makeTabEl(tab);
  const i = after ? tabs.indexOf(after) : -1;
  if (i >= 0) { tabs.splice(i + 1, 0, tab); tabsEl.insertBefore(tab.el, after.el.nextSibling); }
  else { tabs.push(tab); tabsEl.appendChild(tab.el); }
}

// A tab left in the background for a minute gives back the memory of its rendered pages;
// they are drawn again when the tab is shown.
const RELEASE_AFTER_MS = 60000;
function scheduleRelease(tab) {
  clearTimeout(tab.releaseTimer);
  tab.releaseTimer = setTimeout(() => {
    if (active === tab || !tab.win) return;
    try {
      const app = tab.win.PDFViewerApplication;
      for (const pv of app.pdfViewer._pages || []) if (pv.renderingState !== 0) pv.reset();
      app.pdfDocument && app.pdfDocument.cleanup();
      tab.released = true;
    } catch (e) { }
  }, RELEASE_AFTER_MS);
}
function restoreRendering(tab) {
  clearTimeout(tab.releaseTimer);
  if (!tab.released) return;
  tab.released = false;
  try { tab.win.PDFViewerApplication.pdfViewer.update(); } catch (e) { }
}

function activate(tab) {
  if (!tab) return;
  if (active && active !== tab && active.kind === 'pdf') scheduleRelease(active);
  if (tab.kind === 'pdf') restoreRendering(tab);
  active = tab;
  for (const t of tabs) {
    t.el.classList.toggle('active', t === tab);
    t.el.setAttribute('aria-selected', t === tab);
    if (t.frame) t.frame.classList.toggle('active', t === tab);
  }
  homeEl.classList.toggle('active', tab.kind === 'home');
  tab.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  send({ type: 'active', path: tab.kind === 'pdf' ? tab.path : null });
  if (tab.kind === 'pdf') focusViewer(tab);
  else document.getElementById('open').focus();
}

function focusViewer(tab) {
  setTimeout(() => {
    try {
      const app = tab.win && tab.win.PDFViewerApplication;
      if (app && app.pdfViewer) app.pdfViewer.focus(); else tab.frame.contentWindow.focus();
    } catch (e) { /* not loaded yet */ }
  }, 0);
}

function closeTab(tab) {
  const i = tabs.indexOf(tab);
  if (i < 0) return;
  if (tabs.length === 1) {
    if (tab.kind === 'home') { send({ type: 'closeWindow' }); return; }
    newHomeTab();
  }
  tabs.splice(tabs.indexOf(tab), 1);
  tab.el.remove();
  clearTimeout(tab.releaseTimer);
  if (tab.frame) {
    try { tab.win && tab.win.PDFViewerApplication && tab.win.PDFViewerApplication.close(); } catch (e) { }
    tab.frame.src = 'about:blank';
    tab.frame.remove();
  }
  if (active === tab) activate(tabs[Math.min(i, tabs.length - 1)]);
}

function cycle(step) {
  if (tabs.length < 2) return;
  activate(tabs[(tabs.indexOf(active) + step + tabs.length) % tabs.length]);
}

// Open a PDF (message from the host). Replaces the current tab if it is an empty "New tab".
function openPdf(m) {
  const existing = tabs.find(t => t.kind === 'pdf' && t.path.toLowerCase() === m.path.toLowerCase());
  if (existing && !m.reload) { activate(existing); return; }

  const tab = { id: nextId++, kind: 'pdf', path: m.path, name: m.name, url: m.url, startPage: m.page || 0 };
  const frame = document.createElement('iframe');
  frame.className = 'view';
  frame.dataset.tab = tab.id;
  tab.frame = frame;

  let replace = active && active.kind === 'home' ? active : null;
  if (existing) replace = existing;
  insertTab(tab, replace || active);
  tab.el.classList.add('loading');
  viewsEl.appendChild(frame);
  frame.src = 'pdfjs/web/viewer.html';
  if (replace) closeTab(replace);
  activate(tab);
}

// pdf.js announces itself to the embedding page before it starts; this is where it is configured.
document.addEventListener('webviewerloaded', e => {
  const win = e.detail.source;
  const tab = tabs.find(t => t.frame && t.frame.contentWindow === win);
  if (!tab) return;
  tab.win = win;
  const o = win.PDFViewerApplicationOptions;
  const set = (k, v) => { try { o.set(k, v); } catch (err) { /* option not present in this version */ } };
  set('disablePreferences', true);
  set('defaultUrl', '');
  set('localeProperties', { lang: 'en-US' });
  set('annotationEditorMode', -1);          // no drawing / text / highlight / signature tools
  set('enableSignatureEditor', false);
  set('enableComment', false);
  set('enableHighlightFloatingButton', false);
  set('enableAltText', false);
  set('enableMerge', false);
  set('enableSplitMerge', false);
  set('enableScripting', false);            // never run JavaScript embedded in PDFs
  set('isEvalSupported', false);
  set('externalLinkTarget', 2);             // web links -> new window -> host opens the default browser
  set('disableRange', true);                // read the whole file once; the file is not held open
  set('scrollModeOnLoad', getMode());
  set('sidebarViewOnLoad', 0);

  customizeViewer(tab, win);
  win.PDFViewerApplication.initializedPromise.then(() => {
    const app = win.PDFViewerApplication;
    app.eventBus.on('documentloaded', () => { tab.el.classList.remove('loading'); if (active === tab) focusViewer(tab); });
    app.eventBus.on('scrollmodechanged', ev => updateModeButtons(win, ev.mode));
    // remember the choice only when it comes from the user (pdf.js's own menu), not from internal changes
    app.eventBus.on('switchscrollmode', ev => { if (ev.mode === SCROLL.PAGE || ev.mode === SCROLL.VERTICAL) setMode(ev.mode); });
    app.eventBus.on('scalechanging', ev => updateFitButtons(win, ev.presetValue));
    if (tab.startPage > 1) app.initialBookmark = 'page=' + tab.startPage;  // a detached tab keeps its page
    app.open({ url: tab.url }).catch(() => tab.el.classList.remove('loading'));
  });
});

// ---------- changes to the pdf.js viewer ----------

// (the toolbar styling for these changes is in viewer-extra.css; pdf.js's security policy blocks inline styles)
function customizeViewer(tab, win) {
  const doc = win.document;

  // Flow / Step toggle, placed in the right-hand toolbar group before Print
  const group = doc.createElement('div');
  group.id = 'pvMode';
  group.className = 'toolbarHorizontalGroup';
  group.innerHTML =
    '<button id="pvFlow" class="toolbarButton" type="button" title="Continuous: scroll through all pages (Ctrl+Shift+M toggles)"><span>Continuous</span></button>' +
    '<button id="pvStep" class="toolbarButton" type="button" title="Page by page: one page at a time (Ctrl+Shift+M toggles)"><span>Page by page</span></button>' +
    '<div class="verticalToolbarSeparator"></div>';
  const print = doc.getElementById('printButton');
  const right = doc.getElementById('toolbarViewerRight');
  // next to Print's group, not inside it: pdf.js hides that group in narrow windows
  const printGroup = print && print.closest('#toolbarViewerRight > *');
  if (printGroup) right.insertBefore(group, printGroup);
  else if (right) right.prepend(group);
  group.querySelector('#pvFlow').addEventListener('click', () => setScrollMode(win, SCROLL.VERTICAL));
  group.querySelector('#pvStep').addEventListener('click', () => setScrollMode(win, SCROLL.PAGE));
  updateModeButtons(win, getMode());

  // Fit to width / Fit to height, placed after the zoom box
  const fit = doc.createElement('div');
  fit.id = 'pvFit';
  fit.className = 'toolbarHorizontalGroup';
  fit.innerHTML =
    '<button id="pvFitWidth" class="toolbarButton" type="button" title="Fit to width (Ctrl+Shift+W)"><span>Fit to width</span></button>' +
    '<button id="pvFitHeight" class="toolbarButton" type="button" title="Fit to height: whole page (Ctrl+Shift+H)"><span>Fit to height</span></button>';
  const middle = doc.getElementById('toolbarViewerMiddle');
  if (middle) middle.appendChild(fit);
  fit.querySelector('#pvFitWidth').addEventListener('click', () => setZoom(win, 'page-width'));
  fit.querySelector('#pvFitHeight').addEventListener('click', () => setZoom(win, 'page-fit'));

  hookPageWheel(win, doc.getElementById('viewerContainer'));

  // Shortcuts and drag-and-drop inside the viewer go to the shell first
  win.addEventListener('keydown', onKey, true);
  hookDrop(win);
}

// ---------- page-by-page mode: the mouse wheel / touchpad turns pages ----------
// Pages follow the wheel: about one wheel notch (PAGE_STEP of scroll delta) turns one page, so a slow
// notch-by-notch scroll turns pages one by one, and a fast spin (e.g. a free-spinning MX Master wheel) runs
// through pages as fast as the wheel turns. Delta beyond one page per event is dropped and the pages turn at most
// every MIN_FLIP_MS, so pages stop the moment the wheel stops instead of catching up afterwards.
// A "gesture" is a run of wheel events with no pause longer than GESTURE_GAP_MS; its first event turns the page
// right away. A page taller than the window scrolls normally first; at its edge it holds for EDGE_STEP of delta
// (a short resistance) before turning, unless the gesture began at that edge.
const GESTURE_GAP_MS = 180, PAGE_STEP = 100, EDGE_STEP = 300, MIN_FLIP_MS = 70;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

function hookPageWheel(win, container) {
  const g = { last: -1e9, dir: 0, acc: 0, fresh: true, lastFlip: -1e9 };
  const atEdge = dir => dir > 0
    ? container.scrollTop + container.clientHeight >= container.scrollHeight - 2
    : container.scrollTop <= 1;

  function flip(app, dir, now) {
    const slow = now - g.lastFlip > 250;   // animate only deliberate, spaced-out turns, not a fast run
    g.lastFlip = now; g.acc = 0; g.fresh = false;
    const n = app.page + dir;
    if (n < 1 || n > app.pagesCount) return;
    app.page = n;
    if (dir > 0) container.scrollTop = 0;
    else requestAnimationFrame(() => { container.scrollTop = container.scrollHeight; }); // back: land on its bottom
    const div = app.pdfViewer.getPageView(n - 1).div;
    if (slow && !reduceMotion && div.animate)
      div.animate([{ opacity: 0.6, transform: `translateY(${dir * 12}px)` }, { opacity: 1, transform: 'none' }],
                  { duration: 120, easing: 'ease-out' });
  }

  container.addEventListener('wheel', e => {
    const app = win.PDFViewerApplication;
    if (e.ctrlKey || e.metaKey || !app.pdfViewer || app.pdfViewer.scrollMode !== SCROLL.PAGE) return;
    if (e.deltaY === 0 || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
    const now = e.timeStamp || performance.now();
    const dir = e.deltaY > 0 ? 1 : -1;
    const fits = container.scrollHeight <= container.clientHeight + 40; // whole page visible (margins add a little)

    if (now - g.last > GESTURE_GAP_MS || dir !== g.dir) { g.dir = dir; g.acc = 0; g.fresh = true; }
    g.last = now;

    if (!fits && !atEdge(dir)) { g.acc = 0; g.fresh = false; return; }  // normal scrolling inside a tall page
    e.preventDefault();

    const step = fits ? PAGE_STEP : EDGE_STEP;
    g.acc = Math.min(g.acc + Math.min(Math.abs(e.deltaY), PAGE_STEP), step);
    if ((g.fresh || g.acc >= step) && now - g.lastFlip >= MIN_FLIP_MS) flip(app, dir, now);
  }, { passive: false });
}

function setScrollMode(win, mode) {
  const app = win.PDFViewerApplication;
  if (app.pdfViewer && app.pdfDocument) app.pdfViewer.scrollMode = mode;
  setMode(mode);
  updateModeButtons(win, mode);
  try { app.pdfViewer.focus(); } catch (e) { }
}

function setZoom(win, value) {
  const app = win.PDFViewerApplication;
  if (!app.pdfDocument) return;
  app.pdfViewer.currentScaleValue = value;
  try { app.pdfViewer.focus(); } catch (e) { }
}

function updateFitButtons(win, preset) {
  const d = win.document;
  const w = d.getElementById('pvFitWidth'), h = d.getElementById('pvFitHeight');
  if (!w) return;
  w.classList.toggle('toggled', preset === 'page-width');
  h.classList.toggle('toggled', preset === 'page-fit');
}

function updateModeButtons(win, mode) {
  const d = win.document;
  const flow = d.getElementById('pvFlow'), step = d.getElementById('pvStep');
  if (!flow) return;
  flow.classList.toggle('toggled', mode !== SCROLL.PAGE);
  step.classList.toggle('toggled', mode === SCROLL.PAGE);
  flow.setAttribute('aria-pressed', mode !== SCROLL.PAGE);
  step.setAttribute('aria-pressed', mode === SCROLL.PAGE);
}

// ---------- keyboard ----------

function onKey(e) {
  const ctrl = e.ctrlKey && !e.altKey && !e.metaKey;
  const k = e.key;
  let handled = true;
  if (ctrl && !e.shiftKey && (k === 'o' || k === 'O')) send({ type: 'openDialog' });
  else if (ctrl && !e.shiftKey && (k === 't' || k === 'T')) newHomeTab(active);
  else if (ctrl && !e.shiftKey && (k === 'w' || k === 'W' || k === 'F4')) closeTab(active);
  else if (ctrl && !e.shiftKey && (k === 'n' || k === 'N')) send({ type: 'newWindow' });
  else if (ctrl && k === 'Tab') cycle(e.shiftKey ? -1 : 1);
  else if (ctrl && k === 'PageDown') cycle(1);
  else if (ctrl && k === 'PageUp') cycle(-1);
  else if (ctrl && !e.shiftKey && k >= '1' && k <= '9') activate(k === '9' ? tabs[tabs.length - 1] : tabs[+k - 1]);
  else if (ctrl && e.shiftKey && (k === 'm' || k === 'M') && active && active.win)
    setScrollMode(active.win, active.win.PDFViewerApplication.pdfViewer.scrollMode === SCROLL.PAGE ? SCROLL.VERTICAL : SCROLL.PAGE);
  else if (ctrl && e.shiftKey && (k === 'w' || k === 'W') && active && active.win) setZoom(active.win, 'page-width');
  else if (ctrl && e.shiftKey && (k === 'h' || k === 'H') && active && active.win) setZoom(active.win, 'page-fit');
  else if (k === 'F11') send({ type: 'fullscreen' });
  else if (k === 'Escape' && fullscreen) { send({ type: 'fullscreen' }); handled = false; }
  else if (ctrl && !e.shiftKey && (k === 'f' || k === 'F') && e.view === window && active && active.win) {
    try { active.win.PDFViewerApplication.findBar.open(); } catch (err) { }
  }
  else handled = false;
  if (handled) { e.preventDefault(); e.stopPropagation(); }
}
window.addEventListener('keydown', onKey, true);

// ---------- drag and drop ----------

let dragDepth = 0;
function hookDrop(win) {
  const isFiles = e => e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
  win.addEventListener('dragenter', e => { if (isFiles(e)) { dragDepth++; document.body.classList.add('dragover'); } }, true);
  win.addEventListener('dragleave', e => { if (isFiles(e) && --dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragover'); } }, true);
  win.addEventListener('dragover', e => { if (isFiles(e)) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; } }, true);
  win.addEventListener('drop', e => {
    if (!isFiles(e)) return;
    e.preventDefault(); e.stopPropagation();
    dragDepth = 0; document.body.classList.remove('dragover');
    const files = Array.from(e.dataTransfer.files);
    if (files.length && host && host.postMessageWithAdditionalObjects) host.postMessageWithAdditionalObjects('drop', files);
  }, true);
}
hookDrop(window);

// ---------- home page ----------

function showRecent(items) {
  const box = document.getElementById('recent');
  box.textContent = '';
  if (!items.length) return;
  const h = document.createElement('h2'); h.textContent = 'Recent';
  const ul = document.createElement('ul');
  for (const it of items) {
    const li = document.createElement('li'), a = document.createElement('a');
    a.href = '#';
    const b = document.createElement('b'); b.textContent = it.name;
    const s = document.createElement('span'); s.textContent = it.dir;
    a.append(b, s);
    a.addEventListener('click', e => { e.preventDefault(); send({ type: 'openRecent', path: it.path }); });
    li.appendChild(a); ul.appendChild(li);
  }
  box.append(h, ul);
}

document.getElementById('open').addEventListener('click', () => send({ type: 'openDialog' }));
document.getElementById('newTab').addEventListener('click', () => newHomeTab(active));
document.getElementById('bar').addEventListener('dblclick', e => { if (e.target.id === 'bar' || e.target.id === 'tabs') newHomeTab(); });

// ---------- host messages ----------

if (host) {
  host.addEventListener('message', e => {
    const m = e.data;
    if (m.type === 'open') openPdf(m);
    else if (m.type === 'detached') {  // the PDF now lives in a new window: close its tab here
      const t = tabs.find(x => x.kind === 'pdf' && x.path.toLowerCase() === String(m.path).toLowerCase());
      if (t) closeTab(t);
    }
    else if (m.type === 'recent') showRecent(m.items);
    else if (m.type === 'fullscreen') { fullscreen = m.on; document.body.classList.toggle('fullscreen', m.on); }
  });
}

newHomeTab();
send({ type: 'ready' });
