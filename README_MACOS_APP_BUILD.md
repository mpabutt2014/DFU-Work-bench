# Building & Auto-Updating AppleDFU Workbench on macOS (VS Code + Tauri + GitHub Actions)

This project is pre-configured to package the React workbench and local Python hardware bridge (`backend/server.py`) into a native macOS `.app` and `.dmg` using **Tauri v2**, with automated builds and in-app updates powered by **GitHub Releases**.

---

## 1. One-Time macOS & VS Code Setup

Run the following on your Mac:

1. **Install Xcode Command Line Tools** (provides Apple's linker and macOS SDKs):
   ```bash
   xcode-select --install
   ```
2. **Install Rust** (required by Tauri):
   ```bash
   curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
   source "$HOME/.cargo/env"
   rustup target add aarch64-apple-darwin x86_64-apple-darwin
   ```
3. **Install Node.js 22+** and **Python 3.10+** (with your bridge dependencies in `backend/.venv`):
   ```bash
   npm install
   python3 -m venv backend/.venv
   backend/.venv/bin/pip install -r backend/requirements.txt
   ```
4. **Recommended VS Code Extensions**:
   - `rust-lang.rust-analyzer`
   - `tauri-apps.tauri-vscode`

---

## 2. Running & Building Locally in VS Code

- **Live desktop dev window** (starts Vite on port 3000 + native macOS window + auto-starts `backend/server.py` if port `8765` is free):
  ```bash
  npm run tauri:dev
  ```
- **Local `.app` and `.dmg` build**:
  ```bash
  npm run tauri:build
  ```
  Outputs appear in `src-tauri/target/release/bundle/macos/` and `src-tauri/target/release/bundle/dmg/`.

---

## 3. Setting Up Automatic GitHub Releases & In-App Updates

When you push changes from here to GitHub and push a version tag, GitHub Actions will automatically compile a fresh Universal macOS `.dmg` + updater manifest (`latest.json`) and publish it to GitHub Releases. Installed apps and the web workbench check that release feed via the **Updates & macOS App** button in the sidebar footer.

### Step A: Generate an Ed25519 Signing Key Pair
Run locally (never commit the private key file to Git):
```bash
npx @tauri-apps/cli signer generate -w ~/.tauri/appledfu.key
```
Copy the printed **public key** and save the private key file + password safely.

### Step B: Configure `src-tauri/tauri.conf.json`
Replace the two placeholder values under `plugins.updater`:
- `endpoints`: `["https://github.com/<YOUR_GITHUB_USER>/<YOUR_REPO>/releases/latest/download/latest.json"]`
- `pubkey`: paste your generated public key string.

### Step C: Add GitHub Repository Secrets
In GitHub, go to **Settings → Secrets and variables → Actions → New repository secret** and add:
- `TAURI_SIGNING_PRIVATE_KEY`: full contents of `~/.tauri/appledfu.key`
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: the password you chose when generating the key (leave empty if none)

### Step D: Ship an Automatic Update
1. Bump `"version"` in `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, and `APP_VERSION` in `src/components/AppUpdateModal.tsx` (for example, `2.1.1`).
2. Commit and push to `main`, then push the matching tag:
   ```bash
   git add -A
   git commit -m "Release v2.1.1"
   git push origin main
   git tag v2.1.1
   git push origin v2.1.1
   ```
3. **GitHub Actions** (`.github/workflows/release-macos.yml`) builds the universal macOS `.dmg`, `.app.tar.gz`, `.sig`, and `latest.json` and publishes a GitHub Release automatically.
4. Open **Updates & macOS App** in the sidebar, enter your `owner/repo`, and click **Check GitHub** to pull and install the new release.
