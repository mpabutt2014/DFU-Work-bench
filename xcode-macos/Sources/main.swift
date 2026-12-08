import Cocoa
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    private var window: NSWindow!
    private var webView: WKWebView!
    private var engineProcess: Process?
    private let appURL = URL(string: "http://127.0.0.1:8765/")!
    private let healthURL = URL(string: "http://127.0.0.1:8765/api/health")!

    private var appSupportDir: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support")
        return base.appendingPathComponent("AppleDFU Workbench", isDirectory: true)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupMainMenu()
        setupWindow()
        bootstrapAndStartEmbeddedEngine()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        if let proc = engineProcess, proc.isRunning {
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
        // Identify native standalone desktop mode so the UI never shows browser/terminal bridge prompts
        let desktopMarker = WKUserScript(
            source: "window.__APPLEDFU_DESKTOP__ = true; window.__APPLEDFU_RUNTIME__ = 'xcode';",
            injectionTime: .atDocumentStart,
            forMainFrameOnly: false
        )
        config.userContentController.addUserScript(desktopMarker)
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")

        webView = WKWebView(frame: contentRect, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.autoresizingMask = [.width, .height]

        window.contentView = webView
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        showSplash(status: "Initializing embedded workbench runtime...")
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

    private func escapeHtml(_ raw: String) -> String {
        return raw
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
    }

    private func showSplash(status: String) {
        let safeStatus = escapeHtml(status)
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
              padding: 30px 38px;
              width: 440px;
              text-align: center;
              box-shadow: 0 8px 24px rgba(15, 23, 42, 0.08);
            }
            .spinner {
              width: 24px;
              height: 24px;
              border: 2.5px solid rgba(37, 99, 235, 0.25);
              border-top-color: #2563EB;
              border-radius: 50%;
              margin: 0 auto 16px auto;
              animation: spin 0.85s linear infinite;
            }
            @keyframes spin { to { transform: rotate(360deg); } }
            .title { font-size: 16px; font-weight: 600; margin-bottom: 8px; }
            .sub {
              font-size: 12px;
              color: #475569;
              font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
              line-height: 1.5;
            }
          </style>
        </head>
        <body>
          <div class="card">
            <div class="spinner"></div>
            <div class="title">AppleDFU &amp; Serial Workbench</div>
            <div id="status" class="sub">\(safeStatus)</div>
          </div>
        </body>
        </html>
        """
        DispatchQueue.main.async {
            self.webView.loadHTMLString(html, baseURL: nil)
        }
    }

    private func updateSplashStatus(_ status: String) {
        let safe = status
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "'", with: "\\'")
            .replacingOccurrences(of: "\n", with: " ")
        DispatchQueue.main.async {
            self.webView.evaluateJavaScript(
                "var el = document.getElementById('status'); if (el) el.textContent = '\(safe)';",
                completionHandler: nil
            )
        }
    }

    private func resolveEngineResources() -> (script: URL, bootstrap: URL?, distDir: URL?, baseDir: URL)? {
        let fm = FileManager.default
        if let resURL = Bundle.main.resourceURL {
            let bundledScript = resURL.appendingPathComponent("backend/server.py")
            let bundledBootstrap = resURL.appendingPathComponent("backend/bootstrap_runtime.sh")
            let bundledDist = resURL.appendingPathComponent("dist")
            if fm.fileExists(atPath: bundledScript.path) {
                return (
                    bundledScript,
                    fm.fileExists(atPath: bundledBootstrap.path) ? bundledBootstrap : nil,
                    fm.fileExists(atPath: bundledDist.appendingPathComponent("index.html").path) ? bundledDist : nil,
                    resURL
                )
            }
        }
        return nil
    }

    private func isEngineAliveSync() -> Bool {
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

    private func runBootstrapIfNeeded(bootstrapURL: URL, dataDir: URL) {
        let fm = FileManager.default
        let venvPython = dataDir.appendingPathComponent("venv/bin/python")
        let needsPrepare = !fm.isExecutableFile(atPath: venvPython.path)

        if !needsPrepare {
            return
        }

        updateSplashStatus("First-time setup: installing embedded app runtime...")

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/bin/bash")
        proc.arguments = [bootstrapURL.path, "--prepare-runtime"]
        var env = ProcessInfo.processInfo.environment
        env["APPLEDFU_DATA_DIR"] = dataDir.path
        env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:\(env["PATH"] ?? "")"
        proc.environment = env

        let pipe = Pipe()
        proc.standardOutput = pipe
        proc.standardError = pipe

        pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty { return }
            if let text = String(data: data, encoding: .utf8) {
                let lastLine = text
                    .split(separator: "\n")
                    .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                    .last(where: { !$0.isEmpty })
                if let line = lastLine {
                    self?.updateSplashStatus(line)
                }
            }
        }

        do {
            try proc.run()
            proc.waitUntilExit()
        } catch {
            updateSplashStatus("Continuing with system Python runtime...")
        }
        pipe.fileHandleForReading.readabilityHandler = nil
    }

    private func triggerFirstRunToolsInstallIfNeeded(bootstrapURL: URL, dataDir: URL) {
        let fm = FileManager.default
        let marker = dataDir.appendingPathComponent(".tools_initialized_v1")
        if fm.fileExists(atPath: marker.path) {
            return
        }
        DispatchQueue.global(qos: .utility).async {
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: "/bin/bash")
            proc.arguments = [bootstrapURL.path, "--tools-only"]
            var env = ProcessInfo.processInfo.environment
            env["APPLEDFU_DATA_DIR"] = dataDir.path
            env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:\(env["PATH"] ?? "")"
            proc.environment = env
            proc.standardOutput = FileHandle.nullDevice
            proc.standardError = FileHandle.nullDevice
            do {
                try proc.run()
                proc.waitUntilExit()
                if proc.terminationStatus == 0 {
                    try? "ok\n".write(to: marker, atomically: true, encoding: .utf8)
                }
            } catch {
                // User can re-run from inside the App Tools manager anytime
            }
        }
    }

    private func resolvePythonBinary(dataDir: URL) -> URL {
        let fm = FileManager.default
        let candidates = [
            dataDir.appendingPathComponent("venv/bin/python").path,
            "/opt/homebrew/opt/python@3.12/bin/python3.12",
            "/usr/local/opt/python@3.12/bin/python3.12",
            "/opt/homebrew/bin/python3",
            "/usr/local/bin/python3",
            "/usr/bin/python3",
        ]
        for path in candidates where fm.isExecutableFile(atPath: path) {
            return URL(fileURLWithPath: path)
        }
        return URL(fileURLWithPath: "/usr/bin/python3")
    }

    private func bootstrapAndStartEmbeddedEngine() {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            let fm = FileManager.default
            let dataDir = self.appSupportDir
            try? fm.createDirectory(at: dataDir, withIntermediateDirectories: true)

            guard let resources = self.resolveEngineResources() else {
                self.updateSplashStatus("App bundle resources missing.")
                return
            }

            if !self.isEngineAliveSync() {
                if let bootstrap = resources.bootstrap {
                    self.runBootstrapIfNeeded(bootstrapURL: bootstrap, dataDir: dataDir)
                }

                self.updateSplashStatus("Starting built-in USB & DFU hardware engine...")
                let pythonURL = self.resolvePythonBinary(dataDir: dataDir)
                let proc = Process()
                proc.executableURL = pythonURL
                proc.arguments = [resources.script.path]
                proc.currentDirectoryURL = resources.baseDir

                var env = ProcessInfo.processInfo.environment
                env["APPLEDFU_HOST"] = "127.0.0.1"
                env["APPLEDFU_PORT"] = "8765"
                env["APPLEDFU_DATA_DIR"] = dataDir.path
                if let distDir = resources.distDir {
                    env["APPLEDFU_DIST_DIR"] = distDir.path
                }
                env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:\(env["PATH"] ?? "")"
                proc.environment = env
                proc.standardOutput = FileHandle.nullDevice
                proc.standardError = FileHandle.nullDevice

                do {
                    try proc.run()
                    self.engineProcess = proc
                } catch {
                    self.updateSplashStatus("Could not launch embedded runtime.")
                }
            }

            var ready = false
            for _ in 0..<40 {
                if self.isEngineAliveSync() {
                    ready = true
                    break
                }
                Thread.sleep(forTimeInterval: 0.3)
            }

            if let bootstrap = resources.bootstrap {
                self.triggerFirstRunToolsInstallIfNeeded(bootstrapURL: bootstrap, dataDir: dataDir)
            }

            DispatchQueue.main.async {
                if ready {
                    self.webView.load(URLRequest(url: self.appURL))
                    return
                }
                if let distDir = resources.distDir {
                    let indexURL = distDir.appendingPathComponent("index.html")
                    self.webView.loadFileURL(indexURL, allowingReadAccessTo: distDir)
                    return
                }
                self.webView.load(URLRequest(url: self.appURL))
            }
        }
    }

    // Auto-recover if macOS ever terminates the WKWebView renderer process under memory pressure
    // (e.g. during a long DFU restore) — reloads immediately and re-attaches to the live backend job.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in
            guard let self = self else { return }
            self.webView.load(URLRequest(url: self.appURL))
        }
    }

    // Keep ALL navigation strictly inside the app window — never launch Safari or Chrome
    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        decisionHandler(.allow)
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let reqURL = navigationAction.request.url {
            webView.load(URLRequest(url: reqURL))
        }
        return nil
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.setActivationPolicy(.regular)
app.delegate = delegate
app.run()
