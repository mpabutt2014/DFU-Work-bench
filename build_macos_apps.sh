#!/usr/bin/env bash
# ==============================================================================
# AppleDFU & Serial Workbench — Automated macOS .app & .dmg Builder
# Automatically discovers your installed Xcode & Visual Studio Code toolchains,
# installs any missing prerequisites, and outputs ready-to-install .app and .dmg
# bundles from BOTH builders into ./dist-macos/ without opening an IDE.
#
# Usage:
#   ./build_macos_apps.sh                # Build BOTH Xcode + VS Code (Tauri)
#   ./build_macos_apps.sh --xcode-only   # Build Xcode native .app + .dmg only
#   ./build_macos_apps.sh --vscode-only  # Build VS Code / Tauri .app + .dmg only
#   ./build_macos_apps.sh --no-open      # Do not open Finder when finished
# ==============================================================================

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT_DIR="${ROOT_DIR}/dist-macos"
TMP_BUILD_DIR="$(mktemp -d "${TMPDIR:-/tmp}/appledfu-build.XXXXXX")"
APP_VERSION="0.0.0"
if [[ -f "${ROOT_DIR}/version.json" ]]; then
  PARSED_VER="$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "${ROOT_DIR}/version.json" | head -n 1 || true)"
  if [[ -n "${PARSED_VER}" ]]; then
    APP_VERSION="${PARSED_VER}"
  fi
fi

BUILD_XCODE=1
BUILD_VSCODE=1
OPEN_FINDER=1

for arg in "$@"; do
  case "${arg}" in
    --xcode-only)
      BUILD_XCODE=1
      BUILD_VSCODE=0
      ;;
    --vscode-only)
      BUILD_XCODE=0
      BUILD_VSCODE=1
      ;;
    --no-open)
      OPEN_FINDER=0
      ;;
    --help|-h)
      echo "Usage: ./build_macos_apps.sh [--xcode-only | --vscode-only] [--no-open]"
      exit 0
      ;;
    *)
      echo "Unknown option: ${arg}" >&2
      echo "Usage: ./build_macos_apps.sh [--xcode-only | --vscode-only] [--no-open]" >&2
      exit 1
      ;;
  esac
done

BOLD=$'\033[1m'
CYAN=$'\033[0;36m'
GREEN=$'\033[0;32m'
YELLOW=$'\033[0;33m'
RED=$'\033[0;31m'
RESET=$'\033[0m'

log_step() { printf '\n%s%s==> %s%s\n' "${BOLD}" "${CYAN}" "$1" "${RESET}"; }
log_info() { printf '%s[INFO]%s  %s\n' "${CYAN}" "${RESET}" "$1"; }
log_ok()   { printf '%s[OK]%s    %s\n' "${GREEN}" "${RESET}" "$1"; }
log_warn() { printf '%s[WARN]%s  %s\n' "${YELLOW}" "${RESET}" "$1"; }
log_err()  { printf '%s[ERR]%s   %s\n' "${RED}" "${RESET}" "$1" >&2; }

cleanup() {
  rm -rf "${TMP_BUILD_DIR}" 2>/dev/null || true
}
trap cleanup EXIT

if [[ "$(uname -s)" != "Darwin" ]]; then
  log_err "This automated macOS app builder must be run on a MacBook (macOS)."
  exit 1
fi

ARCH_NAME="$(uname -m)"
MACOS_VER="$(sw_vers -productVersion 2>/dev/null || echo 'macOS')"

printf '\n%s====================================================================%s\n' "${BOLD}" "${RESET}"
printf '%s  AppleDFU & Serial Workbench — Automated macOS .app & .dmg Builder%s\n' "${BOLD}" "${RESET}"
printf '%s  Host: macOS %s (%s)  |  Version: v%s%s\n' "${BOLD}" "${MACOS_VER}" "${ARCH_NAME}" "${APP_VERSION}" "${RESET}"
printf '%s====================================================================%s\n' "${BOLD}" "${RESET}"

# ------------------------------------------------------------------------------
# 1. Gather Tools & Detect Installed Xcode + Visual Studio Code
# ------------------------------------------------------------------------------
log_step "1/5 Gathering system tools, Xcode, and Visual Studio Code"

# Load Homebrew into PATH if installed in standard Apple Silicon / Intel paths
if [[ -x "/opt/homebrew/bin/brew" ]]; then
  eval "$(/opt/homebrew/bin/brew shellenv)"
elif [[ -x "/usr/local/bin/brew" ]]; then
  eval "$(/usr/local/bin/brew shellenv)"
fi

# Locate Xcode.app automatically (without requiring sudo xcode-select)
XCODE_APP=""
if [[ -d "/Applications/Xcode.app" ]]; then
  XCODE_APP="/Applications/Xcode.app"
else
  for candidate in /Applications/Xcode*.app; do
    if [[ -d "${candidate}" ]]; then
      XCODE_APP="${candidate}"
      break
    fi
  done
fi

if [[ -z "${XCODE_APP}" ]] && command -v mdfind >/dev/null 2>&1; then
  FOUND_XCODE="$(mdfind "kMDItemCFBundleIdentifier == 'com.apple.dt.Xcode'" 2>/dev/null | head -n 1 || true)"
  if [[ -n "${FOUND_XCODE}" && -d "${FOUND_XCODE}" ]]; then
    XCODE_APP="${FOUND_XCODE}"
  fi
fi

if [[ -n "${XCODE_APP}" && -d "${XCODE_APP}/Contents/Developer" ]]; then
  export DEVELOPER_DIR="${XCODE_APP}/Contents/Developer"
  XCODE_VER="$(xcodebuild -version 2>/dev/null | tr '\n' ' ' || echo 'installed')"
  log_ok "Xcode detected: ${XCODE_APP} (${XCODE_VER})"
elif xcode-select -p >/dev/null 2>&1; then
  log_warn "Full Xcode.app not found in /Applications; using Command Line Tools ($(xcode-select -p))."
else
  log_err "Xcode or Xcode Command Line Tools not found. Install Xcode from the Mac App Store or run: xcode-select --install"
  exit 1
fi

# Detect Visual Studio Code
VSCODE_APP=""
if [[ -d "/Applications/Visual Studio Code.app" ]]; then
  VSCODE_APP="/Applications/Visual Studio Code.app"
elif [[ -d "${HOME}/Applications/Visual Studio Code.app" ]]; then
  VSCODE_APP="${HOME}/Applications/Visual Studio Code.app"
fi

if [[ -n "${VSCODE_APP}" ]]; then
  log_ok "Visual Studio Code detected: ${VSCODE_APP}"
  if [[ -x "${VSCODE_APP}/Contents/Resources/app/bin/code" ]]; then
    export PATH="${VSCODE_APP}/Contents/Resources/app/bin:${PATH}"
  fi
elif command -v code >/dev/null 2>&1; then
  log_ok "Visual Studio Code CLI detected: $(command -v code)"
else
  log_info "Visual Studio Code app not found in /Applications (Tauri CLI builder still works standalone)."
fi

# Ensure Homebrew is ready if Node or Python is missing
ensure_homebrew() {
  if command -v brew >/dev/null 2>&1; then
    return 0
  fi
  log_info "Installing Homebrew to fetch missing build tools..."
  NONINTERACTIVE=1 /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
  if [[ -x "/opt/homebrew/bin/brew" ]]; then
    eval "$(/opt/homebrew/bin/brew shellenv)"
  elif [[ -x "/usr/local/bin/brew" ]]; then
    eval "$(/usr/local/bin/brew shellenv)"
  fi
}

# Ensure Node.js & npm
if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  log_info "Node.js not found — installing via Homebrew..."
  ensure_homebrew
  brew install node
fi
log_ok "Node.js $(node -v) / npm $(npm -v) ready"

# Ensure Python 3 is available on the host (apps bootstrap their own runtime venv on first launch)
PYTHON_BIN=""
for py_cand in python3.12 /opt/homebrew/opt/python@3.12/bin/python3.12 /usr/local/opt/python@3.12/bin/python3.12 /opt/homebrew/bin/python3 /usr/local/bin/python3 python3; do
  if command -v "${py_cand}" >/dev/null 2>&1; then
    PYTHON_BIN="$(command -v "${py_cand}")"
    break
  elif [[ -x "${py_cand}" ]]; then
    PYTHON_BIN="${py_cand}"
    break
  fi
done

if [[ -z "${PYTHON_BIN}" ]]; then
  log_info "Python 3 not found — installing python@3.12 via Homebrew..."
  ensure_homebrew
  brew install python@3.12
  PYTHON_BIN="$(command -v python3.12 || command -v python3)"
fi
log_ok "Python ready: ${PYTHON_BIN}"

# ------------------------------------------------------------------------------
# 2. Build Production Frontend Bundle (dist/)
# ------------------------------------------------------------------------------
log_step "2/5 Installing frontend packages and building production UI bundle"
(
  cd "${ROOT_DIR}"
  if ! npm install --no-audit --no-fund; then
    log_warn "Retrying npm install with --legacy-peer-deps..."
    npm install --legacy-peer-deps --no-audit --no-fund
  fi
  npm run build
)
if [[ ! -f "${ROOT_DIR}/dist/index.html" ]]; then
  log_err "Frontend build did not produce dist/index.html."
  exit 1
fi
log_ok "Frontend production bundle built at ${ROOT_DIR}/dist"

mkdir -p "${OUT_DIR}"

# Helper to sign a .app bundle cleanly inside-out (without deprecated --deep)
sign_app_bundle() {
  local app_path="$1"
  local bundle_id="$2"
  local entitlements_path="$3"
  local sign_id="${APPLEDFU_CODESIGN_IDENTITY:--}"

  if [[ -d "${app_path}/Contents/Resources/tools" ]]; then
    local tool_bin
    for tool_bin in "${app_path}/Contents/Resources/tools/"*; do
      if [[ -f "${tool_bin}" && -x "${tool_bin}" ]]; then
        codesign --force --sign "${sign_id}" "${tool_bin}"
      fi
    done
  fi

  if [[ -n "${entitlements_path}" && -f "${entitlements_path}" ]]; then
    codesign --force --identifier "${bundle_id}" --entitlements "${entitlements_path}" --sign "${sign_id}" "${app_path}"
  else
    codesign --force --identifier "${bundle_id}" --sign "${sign_id}" "${app_path}"
  fi
}

# Helper to create a drag-to-Applications DMG from any .app bundle
create_dmg_from_app() {
  local app_path="$1"
  local dmg_path="$2"
  local volume_name="$3"

  local dmg_base
  dmg_base="$(basename "${dmg_path}" .dmg)"
  local dmg_stage="${TMP_BUILD_DIR}/dmg_${dmg_base}"
  rm -rf "${dmg_stage}"
  mkdir -p "${dmg_stage}"
  cp -R "${app_path}" "${dmg_stage}/"
  ln -s /Applications "${dmg_stage}/Applications"

  rm -f "${dmg_path}"
  hdiutil create \
    -volname "${volume_name}" \
    -srcfolder "${dmg_stage}" \
    -ov \
    -format UDZO \
    "${dmg_path}" >/dev/null
}

XCODE_APP_OUT=""
XCODE_DMG_OUT=""
VSCODE_APP_OUT=""
VSCODE_DMG_OUT=""

# ------------------------------------------------------------------------------
# 3. Builder 1 — Xcode Native macOS .app & .dmg
# ------------------------------------------------------------------------------
if [[ "${BUILD_XCODE}" -eq 1 ]]; then
  log_step "3/5 Building native macOS .app and .dmg via Xcode"

  XCODE_DERIVED="${TMP_BUILD_DIR}/xcode_derived"
  BUILT_XCODE_APP=""

  if [[ -n "${XCODE_APP}" ]] && command -v xcodebuild >/dev/null 2>&1; then
    log_info "Running headless xcodebuild (Release, ad-hoc signed)..."
    if xcodebuild \
      -project "${ROOT_DIR}/xcode-macos/AppleDFUWorkbench.xcodeproj" \
      -scheme AppleDFUWorkbench \
      -configuration Release \
      -derivedDataPath "${XCODE_DERIVED}" \
      CODE_SIGNING_ALLOWED=NO \
      CODE_SIGN_IDENTITY="-" \
      build >"${TMP_BUILD_DIR}/xcodebuild.log" 2>&1; then
      if [[ -d "${XCODE_DERIVED}/Build/Products/Release/AppleDFUWorkbench.app" ]]; then
        BUILT_XCODE_APP="${XCODE_DERIVED}/Build/Products/Release/AppleDFUWorkbench.app"
        log_ok "xcodebuild succeeded cleanly."
      fi
    else
      log_warn "xcodebuild reported an issue (common if Xcode first-launch license is pending). Falling back to Xcode's swiftc toolchain..."
      tail -n 12 "${TMP_BUILD_DIR}/xcodebuild.log" || true
    fi
  fi

  # Automatic fallback using Xcode's own swiftc compiler so a native .app is still produced
  if [[ -z "${BUILT_XCODE_APP}" ]]; then
    log_info "Compiling native Swift Cocoa app directly with xcrun swiftc..."
    FALLBACK_APP="${TMP_BUILD_DIR}/AppleDFUWorkbench.app"
    mkdir -p "${FALLBACK_APP}/Contents/MacOS" "${FALLBACK_APP}/Contents/Resources"
    cp "${ROOT_DIR}/xcode-macos/Info.plist" "${FALLBACK_APP}/Contents/Info.plist"
    xcrun swiftc \
      -O \
      -target "$(uname -m)-apple-macos12.0" \
      -framework Cocoa \
      -framework WebKit \
      "${ROOT_DIR}/xcode-macos/Sources/main.swift" \
      -o "${FALLBACK_APP}/Contents/MacOS/AppleDFUWorkbench"
    BUILT_XCODE_APP="${FALLBACK_APP}"
    log_ok "Native Swift binary compiled via Xcode toolchain."
  fi

  # Embed dist/, backend/ (including self-contained bootstrap_runtime.sh), icon, version.json, and any local tools inside the .app bundle
  XCODE_APP_FINAL="${OUT_DIR}/AppleDFU Workbench (Xcode).app"
  rm -rf "${XCODE_APP_FINAL}"
  cp -R "${BUILT_XCODE_APP}" "${XCODE_APP_FINAL}"

  RES_DIR="${XCODE_APP_FINAL}/Contents/Resources"
  mkdir -p "${RES_DIR}/backend" "${RES_DIR}/tools"
  rm -rf "${RES_DIR}/dist"
  cp -R "${ROOT_DIR}/dist" "${RES_DIR}/dist"
  cp "${ROOT_DIR}/backend/server.py" "${RES_DIR}/backend/server.py"
  if [[ -d "${ROOT_DIR}/backend/core" ]]; then
    rm -rf "${RES_DIR}/backend/core"
    cp -R "${ROOT_DIR}/backend/core" "${RES_DIR}/backend/core"
    find "${RES_DIR}/backend/core" -type d -name "__pycache__" -exec rm -rf {} + 2>/dev/null || true
    find "${RES_DIR}/backend/core" -type f -name "*.pyc" -delete 2>/dev/null || true
  fi
  if [[ -d "${ROOT_DIR}/backend/routers" ]]; then
    rm -rf "${RES_DIR}/backend/routers"
    cp -R "${ROOT_DIR}/backend/routers" "${RES_DIR}/backend/routers"
    find "${RES_DIR}/backend/routers" -type d -name "__pycache__" -exec rm -rf {} + 2>/dev/null || true
    find "${RES_DIR}/backend/routers" -type f -name "*.pyc" -delete 2>/dev/null || true
  fi
  if [[ -f "${ROOT_DIR}/backend/requirements.txt" ]]; then
    cp "${ROOT_DIR}/backend/requirements.txt" "${RES_DIR}/backend/requirements.txt"
  fi
  if [[ -f "${ROOT_DIR}/backend/bootstrap_runtime.sh" ]]; then
    cp "${ROOT_DIR}/backend/bootstrap_runtime.sh" "${RES_DIR}/backend/bootstrap_runtime.sh"
    chmod +x "${RES_DIR}/backend/bootstrap_runtime.sh"
  fi
  if [[ -f "${ROOT_DIR}/src-tauri/icons/icon.icns" ]]; then
    cp "${ROOT_DIR}/src-tauri/icons/icon.icns" "${RES_DIR}/AppIcon.icns"
  fi
  if [[ -f "${ROOT_DIR}/version.json" ]]; then
    cp "${ROOT_DIR}/version.json" "${RES_DIR}/version.json"
  fi
  if [[ -d "${ROOT_DIR}/tools" ]]; then
    for tool_bin in macvdmtool cfgutil irecovery ideviceinfo idevicesyslog; do
      if [[ -x "${ROOT_DIR}/tools/${tool_bin}" ]]; then
        cp -fL "${ROOT_DIR}/tools/${tool_bin}" "${RES_DIR}/tools/${tool_bin}" 2>/dev/null || true
        chmod +x "${RES_DIR}/tools/${tool_bin}" 2>/dev/null || true
      fi
    done
  fi

  # Sign with explicit bundle identifier and macOS entitlements before packaging DMG
  sign_app_bundle \
    "${XCODE_APP_FINAL}" \
    "com.appledfu.workbench.xcode" \
    "${ROOT_DIR}/xcode-macos/AppleDFUWorkbench.entitlements"

  XCODE_DMG_FINAL="${OUT_DIR}/AppleDFU-Workbench-Xcode-v${APP_VERSION}.dmg"
  log_info "Packaging Xcode installer DMG..."
  create_dmg_from_app "${XCODE_APP_FINAL}" "${XCODE_DMG_FINAL}" "AppleDFU Workbench (Xcode)"

  XCODE_APP_OUT="${XCODE_APP_FINAL}"
  XCODE_DMG_OUT="${XCODE_DMG_FINAL}"
  log_ok "Xcode .app ready: ${XCODE_APP_OUT}"
  log_ok "Xcode .dmg ready: ${XCODE_DMG_OUT}"
else
  log_step "3/5 Skipping Xcode builder (--vscode-only)"
fi

# ------------------------------------------------------------------------------
# 4. Builder 2 — Visual Studio Code / Tauri v2 macOS .app & .dmg
# ------------------------------------------------------------------------------
if [[ "${BUILD_VSCODE}" -eq 1 ]]; then
  log_step "4/5 Building macOS .app and .dmg via Visual Studio Code / Tauri v2 builder"

  if [[ -f "${HOME}/.cargo/env" ]]; then
    # shellcheck disable=SC1091
    source "${HOME}/.cargo/env"
  fi

  if ! command -v cargo >/dev/null 2>&1 || ! command -v rustc >/dev/null 2>&1; then
    log_info "Rust toolchain not found — installing automatically via rustup (required by Tauri)..."
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --no-modify-path
    # shellcheck disable=SC1091
    source "${HOME}/.cargo/env"
  fi
  log_ok "Rust ready: $(rustc --version)"

  # Generate macOS .icns icon set from src-tauri/icons/icon.png if missing
  if [[ -f "${ROOT_DIR}/src-tauri/icons/icon.png" && ! -f "${ROOT_DIR}/src-tauri/icons/icon.icns" ]]; then
    log_info "Generating macOS app icon set (.icns)..."
    (cd "${ROOT_DIR}" && npx --yes @tauri-apps/cli@^2 icon src-tauri/icons/icon.png) >/dev/null 2>&1 || true
  fi

  log_info "Running Tauri v2 production .app bundle build (first compile takes ~1-2 min)..."
  TAURI_OK=0
  if (cd "${ROOT_DIR}" && npx --yes @tauri-apps/cli@^2 build --bundles app); then
    TAURI_OK=1
  fi

  if [[ "${TAURI_OK}" -eq 1 ]]; then
    TAURI_APP_SRC="$(find "${ROOT_DIR}/src-tauri/target/release/bundle/macos" -maxdepth 1 -name "*.app" -print -quit 2>/dev/null || true)"

    if [[ -n "${TAURI_APP_SRC}" && -d "${TAURI_APP_SRC}" ]]; then
      VSCODE_APP_FINAL="${OUT_DIR}/AppleDFU Workbench (VSCode-Tauri).app"
      rm -rf "${VSCODE_APP_FINAL}"
      cp -R "${TAURI_APP_SRC}" "${VSCODE_APP_FINAL}"

      sign_app_bundle \
        "${VSCODE_APP_FINAL}" \
        "com.appledfu.workbench" \
        "${ROOT_DIR}/src-tauri/Entitlements.plist"

      VSCODE_APP_OUT="${VSCODE_APP_FINAL}"
      log_ok "VS Code / Tauri .app ready: ${VSCODE_APP_OUT}"

      # Always package DMG directly from the signed VSCODE_APP_FINAL bundle
      VSCODE_DMG_FINAL="${OUT_DIR}/AppleDFU-Workbench-VSCode-Tauri-v${APP_VERSION}.dmg"
      log_info "Packaging VS Code / Tauri installer DMG from signed .app bundle..."
      create_dmg_from_app "${VSCODE_APP_OUT}" "${VSCODE_DMG_FINAL}" "AppleDFU Workbench (VSCode)"
      VSCODE_DMG_OUT="${VSCODE_DMG_FINAL}"
      log_ok "VS Code / Tauri .dmg ready: ${VSCODE_DMG_OUT}"
    fi
  else
    log_warn "VS Code / Tauri build did not complete. Check the Rust/Tauri messages above."
  fi
else
  log_step "4/5 Skipping VS Code / Tauri builder (--xcode-only)"
fi

# ------------------------------------------------------------------------------
# 5. Summary & Open Output Folder in Finder
# ------------------------------------------------------------------------------
log_step "5/5 Build Summary"

BUILT_COUNT=0
printf '\n%sGenerated macOS Applications & Disk Images in: %s%s\n\n' "${BOLD}" "${OUT_DIR}" "${RESET}"

if [[ -n "${XCODE_APP_OUT}" ]]; then
  printf '  %s✓%s Xcode .app        : %s\n' "${GREEN}" "${RESET}" "${XCODE_APP_OUT}"
  BUILT_COUNT=$((BUILT_COUNT + 1))
fi
if [[ -n "${XCODE_DMG_OUT}" ]]; then
  DMG_SIZE="$(du -sh "${XCODE_DMG_OUT}" | awk '{print $1}')"
  printf '  %s✓%s Xcode .dmg        : %s (%s)\n' "${GREEN}" "${RESET}" "${XCODE_DMG_OUT}" "${DMG_SIZE}"
  BUILT_COUNT=$((BUILT_COUNT + 1))
fi
if [[ -n "${VSCODE_APP_OUT}" ]]; then
  printf '  %s✓%s VS Code/Tauri .app: %s\n' "${GREEN}" "${RESET}" "${VSCODE_APP_OUT}"
  BUILT_COUNT=$((BUILT_COUNT + 1))
fi
if [[ -n "${VSCODE_DMG_OUT}" ]]; then
  DMG_SIZE="$(du -sh "${VSCODE_DMG_OUT}" | awk '{print $1}')"
  printf '  %s✓%s VS Code/Tauri .dmg: %s (%s)\n' "${GREEN}" "${RESET}" "${VSCODE_DMG_OUT}" "${DMG_SIZE}"
  BUILT_COUNT=$((BUILT_COUNT + 1))
fi

echo ""

if [[ "${BUILT_COUNT}" -eq 0 ]]; then
  log_err "No macOS bundles were generated. Review the warnings above."
  exit 1
fi

if [[ "${OPEN_FINDER}" -eq 1 ]]; then
  log_info "Opening ${OUT_DIR} in Finder..."
  open "${OUT_DIR}" || true
fi

log_ok "All done! Double-click any .dmg or drag either .app into Applications."
