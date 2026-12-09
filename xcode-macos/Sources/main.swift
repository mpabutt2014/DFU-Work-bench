import Cocoa
import Darwin
import Security
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    private var window: NSWindow!
    private var webView: WKWebView!
    private var engineProcess: Process?
    private var engineLogHandle: FileHandle?
    private let appURL = URL(string: "http://127.0.0.1:8765/")!
    private let healthURL = URL(string: "http://127.0.0.1:8765/api/health")!

    private let authToken: String = {
        var bytes = [UInt8](repeating: 0, count: 32)
        let status = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        if status == errSecSuccess {
            return bytes.map { String(format: "%02x", $0) }.joined()
        }
        return (UUID().uuidString + UUID().uuidString)
            .replacingOccurrences(of: "-", with: "")
            .lowercased()
    }()

    private var appSupportDir: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support")
        return base.appendingPathComponent("AppleDFU Workbench", isDirectory: true)
    }

    private var engineLogURL: URL {
        let logsBase = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask).first?
            .appendingPathComponent("Logs", isDirectory: true)
            ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs", isDirectory: true)
        let dir = logsBase.appendingPathComponent("AppleDFU Workbench", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("engine.log")
    }

    private func openEngineLogFileHandle() -> FileHandle? {
        let url = engineLogURL
        let fm = FileManager.default
        if !fm.fileExists(atPath: url.path) {
            fm.createFile(atPath: url.path, contents: nil)
        }
        guard let handle = try? FileHandle(forWritingTo: url) else {
            return nil
        }
        _ = try? handle.seekToEnd()
        return handle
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
            let deadline = Date().addingTimeInterval(3.0)
            while proc.isRunning && Date() < deadline {
                Thread.sleep(forTimeInterval: 0.05)
            }
            if proc.isRunning {
                kill(proc.processIdentifier, SIGKILL)
            }
        }
        try? engineLogHandle?.close()
        engineLogHandle = nil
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
        // Identify native standalone desktop mode & inject per-launch loopback auth token in main frame only
        let desktopMarker = WKUserScript(
            source: "window.__APPLEDFU_DESKTOP__ = true; window.__APPLEDFU_RUNTIME__ = 'xcode'; window.__APPLEDFU_AUTH_TOKEN__ = '\(authToken)';",
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        config.userContentController.addUserScript(desktopMarker)
        #if DEBUG
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")
        #else
        config.preferences.setValue(false, forKey: "developerExtrasEnabled")
        #endif

        webView = WKWebView(frame: contentRect, configuration: config)
        webView.setValue(false, forKey: "drawsBackground")
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.autoresizingMask = [.width, .height]

        // Cross-OS vibrancy backdrop (macOS 12 Monterey through macOS 26 Tahoe)
        let visualEffect = NSVisualEffectView(frame: contentRect)
        visualEffect.autoresizingMask = [.width, .height]
        visualEffect.material = .underWindowBackground
        visualEffect.blendingMode = .behindWindow
        visualEffect.state = .active
        visualEffect.addSubview(webView)

        window.isOpaque = false
        window.backgroundColor = .clear
        window.contentView = visualEffect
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
              background:
                radial-gradient(620px circle at 12% 10%, rgba(56, 189, 248, 0.22), transparent 62%),
                radial-gradient(560px circle at 88% 16%, rgba(99, 102, 241, 0.16), transparent 60%),
                linear-gradient(155deg, #EEF4FB 0%, #E6EEF8 55%, #ECF2FA 100%);
              color: #0F172A;
              font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", sans-serif;
            }
            .card {
              background: rgba(255, 255, 255, 0.92);
              border: 1px solid rgba(15, 23, 42, 0.12);
              border-radius: 16px;
              padding: 32px 40px;
              width: 440px;
              text-align: center;
              box-shadow:
                inset 0 1px 0 rgba(255, 255, 255, 0.88),
                0 18px 42px -16px rgba(15, 23, 42, 0.2);
            }
            @supports ((-webkit-backdrop-filter: blur(1px)) or (backdrop-filter: blur(1px))) {
              .card {
                background: rgba(255, 255, 255, 0.68);
                -webkit-backdrop-filter: blur(22px) saturate(175%);
                backdrop-filter: blur(22px) saturate(175%);
              }
            }
            @media (prefers-color-scheme: dark) {
              body {
                background:
                  radial-gradient(640px circle at 12% 10%, rgba(56, 189, 248, 0.22), transparent 60%),
                  radial-gradient(580px circle at 88% 18%, rgba(59, 130, 246, 0.18), transparent 60%),
                  linear-gradient(155deg, #070B14 0%, #0C1322 55%, #09101D 100%);
                color: #F1F5F9;
              }
              .card {
                background: rgba(16, 24, 38, 0.92);
                border-color: rgba(148, 163, 184, 0.24);
                box-shadow:
                  inset 0 1px 0 rgba(255, 255, 255, 0.14),
                  0 22px 52px -18px rgba(0, 0, 0, 0.65);
              }
              @supports ((-webkit-backdrop-filter: blur(1px)) or (backdrop-filter: blur(1px))) {
                .card {
                  background: rgba(16, 24, 38, 0.66);
                }
              }
              .sub { color: #94A3B8; }
            }
            @media (prefers-reduced-transparency: reduce) {
              .card {
                -webkit-backdrop-filter: none !important;
                backdrop-filter: none !important;
                background: #FFFFFF;
              }
              @media (prefers-color-scheme: dark) {
                .card { background: #141923; }
              }
            }
            .logo {
              width: 48px;
              height: 48px;
              margin: 0 auto 14px auto;
              border-radius: 13px;
              overflow: hidden;
              box-shadow:
                inset 0 1px 0 rgba(255, 255, 255, 0.6),
                0 10px 24px -8px rgba(37, 99, 235, 0.45);
            }
            .spinner {
              width: 20px;
              height: 20px;
              border: 2px solid rgba(37, 99, 235, 0.24);
              border-top-color: #2563EB;
              border-radius: 50%;
              margin: 14px auto 0 auto;
              animation: spin 0.85s linear infinite;
            }
            @keyframes spin { to { transform: rotate(360deg); } }
            .title { font-size: 16px; font-weight: 600; margin-bottom: 6px; letter-spacing: -0.01em; }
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
            <div class="logo">
              <svg viewBox="0 0 64 64" width="48" height="48" fill="none">
                <defs>
                  <linearGradient id="sp-bg" x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stop-color="#60A5FA"/>
                    <stop offset="50%" stop-color="#2563EB"/>
                    <stop offset="100%" stop-color="#0F172A"/>
                  </linearGradient>
                  <linearGradient id="sp-slab" x1="12" y1="10" x2="52" y2="54" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.58"/>
                    <stop offset="100%" stop-color="#BFDBFE" stop-opacity="0.16"/>
                  </linearGradient>
                </defs>
                <rect width="64" height="64" rx="14" fill="url(#sp-bg)"/>
                <rect x="8" y="8" width="48" height="48" rx="11" fill="url(#sp-slab)" stroke="#FFFFFF" stroke-opacity="0.65" stroke-width="1.2"/>
                <rect x="21" y="21" width="22" height="22" rx="4.5" fill="#F8FAFC" fill-opacity="0.92"/>
                <path d="M33.2 26.2L28.8 32.5h3.1l-1.1 5.3 4.4-6.3h-3.1l1.1-5.3z" fill="#1D4ED8"/>
              </svg>
            </div>
            <div class="title">AppleDFU &amp; Serial Workbench</div>
            <div id="status" class="sub">\(safeStatus)</div>
            <div class="spinner"></div>
          </div>
        </body>
        </html>
        """
        DispatchQueue.main.async {
            self.webView.loadHTMLString(html, baseURL: nil)
        }
    }

    private func updateSplashStatus(_ status: String) {
        let cleaned = status
            .replacingOccurrences(of: "\r\n", with: " ")
            .replacingOccurrences(of: "\r", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard let jsonData = try? JSONSerialization.data(withJSONObject: [cleaned], options: []),
              let jsonArray = String(data: jsonData, encoding: .utf8) else {
            return
        }
        DispatchQueue.main.async {
            self.webView.evaluateJavaScript(
                "var el = document.getElementById('status'); if (el) el.textContent = (\(jsonArray))[0];",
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

    private func hasRequiredPythonPackages(pythonURL: URL) -> Bool {
        guard FileManager.default.isExecutableFile(atPath: pythonURL.path) else {
            return false
        }
        let proc = Process()
        proc.executableURL = pythonURL
        proc.arguments = [
            "-c",
            "import fastapi, uvicorn, aiohttp, serial, multipart, pydantic, websockets"
        ]
        proc.standardOutput = FileHandle.nullDevice
        proc.standardError = FileHandle.nullDevice
        do {
            try proc.run()
            proc.waitUntilExit()
            return proc.terminationStatus == 0
        } catch {
            return false
        }
    }

    private func runBootstrapIfNeeded(bootstrapURL: URL, dataDir: URL) {
        let venvPython = dataDir.appendingPathComponent("venv/bin/python")
        if hasRequiredPythonPackages(pythonURL: venvPython) {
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
                    .replacingOccurrences(of: "\r", with: "\n")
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
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: "/bin/bash")
            proc.arguments = [bootstrapURL.path, "--tools-only"]
            var env = ProcessInfo.processInfo.environment
            env["APPLEDFU_DATA_DIR"] = dataDir.path
            env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:\(env["PATH"] ?? "")"
            proc.environment = env
            let logHandle = self?.openEngineLogFileHandle()
            proc.standardOutput = logHandle ?? FileHandle.nullDevice
            proc.standardError = logHandle ?? FileHandle.nullDevice
            do {
                try proc.run()
                proc.waitUntilExit()
                if proc.terminationStatus == 0 {
                    try? "ok\n".write(to: marker, atomically: true, encoding: .utf8)
                }
            } catch {
                // User can re-run from inside the App Tools manager anytime
            }
            try? logHandle?.close()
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
                env["APPLEDFU_AUTH_TOKEN"] = self.authToken
                if let distDir = resources.distDir {
                    env["APPLEDFU_DIST_DIR"] = distDir.path
                }
                env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:\(env["PATH"] ?? "")"
                proc.environment = env

                let logHandle = self.openEngineLogFileHandle()
                self.engineLogHandle = logHandle
                proc.standardOutput = logHandle ?? FileHandle.nullDevice
                proc.standardError = logHandle ?? FileHandle.nullDevice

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

    private func isLocalAppURL(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased() else { return false }
        if scheme == "about" || scheme == "file" || scheme == "blob" || scheme == "data" {
            return true
        }
        if (scheme == "http" || scheme == "https"),
           let host = url.host?.lowercased(),
           (host == "127.0.0.1" || host == "localhost") {
            return true
        }
        return false
    }

    // Keep local workbench navigation inside the app window, but open external links in the default browser
    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        if let url = navigationAction.request.url,
           let scheme = url.scheme?.lowercased(),
           (scheme == "http" || scheme == "https"),
           !isLocalAppURL(url) {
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
        if let reqURL = navigationAction.request.url {
            if isLocalAppURL(reqURL) {
                webView.load(URLRequest(url: reqURL))
            } else if let scheme = reqURL.scheme?.lowercased(),
                      scheme == "http" || scheme == "https" {
                NSWorkspace.shared.open(reqURL)
            }
        }
        return nil
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.setActivationPolicy(.regular)
app.delegate = delegate
app.run()
