#!/usr/bin/env bash
# ==============================================================================
# AppleDFU & Serial Workbench — Embedded macOS Runtime & Helper Tool Installer
# Runs silently inside the macOS .app bundle (never opens Terminal or Browser).
# Stores runtime venv, helper binaries, IPSW cache, and device DB in:
#   ~/Library/Application Support/AppleDFU Workbench/
#
# Modes:
#   --prepare-runtime  Prepare Python virtual environment + FastAPI deps only
#   --tools-only       Install/verify Homebrew USB/DFU tools, macvdmtool, cfgutil
#   --all              Prepare both Python runtime and native helper tools
# ==============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_DIR="${APPLEDFU_DATA_DIR:-${HOME}/Library/Application Support/AppleDFU Workbench}"
VENV_DIR="${DATA_DIR}/venv"
TOOLS_DIR="${DATA_DIR}/tools"
MACVDM_SRC_DIR="${TOOLS_DIR}/macvdmtool_src"
REQ_FILE="${SCRIPT_DIR}/requirements.txt"

MODE="${1:---all}"

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"

log() {
  printf "[runtime] %s\n" "$1"
}

mkdir -p \
  "${DATA_DIR}" \
  "${TOOLS_DIR}" \
  "${DATA_DIR}/ipsw_cache" \
  "${DATA_DIR}/device_db/sessions" \
  "${DATA_DIR}/serial_logs" \
  "${DATA_DIR}/logs"

# Copy any pre-built tools bundled inside the .app Resources if present
if [[ -d "${SCRIPT_DIR}/../tools" ]]; then
  for bin in macvdmtool cfgutil irecovery ideviceinfo idevicesyslog idevicerestore; do
    if [[ -x "${SCRIPT_DIR}/../tools/${bin}" && ! -e "${TOOLS_DIR}/${bin}" ]]; then
      cp -f "${SCRIPT_DIR}/../tools/${bin}" "${TOOLS_DIR}/${bin}" 2>/dev/null || true
      chmod +x "${TOOLS_DIR}/${bin}" 2>/dev/null || true
    fi
  done
fi

ensure_brew() {
  if command -v brew >/dev/null 2>&1; then
    return 0
  fi
  if [[ -x "/opt/homebrew/bin/brew" ]]; then
    eval "$(/opt/homebrew/bin/brew shellenv)"
    return 0
  fi
  if [[ -x "/usr/local/bin/brew" ]]; then
    eval "$(/usr/local/bin/brew shellenv)"
    return 0
  fi
  log "Installing Homebrew package manager in background..."
  NONINTERACTIVE=1 /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" || true
  if [[ -x "/opt/homebrew/bin/brew" ]]; then
    eval "$(/opt/homebrew/bin/brew shellenv)"
  elif [[ -x "/usr/local/bin/brew" ]]; then
    eval "$(/usr/local/bin/brew shellenv)"
  fi
}

prepare_python_runtime() {
  log "Checking embedded Python hardware engine..."
  PYTHON_BIN=""
  for cand in \
    /opt/homebrew/opt/python@3.12/bin/python3.12 \
    /usr/local/opt/python@3.12/bin/python3.12 \
    /opt/homebrew/bin/python3 \
    /usr/local/bin/python3 \
    /usr/bin/python3; do
    if [[ -x "${cand}" ]]; then
      PYTHON_BIN="${cand}"
      break
    fi
  done

  if [[ -z "${PYTHON_BIN}" ]]; then
    ensure_brew
    if command -v brew >/dev/null 2>&1; then
      log "Installing Python 3.12 runtime..."
      brew install python@3.12 || true
      PYTHON_BIN="$(command -v python3.12 || command -v python3 || true)"
    fi
  fi

  if [[ -z "${PYTHON_BIN}" ]]; then
    log "ERROR: Python 3 runtime could not be found."
    exit 1
  fi

  if [[ ! -x "${VENV_DIR}/bin/python" ]]; then
    log "Creating isolated app Python environment..."
    "${PYTHON_BIN}" -m venv "${VENV_DIR}"
  fi

  # Verify ALL required modules before skipping pip install so subsequent launches are instant
  if "${VENV_DIR}/bin/python" -c "import fastapi, uvicorn, aiohttp, serial, pydantic, multipart, websockets" >/dev/null 2>&1; then
    log "Embedded Python engine dependencies verified."
  elif [[ -f "${REQ_FILE}" ]]; then
    log "Installing embedded Python engine dependencies..."
    "${VENV_DIR}/bin/pip" install --upgrade pip || log "Warning: pip self-upgrade failed; continuing with existing pip."
    if ! "${VENV_DIR}/bin/pip" install -r "${REQ_FILE}"; then
      log "ERROR: Failed to install required Python dependencies from ${REQ_FILE}."
      exit 1
    fi
    if ! "${VENV_DIR}/bin/python" -c "import fastapi, uvicorn, aiohttp, serial, pydantic, multipart, websockets"; then
      log "ERROR: Python dependency verification failed after pip install."
      exit 1
    fi
    log "Embedded Python engine ready."
  else
    log "ERROR: requirements.txt not found at ${REQ_FILE}."
    exit 1
  fi
}

install_native_tools() {
  if [[ "$(uname -s)" != "Darwin" ]]; then
    log "Non-macOS host detected; skipping macOS USB helper tool installation."
    return 0
  fi

  ensure_brew

  if command -v brew >/dev/null 2>&1; then
    FORMULAS=(
      "libusb"
      "libusbmuxd"
      "libimobiledevice"
      "libirecovery"
      "idevicerestore"
      "picocom"
    )
    for formula in "${FORMULAS[@]}"; do
      if brew list --formula "${formula}" >/dev/null 2>&1; then
        log "Helper present: ${formula}"
      else
        log "Installing helper tool: ${formula}..."
        brew install "${formula}" || log "Warning: could not install ${formula}; continuing."
      fi
    done
  else
    log "Warning: Homebrew unavailable; checking system-installed Apple tools."
  fi

  # Symlink Apple Configurator's cfgutil if installed
  for cfg_cand in \
    "/Applications/Apple Configurator.app/Contents/MacOS/cfgutil" \
    "/Applications/Apple Configurator 2.app/Contents/MacOS/cfgutil"; do
    if [[ -x "${cfg_cand}" ]]; then
      ln -sf "${cfg_cand}" "${TOOLS_DIR}/cfgutil"
      log "Linked Apple Configurator cfgutil."
      break
    fi
  done

  # Build AsahiLinux/macvdmtool if not already compiled in App Support
  if [[ ! -x "${TOOLS_DIR}/macvdmtool" ]]; then
    if command -v git >/dev/null 2>&1 && (command -v clang >/dev/null 2>&1 || command -v make >/dev/null 2>&1); then
      log "Fetching and compiling macvdmtool for USB-C DFU trigger..."
      if [[ ! -d "${MACVDM_SRC_DIR}/.git" ]]; then
        rm -rf "${MACVDM_SRC_DIR}"
        git clone --depth 1 https://github.com/AsahiLinux/macvdmtool.git "${MACVDM_SRC_DIR}" || true
      fi
      if [[ -d "${MACVDM_SRC_DIR}" ]]; then
        if make -C "${MACVDM_SRC_DIR}" >/dev/null 2>&1 \
          || make -C "${MACVDM_SRC_DIR}" CFLAGS="-O2 -Wall -Wno-error -Wno-deprecated-declarations" >/dev/null 2>&1 \
          || ([[ -f "${MACVDM_SRC_DIR}/macvdmtool.c" ]] && clang -O2 -Wno-error -Wno-deprecated-declarations -framework IOKit -framework CoreFoundation "${MACVDM_SRC_DIR}/macvdmtool.c" -o "${MACVDM_SRC_DIR}/macvdmtool" >/dev/null 2>&1); then
          if [[ -x "${MACVDM_SRC_DIR}/macvdmtool" ]]; then
            cp -f "${MACVDM_SRC_DIR}/macvdmtool" "${TOOLS_DIR}/macvdmtool"
            chmod +x "${TOOLS_DIR}/macvdmtool"
            log "Compiled macvdmtool successfully."
          fi
        else
          log "Warning: macvdmtool could not be compiled on this Mac."
        fi
      fi
    else
      log "Skipping macvdmtool compile (git/clang not available)."
    fi
  else
    log "Helper present: macvdmtool"
  fi

  log "All in-app helper tools verified."
}

case "${MODE}" in
  --prepare-runtime)
    prepare_python_runtime
    ;;
  --tools-only)
    install_native_tools
    ;;
  --all)
    prepare_python_runtime
    install_native_tools
    ;;
  *)
    log "Unknown mode: ${MODE}"
    exit 1
    ;;
esac
