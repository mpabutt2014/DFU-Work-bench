#!/usr/bin/env bash
# Double-click this file in macOS Finder to automatically build both the
# Xcode and Visual Studio Code (Tauri) .app & .dmg bundles without coding.

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "${SCRIPT_DIR}"
chmod +x "${SCRIPT_DIR}/build_macos_apps.sh"
exec "${SCRIPT_DIR}/build_macos_apps.sh"
