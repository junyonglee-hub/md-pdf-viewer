# MD Viewer & PDF Viewer

Two small, offline viewers for Windows. They start fast and use little memory.

- **[MdViewer](MdViewer/README.md):** Markdown with LaTeX math, code highlighting, Mermaid diagrams and tabs.
- **[PdfViewer](PdfViewer/README.md):** a light PDF reader with tabs, find, fit to width / height, and continuous or page-by-page mode.

## Using them on another PC

1. On GitHub, click **Code → Download ZIP**, or run `git clone` on this repository.
2. Unzip it anywhere, then run `MdViewer\MdViewer.exe` or `PdfViewer\PdfViewer.exe`. There is nothing to install.
3. Optional: make them the default apps for `.md` and `.pdf` files (right-click a file → **Open with** → **Choose another app**).

They need Windows 10 or 11 with the Microsoft Edge WebView2 Runtime and .NET Framework 4.x. Windows 11 has both built in, and Windows 10 usually does too. If WebView2 is missing, install it from <https://developer.microsoft.com/microsoft-edge/webview2/>.

Keep each program's folder together. Each exe needs its `web` folder and `.dll` files.

To rebuild an exe after changing its C# code, run `src\build.cmd` in that program's folder. It uses the C# compiler that ships with Windows.

Third-party libraries and their licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
