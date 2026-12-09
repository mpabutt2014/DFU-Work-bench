#!/usr/bin/env bash
# ==============================================================================
# AppleDFU & Serial Workbench — Zero-Touch macOS Bootstrapper & Auto-Installer
# Supports Apple Silicon (arm64) and Intel (x86_64) macOS hosts.
# ==============================================================================

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TOOLS_DIR="${ROOT_DIR}/tools"
MACVDM_SRC_DIR="${TOOLS_DIR}/macvdmtool_src"
IPSW_CACHE_DIR="${ROOT_DIR}/ipsw_cache"
DEVICE_DB_DIR="${ROOT_DIR}/device_db"
SERIAL_LOGS_DIR="${ROOT_DIR}/serial_logs"
VENV_DIR="${ROOT_DIR}/venv"
BRIDGE_LOG_FILE="${ROOT_DIR}/backend/bridge.log"

BACKEND_HOST="127.0.0.1"
BACKEND_PORT="8765"
FRONTEND_HOST="127.0.0.1"
FRONTEND_PORT="5173"

# ANSI formatting
BOLD=$'\033[1m'
CYAN=$'\033[0;36m'
GREEN=$'\033[0;32m'
YELLOW=$'\033[0;33m'
RED=$'\033[0;31m'
RESET=$'\033[0m'

log_info()  { printf '%s[INFO]%s  %s\n' "${CYAN}" "${RESET}" "$1"; }
log_ok()    { printf '%s[OK]%s    %s\n' "${GREEN}" "${RESET}" "$1"; }
log_warn()  { printf '%s[WARN]%s  %s\n' "${YELLOW}" "${RESET}" "$1"; }
log_err()   { printf '%s[ERR]%s   %s\n' "${RED}" "${RESET}" "$1" >&2; }

cleanup() {
  echo ""
  log_info "Shutting down AppleDFU & Serial Workbench..."
  if [[ -n "${BACKEND_PID:-}" ]] && kill -0 "${BACKEND_PID}" 2>/dev/null; then
    kill "${BACKEND_PID}" 2>/dev/null || true
  fi
  if [[ -n "${FRONTEND_PID:-}" ]] && kill -0 "${FRONTEND_PID}" 2>/dev/null; then
    kill "${FRONTEND_PID}" 2>/dev/null || true
  fi
  log_ok "All local services stopped."
}
trap cleanup EXIT INT TERM

echo ""
printf '%s================================================================%s\n' "${BOLD}" "${RESET}"
printf '%s  AppleDFU & Serial Workbench — Local macOS Setup & Launcher%s\n' "${BOLD}" "${RESET}"
printf '%s================================================================%s\n' "${BOLD}" "${RESET}"
echo ""

OS_NAME="$(uname -s)"
ARCH_NAME="$(uname -m)"
log_info "Detected host: ${OS_NAME} (${ARCH_NAME})"

if [[ "${OS_NAME}" != "Darwin" ]]; then
  log_warn "Non-macOS host detected. Native macOS USB/VDM tools require macOS; backend will launch in Simulated Lab Demo Mode."
fi

# ------------------------------------------------------------------------------
# 1. Xcode Command Line Tools (macOS only)
# ------------------------------------------------------------------------------
if [[ "${OS_NAME}" == "Darwin" ]]; then
  if xcode-select -p >/dev/null 2>&1; then
    log_ok "Xcode Command Line Tools already installed ($(xcode-select -p))."
  else
    log_info "Installing Xcode Command Line Tools..."
    xcode-select --install || true
    log_warn "Please complete the Xcode Command Line Tools installer prompt, then press Enter to continue."
    read -r _
    if ! xcode-select -p >/dev/null 2>&1; then
      log_err "Xcode Command Line Tools are required to compile macvdmtool and Homebrew packages."
      exit 1
    fi
    log_ok "Xcode Command Line Tools verified."
  fi
fi

# ------------------------------------------------------------------------------
# 2. Homebrew & Low-Level USB / Firmware Tooling (macOS only)
# ------------------------------------------------------------------------------
if [[ "${OS_NAME}" == "Darwin" ]]; then
  if ! command -v brew >/dev/null 2>&1; then
    if [[ -x "/opt/homebrew/bin/brew" ]]; then
      eval "$(/opt/homebrew/bin/brew shellenv)"
    elif [[ -x "/usr/local/bin/brew" ]]; then
      eval "$(/usr/local/bin/brew shellenv)"
    else
      log_info "Homebrew not found. Installing Homebrew..."
      NONINTERACTIVE=1 /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
      if [[ -x "/opt/homebrew/bin/brew" ]]; then
        eval "$(/opt/homebrew/bin/brew shellenv)"
      elif [[ -x "/usr/local/bin/brew" ]]; then
        eval "$(/usr/local/bin/brew shellenv)"
      fi
    fi
  fi
  log_ok "Homebrew ready ($(brew --prefix))."

  BREW_PACKAGES=(
    "python@3.12"
    "node"
    "libusb"
    "libusbmuxd"
    "libimobiledevice"
    "libirecovery"
    "idevicerestore"
    "picocom"
    "automake"
    "autoconf"
    "libtool"
    "pkg-config"
  )

  log_info "Checking and installing required Homebrew packages..."
  for pkg in "${BREW_PACKAGES[@]}"; do
    if brew list --formula "${pkg}" >/dev/null 2>&1; then
      log_ok "Formula present: ${pkg}"
    else
      log_info "Installing ${pkg}..."
      brew install "${pkg}" || log_warn "Could not install ${pkg} via brew; continuing with available tools."
    fi
  done
fi

# ------------------------------------------------------------------------------
# 3. Create Required Local Directories
# ------------------------------------------------------------------------------
mkdir -p "${TOOLS_DIR}" "${IPSW_CACHE_DIR}" "${DEVICE_DB_DIR}/sessions" "${SERIAL_LOGS_DIR}"
log_ok "Local directories verified: tools/, ipsw_cache/, device_db/sessions/, serial_logs/"

# ------------------------------------------------------------------------------
# 4. Clone & Compile AsahiLinux/macvdmtool (macOS Apple Silicon / USB-PD)
# ------------------------------------------------------------------------------
if [[ "${OS_NAME}" == "Darwin" ]]; then
  # Clean up any legacy directory or circular symlink at tools/macvdmtool
  if [[ -d "${TOOLS_DIR}/macvdmtool" && ! -L "${TOOLS_DIR}/macvdmtool" ]]; then
    rm -rf "${TOOLS_DIR}/macvdmtool"
  elif [[ -L "${TOOLS_DIR}/macvdmtool" ]]; then
    rm -f "${TOOLS_DIR}/macvdmtool"
  fi

  if [[ ! -d "${MACVDM_SRC_DIR}/.git" ]]; then
    log_info "Cloning AsahiLinux/macvdmtool into ${MACVDM_SRC_DIR}..."
    rm -rf "${MACVDM_SRC_DIR}"
    git clone --depth 1 https://github.com/AsahiLinux/macvdmtool.git "${MACVDM_SRC_DIR}"
  else
    log_info "Updating existing macvdmtool repository..."
    git -C "${MACVDM_SRC_DIR}" pull --ff-only || log_warn "Offline or detached HEAD; keeping existing macvdmtool checkout."
  fi

  log_info "Compiling macvdmtool..."
  MACVDM_BUILD_LOG="${TOOLS_DIR}/macvdmtool_build.log"
  if make -C "${MACVDM_SRC_DIR}" clean >/dev/null 2>&1 || true; then :; fi

  if make -C "${MACVDM_SRC_DIR}" >"${MACVDM_BUILD_LOG}" 2>&1 \
    || make -C "${MACVDM_SRC_DIR}" CFLAGS="-O2 -Wall -Wno-error -Wno-deprecated-declarations" >>"${MACVDM_BUILD_LOG}" 2>&1 \
    || (
      [[ -f "${MACVDM_SRC_DIR}/macvdmtool.c" ]] \
      && clang -O2 -Wno-error -Wno-deprecated-declarations \
           -framework IOKit -framework CoreFoundation \
           "${MACVDM_SRC_DIR}/macvdmtool.c" -o "${MACVDM_SRC_DIR}/macvdmtool" >>"${MACVDM_BUILD_LOG}" 2>&1
    ); then
    if [[ -f "${MACVDM_SRC_DIR}/macvdmtool" && -x "${MACVDM_SRC_DIR}/macvdmtool" ]]; then
      ln -sf "${MACVDM_SRC_DIR}/macvdmtool" "${TOOLS_DIR}/macvdmtool"
      rm -f "${MACVDM_BUILD_LOG}"
      log_ok "macvdmtool compiled and linked at ${TOOLS_DIR}/macvdmtool"
    else
      log_warn "macvdmtool build completed but binary was not found at ${MACVDM_SRC_DIR}/macvdmtool."
    fi
  else
    log_warn "macvdmtool compilation failed (see ${MACVDM_BUILD_LOG}). Last lines:"
    tail -n 8 "${MACVDM_BUILD_LOG}" || true
  fi
fi

# ------------------------------------------------------------------------------
# 5. Detect & Symlink Apple Configurator's cfgutil (or verify idevicerestore)
# ------------------------------------------------------------------------------
CFGUTIL_APP_BIN="/Applications/Apple Configurator.app/Contents/MacOS/cfgutil"
CFGUTIL_ALT_BIN="/Applications/Apple Configurator 2.app/Contents/MacOS/cfgutil"

if [[ -x "${CFGUTIL_APP_BIN}" ]]; then
  ln -sf "${CFGUTIL_APP_BIN}" "${TOOLS_DIR}/cfgutil"
  log_ok "Apple Configurator cfgutil symlinked -> ${TOOLS_DIR}/cfgutil"
elif [[ -x "${CFGUTIL_ALT_BIN}" ]]; then
  ln -sf "${CFGUTIL_ALT_BIN}" "${TOOLS_DIR}/cfgutil"
  log_ok "Apple Configurator 2 cfgutil symlinked -> ${TOOLS_DIR}/cfgutil"
elif command -v cfgutil >/dev/null 2>&1; then
  ln -sf "$(command -v cfgutil)" "${TOOLS_DIR}/cfgutil"
  log_ok "System cfgutil symlinked -> ${TOOLS_DIR}/cfgutil"
elif command -v idevicerestore >/dev/null 2>&1; then
  ln -sf "$(command -v idevicerestore)" "${TOOLS_DIR}/idevicerestore"
  log_ok "System idevicerestore linked -> ${TOOLS_DIR}/idevicerestore"
else
  log_warn "Apple Configurator cfgutil not found. Install Apple Configurator from the Mac App Store (recommended for Apple Silicon Macs) or build idevicerestore from source."
fi

# ------------------------------------------------------------------------------
# 6. Python Virtual Environment & FastAPI Backend Dependencies
# ------------------------------------------------------------------------------
PYTHON_BIN=""
if command -v python3.12 >/dev/null 2>&1; then
  PYTHON_BIN="$(command -v python3.12)"
elif [[ -x "/opt/homebrew/opt/python@3.12/bin/python3.12" ]]; then
  PYTHON_BIN="/opt/homebrew/opt/python@3.12/bin/python3.12"
elif [[ -x "/usr/local/opt/python@3.12/bin/python3.12" ]]; then
  PYTHON_BIN="/usr/local/opt/python@3.12/bin/python3.12"
elif command -v python3 >/dev/null 2>&1; then
  PYTHON_BIN="$(command -v python3)"
else
  log_err "Python 3 not found. Please install python@3.12 via Homebrew."
  exit 1
fi

if [[ ! -d "${VENV_DIR}" ]]; then
  log_info "Creating Python virtual environment at ${VENV_DIR} using ${PYTHON_BIN}..."
  "${PYTHON_BIN}" -m venv "${VENV_DIR}"
fi

if [[ ! -f "${ROOT_DIR}/backend/requirements.txt" ]]; then
  log_err "Missing ${ROOT_DIR}/backend/requirements.txt."
  exit 1
fi

log_info "Installing backend Python dependencies..."
"${VENV_DIR}/bin/pip" install --upgrade pip --quiet
"${VENV_DIR}/bin/pip" install -r "${ROOT_DIR}/backend/requirements.txt" --quiet
log_ok "Python FastAPI bridge environment ready."

# ------------------------------------------------------------------------------
# 7. Node.js / Vite Frontend Dependencies
# ------------------------------------------------------------------------------
if ! command -v npm >/dev/null 2>&1; then
  log_err "npm not found. Please install Node.js via Homebrew."
  exit 1
fi

log_info "Installing frontend dependencies via npm..."
if ! (cd "${ROOT_DIR}" && npm install --no-audit --no-fund); then
  log_warn "Retrying npm install with --legacy-peer-deps to resolve optional peer mismatch..."
  (cd "${ROOT_DIR}" && npm install --legacy-peer-deps --no-audit --no-fund)
fi
log_ok "Frontend packages installed."

# ------------------------------------------------------------------------------
# 8. Launch FastAPI Hardware Bridge (:8765) & Vite UI (:5173)
# ------------------------------------------------------------------------------
# Stop only existing AppleDFU Workbench backend/Vite listeners on ports 8765 / 5173
if command -v lsof >/dev/null 2>&1; then
  for PORT_TO_CLEAN in "${BACKEND_PORT}" "${FRONTEND_PORT}"; do
    OLD_PIDS="$(lsof -ti "tcp:${PORT_TO_CLEAN}" -sTCP:LISTEN 2>/dev/null || true)"
    if [[ -n "${OLD_PIDS}" ]]; then
      while IFS= read -r pid; do
        if [[ -z "${pid}" ]]; then
          continue
        fi
        CMD_LINE="$(ps -p "${pid}" -o command= 2>/dev/null || true)"
        if [[ "${PORT_TO_CLEAN}" == "${BACKEND_PORT}" ]] && [[ "${CMD_LINE}" == *"backend.server"* || "${CMD_LINE}" == *"backend/server.py"* || "${CMD_LINE}" == *"${ROOT_DIR}"* ]]; then
          log_warn "Stopping stale workbench backend process (PID ${pid}) on port ${PORT_TO_CLEAN}..."
          kill "${pid}" 2>/dev/null || true
          sleep 0.4
        elif [[ "${PORT_TO_CLEAN}" == "${FRONTEND_PORT}" ]] && [[ "${CMD_LINE}" == *"vite"* || "${CMD_LINE}" == *"${ROOT_DIR}"* ]]; then
          log_warn "Stopping stale workbench Vite process (PID ${pid}) on port ${PORT_TO_CLEAN}..."
          kill "${pid}" 2>/dev/null || true
          sleep 0.4
        else
          log_warn "Port ${PORT_TO_CLEAN} is in use by an unrelated process (PID ${pid}); leaving it untouched."
        fi
      done <<< "${OLD_PIDS}"
    fi
  done
fi

log_info "Starting local FastAPI Hardware Bridge on http://${BACKEND_HOST}:${BACKEND_PORT}..."
: > "${BRIDGE_LOG_FILE}"
(
  cd "${ROOT_DIR}"
  export PYTHONPATH="${ROOT_DIR}"
  exec "${VENV_DIR}/bin/python" -m uvicorn backend.server:app \
    --host "${BACKEND_HOST}" \
    --port "${BACKEND_PORT}" \
    --log-level info
) >>"${BRIDGE_LOG_FILE}" 2>&1 &
BACKEND_PID=$!

# Wait until FastAPI responds on /api/health
BRIDGE_READY=0
for _ in $(seq 1 40); do
  if ! kill -0 "${BACKEND_PID}" 2>/dev/null; then
    break
  fi
  if curl -fsS "http://${BACKEND_HOST}:${BACKEND_PORT}/api/health" >/dev/null 2>&1; then
    BRIDGE_READY=1
    log_ok "FastAPI Hardware Bridge is live at http://${BACKEND_HOST}:${BACKEND_PORT}"
    break
  fi
  sleep 0.35
done

if [[ "${BRIDGE_READY}" -ne 1 ]]; then
  log_err "FastAPI Hardware Bridge failed to start on http://${BACKEND_HOST}:${BACKEND_PORT}!"
  log_err "Last lines from ${BRIDGE_LOG_FILE}:"
  tail -n 30 "${BRIDGE_LOG_FILE}" || true
  exit 1
fi

log_info "Starting Vite Workbench UI on http://${FRONTEND_HOST}:${FRONTEND_PORT}..."
(
  cd "${ROOT_DIR}"
  exec npx vite --host "${FRONTEND_HOST}" --port "${FRONTEND_PORT}" --strictPort
) &
FRONTEND_PID=$!

for _ in $(seq 1 30); do
  if curl -fsS "http://${FRONTEND_HOST}:${FRONTEND_PORT}" >/dev/null 2>&1; then
    log_ok "Workbench UI is live at http://${FRONTEND_HOST}:${FRONTEND_PORT}"
    break
  fi
  sleep 0.4
done

echo ""
printf '%s%sAppleDFU & Serial Workbench is running!%s\n' "${GREEN}" "${BOLD}" "${RESET}"
printf '  Workbench UI : http://%s:%s\n' "${FRONTEND_HOST}" "${FRONTEND_PORT}"
printf '  Local Bridge : http://%s:%s\n' "${BACKEND_HOST}" "${BACKEND_PORT}"
printf '  IPSW Cache   : %s\n' "${IPSW_CACHE_DIR}"
printf '  Device DB    : %s/devices.json\n' "${DEVICE_DB_DIR}"
printf '  Serial Logs  : %s\n' "${SERIAL_LOGS_DIR}"
echo "  Press Ctrl+C to stop both services cleanly."
echo ""

if [[ "${OS_NAME}" == "Darwin" ]]; then
  open "http://${FRONTEND_HOST}:${FRONTEND_PORT}" || true
fi

wait
