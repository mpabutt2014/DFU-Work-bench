import Cocoa
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    private var window: NSWindow!
    private var webView: WKWebView!
    private var bridgeProcess: Process?
    private let bridgeURL = URL(string: "http://127.0.0.1:8765/")!
    private let healthURL = URL(string: "http://127.0.0.1:8765/api/health")!

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupMainMenu()
        setupWindow()
        startLocalBridgeIfNeeded()
        loadWorkbenchWhenReady()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        if let proc = bridgeProcess, proc.isRunning {
            proc.terminate()
            proc.waitUntilExit()
        }
    }

    private func setupWindow() {
        let contentRect = NSRect(x: 0, y: 0, width: 1360, height: 860)
        window = NSWindow(
            contentRect: contentRect,
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "AppleDFU & Serial Workbench"
        window.minSize = NSSize(width: 1024, height: 680)
        window.center()

        let config = WKWebViewConfiguration()
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")

        webView = WKWebView(frame: contentRect, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.autoresizingMask = [.width, .height]

        window.contentView = webView
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        showStartupSplash()
    }

    private func setupMainMenu() {
        let mainMenu = NSMenu()
        NSApp.mainMenu = mainMenu

        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)
        let appMenu = NSMenu()
        appMenuItem.submenu = appMenu
        appMenu.addItem(withTitle: "Reload Workbench", action: #selector(reloadWorkbench), keyEquivalent: "r")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "Quit AppleDFU Workbench", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        let editMenuItem = NSMenuItem()
        mainMenu.addItem(editMenuItem)
        let editMenu = NSMenu(title: "Edit")
        editMenuItem.submenu = editMenu
        editMenu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(NSMenuItem.separator())
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    }

    @objc private func reloadWorkbench() {
        webView.reload()
    }

    private func showStartupSplash() {
        let html = """
        <!doctype html>
        <html>
        <head>
          <meta charset="utf-8" />
          <style>
            body {
              margin: 0;
              height: 100vh;
              display: flex;
              align-items: center;
              justify-content: center;
              background: #F4F6F9;
              color: #0F172A;
              font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", sans-serif;
            }
            @media (prefers-color-scheme: dark) {
              body { background: #0C0F14; color: #F1F5F9; }
              .card { background: #141923 !important; border-color: #2A3548 !important; }
              .sub { color: #94A3B8 !important; }
            }
            .card {
              background: #FFFFFF;
              border: 1px solid #DCE2EB;
              border-radius: 10px;
              padding: 28px 36px;
              text-align: center;
              box-shadow: 0 8px 24px rgba(15, 23, 42, 0.08);
            }
            .title { font-size: 16px; font-weight: 600; margin-bottom: 6px; }
            .sub { font-size: 13px; color: #475569; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
          </style>
        </head>
        <body>
          <div class="card">
            <div class="title">AppleDFU &amp; Serial Workbench</div>
            <div class="sub">Starting local macOS hardware bridge on 127.0.0.1:8765...</div>
          </div>
        </body>
        </html>
        """
        webView.loadHTMLString(html, baseURL: nil)
    }

    private func resolveSavedWorkspaceURL() -> URL? {
        if let envRoot = ProcessInfo.processInfo.environment["APPLEDFU_WORKSPACE"], !envRoot.isEmpty {
            let url = URL(fileURLWithPath: envRoot)
            if FileManager.default.fileExists(atPath: url.path) {
                return url
            }
        }
        if let resURL = Bundle.main.resourceURL {
            let marker = resURL.appendingPathComponent("workspace_path.txt")
            if let raw = try? String(contentsOf: marker, encoding: .utf8) {
                let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty, FileManager.default.fileExists(atPath: trimmed) {
                    return URL(fileURLWithPath: trimmed)
                }
            }
        }
        return nil
    }

    private func resolveBridgePaths() -> (script: URL, distDir: URL?, workDir: URL)? {
        let fm = FileManager.default
        if let resURL = Bundle.main.resourceURL {
            let bundledScript = resURL.appendingPathComponent("backend/server.py")
            let bundledDist = resURL.appendingPathComponent("dist")
            if fm.fileExists(atPath: bundledScript.path) {
                let dist = fm.fileExists(atPath: bundledDist.appendingPathComponent("index.html").path) ? bundledDist : nil
                let workspace = resolveSavedWorkspaceURL() ?? resURL
                return (bundledScript, dist, workspace)
            }
        }
        if let ws = resolveSavedWorkspaceURL() {
            let script = ws.appendingPathComponent("backend/server.py")
            let dist = ws.appendingPathComponent("dist")
            if fm.fileExists(atPath: script.path) {
                return (script, fm.fileExists(atPath: dist.appendingPathComponent("index.html").path) ? dist : nil, ws)
            }
        }
        return nil
    }

    private func resolvePythonBinary(workDir: URL) -> URL {
        let fm = FileManager.default
        var candidates: [String] = []

        if let ws = resolveSavedWorkspaceURL() {
            candidates.append(ws.appendingPathComponent("venv/bin/python").path)
            candidates.append(ws.appendingPathComponent("backend/.venv/bin/python").path)
            candidates.append(ws.appendingPathComponent(".venv/bin/python").path)
        }
        candidates.append(workDir.appendingPathComponent("venv/bin/python").path)
        candidates.append(workDir.appendingPathComponent("backend/.venv/bin/python").path)
        candidates.append("/opt/homebrew/bin/python3")
        candidates.append("/usr/local/bin/python3")
        candidates.append("/usr/bin/python3")

        for path in candidates where fm.isExecutableFile(atPath: path) {
            return URL(fileURLWithPath: path)
        }
        return URL(fileURLWithPath: "/usr/bin/python3")
    }

    private func isBridgeAliveSync() -> Bool {
        let sem = DispatchSemaphore(value: 0)
        var alive = false
        var req = URLRequest(url: healthURL)
        req.timeoutInterval = 0.4
        URLSession.shared.dataTask(with: req) { _, resp, _ in
            if let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode) {
                alive = true
            }
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 0.5)
        return alive
    }

    private func startLocalBridgeIfNeeded() {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            if self.isBridgeAliveSync() {
                return
            }
            guard let paths = self.resolveBridgePaths() else {
                return
            }

            let pythonURL = self.resolvePythonBinary(workDir: paths.workDir)
            let proc = Process()
            proc.executableURL = pythonURL
            proc.arguments = [paths.script.path]
            proc.currentDirectoryURL = paths.workDir

            var env = ProcessInfo.processInfo.environment
            env["APPLEDFU_HOST"] = "127.0.0.1"
            env["APPLEDFU_PORT"] = "8765"
            if let distDir = paths.distDir {
                env["APPLEDFU_DIST_DIR"] = distDir.path
            }
            let existingPath = env["PATH"] ?? "/usr/bin:/bin"
            env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:\(existingPath)"
            proc.environment = env

            proc.standardOutput = FileHandle.nullDevice
            proc.standardError = FileHandle.nullDevice

            do {
                try proc.run()
                self.bridgeProcess = proc
            } catch {
                // Handled gracefully by loadWorkbenchWhenReady fallback
            }
        }
    }

    private func loadWorkbenchWhenReady() {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            var ready = false
            for _ in 0..<28 {
                if self.isBridgeAliveSync() {
                    ready = true
                    break
                }
                Thread.sleep(forTimeInterval: 0.35)
            }

            DispatchQueue.main.async {
                if ready {
                    self.webView.load(URLRequest(url: self.bridgeURL))
                    return
                }
                if let resURL = Bundle.main.resourceURL {
                    let distIndex = resURL.appendingPathComponent("dist/index.html")
                    if FileManager.default.fileExists(atPath: distIndex.path) {
                        self.webView.loadFileURL(distIndex, allowingReadAccessTo: resURL.appendingPathComponent("dist"))
                        return
                    }
                }
                self.webView.load(URLRequest(url: self.bridgeURL))
            }
        }
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        if let url = navigationAction.request.url,
           let scheme = url.scheme?.lowercased(),
           (scheme == "http" || scheme == "https"),
           let host = url.host?.lowercased(),
           host != "127.0.0.1",
           host != "localhost" {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url {
            NSWorkspace.shared.open(url)
        }
        return nil
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.setActivationPolicy(.regular)
app.delegate = delegate
app.run()
