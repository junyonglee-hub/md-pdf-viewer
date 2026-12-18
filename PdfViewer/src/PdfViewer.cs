// PDF Viewer - a light, tabbed PDF reader for Windows.
// Host window: WinForms + WebView2. The page (web\shell.html) shows tabs; each PDF is rendered by pdf.js in its own frame.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Win32;

namespace PdfViewer
{
    static class Program
    {
        [DllImport("user32.dll")]
        static extern bool SetProcessDpiAwarenessContext(IntPtr value);
        [DllImport("user32.dll")]
        static extern bool AllowSetForegroundWindow(int processId);

        public static readonly string PipeName = "PdfViewer_" + Environment.UserName + "_" + Process.GetCurrentProcess().SessionId;

        [STAThread]
        static void Main(string[] args)
        {
            // Options: --new-window, and for a tab dragged out of a window: --page=N --at=X,Y (screen pixels)
            var files = args.Where(a => !a.StartsWith("--")).ToArray();
            bool newWindow = args.Contains("--new-window");
            int startPage = 0;
            Point? at = null;
            foreach (var a in args)
            {
                if (a.StartsWith("--page=")) int.TryParse(a.Substring(7), out startPage);
                else if (a.StartsWith("--at="))
                {
                    var xy = a.Substring(5).Split(',');
                    int x, y;
                    if (xy.Length == 2 && int.TryParse(xy[0], out x) && int.TryParse(xy[1], out y)) at = new Point(x, y);
                }
            }

            // A PDF opened from Explorer goes to a tab in the window that is already open
            if (files.Length > 0 && !newWindow && HandOver(files)) return;

            try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { } // per-monitor v2
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new ViewerForm(files, startPage, at));
        }

        static Mutex firstLaunch; // held for the life of the process that opened the first window

        // Selecting several files in Explorer and pressing Enter starts one process per file, all at once.
        // Only one of them may open a window; the rest wait for that window and hand their files to it.
        static bool HandOver(string[] files)
        {
            if (SendToRunningWindow(files, 300)) return true;      // a window is already open
            firstLaunch = new Mutex(false, PipeName + "_start");
            bool first;
            try { first = firstLaunch.WaitOne(0); } catch (AbandonedMutexException) { first = true; }
            if (first) return false;                                // this process opens the window
            return SendToRunningWindow(files, 10000);               // another one is opening it: wait for it
        }

        static bool SendToRunningWindow(string[] files, int timeoutMs)
        {
            try
            {
                using (var pipe = new NamedPipeClientStream(".", PipeName, PipeDirection.Out))
                {
                    var deadline = Environment.TickCount + timeoutMs;
                    while (true)
                    {
                        try { pipe.Connect(Math.Min(250, timeoutMs)); break; }
                        catch (Exception ex)
                        {
                            if (!(ex is TimeoutException || ex is IOException) || Environment.TickCount - deadline >= 0) return false;
                            Thread.Sleep(50);
                        }
                    }
                    AllowSetForegroundWindow(-1);
                    var text = string.Join("\n", files.Select(f => { try { return Path.GetFullPath(f); } catch { return f; } }));
                    var bytes = Encoding.UTF8.GetBytes(text);
                    pipe.Write(bytes, 0, bytes.Length);
                    pipe.Flush();
                }
                return true;
            }
            catch { return false; }
        }
    }

    class ViewerForm : Form
    {
        const int MaxRecent = 12;
        const string AppHost = "app.pdfviewer";
        const string AppOrigin = "https://" + AppHost + "/";

        [DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
        [DllImport("user32.dll")]
        static extern bool SetForegroundWindow(IntPtr hWnd);

        readonly WebView2 web = new WebView2();
        readonly JavaScriptSerializer json = new JavaScriptSerializer();
        readonly string dataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PdfViewer");
        readonly string webDir = Path.Combine(Path.GetDirectoryName(Application.ExecutablePath), "web");
        const string DocOrigin = "https://doc.pdfviewer/";
        readonly Dictionary<string, string> docTokens = new Dictionary<string, string>();
        readonly List<string> pending = new List<string>();
        bool pageReady;
        string currentPath;
        bool fullScreen;
        FormWindowState stateBeforeFullScreen;

        // The page to show first in the first file (a tab dragged out of another window keeps its page)
        string startPagePath;
        int startPage;

        public ViewerForm(string[] files, int startPage, Point? at)
        {
            foreach (var f in files) { try { pending.Add(Path.GetFullPath(f)); } catch { } }
            if (startPage > 1 && pending.Count > 0) { startPagePath = pending[0]; this.startPage = startPage; }
            Text = "PDF Viewer";
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
            BackColor = SystemDark() ? Color.FromArgb(24, 25, 28) : Color.FromArgb(233, 234, 237);
            web.Dock = DockStyle.Fill;
            web.DefaultBackgroundColor = BackColor;
            Controls.Add(web);
            LoadWindowSettings();
            if (at.HasValue) PlaceAt(at.Value);

            HandleCreated += delegate { SetDarkTitleBar(SystemDark()); };
            Load += async delegate { StartPipeServer(); await InitWebView(); };
            Resize += delegate { UpdateMemoryTarget(); };
            FormClosing += delegate { SaveWindowSettings(); };
        }

        async Task InitWebView()
        {
            try
            {
                Directory.CreateDirectory(dataDir);
                // pdf.js draws pages on the CPU anyway; without the GPU process the app uses ~50 MB less memory
                var options = new CoreWebView2EnvironmentOptions("--disable-gpu");
                var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(dataDir, "WebView2"), options);
                await web.EnsureCoreWebView2Async(env);
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "Could not start the Microsoft Edge WebView2 runtime.\n\n" + ex.Message,
                    "PDF Viewer", MessageBoxButtons.OK, MessageBoxIcon.Error);
                Close();
                return;
            }

            var core = web.CoreWebView2;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsZoomControlEnabled = false;      // pdf.js has its own zoom
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            core.SetVirtualHostNameToFolderMapping(AppHost, webDir, CoreWebView2HostResourceAccessKind.DenyCors);
            core.NavigationStarting += OnNavigationStarting;
            core.FrameNavigationStarting += OnFrameNavigationStarting;
            core.NewWindowRequested += OnNewWindowRequested;
            core.WebMessageReceived += OnMessage;
            core.DownloadStarting += (s, e) => { e.Cancel = true; };
            core.AddWebResourceRequestedFilter(DocOrigin + "*", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += OnDocRequest;
            core.Navigate(AppOrigin + "shell.html");
        }

        // ---------- navigation ----------

        void OnNavigationStarting(object sender, CoreWebView2NavigationStartingEventArgs e)
        {
            if (e.Uri.StartsWith(AppOrigin, StringComparison.OrdinalIgnoreCase)) return;
            e.Cancel = true;
            OpenOrExternal(e.Uri);
        }

        void OnFrameNavigationStarting(object sender, CoreWebView2NavigationStartingEventArgs e)
        {
            if (e.Uri.StartsWith(AppOrigin, StringComparison.OrdinalIgnoreCase) || e.Uri == "about:blank") return;
            e.Cancel = true;
            OpenOrExternal(e.Uri);
        }

        void OnNewWindowRequested(object sender, CoreWebView2NewWindowRequestedEventArgs e)
        {
            e.Handled = true;
            OpenOrExternal(e.Uri);
        }

        void OpenOrExternal(string uri)
        {
            string local = PdfPathFromUri(uri);
            if (local != null) OpenFile(local);
            else OpenExternal(uri);
        }

        static string PdfPathFromUri(string uri)
        {
            if (!uri.StartsWith("file:", StringComparison.OrdinalIgnoreCase)) return null;
            try
            {
                string local = new Uri(uri).LocalPath;
                return IsPdf(local) ? local : null;
            }
            catch { return null; }
        }

        static bool IsPdf(string path)
        {
            return string.Equals(Path.GetExtension(path), ".pdf", StringComparison.OrdinalIgnoreCase);
        }

        static void OpenExternal(string url)
        {
            if (string.IsNullOrEmpty(url)) return;
            if (url.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
             || url.StartsWith("https://", StringComparison.OrdinalIgnoreCase)
             || url.StartsWith("mailto:", StringComparison.OrdinalIgnoreCase))
            {
                try { Process.Start(url); } catch { }
            }
        }

        // ---------- opening files ----------

        void OpenFile(string path)
        {
            try { path = Path.GetFullPath(path); } catch { return; }
            if (!pageReady) { pending.Add(path); return; }
            if (!File.Exists(path))
            {
                MessageBox.Show(this, "File not found:\n" + path, "PDF Viewer", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            if (!IsPdf(path))
            {
                MessageBox.Show(this, "This is not a PDF file:\n" + path, "PDF Viewer", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            // The viewer reads the file from a private address that only this window serves (see OnDocRequest)
            string token = Guid.NewGuid().ToString("N");
            docTokens[token] = path;
            string url = DocOrigin + token + "/" + Uri.EscapeDataString(Path.GetFileName(path));
            var msg = new Dictionary<string, object> {
                { "type", "open" }, { "path", path }, { "name", Path.GetFileName(path) }, { "url", url } };
            if (startPagePath != null && string.Equals(path, startPagePath, StringComparison.OrdinalIgnoreCase))
            {
                msg["page"] = startPage;
                startPagePath = null;
            }
            Post(msg);
            AddRecent(path);
            SendRecent();
        }

        // Serves https://doc.pdfviewer/<token>/<name> from disk. The file is read in full and closed right away,
        // so it is never locked while it is being viewed.
        async void OnDocRequest(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            if (!e.Request.Uri.StartsWith(DocOrigin, StringComparison.OrdinalIgnoreCase)) return;
            var core = web.CoreWebView2;
            string rest = e.Request.Uri.Substring(DocOrigin.Length);
            int slash = rest.IndexOf('/');
            string path;
            if (slash <= 0 || !docTokens.TryGetValue(rest.Substring(0, slash), out path))
            {
                e.Response = core.Environment.CreateWebResourceResponse(null, 404, "Not Found", "");
                return;
            }
            var deferral = e.GetDeferral();
            try
            {
                byte[] data = await Task.Run(() =>
                {
                    using (var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                    {
                        var ms = new MemoryStream(fs.Length > 0 ? (int)Math.Min(fs.Length, int.MaxValue) : 0);
                        fs.CopyTo(ms);
                        return ms.ToArray();
                    }
                });
                e.Response = core.Environment.CreateWebResourceResponse(new MemoryStream(data, false), 200, "OK",
                    "Content-Type: application/pdf\r\nContent-Length: " + data.Length +
                    "\r\nAccess-Control-Allow-Origin: https://" + AppHost + "\r\nCache-Control: no-store");
            }
            catch (Exception ex)
            {
                e.Response = core.Environment.CreateWebResourceResponse(null, 404, "Not Found", "X-Error: " + ex.GetType().Name);
            }
            finally { deferral.Complete(); }
        }

        void ShowOpenDialog()
        {
            using (var dlg = new OpenFileDialog())
            {
                dlg.Filter = "PDF files|*.pdf|All files|*.*";
                dlg.Multiselect = true;
                if (currentPath != null) dlg.InitialDirectory = Path.GetDirectoryName(currentPath);
                if (dlg.ShowDialog(this) == DialogResult.OK)
                    foreach (var f in dlg.FileNames) OpenFile(f);
            }
        }

        static void StartNewWindow()
        {
            try { Process.Start(Application.ExecutablePath, "--new-window"); } catch { }
        }

        // A tab was let go without landing on the tab strip. If the pointer is outside this window, or well
        // below the tab strip, the PDF moves to a new window placed where it was dropped.
        void OnTabDragEnd(string path, int page)
        {
            if (path == null || !docTokens.Values.Contains(path, StringComparer.OrdinalIgnoreCase) || !File.Exists(path)) return;
            Point screen = Cursor.Position;
            Point client = web.PointToClient(screen);
            int stripBottom = (int)((38 + 60) * DeviceDpi / 96.0 * web.ZoomFactor);   // tab strip + a margin
            if (web.ClientRectangle.Contains(client) && client.Y <= stripBottom) return;
            try
            {
                Process.Start(Application.ExecutablePath, "--new-window --page=" + Math.Max(1, page)
                    + " --at=" + screen.X + "," + screen.Y + " \"" + path + "\"");
            }
            catch { return; }
            Post(new Dictionary<string, object> { { "type", "detached" }, { "path", path } });
        }

        // Put a window that was dragged out of another one under the pointer, with its tab strip where the tab was let go
        void PlaceAt(Point p)
        {
            WindowState = FormWindowState.Normal;
            Rectangle wa = Screen.FromPoint(p).WorkingArea;
            int w = Math.Min(Width, wa.Width), h = Math.Min(Height, wa.Height);
            int x = Math.Max(wa.Left, Math.Min(p.X - w / 4, wa.Right - w));
            int y = Math.Max(wa.Top, Math.Min(p.Y - 20, wa.Bottom - h));
            Bounds = new Rectangle(x, y, w, h);
        }

        // ---------- messages from the page ----------

        void Post(object o) { web.CoreWebView2.PostWebMessageAsJson(json.Serialize(o)); }

        void OnMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (!e.Source.StartsWith(AppOrigin, StringComparison.OrdinalIgnoreCase)) return;

            if (e.WebMessageAsJson == "\"drop\"")
            {
                var objs = e.AdditionalObjects;
                if (objs == null) return;
                foreach (var o in objs)
                {
                    var f = o as CoreWebView2File;
                    if (f != null && IsPdf(f.Path)) OpenFile(f.Path);
                }
                return;
            }

            Dictionary<string, object> m;
            try { m = json.Deserialize<Dictionary<string, object>>(e.TryGetWebMessageAsString()); } catch { return; }
            object typeObj, path;
            m.TryGetValue("type", out typeObj);
            string type = typeObj as string;
            switch (type)
            {
                case "ready":
                    pageReady = true;
                    SendRecent();
                    var list = pending.ToList();
                    pending.Clear();
                    foreach (var p in list) OpenFile(p);
                    break;
                case "openDialog": ShowOpenDialog(); break;
                case "openRecent":
                    if (m.TryGetValue("path", out path) && path != null
                        && LoadRecent().Contains(path.ToString(), StringComparer.OrdinalIgnoreCase))
                        OpenFile(path.ToString());
                    break;
                case "active":
                    m.TryGetValue("path", out path);
                    currentPath = path as string;
                    Text = currentPath != null ? Path.GetFileName(currentPath) + " - PDF Viewer" : "PDF Viewer";
                    break;
                case "newWindow": StartNewWindow(); break;
                case "tabDragEnd":
                    {
                        object pg;
                        int page = 1;
                        if (m.TryGetValue("page", out pg) && pg != null) int.TryParse(pg.ToString(), out page);
                        m.TryGetValue("path", out path);
                        OnTabDragEnd(path as string, page);
                    }
                    break;
                case "closeWindow": Close(); break;
                case "fullscreen": ToggleFullScreen(); break;
            }
        }

        void SendRecent()
        {
            var items = LoadRecent().Where(File.Exists).Select(p => new Dictionary<string, object> {
                { "path", p }, { "name", Path.GetFileName(p) }, { "dir", Path.GetDirectoryName(p) } }).ToList();
            Post(new Dictionary<string, object> { { "type", "recent" }, { "items", items } });
        }

        // ---------- single window: later launches hand their files to this one ----------

        void StartPipeServer()
        {
            var t = new Thread(() =>
            {
                while (!IsDisposed)
                {
                    try
                    {
                        using (var pipe = new NamedPipeServerStream(Program.PipeName, PipeDirection.In, 1))
                        {
                            pipe.WaitForConnection();
                            var ms = new MemoryStream();
                            pipe.CopyTo(ms);
                            string text = Encoding.UTF8.GetString(ms.ToArray());
                            BeginInvoke((Action)(() => ReceiveFiles(text)));
                        }
                    }
                    catch
                    {
                        // Another window owns the pipe: check again later, so this window takes over
                        // when that one closes. Stop when this window is closing.
                        if (IsDisposed || Disposing) return;
                        Thread.Sleep(1000);
                    }
                }
            });
            t.IsBackground = true;
            t.Start();
        }

        void ReceiveFiles(string text)
        {
            foreach (var f in text.Split('\n').Where(s => s.Length > 0)) OpenFile(f);
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
            SetForegroundWindow(Handle);
        }

        // ---------- full screen, memory, theme ----------

        void ToggleFullScreen()
        {
            fullScreen = !fullScreen;
            if (fullScreen)
            {
                stateBeforeFullScreen = WindowState;
                FormBorderStyle = FormBorderStyle.None;
                WindowState = FormWindowState.Normal; // re-maximize so the taskbar is covered
                WindowState = FormWindowState.Maximized;
            }
            else
            {
                FormBorderStyle = FormBorderStyle.Sizable;
                WindowState = stateBeforeFullScreen;
            }
            if (web.CoreWebView2 != null)
                Post(new Dictionary<string, object> { { "type", "fullscreen" }, { "on", fullScreen } });
        }

        void UpdateMemoryTarget()
        {
            if (web.CoreWebView2 == null) return;
            try
            {
                web.CoreWebView2.MemoryUsageTargetLevel = WindowState == FormWindowState.Minimized
                    ? CoreWebView2MemoryUsageTargetLevel.Low : CoreWebView2MemoryUsageTargetLevel.Normal;
            }
            catch { }
        }

        static bool SystemDark()
        {
            try
            {
                object v = Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", 1);
                return v is int && (int)v == 0;
            }
            catch { return false; }
        }

        void SetDarkTitleBar(bool dark)
        {
            int v = dark ? 1 : 0;
            try { DwmSetWindowAttribute(Handle, 20, ref v, 4); } catch { }
        }

        // ---------- recent files & window settings ----------

        string RecentFile { get { return Path.Combine(dataDir, "recent.txt"); } }
        string SettingsFile { get { return Path.Combine(dataDir, "window.txt"); } }

        List<string> LoadRecent()
        {
            try { return File.ReadAllLines(RecentFile, Encoding.UTF8).Where(l => l.Length > 0).ToList(); }
            catch { return new List<string>(); }
        }

        void AddRecent(string path)
        {
            try
            {
                var list = LoadRecent();
                list.RemoveAll(p => string.Equals(p, path, StringComparison.OrdinalIgnoreCase));
                list.Insert(0, path);
                Directory.CreateDirectory(dataDir);
                File.WriteAllLines(RecentFile, list.Take(MaxRecent), Encoding.UTF8);
            }
            catch { }
        }

        void LoadWindowSettings()
        {
            Rectangle wa = Screen.PrimaryScreen.WorkingArea;
            StartPosition = FormStartPosition.Manual;
            Size = new Size(Math.Min(1200, wa.Width * 3 / 4), wa.Height * 7 / 8);
            Location = new Point(wa.Left + (wa.Width - Width) / 2, wa.Top + (wa.Height - Height) / 2);
            try
            {
                string[] p = File.ReadAllText(SettingsFile).Trim().Split(',');
                var r = new Rectangle(int.Parse(p[0]), int.Parse(p[1]), int.Parse(p[2]), int.Parse(p[3]));
                if (r.Width >= 300 && r.Height >= 200 && Screen.AllScreens.Any(s => s.WorkingArea.IntersectsWith(r)))
                {
                    Bounds = r;
                    if (p[4] == "1") WindowState = FormWindowState.Maximized;
                }
            }
            catch { }
        }

        void SaveWindowSettings()
        {
            if (fullScreen) ToggleFullScreen();
            try
            {
                Rectangle r = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
                Directory.CreateDirectory(dataDir);
                File.WriteAllText(SettingsFile, string.Join(",", new[] {
                    r.X.ToString(), r.Y.ToString(), r.Width.ToString(), r.Height.ToString(),
                    WindowState == FormWindowState.Maximized ? "1" : "0" }));
            }
            catch { }
        }
    }
}
