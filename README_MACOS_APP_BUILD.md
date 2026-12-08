# Building & Auto-Updating AppleDFU Workbench on macOS (Zero-Touch Xcode + VS Code)

You do **not** need to open Xcode or write code in Visual Studio Code to build the macOS `.app` or `.dmg`.

---

## Option A: One-Command Automatic Build (Both Xcode & VS Code / Tauri)

Open **Terminal** in the project folder and run:

```bash
chmod +x build_macos_apps.sh Build_MacOS_Apps.command && ./build_macos_apps.sh
```

*(Or simply double-click **`Build_MacOS_Apps.command`** in macOS Finder, or press **`Cmd + Shift + B`** inside Visual Studio Code.)*

### What the script does automatically:
1. Finds your installed **Xcode.app** and **Visual Studio Code** automatically.
2. Checks and installs any missing tools (**Homebrew**, **Node.js**, **Python 3**, backend `venv`, and **Rust** for Tauri).
3. Compiles the React workbench UI (`dist/`).
4. Runs **Xcode (`xcodebuild`)** headlessly to create a native Swift Cocoa macOS app + installer DMG:
   - `dist-macos/AppleDFU Workbench (Xcode).app`
   - `dist-macos/AppleDFU-Workbench-Xcode-v2.1.0.dmg`
5. Runs the **VS Code / Tauri v2** builder to create the Tauri macOS app + installer DMG:
   - `dist-macos/AppleDFU Workbench (VSCode-Tauri).app`
   - `dist-macos/AppleDFU-Workbench-VSCode-Tauri-v2.1.0.dmg`
6. Opens `dist-macos/` in **Finder** automatically so you can double-click a `.dmg` or drag the `.app` to **Applications**.

### Optional flags:
- Build **Xcode only**: `./build_macos_apps.sh --xcode-only` (or `npm run build:xcode`)
- Build **VS Code / Tauri only**: `./build_macos_apps.sh --vscode-only` (or `npm run build:vscode`)

---

## Option B: Automatic Online Updates via GitHub Releases

When you push changes to GitHub and push a version tag, GitHub Actions (`.github/workflows/release-macos.yml`) automatically builds a Universal macOS `.dmg` + signed updater manifest (`latest.json`) and publishes it to GitHub Releases.

### Step 1: Generate an Ed25519 Signing Key Pair
Run locally (never commit the private key to Git):
```bash
npx @tauri-apps/cli signer generate -w ~/.tauri/appledfu.key
```

### Step 2: Configure `src-tauri/tauri.conf.json`
Replace the two placeholders under `plugins.updater`:
- `endpoints`: `["https://github.com/<YOUR_GITHUB_USER>/<YOUR_REPO>/releases/latest/download/latest.json"]`
- `pubkey`: paste your generated public key string.

### Step 3: Add GitHub Repository Secrets
In GitHub (**Settings → Secrets and variables → Actions → New repository secret**), add:
- `TAURI_SIGNING_PRIVATE_KEY`: full contents of `~/.tauri/appledfu.key`
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: your key password (or blank if none)

### Step 4: Ship an Update
```bash
git add -A
git commit -m "Release v2.1.1"
git push origin main
git tag v2.1.1
git push origin v2.1.1
```
Open **Updates & macOS App** in the workbench sidebar, enter your `owner/repo`, and click **Check Updates**.
