# PDF Viewer

A light, tabbed PDF reader for Windows. Pages are drawn by [pdf.js](https://mozilla.github.io/pdf.js/), the engine Firefox uses. It runs inside a small Edge WebView2 window. The editing tools are switched off, so it's a reader only.

## Getting started

- Double-click `PdfViewer.exe`, or drag PDFs onto its window.
- **To make it the default for PDFs:** right-click any `.pdf` file → **Open with** → **Choose another app** → **Choose an app on your PC** → select `PdfViewer.exe` → **Always**.
  After that, double-clicking more PDFs adds them as tabs in the window that's already open.
- Keep `PdfViewer.exe`, the three `.dll` files and the `web` folder together.

## Toolbar

| Button | What it does |
|---|---|
| Sidebar (far left) | Page thumbnails and the document outline |
| Magnifier | Find text (<kbd>Ctrl</kbd>+<kbd>F</kbd>) |
| ▲ ▼ and the page box | Previous / next page, jump to a page |
| − + and the zoom list | Zoom |
| **Fit to width** ↔ | Page fills the window's width (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>W</kbd>) |
| **Fit to height** ↕ | Whole page fits in the window (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>H</kbd>) |
| **Continuous** | Scroll smoothly through all pages |
| **Page by page** | Show one page at a time. Each wheel notch turns one page, and a fast spin runs through pages as fast as the wheel turns. A page taller than the window scrolls first, then pauses briefly at its edge before turning. (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> switches between the two.) |
| » menu | Print (or <kbd>Ctrl</kbd>+<kbd>P</kbd>), presentation mode, rotate, two-page spreads, hand tool, document properties |

The app remembers whether you last chose continuous or page by page. Text can be selected and copied. Links to websites open in your normal browser.

## Shortcuts

| Key | Action |
|---|---|
| <kbd>Ctrl</kbd>+<kbd>O</kbd> | Open PDFs (opens them in new tabs) |
| <kbd>Ctrl</kbd>+<kbd>T</kbd> | New tab (shows recent files) |
| <kbd>Ctrl</kbd>+<kbd>W</kbd> | Close tab (middle-click a tab also works) |
| <kbd>Ctrl</kbd>+<kbd>Tab</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Tab</kbd> | Next / previous tab |
| <kbd>Ctrl</kbd>+<kbd>1</kbd>…<kbd>9</kbd> | Go to tab 1…8, or the last tab |
| <kbd>Ctrl</kbd>+<kbd>N</kbd> | New window |
| <kbd>F11</kbd> / <kbd>Esc</kbd> | Full screen on / off |
| <kbd>Ctrl</kbd>+mouse wheel | Zoom |
| <kbd>N</kbd> / <kbd>P</kbd>, <kbd>R</kbd> | Next / previous page; rotate (pdf.js's single-key shortcuts) |

Tabs can be reordered by dragging. Drag a tab out of the window, or down onto the page, to move that PDF into a new window. The new window opens where you let go, at the same page. <kbd>Ctrl</kbd>+<kbd>N</kbd> opens an empty new window.

## Memory

All tabs share one page-drawing process. Several things keep memory low:
- The GPU process is turned off, which saves about 50 MB.
- pdf.js keeps 4 rendered pages per tab in memory instead of 10.
- A tab that stays in the background for a minute releases its rendered pages.
- The window asks the engine to free memory when it's minimized.

In testing, two PDFs (6 and 14 pages) after scrolling through both used about 180 MB in total.

## Files

- `src/PdfViewer.cs`: the window (tabs host, file access, single-window handling). Run `src\build.cmd` to rebuild the exe; it uses the C# compiler that comes with Windows.
- `web/shell.html`, `shell.css`, `shell.js`: tab strip, home page, and the added toolbar buttons.
- `web/viewer-extra.css`, `web/icons/`: the toolbar theme, hiding the editing tools, and the new button icons.
- `web/pdfjs/`: pdf.js 6.5.438 (Apache 2.0 licence), trimmed to the English UI. Two lines differ from the release:
  - `viewer.html` links `../../viewer-extra.css`.
  - `viewer.mjs` sets `DEFAULT_CACHE_SIZE` to 4 (it was 10).
