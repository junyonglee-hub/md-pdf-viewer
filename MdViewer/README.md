# MD Viewer

A small, offline Markdown viewer for Windows, with tabs. Double-click `MdViewer.exe`, drag `.md` files onto the window, or set it as the default app for `.md` files.

Files you open from Explorer go into new tabs in the window that is already open. <kbd>Ctrl</kbd>+<kbd>N</kbd> opens a separate window.

> [!TIP]
> This file doubles as a feature demo. If everything below looks right, the viewer is working.

## Making it the default for .md files

1. Right-click any `.md` file → **Open with** → **Choose another app**.
2. Click **Choose an app on your PC** and select `MdViewer.exe` in this folder.
3. Click **Always**.

Keep the whole folder together. The exe needs the `web` folder and the three `.dll` files next to it.

## Keyboard shortcuts

| Key | Action |
|---|---|
| <kbd>Ctrl</kbd>+<kbd>O</kbd> | Open files (each in its own tab) |
| <kbd>Ctrl</kbd>+<kbd>T</kbd> | New tab |
| <kbd>Ctrl</kbd>+<kbd>W</kbd> or middle-click a tab | Close tab (closing the last empty tab closes the window) |
| <kbd>Ctrl</kbd>+<kbd>Tab</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Tab</kbd> | Next / previous tab (also <kbd>Ctrl</kbd>+<kbd>PgDn</kbd> / <kbd>PgUp</kbd>) |
| <kbd>Ctrl</kbd>+<kbd>1</kbd>…<kbd>9</kbd> | Go to tab 1…8, or the last tab |
| <kbd>Ctrl</kbd>+<kbd>N</kbd> | New window |
| <kbd>Ctrl</kbd>+<kbd>B</kbd> | Show / hide the contents sidebar |
| <kbd>Ctrl</kbd>+<kbd>F</kbd> | Find in document |
| <kbd>Ctrl</kbd>+<kbd>=</kbd> / <kbd>Ctrl</kbd>+<kbd>-</kbd> / <kbd>Ctrl</kbd>+<kbd>0</kbd> | Text size larger / smaller / reset |
| <kbd>Ctrl</kbd>+mouse wheel | Zoom everything |
| <kbd>Ctrl</kbd>+<kbd>D</kbd> | Theme: auto (follows Windows) → light → dark |
| <kbd>Ctrl</kbd>+<kbd>P</kbd> | Print, or *Save as PDF* |
| <kbd>F5</kbd> | Reload the current file from disk |

Every open file reloads automatically when it changes on disk, and each tab keeps its own scroll position. Hover over a tab to see the file's full path and when it was modified; double-click the tab to show the file in Explorer. Drag tabs to reorder them.

Relative image links (`![](img/a.png)`, `![](../figs/b.png)`) work in every tab. Only image, video and audio files are served to the page.

## Text styles

Regular, **bold**, *italic*, ***bold italic***, ~~strikethrough~~, `inline code`, <mark>highlight</mark>, H<sub>2</sub>O, x<sup>2</sup>, and a [link to the KaTeX docs](https://katex.org/docs/supported.html).

- Bullet lists
  - with nesting
    - several levels deep
1. Numbered lists
2. work too

- [x] Task lists
- [ ] with checkboxes

> A plain blockquote, for quoting something.

Korean text renders too: 한글 문서도 잘 보입니다.

## Math (LaTeX)

Inline math uses dollars, like $E = mc^2$ or $\mu_{\text{eff}} = \frac{L}{W C_{ox} V_{DS}} \frac{\partial I_D}{\partial V_{GS}}$, or `\( … \)` like \(\alpha + \beta\). Prices like $5 and $10 are left alone.

Display math uses `$$ … $$` or `\[ … \]`:

$$
I_D = \mu_n C_{ox} \frac{W}{L}\left[(V_{GS}-V_{th})V_{DS} - \frac{V_{DS}^2}{2}\right]
$$

\[
\nabla \cdot \mathbf{D} = \rho_f, \qquad \nabla \times \mathbf{H} = \mathbf{J}_f + \frac{\partial \mathbf{D}}{\partial t}
\]

Multi-line environments:

$$
\begin{aligned}
SS &= \ln(10)\,\frac{k_B T}{q}\left(1 + \frac{C_{it} + C_{dep}}{C_{ox}}\right) \\
   &\approx 60~\text{mV/dec} \times \left(1 + \frac{C_{it}}{C_{ox}}\right)
\end{aligned}
$$

\begin{equation}
GPC = \frac{\Delta t}{N_{\text{cycles}}}
\end{equation}

Chemistry with `\ce{}`: $\ce{2Al(CH3)3 + 3H2O -> Al2O3 + 6CH4}$

Matrices: $\begin{pmatrix} a & b \\ c & d \end{pmatrix}^{-1} = \frac{1}{ad-bc}\begin{pmatrix} d & -b \\ -c & a \end{pmatrix}$

## Code

```python
import numpy as np

def extract_vth(vgs, id_, vds=0.05):
    """Linear-extrapolation threshold voltage."""
    gm = np.gradient(id_, vgs)
    i = np.argmax(gm)
    return vgs[i] - id_[i] / gm[i] - vds / 2
```

```matlab
% MATLAB is highlighted too
x = linspace(0, 2*pi, 100);
plot(x, sin(x), 'LineWidth', 2);
```

Each code block has a **Copy** button.

## Tables

| Parameter | Symbol | Value | Unit |
|:--|:--:|--:|:--|
| Oxide thickness | $t_{ox}$ | 10 | nm |
| Threshold voltage | $V_{th}$ | 0.45 | V |
| Mobility | $\mu_n$ | 350 | cm²/V·s |

## Diagrams (Mermaid)

```mermaid
flowchart LR
    A[Precursor pulse] --> B[Purge]
    B --> C[Reactant pulse]
    C --> D[Purge]
    D -->|repeat N cycles| A
```

## Footnotes and details

Footnotes work like this.[^1]

[^1]: This is the footnote text. Click ↩ to jump back.

<details>
<summary>Click to expand</summary>

Hidden content, including math: $\int_0^\infty e^{-x^2}\,dx = \frac{\sqrt\pi}{2}$

</details>

> [!NOTE]
> GitHub-style callouts: NOTE, TIP, IMPORTANT, WARNING, CAUTION.

> [!WARNING]
> Keep `MdViewer.exe`, the DLLs, and the `web` folder together.

---

*Built with marked, KaTeX, highlight.js and Mermaid, running in Microsoft Edge WebView2. Everything is bundled, so no internet connection is needed.*
