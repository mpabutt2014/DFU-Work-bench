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
APP_VERSION="2.0.0"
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

BOLD="\033[1m"
CYAN="\033[0;36m"
GREEN="\033[0;32m"
YELLOW="\033[0;33m"
RED="\033[0;31m"
RESET="\033[0m"

log_step() { printf "\n${BOLD}${CYAN}==> %s${RESET}\n" "$1"; }
log_info() { printf "${CYAN}[INFO]${RESET}  %s\n" "$1"; }
log_ok()   { printf "${GREEN}[OK]${RESET}    %s\n" "$1"; }
log_warn() { printf "${YELLOW}[WARN]${RESET}  %s\n" "$1"; }
log_err()  { printf "${RED}[ERR]${RESET}   %s\n" "$1" >&2; }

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

printf "\n${BOLD}====================================================================${RESET}\n"
printf "${BOLD}  AppleDFU & Serial Workbench — Automated macOS .app & .dmg Builder${RESET}\n"
printf "${BOLD}  Host: macOS %s (%s)  |  Version: v%s${RESET}\n" "${MACOS_VER}" "${ARCH_NAME}" "${APP_VERSION}"
printf "${BOLD}====================================================================${RESET}\n"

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

# Ensure Python 3 + backend virtual environment so the built .app launches its bridge cleanly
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

VENV_DIR="${ROOT_DIR}/venv"
if [[ ! -x "${VENV_DIR}/bin/python" ]]; then
  log_info "Setting up local Python virtual environment at ${VENV_DIR}..."
  "${PYTHON_BIN}" -m venv "${VENV_DIR}"
fi
if [[ -f "${ROOT_DIR}/backend/requirements.txt" ]]; then
  log_info "Verifying Python hardware bridge dependencies..."
  "${VENV_DIR}/bin/pip" install --quiet -r "${ROOT_DIR}/backend/requirements.txt"
  log_ok "Local FastAPI hardware bridge environment ready."
fi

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

# Helper to create a drag-to-Applications DMG from any .app bundle
create_dmg_from_app() {
  local app_path="$1"
  local dmg_path="$2"
  local volume_name="$3"

  local dmg_stage="${TMP_BUILD_DIR}/dmg_$(basename "${dmg_path}" .dmg)"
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
      -framework Cocoa \
      -framework WebKit \
      "${ROOT_DIR}/xcode-macos/Sources/main.swift" \
      -o "${FALLBACK_APP}/Contents/MacOS/AppleDFUWorkbench"
    BUILT_XCODE_APP="${FALLBACK_APP}"
    log_ok "Native Swift binary compiled via Xcode toolchain."
  fi

  # Embed dist/, backend/ (including self-contained bootstrap_runtime.sh), version.json, and any local tools inside the .app bundle
  XCODE_APP_FINAL="${OUT_DIR}/AppleDFU Workbench (Xcode).app"
  rm -rf "${XCODE_APP_FINAL}"
  cp -R "${BUILT_XCODE_APP}" "${XCODE_APP_FINAL}"

  RES_DIR="${XCODE_APP_FINAL}/Contents/Resources"
  mkdir -p "${RES_DIR}/backend" "${RES_DIR}/tools"
  rm -rf "${RES_DIR}/dist"
  cp -R "${ROOT_DIR}/dist" "${RES_DIR}/dist"
  cp "${ROOT_DIR}/backend/server.py" "${RES_DIR}/backend/server.py"
  if [[ -f "${ROOT_DIR}/backend/requirements.txt" ]]; then
    cp "${ROOT_DIR}/backend/requirements.txt" "${RES_DIR}/backend/requirements.txt"
  fi
  if [[ -f "${ROOT_DIR}/backend/bootstrap_runtime.sh" ]]; then
    cp "${ROOT_DIR}/backend/bootstrap_runtime.sh" "${RES_DIR}/backend/bootstrap_runtime.sh"
    chmod +x "${RES_DIR}/backend/bootstrap_runtime.sh"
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

  # Sign with explicit bundle identifier and macOS USB, Serial UART, and AppleEvents entitlements
  SIGN_ID="${APPLEDFU_CODESIGN_IDENTITY:--}"
  if [[ -f "${ROOT_DIR}/xcode-macos/AppleDFUWorkbench.entitlements" ]]; then
    codesign --force --deep --identifier "com.appledfu.workbench.xcode" --entitlements "${ROOT_DIR}/xcode-macos/AppleDFUWorkbench.entitlements" --sign "${SIGN_ID}" "${XCODE_APP_FINAL}" >/dev/null 2>&1 || true
  else
    codesign --force --deep --identifier "com.appledfu.workbench.xcode" --sign "${SIGN_ID}" "${XCODE_APP_FINAL}" >/dev/null 2>&1 || true
  fi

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

  # Generate macOS .icns icon set from src-tauri/icons/icon.png if needed
  if [[ -f "${ROOT_DIR}/src-tauri/icons/icon.png" && ! -f "${ROOT_DIR}/src-tauri/icons/icon.icns" ]]; then
    log_info "Generating macOS app icon set (.icns)..."
    (cd "${ROOT_DIR}" && npx --yes @tauri-apps/cli@^2 icon src-tauri/icons/icon.png) >/dev/null 2>&1 || true
  fi

  log_info "Running Tauri v2 production bundle build (first compile takes ~1-2 min)..."
  TAURI_OK=0
  if (cd "${ROOT_DIR}" && npx --yes @tauri-apps/cli@^2 build --bundles app,dmg); then
    TAURI_OK=1
  else
    log_warn "Tauri DMG bundler hit a macOS Finder prompt; retrying .app bundle only and packaging DMG via hdiutil..."
    if (cd "${ROOT_DIR}" && npx --yes @tauri-apps/cli@^2 build --bundles app); then
      TAURI_OK=1
    fi
  fi

  if [[ "${TAURI_OK}" -eq 1 ]]; then
    TAURI_APP_SRC="$(find "${ROOT_DIR}/src-tauri/target/release/bundle/macos" -maxdepth 1 -name "*.app" -print -quit 2>/dev/null || true)"
    TAURI_DMG_SRC="$(find "${ROOT_DIR}/src-tauri/target/release/bundle/dmg" -maxdepth 1 -name "*.dmg" -print -quit 2>/dev/null || true)"

    if [[ -n "${TAURI_APP_SRC}" && -d "${TAURI_APP_SRC}" ]]; then
      VSCODE_APP_FINAL="${OUT_DIR}/AppleDFU Workbench (VSCode-Tauri).app"
      rm -rf "${VSCODE_APP_FINAL}"
      cp -R "${TAURI_APP_SRC}" "${VSCODE_APP_FINAL}"
      SIGN_ID="${APPLEDFU_CODESIGN_IDENTITY:--}"
      if [[ -f "${ROOT_DIR}/src-tauri/Entitlements.plist" ]]; then
        codesign --force --deep --identifier "com.appledfu.workbench" --entitlements "${ROOT_DIR}/src-tauri/Entitlements.plist" --sign "${SIGN_ID}" "${VSCODE_APP_FINAL}" >/dev/null 2>&1 || true
      else
        codesign --force --deep --identifier "com.appledfu.workbench" --sign "${SIGN_ID}" "${VSCODE_APP_FINAL}" >/dev/null 2>&1 || true
      fi
      VSCODE_APP_OUT="${VSCODE_APP_FINAL}"
      log_ok "VS Code / Tauri .app ready: ${VSCODE_APP_OUT}"
    fi

    VSCODE_DMG_FINAL="${OUT_DIR}/AppleDFU-Workbench-VSCode-Tauri-v${APP_VERSION}.dmg"
    if [[ -n "${TAURI_DMG_SRC}" && -f "${TAURI_DMG_SRC}" ]]; then
      cp -f "${TAURI_DMG_SRC}" "${VSCODE_DMG_FINAL}"
      VSCODE_DMG_OUT="${VSCODE_DMG_FINAL}"
      log_ok "VS Code / Tauri .dmg ready: ${VSCODE_DMG_OUT}"
    elif [[ -n "${VSCODE_APP_OUT}" && -d "${VSCODE_APP_OUT}" ]]; then
      log_info "Packaging VS Code / Tauri installer DMG via hdiutil..."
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
printf "\n${BOLD}Generated macOS Applications & Disk Images in: %s${RESET}\n\n" "${OUT_DIR}"

if [[ -n "${XCODE_APP_OUT}" ]]; then
  printf "  ${GREEN}✓${RESET} Xcode .app        : %s\n" "${XCODE_APP_OUT}"
  BUILT_COUNT=$((BUILT_COUNT + 1))
fi
if [[ -n "${XCODE_DMG_OUT}" ]]; then
  DMG_SIZE="$(du -sh "${XCODE_DMG_OUT}" | awk '{print $1}')"
  printf "  ${GREEN}✓${RESET} Xcode .dmg        : %s (%s)\n" "${XCODE_DMG_OUT}" "${DMG_SIZE}"
  BUILT_COUNT=$((BUILT_COUNT + 1))
fi
if [[ -n "${VSCODE_APP_OUT}" ]]; then
  printf "  ${GREEN}✓${RESET} VS Code/Tauri .app: %s\n" "${VSCODE_APP_OUT}"
  BUILT_COUNT=$((BUILT_COUNT + 1))
fi
if [[ -n "${VSCODE_DMG_OUT}" ]]; then
  DMG_SIZE="$(du -sh "${VSCODE_DMG_OUT}" | awk '{print $1}')"
  printf "  ${GREEN}✓${RESET} VS Code/Tauri .dmg: %s (%s)\n" "${VSCODE_DMG_OUT}" "${DMG_SIZE}"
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
