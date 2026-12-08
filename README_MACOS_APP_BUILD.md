# Building & Auto-Updating AppleDFU Workbench on macOS (Zero-Touch Xcode + VS Code)

You do **not** need to open Xcode or write code in Visual Studio Code to build the macOS `.app` or `.dmg`.

---

## Automatic Version Numbering (Every Push to GitHub)

The app starts cleanly at **`v2.0.0`** (tracked in `version.json`).

Whenever you make changes and push to **`main`** (or **`master`**):
1. **GitHub Actions** automatically inspects `version.json` and all previous Git tags (`v*`).
2. It assigns the next **unique, never-repeated version number** (`2.0.0` → `2.1.0` → `2.2.0` → `2.3.0`, etc.) and syncs it across the UI (`src/version.ts`), `package.json`, Tauri (`src-tauri/tauri.conf.json` & `Cargo.toml`), Xcode (`xcode-macos/Info.plist`), the local Python bridge, and the macOS DMG builder.
3. It commits the new version, creates the matching `vX.Y.Z` Git tag, compiles a Universal macOS `.app` & `.dmg`, and publishes it automatically to **GitHub Releases**.

> **Optional commit tags:** Include `[patch]` in your commit message for a `2.0.0 → 2.0.1` increment, or `[major]` for a `2.0.0 → 3.0.0` increment. You can also bump locally anytime with `npm run version:bump`.

---

## Option A: One-Command Automatic Build on Your MacBook (Xcode + VS Code)

Open **Terminal** in the project folder and run:

```bash
chmod +x build_macos_apps.sh Build_MacOS_Apps.command && ./build_macos_apps.sh
```

*(Or simply double-click **`Build_MacOS_Apps.command`** in macOS Finder, or press **`Cmd + Shift + B`** inside Visual Studio Code.)*

Outputs are placed in `./dist-macos/` and opened automatically in Finder:
- `AppleDFU Workbench (Xcode).app` & `AppleDFU-Workbench-Xcode-v<version>.dmg`
- `AppleDFU Workbench (VSCode-Tauri).app` & `AppleDFU-Workbench-VSCode-Tauri-v<version>.dmg`

---

## Option B: Enabling Signed In-App Updates (Optional)

Even without signing keys, GitHub Actions automatically builds and publishes a `.dmg` on every push to `main`. To also enable cryptographically signed one-click Tauri in-app updates:

1. Generate an Ed25519 key pair locally (never commit the private key):
   ```bash
   npx @tauri-apps/cli signer generate -w ~/.tauri/appledfu.key
   ```
2. Paste the public key and your repo URL into `src-tauri/tauri.conf.json` under `plugins.updater`.
3. In GitHub (**Settings → Secrets and variables → Actions**), add:
   - `TAURI_SIGNING_PRIVATE_KEY`: full contents of `~/.tauri/appledfu.key`
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: your key password (or blank if none)
4. Just push your changes to `main` — no manual tagging required!
