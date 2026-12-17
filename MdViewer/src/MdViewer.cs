// MD Viewer - a small, tabbed Markdown viewer for Windows.
// Host window: WinForms + WebView2. Rendering and the tab strip live in ..\web (marked, KaTeX, highlight.js, mermaid).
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

namespace MdViewer
{
    static class Program
    {
        [DllImport("user32.dll")]
        static extern bool SetProcessDpiAwarenessContext(IntPtr value);
        [DllImport("user32.dll")]
        static extern bool AllowSetForegroundWindow(int processId);

        public static readonly string PipeName = "MdViewer_" + Environment.UserName + "_" + Process.GetCurrentProcess().SessionId;

        [STAThread]
        static void Main(string[] args)
        {
            var files = args.Where(a => a != "--new-window").ToArray();
            bool newWindow = args.Contains("--new-window");

            // A file opened from Explorer goes to a new tab in the window that is already open
            if (files.Length > 0 && !newWindow && HandOver(files)) return;

            try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { } // per-monitor v2
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new ViewerForm(files));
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
        const string AppHost = "app.mdviewer";
        const string AppOrigin = "https://" + AppHost + "/";
        static readonly string[] MarkdownExts = { ".md", ".markdown", ".mdown", ".mkd", ".mkdn", ".txt" };
        static readonly string[] BlockedExts = { ".exe", ".bat", ".cmd", ".com", ".scr", ".msi", ".ps1", ".vbs", ".vbe", ".js", ".jse", ".wsf", ".wsh", ".lnk", ".reg", ".hta", ".cpl", ".jar", ".pif" };

        [DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
        [DllImport("user32.dll")]
        static extern bool SetForegroundWindow(IntPtr hWnd);

        readonly WebView2 web = new WebView2();
        readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        readonly System.Windows.Forms.Timer reloadTimer = new System.Windows.Forms.Timer { Interval = 250 };
        readonly string baseDir = AppDomain.CurrentDomain.BaseDirectory;
        readonly string dataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MdViewer");

        // Files open in tabs (as the page reports them), their watchers, and the files changed on disk since the last reload
        readonly List<string> openPaths = new List<string>();
        readonly Dictionary<string, FileSystemWatcher> watchers = new Dictionary<string, FileSystemWatcher>(StringComparer.OrdinalIgnoreCase);
        readonly HashSet<string> changed = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        // Pictures and media that documents link to are served from https://doc.mdviewer/<drive>/<path>,
        // so relative links (including ../) work in every tab. Only media file types are served.
        const string DocOrigin = "https://doc.mdviewer/";
        static readonly Dictionary<string, string> MediaTypes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) {
            { ".png", "image/png" }, { ".jpg", "image/jpeg" }, { ".jpeg", "image/jpeg" }, { ".gif", "image/gif" },
            { ".webp", "image/webp" }, { ".svg", "image/svg+xml" }, { ".bmp", "image/bmp" }, { ".ico", "image/x-icon" },
            { ".avif", "image/avif" }, { ".mp4", "video/mp4" }, { ".webm", "video/webm" }, { ".mp3", "audio/mpeg" },
            { ".wav", "audio/wav" }, { ".ogg", "audio/ogg" } };
        readonly List<string> pending = new List<string>();
        string currentPath;
        bool pageReady;
        double zoom = 1.0;

        public ViewerForm(string[] files)
        {
            foreach (var f in files) { try { pending.Add(Path.GetFullPath(f)); } catch { } }
            Text = "MD Viewer";
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
            web.Dock = DockStyle.Fill;
            Controls.Add(web);
            LoadWindowSettings();

            reloadTimer.Tick += delegate
            {
                reloadTimer.Stop();
                var list = changed.ToList();
                changed.Clear();
                foreach (var p in list) SendDocument(p, true);
            };
            Load += async delegate { StartPipeServer(); await InitWebView(); };
            FormClosing += delegate { SaveWindowSettings(); };
            FormClosed += delegate { foreach (var w in watchers.Values) w.Dispose(); watchers.Clear(); };
        }

        async Task InitWebView()
        {
            try
            {
                Directory.CreateDirectory(dataDir);
                var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(dataDir, "WebView2"));
                await web.EnsureCoreWebView2Async(env);
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "Could not start the Microsoft Edge WebView2 runtime.\n\n" + ex.Message,
                    "MD Viewer", MessageBoxButtons.OK, MessageBoxIcon.Error);
                Close();
                return;
            }

            var core = web.CoreWebView2;
            core.SetVirtualHostNameToFolderMapping(AppHost, Path.Combine(baseDir, "web"), CoreWebView2HostResourceAccessKind.Allow);
            core.Settings.IsZoomControlEnabled = true;
            core.WebMessageReceived += OnMessage;
            core.NavigationStarting += (s, e) =>
            {
                if (!e.Uri.StartsWith(AppOrigin, StringComparison.OrdinalIgnoreCase))
                {
                    e.Cancel = true;
                    OpenExternal(e.Uri);
                }
            };
            core.NewWindowRequested += (s, e) => { e.Handled = true; OpenExternal(e.Uri); };
            core.AddWebResourceRequestedFilter(DocOrigin + "*", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += OnDocRequest;
            web.ZoomFactor = zoom;
            core.Navigate(AppOrigin + "viewer.html");
        }

        // ---------- messages from the page ----------

        void OnMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (!e.Source.StartsWith(AppOrigin, StringComparison.OrdinalIgnoreCase)) return;
            string raw;
            try { raw = e.TryGetWebMessageAsString(); } catch { return; }
            Dictionary<string, object> m;
            try { m = json.Deserialize<Dictionary<string, object>>(raw); } catch { return; }
            if (m == null) return;

            switch (Str(m, "type"))
            {
                case "ready":
                    pageReady = true;
                    // After a page reload the tabs are gone: bring back the files that were open, then the queued ones
                    var again = openPaths.ToList();
                    var queued = pending.ToList();
                    pending.Clear();
                    foreach (var p in again) OpenFile(p);
                    foreach (var p in queued) OpenFile(p);
                    break;
                case "open":
                    ShowOpenDialog();
                    break;
                case "drop":
                    if (e.AdditionalObjects != null)
                    {
                        foreach (object o in e.AdditionalObjects)
                        {
                            var f = o as CoreWebView2File;
                            if (f != null && !BlockedExts.Contains(Path.GetExtension(f.Path).ToLowerInvariant())) OpenFile(f.Path);
                        }
                    }
                    break;
                case "tabs":
                    SyncTabs(m);
                    break;
                case "active":
                    currentPath = IsOpen(Str(m, "path")) ? Str(m, "path") : null;
                    Text = currentPath != null ? Path.GetFileName(currentPath) + " - MD Viewer" : "MD Viewer";
                    break;
                case "reload":
                    if (IsOpen(Str(m, "path"))) SendDocument(Str(m, "path"), true);
                    break;
                case "openRelative":
                    OpenRelative(Str(m, "href"), Str(m, "from"));
                    break;
                case "external":
                    OpenExternal(Str(m, "url"));
                    break;
                case "reveal":
                    var rp = Str(m, "path");
                    if (IsOpen(rp) && File.Exists(rp)) Process.Start("explorer.exe", "/select,\"" + rp + "\"");
                    break;
                case "theme":
                    SetDarkTitleBar(Str(m, "dark") == "True");
                    break;
                case "newWindow":
                    try { Process.Start(Application.ExecutablePath, "--new-window"); } catch { }
                    break;
                case "close":
                    Close();
                    break;
            }
        }

        static string Str(Dictionary<string, object> m, string key)
        {
            object v;
            return m.TryGetValue(key, out v) && v != null ? v.ToString() : null;
        }

        bool IsOpen(string path)
        {
            return path != null && openPaths.Contains(path, StringComparer.OrdinalIgnoreCase);
        }

        // The page reports the files in its tabs; watch exactly those
        void SyncTabs(Dictionary<string, object> m)
        {
            object v;
            var list = new List<string>();
            if (m.TryGetValue("paths", out v) && v is System.Collections.IEnumerable)
                foreach (object o in (System.Collections.IEnumerable)v)
                    if (o is string && Path.IsPathRooted((string)o)) list.Add((string)o);
            openPaths.Clear();
            openPaths.AddRange(list);
            foreach (var p in watchers.Keys.ToList())
                if (!IsOpen(p)) { watchers[p].Dispose(); watchers.Remove(p); }
            foreach (var p in openPaths) Watch(p);
        }

        // ---------- documents ----------

        void OpenFile(string path)
        {
            try { path = Path.GetFullPath(path); } catch { return; }
            if (!pageReady) { pending.Add(path); return; }
            if (!File.Exists(path))
            {
                Post(new Dictionary<string, object> { { "type", "error" }, { "message", "File not found:\n" + path } });
                return;
            }
            if (!IsOpen(path)) openPaths.Add(path);
            Watch(path);
            SendDocument(path, false);
        }

        // C:\Notes\A b  ->  https://doc.mdviewer/C/Notes/A%20b/      \\server\share\x  ->  https://doc.mdviewer/unc/server/share/x/
        static string DocBase(string dir)
        {
            string rest;
            if (dir.StartsWith(@"\\")) rest = "unc\\" + dir.Substring(2);
            else if (dir.Length >= 2 && dir[1] == ':') rest = dir.Substring(0, 1) + dir.Substring(2);
            else return "";
            var parts = rest.Split(new[] { '\\' }, StringSplitOptions.RemoveEmptyEntries).Select(Uri.EscapeDataString);
            return DocOrigin + string.Join("/", parts) + "/";
        }

        static string DocUrlToPath(string url)
        {
            Uri u;
            if (!Uri.TryCreate(url, UriKind.Absolute, out u)) return null;
            var parts = u.AbsolutePath.Split(new[] { '/' }, StringSplitOptions.RemoveEmptyEntries).Select(Uri.UnescapeDataString).ToArray();
            if (parts.Length < 2 || parts.Any(p => p == ".." || p.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)) return null;
            string path;
            if (parts[0] == "unc" && parts.Length >= 4) path = @"\\" + string.Join("\\", parts.Skip(1));
            else if (parts[0].Length == 1 && char.IsLetter(parts[0][0])) path = parts[0] + ":\\" + string.Join("\\", parts.Skip(1));
            else return null;
            try { return Path.GetFullPath(path); } catch { return null; }
        }

        void OnDocRequest(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            var env = web.CoreWebView2.Environment;
            string path = DocUrlToPath(e.Request.Uri);
            string type;
            if (path == null || !MediaTypes.TryGetValue(Path.GetExtension(path), out type) || !File.Exists(path))
            {
                e.Response = env.CreateWebResourceResponse(null, 404, "Not Found", "");
                return;
            }
            var deferral = e.GetDeferral();
            Task.Run(() =>
            {
                byte[] data = null;
                try
                {
                    using (var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                    {
                        data = new byte[fs.Length];
                        int read = 0, n;
                        while (read < data.Length && (n = fs.Read(data, read, data.Length - read)) > 0) read += n;
                    }
                }
                catch { data = null; }
                BeginInvoke((Action)(() =>
                {
                    try
                    {
                        e.Response = data != null
                            ? env.CreateWebResourceResponse(new MemoryStream(data), 200, "OK",
                                "Content-Type: " + type + "\r\nContent-Length: " + data.Length + "\r\nCache-Control: no-store")
                            : env.CreateWebResourceResponse(null, 404, "Not Found", "");
                    }
                    finally { deferral.Complete(); }
                }));
            });
        }

        void SendDocument(string path, bool isReload)
        {
            if (!pageReady || path == null || !File.Exists(path)) return;
            string text = null;
            for (int i = 0; i < 6 && text == null; i++)
            {
                try { text = ReadText(path); }
                catch (IOException) { Thread.Sleep(80); }
                catch (UnauthorizedAccessException) { break; }
            }
            if (text == null) return;
            Post(new Dictionary<string, object> {
                { "type", "doc" },
                { "path", path },
                { "name", Path.GetFileName(path) },
                { "text", text },
                { "base", DocBase(Path.GetDirectoryName(path)) },
                { "reload", isReload },
                { "modified", File.GetLastWriteTime(path).ToString("yyyy-MM-dd HH:mm") }
            });
        }

        void Post(Dictionary<string, object> msg)
        {
            if (web.CoreWebView2 != null) web.CoreWebView2.PostWebMessageAsJson(json.Serialize(msg));
        }

        static string ReadText(string path)
        {
            byte[] b = File.ReadAllBytes(path);
            bool bom = (b.Length >= 3 && b[0] == 0xEF && b[1] == 0xBB && b[2] == 0xBF)
                    || (b.Length >= 2 && ((b[0] == 0xFF && b[1] == 0xFE) || (b[0] == 0xFE && b[1] == 0xFF)));
            if (bom)
            {
                using (var r = new StreamReader(new MemoryStream(b), true)) return r.ReadToEnd();
            }
            try { return new UTF8Encoding(false, true).GetString(b); }
            catch (DecoderFallbackException) { return Encoding.Default.GetString(b); } // legacy code page (e.g. CP949)
        }

        void Watch(string path)
        {
            if (watchers.ContainsKey(path)) return;
            try
            {
                var w = new FileSystemWatcher(Path.GetDirectoryName(path), Path.GetFileName(path));
                w.NotifyFilter = NotifyFilters.LastWrite | NotifyFilters.FileName | NotifyFilters.Size;
                FileSystemEventHandler h = delegate { QueueReload(path); };
                w.Changed += h;
                w.Created += h;
                w.Renamed += delegate { QueueReload(path); };
                w.EnableRaisingEvents = true;
                watchers[path] = w;
            }
            catch { }
        }

        void QueueReload(string path)
        {
            if (IsDisposed || !IsHandleCreated) return;
            BeginInvoke(new Action(() =>
            {
                if (!IsOpen(path)) return;
                changed.Add(path);
                reloadTimer.Stop();
                reloadTimer.Start();
            }));
        }

        void ShowOpenDialog()
        {
            using (var dlg = new OpenFileDialog())
            {
                dlg.Filter = "Markdown files|*.md;*.markdown;*.mdown;*.mkd;*.mkdn;*.txt|All files|*.*";
                dlg.Multiselect = true;
                if (currentPath != null) dlg.InitialDirectory = Path.GetDirectoryName(currentPath);
                if (dlg.ShowDialog(this) == DialogResult.OK)
                    foreach (var f in dlg.FileNames) OpenFile(f);
            }
        }

        void OpenRelative(string href, string from)
        {
            if (string.IsNullOrEmpty(href) || !IsOpen(from)) return;
            int cut = href.IndexOfAny(new[] { '#', '?' });
            if (cut >= 0) href = href.Substring(0, cut);
            if (href.Length == 0) return;
            string full;
            try { full = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(from), Uri.UnescapeDataString(href).Replace('/', '\\'))); }
            catch { return; }
            if (!File.Exists(full) && !Directory.Exists(full)) return;
            string ext = Path.GetExtension(full).ToLowerInvariant();
            if (File.Exists(full) && MarkdownExts.Contains(ext)) OpenFile(full);
            else if (!BlockedExts.Contains(ext)) { try { Process.Start(full); } catch { } }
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

        void SetDarkTitleBar(bool dark)
        {
            int v = dark ? 1 : 0;
            try { DwmSetWindowAttribute(Handle, 20, ref v, 4); } catch { }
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

        // ---------- window settings ----------

        string SettingsFile { get { return Path.Combine(dataDir, "window.txt"); } }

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
                zoom = double.Parse(p[5], System.Globalization.CultureInfo.InvariantCulture);
                if (zoom < 0.25 || zoom > 5) zoom = 1.0;
            }
            catch { }
        }

        void SaveWindowSettings()
        {
            try
            {
                Rectangle r = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
                double z = web.CoreWebView2 != null ? web.ZoomFactor : zoom;
                Directory.CreateDirectory(dataDir);
                File.WriteAllText(SettingsFile, string.Join(",", new[] {
                    r.X.ToString(), r.Y.ToString(), r.Width.ToString(), r.Height.ToString(),
                    WindowState == FormWindowState.Maximized ? "1" : "0",
                    z.ToString(System.Globalization.CultureInfo.InvariantCulture) }));
            }
            catch { }
        }
    }
}
