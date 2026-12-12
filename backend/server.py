"""
AppleDFU & Serial Workbench — Local macOS Hardware & USB Bridge
Runs on http://127.0.0.1:8765 (FastAPI + WebSockets).
Includes:
- Live 1.5s USB device telemetry (cfgutil, irecovery, ideviceinfo, system_profiler)
- Persistent per-ECID Session Engine & cumulative log files (./device_db/sessions/)
- macOS Finder & Apple Configurator IPSW auto-discovery & cache puller
- Automatic Apple API (api.ipsw.me/v4) firmware resolver & offline-first cache
- One-click USB-C VDM DFU & 115200-baud UART / idevicesyslog streaming
"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import getpass
import glob
import hashlib
import hmac
import html
import io
import json
import logging
from logging.handlers import RotatingFileHandler
import os
import platform
import plistlib
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal, Optional
from urllib.parse import urljoin, urlparse

import aiohttp
from fastapi import FastAPI, File, HTTPException, Query, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from pydantic import BaseModel, Field

_BACKEND_DIR = str(Path(__file__).resolve().parent)
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

from core.board_catalog import APPLE_BOARD_CATALOG, lookup_apple_board, parse_hex_id
from core.manifest_verifier import inspect_ipsw_build_manifest
from core.amp_log_parser import (
    AMP_BENIGN_PATTERNS,
    AMP_CHECKPOINT_MAP,
    is_amp_benign_line,
    parse_amp_log_line,
)
from core.offline_ai_brain import analyze_failed_device_offline
from routers.ai_brain import configure_ai_router, router as ai_brain_router

try:
    import serial  # type: ignore
    from serial.tools import list_ports as serial_list_ports  # type: ignore
except ImportError:
    serial = None
    serial_list_ports = None


# ------------------------------------------------------------------------------
# Paths & Constants
# ------------------------------------------------------------------------------
ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("APPLEDFU_DATA_DIR", str(ROOT_DIR))).expanduser().resolve()
TOOLS_DIR = DATA_DIR / "tools"
BUNDLED_TOOLS_DIR = ROOT_DIR / "tools"
IPSW_CACHE_DIR = DATA_DIR / "ipsw_cache"
DEVICE_DB_DIR = DATA_DIR / "device_db"
ECID_SESSIONS_DIR = DEVICE_DB_DIR / "sessions"
DEVICE_DB_FILE = DEVICE_DB_DIR / "devices.json"
SETTINGS_FILE = DEVICE_DB_DIR / "settings.json"
IPSW_META_FILE = IPSW_CACHE_DIR / ".cache_index.json"
SERIAL_LOGS_DIR = DATA_DIR / "serial_logs"
LOGS_DIR = DATA_DIR / "logs"
SERVER_LOG_FILE = LOGS_DIR / "server.log"
UPDATES_DIR = DATA_DIR / "updates"
VERSION_FILE = ROOT_DIR / "version.json"
BOOTSTRAP_SCRIPT = Path(__file__).resolve().parent / "bootstrap_runtime.sh"
PRIVILEGED_MACVDM_DIR = Path("/usr/local/libexec/appledfu")
PRIVILEGED_MACVDM_BIN = PRIVILEGED_MACVDM_DIR / "macvdmtool"
SUDOERS_RULE_PATH = Path("/etc/sudoers.d/appledfu-workbench")
USERNAME_RE = re.compile(r"^[a-z_][a-z0-9_.-]{0,31}$")


def _load_app_version() -> str:
    try:
        if VERSION_FILE.is_file():
            data = json.loads(VERSION_FILE.read_text(encoding="utf-8"))
            ver = str(data.get("version") or "").strip()
            if ver:
                return ver
    except Exception:
        pass
    return "2.0.0"


APP_VERSION = _load_app_version()

for _dir in (TOOLS_DIR, IPSW_CACHE_DIR, DEVICE_DB_DIR, ECID_SESSIONS_DIR, SERIAL_LOGS_DIR, LOGS_DIR, UPDATES_DIR):
    _dir.mkdir(parents=True, exist_ok=True)

# Structured rotating server logger -> DATA_DIR / "logs" / "server.log"
logger = logging.getLogger("appledfu")
logger.setLevel(logging.INFO)
_log_fmt = logging.Formatter("%(asctime)s [%(levelname)s] [%(name)s] %(message)s")
for _existing_h in list(logger.handlers):
    if isinstance(_existing_h, RotatingFileHandler):
        logger.removeHandler(_existing_h)
        try:
            _existing_h.close()
        except Exception:
            pass
try:
    _fh = RotatingFileHandler(
        SERVER_LOG_FILE,
        maxBytes=5 * 1024 * 1024,
        backupCount=3,
        encoding="utf-8",
    )
    _fh.setFormatter(_log_fmt)
    logger.addHandler(_fh)
except OSError:
    pass
if not any(isinstance(h, logging.StreamHandler) and not isinstance(h, RotatingFileHandler) for h in logger.handlers):
    _sh = logging.StreamHandler()
    _sh.setFormatter(_log_fmt)
    logger.addHandler(_sh)

# Optional per-launch bearer auth token
AUTH_TOKEN = os.environ.get("APPLEDFU_AUTH_TOKEN", "").strip()


def _get_effective_auth_token() -> str:
    env_tok = os.environ.get("APPLEDFU_AUTH_TOKEN")
    if env_tok is not None:
        return env_tok.strip()
    return AUTH_TOKEN.strip()


def resolve_bind_host(requested_host: str, auth_token: str) -> str:
    clean_host = (requested_host or "127.0.0.1").strip()
    if clean_host in ("127.0.0.1", "localhost", "::1"):
        return clean_host
    if not auth_token.strip():
        logger.warning(
            "Refusing to bind non-loopback host '%s' without APPLEDFU_AUTH_TOKEN configured; falling back to 127.0.0.1.",
            clean_host,
        )
        return "127.0.0.1"
    return clean_host

ALLOWED_ORIGINS = [
    "http://127.0.0.1:5173",
    "http://localhost:5173",
    "http://127.0.0.1:3000",
    "http://localhost:3000",
    "http://127.0.0.1:4173",
    "http://localhost:4173",
    "http://127.0.0.1:8765",
    "http://localhost:8765",
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
]

ALLOWED_FIRMWARE_CDN_HOSTS = {
    "updates.cdn-apple.com",
    "updates-http.cdn-apple.com",
    "appldnld.apple.com",
    "secure-appldnld.apple.com",
    "swcdn.apple.com",
    "mesu.apple.com",
}

ALLOWED_FIRMWARE_HOSTS = ALLOWED_FIRMWARE_CDN_HOSTS | {"api.ipsw.me"}

ECID_RE = re.compile(r"^(?:0x)?([0-9A-Fa-f]{4,32})$")
IDENTIFIER_RE = re.compile(r"^[A-Za-z0-9,._-]{2,48}$")
SAFE_FILENAME_RE = re.compile(r"^[A-Za-z0-9.,_-]{3,180}$")
SERIAL_PORT_RE = re.compile(r"^/dev/cu\.[A-Za-z0-9._-]+$")
SERIAL_NUMBER_RE = re.compile(r"^[A-Za-z0-9-]{4,32}$")

TAG_PATTERNS: dict[str, re.Pattern[str]] = {
    "panic": re.compile(r"\b(panic|kernel panic|panic\(|backtrace|crash)\b", re.IGNORECASE),
    "iBoot": re.compile(r"\b(iBoot|iBSS|iBEC|LLB|m1n1|BootROM)\b", re.IGNORECASE),
    "SEP": re.compile(r"\b(SEP|SEPOS|AppleSEP|sep-firmware|tz0)\b", re.IGNORECASE),
    "NAND": re.compile(r"\b(NAND|ANS2|APFS|nvme|storage|effaceable)\b", re.IGNORECASE),
    "PMU": re.compile(r"\b(PMU|PMGR|SMC|CD3217|ACE2|UPC|USB-PD|VBUS)\b", re.IGNORECASE),
    "error": re.compile(r"\b(error|err:|fail|failed|timeout|fault|abort)\b", re.IGNORECASE),
    "BridgeOS": re.compile(r"\b(BridgeOS|iBridge|T2|macOS|Darwin)\b", re.IGNORECASE),
}

IS_MACOS = platform.system() == "Darwin"
HOST_IS_APPLE_SILICON = IS_MACOS and platform.machine().lower() in ("arm64", "aarch64")
HOME_DIR = Path.home()

# Standard macOS firmware cache directories used by Apple Configurator, Finder, and user drives.
# Sources marked requiresFullDiskAccess=True are TCC-protected on macOS Sonoma/Sequoia and are ONLY
# scanned automatically when Full Disk Access is already granted (preventing repeated OS folder popups).
DEFAULT_MACOS_IPSW_SOURCES: list[dict[str, Any]] = [
    {
        "id": "finder_mac",
        "label": "Finder — Mac Software Updates",
        "path": str(HOME_DIR / "Library/iTunes/Mac Software Updates"),
        "requiresFullDiskAccess": False,
    },
    {
        "id": "finder_iphone",
        "label": "Finder — iPhone Software Updates",
        "path": str(HOME_DIR / "Library/iTunes/iPhone Software Updates"),
        "requiresFullDiskAccess": False,
    },
    {
        "id": "finder_ipad",
        "label": "Finder — iPad Software Updates",
        "path": str(HOME_DIR / "Library/iTunes/iPad Software Updates"),
        "requiresFullDiskAccess": False,
    },
    {
        "id": "mobilesync_updates",
        "label": "macOS MobileSync Software Updates",
        "path": str(HOME_DIR / "Library/Application Support/MobileSync/Software Updates"),
        "requiresFullDiskAccess": False,
    },
    {
        "id": "users_shared",
        "label": "macOS Shared Folder",
        "path": "/Users/Shared",
        "requiresFullDiskAccess": False,
    },
    {
        "id": "apple_configurator",
        "label": "Apple Configurator Firmware Cache",
        "path": str(
            HOME_DIR
            / "Library/Group Containers/K36BKF7T3D.group.com.apple.configurator/Library/Caches/Firmware"
        ),
        "requiresFullDiskAccess": True,
    },
    {
        "id": "apple_configurator_2",
        "label": "Apple Configurator 2 Cache",
        "path": str(
            HOME_DIR
            / "Library/Containers/com.apple.configurator.ui/Data/Library/Caches/Firmware"
        ),
        "requiresFullDiskAccess": True,
    },
    {
        "id": "user_downloads",
        "label": "User Downloads Folder",
        "path": str(HOME_DIR / "Downloads"),
        "requiresFullDiskAccess": True,
    },
    {
        "id": "user_desktop",
        "label": "User Desktop Folder",
        "path": str(HOME_DIR / "Desktop"),
        "requiresFullDiskAccess": True,
    },
    {
        "id": "user_documents",
        "label": "User Documents Folder",
        "path": str(HOME_DIR / "Documents"),
        "requiresFullDiskAccess": True,
    },
]


# ------------------------------------------------------------------------------
# Pydantic Schemas
# ------------------------------------------------------------------------------
class DeviceUpdateRequest(BaseModel):
    serialNumber: Optional[str] = Field(default=None, max_length=32)
    modelName: Optional[str] = Field(default=None, max_length=120)
    repairNotes: Optional[str] = Field(default=None, max_length=8000)


class HistoryNoteRequest(BaseModel):
    action: Literal["note", "dfu", "revive", "restore", "serial", "info_pull"] = "note"
    status: Literal["success", "warning", "error", "info"] = "info"
    summary: str = Field(..., min_length=1, max_length=500)
    buildId: Optional[str] = None
    ipswFilename: Optional[str] = None
    logFile: Optional[str] = None


class EnterDfuRequest(BaseModel):
    ecid: Optional[str] = None
    useElevation: bool = True


class InfoPullRequest(BaseModel):
    ecid: Optional[str] = Field(default=None, max_length=64)
    probes: Optional[dict[str, bool]] = None
    serialPort: Optional[str] = Field(default=None, max_length=128)
    allowActiveSerialTx: bool = False


class IpswDownloadRequest(BaseModel):
    identifier: str
    url: str
    version: str
    buildId: str
    sha1: Optional[str] = None
    sha256: Optional[str] = None
    purgeOldBuilds: bool = True


class IpswPinRequest(BaseModel):
    filename: str = Field(..., min_length=5, max_length=180)
    pinned: bool


class IpswInspectRequest(BaseModel):
    filename: str = Field(..., min_length=1, max_length=255)
    chipId: Optional[str] = None
    boardId: Optional[str] = None
    mode: Optional[Literal["revive", "restore"]] = None
    requiredFirmwareKind: Optional[str] = None


class PanicAnalyzeRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=250000)


class IpswAutoResolveRequest(BaseModel):
    identifier: str
    firmwareKind: Optional[Literal["ibridge", "universal_mac", "ios"]] = None
    autoDownload: bool = True
    purgeOldBuilds: bool = True


class IpswPullSystemRequest(BaseModel):
    sourcePaths: Optional[list[str]] = None
    mode: Literal["copy", "link"] = "link"
    deepMacScan: bool = True


class ScanSettingsRequest(BaseModel):
    customFolders: Optional[list[str]] = None
    autoPullSystemIpsw: Optional[bool] = None
    autoDownloadMissingIpsw: Optional[bool] = None
    autoUpdateFirmware: Optional[bool] = None
    ecidLogMode: Optional[Literal["append", "new_file"]] = None


class RestoreRequest(BaseModel):
    ecid: str
    ipswFilename: Optional[str] = None
    mode: Literal["revive", "restore"]
    confirmErase: Optional[str] = None
    autoSelectLatest: bool = True


class SerialStartRequest(BaseModel):
    mode: Literal[
        "usbc_dfu_stream",
        "usbc_port_watch",
        "ibridge_tail_stream",
        "iboot_usb_console",
        "attach",
        "reboot_serial",
        "idevicesyslog",
    ] = "usbc_dfu_stream"
    port: Optional[str] = None
    baudrate: Literal[115200, 230400, 460800, 921600] = 115200
    ecid: Optional[str] = None
    serialNumber: Optional[str] = None
    useElevation: bool = True


class SerialSendRequest(BaseModel):
    command: str = Field(..., min_length=1, max_length=512)
    appendNewline: bool = True


class DiagnoseErrorRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=4000)


class DemoToggleRequest(BaseModel):
    enabled: bool


# ------------------------------------------------------------------------------
# Safe Helpers, Canonical Apple Register Parsers & DFU Error Diagnostics
# ------------------------------------------------------------------------------
def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def normalize_ecid(raw: Any, base_hint: Optional[int] = None) -> Optional[str]:
    """
    Canonicalize an Apple ECID to 0x<16 uppercase hex digits>.
    Handles native ints (cfgutil JSON), explicit decimal strings (ideviceinfo UniqueChipID),
    and hex strings (irecovery / system_profiler SPUSBDataType) without misparsing decimal as hex.
    """
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, int):
        if raw <= 0:
            return None
        return f"0x{raw:016X}"
    cleaned = str(raw).strip()
    if not cleaned:
        return None
    if cleaned.lower().startswith("0x"):
        hex_part = cleaned[2:]
        if re.match(r"^[0-9A-Fa-f]{4,32}$", hex_part):
            return f"0x{int(hex_part, 16):016X}"
        return None
    if base_hint == 10:
        if cleaned.isdigit() and 4 <= len(cleaned) <= 24:
            return f"0x{int(cleaned, 10):016X}"
        return None
    if base_hint == 16:
        if re.match(r"^[0-9A-Fa-f]{4,32}$", cleaned):
            return f"0x{int(cleaned, 16):016X}"
        return None
    if re.search(r"[A-Fa-f]", cleaned) and re.match(r"^[0-9A-Fa-f]{4,32}$", cleaned):
        return f"0x{int(cleaned, 16):016X}"
    if cleaned.isdigit():
        # 16-digit zero-padded string is typically hex; otherwise treat long decimal appropriately
        if len(cleaned) == 16 and cleaned.startswith("00"):
            return f"0x{int(cleaned, 16):016X}"
        if 4 <= len(cleaned) <= 24:
            return f"0x{int(cleaned, 10):016X}"
    return None


def ecid_to_decimal(canonical_hex: str) -> str:
    try:
        return str(int(canonical_hex, 16))
    except ValueError:
        return ""


def ecid_slug(canonical_hex: str) -> str:
    return canonical_hex.replace("0x", "").upper()


def validate_safe_path(
    base_dir: Path,
    filename: str,
    allowed_suffix: str,
    allow_symlink_file: bool = False,
    allow_dangling_symlink: bool = False,
) -> Path:
    if not filename or "/" in filename or "\\" in filename or ".." in filename:
        raise HTTPException(status_code=400, detail="Invalid filename.")
    if not SAFE_FILENAME_RE.match(filename) or not filename.lower().endswith(allowed_suffix):
        raise HTTPException(
            status_code=400,
            detail=f"Filename must match safe characters and end with {allowed_suffix}.",
        )
    resolved_base = base_dir.resolve()
    lexical_target = Path(os.path.normpath(os.path.join(str(resolved_base), filename)))
    if lexical_target.parent.resolve() != resolved_base:
        raise HTTPException(status_code=400, detail="Path escapes target directory.")

    if lexical_target.is_symlink():
        if not allow_symlink_file:
            raise HTTPException(status_code=400, detail="Symbolic links are not permitted in this directory.")
        if not lexical_target.exists():
            if allow_dangling_symlink:
                return lexical_target
            raise HTTPException(status_code=404, detail="Cached firmware symlink target no longer exists on disk.")
        try:
            real_target = lexical_target.resolve(strict=True)
        except OSError as exc:
            if allow_dangling_symlink:
                return lexical_target
            raise HTTPException(status_code=404, detail="Cached firmware symlink target no longer exists on disk.") from exc
        if not real_target.is_file() or not real_target.name.lower().endswith(allowed_suffix):
            raise HTTPException(status_code=400, detail=f"Symlink target must be a valid {allowed_suffix} file.")
        return lexical_target

    resolved_target = lexical_target.resolve()
    if not str(resolved_target).startswith(str(resolved_base) + os.sep):
        raise HTTPException(status_code=400, detail="Path escapes target directory.")
    return resolved_target


def validate_firmware_url(url: str, *, allow_ipsw_me: bool = True) -> str:
    parsed = urlparse(url.strip())
    if parsed.scheme != "https":
        raise HTTPException(status_code=400, detail="Only HTTPS firmware URLs are permitted.")
    host = (parsed.hostname or "").lower()
    allowed = ALLOWED_FIRMWARE_HOSTS if allow_ipsw_me else ALLOWED_FIRMWARE_CDN_HOSTS
    if host not in allowed:
        raise HTTPException(
            status_code=400,
            detail=f"Host '{host}' is not in the official Apple CDN allowlist.",
        )
    return url.strip()


# Apple Firmware / AMRestore / BootROM DFU Error Knowledge Base
DFU_ERROR_KB: dict[str, dict[str, Any]] = {
    "9": {
        "code": "9",
        "domain": "AMRestoreErrorDomain",
        "title": "USB Bulk Transport Timeout / Unexpected Disconnect",
        "stage": "iBSS / iBEC / RestoreOS Handoff",
        "severity": "critical",
        "likelyCause": "Target Mac dropped off the USB bus during iBEC or RestoreOS handoff. Frequently caused by a USB-C hub, non-SuperSpeed charge cable, loose DFU port, or NAND/PMU brownout.",
        "steps": [
            "Connect Host Mac directly to the Target Mac's designated DFU port with a certified USB 3.x (5-10 Gbps) or passive Thunderbolt 3/4 cable.",
            "Remove all docks, hubs, and external peripherals; ensure target Mac has stable power.",
            "Check UART console for ANS2 NAND timeout or PMU VBUS drop during iBEC transition.",
        ],
    },
    "4013": {
        "code": "4013",
        "domain": "AMRestoreErrorDomain",
        "title": "BootROM / RestoreOS Handshake Lost (Error 4013)",
        "stage": "Sending iBSS/iBEC -> RestoreOS Boot",
        "severity": "critical",
        "likelyCause": "Host lost communication while target transitioned from DFU/iBEC to RestoreOS kernel. Common causes: defective cable, corrupted APFS/NAND controller, or SoC/RAM rail instability.",
        "steps": [
            "Swap to a known-good SuperSpeed USB-C data cable and verify you are using the exact DFU port.",
            "Attempt non-destructive Revive first; if 4013 repeats at the exact same percentage, inspect NAND/PPBUS/SoC rails and UART panic logs.",
            "On T2 Macs, verify the IPSW is an iBridgeOS image (not UniversalMac) and check BridgeOS SoC power rails.",
        ],
    },
    "4014": {
        "code": "4014",
        "domain": "AMRestoreErrorDomain",
        "title": "Early DFU Stage Failure / Memory Init Fault (Error 4014)",
        "stage": "Sending iBSS / DRAM Calibration",
        "severity": "critical",
        "likelyCause": "Target failed immediately after receiving iBSS before iBEC could boot — often points to SoC/DRAM initialization fault, low battery voltage, or severe USB-PD drop.",
        "steps": [
            "Verify Target Mac battery / DC-in rail voltage (20V negotiated on USB-C meter).",
            "Switch Host USB-C port and retry Revive while capturing 115200-baud UART boot logs.",
            "If UART halts during iBoot DRAM init, inspect SoC / LPDDR power rails on the logic board.",
        ],
    },
    "4042": {
        "code": "4042",
        "domain": "AMRestoreErrorDomain",
        "title": "DFU Target Communication / USB-PD Controller Fault (Error 4042)",
        "stage": "DFU Enumeration / iBSS Transfer",
        "severity": "critical",
        "likelyCause": "Target is plugged into a non-DFU USB-C port, macOS Host USB-C stack stalled, or the target's CD3217/ACE2 USB-PD controller reset mid-transfer.",
        "steps": [
            "Confirm cable is in the designated DFU port (Left Rear next to hinge on Apple Silicon MacBooks; Left Front on Intel T2).",
            "Power-cycle target completely, re-enter DFU via USB-C VDM, and avoid Apple's white USB-C charge cable.",
            "If on macOS Sequoia/Sonoma, ensure Apple Configurator / Finder is not simultaneously grabbing the DFU device.",
        ],
    },
    "4005": {
        "code": "4005",
        "domain": "AMRestoreErrorDomain",
        "title": "Device Failed to Re-Enumerate Into Restore Mode (Error 4005)",
        "stage": "iBEC -> RestoreOS Enumeration",
        "severity": "critical",
        "likelyCause": "Device accepted iBSS/iBEC but failed to enumerate USB PID 0x1881 (Restore Mode) in time, or host macOS failed to load the USB restore driver.",
        "steps": [
            "Close Finder/Apple Configurator windows so only one restore client owns the USB device.",
            "Retry with a fresh Revive; if T2 Mac, confirm host macOS has latest Device Support installed.",
        ],
    },
    "21": {
        "code": "21",
        "domain": "AMRestoreErrorDomain",
        "title": "Unexpected Device Mode / Security Software Interference (Error 21)",
        "stage": "DFU / Recovery Transition",
        "severity": "warning",
        "likelyCause": "Device was in Recovery Mode instead of true BootROM DFU (0x1227), or host firewall/VPN/antivirus intercepted Apple TSS signing requests.",
        "steps": [
            "Verify target shows DFU ACTIVE (0x1227) with a valid SRTG BootROM tag before starting Revive.",
            "Disable VPNs, proxies, or endpoint security tools blocking gs.apple.com.",
        ],
    },
    "75": {
        "code": "75",
        "domain": "AMRestoreErrorDomain",
        "title": "BridgeOS / SoC Firmware Personalization Error (Error 75)",
        "stage": "TSS Personalization / BridgeOS Update",
        "severity": "warning",
        "likelyCause": "Host macOS or Apple Configurator version is too old for the target IPSW, or TSS personalization failed for the target's ECID/APNonce.",
        "steps": [
            "Update Host macOS and Apple Configurator to the latest release.",
            "Verify internet access to Apple's TSS server (gs.apple.com) for SHSH personalization.",
            "Try Erase & Restore if Revive repeatedly fails with Error 75 on corrupted BridgeOS.",
        ],
    },
    "3194": {
        "code": "3194",
        "domain": "AMRestoreErrorDomain",
        "title": "Firmware Not Signed / TSS Server Unreachable (Error 3194)",
        "stage": "TSS SHSH Signature Verification",
        "severity": "warning",
        "likelyCause": "The selected .ipsw build is no longer signed by Apple for this BoardID/ECID, or host /etc/hosts / network blocks gs.apple.com.",
        "steps": [
            "Click 'Check Apple API' or 'Auto-Fetch IPSW' to download the latest currently signed build.",
            "Check /etc/hosts and firewall rules to ensure gs.apple.com resolves to Apple servers.",
        ],
    },
    "14": {
        "code": "14",
        "domain": "AMRestoreErrorDomain",
        "title": "Corrupted IPSW Archive or Storage Write Failure (Error 14)",
        "stage": "Updating SoC/BridgeOS / APFS Write",
        "severity": "critical",
        "likelyCause": "Local .ipsw archive is truncated/corrupted (SHA1 mismatch), or target NAND storage encountered an unrecoverable write fault.",
        "steps": [
            "Delete the cached .ipsw in Local IPSW Manager and re-download with SHA1 verification.",
            "Inspect UART serial output for ANS2 NVMe / NAND block write errors.",
        ],
    },
    "53": {
        "code": "53",
        "domain": "AMRestoreErrorDomain",
        "title": "SEP / Biometric Enclave Firmware Verification Failed (Error 53)",
        "stage": "Updating SEP / Secure Enclave",
        "severity": "critical",
        "likelyCause": "Secure Enclave Processor (SEP) or paired Touch ID / Mesa sensor failed hardware verification during firmware flashing.",
        "steps": [
            "Check flex cable and board connectors for Touch ID / Lid Angle Sensor / SEP rails.",
            "Inspect UART logs for 'SEP' or 'SEPOS' panic messages during stage 3.",
        ],
    },
    "2009": {
        "code": "2009",
        "domain": "AMRestoreErrorDomain",
        "title": "USB Link Stability / Cable Integrity Failure (Error 2009)",
        "stage": "USB Bulk Data Transfer",
        "severity": "warning",
        "likelyCause": "High USB packet retry rate caused by damaged cable, adapter, or unpowered USB hub.",
        "steps": [
            "Replace the USB-C cable with a short (<1m) SuperSpeed USB 3.2 or passive Thunderbolt cable.",
            "Plug directly into a different Thunderbolt port on the Host Mac.",
        ],
    },
    "100": {
        "code": "100",
        "domain": "AMRestoreErrorDomain",
        "title": "Firmware Image Incompatible or T2/UniversalMac Mismatch (Error 100)",
        "stage": "BuildManifest Verification",
        "severity": "warning",
        "likelyCause": "The selected IPSW does not contain a matching BuildIdentity for this device's ChipID (CPID) and BoardID (BDID) — e.g., attempting UniversalMac on a T2 Mac or vice versa.",
        "steps": [
            "Confirm ChipID: 0x8012 requires iBridgeOS (.ipsw), while 0x8103/0x6000+ requires UniversalMac (.ipsw).",
            "Run Whole-MacBook Firmware Analyzer or Auto-Fetch IPSW to pull the exact matching architecture.",
        ],
    },
    "4047": {
        "code": "4047",
        "domain": "AMRestoreErrorDomain",
        "title": "DFU Restore Session Blocked or USB-C Handshake Denied (Error 4047)",
        "stage": "DFU Enumeration / Host USB Handshake",
        "severity": "critical",
        "likelyCause": "macOS Host blocked the DFU USB-C accessory connection ('Allow accessory to connect'), or the target USB-C port / cable dropped during DFU handoff.",
        "steps": [
            "Set macOS System Settings -> Privacy & Security -> 'Allow accessories to connect' to 'Always' on the Host Mac.",
            "Unplug and reconnect directly to the designated DFU port without any hub or dock.",
            "Ensure Finder and Apple Configurator GUI windows are closed while restoring.",
        ],
    },
    "4010": {
        "code": "4010",
        "domain": "AMRestoreErrorDomain",
        "title": "RestoreOS Personalization / Firmware Session Failure (Error 4010)",
        "stage": "Sending iBEC / Personalization",
        "severity": "critical",
        "likelyCause": "Host failed to complete RestoreOS session setup or firmware personalization due to an outdated host macOS/Configurator, unstable USB-C link, or interrupted TSS exchange.",
        "steps": [
            "Update Host macOS and Apple Configurator (cfgutil) to the latest version.",
            "Verify direct internet access to gs.apple.com without VPN/proxy interception.",
            "Power-cycle target, re-enter DFU Mode, and retry with a short certified USB-C 3.2 cable.",
        ],
    },
    "4010_RESTOREOS_DROP": {
        "code": "4010",
        "domain": "AMRestoreErrorDomain",
        "title": "RestoreOS Reset Mid-Flash — Target Rebooted to Recovery (Error 4010)",
        "stage": "RestoreOS Flash (SE / MacEFI SPI / NAND Commit)",
        "severity": "critical",
        "likelyCause": "Target Mac accepted the bridgeOS/macOS ASR image transfer and SE signing, then abruptly reset out of RestoreOS (0x1881) back into Recovery Mode (0x1281) before firmware commit completed. BootROM and iBoot are intact (device is NOT bricked). On Intel T2 Macs (e.g. A1932 / 820-01521), this is typically caused by: (1) PPBUS_G3H / battery power droop during high-current SPI/NAND/SEP write spikes, (2) starting from crashed Recovery Mode (0x1281) instead of clean BootROM DFU Mode (0x1227), (3) host USB polling contention, or (4) a faulty/corroded Trackpad/IPD flex cable (J6700 / checkpoint 0x130C).",
        "steps": [
            "REASSURANCE: Your Mac is NOT bricked — it is alive in Recovery Mode (PID 0x1281) with intact BootROM and iBoot.",
            "Plug a 30W–67W Apple USB-C power adapter into the target Mac's SECOND USB-C port to prevent rail brownout during SPI/NAND write spikes.",
            "Re-enter clean BootROM DFU Mode (0x1227) before retrying (Intel T2: hold Power + Right Shift + Left Option + Left Control for 3s, release the 3 keys, keep holding Power for 8–10s).",
            "Close Finder, Apple Configurator GUI, and other USB utilities; use a direct short USB-C cable with no hubs or docks, then retry Revive/Restore.",
            "Board-level check if Error 4010 repeats on Intel T2: disconnect the Trackpad/IPD flex cable (J6700 — eliminates AHT/IPD checkpoint 0x130C / 0xE00002C0 bus pull-down) and retry with charger attached.",
        ],
    },
    "4045": {
        "code": "4045",
        "domain": "AMRestoreErrorDomain",
        "title": "DFU Target Communication / USB Transfer Aborted (Error 4045)",
        "stage": "DFU Transfer / RestoreOS Handoff",
        "severity": "critical",
        "likelyCause": "USB communication to the target Mac was unexpectedly interrupted during DFU image transfer or RestoreOS boot.",
        "steps": [
            "Swap USB-C cable and host Thunderbolt port; never route DFU through a hub or monitor.",
            "Confirm target battery / USB-C PD power delivery is stable at 20V.",
            "Inspect UART console for early iBoot or PMGR power-rail brownout.",
        ],
    },
    "4037": {
        "code": "4037",
        "domain": "AMRestoreErrorDomain",
        "title": "Device Passcode / USB Restricted Mode Blocked Restore (Error 4037)",
        "stage": "Device Unlock / Pre-Restore Verification",
        "severity": "warning",
        "likelyCause": "Target device is locked or in USB Restricted Mode and declined host restore communication.",
        "steps": [
            "Place the target strictly into BootROM DFU Mode (USB PID 0x1227) rather than Normal Mode.",
            "If the device is in Normal Mode, unlock it and tap 'Trust This Computer' before retrying.",
        ],
    },
    "10": {
        "code": "10",
        "domain": "AMRestoreErrorDomain",
        "title": "Host macOS / Configurator Version Too Old for IPSW (Error 10)",
        "stage": "RestoreOS Protocol Negotiation",
        "severity": "warning",
        "likelyCause": "Host macOS MobileDevice / Apple Configurator framework is older than the selected target IPSW build.",
        "steps": [
            "Update Host macOS (and Xcode/Apple Configurator Device Support) to match or exceed the target IPSW macOS version.",
            "Retry the Revive/Restore once MobileDevice support is updated.",
        ],
    },
    "6": {
        "code": "6",
        "domain": "AMRestoreErrorDomain",
        "title": "Firmware Update / USB Handoff Failure (Error 6)",
        "stage": "Updating Firmware / RestoreOS",
        "severity": "critical",
        "likelyCause": "Target failed mid-update during USB handoff or BridgeOS/SoC firmware flashing — often triggered by antivirus/firewall interference, cable instability, or storage errors.",
        "steps": [
            "Disable third-party firewall/endpoint security software temporarily and disconnect extra USB devices.",
            "Retry Revive on a direct USB-C port; if persistent, capture UART output and try Erase & Restore.",
        ],
    },
    "78": {
        "code": "78",
        "domain": "AMRestoreErrorDomain",
        "title": "BridgeOS / iBoot Restore Volume or Personalization Error (Error 78)",
        "stage": "BridgeOS / APFS System Volume Update",
        "severity": "critical",
        "likelyCause": "Restore failed while updating BridgeOS / iBoot firmware or sealing the APFS system volume (corrupted Preboot/Recovery partition or outdated host).",
        "steps": [
            "Verify Host macOS & Apple Configurator are fully updated.",
            "If non-destructive Revive fails repeatedly with Error 78, perform a full Erase & Restore to rebuild APFS/Preboot.",
        ],
    },
    "1109": {
        "code": "1109",
        "domain": "AMRestoreErrorDomain",
        "title": "Firmware Verification / Network or USB Transport Error (Error 1109)",
        "stage": "TSS Verification / Firmware Stream",
        "severity": "warning",
        "likelyCause": "Host could not verify firmware components over the network or USB transport dropped mid-verification.",
        "steps": [
            "Disable VPNs, proxies, or custom DNS filters and verify connectivity to Apple servers.",
            "Re-verify the local IPSW checksum and retry on a direct USB-C cable.",
        ],
    },
    "1110": {
        "code": "1110",
        "domain": "AMRestoreErrorDomain",
        "title": "Target Storage Full — Cannot Complete Non-Destructive Revive (Error 1110)",
        "stage": "APFS Filesystem Update",
        "severity": "warning",
        "likelyCause": "Target internal NAND / APFS volume has insufficient free space to stage firmware updates during a non-destructive Revive.",
        "steps": [
            "Inform the customer that the internal SSD is completely full.",
            "If data is backed up (or unrecoverable), perform an Erase & Restore to reclaim NAND space.",
        ],
    },
    "2003": {
        "code": "2003",
        "domain": "AMRestoreErrorDomain",
        "title": "USB Connection Interrupted During Firmware Transfer (Error 2003)",
        "stage": "USB Bulk Data Transfer",
        "severity": "warning",
        "likelyCause": "USB-C data connection dropped or experienced excessive retries during IPSW payload transfer.",
        "steps": [
            "Replace the USB-C cable with a short (<1m) SuperSpeed USB 3.2 or Thunderbolt cable.",
            "Connect directly to a rear/native Thunderbolt port on the Host Mac.",
        ],
    },
    "2005": {
        "code": "2005",
        "domain": "AMRestoreErrorDomain",
        "title": "USB Controller / Port Power Delivery Instability (Error 2005)",
        "stage": "USB Enumeration / Bulk Transfer",
        "severity": "warning",
        "likelyCause": "Host USB controller or target USB-C port failed to maintain stable link/power during restore.",
        "steps": [
            "Switch to a different Thunderbolt/USB-C port on the Host Mac and avoid all docks/adapters.",
            "Verify target battery charge or attach external USB-C PD power if applicable.",
        ],
    },
    "3004": {
        "code": "3004",
        "domain": "AMRestoreErrorDomain",
        "title": "Unable to Contact Apple TSS Signing Server (Error 3004)",
        "stage": "TSS SHSH Personalization",
        "severity": "warning",
        "likelyCause": "Host Mac could not reach gs.apple.com to request a signed APTicket/SHSH blob.",
        "steps": [
            "Confirm internet connectivity on the Host Mac and verify gs.apple.com is reachable.",
            "Check /etc/hosts, corporate proxies, and macOS firewall rules.",
        ],
    },
    "3014": {
        "code": "3014",
        "domain": "AMRestoreErrorDomain",
        "title": "Apple TSS Server Communication / TLS Handshake Failed (Error 3014)",
        "stage": "TSS SHSH Personalization",
        "severity": "warning",
        "likelyCause": "TLS/DNS communication with Apple's signing servers failed or system clock/certificates are invalid.",
        "steps": [
            "Verify Host Mac date and time are accurate (automatic NTP sync enabled).",
            "Disable HTTPS-inspecting proxies or VPNs and retry.",
        ],
    },
    "1671": {
        "code": "1671",
        "domain": "AMRestoreErrorDomain",
        "title": "Host Downloading Required Apple Device Support Software (Error 1671)",
        "stage": "Host MobileDevice Support Preparation",
        "severity": "warning",
        "likelyCause": "macOS Host is still downloading or missing MobileDevice / Device Support packages required to communicate with the target.",
        "steps": [
            "Wait for macOS Software Update / Apple Configurator to finish installing Device Support components.",
            "Re-run Revive once the support download finishes.",
        ],
    },
    "USB_ACCESSORY_BLOCKED": {
        "code": "USB_ACCESSORY_BLOCKED",
        "domain": "macOS Privacy / IOUSBHost",
        "title": "macOS Blocked DFU USB-C Accessory Connection",
        "stage": "Host USB Enumeration",
        "severity": "warning",
        "likelyCause": "macOS 'Allow accessories to connect' security policy blocked the target Mac from enumerating on USB-C when entering DFU/RestoreOS.",
        "steps": [
            "Open System Settings -> Privacy & Security -> 'Allow accessories to connect' and select 'Always'.",
            "Disconnect and reconnect the USB-C cable, then retry Revive/Restore.",
        ],
    },
    "CFGUTIL_NO_DEVICE": {
        "code": "CFGUTIL_NO_DEVICE",
        "domain": "Apple Configurator (cfgutil)",
        "title": "Target ECID Not Found on USB Bus",
        "stage": "Device Discovery",
        "severity": "warning",
        "likelyCause": "cfgutil could not locate a connected device matching the requested ECID — the target may have exited DFU, rebooted, or disconnected.",
        "steps": [
            "Verify the target appears in DFU Mode (0x1227) in the Workbench device header.",
            "Re-trigger 'Enter DFU Mode' via USB-C VDM or physical keyboard sequence and retry.",
        ],
    },
    "130C": {
        "code": "130C",
        "domain": "iBridgeUpdater / AMRestore (0x130C · update_aht)",
        "title": "Trackpad / IPD Flex Firmware Update Failed (0x130C / 0xE00002C0)",
        "stage": "Updating Trackpad / IPD Controller (AHT)",
        "severity": "critical",
        "likelyCause": "T2 bridgeOS restore failed at checkpoint 0x130C (update_aht / ipd update failed 0xE00002C0) due to a liquid-damaged, disconnected, or faulty Trackpad / IPD flex cable or SPI bus.",
        "steps": [
            "Inspect the IPD / trackpad flex cable connector on the logic board and trackpad for corrosion, bent pins, or loose seating.",
            "Test with a known-good IPD flex cable / trackpad assembly (some T2 MacBooks can complete bridgeOS restore with a clean known-good trackpad connected).",
            "Check SPI_IPD lines and PP3V3_S4_TPAD / PP5V_S4_TPAD rails with a multimeter before retrying Revive.",
        ],
    },
}

# Guarantee every DFU_ERROR_KB entry always exposes BOTH 'likelyCause' and 'rootCause'
for _kb_entry in DFU_ERROR_KB.values():
    _kb_entry["rootCause"] = _kb_entry.get("rootCause") or _kb_entry.get("likelyCause") or ""

_DFU_ERROR_CONTEXT_RE = re.compile(
    r"(?:\b(?:error|code|amrestore|amrestoreerrordomain|status|failed|errno|domain)\b|\b(?:rc|err)\s*=)",
    re.IGNORECASE,
)
_DFU_EXPLICIT_CODE_PATTERNS: list[re.Pattern[str]] = [
    re.compile(r"AMRestoreErrorDomain[^0-9\n]{0,40}(\d{1,5})\b(?!%)", re.IGNORECASE),
    re.compile(r"\b(?:error|err|code|rc|status|errno)\s*(?:code)?\s*(?:[:=(#]|\s)\s*-?(\d{1,5})\b(?![%:.])", re.IGNORECASE),
]
_DFU_LONG_CODES = sorted([k for k in DFU_ERROR_KB if k.isdigit() and int(k) >= 1000], key=len, reverse=True)
_DFU_SHORT_CODES = sorted([k for k in DFU_ERROR_KB if k.isdigit() and int(k) < 1000], key=len, reverse=True)
_DFU_LONG_CODE_RE = re.compile(r"(?<![:\d./xX-])(" + "|".join(_DFU_LONG_CODES) + r")(?![%\d:./])")
_DFU_SHORT_CODE_RE = re.compile(r"(?<![:\d./xX-])(" + "|".join(_DFU_SHORT_CODES) + r")(?![%\d:./])")


def _format_diagnosis(entry: dict[str, Any], matched_line: str) -> dict[str, Any]:
    out = dict(entry)
    cause = out.get("likelyCause") or out.get("rootCause") or ""
    out["likelyCause"] = cause
    out["rootCause"] = cause
    out["matchedLine"] = matched_line.strip()[:400]
    return out


def _attach_checkpoint_context(
    diag: Optional[dict[str, Any]],
    last_checkpoint: Optional[dict[str, Any]],
) -> Optional[dict[str, Any]]:
    if not last_checkpoint or not isinstance(last_checkpoint, dict):
        return diag
    cp_id = str(last_checkpoint.get("id") or last_checkpoint.get("checkpointId") or "").strip()
    cp_name = str(last_checkpoint.get("name") or last_checkpoint.get("checkpointName") or "").strip()
    cp_hw = str(last_checkpoint.get("hardware") or last_checkpoint.get("checkpointHardware") or "").strip()
    if not (cp_id or cp_name):
        return diag
    cp_label = f"{cp_id} ({cp_name})" if (cp_id and cp_name) else (cp_id or cp_name)
    hw_suffix = f" — Physical Subsystem: {cp_hw}" if cp_hw else ""
    if diag is None:
        cause = f"Restore halted at AMRestore checkpoint {cp_label}{hw_suffix}."
        return {
            "code": f"CP-{cp_id}" if cp_id else "CP-FAIL",
            "domain": "AMPDevicesAgent / AMRestore Checkpoint",
            "title": f"Restore Halted at Checkpoint {cp_label}",
            "stage": str(last_checkpoint.get("stage") or cp_name or "AMRestore Checkpoint"),
            "severity": "critical",
            "likelyCause": cause,
            "rootCause": cause,
            "checkpointId": cp_id or None,
            "checkpointName": cp_name or None,
            "checkpointHardware": cp_hw or None,
            "steps": [
                f"Inspect physical logic-board subsystem associated with checkpoint {cp_label}: {cp_hw or 'target coprocessor / storage rail'}.",
                "Verify direct passive USB-C cable on designated DFU port and retry after a full power cycle.",
            ],
            "matchedLine": f"Last active checkpoint: {cp_label}{hw_suffix}",
        }
    enriched = dict(diag)
    enriched["checkpointId"] = cp_id or None
    enriched["checkpointName"] = cp_name or None
    enriched["checkpointHardware"] = cp_hw or None
    extra_cause = f" Last active AMRestore checkpoint: {cp_label}{hw_suffix}."
    base_cause = str(enriched.get("likelyCause") or enriched.get("rootCause") or "").strip()
    if cp_label not in base_cause:
        enriched["likelyCause"] = (base_cause + extra_cause).strip()
        enriched["rootCause"] = enriched["likelyCause"]
    steps = list(enriched.get("steps") or [])
    cp_step = f"Checkpoint {cp_label} fault isolation: inspect {cp_hw or cp_name} power rails, flex connectors, and SPI/I2C bus."
    if cp_step not in steps:
        steps.insert(0, cp_step)
    enriched["steps"] = steps
    return enriched


def diagnose_dfu_failure(
    log_text: str,
    last_checkpoint: Optional[dict[str, Any]] = None,
) -> Optional[dict[str, Any]]:
    """Extract known Apple AMRestore / BootROM / hardware DFU error codes from console logs without false positives."""
    if not log_text or not log_text.strip():
        return _attach_checkpoint_context(None, last_checkpoint)

    # Strip known benign Apple AMPDevicesAgent lines before error-code scanning
    # so normal getenv/2008, error:21, error:1, alternate setting: 2001 never false-trigger!
    lines = [
        ln.strip()
        for ln in log_text.splitlines()
        if ln.strip() and not is_amp_benign_line(ln)
    ]

    # Pass 0: High-specificity RestoreOS disconnect / Recovery reboot signatures
    # Must run before generic numeric 4010 so mid-RestoreOS drops get board-level T2/AS guidance
    # instead of being misclassified as "Sending iBEC / Personalization".
    for line in lines:
        low = line.lower()
        if (
            "restoreos device removed before restored completed" in low
            or "restoreos device removed before restore completed" in low
            or ("restoreos device removed" in low and "4010" in low)
            or "failed to get board config from recovery mode device" in low
        ):
            return _attach_checkpoint_context(
                _format_diagnosis(DFU_ERROR_KB["4010_RESTOREOS_DROP"], line),
                last_checkpoint,
            )

    # Pass 1: Explicit domain / error-code patterns per line
    for line in lines:
        for pat in _DFU_EXPLICIT_CODE_PATTERNS:
            for m in pat.finditer(line):
                code = m.group(1)
                if code in DFU_ERROR_KB:
                    return _attach_checkpoint_context(_format_diagnosis(DFU_ERROR_KB[code], line), last_checkpoint)

    # Pass 2: High-confidence 4-digit Apple error codes (>= 1000)
    for line in lines:
        for m in _DFU_LONG_CODE_RE.finditer(line):
            code = m.group(1)
            if code in DFU_ERROR_KB:
                return _attach_checkpoint_context(_format_diagnosis(DFU_ERROR_KB[code], line), last_checkpoint)

    # Pass 3: Short error codes (< 1000) ONLY when error context exists on the same line
    # (prevents false positives on percentages like '9%', '14%', '100%' or timestamps like '14:21:53')
    for line in lines:
        if not _DFU_ERROR_CONTEXT_RE.search(line):
            continue
        for m in _DFU_SHORT_CODE_RE.finditer(line):
            code = m.group(1)
            if code in DFU_ERROR_KB:
                return _attach_checkpoint_context(_format_diagnosis(DFU_ERROR_KB[code], line), last_checkpoint)

    # Pass 4: Known textual failure signatures
    for line in lines:
        low = line.lower()
        if (
            "allow accessory to connect" in low
            or "accessory blocked" in low
            or "usb restricted" in low
            or ("usb accessory" in low and ("blocked" in low or "denied" in low or "approve" in low))
        ):
            return _attach_checkpoint_context(_format_diagnosis(DFU_ERROR_KB["USB_ACCESSORY_BLOCKED"], line), last_checkpoint)
        if (
            "no devices matching" in low
            or "no matching device" in low
            or ("cfgutil" in low and ("no device" in low or "0 devices" in low or "not found" in low))
        ):
            return _attach_checkpoint_context(_format_diagnosis(DFU_ERROR_KB["CFGUTIL_NO_DEVICE"], line), last_checkpoint)
        if "macvdmtool" in low and ("hpm" in low or "permission" in low or "failed to open" in low):
            return _attach_checkpoint_context(
                _format_diagnosis(
                    {
                        "code": "VDM-HPM",
                        "domain": "AppleHPM / macvdmtool",
                        "title": "USB-C PD VDM Controller Access Denied or Unsupported Host",
                        "stage": "Sending USB-PD VDM",
                        "severity": "warning",
                        "likelyCause": "macvdmtool requires an Apple Silicon Host Mac with administrator privileges and a SuperSpeed USB-C cable wired for SBU1/SBU2.",
                        "steps": [
                            "Approve the macOS administrator prompt when triggering USB-C VDM.",
                            "Ensure Host Mac is Apple Silicon (M1/M2/M3/M4) and connected directly to Target's DFU port.",
                        ],
                    },
                    line,
                ),
                last_checkpoint,
            )
        if "panic(cpu" in low or ("nand" in low and ("timeout" in low or "error" in low)):
            return _attach_checkpoint_context(
                _format_diagnosis(
                    {
                        "code": "PANIC-NAND",
                        "domain": "iBoot / ANS2 NVMe",
                        "title": "Target Hardware Kernel / NAND Panic Detected in UART Console",
                        "stage": "RestoreOS / Storage Initialization",
                        "severity": "critical",
                        "likelyCause": "Target device reported a kernel or ANS2 NAND controller panic over the serial console during restore.",
                        "steps": [
                            "Capture the full panic stack in USB-C Serial Console and inspect NAND power rails (PP2V5_NAND / PP0V9_NAND).",
                            "Attempt Erase & Restore if APFS metadata corruption is causing panic on boot.",
                        ],
                    },
                    line,
                ),
                last_checkpoint,
            )
        if (
            "130c" in low
            or "ipd update failed" in low
            or "0xe00002c0" in low
            or ("update_aht" in low and ("failed" in low or "error" in low))
        ):
            return _attach_checkpoint_context(_format_diagnosis(DFU_ERROR_KB["130C"], line), last_checkpoint)
        if "0x1227" in low and ("not detected" in low or "did not enumerate" in low):
            return _attach_checkpoint_context(_format_diagnosis(DFU_ERROR_KB["4042"], line), last_checkpoint)

    return _attach_checkpoint_context(None, last_checkpoint)


_broken_tool_binaries: dict[str, str] = {}


def _detect_broken_binary_failure(binary_path: str, rc: int, stderr: str) -> bool:
    """Circuit-breaker for Homebrew/system binaries crashing on missing dylibs (SIGABRT/dyld)."""
    err_low = (stderr or "").lower()
    is_crash = rc < 0 or rc in (133, 134, 139) or any(
        tok in err_low
        for tok in ("dyld:", "library not loaded", "symbol not found", "abort trap", "image not found")
    )
    if is_crash:
        if binary_path not in _broken_tool_binaries:
            reason = (stderr or "").strip().splitlines()[0] if (stderr or "").strip() else f"exit code {rc}"
            _broken_tool_binaries[binary_path] = reason
            logger.warning(
                "Disabling broken helper binary %s (%s) to prevent crash storm. Reinstall via: brew reinstall libimobiledevice",
                binary_path,
                reason[:200],
            )
        return True
    return False


def resolve_tool_binary(name: str) -> Optional[str]:
    try:
        local_candidate = TOOLS_DIR / name
        if local_candidate.is_file() and os.access(local_candidate, os.X_OK):
            return str(local_candidate)
    except OSError:
        pass
    if name == "cfgutil":
        for app_bin in (
            "/Applications/Apple Configurator.app/Contents/MacOS/cfgutil",
            "/Applications/Apple Configurator 2.app/Contents/MacOS/cfgutil",
        ):
            if os.path.isfile(app_bin) and os.access(app_bin, os.X_OK):
                return app_bin
    found = shutil.which(name)
    if found:
        return found
    for brew_prefix in ("/opt/homebrew/bin", "/usr/local/bin"):
        candidate = os.path.join(brew_prefix, name)
        if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return candidate
    return None


def classify_serial_line(line: str) -> tuple[str, list[str]]:
    tags = [tag for tag, pattern in TAG_PATTERNS.items() if pattern.search(line)]
    lower = line.lower()
    if "panic" in tags or "kernel panic" in lower or "backtrace" in lower:
        return "panic", tags
    if "error" in tags or "fault" in lower:
        return "error", tags
    if "warn" in lower or "retry" in lower or "fallback" in lower:
        return "warn", tags
    return "info", tags


def atomic_write_json(target: Path, payload: dict[str, Any]) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(prefix=f".{target.name}.", dir=str(target.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=2, sort_keys=True)
        os.replace(tmp_path, target)
    except Exception:
        if os.path.exists(tmp_path):
            os.unlink(tmp_path)
        raise


def load_json_file(target: Path) -> dict[str, Any]:
    if not target.exists():
        return {}
    try:
        with target.open("r", encoding="utf-8") as fh:
            data = json.load(fh)
            return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def load_settings() -> dict[str, Any]:
    raw = load_json_file(SETTINGS_FILE)
    pinned_raw = raw.get("pinnedIpswFiles")
    pinned_files = [str(x) for x in pinned_raw if isinstance(x, str) and x.strip()] if isinstance(pinned_raw, list) else []
    return {
        "customFolders": raw.get("customFolders") if isinstance(raw.get("customFolders"), list) else [],
        "autoPullSystemIpsw": bool(raw.get("autoPullSystemIpsw", True)),
        "autoDownloadMissingIpsw": bool(raw.get("autoDownloadMissingIpsw", True)),
        "autoUpdateFirmware": bool(raw.get("autoUpdateFirmware", True)),
        "ecidLogMode": raw.get("ecidLogMode") if raw.get("ecidLogMode") in ("append", "new_file") else "append",
        "pinnedIpswFiles": pinned_files,
    }


def save_settings(settings: dict[str, Any]) -> None:
    atomic_write_json(SETTINGS_FILE, settings)


# ------------------------------------------------------------------------------
# Persistent Per-ECID Session & Repair Database
# ------------------------------------------------------------------------------
class DeviceDatabase:
    def __init__(self, db_path: Path, sessions_dir: Path) -> None:
        self.db_path = db_path
        self.sessions_dir = sessions_dir
        self._lock = asyncio.Lock()
        self._data: dict[str, dict[str, Any]] = load_json_file(db_path)

    def _primary_log_filename(self, canonical_ecid: str) -> str:
        return f"ECID_{ecid_slug(canonical_ecid)}.log"

    def _list_ecid_log_files(self, canonical_ecid: str) -> list[dict[str, Any]]:
        prefix = f"ECID_{ecid_slug(canonical_ecid)}"
        files: list[dict[str, Any]] = []
        for p in sorted(self.sessions_dir.glob(f"{prefix}*.log"), key=lambda x: x.stat().st_mtime, reverse=True):
            st = p.stat()
            files.append(
                {
                    "filename": p.name,
                    "sizeBytes": st.st_size,
                    "modifiedAt": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat(),
                }
            )
        return files

    def _compute_session_stats(self, record: dict[str, Any]) -> dict[str, Any]:
        history = record.get("history") or []
        passed = sum(1 for h in history if h.get("status") == "success")
        failed = sum(1 for h in history if h.get("status") == "error")
        total = len(history)
        last_status = "idle"
        if history:
            top = history[0].get("status")
            last_status = "passed" if top == "success" else "failed" if top == "error" else "active"
        log_files = self._list_ecid_log_files(record["ecid"])
        active_log = record.get("activeSessionLogFile") or self._primary_log_filename(record["ecid"])
        total_attempts = max(int(record.get("totalAttempts") or 0), total)
        return {
            "sessionCount": total,
            "totalAttempts": total_attempts,
            "passedCount": passed,
            "failedCount": failed,
            "lastSessionStatus": last_status,
            "activeSessionLogFile": active_log,
            "sessionLogFiles": log_files,
        }

    def _decorate(self, record: dict[str, Any]) -> dict[str, Any]:
        out = json.loads(json.dumps(record))
        out.update(self._compute_session_stats(out))
        return out

    def _append_session_file_line(
        self,
        canonical_ecid: str,
        filename: str,
        action: str,
        status: str,
        summary: str,
        details: Optional[list[str]] = None,
    ) -> str:
        target = validate_safe_path(self.sessions_dir, filename, ".log")
        ts = utc_now_iso()
        header = f"\n=== [{ts}] ECID={canonical_ecid} | ACTION={action.upper()} | RESULT={status.upper()} ===\n"
        body = f"Summary: {summary}\n"
        if details:
            body += "\n".join(f"  {line}" for line in details[-60:]) + "\n"
        with target.open("a", encoding="utf-8") as fh:
            fh.write(header + body)
        return target.name

    async def get_all(self) -> list[dict[str, Any]]:
        async with self._lock:
            items = [self._decorate(r) for r in self._data.values()]
            return sorted(items, key=lambda r: r.get("lastSeen", ""), reverse=True)

    async def get_record(self, ecid: str) -> Optional[dict[str, Any]]:
        canonical = normalize_ecid(ecid)
        if not canonical:
            return None
        async with self._lock:
            rec = self._data.get(canonical)
            return self._decorate(rec) if rec else None

    async def create_new_session_file(self, ecid: str) -> dict[str, Any]:
        canonical = normalize_ecid(ecid)
        if not canonical:
            raise HTTPException(status_code=400, detail="Invalid ECID format.")
        ts_slug = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
        new_name = f"ECID_{ecid_slug(canonical)}_{ts_slug}.log"
        target = validate_safe_path(self.sessions_dir, new_name, ".log")
        with target.open("w", encoding="utf-8") as fh:
            fh.write(f"=== New ECID Session Log Created: {utc_now_iso()} | ECID={canonical} ===\n")
        async with self._lock:
            rec = self._data.get(canonical)
            if rec:
                rec["activeSessionLogFile"] = new_name
                self._data[canonical] = rec
                atomic_write_json(self.db_path, self._data)
                return self._decorate(rec)
        return {"ecid": canonical, "activeSessionLogFile": new_name}

    async def read_session_log(
        self,
        ecid: str,
        filename: Optional[str] = None,
        tail_bytes: int = 262144,
    ) -> dict[str, Any]:
        canonical = normalize_ecid(ecid)
        if not canonical:
            raise HTTPException(status_code=400, detail="Invalid ECID format.")
        rec = await self.get_record(canonical)
        target_name = filename or (rec.get("activeSessionLogFile") if rec else None) or self._primary_log_filename(canonical)
        if not target_name.startswith(f"ECID_{ecid_slug(canonical)}"):
            raise HTTPException(status_code=400, detail="Log file does not belong to this ECID.")
        target = validate_safe_path(self.sessions_dir, target_name, ".log")

        def _read_tail_sync() -> tuple[str, int, int, bool]:
            if not target.exists():
                return "", 0, 0, False
            total_size = target.stat().st_size
            if tail_bytes > 0 and total_size > tail_bytes:
                with target.open("rb") as fh:
                    fh.seek(total_size - tail_bytes)
                    raw = fh.read(tail_bytes)
                return raw.decode("utf-8", errors="replace"), total_size, len(raw), True
            raw = target.read_bytes()
            return raw.decode("utf-8", errors="replace"), total_size, len(raw), False

        content, total_bytes, returned_bytes, truncated = await asyncio.to_thread(_read_tail_sync)
        return {
            "ecid": canonical,
            "filename": target_name,
            "content": content,
            "totalBytes": total_bytes,
            "returnedBytes": returned_bytes,
            "truncated": truncated,
            "files": self._list_ecid_log_files(canonical),
        }

    async def upsert_seen_device(
        self,
        ecid: str,
        product_type: Optional[str] = None,
        model_name: Optional[str] = None,
        chip_id: Optional[str] = None,
        board_id: Optional[str] = None,
        udid: Optional[str] = None,
        live_serial: Optional[str] = None,
    ) -> dict[str, Any]:
        canonical = normalize_ecid(ecid)
        if not canonical:
            raise ValueError("Invalid ECID")
        now = utc_now_iso()
        now_mono = time.monotonic()
        async with self._lock:
            existing = self._data.get(canonical, {})
            new_serial = live_serial or existing.get("serialNumber") or ""
            new_ptype = product_type or existing.get("productType") or "Unknown"
            new_model = model_name or existing.get("modelName") or product_type or "Apple Device"
            new_chip = chip_id or existing.get("chipId") or ""
            new_board = board_id or existing.get("boardId") or ""
            new_udid = udid or existing.get("udid") or ""

            changed = (
                not existing
                or new_serial != existing.get("serialNumber")
                or new_ptype != existing.get("productType")
                or new_model != existing.get("modelName")
                or new_chip != existing.get("chipId")
                or new_board != existing.get("boardId")
                or new_udid != existing.get("udid")
            )

            record = {
                "ecid": canonical,
                "ecidDecimal": ecid_to_decimal(canonical),
                "serialNumber": new_serial,
                "productType": new_ptype,
                "modelName": new_model,
                "chipId": new_chip,
                "boardId": new_board,
                "udid": new_udid,
                "firstSeen": existing.get("firstSeen") or now,
                "lastSeen": now if changed else (existing.get("lastSeen") or now),
                "repairNotes": existing.get("repairNotes") or "",
                "activeSessionLogFile": existing.get("activeSessionLogFile") or self._primary_log_filename(canonical),
                "totalAttempts": max(int(existing.get("totalAttempts") or 0), len(existing.get("history") or [])),
                "history": existing.get("history") or [],
            }
            self._data[canonical] = record
            # Prevent SSD thrashing: only flush devices.json when metadata changes or >30s elapsed
            last_flush = getattr(self, "_last_flush_mono", 0.0)
            if changed or (now_mono - last_flush) >= 30.0:
                record["lastSeen"] = now
                atomic_write_json(self.db_path, self._data)
                self._last_flush_mono = now_mono
            return self._decorate(record)

    async def update_manual_fields(
        self,
        ecid: str,
        serial_number: Optional[str] = None,
        model_name: Optional[str] = None,
        repair_notes: Optional[str] = None,
    ) -> dict[str, Any]:
        canonical = normalize_ecid(ecid)
        if not canonical:
            raise HTTPException(status_code=400, detail="Invalid ECID format.")
        if serial_number is not None and serial_number.strip() != "":
            if not SERIAL_NUMBER_RE.match(serial_number.strip()):
                raise HTTPException(status_code=400, detail="Serial number must be 4-32 alphanumeric characters.")
        now = utc_now_iso()
        async with self._lock:
            existing = self._data.get(
                canonical,
                {
                    "ecid": canonical,
                    "ecidDecimal": ecid_to_decimal(canonical),
                    "serialNumber": "",
                    "productType": "Unknown",
                    "modelName": "Apple Device",
                    "chipId": "",
                    "boardId": "",
                    "udid": "",
                    "firstSeen": now,
                    "lastSeen": now,
                    "repairNotes": "",
                    "activeSessionLogFile": self._primary_log_filename(canonical),
                    "history": [],
                },
            )
            if serial_number is not None:
                existing["serialNumber"] = serial_number.strip().upper()
            if model_name is not None and model_name.strip():
                existing["modelName"] = model_name.strip()
            if repair_notes is not None:
                existing["repairNotes"] = repair_notes
            existing["lastSeen"] = now
            self._data[canonical] = existing
            atomic_write_json(self.db_path, self._data)
            return self._decorate(existing)

    async def append_history(
        self,
        ecid: str,
        action: str,
        status: str,
        summary: str,
        build_id: Optional[str] = None,
        ipsw_filename: Optional[str] = None,
        log_file: Optional[str] = None,
        detail_lines: Optional[list[str]] = None,
    ) -> dict[str, Any]:
        canonical = normalize_ecid(ecid)
        if not canonical:
            raise HTTPException(status_code=400, detail="Invalid ECID format.")
        now = utc_now_iso()
        settings = load_settings()

        async with self._lock:
            existing = self._data.get(
                canonical,
                {
                    "ecid": canonical,
                    "ecidDecimal": ecid_to_decimal(canonical),
                    "serialNumber": "",
                    "productType": "Unknown",
                    "modelName": "Apple Device",
                    "chipId": "",
                    "boardId": "",
                    "udid": "",
                    "firstSeen": now,
                    "lastSeen": now,
                    "repairNotes": "",
                    "activeSessionLogFile": self._primary_log_filename(canonical),
                    "history": [],
                },
            )

            history = list(existing.get("history") or [])
            attempt_number = max(int(existing.get("totalAttempts") or 0), len(history)) + 1
            existing["totalAttempts"] = attempt_number

            # Choose cumulative per-ECID log file or create a fresh file per attempt based on user setting
            if settings.get("ecidLogMode") == "new_file":
                ts_slug = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
                session_log_name = f"ECID_{ecid_slug(canonical)}_try{attempt_number}_{ts_slug}.log"
                existing["activeSessionLogFile"] = session_log_name
            else:
                session_log_name = existing.get("activeSessionLogFile") or self._primary_log_filename(canonical)
                existing["activeSessionLogFile"] = session_log_name

            self._append_session_file_line(
                canonical_ecid=canonical,
                filename=session_log_name,
                action=f"{action} (#{attempt_number})",
                status=status,
                summary=summary,
                details=detail_lines,
            )

            outcome = "passed" if status == "success" else "failed" if status == "error" else "info"
            entry = {
                "id": str(uuid.uuid4())[:8],
                "attemptNumber": attempt_number,
                "timestamp": now,
                "completedAt": now,
                "action": action,
                "status": status,
                "outcome": outcome,
                "summary": summary,
                "failureReason": None,
                "toolUsed": None,
                "buildId": build_id,
                "ipswFilename": ipsw_filename,
                "attemptLogFile": log_file or session_log_name,
                "logFile": log_file or session_log_name,
                "sessionLogFile": session_log_name,
            }
            history.insert(0, entry)
            existing["history"] = history[:200]
            existing["lastSeen"] = now
            self._data[canonical] = existing
            atomic_write_json(self.db_path, self._data)
            return self._decorate(existing)

    async def start_attempt_log(
        self,
        ecid: str,
        action: str,
        job_id: str,
        tool_used: str,
        ipsw_filename: Optional[str] = None,
    ) -> dict[str, Any]:
        """Always generate a new unique .log file for every restore/revive/dfu attempt per ECID."""
        canonical = normalize_ecid(ecid)
        if not canonical:
            raise HTTPException(status_code=400, detail="Invalid ECID format.")
        now = utc_now_iso()
        safe_action = re.sub(r"[^a-z0-9_-]", "", action.lower()) or "attempt"
        safe_job = re.sub(r"[^A-Za-z0-9_-]", "", job_id)[:24] or str(uuid.uuid4())[:8]

        async with self._lock:
            existing = self._data.get(
                canonical,
                {
                    "ecid": canonical,
                    "ecidDecimal": ecid_to_decimal(canonical),
                    "serialNumber": "",
                    "productType": "Unknown",
                    "modelName": "Apple Device",
                    "chipId": "",
                    "boardId": "",
                    "udid": "",
                    "firstSeen": now,
                    "lastSeen": now,
                    "repairNotes": "",
                    "activeSessionLogFile": self._primary_log_filename(canonical),
                    "history": [],
                },
            )
            history = list(existing.get("history") or [])
            attempt_number = max(int(existing.get("totalAttempts") or 0), len(history)) + 1
            existing["totalAttempts"] = attempt_number
            ts_slug = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
            attempt_filename = (
                f"ECID_{ecid_slug(canonical)}_{safe_action}_attempt{attempt_number}_{ts_slug}_{safe_job}.log"
            )
            target = validate_safe_path(self.sessions_dir, attempt_filename, ".log")

            header_lines = [
                f"================================================================",
                f"AppleDFU & Serial Workbench — Attempt Log",
                f"ECID          : {canonical} (Dec: {ecid_to_decimal(canonical)})",
                f"Model         : {existing.get('modelName', 'Apple Device')} ({existing.get('productType', 'Unknown')})",
                f"Serial Number : {existing.get('serialNumber') or 'Uncached'}",
                f"Action        : {action.upper()} (Attempt #{attempt_number})",
                f"Job ID        : {job_id}",
                f"Tool Engine   : {tool_used}",
                f"IPSW Firmware : {ipsw_filename or 'N/A'}",
                f"Started At    : {now}",
                f"================================================================",
            ]
            with target.open("w", encoding="utf-8") as fh:
                fh.write("\n".join(header_lines) + "\n")

            existing["activeSessionLogFile"] = attempt_filename
            existing["lastSeen"] = now
            self._data[canonical] = existing
            atomic_write_json(self.db_path, self._data)

            return {
                "ecid": canonical,
                "attemptNumber": attempt_number,
                "startedAt": now,
                "filename": attempt_filename,
                "path": target,
            }

    def append_attempt_line(self, path: Path, source: str, line: str) -> None:
        ts = utc_now_iso()
        try:
            with path.open("a", encoding="utf-8") as fh:
                fh.write(f"[{ts}] [{source}] {line}\n")
        except Exception:
            pass

    async def finalize_attempt_log(
        self,
        ecid: str,
        attempt_meta: dict[str, Any],
        action: str,
        passed: bool,
        summary: str,
        tool_used: str,
        failure_reason: Optional[str] = None,
        ipsw_filename: Optional[str] = None,
        build_id: Optional[str] = None,
        diagnosis: Optional[dict[str, Any]] = None,
        post_restore_verification: Optional[dict[str, Any]] = None,
        ai_board_analysis: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        canonical = normalize_ecid(ecid)
        if not canonical:
            raise HTTPException(status_code=400, detail="Invalid ECID format.")
        completed_at = utc_now_iso()
        outcome = "passed" if passed else "failed"
        status = "success" if passed else "error"
        attempt_filename = str(attempt_meta["filename"])
        attempt_path = Path(attempt_meta["path"])
        attempt_number = int(attempt_meta["attemptNumber"])
        started_at = str(attempt_meta["startedAt"])

        footer_lines = [
            "----------------------------------------------------------------",
            f"Completed At  : {completed_at}",
            f"VERDICT       : {'PASSED' if passed else 'FAILED'}",
            f"Summary       : {summary}",
        ]
        if failure_reason:
            footer_lines.append(f"Failure Cause : {failure_reason}")
        if diagnosis:
            footer_lines.append(
                f"DFU Diagnosis : [{diagnosis.get('code')}] {diagnosis.get('title')} (Stage: {diagnosis.get('stage')})"
            )
            root_cause = diagnosis.get("rootCause") or diagnosis.get("likelyCause") or ""
            footer_lines.append(f"Root Cause    : {root_cause}")
        if post_restore_verification:
            footer_lines.append(
                f"Boot Verify   : [{post_restore_verification.get('status')}] {post_restore_verification.get('label')} — {post_restore_verification.get('detail')}"
            )
        if ai_board_analysis:
            dev_sum = ai_board_analysis.get("deviceSummary") or {}
            b_nums = ", ".join(dev_sum.get("boardNumbers") or []) or dev_sum.get("boardConfig") or "Unknown"
            p_fault = ai_board_analysis.get("primaryFault") or {}
            matches = ai_board_analysis.get("schematicMatches") or []
            footer_lines.append(
                f"AI Board Diag : Board {b_nums} | {p_fault.get('title', 'Board Fault')} ({ai_board_analysis.get('confidence', 0)}% confidence)"
            )
            footer_lines.append(f"AI Subsystem  : {p_fault.get('subsystem', 'Unknown')}")
            if matches:
                matched_names = ", ".join(m.get("filename", "") for m in matches[:4] if m.get("filename"))
                footer_lines.append(f"Schematics    : {matched_names}")
        footer_lines.append("================================================================")
        try:
            with attempt_path.open("a", encoding="utf-8") as fh:
                fh.write("\n".join(footer_lines) + "\n")
        except Exception:
            pass

        async with self._lock:
            existing = self._data.get(
                canonical,
                {
                    "ecid": canonical,
                    "ecidDecimal": ecid_to_decimal(canonical),
                    "serialNumber": "",
                    "productType": "Unknown",
                    "modelName": "Apple Device",
                    "chipId": "",
                    "boardId": "",
                    "udid": "",
                    "firstSeen": started_at,
                    "lastSeen": completed_at,
                    "repairNotes": "",
                    "activeSessionLogFile": attempt_filename,
                    "history": [],
                },
            )
            history = list(existing.get("history") or [])
            entry = {
                "id": str(uuid.uuid4())[:8],
                "attemptNumber": attempt_number,
                "timestamp": started_at,
                "completedAt": completed_at,
                "action": action,
                "status": status,
                "outcome": outcome,
                "summary": summary,
                "failureReason": failure_reason,
                "diagnosis": diagnosis,
                "postRestoreVerification": post_restore_verification,
                "aiBoardAnalysis": ai_board_analysis,
                "toolUsed": tool_used,
                "buildId": build_id,
                "ipswFilename": ipsw_filename,
                "attemptLogFile": attempt_filename,
                "logFile": attempt_filename,
                "sessionLogFile": attempt_filename,
            }
            history.insert(0, entry)
            existing["history"] = history[:200]
            existing["totalAttempts"] = max(int(existing.get("totalAttempts") or 0), attempt_number, len(history))
            existing["activeSessionLogFile"] = attempt_filename
            existing["lastSeen"] = completed_at
            self._data[canonical] = existing
            atomic_write_json(self.db_path, self._data)
            return self._decorate(existing)



# ------------------------------------------------------------------------------
# WebSocket Connection Broadcaster
# ------------------------------------------------------------------------------
class ChannelHub:
    def __init__(self) -> None:
        self._clients: dict[str, set[WebSocket]] = {
            "telemetry": set(),
            "logs": set(),
            "serial": set(),
        }

    async def connect(self, channel: str, ws: WebSocket) -> None:
        await ws.accept()
        self._clients[channel].add(ws)

    def disconnect(self, channel: str, ws: WebSocket) -> None:
        self._clients[channel].discard(ws)

    async def broadcast(self, channel: str, payload: dict[str, Any]) -> None:
        stale: list[WebSocket] = []
        for ws in list(self._clients[channel]):
            try:
                await ws.send_json(payload)
            except Exception:
                stale.append(ws)
        for ws in stale:
            self._clients[channel].discard(ws)


# ------------------------------------------------------------------------------
# Subprocess Execution Helper (Strict Arg-Array, Never shell=True)
# ------------------------------------------------------------------------------
async def _terminate_subprocess(proc: Any, timeout: float = 2.0) -> bool:
    """Gracefully terminate a subprocess, waiting up to timeout before force-killing."""
    if proc is None or getattr(proc, "returncode", None) is not None:
        return False
    try:
        proc.terminate()
    except ProcessLookupError:
        return False
    except Exception:
        pass
    try:
        await asyncio.wait_for(proc.wait(), timeout=timeout)
        return True
    except asyncio.TimeoutError:
        try:
            proc.kill()
        except ProcessLookupError:
            pass
        except Exception:
            pass
        try:
            await proc.wait()
        except Exception:
            pass
        return True
    except Exception:
        return True


async def run_cmd(args: list[str], timeout: float = 10.0) -> tuple[int, str, str]:
    proc: Optional[asyncio.subprocess.Process] = None
    try:
        proc = await asyncio.create_subprocess_exec(
            *args,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=timeout)
        return (
            proc.returncode if proc.returncode is not None else 1,
            stdout_b.decode("utf-8", errors="replace"),
            stderr_b.decode("utf-8", errors="replace"),
        )
    except FileNotFoundError:
        return 127, "", f"Binary not found: {args[0]}"
    except asyncio.TimeoutError:
        if proc is not None and proc.returncode is None:
            try:
                proc.kill()
            except ProcessLookupError:
                pass
            except Exception:
                pass
            try:
                await proc.wait()
            except Exception:
                pass
        return 124, "", f"Command timed out after {timeout}s: {' '.join(args)}"
    except Exception as exc:
        return 1, "", str(exc)


async def run_macvdmtool(
    subcommand: Literal["dfu", "serial", "reboot_serial", "reboot"], use_elevation: bool = True
) -> tuple[int, str, str]:
    if IS_MACOS and platform.machine().lower() != "arm64":
        return (
            1,
            "",
            "macvdmtool requires an Apple Silicon (arm64) Host Mac with AppleHPM USB-C PD controllers. On Intel Host Macs, enter DFU using the target Mac's physical keyboard sequence.",
        )
    binary = resolve_tool_binary("macvdmtool")
    if not binary:
        return 127, "", "macvdmtool binary not found in ./tools/macvdmtool. Run ./setup_and_run.sh on Apple Silicon macOS."

    if subcommand == "dfu":
        cmd_args = ["dfu"]
    elif subcommand == "serial":
        cmd_args = ["serial"]
    elif subcommand == "reboot_serial":
        cmd_args = ["reboot", "serial"]
    elif subcommand == "reboot":
        cmd_args = ["reboot"]
    else:
        return 1, "", "Unsupported macvdmtool subcommand."

    # 1. Prefer the one-time permanently authorized root-owned macvdmtool (ZERO password prompts)
    if IS_MACOS and PRIVILEGED_MACVDM_BIN.is_file() and SUDOERS_RULE_PATH.exists():
        rc_sudo, out_sudo, err_sudo = await run_cmd(
            ["/usr/bin/sudo", "-n", str(PRIVILEGED_MACVDM_BIN), *cmd_args],
            timeout=15.0,
        )
        if rc_sudo == 0 or "password is required" not in (err_sudo + out_sudo).lower():
            return rc_sudo, out_sudo, err_sudo

    rc, out, err = await run_cmd([binary, *cmd_args], timeout=15.0)
    if rc == 0 or not use_elevation or not IS_MACOS:
        return rc, out, err

    needs_root = any(
        hint in (err + out).lower()
        for hint in ("permission", "root", "privilege", "open", "eperm", "access denied", "failed to open")
    )
    if not needs_root:
        return rc, out, err

    safe_bin = str(Path(binary).resolve())
    quoted_sub = " ".join(cmd_args)
    applescript = (
        f"on run argv\n"
        f'  do shell script (quoted form of item 1 of argv) & " {quoted_sub}" with administrator privileges\n'
        f"end run"
    )
    return await run_cmd(["/usr/bin/osascript", "-e", applescript, "--", safe_bin], timeout=60.0)


# ------------------------------------------------------------------------------
# Native macOS USB & Device Discovery
# ------------------------------------------------------------------------------
APPLE_MODEL_MAP = {
    "Mac13,1": "Mac Studio (M1 Max, 2022)",
    "Mac13,2": "Mac Studio (M1 Ultra, 2022)",
    "Mac14,2": "MacBook Air 13\" (M2, 2022)",
    "Mac14,3": "Mac mini (M2, 2023)",
    "Mac14,5": "MacBook Pro 14\" (M2 Max, 2023)",
    "Mac14,6": "MacBook Pro 16\" (M2 Max, 2023)",
    "Mac14,7": "MacBook Pro 13\" (M2, 2022)",
    "Mac14,8": "Mac Pro (M2 Ultra, 2023)",
    "Mac14,9": "MacBook Pro 14\" (M2 Pro, 2023)",
    "Mac14,10": "MacBook Pro 16\" (M2 Pro/Max, 2023)",
    "Mac14,12": "Mac mini (M2 Pro, 2023)",
    "Mac14,13": "Mac Studio (M2 Max, 2023)",
    "Mac14,14": "Mac Studio (M2 Ultra, 2023)",
    "Mac14,15": "MacBook Air 15\" (M2, 2023)",
    "Mac15,3": "MacBook Pro 14\" (M3, Nov 2023)",
    "Mac15,4": "iMac 24\" (M3, 2-Port, 2023)",
    "Mac15,5": "iMac 24\" (M3, 4-Port, 2023)",
    "Mac15,6": "MacBook Pro 14\" (M3 Pro, Nov 2023)",
    "Mac15,7": "MacBook Pro 16\" (M3 Pro, Nov 2023)",
    "Mac15,8": "MacBook Pro 14\" (M3 Max, Nov 2023)",
    "Mac15,9": "MacBook Pro 16\" (M3 Max, Nov 2023)",
    "Mac15,10": "MacBook Pro 14\" (M3 Max 14-Core, Nov 2023)",
    "Mac15,11": "MacBook Pro 16\" (M3 Max 14-Core, Nov 2023)",
    "Mac15,12": "MacBook Air 13\" (M3, 2024)",
    "Mac15,13": "MacBook Air 15\" (M3, 2024)",
    "Mac16,1": "MacBook Pro 14\" (M4, 2024)",
    "Mac16,2": "iMac 24\" (M4, 2-Port, 2024)",
    "Mac16,3": "iMac 24\" (M4, 4-Port, 2024)",
    "Mac16,5": "MacBook Pro 16\" (M4 Max, 2024)",
    "Mac16,6": "MacBook Pro 14\" (M4 Pro/Max, 2024)",
    "Mac16,7": "MacBook Pro 16\" (M4 Pro, 2024)",
    "Mac16,8": "MacBook Pro 14\" (M4 Pro, 2024)",
    "Mac16,10": "Mac mini (M4, 2024)",
    "Mac16,11": "Mac mini (M4 Pro, 2024)",
    "Mac16,12": "MacBook Air 13\" (M4, 2025)",
    "Mac16,13": "MacBook Air 15\" (M4, 2025)",
    "MacBookAir10,1": "MacBook Air (M1, 2020)",
    "MacBookPro17,1": "MacBook Pro 13\" (M1, 2020)",
    "MacBookPro18,1": "MacBook Pro 16\" (M1 Pro, 2021)",
    "MacBookPro18,2": "MacBook Pro 16\" (M1 Max, 2021)",
    "MacBookPro18,3": "MacBook Pro 14\" (M1 Pro, 2021)",
    "MacBookPro18,4": "MacBook Pro 14\" (M1 Max, 2021)",
    "Macmini9,1": "Mac mini (M1, 2020)",
    "iMac21,1": "iMac 24\" (M1, 4-Port, 2021)",
    "iMac21,2": "iMac 24\" (M1, 2-Port, 2021)",
    "iBridge2,1": "Apple T2 Security Chip (iMac Pro)",
    "iBridge2,3": "Apple T2 Security Chip (MacBook Pro 15\" 2018)",
    "iBridge2,4": "Apple T2 Security Chip (MacBook Pro 13\" 2018)",
    "iBridge2,5": "Apple T2 Security Chip (Mac mini 2018)",
    "iBridge2,8": "Apple T2 Security Chip (MacBook Air 2018)",
    "iBridge2,10": "Apple T2 Security Chip (MacBook Pro 13\" 2019)",
    "iBridge2,12": "Apple T2 Security Chip (MacBook Air 2019)",
    "iBridge2,14": "Apple T2 Security Chip (MacBook Pro 16\" 2019)",
    "iBridge2,15": "Apple T2 Security Chip (MacBook Air 2020)",
    "iBridge2,16": "Apple T2 Security Chip (MacBook Pro 13\" 2020)",
    "iBridge2,19": "Apple T2 Security Chip (iMac 27\" 2020)",
    "iBridge2,20": "Apple T2 Security Chip (MacBook Pro 13\" 2020 2-Port)",
    "iBridge2,22": "Apple T2 Security Chip (Mac Pro 2019)",
    "iPhone15,2": "iPhone 14 Pro",
    "iPhone16,1": "iPhone 15 Pro",
    "iPhone17,1": "iPhone 16 Pro",
    "iPad14,3": "iPad Pro 11\" (4th Gen)",
}

# Hardware Chip ID (CPID) -> (architecture, chipFamily, requiredFirmwareKind, fallbackApiIdentifier)
CHIP_ID_MAP: dict[str, tuple[str, str, str, str]] = {
    "0x8012": ("ibridge_t2", "Apple T2 (iBridgeOS)", "ibridge", "iBridge2,14"),
    "0x8103": ("apple_silicon", "Apple M1", "universal_mac", "MacBookAir10,1"),
    "0x6000": ("apple_silicon", "Apple M1 Pro", "universal_mac", "MacBookPro18,3"),
    "0x6001": ("apple_silicon", "Apple M1 Max", "universal_mac", "MacBookPro18,2"),
    "0x6002": ("apple_silicon", "Apple M1 Ultra", "universal_mac", "Mac13,2"),
    "0x8112": ("apple_silicon", "Apple M2", "universal_mac", "Mac14,2"),
    "0x6020": ("apple_silicon", "Apple M2 Pro", "universal_mac", "Mac14,9"),
    "0x6021": ("apple_silicon", "Apple M2 Max", "universal_mac", "Mac14,10"),
    "0x6022": ("apple_silicon", "Apple M2 Ultra", "universal_mac", "Mac14,14"),
    "0x8122": ("apple_silicon", "Apple M3", "universal_mac", "Mac15,3"),
    "0x6030": ("apple_silicon", "Apple M3 Pro", "universal_mac", "Mac15,6"),
    "0x6031": ("apple_silicon", "Apple M3 Max", "universal_mac", "Mac15,8"),
    "0x6032": ("apple_silicon", "Apple M3 Ultra", "universal_mac", "Mac15,14"),
    "0x6034": ("apple_silicon", "Apple M3 Max", "universal_mac", "Mac15,10"),
    "0x8132": ("apple_silicon", "Apple M4", "universal_mac", "Mac16,1"),
    "0x6040": ("apple_silicon", "Apple M4 Pro", "universal_mac", "Mac16,6"),
    "0x6041": ("apple_silicon", "Apple M4 Max", "universal_mac", "Mac16,5"),
    "0x6042": ("apple_silicon", "Apple M4 Ultra", "universal_mac", "Mac16,9"),
    "0x8142": ("apple_silicon", "Apple M5", "universal_mac", "Mac17,2"),
}

T2_INTEL_PREFIXES = (
    "iBridge",
    "MacBookPro15,",
    "MacBookPro16,",
    "MacBookAir8,",
    "MacBookAir9,",
    "Macmini8,",
    "iMac20,",
    "iMacPro1,",
    "MacPro7,",
)

APPLE_SILICON_PREFIXES = (
    "Mac13,",
    "Mac14,",
    "Mac15,",
    "Mac16,",
    "Mac17,",
    "MacBookAir10,",
    "MacBookPro17,",
    "MacBookPro18,",
    "Macmini9,",
    "iMac21,",
    "VirtualMac",
)


def normalize_chip_id(raw: Any, base_hint: Optional[int] = None) -> str:
    """Normalize CPID from int (cfgutil), decimal string (ideviceinfo), or hex string (irecovery/USB)."""
    if raw is None or isinstance(raw, bool):
        return ""
    if isinstance(raw, int):
        return f"0x{raw:04X}"
    s = str(raw).strip()
    if not s:
        return ""
    if s.lower().startswith("0x"):
        hex_part = s[2:]
        if re.match(r"^[0-9A-Fa-f]{1,8}$", hex_part):
            return f"0x{int(hex_part, 16):04X}"
        return s
    if base_hint == 10 and s.isdigit():
        return f"0x{int(s, 10):04X}"
    if base_hint == 16 and re.match(r"^[0-9A-Fa-f]{1,8}$", s):
        return f"0x{int(s, 16):04X}"
    # If 5-digit decimal like 32786 (0x8012) or 33027 (0x8103), parse as decimal
    if s.isdigit() and len(s) >= 5:
        return f"0x{int(s, 10):04X}"
    if re.match(r"^[0-9A-Fa-f]{1,8}$", s):
        return f"0x{int(s, 16):04X}"
    return s


def normalize_board_id(raw: Any, base_hint: Optional[int] = None) -> str:
    """Normalize BDID from int/decimal/hex into canonical 0xXX format."""
    if raw is None or isinstance(raw, bool):
        return ""
    if isinstance(raw, int):
        return f"0x{raw:02X}"
    s = str(raw).strip()
    if not s:
        return ""
    if s.lower().startswith("0x"):
        hex_part = s[2:]
        if re.match(r"^[0-9A-Fa-f]{1,4}$", hex_part):
            return f"0x{int(hex_part, 16):02X}"
        return s
    if base_hint == 10 and s.isdigit():
        return f"0x{int(s, 10):02X}"
    if re.match(r"^[0-9A-Fa-f]{1,4}$", s):
        return f"0x{int(s, 16):02X}"
    return s


def classify_apple_device_hardware(
    chip_id: Optional[str],
    product_type: Optional[str],
    model_name: Optional[str] = None,
) -> dict[str, str]:
    """
    Accurately detect whether a connected DFU/Recovery/Normal Mac is:
    - Apple T2 / iBridgeOS (CPID 0x8012 or iBridge2,* / Intel T2 Mac) -> requires iBridge IPSW
    - Apple Silicon M1/M2/M3/M4 (CPID 0x8103/0x6000+/etc.) -> requires UniversalMac IPSW
    - iOS (iPhone / iPad) -> requires model-specific iOS IPSW
    """
    norm_cpid = normalize_chip_id(chip_id)
    ptype = (product_type or "").strip()
    mname = (model_name or "").strip()
    mlow = mname.lower()

    if norm_cpid in CHIP_ID_MAP:
        arch, family, fw_kind, fallback_id = CHIP_ID_MAP[norm_cpid]
        api_id = ptype if (ptype and ptype not in ("Unknown", "Apple Silicon / T2 Target") and IDENTIFIER_RE.match(ptype)) else fallback_id
        if fw_kind == "ibridge" and not api_id.startswith("iBridge"):
            api_id = "iBridge2,14"
        return {
            "architecture": arch,
            "chipFamily": family,
            "requiredFirmwareKind": fw_kind,
            "fallbackApiIdentifier": api_id,
        }

    if any(ptype.startswith(pref) for pref in T2_INTEL_PREFIXES) or "ibridge" in mlow or "t2" in mlow:
        api_id = ptype if ptype.startswith("iBridge") else "iBridge2,14"
        return {
            "architecture": "ibridge_t2",
            "chipFamily": "Apple T2 (iBridgeOS)",
            "requiredFirmwareKind": "ibridge",
            "fallbackApiIdentifier": api_id,
        }

    if any(ptype.startswith(pref) for pref in APPLE_SILICON_PREFIXES) or any(
        tok in mlow for tok in ("m1", "m2", "m3", "m4", "m5", "apple silicon")
    ):
        api_id = ptype if (ptype and ptype not in ("Unknown", "Apple Silicon / T2 Target") and IDENTIFIER_RE.match(ptype)) else "MacBookAir10,1"
        family = (
            "Apple M5" if "m5" in mlow
            else "Apple M4" if "m4" in mlow
            else "Apple M3" if "m3" in mlow
            else "Apple M2" if "m2" in mlow
            else "Apple M1" if "m1" in mlow
            else "Apple Silicon (M-Series)"
        )
        return {
            "architecture": "apple_silicon",
            "chipFamily": family,
            "requiredFirmwareKind": "universal_mac",
            "fallbackApiIdentifier": api_id,
        }

    if ptype.startswith("iPhone") or ptype.startswith("iPad"):
        return {
            "architecture": "ios",
            "chipFamily": "Apple iOS / iPadOS",
            "requiredFirmwareKind": "ios",
            "fallbackApiIdentifier": ptype,
        }

    return {
        "architecture": "unknown",
        "chipFamily": "Apple Hardware Target",
        "requiredFirmwareKind": "universal_mac",
        "fallbackApiIdentifier": ptype if (ptype and IDENTIFIER_RE.match(ptype)) else "MacBookAir10,1",
    }


def _apple_silicon_dfu_port_hint(product_type: str, model_name: str) -> str:
    """Return model-accurate DFU port guidance for Apple Silicon Macs (including M4/M5 port relocations)."""
    pt = (product_type or "").strip()
    mlow = (model_name or "").lower()

    # M4 / M5 MacBook Air moved DFU to the FRONT left-side USB-C port
    if pt in ("Mac16,12", "Mac16,13") or ("macbook air" in mlow and ("m4" in mlow or "m5" in mlow)):
        return (
            "WARNING (M4/M5 MacBook Air): Apple moved the DFU port to the FRONT left-side USB-C port "
            "(closest to the trackpad/front edge), NOT the rear port beside MagSafe 3."
        )

    # Base M4 / M5 14" MacBook Pro (Mac16,1) moved DFU to the FRONT left-side USB-C port
    if pt == "Mac16,1" or (
        "macbook pro" in mlow
        and "14" in mlow
        and ("m4" in mlow or "m5" in mlow)
        and "m4 pro" not in mlow
        and "m4 max" not in mlow
        and "m5 pro" not in mlow
        and "m5 max" not in mlow
    ):
        return (
            'WARNING (Base M4/M5 14" MacBook Pro): Apple moved the DFU port to the FRONT left-side USB-C port '
            "(closest to the trackpad), NOT the rear port beside MagSafe 3."
        )

    # Mac Studio: rightmost rear Thunderbolt port next to 10GbE
    if pt in ("Mac13,1", "Mac13,2", "Mac14,13", "Mac14,14", "Mac15,14", "Mac16,9") or "mac studio" in mlow:
        return "Mac Studio: use the rear rightmost Thunderbolt port next to the 10Gb Ethernet port."

    # Mac mini M4 / M4 Pro: center rear Thunderbolt port
    if pt in ("Mac16,10", "Mac16,11") or ("mac mini" in mlow and ("m4" in mlow or "m5" in mlow)):
        return "Mac mini (M4/M4 Pro): use the CENTER rear Thunderbolt port (middle of the three rear Thunderbolt ports)."

    # Mac mini M1 / M2
    if pt in ("Macmini9,1", "Mac14,3", "Mac14,12") or "mac mini" in mlow:
        return "Mac mini (M1/M2): use the rear Thunderbolt port closest to the Ethernet port."

    # iMac Apple Silicon
    if pt.startswith("iMac21,") or pt in ("Mac15,4", "Mac15,5", "Mac16,2", "Mac16,3") or "imac" in mlow:
        return "iMac (Apple Silicon): use the rear Thunderbolt port closest to the power cord."

    # Mac Pro Apple Silicon
    if pt == "Mac14,8" or "mac pro" in mlow:
        return "Mac Pro (Apple Silicon): use the rear Thunderbolt port farthest from the power button."

    return (
        "Apple Silicon MacBooks: use the rear-left USB-C port beside MagSafe 3. "
        '(Note: M4/M5 MacBook Air and base M4/M5 14" MacBook Pro moved DFU to the FRONT left-side port.)'
    )


def build_device_workflow_profile(device: Optional[dict[str, Any]]) -> dict[str, Any]:
    """
    Build a strict Apple hardware & software diagnostics workflow profile for the connected target.
    Grounded in real Apple AMPDevicesAgent Intel T2 (6-stage) and Apple Silicon (7-stage) pipelines.
    """
    host_arm64 = bool(HOST_IS_APPLE_SILICON)
    board_port_hint: Optional[str] = None

    if not device or not isinstance(device, dict):
        arch = "unknown"
        mode = "Unknown"
        ptype = ""
        mname = ""
    else:
        arch = str(device.get("architecture") or "").strip().lower()
        mode = str(device.get("mode") or "Unknown").strip()
        ptype = str(device.get("productType") or "").strip()
        mname = str(device.get("modelName") or "").strip()
        board_port_hint = str(device.get("boardDfuPortHint") or "").strip() or None
        if not board_port_hint:
            b_info = lookup_apple_board(device.get("chipId"), device.get("boardId"))
            if b_info:
                board_port_hint = b_info.get("dfuPortHint")
        if arch not in ("ibridge_t2", "apple_silicon", "ios"):
            hw = classify_apple_device_hardware(device.get("chipId"), ptype, mname)
            arch = hw["architecture"]

    if arch == "ibridge_t2":
        t2_port_hint = board_port_hint or (
            'Intel T2 MacBooks: front-left USB-C port closest to trackpad. '
            'T2 Mac mini (2018): rear rightmost TB port closest to HDMI. '
            'T2 iMac 27" / iMac Pro: rear rightmost TB port closest to Ethernet.'
        )
        return {
            "profileId": "intel_t2",
            "displayName": "Intel Mac + Apple T2 (bridgeOS)",
            "shortBadge": "INTEL T2 · bridgeOS",
            "firmwareClassLabel": "iBridgeOS (bridgeOS .ipsw)",
            "requiredFirmwareKind": "ibridge",
            "hostIsAppleSilicon": host_arm64,
            "estimatedReviveLabel": "~1 min (61s avg)",
            "estimatedRestoreLabel": "~1.5 min (96s avg) + macOS Cmd+R",
            "requiredHostDiskGb": 4,
            "tssRequestCount": 2,
            "supportsAttestation": False,
            "payloadSummary": "~700 MB iBridgeOS · 179 MB ASR + MacEFI + Stockholm SE",
            "reviveCheckpoints": [
                "0x60E (update_NAND_firmware)",
                "0x609 (load_sep_os)",
                "0x666 (boot_mac_efi)",
                "0x65B (restore_system_image)",
                "0x132F (await_update_se)",
                "0x667 (wait_for_macefi_firmware_update)",
            ],
            "restoreCheckpoints": [
                "0x60E (update_NAND_firmware)",
                "0x609 (load_sep_os)",
                "0x61F (format_effaceable_storage)",
                "0x621 (create_filesystem_partitions)",
                "0x65B (restore_system_image)",
                "0x132F (await_update_se)",
                "0x667 (wait_for_macefi_firmware_update)",
                "0x66F (commit_sep_os)",
            ],
            "reviveEffect": "Repairs bridgeOS firmware & T2 recovery volume only. Preserves macOS and user data on the internal NVMe SSD.",
            "restoreEffect": "Re-flashes bridgeOS and erases T2 Secure Enclave keybag + internal SSD encryption keys. Internal macOS volume will be wiped.",
            "postRestoreNote": "T2 Erase & Restore flashes bridgeOS only — after the Mac reboots, hold Cmd+R (Internet Recovery) or boot a macOS USB installer to reinstall macOS.",
            "dfuPortHint": t2_port_hint,
            "keyComboHint": "Power off completely, then hold Power + Right Shift + Left Option + Left Control for 3 seconds (screen stays black).",
            "hostCompatibilityNote": (
                "Host is Apple Silicon — fully compatible with cfgutil bridgeOS Revive/Restore. "
                "AppleHPM VDM DFU and 1.2V SBU UART remain disabled because Intel T2 targets do not support Apple Silicon VDM triggers."
                if host_arm64
                else "Host is Intel Mac — fully compatible with cfgutil bridgeOS Revive/Restore over a direct passive USB-C cable."
            ),
            "technicianChecklist": [
                "Verify AC power / battery >20% and confirm CD3215/CD3217 USB-C controller negotiates power cleanly.",
                "Use an authentic iBridgeOS (.ipsw, ~700 MB) archive ONLY — UniversalMac macOS IPSWs are blocked for Intel T2 Macs.",
                "Ensure >= 4 GB free SSD space on the Host Mac for iBridgeOS staging and 2× TSS personalization.",
                "Confirm target is on the designated T2 DFU port (front-left port closest to trackpad on MacBooks) using the 3-second T2 key combo.",
                "After T2 Erase & Restore, plan to reinstall macOS via Cmd+R (Internet Recovery) or a bootable macOS USB installer.",
            ],
            "supportedCommands": {
                "enterDfuVdm": False,
                "enterRecovery": False,
                "restart": True,
                "revive": True,
                "restore": True,
                "uart1v2Serial": False,
                "idevicesyslog": False,
            },
            "blockedCommandReasons": {
                "enterDfuVdm": "Intel T2 targets do not support AppleHPM USB-PD VDM DFU triggering — use the 3-second T2 hardware key combo.",
                "enterRecovery": "ideviceenterrecovery is an iOS-only command and is blocked for Intel T2 Macs.",
                "uart1v2Serial": "Intel T2 Macs do not expose Apple Silicon 1.2V SBU1/SBU2 USB-C UART; blocked to prevent sending unsupported VDM serial signals.",
                "idevicesyslog": "idevicesyslog is an iOS/iPadOS lockdownd stream and is blocked for Intel T2 DFU Macs.",
            },
            "stages": [
                {
                    "id": "dfu_tss",
                    "key": "ibss",
                    "label": "DFU & TSS Signing",
                    "subtitle": "CPID 0x8012 · USB 0x1227 · 2× TSS",
                    "thresholdPct": 8,
                    "failureHints": [
                        "Error 9 / 4014: Check CD3215/CD3217 USB-C power rail, direct passive cable, and front-left DFU port.",
                        "Accept any macOS 'Allow accessory to connect' prompt immediately.",
                    ],
                },
                {
                    "id": "recovery_iboot",
                    "key": "ibec",
                    "label": "Recovery & iBEC",
                    "subtitle": "iBSS → Recovery → iBEC · 2s Debounce",
                    "thresholdPct": 24,
                    "failureHints": [
                        "Error 4005 / 4013: USB bulk transfer drop during iBSS/iBEC handoff; inspect USB-C port and T2 DRAM rails.",
                        "Error 75 / 78: Ensure host Apple Configurator is updated and iBridgeOS IPSW is currently signed.",
                    ],
                },
                {
                    "id": "nand_sep_macefi",
                    "key": "sep",
                    "label": "NAND, SEP & MacEFI",
                    "subtitle": "0x60E NAND · 0x609 SEP · 0x666 MacEFI",
                    "thresholdPct": 45,
                    "failureHints": [
                        "0x60E / Error 4013: Check internal SSD NAND rails (PP2V5_NAND_SSD0 / PP0V9_SSD0).",
                        "0x666 / Error 4010: Inspect MacEFI SPI ROM, T2 SLPS2R/SLPDDR rails, and Touch ID flex.",
                    ],
                },
                {
                    "id": "bridgeos_asr",
                    "key": "filesystem",
                    "label": "bridgeOS ASR Image",
                    "subtitle": "0x65B · ~179 MB iBridgeOS Stream",
                    "thresholdPct": 68,
                    "failureHints": [
                        "0x61F / 0x65B: Effaceable storage or APFS bridgeOS write failure — try Erase & Restore if Revive stalls.",
                    ],
                },
                {
                    "id": "se_macefi_fw",
                    "key": "sep",
                    "label": "Stockholm SE & EFI FW",
                    "subtitle": "0x132F SE/NFC · 0x667 MacEFI SPI Flash",
                    "thresholdPct": 85,
                    "failureHints": [
                        "0x132F / 0x667: Stockholm SE or x86 MacEFI SPI flash commit failure — check Touch Bar / audio / EFI SPI lines.",
                    ],
                },
                {
                    "id": "seal_ready",
                    "key": "seal",
                    "label": "Commit & T2 Ready",
                    "subtitle": "0x66F Commit · Cmd+R for macOS if Erased",
                    "thresholdPct": 95,
                    "failureHints": [
                        "After T2 Erase & Restore, hold Cmd+R at boot for Internet Recovery or attach a macOS USB installer.",
                    ],
                },
            ],
        }

    if arch == "apple_silicon":
        blocked_as: dict[str, str] = {
            "enterRecovery": "ideviceenterrecovery is an iOS-only command and is blocked for Apple Silicon Macs.",
            "idevicesyslog": "idevicesyslog is an iOS/iPadOS stream and is blocked for Apple Silicon Macs.",
        }
        if not host_arm64:
            blocked_as["enterDfuVdm"] = (
                "macvdmtool AppleHPM VDM requires an Apple Silicon host Mac — use the manual hardware key combo on Intel hosts."
            )
            blocked_as["uart1v2Serial"] = (
                "1.2V SBU1/SBU2 UART trigger via macvdmtool requires an Apple Silicon host Mac."
            )
        as_port_hint = board_port_hint or _apple_silicon_dfu_port_hint(ptype, mname)
        return {
            "profileId": "apple_silicon",
            "displayName": "Apple Silicon Mac (UniversalMac)",
            "shortBadge": "APPLE SILICON · UniversalMac",
            "firmwareClassLabel": "UniversalMac macOS (.ipsw)",
            "requiredFirmwareKind": "universal_mac",
            "hostIsAppleSilicon": host_arm64,
            "estimatedReviveLabel": "~3–5 min",
            "estimatedRestoreLabel": "~11–14 min (687s avg)",
            "requiredHostDiskGb": 35,
            "tssRequestCount": 6,
            "supportsAttestation": True,
            "payloadSummary": "~15 GB UniversalMac · 11.3 GB ASR + Cryptex1 + RecoveryOS",
            "reviveCheckpoints": [
                "0x60E (update_NAND_firmware)",
                "0x609 (load_sep_os)",
                "0x1300 (update_iBoot)",
                "0x1318 (update_usbcretimer)",
                "0x68D (preserve_source_boot_objects)",
                "0x1600 (recovery_os_restore)",
                "0x6BF (attest_restore)",
            ],
            "restoreCheckpoints": [
                "0x60E (update_NAND_firmware)",
                "0x609 (load_sep_os)",
                "0x61F (format_effaceable_storage)",
                "0x65B (restore_system_image)",
                "0x1318 (update_usbcretimer)",
                "0x1332 (await_update_appletcon)",
                "0x6A6 (install_splat)",
                "0x68E (generate_default_local_policy)",
                "0x1614 (macos_populate_system_recovery_os)",
                "0x6BF (attest_restore)",
                "0x68B (seal_system_volume)",
            ],
            "reviveEffect": "Updates iBoot, LLB, SEP, and System RecoveryOS without erasing the APFS macOS Data volume or user files.",
            "restoreEffect": "Erases internal NVMe/APFS completely and flashes fresh iBoot, SEP, Cryptex1, RecoveryOS, and full macOS directly to Setup Assistant.",
            "postRestoreNote": "Apple Silicon Erase & Restore installs full macOS directly from the UniversalMac IPSW — the Mac boots straight into macOS Setup Assistant (Level 6 attested).",
            "dfuPortHint": as_port_hint,
            "keyComboHint": "Power off, press & release Power once, then immediately press & hold Power + Left Control + Left Option + Right Shift for 10s, then release the 3 keys while holding Power until DFU enumerates.",
            "hostCompatibilityNote": (
                "Host is Apple Silicon — full AppleHPM USB-PD VDM support (1-click DFU trigger & 1.2V SBU1/SBU2 UART) plus cfgutil UniversalMac Revive/Restore."
                if host_arm64
                else "Host is Intel Mac — cfgutil UniversalMac Revive/Restore is supported, but AppleHPM VDM DFU and 1.2V SBU UART require an Apple Silicon host Mac."
            ),
            "technicianChecklist": [
                "Use a direct passive USB-C data cable straight to the Host Mac — avoid external hubs and active Thunderbolt cables.",
                "Verify Host macOS version is >= target UniversalMac IPSW version to avoid AMRestoreErrorDomain Error 10 / 4047.",
                "Ensure >= 35 GB free SSD space on the Host Mac for ~15 GB UniversalMac staging, Cryptex1, and 6× TSS personalization.",
                'Verify the exact model-specific DFU port (M4/M5 MacBook Air and base M4/M5 14" MBP use the FRONT-LEFT USB-C port).',
                (
                    "AppleHPM VDM is available on this Apple Silicon host for 1-click DFU trigger and 1.2V SBU1/SBU2 UART diagnostics."
                    if host_arm64
                    else "Intel host detected: AppleHPM VDM is unavailable — enter DFU using the 10-second manual hardware key combo."
                ),
            ],
            "supportedCommands": {
                "enterDfuVdm": host_arm64,
                "enterRecovery": False,
                "restart": True,
                "revive": True,
                "restore": True,
                "uart1v2Serial": host_arm64,
                "idevicesyslog": False,
            },
            "blockedCommandReasons": blocked_as,
            "stages": [
                {
                    "id": "dfu_dual_tss",
                    "key": "ibss",
                    "label": "DFU & Dual TSS",
                    "subtitle": "USB 0x1227 · 6× TSS · iBSS Stage 1",
                    "thresholdPct": 6,
                    "failureHints": [
                        "Error 9 / 4014: Check direct passive USB-C cable, designated DFU port, and ACE2/ACE3 USB-PD negotiation.",
                    ],
                },
                {
                    "id": "mboot_ibec_chain",
                    "key": "ibec",
                    "label": "mBoot / iBEC Chain",
                    "subtitle": "Recovery #1 → #2 · 2s USB Debounce",
                    "thresholdPct": 20,
                    "failureHints": [
                        "Error 10 / 4047: Host macOS is older than target UniversalMac IPSW or TSS personalization failed.",
                    ],
                },
                {
                    "id": "nand_sep_coproc",
                    "key": "sep",
                    "label": "NAND, SEP & Coproc",
                    "subtitle": "0x60E ANS2 · 0x1318 Retimer · 0x1332 TCON",
                    "thresholdPct": 38,
                    "failureHints": [
                        "0x60E / 0x609: Inspect ANS2 NAND rails and SEP Secure Enclave rails.",
                        "0x1318 / 0x131D / 0x1332: Inspect USB-C Retimer (rt13m0), ACE3 PD controller, or AppleTCON eDP display flex.",
                    ],
                },
                {
                    "id": "macos_apfs_asr",
                    "key": "filesystem",
                    "label": "macOS APFS ASR",
                    "subtitle": "0x65B · ~11.3 GB System Volume Stream",
                    "thresholdPct": 60,
                    "failureHints": [
                        "Error 4013 / 21: ANS2 NAND controller timeout or corrupted APFS container — try Erase & Restore if Revive fails.",
                    ],
                },
                {
                    "id": "cryptex_localpolicy",
                    "key": "cryptex",
                    "label": "Cryptex1 & Policy",
                    "subtitle": "0x6A6 SPLAT · 0x68E LocalPolicy",
                    "thresholdPct": 78,
                    "failureHints": [
                        "0x6A6 / 0x68E: Cryptex1 SPLAT (SystemOS/AppOS/RosettaOS) or BootabilityBundle LocalPolicy signing failure.",
                    ],
                },
                {
                    "id": "recoveryos_attest",
                    "key": "recoveryos",
                    "label": "RecoveryOS & Attest",
                    "subtitle": "0x1614 RecoveryOS · 0x6BF Level 6",
                    "thresholdPct": 89,
                    "failureHints": [
                        "0x1600 / 0x1614 / 0x6BF: Paired/System RecoveryOS write or Level 6 cryptographic attestation failure.",
                    ],
                },
                {
                    "id": "seal_setup",
                    "key": "seal",
                    "label": "APFS Seal & Setup",
                    "subtitle": "0x68B Seal · 0x669 Snapshot",
                    "thresholdPct": 96,
                    "failureHints": [
                        "After Erase & Restore, Mac boots straight into macOS Setup Assistant.",
                    ],
                },
            ],
        }

    if arch == "ios":
        is_normal = mode.lower() == "normal"
        blocked_ios: dict[str, str] = {
            "enterDfuVdm": "iOS / iPadOS devices do not support Mac AppleHPM USB-PD VDM DFU triggering — use the physical device button combo.",
            "uart1v2Serial": "iOS / iPadOS devices do not expose Mac 1.2V SBU1/SBU2 USB-C UART via macvdmtool.",
        }
        if not is_normal:
            blocked_ios["enterRecovery"] = (
                f"ideviceenterrecovery requires Normal mode (target is currently in {mode} mode)."
            )
            blocked_ios["idevicesyslog"] = (
                f"idevicesyslog requires Normal mode lockdownd pairing (target is currently in {mode} mode)."
            )
        return {
            "profileId": "ios",
            "displayName": "iPhone / iPad (iOS / iPadOS)",
            "shortBadge": "iOS / iPadOS",
            "firmwareClassLabel": "Model-Specific iOS / iPadOS (.ipsw)",
            "requiredFirmwareKind": "ios",
            "hostIsAppleSilicon": host_arm64,
            "estimatedReviveLabel": "~5–8 min",
            "estimatedRestoreLabel": "~8–12 min",
            "requiredHostDiskGb": 15,
            "tssRequestCount": 3,
            "supportsAttestation": True,
            "payloadSummary": "~7 GB Model-Specific iOS / iPadOS IPSW + Baseband",
            "reviveCheckpoints": ["0x60E (update_NAND_firmware)", "0x609 (load_sep_os)", "0x65B (restore_system_image)"],
            "restoreCheckpoints": ["0x60E (update_NAND_firmware)", "0x609 (load_sep_os)", "0x61F (format_effaceable_storage)", "0x65B (restore_system_image)", "0x68B (seal_system_volume)"],
            "reviveEffect": "Updates iOS / iPadOS system firmware & Baseband while preserving user data (Update / Retain Data mode).",
            "restoreEffect": "Factory erases internal NAND storage and flashes a clean signed iOS / iPadOS build.",
            "postRestoreNote": "iOS / iPadOS Erase & Restore boots straight into Hello / Setup Assistant (Activation Lock applies if Find My was enabled).",
            "dfuPortHint": "Connect directly to the Host Mac via a certified USB-C or Lightning cable (avoid unpowered hubs).",
            "keyComboHint": "iPhone 8 & newer: tap Vol Up, tap Vol Down, hold Side 10s (black screen), hold Side + Vol Down 5s, release Side while holding Vol Down 10s.",
            "hostCompatibilityNote": "Compatible with both Apple Silicon and Intel Host Macs via cfgutil, idevicerestore, and libimobiledevice.",
            "technicianChecklist": [
                "Confirm exact model identifier (e.g. iPhone16,2) — iOS IPSWs are strictly model-specific.",
                "Verify battery charge >20% and direct USB-C / Lightning cable connection.",
                "ideviceenterrecovery and idevicesyslog are only available in Normal mode with trusted USB pairing.",
            ],
            "supportedCommands": {
                "enterDfuVdm": False,
                "enterRecovery": is_normal,
                "restart": True,
                "revive": True,
                "restore": True,
                "uart1v2Serial": False,
                "idevicesyslog": is_normal,
            },
            "blockedCommandReasons": blocked_ios,
            "stages": [
                {
                    "id": "ios_securerom",
                    "key": "securerom",
                    "label": "SecureROM DFU",
                    "subtitle": "USB 0x1227 · BootROM Handshake",
                    "thresholdPct": 5,
                    "failureHints": ["Error 9 / 4014: Check Lightning/USB-C cable and charging port pins."],
                },
                {
                    "id": "ios_ibss",
                    "key": "ibss",
                    "label": "iBSS Stage 1",
                    "subtitle": "DRAM & Bootloader Init",
                    "thresholdPct": 20,
                    "failureHints": ["Error 4005 / 4014: Power rail or DRAM fault during iBSS load."],
                },
                {
                    "id": "ios_ibec",
                    "key": "ibec",
                    "label": "iBEC / Ramdisk",
                    "subtitle": "APTicket & Restore Kernel",
                    "thresholdPct": 40,
                    "failureHints": ["Error 3194 / 4047: Ensure IPSW is currently signed by Apple TSS."],
                },
                {
                    "id": "ios_sep",
                    "key": "sep",
                    "label": "SEP & Baseband",
                    "subtitle": "Secure Enclave & Modem FW",
                    "thresholdPct": 60,
                    "failureHints": ["Error 4013 / -1: Check Face ID / proximity flex, baseband PMIC, and NAND."],
                },
                {
                    "id": "ios_filesystem",
                    "key": "filesystem",
                    "label": "iOS Filesystem",
                    "subtitle": "APFS System & Data Partition",
                    "thresholdPct": 78,
                    "failureHints": ["Error 4013 / 14: NAND storage fault or interrupted USB transfer."],
                },
                {
                    "id": "ios_seal",
                    "key": "seal",
                    "label": "Verify & Reboot",
                    "subtitle": "iOS Ready · Setup Assistant",
                    "thresholdPct": 93,
                    "failureHints": ["Device boots to Hello / Setup Assistant once verification finishes."],
                },
            ],
        }

    blocked_unknown: dict[str, str] = {
        "enterRecovery": "ideviceenterrecovery is only supported for Normal-mode iOS / iPadOS targets.",
        "idevicesyslog": "idevicesyslog is only supported for Normal-mode iOS / iPadOS targets.",
    }
    if not host_arm64:
        blocked_unknown["enterDfuVdm"] = (
            "macvdmtool AppleHPM VDM requires an Apple Silicon host Mac — use the manual hardware key combo on Intel hosts."
        )
        blocked_unknown["uart1v2Serial"] = (
            "1.2V SBU1/SBU2 UART trigger via macvdmtool requires an Apple Silicon host Mac."
        )
    return {
        "profileId": "unknown",
        "displayName": "Awaiting Apple Target",
        "shortBadge": "NO TARGET · AUTO-DETECT",
        "firmwareClassLabel": "Auto-Detect on Connect (.ipsw)",
        "requiredFirmwareKind": "other",
        "hostIsAppleSilicon": host_arm64,
        "estimatedReviveLabel": "~1–5 min (auto-detect)",
        "estimatedRestoreLabel": "~1.5–14 min (auto-detect)",
        "requiredHostDiskGb": 35,
        "tssRequestCount": 6,
        "supportsAttestation": True,
        "payloadSummary": "Auto-detects iBridgeOS (~700 MB) vs UniversalMac (~15 GB)",
        "reviveCheckpoints": [],
        "restoreCheckpoints": [],
        "reviveEffect": "Connect an Intel T2 or Apple Silicon Mac in DFU Mode to see architecture-specific Revive behavior.",
        "restoreEffect": "Connect an Intel T2 or Apple Silicon Mac in DFU Mode to see architecture-specific Erase & Restore behavior.",
        "postRestoreNote": "Intel T2 Erase & Restore flashes bridgeOS only (reinstall macOS via Cmd+R); Apple Silicon Erase & Restore flashes full macOS directly.",
        "dfuPortHint": "Connect target directly to Host Mac via a passive USB-C data cable into the target's designated DFU port.",
        "keyComboHint": "Connect target or choose Intel T2 (3s key combo) vs Apple Silicon (10s key combo).",
        "hostCompatibilityNote": (
            "Host is Apple Silicon — ready for AppleHPM VDM DFU, 1.2V UART, and cfgutil Revive/Restore for both T2 and Apple Silicon targets."
            if host_arm64
            else "Host is Intel Mac — ready for cfgutil Revive/Restore; AppleHPM VDM DFU and 1.2V UART require an Apple Silicon host."
        ),
        "technicianChecklist": [
            "Use a direct passive USB-C data cable plugged straight into the Host Mac.",
            "Verify >= 35 GB free host disk space for UniversalMac IPSW staging (4 GB for Intel T2).",
            "Confirm whether target is Intel T2 (iBridgeOS) or Apple Silicon (UniversalMac) before flashing.",
        ],
        "supportedCommands": {
            "enterDfuVdm": host_arm64,
            "enterRecovery": False,
            "restart": True,
            "revive": True,
            "restore": True,
            "uart1v2Serial": host_arm64,
            "idevicesyslog": False,
        },
        "blockedCommandReasons": blocked_unknown,
        "stages": [
            {
                "id": "gen_securerom",
                "key": "securerom",
                "label": "SecureROM DFU",
                "subtitle": "USB 0x1227 Handshake",
                "thresholdPct": 5,
                "failureHints": ["Connect target directly via passive USB-C cable into the DFU port."],
            },
            {
                "id": "gen_ibss",
                "key": "ibss",
                "label": "iBSS Stage 1",
                "subtitle": "Bootloader Stage 1",
                "thresholdPct": 20,
                "failureHints": ["Check cable stability and target power rails."],
            },
            {
                "id": "gen_ibec",
                "key": "ibec",
                "label": "iBEC / RestoreOS",
                "subtitle": "Bootloader Stage 2",
                "thresholdPct": 40,
                "failureHints": ["Verify signed IPSW matches target architecture."],
            },
            {
                "id": "gen_sep",
                "key": "sep",
                "label": "SEP & Firmware",
                "subtitle": "Secure Enclave & NOR",
                "thresholdPct": 60,
                "failureHints": ["Inspect SEP rails and SPI NOR if Error 4010 occurs."],
            },
            {
                "id": "gen_filesystem",
                "key": "filesystem",
                "label": "OS Filesystem",
                "subtitle": "BridgeOS / APFS Write",
                "thresholdPct": 78,
                "failureHints": ["Inspect NAND / SSD rails if write stalls."],
            },
            {
                "id": "gen_seal",
                "key": "seal",
                "label": "Verify & Reboot",
                "subtitle": "Final Seal Verification",
                "thresholdPct": 93,
                "failureHints": ["Wait for target reboot to complete before disconnecting USB-C."],
            },
        ],
    }

def _build_firmware_mismatch_detail(profile: dict[str, Any], filename: str, actual_kind: str) -> str:
    req_kind = profile.get("requiredFirmwareKind", "other")
    display = profile.get("displayName", "Connected Apple Target")
    fw_label = profile.get("firmwareClassLabel", req_kind)
    if profile.get("profileId") == "intel_t2":
        return (
            f"Incompatible firmware blocked: {display} requires '{req_kind}' ({fw_label}, ~700 MB), "
            f"but '{filename}' is '{actual_kind}'. Flashing UniversalMac macOS or iOS IPSWs onto an Intel T2 Mac is unsupported — "
            f"flash iBridgeOS first, then reinstall macOS via Cmd+R if erased."
        )
    if profile.get("profileId") == "apple_silicon":
        return (
            f"Incompatible firmware blocked: {display} requires '{req_kind}' ({fw_label}), "
            f"but '{filename}' is '{actual_kind}'. iBridgeOS (Intel T2) and iOS IPSWs cannot be flashed onto Apple Silicon Macs."
        )
    return (
        f"Incompatible firmware blocked: {display} requires '{req_kind}' ({fw_label}), "
        f"but '{filename}' is '{actual_kind}'."
    )


async def _resolve_target_device_for_guard(
    canonical_ecid: Optional[str],
    *,
    refresh_if_empty: bool = False,
) -> Optional[dict[str, Any]]:
    devices = state.get("devices") or []
    if canonical_ecid:
        match = next((d for d in devices if d.get("ecid") == canonical_ecid), None)
        if match is not None:
            return match
    elif devices:
        return devices[0]

    if refresh_if_empty and not devices:
        devices = await get_current_devices()
        if canonical_ecid:
            return next((d for d in devices if d.get("ecid") == canonical_ecid), None)
        return devices[0] if devices else None
    return None



def walk_usb_items(nodes: list[dict[str, Any]], out: list[dict[str, Any]]) -> None:
    for node in nodes:
        if not isinstance(node, dict):
            continue
        vendor_id = str(node.get("vendor_id", "")).lower()
        name = str(node.get("_name", ""))
        if "0x05ac" in vendor_id or "apple mobile device" in name.lower():
            out.append(node)
        children = node.get("_items")
        if isinstance(children, list):
            walk_usb_items(children, out)


job_lock = asyncio.Lock()
usb_poll_lock = asyncio.Lock()


_USB_FINGERPRINT_CACHE: dict[str, Any] = {
    "fingerprint": None,
    "ts": 0.0,
    "devices": None,
}
_USB_FINGERPRINT_SAFETY_TTL_SECONDS = 30.0


def _compute_ioreg_apple_usb_fingerprint(ioreg_text: str) -> tuple[tuple[int, str, str], ...]:
    """
    Build a deterministic, read-only fingerprint of connected Apple (0x05AC) USB devices
    from `/usr/sbin/ioreg -p IOUSB -w0 -l` without opening any USB control pipe.
    """
    entries: list[tuple[int, str, str]] = []
    blocks = re.split(r"\n\s*\+-o\s+", ioreg_text or "")
    for blk in blocks:
        m_vid = re.search(r'"idVendor"\s*=\s*(0x[0-9a-fA-F]+|\d+)', blk)
        if not m_vid:
            continue
        try:
            vid = int(m_vid.group(1), 0)
        except ValueError:
            continue
        if vid != 0x05AC:
            continue
        m_pid = re.search(r'"idProduct"\s*=\s*(0x[0-9a-fA-F]+|\d+)', blk)
        if not m_pid:
            continue
        try:
            pid = int(m_pid.group(1), 0)
        except ValueError:
            continue
        m_loc = re.search(r'"locationID"\s*=\s*(0x[0-9a-fA-F]+|\d+)', blk)
        loc_str = m_loc.group(1) if m_loc else ""
        m_sn = re.search(r'"USB Serial Number"\s*=\s*"([^"]*)"', blk)
        sn_str = m_sn.group(1) if m_sn else ""
        entries.append((pid, loc_str, sn_str))
    entries.sort()
    return tuple(entries)


def _reset_usb_fingerprint_cache() -> None:
    _USB_FINGERPRINT_CACHE["fingerprint"] = None
    _USB_FINGERPRINT_CACHE["ts"] = 0.0
    _USB_FINGERPRINT_CACHE["devices"] = None


async def poll_native_devices(db: DeviceDatabase, force: bool = False) -> list[dict[str, Any]]:
    async with usb_poll_lock:
        return await _poll_native_devices_locked(db, force=force)


async def _poll_native_devices_locked(db: DeviceDatabase, force: bool = False) -> list[dict[str, Any]]:
    # CRITICAL: Never run invasive USB queries (irecovery -q / cfgutil list / ideviceinfo)
    # while cfgutil or idevicerestore is actively flashing a device — doing so steals the USB
    # interface handle right at the ~52% DFU -> RestoreOS reboot handoff and stalls restores.
    active_job = state.get("active_job")
    if (
        active_job
        and active_job.get("status") == "running"
        and active_job.get("mode") in ("revive", "restore")
    ):
        now_ts = utc_now_iso()
        active_ecid = active_job.get("ecid")
        transition_label = (
            active_job.get("transitionState")
            or active_job.get("stage")
            or "Restore In Progress"
        )
        existing_devices = state.get("devices") or []
        sticky_list: list[dict[str, Any]] = []
        for d in existing_devices:
            d_copy = dict(d)
            if not active_ecid or d_copy.get("ecid") == active_ecid:
                d_copy["transitioning"] = True
                d_copy["transitionState"] = transition_label
                d_copy["lastSyncedAt"] = now_ts
            sticky_list.append(d_copy)
        if sticky_list:
            return sticky_list

    # Passive event-driven ioreg fingerprint gate:
    # Avoid spawning cfgutil / irecovery -q / idevice_id / system_profiler every 1.5s when
    # the connected Apple USB topology has not changed (cuts idle CPU to < 1% and avoids
    # poking DFU targets with libusb pipes before restore).
    current_usb_fp: Optional[tuple[tuple[int, str, str], ...]] = None
    if IS_MACOS and not state.get("demo_mode"):
        rc_fp, out_fp, _ = await run_cmd(["/usr/sbin/ioreg", "-p", "IOUSB", "-w0", "-l"], timeout=2.5)
        if rc_fp == 0 and out_fp:
            current_usb_fp = _compute_ioreg_apple_usb_fingerprint(out_fp)
            cached_fp = _USB_FINGERPRINT_CACHE.get("fingerprint")
            cached_devs = _USB_FINGERPRINT_CACHE.get("devices")
            cached_age = time.monotonic() - float(_USB_FINGERPRINT_CACHE.get("ts") or 0.0)
            if (
                not force
                and cached_fp is not None
                and cached_devs is not None
                and current_usb_fp == cached_fp
                and cached_age < _USB_FINGERPRINT_SAFETY_TTL_SECONDS
            ):
                now_ts = utc_now_iso()
                return [dict(d, lastSyncedAt=now_ts) for d in cached_devs]

    discovered: dict[str, dict[str, Any]] = {}
    now = utc_now_iso()

    cfgutil_bin = resolve_tool_binary("cfgutil")
    irecovery_bin = resolve_tool_binary("irecovery")
    idevice_id_bin = resolve_tool_binary("idevice_id")
    ideviceinfo_bin = resolve_tool_binary("ideviceinfo")

    # Run all USB discovery probes concurrently so the 1.5s telemetry loop never stalls
    async def _probe_cfgutil() -> tuple[int, str, str]:
        if not cfgutil_bin:
            return 127, "", ""
        return await run_cmd([cfgutil_bin, "--format", "JSON", "list"], timeout=4.0)

    async def _probe_irecovery() -> tuple[int, str, str]:
        if not irecovery_bin:
            return 127, "", ""
        return await run_cmd([irecovery_bin, "-q"], timeout=3.5)

    async def _probe_idevice() -> list[tuple[str, str]]:
        if not (idevice_id_bin and ideviceinfo_bin):
            return []
        if idevice_id_bin in _broken_tool_binaries or ideviceinfo_bin in _broken_tool_binaries:
            return []
        rc, out, err = await run_cmd([idevice_id_bin, "-l"], timeout=3.5)
        if _detect_broken_binary_failure(idevice_id_bin, rc, err):
            return []
        if rc != 0 or not out.strip():
            return []
        udids = [ln.strip() for ln in out.splitlines() if re.match(r"^[A-Za-z0-9_-]{8,64}$", ln.strip())]
        if not udids:
            return []
        infos = await asyncio.gather(*(run_cmd([ideviceinfo_bin, "-u", u], timeout=3.5) for u in udids[:6]))
        results: list[tuple[str, str]] = []
        for u, (rc2, info_out, err2) in zip(udids[:6], infos):
            if _detect_broken_binary_failure(ideviceinfo_bin, rc2, err2):
                return []
            if rc2 == 0 and info_out.strip():
                results.append((u, info_out))
        return results

    async def _probe_spusb() -> tuple[int, str, str]:
        if not IS_MACOS:
            return 127, "", ""
        return await run_cmd(["/usr/sbin/system_profiler", "SPUSBDataType", "-json"], timeout=5.0)

    cfg_res, irec_res, idev_res, sp_res = await asyncio.gather(
        _probe_cfgutil(),
        _probe_irecovery(),
        _probe_idevice(),
        _probe_spusb(),
    )

    # 1. cfgutil --format JSON list
    rc, out, _ = cfg_res
    if rc == 0 and out.strip():
        try:
            parsed = json.loads(out)
            output_map = parsed.get("Output", {}) if isinstance(parsed, dict) else {}
            for _, info in output_map.items():
                if not isinstance(info, dict):
                    continue
                ecid = normalize_ecid(info.get("ECID"))
                if not ecid:
                    continue
                ptype = str(info.get("deviceType") or info.get("type") or info.get("productType") or "Unknown")
                mode_raw = str(info.get("mode") or "Normal").lower()
                mode = (
                    "DFU"
                    if "dfu" in mode_raw
                    else "Recovery"
                    if ("recovery" in mode_raw or "restore" in mode_raw)
                    else "Normal"
                )
                loc_raw = info.get("locationID")
                loc_str = f"0x{loc_raw:08X}" if isinstance(loc_raw, int) else str(loc_raw or "USB-C")
                discovered[ecid] = {
                    "ecid": ecid,
                    "ecidDecimal": ecid_to_decimal(ecid),
                    "udid": str(info.get("UDID") or ""),
                    "productType": ptype,
                    "modelName": APPLE_MODEL_MAP.get(ptype, info.get("name") or ptype),
                    "chipId": normalize_chip_id(info.get("chipID")),
                    "boardId": normalize_board_id(info.get("boardID")),
                    "mode": mode,
                    "serialNumber": str(info.get("serialNumber") or ""),
                    "serialSource": "live" if info.get("serialNumber") else "unknown",
                    "usbLocation": loc_str,
                    "bootromRegisters": {},
                    "lastSyncedAt": now,
                }
        except Exception:
            pass

    # 2. libirecovery (irecovery -q) — exposes full BootROM/iBoot DFU & Recovery registers
    rc, out, _ = irec_res
    if rc == 0 and out.strip():
        kv: dict[str, str] = {}
        for line in out.splitlines():
            if ":" in line:
                k, v = line.split(":", 1)
                kv[k.strip().upper()] = v.strip()
        ecid = normalize_ecid(kv.get("ECID"), base_hint=16)
        if ecid:
            mode_raw = kv.get("MODE", "DFU").upper()
            mode = "DFU" if "DFU" in mode_raw else "Recovery" if ("REC" in mode_raw or "RESTORE" in mode_raw) else "Normal"
            ptype = kv.get("PRODUCT", kv.get("MODEL", "Unknown"))
            srnm = kv.get("SRNM", "")
            existing = discovered.get(ecid, {})
            regs = dict(existing.get("bootromRegisters") or {})
            for rkey in ("SRTG", "CPFM", "SCEP", "SDOM", "IBFL", "CPRV", "NONC", "PROD", "SRNM", "PWND"):
                if kv.get(rkey):
                    regs[rkey.lower()] = kv[rkey]
            discovered[ecid] = {
                "ecid": ecid,
                "ecidDecimal": ecid_to_decimal(ecid),
                "udid": existing.get("udid") or "",
                "productType": ptype if ptype != "Unknown" else existing.get("productType", "Unknown"),
                "modelName": APPLE_MODEL_MAP.get(ptype, existing.get("modelName") or kv.get("NAME") or ptype),
                "chipId": normalize_chip_id(kv.get("CPID"), base_hint=16) or existing.get("chipId") or "",
                "boardId": normalize_board_id(kv.get("BDID"), base_hint=16) or existing.get("boardId") or "",
                "mode": mode,
                "serialNumber": srnm or existing.get("serialNumber") or "",
                "serialSource": "live" if srnm else existing.get("serialSource", "unknown"),
                "usbLocation": existing.get("usbLocation") or "USB-C DFU",
                "bootromRegisters": regs,
                "lastSyncedAt": now,
            }

    # 3. libimobiledevice (ideviceinfo) — Normal mode (UniqueChipID, ChipID, BoardId are DECIMAL)
    for udid, info_out in idev_res:
        kv = {}
        for line in info_out.splitlines():
            if ":" in line:
                k, v = line.split(":", 1)
                kv[k.strip()] = v.strip()
        ecid = normalize_ecid(kv.get("UniqueChipID"), base_hint=10)
        if not ecid:
            continue
        ptype = kv.get("ProductType", "Unknown")
        srnm = kv.get("SerialNumber", "")
        existing = discovered.get(ecid, {})
        discovered[ecid] = {
            "ecid": ecid,
            "ecidDecimal": ecid_to_decimal(ecid),
            "udid": udid,
            "productType": ptype,
            "modelName": APPLE_MODEL_MAP.get(ptype, kv.get("DeviceName") or ptype),
            "chipId": normalize_chip_id(kv.get("ChipID"), base_hint=10) or existing.get("chipId") or "",
            "boardId": normalize_board_id(kv.get("BoardId"), base_hint=10) or existing.get("boardId") or "",
            "mode": "Normal",
            "serialNumber": srnm or existing.get("serialNumber") or "",
            "serialSource": "live" if srnm else existing.get("serialSource", "unknown"),
            "usbLocation": existing.get("usbLocation") or "USB-C Normal",
            "bootromRegisters": existing.get("bootromRegisters") or {},
            "lastSyncedAt": now,
        }

    # 4. macOS system_profiler SPUSBDataType (BootROM DFU 0x1227, Recovery 0x1281, RestoreOS 0x1881)
    rc, out, _ = sp_res
    if rc == 0 and out.strip():
        try:
            sp = json.loads(out)
            usb_nodes: list[dict[str, Any]] = []
            walk_usb_items(sp.get("SPUSBDataType", []), usb_nodes)
            for node in usb_nodes:
                name = str(node.get("_name", ""))
                pid = str(node.get("product_id", "")).lower()
                serial_str = str(node.get("serial_num", ""))
                is_dfu = "dfu" in name.lower() or "0x1227" in pid or "0x1222" in pid
                is_rec = "recovery" in name.lower() or "0x1281" in pid or "0x1881" in pid
                if not (is_dfu or is_rec):
                    continue
                ecid_match = re.search(r"ECID:([0-9A-Fa-f]+)", serial_str)
                cpid_match = re.search(r"CPID:([0-9A-Fa-f]+)", serial_str)
                bdid_match = re.search(r"BDID:([0-9A-Fa-f]+)", serial_str)
                srnm_match = re.search(r"SRNM:\[([A-Za-z0-9-]+)\]", serial_str)
                srtg_match = re.search(r"SRTG:\[([^\]]+)\]", serial_str)
                cpfm_match = re.search(r"CPFM:([0-9A-Fa-f]+)", serial_str)
                scep_match = re.search(r"SCEP:([0-9A-Fa-f]+)", serial_str)
                sdom_match = re.search(r"SDOM:([0-9A-Fa-f]+)", serial_str)
                ibfl_match = re.search(r"IBFL:([0-9A-Fa-f]+)", serial_str)
                cprv_match = re.search(r"CPRV:([0-9A-Fa-f]+)", serial_str)

                ecid = normalize_ecid(ecid_match.group(1), base_hint=16) if ecid_match else None
                if not ecid:
                    continue
                existing = discovered.get(ecid, {})
                regs = dict(existing.get("bootromRegisters") or {})
                if srtg_match:
                    regs["srtg"] = srtg_match.group(1)
                if cpfm_match:
                    regs["cpfm"] = f"0x{cpfm_match.group(1).upper()}"
                if scep_match:
                    regs["scep"] = f"0x{scep_match.group(1).upper()}"
                if sdom_match:
                    regs["sdom"] = f"0x{sdom_match.group(1).upper()}"
                if ibfl_match:
                    regs["ibfl"] = f"0x{ibfl_match.group(1).upper()}"
                if cprv_match:
                    regs["cprv"] = f"0x{cprv_match.group(1).upper()}"

                srnm = srnm_match.group(1) if srnm_match else existing.get("serialNumber", "")
                discovered[ecid] = {
                    "ecid": ecid,
                    "ecidDecimal": ecid_to_decimal(ecid),
                    "udid": existing.get("udid") or "",
                    "productType": existing.get("productType") or "Apple Silicon / T2 Target",
                    "modelName": existing.get("modelName") or name or "Apple Target (DFU)",
                    "chipId": normalize_chip_id(cpid_match.group(1), base_hint=16) if cpid_match else existing.get("chipId", ""),
                    "boardId": normalize_board_id(bdid_match.group(1), base_hint=16) if bdid_match else existing.get("boardId", ""),
                    "mode": "DFU" if is_dfu else "Recovery",
                    "serialNumber": srnm,
                    "serialSource": "live" if srnm else existing.get("serialSource", "unknown"),
                    "usbLocation": str(node.get("location_id") or existing.get("usbLocation") or "USB-C"),
                    "bootromRegisters": regs,
                    "lastSyncedAt": now,
                }
        except Exception:
            pass

    enriched: list[dict[str, Any]] = []
    for ecid, dev in discovered.items():
        live_serial = dev["serialNumber"] if dev["serialSource"] == "live" and dev["serialNumber"] else None
        record = await db.upsert_seen_device(
            ecid=ecid,
            product_type=dev["productType"] if dev["productType"] not in ("Unknown", "Apple Silicon / T2 Target") else None,
            model_name=dev["modelName"],
            chip_id=dev["chipId"] or None,
            board_id=dev["boardId"] or None,
            udid=dev["udid"] or None,
            live_serial=live_serial,
        )
        if not dev["serialNumber"] and record.get("serialNumber"):
            dev["serialNumber"] = record["serialNumber"]
            dev["serialSource"] = "cached"
        if dev["productType"] in ("Unknown", "Apple Silicon / T2 Target") and record.get("productType"):
            dev["productType"] = record["productType"]
            dev["modelName"] = record.get("modelName") or dev["modelName"]
        dev["repairNotes"] = record.get("repairNotes", "")
        dev["history"] = record.get("history", [])
        dev["historyCount"] = len(dev["history"])
        dev["sessionCount"] = record.get("sessionCount", 0)
        dev["passedCount"] = record.get("passedCount", 0)
        dev["failedCount"] = record.get("failedCount", 0)
        dev["lastSessionStatus"] = record.get("lastSessionStatus", "idle")
        dev["activeSessionLogFile"] = record.get("activeSessionLogFile", "")
        dev["sessionLogFiles"] = record.get("sessionLogFiles", [])
        enriched.append(dev)

    if current_usb_fp is not None:
        _USB_FINGERPRINT_CACHE["fingerprint"] = current_usb_fp
        _USB_FINGERPRINT_CACHE["ts"] = time.monotonic()
        _USB_FINGERPRINT_CACHE["devices"] = [dict(d) for d in enriched]
    return enriched


# ------------------------------------------------------------------------------
# IPSW Local Cache & Whole-MacBook Firmware Analyzer (iBridgeOS & UniversalMac)
# ------------------------------------------------------------------------------
def classify_ipsw_firmware_kind(
    filename: str,
    identifier: Optional[str] = None,
    supported_devices: Optional[list[str]] = None,
) -> Literal["ibridge", "universal_mac", "ios", "other"]:
    fname_low = (filename or "").lower()
    ident_low = (identifier or "").lower()
    supported = supported_devices or []

    if (
        "ibridge" in fname_low
        or "bridgeos" in fname_low
        or ident_low.startswith("ibridge")
        or any(s.startswith("iBridge") for s in supported)
    ):
        return "ibridge"

    if (
        "universalmac" in fname_low
        or ident_low == "universalmac"
        or any(any(s.startswith(pref) for pref in APPLE_SILICON_PREFIXES) for s in supported)
        or any(ident_low.startswith(pref.lower()) for pref in APPLE_SILICON_PREFIXES)
    ):
        return "universal_mac"

    if (
        "iphone" in fname_low
        or "ipad" in fname_low
        or ident_low.startswith(("iphone", "ipad"))
        or any(s.startswith(("iPhone", "iPad")) for s in supported)
    ):
        return "ios"

    return "other"


def parse_version_sort_key(entry: dict[str, Any]) -> tuple[tuple[int, ...], str]:
    ver = str(entry.get("version") or "0")
    nums: list[int] = []
    for part in re.findall(r"\d+", ver)[:4]:
        try:
            nums.append(int(part))
        except ValueError:
            nums.append(0)
    while len(nums) < 4:
        nums.append(0)
    return (tuple(nums), str(entry.get("downloadedAt") or ""))


def inspect_ipsw_archive(path: Path, source_label: str = "Local Cache") -> dict[str, Any]:
    st = path.stat()
    meta: dict[str, Any] = {
        "filename": path.name,
        "identifier": "UniversalMac",
        "supportedDevices": [],
        "version": "Unknown",
        "buildId": "Unknown",
        "sizeBytes": st.st_size,
        "sha1": "",
        "sha256": "",
        "verified": False,
        "downloadedAt": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat(),
        "localPath": str(path),
        "source": source_label,
        "firmwareKind": "other",
    }

    try:
        with zipfile.ZipFile(path, "r") as zf:
            if "BuildManifest.plist" in zf.namelist():
                with zf.open("BuildManifest.plist") as mf:
                    plist_data = plistlib.load(mf)
                    meta["version"] = str(plist_data.get("ProductVersion") or meta["version"])
                    meta["buildId"] = str(plist_data.get("ProductBuildVersion") or meta["buildId"])
                    supported = plist_data.get("SupportedProductTypes") or []
                    if isinstance(supported, list) and supported:
                        meta["supportedDevices"] = [str(s) for s in supported[:48]]
                        meta["identifier"] = str(supported[0])
                    meta["verified"] = True
    except Exception:
        m = re.search(r"([A-Za-z0-9,]+)_([0-9.]+)_([0-9A-Za-z]+)_Restore\.ipsw$", path.name)
        if m:
            meta["identifier"] = m.group(1)
            meta["version"] = m.group(2)
            meta["buildId"] = m.group(3)

    if meta["version"] == "Unknown":
        m = re.search(r"([A-Za-z0-9,]+)_([0-9.]+)_([0-9A-Za-z]+)_Restore\.ipsw$", path.name)
        if m:
            if meta["identifier"] == "UniversalMac":
                meta["identifier"] = m.group(1)
            meta["version"] = m.group(2)
            meta["buildId"] = m.group(3)

    fw_kind = classify_ipsw_firmware_kind(meta["filename"], meta["identifier"], meta["supportedDevices"])
    meta["firmwareKind"] = fw_kind
    if fw_kind == "universal_mac" and "universalmac" in path.name.lower():
        meta["identifier"] = "UniversalMac"
    elif fw_kind == "ibridge" and not str(meta["identifier"]).startswith("iBridge"):
        meta["identifier"] = "iBridge2,1"

    return meta


_ipsw_cache_memo: dict[str, Any] = {"sig": None, "entries": []}


def load_ipsw_cache_list(force: bool = False) -> list[dict[str, Any]]:
    try:
        ipsw_paths = list(IPSW_CACHE_DIR.glob("*.ipsw"))
        dir_sig = tuple(sorted((p.name, p.stat().st_size, int(p.stat().st_mtime)) for p in ipsw_paths if p.exists()))
    except OSError:
        ipsw_paths = []
        dir_sig = ()

    pinned_set = set(load_settings().get("pinnedIpswFiles", []))
    if not force and _ipsw_cache_memo["sig"] == dir_sig:
        return [{**e, "pinned": e.get("filename") in pinned_set} for e in _ipsw_cache_memo["entries"]]

    index = load_json_file(IPSW_META_FILE)
    entries: list[dict[str, Any]] = []
    updated_index: dict[str, Any] = {}

    for path in sorted(ipsw_paths, key=lambda p: p.stat().st_mtime if p.exists() else 0, reverse=True):
        try:
            stat = path.stat()
        except OSError:
            continue
        cached = index.get(path.name)
        if isinstance(cached, dict) and cached.get("sizeBytes") == stat.st_size:
            entry = dict(cached)
            entry["localPath"] = str(path)
            entry.setdefault("source", "Local Cache")
            entry.setdefault("sha256", "")
            entry["firmwareKind"] = classify_ipsw_firmware_kind(
                entry.get("filename", path.name),
                entry.get("identifier"),
                entry.get("supportedDevices"),
            )
        else:
            entry = inspect_ipsw_archive(path, source_label="Local Cache")
        entry["pinned"] = entry.get("filename", path.name) in pinned_set
        updated_index[path.name] = entry
        entries.append(entry)

    entries.sort(key=parse_version_sort_key, reverse=True)

    if updated_index != index:
        atomic_write_json(IPSW_META_FILE, updated_index)

    _ipsw_cache_memo["sig"] = dir_sig
    _ipsw_cache_memo["entries"] = entries
    return list(entries)


def get_configured_scan_sources() -> list[dict[str, Any]]:
    settings = load_settings()
    sources = list(DEFAULT_MACOS_IPSW_SOURCES)
    seen_paths = {s["path"] for s in sources}
    for idx, custom in enumerate(settings.get("customFolders", [])):
        expanded = str(Path(custom).expanduser())
        if expanded and expanded not in seen_paths:
            sources.append(
                {
                    "id": f"custom_{idx}",
                    "label": f"Custom Folder ({Path(expanded).name or expanded})",
                    "path": expanded,
                    "requiresFullDiskAccess": False,
                    "userCustom": True,
                }
            )
            seen_paths.add(expanded)
    return sources


SKIP_WALK_DIRS = {
    ".Trash",
    "node_modules",
    ".git",
    "venv",
    ".venv",
    "__pycache__",
    ".npm",
    ".cache",
    "Photos Library.photoslibrary",
}

# Top-level home folders protected by macOS TCC (entering these without Full Disk Access
# triggers repeated "would like to access files in your Downloads/Desktop/Documents folder" popups).
TCC_PROTECTED_HOME_DIRS = {
    "Downloads",
    "Desktop",
    "Documents",
    "Pictures",
    "Movies",
    "Music",
    "Public",
    "Applications",
    "Library",
}


def _is_tcc_protected_path(path_obj: Path) -> bool:
    """Pure string/path check (ZERO filesystem calls) to test if a path sits inside a macOS TCC-protected folder."""
    if not IS_MACOS:
        return False
    raw = os.path.normpath(os.path.expanduser(str(path_obj)))
    home_norm = os.path.normpath(str(HOME_DIR))
    if raw == "/Volumes" or raw.startswith("/Volumes/"):
        return True
    if raw.startswith(home_norm + os.sep):
        rel = raw[len(home_norm) + 1 :]
        parts = rel.split(os.sep)
        if not parts:
            return False
        top = parts[0]
        if top in ("Downloads", "Desktop", "Documents", "Pictures", "Movies", "Music"):
            return True
        if top == "Library" and len(parts) >= 2:
            if parts[1] in ("Containers", "Group Containers", "Calendars", "Contacts", "Mail", "Messages", "Safari"):
                return True
            if parts[1] == "Application Support" and len(parts) >= 3 and parts[2] == "com.apple.TCC":
                return True
    return False


def _spotlight_find_ipsws(allow_protected: bool = False) -> list[Path]:
    """Use macOS Spotlight (mdfind) to discover .ipsw files instantly without triggering TCC folder prompts."""
    if not IS_MACOS:
        return []
    mdfind_bin = shutil.which("mdfind") or "/usr/bin/mdfind"
    if not os.path.isfile(mdfind_bin):
        return []
    try:
        proc = subprocess.run(
            [mdfind_bin, "kMDItemFSName == '*.ipsw'"],
            capture_output=True,
            text=True,
            timeout=8,
            check=False,
        )
        if proc.returncode != 0:
            return []
        found: list[Path] = []
        for raw_line in proc.stdout.splitlines():
            trimmed = raw_line.strip()
            if not trimmed or not trimmed.lower().endswith(".ipsw"):
                continue
            p = Path(trimmed)
            # Filter BEFORE calling is_file()/stat() so macOS never triggers a Downloads/Desktop/Documents popup
            if not allow_protected and _is_tcc_protected_path(p):
                continue
            if p.is_file():
                found.append(p)
        return found
    except Exception:
        return []


def _bounded_home_ipsw_walk(max_depth: int = 4, allow_protected: bool = False) -> list[Path]:
    """Safe bounded recursive scan across non-TCC user folders for unindexed .ipsw files."""
    found: list[Path] = []
    cache_resolved = str(IPSW_CACHE_DIR.resolve())
    home_str = str(HOME_DIR.resolve())
    try:
        for root, dirs, files in os.walk(home_str, topdown=True):
            rel_depth = root[len(home_str):].count(os.sep)
            if root.startswith(cache_resolved):
                dirs[:] = []
                continue
            if rel_depth >= max_depth:
                dirs[:] = []
            else:
                dirs[:] = [
                    d for d in dirs
                    if d not in SKIP_WALK_DIRS
                    and not (rel_depth == 0 and d == "Library")
                    and not (rel_depth == 0 and not allow_protected and d in TCC_PROTECTED_HOME_DIRS)
                    and not d.startswith(".")
                ]
            for fn in files:
                if fn.lower().endswith(".ipsw"):
                    found.append(Path(root) / fn)
    except Exception:
        pass
    return found


def scan_macos_system_ipsws(deep_mac_scan: bool = True, include_protected: bool = False) -> dict[str, Any]:
    sources = get_configured_scan_sources()
    existing_cached = {p.name: p.stat().st_size for p in IPSW_CACHE_DIR.glob("*.ipsw") if p.exists()}
    cache_dir_prefix = str(IPSW_CACHE_DIR.resolve()) + os.sep
    folders_report: list[dict[str, Any]] = []
    discovered_files: list[dict[str, Any]] = []
    seen_realpaths: set[str] = set()

    # Check Full Disk Access silently (ZERO macOS popups). Only scan TCC-protected locations
    # (Downloads, Desktop, Documents, Apple Configurator containers) when FDA is active or explicitly requested.
    has_fda, _ = _check_full_disk_access()
    allow_protected = bool(has_fda or include_protected or not IS_MACOS)

    def _register_ipsw(fp: Path, source_id: str, source_label: str) -> bool:
        try:
            if not allow_protected and _is_tcc_protected_path(fp):
                return False
            if not fp.is_file():
                return False
            real = str(fp.resolve())
            if real in seen_realpaths or real.startswith(cache_dir_prefix):
                return False
            seen_realpaths.add(real)
            meta = inspect_ipsw_archive(fp, source_label=source_label)
            sanitized_name = re.sub(r"[^A-Za-z0-9._-]", "_", fp.name)
            meta["alreadyInCache"] = (
                (fp.name in existing_cached and existing_cached[fp.name] == meta["sizeBytes"])
                or (sanitized_name in existing_cached and existing_cached[sanitized_name] == meta["sizeBytes"])
            )
            meta["sourceId"] = source_id
            meta["sourcePath"] = real
            discovered_files.append(meta)
            return True
        except Exception:
            return False

    for src in sources:
        folder = Path(src["path"]).expanduser()
        requires_fda = bool(src.get("requiresFullDiskAccess")) or (
            not src.get("userCustom") and _is_tcc_protected_path(folder)
        )

        # Avoid calling folder.exists() / os.listdir() on TCC-protected folders when FDA is off
        # so macOS NEVER pops up repeated "would like to access files in your Downloads folder" prompts.
        if requires_fda and not allow_protected:
            folders_report.append(
                {
                    "id": src["id"],
                    "label": src["label"],
                    "path": str(folder),
                    "exists": True,
                    "readable": False,
                    "foundCount": 0,
                    "error": "Skipped (enable optional Full Disk Access once to scan without macOS popups)",
                }
            )
            continue

        exists = folder.exists() and folder.is_dir()
        readable = False
        found_count = 0
        error_msg: Optional[str] = None

        if exists:
            try:
                os.listdir(folder)
                readable = True
                candidates = list(folder.glob("*.ipsw")) + list(folder.glob("*/*.ipsw")) + list(folder.glob("*/*/*.ipsw"))
                for fp in candidates:
                    if _register_ipsw(fp, src["id"], src["label"]):
                        found_count += 1
            except PermissionError:
                error_msg = "macOS permission required (optional Full Disk Access in System Settings -> Privacy & Security)"
            except Exception as exc:
                error_msg = str(exc)

        folders_report.append(
            {
                "id": src["id"],
                "label": src["label"],
                "path": str(folder),
                "exists": exists,
                "readable": readable,
                "foundCount": found_count,
                "error": error_msg,
            }
        )

    spotlight_found = 0
    if deep_mac_scan:
        for fp in _spotlight_find_ipsws(allow_protected=allow_protected):
            if _register_ipsw(fp, "macos_spotlight", f"MacBook Spotlight ({fp.parent.name})"):
                spotlight_found += 1
        for fp in _bounded_home_ipsw_walk(max_depth=4, allow_protected=allow_protected):
            if _register_ipsw(fp, "macos_drive_walk", f"MacBook Drive ({fp.parent.name})"):
                spotlight_found += 1
        folders_report.insert(
            0,
            {
                "id": "macos_spotlight",
                "label": "Whole-MacBook Spotlight & Drive Analyzer",
                "path": (
                    "All mounted macOS volumes (iBridgeOS & UniversalMac)"
                    if allow_protected
                    else "Zero-popup Finder, MobileSync & non-protected MacBook folders"
                ),
                "exists": True,
                "readable": True,
                "foundCount": spotlight_found,
                "error": None,
            },
        )

    discovered_files.sort(key=parse_version_sort_key, reverse=True)
    ibridge_found = [d for d in discovered_files if d.get("firmwareKind") == "ibridge"]
    universal_found = [d for d in discovered_files if d.get("firmwareKind") == "universal_mac"]

    return {
        "folders": folders_report,
        "discovered": discovered_files,
        "summary": {
            "totalDiscovered": len(discovered_files),
            "ibridgeCount": len(ibridge_found),
            "universalMacCount": len(universal_found),
            "spotlightExtraCount": spotlight_found,
            "fullDiskAccessActive": has_fda,
        },
        "settings": load_settings(),
        "timestamp": utc_now_iso(),
    }


def pull_system_ipsw_files(
    source_paths: Optional[list[str]] = None,
    mode: Literal["copy", "link"] = "link",
    deep_mac_scan: bool = True,
    precomputed_scan: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    scan = precomputed_scan if precomputed_scan is not None else scan_macos_system_ipsws(deep_mac_scan=deep_mac_scan)
    allowed_discovered = {item["sourcePath"]: item for item in scan["discovered"]}
    targets = (
        [allowed_discovered[p] for p in source_paths if p in allowed_discovered]
        if source_paths
        else list(allowed_discovered.values())
    )

    pulled: list[dict[str, Any]] = []
    skipped: list[str] = []
    errors: list[str] = []
    index = load_json_file(IPSW_META_FILE)

    for item in targets:
        src_path = Path(item["sourcePath"])
        raw_name = re.sub(r"[^A-Za-z0-9._-]", "_", src_path.name)
        if not raw_name.lower().endswith(".ipsw"):
            continue
        try:
            dest_path = validate_safe_path(
                IPSW_CACHE_DIR,
                raw_name,
                ".ipsw",
                allow_symlink_file=True,
                allow_dangling_symlink=True,
            )
            if (dest_path.exists() or dest_path.is_symlink()) and dest_path.exists() and dest_path.stat().st_size == src_path.stat().st_size:
                skipped.append(raw_name)
                continue

            if dest_path.is_symlink():
                dest_path.unlink(missing_ok=True)

            if mode == "link":
                try:
                    os.link(src_path, dest_path)
                except OSError:
                    try:
                        os.symlink(src_path, dest_path)
                    except OSError:
                        shutil.copy2(src_path, dest_path)
            else:
                shutil.copy2(src_path, dest_path)

            entry = inspect_ipsw_archive(dest_path, source_label=f"Pulled from {item['source']}")
            index[dest_path.name] = entry
            pulled.append(entry)
        except Exception as exc:
            errors.append(f"{src_path.name}: {exc}")

    if pulled:
        atomic_write_json(IPSW_META_FILE, index)

    cached_now = load_ipsw_cache_list(force=True)
    ibridge_cached = [f for f in cached_now if f.get("firmwareKind") == "ibridge"]
    universal_cached = [f for f in cached_now if f.get("firmwareKind") == "universal_mac"]

    return {
        "ok": True,
        "pulledCount": len(pulled),
        "skippedCount": len(skipped),
        "pulled": pulled,
        "skipped": skipped,
        "errors": errors,
        "cachedCount": len(cached_now),
        "ibridgeCount": len(ibridge_cached),
        "universalMacCount": len(universal_cached),
        "latestIbridge": ibridge_cached[0] if ibridge_cached else None,
        "latestUniversalMac": universal_cached[0] if universal_cached else None,
        "scan": scan,
    }


def match_ipsw_for_identifier(
    files: list[dict[str, Any]],
    identifier: Optional[str],
    firmware_kind: Optional[str] = None,
) -> list[dict[str, Any]]:
    if firmware_kind == "ibridge" or (not firmware_kind and identifier and identifier.startswith("iBridge")):
        matches = [
            f
            for f in files
            if f.get("firmwareKind") == "ibridge"
            or (
                f.get("firmwareKind") in (None, "", "other")
                and "ibridge" in f.get("filename", "").lower()
            )
        ]
        matches.sort(key=parse_version_sort_key, reverse=True)
        return matches

    if firmware_kind == "universal_mac" or (
        not firmware_kind and identifier and any(identifier.startswith(pref) for pref in APPLE_SILICON_PREFIXES)
    ):
        matches = [
            f
            for f in files
            if f.get("firmwareKind") == "universal_mac"
            or (
                f.get("firmwareKind") in (None, "", "other")
                and (
                    "universalmac" in f.get("filename", "").lower()
                    or (identifier and identifier in (f.get("supportedDevices") or []))
                )
            )
        ]
        matches.sort(key=parse_version_sort_key, reverse=True)
        return matches

    if firmware_kind == "ios" or (not firmware_kind and identifier and identifier.startswith(("iPhone", "iPad"))):
        matches = [
            f
            for f in files
            if f.get("firmwareKind") == "ios"
            and (
                not identifier
                or f.get("identifier") == identifier
                or identifier in (f.get("supportedDevices") or [])
                or identifier.lower() in f.get("filename", "").lower()
            )
        ]
        matches.sort(key=parse_version_sort_key, reverse=True)
        return matches

    if not identifier:
        return files

    matches = [
        f
        for f in files
        if f.get("identifier") == identifier
        or identifier in (f.get("supportedDevices") or [])
        or ("Mac" in identifier and "UniversalMac" in f.get("filename", ""))
    ]
    matches.sort(key=parse_version_sort_key, reverse=True)
    return matches


def select_best_ipsw_for_device(
    cached_files: list[dict[str, Any]],
    device: dict[str, Any],
) -> Optional[dict[str, Any]]:
    fw_kind = device.get("requiredFirmwareKind")
    ptype = device.get("productType")
    matches = match_ipsw_for_identifier(cached_files, ptype, firmware_kind=fw_kind)
    if fw_kind in ("ibridge", "universal_mac", "ios"):
        matches = [m for m in matches if m.get("firmwareKind") == fw_kind]
    if not matches:
        return None
    if ptype and ptype not in ("Unknown", "Apple Silicon / T2 Target"):
        exact = [m for m in matches if ptype in (m.get("supportedDevices") or [])]
        if exact:
            return exact[0]
    return matches[0]


# ------------------------------------------------------------------------------
# Simulated Lab Demo State (Includes both Apple Silicon M4 Max and Intel T2 targets)
# ------------------------------------------------------------------------------
DEMO_DEVICES_TEMPLATE = [
    {
        "ecid": "0x000F9210A47B1104",
        "ecidDecimal": str(int("0x000F9210A47B1104", 16)),
        "udid": "00006041-001428C11A02801E",
        "productType": "Mac16,5",
        "modelName": "MacBook Pro 16\" (M4 Max, 2024)",
        "chipId": "0x6041",
        "boardId": "0x06",
        "mode": "DFU",
        "serialNumber": "FVFHX2M4Q6LR",
        "serialSource": "cached",
        "usbLocation": "0x02100000 (Left Rear DFU Port)",
        "bootromRegisters": {
            "srtg": "iBoot-11881.41.5",
            "cpfm": "0x03 (Production)",
            "scep": "0x01",
            "sdom": "0x01 (Darwin)",
            "ibfl": "0x3C",
            "cprv": "0x11",
            "prod": "Production",
        },
    },
    {
        "ecid": "0x001C88407F2A0918",
        "ecidDecimal": str(int("0x001C88407F2A0918", 16)),
        "udid": "00008012-000B41C20E20001E",
        "productType": "iBridge2,14",
        "modelName": "Apple T2 Security Chip (MacBook Pro 16\" 2019)",
        "chipId": "0x8012",
        "boardId": "0x08",
        "mode": "DFU",
        "serialNumber": "C02ZK3B8MD6T",
        "serialSource": "cached",
        "usbLocation": "0x01100000 (Left Front T2 DFU Port)",
        "bootromRegisters": {
            "srtg": "iBoot-3401.0.0.1.16",
            "cpfm": "0x03 (Production)",
            "scep": "0x01",
            "sdom": "0x01 (Darwin)",
            "ibfl": "0x3C",
            "cprv": "0x10",
            "prod": "Production",
        },
    },
]

DEMO_SERIAL_LINES = [
    "iBoot-10151.121.1 (t8122-Release) :: Secure Boot Stage 1 initialized",
    "PMU: ACE2 USB-PD controller negotiated 20.0V / 3.25A (VBUS nominal)",
    "SEP: Loading SEPOS firmware hash 0x8F4C... verified via BootROM",
    "NAND: ANS2 NVMe namespace 1 online (512 GB, APFS container mounted)",
    "iBoot: DeviceTree loaded for Mac15,6 (BoardID 0x0A, ChipID 0x8122)",
    "PMGR: SoC voltage rails calibrated — P-Core 0.89V, E-Core 0.72V, GPU 0.81V",
    "BridgeOS: Handing off kernelcache to Darwin XNU 24.1.0 arm64e",
    "SEP: AppleSEPOS ready — biometric enclave keybag unlocked",
    "PMU: Warning — USB-C port 1 VCONN transient retry (recovered in 4ms)",
    "error: AppleT8122DisplayPipe failed EDID read on internal eDP — retrying",
    "panic(cpu 2 caller 0xfffffe0018a4c910): \"ANS2 NAND controller timeout waiting for FTL commit\"",
    "Debugger message: panic — iBoot recovery handoff armed",
]


# ------------------------------------------------------------------------------
# Application State & FastAPI Instance
# ------------------------------------------------------------------------------
ENGINE_META_FILE = DATA_DIR / "engine_meta.json"


@asynccontextmanager
async def lifespan(_application: FastAPI):
    logger.info("AppleDFU Workbench backend v%s starting (DATA_DIR=%s)", APP_VERSION, DATA_DIR)
    try:
        atomic_write_json(
            ENGINE_META_FILE,
            {
                "pid": os.getpid(),
                "version": APP_VERSION,
                "port": int(os.environ.get("APPLEDFU_PORT", "8765")),
                "startedAt": utc_now_iso(),
            },
        )
    except Exception:
        pass
    state["poller_task"] = asyncio.create_task(telemetry_poller_loop())
    state["startup_pull_task"] = asyncio.create_task(auto_pull_on_startup())
    try:
        yield
    finally:
        logger.info("AppleDFU Workbench backend shutting down; cleaning up active tasks and subprocesses.")
        for task_key in ("poller_task", "startup_pull_task", "active_job_task"):
            t = state.get(task_key)
            if t is not None and not t.done():
                t.cancel()
                try:
                    await asyncio.wait_for(t, timeout=1.5)
                except (asyncio.CancelledError, asyncio.TimeoutError, Exception):
                    pass
            state[task_key] = None
        for dl in list(state.get("active_downloads", {}).values()):
            dt = dl.get("task")
            if dt is not None and not dt.done():
                dt.cancel()
                try:
                    await asyncio.wait_for(dt, timeout=1.5)
                except (asyncio.CancelledError, asyncio.TimeoutError, Exception):
                    pass
        await _terminate_subprocess(state.get("active_proc"))
        state["active_proc"] = None
        _release_all_sleep_assertions()
        await stop_serial_stream_internal()
        try:
            if ENGINE_META_FILE.exists():
                meta = load_json_file(ENGINE_META_FILE)
                if meta.get("pid") == os.getpid():
                    ENGINE_META_FILE.unlink(missing_ok=True)
        except Exception:
            pass


app = FastAPI(title="AppleDFU & Serial Workbench Bridge", version=APP_VERSION, lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Accept", "Authorization", "X-Workbench-Token"],
)


def _extract_request_auth_token(request: Request) -> str:
    hdr = (request.headers.get("x-workbench-token") or "").strip()
    if hdr:
        return hdr
    auth = (request.headers.get("authorization") or "").strip()
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return (request.query_params.get("token") or "").strip()


@app.middleware("http")
async def workbench_auth_middleware(request: Request, call_next: Any):
    expected = _get_effective_auth_token()
    path = request.url.path
    if expected and request.method != "OPTIONS" and path.startswith("/api/") and path != "/api/health":
        provided = _extract_request_auth_token(request)
        if not provided or not hmac.compare_digest(provided, expected):
            return JSONResponse(
                status_code=401,
                content={"detail": "Unauthorized: valid workbench auth token required."},
            )
    return await call_next(request)

hub = ChannelHub()
device_db = DeviceDatabase(DEVICE_DB_FILE, ECID_SESSIONS_DIR)

state: dict[str, Any] = {
    "demo_mode": not IS_MACOS,
    "devices": [],
    "demo_devices": json.loads(json.dumps(DEMO_DEVICES_TEMPLATE)),
    "active_job": None,
    "active_job_task": None,
    "active_proc": None,
    "active_downloads": {},
    "remote_catalog_cache": {},
    "firmware_auto": {
        "phase": "idle",
        "message": "Monitoring local macOS folders & Apple signed firmware servers.",
        "targetEcid": None,
        "targetIdentifier": None,
        "targetChipFamily": None,
        "firmwareKind": None,
        "selectedFilename": None,
        "activeDownloadJobId": None,
        "downloadProgress": 0,
        "remoteLatest": None,
        "updateAvailable": False,
        "lastCheckedAt": None,
    },
    "serial_active": False,
    "serial_port": None,
    "serial_mode": None,
    "serial_log_file": None,
    "serial_task": None,
    "serial_proc": None,
    "serial_conn": None,
    "serial_recent_lines": [],
    "poller_task": None,
    "startup_pull_task": None,
    "sleep_assertions": {},
    "caffeinate_proc": None,
}


def _read_latest_ibridge_updater_log(max_chars: int = 16000) -> str:
    """Read the tail of macOS ~/Library/Logs/iBridge Updater Logs/iBridgeUpdater-*.log if present."""
    if not IS_MACOS or state.get("demo_mode"):
        return ""
    try:
        logs_dir = Path.home() / "Library" / "Logs" / "iBridge Updater Logs"
        if not logs_dir.is_dir():
            return ""
        candidates = sorted(
            logs_dir.glob("iBridgeUpdater-*.log"),
            key=lambda p: p.stat().st_mtime if p.exists() else 0.0,
            reverse=True,
        )
        if not candidates:
            return ""
        newest = candidates[0]
        raw = newest.read_text(encoding="utf-8", errors="replace")
        header = f"[iBridgeUpdater Log: {newest.name}]\n"
        tail = raw[-max_chars:] if len(raw) > max_chars else raw
        return header + tail
    except Exception:
        return ""


configure_ai_router(
    data_dir_fn=lambda: DATA_DIR,
    state_ref=state,
    device_db_ref=device_db,
    ibridge_log_reader_fn=_read_latest_ibridge_updater_log,
)
app.include_router(ai_brain_router)


def _is_sleep_assertion_active() -> bool:
    assertions = state.get("sleep_assertions")
    return bool(assertions and len(assertions) > 0)


def _acquire_sleep_assertion(reason: str) -> str:
    """Hold a macOS caffeinate -dims sleep-prevention lock (reference-counted, graceful no-op in demo/non-macOS)."""
    token = f"caff-{str(uuid.uuid4())[:8]}"
    assertions = state.setdefault("sleep_assertions", {})
    assertions[token] = reason
    if IS_MACOS and not state.get("demo_mode"):
        proc = state.get("caffeinate_proc")
        if proc is None or proc.poll() is not None:
            caff_bin = "/usr/bin/caffeinate" if Path("/usr/bin/caffeinate").is_file() else shutil.which("caffeinate")
            if caff_bin:
                try:
                    state["caffeinate_proc"] = subprocess.Popen(
                        [caff_bin, "-dims"],
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                    )
                    logger.info("Acquired macOS caffeinate sleep-prevention lock (%s)", reason)
                except OSError:
                    state["caffeinate_proc"] = None
    return token


def _release_sleep_assertion(token: Optional[str]) -> None:
    if not token:
        return
    assertions = state.get("sleep_assertions")
    if isinstance(assertions, dict):
        assertions.pop(token, None)
    if not _is_sleep_assertion_active():
        proc = state.get("caffeinate_proc")
        state["caffeinate_proc"] = None
        if proc is not None and proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=1.5)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass


def _release_all_sleep_assertions() -> None:
    assertions = state.get("sleep_assertions")
    if isinstance(assertions, dict):
        assertions.clear()
    proc = state.get("caffeinate_proc")
    state["caffeinate_proc"] = None
    if proc is not None and proc.poll() is None:
        try:
            proc.terminate()
            proc.wait(timeout=1.5)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass


CONSOLE_FAILURE_PATTERNS: list[re.Pattern[str]] = [
    re.compile(r"AMRestoreErrorDomain", re.IGNORECASE),
    re.compile(r"AMSupport[A-Za-z0-9_]*error", re.IGNORECASE),
    re.compile(r"gave up waiting for device", re.IGNORECASE),
    re.compile(r"unable to (?:place|open|send|enter|restore|revive|find|connect)", re.IGNORECASE),
    re.compile(r"failed to (?:enter dfu|restore|revive|send|open|flash|verify|boot|connect|mount|update)", re.IGNORECASE),
    re.compile(r"\b(?:dfu|restore|revive)\s+failed\b", re.IGNORECASE),
    re.compile(r"could not enter dfu|not in dfu|dfu.*(?:error|timeout|failed|aborted)", re.IGNORECASE),
    re.compile(r"device disconnected unexpectedly|lost connection to device", re.IGNORECASE),
    re.compile(r"\b(?:fatal error|panic\(cpu|kernel panic|sep panic|nand.*error)\b", re.IGNORECASE),
    re.compile(r"timeout waiting for|timed out waiting|operation aborted|verification failed", re.IGNORECASE),
    re.compile(r"exited with (?:error )?code\s+[1-9]\d*", re.IGNORECASE),
    re.compile(r"\berr(?:or)?\s*(?:code)?\s*[:=]\s*(?:-?[1-9]\d*|0x[1-9a-f][0-9a-f]*)\b", re.IGNORECASE),
    re.compile(r"(?:^|\s)error:\s*(?!0(?:\s|$))(?!none\b)(?!ok\b)\S+", re.IGNORECASE),
]

CONSOLE_BENIGN_PATTERNS: list[re.Pattern[str]] = [
    re.compile(
        r"\b(?:no errors?|0 errors?|error_count\s*=\s*0|err\s*=\s*0x?0\b|error\s*[:=]\s*0x?0\b|status\s*[:=]\s*0\b|without error)\b",
        re.IGNORECASE,
    ),
    *AMP_BENIGN_PATTERNS,
]


def evaluate_attempt_verdict(
    action: str,
    returncode: int,
    log_lines: list[str],
    verified_dfu: Optional[bool] = None,
) -> tuple[bool, Literal["passed", "failed"], Optional[str]]:
    """
    Evaluate pass/fail verdict from BOTH exit code AND device/console log lines.
    If DFU/Revive/Restore logs a console failure or exits non-zero, mark as FAILED.
    """
    matched_error: Optional[str] = None
    for raw_line in log_lines:
        clean = raw_line.strip()
        if not clean:
            continue
        if any(bp.search(clean) for bp in CONSOLE_BENIGN_PATTERNS):
            continue
        if any(fp.search(clean) for fp in CONSOLE_FAILURE_PATTERNS):
            matched_error = clean
            break

    if action == "dfu" and verified_dfu is False:
        reason = matched_error or "Target did not enumerate in DFU Mode (USB PID 0x1227) within timeout."
        return False, "failed", reason

    if returncode != 0:
        reason = matched_error or f"Process exited with non-zero status code {returncode}."
        return False, "failed", reason

    if matched_error:
        return False, "failed", matched_error

    return True, "passed", None


RestoreStageKey = Literal["ibss", "ibec", "sep", "filesystem", "cryptex", "recoveryos", "seal"]


def infer_restore_stage_key(
    stage: Optional[str],
    message: str = "",
) -> Optional[RestoreStageKey]:
    s = (stage or "").lower()
    if "cryptex" in s or "splat" in s or "localpolicy" in s or "bootability" in s:
        return "cryptex"
    if "recoveryos" in s or "recovery os" in s or "attest" in s:
        return "recoveryos"
    if "ibss" in s or ("dfu" in s and "recovery" not in s):
        return "ibss"
    if "ibec" in s or "mboot" in s or "recovery" in s:
        return "ibec"
    if any(k in s for k in ("sep", "macefi", "nand", "stockholm", "retimer", "tcon", "ace3", "coproc", "fud", "iboot", "ean", "restoreos")):
        return "sep"
    if "filesystem" in s or "asr" in s or "bridgeos" in s or ("apfs" in s and "seal" not in s) or "partition" in s or "effaceable" in s or "format" in s:
        return "filesystem"
    if "seal" in s or "verify" in s or "snapshot" in s or "commit" in s:
        return "seal"
    return None


async def emit_job_log(
    job_id: str,
    stage: str,
    progress: int,
    message: str,
    status: Literal["running", "completed", "failed"] = "running",
    ecid: Optional[str] = None,
    mode: Optional[str] = None,
    verdict: Optional[Literal["passed", "failed"]] = None,
    attempt_log_file: Optional[str] = None,
    failure_reason: Optional[str] = None,
    tool_used: Optional[str] = None,
    diagnosis: Optional[dict[str, Any]] = None,
    stage_key: Optional[RestoreStageKey] = None,
    checkpoint_id: Optional[str] = None,
    checkpoint_name: Optional[str] = None,
    checkpoint_hardware: Optional[str] = None,
    transition_state: Optional[str] = None,
    attestation_level: Optional[str] = None,
    sleep_assertion_active: Optional[bool] = None,
    post_restore_verification: Optional[dict[str, Any]] = None,
    ai_board_analysis: Optional[dict[str, Any]] = None,
) -> None:
    resolved_stage_key = stage_key if stage_key is not None else infer_restore_stage_key(stage, message)
    started_at: Optional[str] = None
    active_job = state.get("active_job")
    if active_job and active_job.get("jobId") == job_id:
        started_at = active_job.setdefault("startedAt", utc_now_iso())

    sleep_active = _is_sleep_assertion_active() if sleep_assertion_active is None else bool(sleep_assertion_active)
    payload: dict[str, Any] = {
        "type": "job_log",
        "jobId": job_id,
        "ecid": ecid,
        "mode": mode,
        "stage": stage,
        "stageKey": resolved_stage_key,
        "startedAt": started_at,
        "progressPercent": progress,
        "message": message,
        "status": status,
        "sleepAssertionActive": sleep_active,
        "timestamp": utc_now_iso(),
    }
    if verdict is not None:
        payload["verdict"] = verdict
    if attempt_log_file is not None:
        payload["attemptLogFile"] = attempt_log_file
    if failure_reason is not None:
        payload["failureReason"] = failure_reason
    if tool_used is not None:
        payload["toolUsed"] = tool_used
    if diagnosis is not None:
        payload["diagnosis"] = diagnosis
    if post_restore_verification is not None:
        payload["postRestoreVerification"] = post_restore_verification
    if ai_board_analysis is not None:
        payload["aiBoardAnalysis"] = ai_board_analysis
    if checkpoint_id is not None:
        payload["checkpointId"] = checkpoint_id
    if checkpoint_name is not None:
        payload["checkpointName"] = checkpoint_name
    if checkpoint_hardware is not None:
        payload["checkpointHardware"] = checkpoint_hardware
    if transition_state is not None:
        payload["transitionState"] = transition_state
    if attestation_level is not None:
        payload["attestationLevel"] = attestation_level

    if active_job and active_job.get("jobId") == job_id:
        active_job["stage"] = stage
        active_job["stageKey"] = resolved_stage_key
        active_job["startedAt"] = started_at
        active_job["progressPercent"] = progress
        active_job["status"] = status
        active_job["sleepAssertionActive"] = sleep_active
        if verdict is not None:
            active_job["verdict"] = verdict
        if attempt_log_file is not None:
            active_job["attemptLogFile"] = attempt_log_file
        if failure_reason is not None:
            active_job["failureReason"] = failure_reason
        if tool_used is not None:
            active_job["toolUsed"] = tool_used
        if diagnosis is not None:
            active_job["diagnosis"] = diagnosis
        if post_restore_verification is not None:
            active_job["postRestoreVerification"] = post_restore_verification
        if ai_board_analysis is not None:
            active_job["aiBoardAnalysis"] = ai_board_analysis
        if checkpoint_id is not None:
            active_job["checkpointId"] = checkpoint_id
        if checkpoint_name is not None:
            active_job["checkpointName"] = checkpoint_name
        if checkpoint_hardware is not None:
            active_job["checkpointHardware"] = checkpoint_hardware
        if transition_state is not None:
            active_job["transitionState"] = transition_state
        if attestation_level is not None:
            active_job["attestationLevel"] = attestation_level
        logs_buf = state["active_job"].setdefault("logs", [])
        logs_buf.append(f"[{payload['timestamp']}] {message}")
        # Cap in-memory job log ring buffer so job_snapshot never balloons WKWebView memory
        if len(logs_buf) > 350:
            del logs_buf[:-350]
    await hub.broadcast("logs", payload)



async def emit_serial_frame(source: str, line: str, log_handle: Any = None) -> None:
    ts = utc_now_iso()
    severity, tags = classify_serial_line(line)
    buf = state.setdefault("serial_recent_lines", [])
    buf.append(f"[{ts}] [{source}] {line}")
    if len(buf) > 400:
        del buf[:-400]
    if log_handle is not None:
        try:
            log_handle.write(f"[{ts}] [{source}] {line}\n")
            log_handle.flush()
        except Exception:
            pass
    await hub.broadcast(
        "serial",
        {
            "type": "serial_frame",
            "id": str(uuid.uuid4())[:10],
            "timestamp": ts,
            "source": source,
            "line": line,
            "severity": severity,
            "matchedTags": tags,
            "activeLogFile": state.get("serial_log_file"),
        },
    )


_last_auto_pull_ts: dict[str, float] = {}
_auto_ensure_inflight: set[str] = set()


async def _update_firmware_auto_state(**kwargs: Any) -> dict[str, Any]:
    fa = state["firmware_auto"]
    for k, v in kwargs.items():
        fa[k] = v
    fa["lastCheckedAt"] = utc_now_iso()
    snapshot = dict(fa)
    await hub.broadcast("telemetry", {"type": "firmware_auto_update", "firmwareAuto": snapshot})
    return snapshot


def _find_active_download_for_kind(fw_kind: Optional[str], filename: Optional[str] = None) -> Optional[dict[str, Any]]:
    active_downloads: dict[str, dict[str, Any]] = state.get("active_downloads", {})
    for info in active_downloads.values():
        if info.get("status") != "running":
            continue
        if filename and info.get("filename") == filename:
            return info
        if fw_kind and info.get("firmwareKind") == fw_kind:
            return info
    return None


def _compare_version_tuples(ver_a: str, ver_b: str) -> int:
    def _to_tuple(v: str) -> tuple[int, ...]:
        nums = [int(x) for x in re.findall(r"\d+", str(v or "0"))[:4]]
        while len(nums) < 4:
            nums.append(0)
        return tuple(nums)

    ta, tb = _to_tuple(ver_a), _to_tuple(ver_b)
    return 1 if ta > tb else (-1 if ta < tb else 0)


def _enrich_device_with_firmware_match(dev: dict[str, Any], cached_files: list[dict[str, Any]]) -> dict[str, Any]:
    dev["chipId"] = normalize_chip_id(dev.get("chipId")) or dev.get("chipId", "")
    dev["boardId"] = normalize_board_id(dev.get("boardId")) or dev.get("boardId", "")

    board_info = lookup_apple_board(dev.get("chipId"), dev.get("boardId"))
    if board_info:
        dev["boardConfig"] = board_info["boardConfig"]
        dev["boardModelLabel"] = board_info["modelName"]
        dev["boardDfuPortHint"] = board_info["dfuPortHint"]
    else:
        dev.setdefault("boardConfig", None)
        dev.setdefault("boardModelLabel", None)

    hw = classify_apple_device_hardware(
        dev.get("chipId"),
        dev.get("productType"),
        dev.get("modelName"),
    )
    dev["architecture"] = hw["architecture"]
    dev["chipFamily"] = hw["chipFamily"]
    dev["requiredFirmwareKind"] = hw["requiredFirmwareKind"]
    dev["fallbackApiIdentifier"] = board_info["productType"] if board_info else hw["fallbackApiIdentifier"]

    # Improve generic DFU names using exact (ChipID, BoardID) catalog first, then CPID fallback
    generic_names = {
        "Apple Target (DFU)",
        "Apple Mobile Device (DFU Mode)",
        "Apple Silicon / T2 Target",
        "Apple T2 Mac (iBridgeOS DFU)",
        "Unknown",
        "",
    }
    cur_model = str(dev.get("modelName") or "")
    is_generic_model = (
        cur_model in generic_names
        or cur_model.lower().startswith("apple mobile device")
        or cur_model.lower().endswith("mac (dfu)")
    )
    cur_ptype = str(dev.get("productType") or "")
    is_generic_ptype = cur_ptype in ("Unknown", "Apple Silicon / T2 Target", "")

    if board_info:
        if is_generic_model or is_generic_ptype:
            dev["modelName"] = board_info["modelName"]
            dev["productType"] = board_info["productType"]
    else:
        if is_generic_model:
            if hw["architecture"] == "ibridge_t2":
                dev["modelName"] = "Apple T2 Mac (iBridgeOS DFU)"
            elif hw["architecture"] == "apple_silicon":
                dev["modelName"] = f"{hw['chipFamily']} Mac (DFU)"
        if is_generic_ptype:
            dev["productType"] = hw["fallbackApiIdentifier"]

    best_ipsw = select_best_ipsw_for_device(cached_files, dev)
    dev["recommendedIpsw"] = best_ipsw["filename"] if best_ipsw else None
    dev["recommendedIpswVersion"] = best_ipsw.get("version") if best_ipsw else None
    dev["recommendedIpswBuild"] = best_ipsw.get("buildId") if best_ipsw else None
    dev["recommendedIpswKind"] = best_ipsw.get("firmwareKind") if best_ipsw else hw["requiredFirmwareKind"]
    dev["workflowProfile"] = build_device_workflow_profile(dev)
    return dev


async def _auto_ensure_firmware_for_device(
    dev: dict[str, Any],
    *,
    immediate: bool = False,
    allow_remote_download: bool = True,
) -> dict[str, Any]:
    """
    Fully autonomous firmware pipeline for any connected or post-DFU target:
    1. Detect architecture/CPU & check local ./ipsw_cache.
    2. If missing locally, automatically scan Finder & Apple Configurator folders and link into cache.
    3. Query signed Apple servers for the latest authentic signed IPSW.
    4. If missing locally (or a newer signed Apple build exists & autoUpdateFirmware is enabled),
       automatically start downloading from Apple CDN in the background without prompting the user.
    """
    settings = load_settings()
    fw_kind = str(dev.get("requiredFirmwareKind") or "universal_mac")
    ecid = str(dev.get("ecid") or "")
    ptype = str(dev.get("productType") or dev.get("fallbackApiIdentifier") or "MacBookAir10,1")
    if ptype in ("Unknown", "Apple Silicon / T2 Target", ""):
        ptype = str(dev.get("fallbackApiIdentifier") or ("iBridge2,1" if fw_kind == "ibridge" else "MacBookAir10,1"))
    chip_family = str(dev.get("chipFamily") or fw_kind)
    dedup_key = f"{ecid}:{fw_kind}"

    if dedup_key in _auto_ensure_inflight:
        return dict(state["firmware_auto"])

    now_mono = time.monotonic()
    cooldown = 5.0 if immediate else 45.0
    if not immediate and (now_mono - _last_auto_pull_ts.get(dedup_key, 0.0)) < cooldown:
        return dict(state["firmware_auto"])
    _last_auto_pull_ts[dedup_key] = now_mono

    _auto_ensure_inflight.add(dedup_key)
    try:
        # Check if a download for this firmwareKind is already running
        running_dl = _find_active_download_for_kind(fw_kind)
        if running_dl:
            return await _update_firmware_auto_state(
                phase="downloading",
                message=f"Background download in progress for {chip_family}: {running_dl['filename']} ({running_dl.get('progressPercent', 0)}%).",
                targetEcid=ecid,
                targetIdentifier=ptype,
                targetChipFamily=chip_family,
                firmwareKind=fw_kind,
                selectedFilename=running_dl.get("filename"),
                activeDownloadJobId=running_dl.get("jobId"),
                downloadProgress=int(running_dl.get("progressPercent", 0)),
            )

        cached = load_ipsw_cache_list(force=immediate)
        best = select_best_ipsw_for_device(cached, dev)

        # Step 1: Scan local MacBook folders (Downloads, Desktop, Apple Configurator, Finder, custom folders)
        # and auto-link the newest matching firmwareKind IPSW if cache is empty OR if a newer local build exists.
        if settings.get("autoPullSystemIpsw", True) and not state["demo_mode"]:
            await _update_firmware_auto_state(
                phase="scanning_local",
                message=f"Scanning MacBook folders (Downloads, Desktop, Apple Configurator, custom) for {chip_family} ({fw_kind})...",
                targetEcid=ecid,
                targetIdentifier=ptype,
                targetChipFamily=chip_family,
                firmwareKind=fw_kind,
                selectedFilename=best["filename"] if best else None,
                activeDownloadJobId=None,
                downloadProgress=0,
            )
            loop = asyncio.get_running_loop()
            sys_scan = await loop.run_in_executor(None, scan_macos_system_ipsws, True)
            sys_matches = [
                m
                for m in match_ipsw_for_identifier(sys_scan.get("discovered", []), ptype, firmware_kind=fw_kind)
                if m.get("firmwareKind") == fw_kind
            ]
            if sys_matches:
                newest_local = sys_matches[0]
                is_newer_local = (
                    best is None
                    or _compare_version_tuples(newest_local.get("version", ""), best.get("version", "")) > 0
                )
                if is_newer_local:
                    await loop.run_in_executor(
                        None,
                        pull_system_ipsw_files,
                        [newest_local["sourcePath"]],
                        "link",
                        False,
                        sys_scan,
                    )
                    cached = load_ipsw_cache_list(force=True)
                    best = select_best_ipsw_for_device(cached, dev)
                    if best:
                        _enrich_device_with_firmware_match(dev, cached)

        # Step 2: Query signed Apple servers (cached with TTL) to check latest authentic signed build
        await _update_firmware_auto_state(
            phase="checking_apple",
            message=f"Checking signed Apple servers for latest {chip_family} firmware ({ptype})...",
            targetEcid=ecid,
            targetIdentifier=ptype,
            targetChipFamily=chip_family,
            firmwareKind=fw_kind,
            selectedFilename=best["filename"] if best else None,
            activeDownloadJobId=None,
            downloadProgress=0,
        )
        api_id = "iBridge2,14" if fw_kind == "ibridge" and not ptype.startswith("iBridge") else ptype
        remote_latest, remote_err = await fetch_apple_latest_firmware(
            api_id,
            firmware_kind=fw_kind,
            force_refresh=immediate,
        )

        update_available = False
        if remote_latest:
            if not best:
                update_available = True
            else:
                same_build = (best.get("buildId") or "").strip().lower() == (remote_latest.get("buildId") or "").strip().lower()
                newer_ver = _compare_version_tuples(remote_latest.get("version", ""), best.get("version", "")) > 0
                update_available = (not same_build) and (newer_ver or best.get("buildId") in ("Unknown", ""))

        should_download = (
            allow_remote_download
            and not state["demo_mode"]
            and remote_latest is not None
            and (
                (not best and settings.get("autoDownloadMissingIpsw", True))
                or (best is not None and update_available and settings.get("autoUpdateFirmware", True))
            )
        )

        if should_download and remote_latest is not None:
            job_id, filename = start_ipsw_download_task(
                identifier=remote_latest["identifier"],
                url=remote_latest["url"],
                version=remote_latest["version"],
                build_id=remote_latest["buildId"],
                sha1_expected=remote_latest.get("sha1"),
                sha256_expected=remote_latest.get("sha256"),
                purge_old_builds=True,
                firmware_kind_hint=fw_kind,
                background=True,
            )
            reason_prefix = (
                f"Newer signed Apple build v{remote_latest['version']} ({remote_latest['buildId']}) found."
                if best
                else f"No local {fw_kind} IPSW found."
            )
            return await _update_firmware_auto_state(
                phase="downloading",
                message=f"{reason_prefix} Auto-downloading {filename} from Apple CDN in background...",
                targetEcid=ecid,
                targetIdentifier=ptype,
                targetChipFamily=chip_family,
                firmwareKind=fw_kind,
                selectedFilename=best["filename"] if best else filename,
                activeDownloadJobId=job_id,
                downloadProgress=2,
                remoteLatest=remote_latest,
                updateAvailable=True,
            )

        if best:
            msg = (
                f"Auto-selected {best['filename']} (v{best.get('version', '?')} · {best.get('buildId', '?')}) for {chip_family}."
                if not update_available
                else f"Using cached {best['filename']} (Apple signed v{remote_latest['version']} available)."
            )
            return await _update_firmware_auto_state(
                phase="ready",
                message=msg,
                targetEcid=ecid,
                targetIdentifier=ptype,
                targetChipFamily=chip_family,
                firmwareKind=fw_kind,
                selectedFilename=best["filename"],
                activeDownloadJobId=None,
                downloadProgress=100,
                remoteLatest=remote_latest,
                updateAvailable=update_available,
            )

        return await _update_firmware_auto_state(
            phase="error" if remote_err else "idle",
            message=remote_err or f"No local or signed Apple firmware resolved yet for {ptype}.",
            targetEcid=ecid,
            targetIdentifier=ptype,
            targetChipFamily=chip_family,
            firmwareKind=fw_kind,
            selectedFilename=None,
            activeDownloadJobId=None,
            downloadProgress=0,
            remoteLatest=remote_latest,
            updateAvailable=update_available,
        )
    finally:
        _auto_ensure_inflight.discard(dedup_key)


async def _maybe_background_pull_for_device(dev: dict[str, Any]) -> None:
    """Trigger autonomous local-search + signed Apple server sync whenever a device connects."""
    fw_kind = str(dev.get("requiredFirmwareKind") or "universal_mac")
    ecid = str(dev.get("ecid") or "")
    dedup_key = f"{ecid}:{fw_kind}"
    if dedup_key in _auto_ensure_inflight:
        return
    now_mono = time.monotonic()
    if now_mono - _last_auto_pull_ts.get(dedup_key, 0.0) < 45.0:
        return
    asyncio.create_task(_auto_ensure_firmware_for_device(dict(dev), immediate=False))


async def get_current_devices(force: bool = False) -> list[dict[str, Any]]:
    cached_files = await asyncio.to_thread(load_ipsw_cache_list)
    if state["demo_mode"]:
        now = utc_now_iso()
        enriched: list[dict[str, Any]] = []
        for dev in state["demo_devices"]:
            copy_dev = dict(dev)
            copy_dev["lastSyncedAt"] = now
            rec = await device_db.upsert_seen_device(
                ecid=copy_dev["ecid"],
                product_type=copy_dev["productType"],
                model_name=copy_dev["modelName"],
                chip_id=copy_dev["chipId"],
                board_id=copy_dev["boardId"],
                udid=copy_dev["udid"],
                live_serial=copy_dev["serialNumber"] if copy_dev["serialSource"] == "live" else None,
            )
            if rec.get("serialNumber"):
                copy_dev["serialNumber"] = rec["serialNumber"]
                if copy_dev["mode"] == "DFU":
                    copy_dev["serialSource"] = "cached"
            copy_dev["repairNotes"] = rec.get("repairNotes", "")
            copy_dev["history"] = rec.get("history", [])
            copy_dev["historyCount"] = len(copy_dev["history"])
            copy_dev["sessionCount"] = rec.get("sessionCount", 0)
            copy_dev["passedCount"] = rec.get("passedCount", 0)
            copy_dev["failedCount"] = rec.get("failedCount", 0)
            copy_dev["lastSessionStatus"] = rec.get("lastSessionStatus", "idle")
            copy_dev["activeSessionLogFile"] = rec.get("activeSessionLogFile", "")
            copy_dev["sessionLogFiles"] = rec.get("sessionLogFiles", [])
            _enrich_device_with_firmware_match(copy_dev, cached_files)
            enriched.append(copy_dev)
        state["devices"] = enriched
        return enriched

    devices = await poll_native_devices(device_db, force=force)
    active_job = state.get("active_job")
    is_flashing = bool(
        active_job
        and active_job.get("status") == "running"
        and active_job.get("mode") in ("revive", "restore")
    )
    for dev in devices:
        if not is_flashing:
            dev["transitioning"] = False
            dev["transitionState"] = None
        _enrich_device_with_firmware_match(dev, cached_files)
        if not is_flashing:
            await _maybe_background_pull_for_device(dev)
    state["devices"] = devices
    return devices


async def telemetry_poller_loop() -> None:
    while True:
        try:
            devices = await get_current_devices()
            await hub.broadcast(
                "telemetry",
                {
                    "type": "telemetry_snapshot",
                    "timestamp": utc_now_iso(),
                    "demoMode": state["demo_mode"],
                    "devices": devices,
                    "firmwareAuto": dict(state["firmware_auto"]),
                    "serialActive": state["serial_active"],
                    "serialPort": state["serial_port"],
                    "serialLogFile": state["serial_log_file"],
                },
            )
        except Exception:
            pass
        await asyncio.sleep(1.5)


async def auto_pull_on_startup() -> None:
    try:
        settings = load_settings()
        if settings.get("autoPullSystemIpsw", True):
            loop = asyncio.get_running_loop()
            await loop.run_in_executor(None, pull_system_ipsw_files, None, "link", True)
        # Warm signed Apple catalog metadata for both UniversalMac and T2 iBridgeOS in background
        if not state["demo_mode"]:
            await asyncio.gather(
                fetch_apple_latest_firmware("MacBookAir10,1", firmware_kind="universal_mac"),
                fetch_apple_latest_firmware("iBridge2,14", firmware_kind="ibridge"),
                return_exceptions=True,
            )
    except Exception:
        pass


# Startup and shutdown lifecycle is managed via the FastAPI lifespan context manager above.


# ------------------------------------------------------------------------------
# Health & Settings Endpoints
# ------------------------------------------------------------------------------
@app.get("/api/health")
async def health() -> dict[str, Any]:
    tools = {
        "macvdmtool": bool(resolve_tool_binary("macvdmtool")),
        "cfgutil": bool(resolve_tool_binary("cfgutil")),
        "idevicerestore": bool(resolve_tool_binary("idevicerestore")),
        "irecovery": bool(resolve_tool_binary("irecovery")),
        "ideviceinfo": bool(resolve_tool_binary("ideviceinfo")),
        "idevicesyslog": bool(resolve_tool_binary("idevicesyslog")),
        "pyserial": serial is not None,
    }
    active_job = state.get("active_job")
    active_flash_job = bool(
        active_job
        and active_job.get("status") == "running"
        and active_job.get("mode") in ("revive", "restore")
    )
    return {
        "status": "ok",
        "version": APP_VERSION,
        "pid": os.getpid(),
        "activeFlashJob": active_flash_job,
        "hostName": platform.node() or "Local Mac Host",
        "platform": platform.system(),
        "osRelease": platform.mac_ver()[0] if IS_MACOS else platform.release(),
        "arch": platform.machine(),
        "hostIsAppleSilicon": bool(HOST_IS_APPLE_SILICON),
        "demoMode": state["demo_mode"],
        "tools": tools,
        "paths": {
            "ipswCache": str(IPSW_CACHE_DIR),
            "deviceDb": str(DEVICE_DB_FILE),
            "ecidSessions": str(ECID_SESSIONS_DIR),
            "serialLogs": str(SERIAL_LOGS_DIR),
        },
        "settings": load_settings(),
        "serialActive": state["serial_active"],
        "serialPort": state["serial_port"],
        "sleepAssertionActive": _is_sleep_assertion_active(),
        "timestamp": utc_now_iso(),
    }


_tool_install_state: dict[str, Any] = {
    "running": False,
    "finished": False,
    "ok": None,
    "step": "Idle",
    "logs": [],
    "startedAt": None,
    "finishedAt": None,
}

ALLOWED_UPDATE_HOSTS = {
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
}


class DmgDownloadRequest(BaseModel):
    url: str = Field(..., min_length=12, max_length=1024)
    openInstaller: bool = True
    sha256: Optional[str] = Field(default=None, max_length=128)


def _current_tools_map() -> dict[str, bool]:
    return {
        "macvdmtool": bool(resolve_tool_binary("macvdmtool")),
        "cfgutil": bool(resolve_tool_binary("cfgutil")),
        "idevicerestore": bool(resolve_tool_binary("idevicerestore")),
        "irecovery": bool(resolve_tool_binary("irecovery")),
        "ideviceinfo": bool(resolve_tool_binary("ideviceinfo")),
        "idevicesyslog": bool(resolve_tool_binary("idevicesyslog")),
        "pyserial": serial is not None,
    }


async def _run_in_app_tool_installer() -> None:
    _tool_install_state.update(
        {
            "running": True,
            "finished": False,
            "ok": None,
            "step": "Installing & verifying macOS helper tools...",
            "logs": [f"[{utc_now_iso()}] Starting in-app helper tool setup..."],
            "startedAt": utc_now_iso(),
            "finishedAt": None,
        }
    )
    try:
        if not BOOTSTRAP_SCRIPT.is_file():
            _tool_install_state["logs"].append("Bootstrap helper script not found inside app bundle.")
            _tool_install_state["ok"] = False
            _tool_install_state["step"] = "Bootstrap script missing"
            return

        env = os.environ.copy()
        env["APPLEDFU_DATA_DIR"] = str(DATA_DIR)
        env["PATH"] = f"/opt/homebrew/bin:/usr/local/bin:{env.get('PATH', '/usr/bin:/bin')}"

        proc = await asyncio.create_subprocess_exec(
            "/bin/bash",
            str(BOOTSTRAP_SCRIPT),
            "--tools-only",
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
            env=env,
        )
        assert proc.stdout is not None
        while True:
            raw = await proc.stdout.readline()
            if not raw:
                break
            line = raw.decode("utf-8", errors="replace").strip()
            if line:
                _tool_install_state["step"] = line
                _tool_install_state["logs"].append(line)
                if len(_tool_install_state["logs"]) > 200:
                    del _tool_install_state["logs"][:-200]
        rc = await proc.wait()
        _tool_install_state["ok"] = rc == 0
        _tool_install_state["step"] = (
            "All helper tools verified inside app." if rc == 0 else f"Installer finished with exit code {rc}."
        )
    except Exception as exc:
        _tool_install_state["ok"] = False
        _tool_install_state["step"] = f"Installer error: {exc}"
        _tool_install_state["logs"].append(f"ERROR: {exc}")
    finally:
        _tool_install_state["running"] = False
        _tool_install_state["finished"] = True
        _tool_install_state["finishedAt"] = utc_now_iso()


@app.get("/api/runtime/install-status")
async def get_runtime_install_status() -> dict[str, Any]:
    return {
        **_tool_install_state,
        "tools": _current_tools_map(),
        "dataDir": str(DATA_DIR),
    }


@app.post("/api/runtime/install-tools")
async def trigger_runtime_install_tools() -> dict[str, Any]:
    if not _tool_install_state["running"]:
        asyncio.create_task(_run_in_app_tool_installer())
    return {
        "ok": True,
        "running": True,
        "step": _tool_install_state["step"],
        "tools": _current_tools_map(),
    }


def _validate_update_dmg_url(url: str, *, is_initial: bool = False) -> str:
    parsed = urlparse(url.strip())
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or host not in ALLOWED_UPDATE_HOSTS:
        raise HTTPException(status_code=400, detail="Only HTTPS GitHub release download URLs are permitted.")
    allow_custom_repo = os.environ.get("APPLEDFU_ALLOW_CUSTOM_UPDATE_REPO", "").strip() == "1"
    if is_initial and not allow_custom_repo:
        if host != "github.com" or not parsed.path.lower().startswith("/mpabutt2014/dfu-work-bench/releases/download/"):
            raise HTTPException(
                status_code=400,
                detail="Only official mpabutt2014/DFU-Work-bench GitHub release download URLs are permitted.",
            )
    return url.strip()


@app.post("/api/updates/download-dmg")
async def download_github_dmg_in_app(req: DmgDownloadRequest) -> dict[str, Any]:
    initial_url = _validate_update_dmg_url(req.url, is_initial=True)
    parsed = urlparse(initial_url)
    raw_name = Path(parsed.path).name
    if not raw_name.lower().endswith(".dmg") or not SAFE_FILENAME_RE.match(raw_name):
        raw_name = f"AppleDFU-Workbench-update-{int(time.time())}.dmg"

    # Store downloaded app updates inside Application Support (zero macOS Downloads TCC popups)
    UPDATES_DIR.mkdir(parents=True, exist_ok=True)
    target_path = (UPDATES_DIR / raw_name).resolve()
    try:
        target_path.relative_to(UPDATES_DIR.resolve())
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid download filename.")

    timeout = aiohttp.ClientTimeout(total=600)
    tmp_path = target_path.with_suffix(".dmg.part")
    sha256_hasher = hashlib.sha256()
    total_bytes = 0
    try:
        async with aiohttp.ClientSession(timeout=timeout) as session:
            current_url = initial_url
            resp: Optional[aiohttp.ClientResponse] = None
            for _ in range(6):
                candidate_resp = await session.get(current_url, allow_redirects=False)
                if candidate_resp.status in (301, 302, 303, 307, 308):
                    loc = candidate_resp.headers.get("Location")
                    await candidate_resp.release()
                    if not loc:
                        raise HTTPException(status_code=502, detail="GitHub redirect missing Location header.")
                    next_url = urljoin(current_url, loc)
                    current_url = _validate_update_dmg_url(next_url, is_initial=False)
                    continue
                resp = candidate_resp
                break
            if resp is None:
                raise HTTPException(status_code=502, detail="Exceeded maximum redirect hops during DMG download.")
            async with resp:
                if resp.status >= 400:
                    raise HTTPException(status_code=502, detail=f"GitHub download returned HTTP {resp.status}.")
                with tmp_path.open("wb") as fh:
                    async for chunk in resp.content.iter_chunked(1024 * 256):
                        if chunk:
                            fh.write(chunk)
                            sha256_hasher.update(chunk)
                            total_bytes += len(chunk)

        computed_sha256 = sha256_hasher.hexdigest().lower()
        if req.sha256 and req.sha256.strip():
            expected_sha = req.sha256.strip().lower()
            if not hmac.compare_digest(computed_sha256, expected_sha):
                tmp_path.unlink(missing_ok=True)
                raise HTTPException(
                    status_code=400,
                    detail=f"DMG SHA-256 verification failed: expected {expected_sha}, got {computed_sha256}.",
                )
        tmp_path.replace(target_path)
    except HTTPException:
        tmp_path.unlink(missing_ok=True)
        raise
    except Exception as exc:
        tmp_path.unlink(missing_ok=True)
        raise HTTPException(status_code=502, detail=f"Failed to download update inside app: {exc}")

    # Best-effort codesign verification (report status; unsigned official release DMGs remain allowed)
    code_signed = False
    code_sign_detail = "Not checked (non-macOS host)"
    if IS_MACOS:
        rc_cs, out_cs, err_cs = await run_cmd(["/usr/bin/codesign", "--verify", "--deep", "--strict", str(target_path)], timeout=15.0)
        code_signed = rc_cs == 0
        code_sign_detail = (out_cs or err_cs or ("Valid Apple code signature" if code_signed else "Unsigned DMG")).strip()

    opened = False
    if req.openInstaller and IS_MACOS:
        try:
            subprocess.Popen(["open", str(target_path)])
            opened = True
        except Exception:
            opened = False

    return {
        "ok": True,
        "filename": target_path.name,
        "savedPath": str(target_path),
        "sizeBytes": total_bytes,
        "sha256": computed_sha256,
        "codeSigned": code_signed,
        "codeSignDetail": code_sign_detail,
        "opened": opened,
    }


# ------------------------------------------------------------------------------
# Consolidated One-Time macOS Permission Diagnostics & Permanent Authorization
# ------------------------------------------------------------------------------
SETTINGS_PANE_URLS: dict[str, str] = {
    "full_disk_access": "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
    "usb_accessories": "x-apple.systempreferences:com.apple.preference.security?Privacy",
    "privacy_root": "x-apple.systempreferences:com.apple.preference.security?Privacy",
}


class OpenSettingsRequest(BaseModel):
    pane: Literal["full_disk_access", "usb_accessories", "privacy_root"] = "full_disk_access"


def _check_full_disk_access() -> tuple[bool, str]:
    """
    100% silent, non-prompting macOS Full Disk Access check.
    Reads the system-wide TCC database file in read-only mode (/Library/Application Support/com.apple.TCC/TCC.db).
    Unlike ~/Downloads or Apple Configurator containers, this probe NEVER pops up an interactive macOS
    permission dialog — it silently succeeds if Full Disk Access is enabled, or raises PermissionError otherwise.
    """
    if not IS_MACOS:
        return True, "Simulated Lab mode (Full Disk Access applies to macOS hosts)."
    silent_fda_probes = [
        Path("/Library/Application Support/com.apple.TCC/TCC.db"),
        HOME_DIR / "Library/Safari/CloudTabs.db",
    ]
    for probe in silent_fda_probes:
        try:
            with probe.open("rb"):
                return (
                    True,
                    "Full Disk Access active — Apple Configurator, Finder, and Downloads firmware caches scan silently without popups.",
                )
        except PermissionError:
            return (
                False,
                "Optional: Enable Full Disk Access once in System Settings if you also want to auto-pull IPSWs from Apple Configurator or Downloads without macOS folder popups. (The app already auto-downloads signed Apple IPSWs silently without this.)",
            )
        except FileNotFoundError:
            continue
        except OSError:
            continue
    return (
        False,
        "Optional: Enable Full Disk Access once in System Settings to scan Apple Configurator and Downloads caches silently.",
    )


async def _check_vdm_permanent_auth() -> tuple[str, str]:
    if not IS_MACOS:
        return "granted", "Simulated Lab mode (AppleHPM USB-C VDM runs on Apple Silicon macOS)."
    if platform.machine().lower() != "arm64":
        return "not_applicable", "Intel Host Mac detected — AppleHPM USB-C VDM is Apple Silicon only (use keyboard DFU sequence)."

    src_bin = resolve_tool_binary("macvdmtool")
    if not src_bin and not PRIVILEGED_MACVDM_BIN.is_file():
        return "missing_tool", "macvdmtool is not built yet — Grant All Permissions will compile and permanently authorize it automatically."

    if PRIVILEGED_MACVDM_BIN.is_file() and SUDOERS_RULE_PATH.exists():
        try:
            st = PRIVILEGED_MACVDM_BIN.stat()
            if st.st_uid == 0 and (st.st_mode & 0o022) == 0:
                rc, _, _ = await run_cmd(
                    ["/usr/bin/sudo", "-n", "-l", str(PRIVILEGED_MACVDM_BIN), "dfu"],
                    timeout=3.0,
                )
                if rc == 0:
                    return (
                        "granted",
                        "Permanent passwordless authorization active for DFU, Reboot, and Serial VDM signals (zero future password prompts).",
                    )
        except OSError:
            pass

    return (
        "needs_approval",
        "One-time Mac administrator authorization required so DFU, Reboot, and Serial USB-C signals run silently forever without re-prompting.",
    )


async def diagnose_all_permissions() -> dict[str, Any]:
    tools_map = _current_tools_map()
    items: list[dict[str, Any]] = []

    # 1. Permanent USB-C DFU / VDM / Reboot Root Authorization
    vdm_status, vdm_detail = await _check_vdm_permanent_auth()
    items.append(
        {
            "id": "vdm_root_auth",
            "title": "USB-C DFU, Reboot & Serial Signal Authorization",
            "scope": "Enter DFU Mode, Restart Target, USB-C Serial Trigger (macvdmtool)",
            "required": IS_MACOS and platform.machine().lower() == "arm64",
            "status": vdm_status,
            "canAutoGrant": True,
            "settingsPane": None,
            "detail": vdm_detail,
        }
    )

    # 2. USB Bus, DFU & Recovery Mode Probing
    if IS_MACOS:
        rc_usb, _, err_usb = await run_cmd(["/usr/sbin/system_profiler", "SPUSBDataType", "-json"], timeout=4.0)
        has_dfu_tool = any(
            tools_map.get(k) for k in ("cfgutil", "irecovery", "idevicerestore", "ideviceinfo")
        )
        if rc_usb == 0 and has_dfu_tool:
            usb_status = "granted"
            usb_detail = "USB bus enumeration and Apple DFU/Recovery tools (cfgutil / irecovery / libimobiledevice) are ready."
        elif rc_usb != 0:
            usb_status = "needs_approval"
            usb_detail = f"USB bus query returned error ({err_usb.strip() or rc_usb}). Ensure USB accessories are allowed in macOS Privacy & Security."
        else:
            usb_status = "missing_tool"
            usb_detail = "Apple DFU/Recovery CLI tools (libirecovery / libimobiledevice) are missing — Grant All Permissions will install them inside the app."
    else:
        usb_status = "granted"
        usb_detail = "Simulated Lab mode active (USB bus & DFU/Recovery probes ready)."

    items.append(
        {
            "id": "usb_dfu_recovery",
            "title": "USB Bus, Recovery Mode & Firmware Restore Tools",
            "scope": "Live USB Detection, Info Puller, Enter Recovery, Revive & Restore",
            "required": True,
            "status": usb_status,
            "canAutoGrant": True,
            "settingsPane": "usb_accessories" if usb_status == "needs_approval" else None,
            "detail": usb_detail,
        }
    )

    # 3. USB-C Serial Debug Console (/dev/cu.* & pyserial)
    serial_ports = detect_serial_ports()
    if tools_map.get("pyserial"):
        serial_status = "granted"
        serial_detail = (
            f"pyserial ready; detected {len(serial_ports)} serial endpoint(s) ({', '.join(serial_ports[:2])})."
            if serial_ports
            else "pyserial ready; waiting for USB-C debug cable (/dev/cu.debug-console)."
        )
    else:
        serial_status = "missing_tool"
        serial_detail = "pyserial module missing from embedded runtime — will be verified automatically."

    items.append(
        {
            "id": "serial_uart",
            "title": "USB-C Serial UART Debug Console Access",
            "scope": "115200-baud UART Boot Logs & Serial Info Puller (/dev/cu.*)",
            "required": True,
            "status": serial_status,
            "canAutoGrant": True,
            "settingsPane": None,
            "detail": serial_detail,
        }
    )

    # 4. Local App Support Storage, IPSW Cache & In-App Updates (100% exempt from macOS Downloads/Desktop TCC popups)
    storage_ok = True
    storage_notes: list[str] = []
    try:
        for required_dir in (DATA_DIR, IPSW_CACHE_DIR, UPDATES_DIR):
            required_dir.mkdir(parents=True, exist_ok=True)
        probe_file = DATA_DIR / ".perm_probe"
        probe_file.write_text("ok", encoding="utf-8")
        probe_file.unlink(missing_ok=True)
        storage_notes.append("App Support, IPSW cache & in-app updates writable (zero macOS folder popups)")
    except OSError as exc:
        storage_ok = False
        storage_notes.append(f"App Support error: {exc}")

    items.append(
        {
            "id": "app_storage_downloads",
            "title": "App Storage, ECID Database & In-App Updates",
            "scope": "Persistent ECID Repair Logs, IPSW Cache & In-App .dmg Updates (Application Support)",
            "required": True,
            "status": "granted" if storage_ok else "needs_approval",
            "canAutoGrant": True,
            "settingsPane": None,
            "detail": " · ".join(storage_notes),
        }
    )

    # 5. Helper Binary Executability & Quarantine Clearance
    quarantined: list[str] = []
    if IS_MACOS and TOOLS_DIR.is_dir():
        for bin_path in TOOLS_DIR.iterdir():
            if not bin_path.is_file():
                continue
            rc_x, out_x, _ = await run_cmd(["/usr/bin/xattr", "-p", "com.apple.quarantine", str(bin_path)], timeout=2.0)
            if rc_x == 0 and out_x.strip():
                quarantined.append(bin_path.name)

    items.append(
        {
            "id": "helper_tools_quarantine",
            "title": "Helper Binary Execution & Gatekeeper Clearance",
            "scope": "Allows bundled DFU/USB/Serial binaries to run silently inside the app",
            "required": True,
            "status": "needs_approval" if quarantined else "granted",
            "canAutoGrant": True,
            "settingsPane": None,
            "detail": (
                f"Quarantine flag detected on: {', '.join(quarantined)}"
                if quarantined
                else "All bundled helper binaries are executable and cleared for silent launch."
            ),
        }
    )

    # 6. Full Disk Access (Apple Configurator / Finder IPSW Caches)
    fda_ok, fda_detail = _check_full_disk_access()
    items.append(
        {
            "id": "full_disk_access",
            "title": "Full Disk Access (Apple Configurator & Finder Firmware Caches)",
            "scope": "Auto-pulls cached IPSWs from Apple Configurator without re-downloading",
            "required": False,
            "status": "granted" if fda_ok else "needs_settings_toggle",
            "canAutoGrant": False,
            "settingsPane": "full_disk_access" if not fda_ok else None,
            "detail": fda_detail,
        }
    )

    required_ready = all(
        item["status"] in ("granted", "not_applicable") for item in items if item["required"]
    )
    all_ready = all(item["status"] in ("granted", "not_applicable") for item in items)

    return {
        "platform": platform.system(),
        "arch": platform.machine(),
        "isMacOS": IS_MACOS,
        "requiredReady": required_ready,
        "allReady": all_ready,
        "needsSetupGate": not required_ready,
        "permanentVdmActive": vdm_status in ("granted", "not_applicable"),
        "items": items,
        "timestamp": utc_now_iso(),
    }


@app.get("/api/permissions/diagnose")
async def api_diagnose_permissions() -> dict[str, Any]:
    return await diagnose_all_permissions()


@app.post("/api/permissions/open-settings")
async def api_open_macos_settings(req: OpenSettingsRequest) -> dict[str, Any]:
    url = SETTINGS_PANE_URLS.get(req.pane)
    if not url:
        raise HTTPException(status_code=400, detail="Unsupported System Settings pane.")
    if IS_MACOS:
        try:
            subprocess.Popen(["/usr/bin/open", url])
            return {"ok": True, "opened": True, "pane": req.pane}
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Could not open System Settings: {exc}")
    return {"ok": True, "opened": False, "pane": req.pane}


@app.post("/api/permissions/grant-all")
async def api_grant_all_permissions() -> dict[str, Any]:
    logs: list[str] = []

    if not IS_MACOS:
        report = await diagnose_all_permissions()
        return {
            "ok": True,
            "logs": ["Simulated Lab mode: all virtual hardware permissions are active."],
            "report": report,
        }

    # 1. Ensure embedded helper tools (libirecovery, libimobiledevice, macvdmtool, cfgutil) are present
    tools_now = _current_tools_map()
    needs_tools = (
        (platform.machine().lower() == "arm64" and not tools_now.get("macvdmtool") and not PRIVILEGED_MACVDM_BIN.is_file())
        or not (tools_now.get("irecovery") or tools_now.get("cfgutil"))
    )
    if needs_tools and BOOTSTRAP_SCRIPT.is_file():
        logs.append("Installing missing macOS USB/DFU helper tools inside app...")
        env = os.environ.copy()
        env["APPLEDFU_DATA_DIR"] = str(DATA_DIR)
        env["PATH"] = f"/opt/homebrew/bin:/usr/local/bin:{env.get('PATH', '/usr/bin:/bin')}"
        proc = await asyncio.create_subprocess_exec(
            "/bin/bash",
            str(BOOTSTRAP_SCRIPT),
            "--tools-only",
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
            env=env,
        )
        out_b, _ = await proc.communicate()
        for line in out_b.decode("utf-8", errors="replace").splitlines()[-8:]:
            if line.strip():
                logs.append(line.strip())

    # 2. Ensure app-private Application Support directories are initialized (zero TCC folder prompts)
    for app_dir in (DATA_DIR, IPSW_CACHE_DIR, UPDATES_DIR, SERIAL_LOGS_DIR):
        try:
            app_dir.mkdir(parents=True, exist_ok=True)
        except OSError:
            pass

    # 3. Single consolidated macOS Administrator Authorization to install root-owned macvdmtool +
    #    locked-down /etc/sudoers.d/appledfu-workbench rule + quarantine clearance (never prompts again)
    username = getpass.getuser()
    if not USERNAME_RE.match(username):
        raise HTTPException(status_code=400, detail="Unsupported macOS username format for sudoers rule.")

    macvdm_src = resolve_tool_binary("macvdmtool")
    if not macvdm_src and PRIVILEGED_MACVDM_BIN.is_file():
        macvdm_src = str(PRIVILEGED_MACVDM_BIN)

    vdm_status_now, _ = await _check_vdm_permanent_auth()
    needs_admin_setup = vdm_status_now != "granted"

    if needs_admin_setup:
        setup_lines = [
            "#!/bin/bash",
            "set -euo pipefail",
        ]
        if TOOLS_DIR.is_dir():
            setup_lines.append(f"/usr/bin/xattr -dr com.apple.quarantine {shlex.quote(str(TOOLS_DIR))} 2>/dev/null || true")
            setup_lines.append(f"/bin/chmod -R a+rX {shlex.quote(str(TOOLS_DIR))} 2>/dev/null || true")

        if macvdm_src and Path(macvdm_src).is_file():
            safe_src = str(Path(macvdm_src).resolve())
            setup_lines.extend(
                [
                    f"/bin/mkdir -p {shlex.quote(str(PRIVILEGED_MACVDM_DIR))}",
                    f"/bin/cp -f {shlex.quote(safe_src)} {shlex.quote(str(PRIVILEGED_MACVDM_BIN))}",
                    f"/usr/sbin/chown root:wheel {shlex.quote(str(PRIVILEGED_MACVDM_BIN))}",
                    f"/bin/chmod 0755 {shlex.quote(str(PRIVILEGED_MACVDM_BIN))}",
                    f"/usr/bin/xattr -d com.apple.quarantine {shlex.quote(str(PRIVILEGED_MACVDM_BIN))} 2>/dev/null || true",
                    f"cat <<'EOF' > {shlex.quote(str(SUDOERS_RULE_PATH))}.tmp",
                    (
                        f"{username} ALL=(root) NOPASSWD: "
                        f"{PRIVILEGED_MACVDM_BIN} dfu, "
                        f"{PRIVILEGED_MACVDM_BIN} reboot, "
                        f"{PRIVILEGED_MACVDM_BIN} serial, "
                        f"{PRIVILEGED_MACVDM_BIN} reboot serial"
                    ),
                    "EOF",
                    f"/usr/sbin/visudo -cf {shlex.quote(str(SUDOERS_RULE_PATH))}.tmp",
                    f"/usr/sbin/chown root:wheel {shlex.quote(str(SUDOERS_RULE_PATH))}.tmp",
                    f"/bin/chmod 0440 {shlex.quote(str(SUDOERS_RULE_PATH))}.tmp",
                    f"/bin/mv -f {shlex.quote(str(SUDOERS_RULE_PATH))}.tmp {shlex.quote(str(SUDOERS_RULE_PATH))}",
                ]
            )

        tmp_script_path: Optional[Path] = None
        try:
            with tempfile.NamedTemporaryFile("w", prefix="appledfu_perm_", suffix=".sh", delete=False) as tf:
                tf.write("\n".join(setup_lines) + "\n")
                tmp_script_path = Path(tf.name)
            os.chmod(tmp_script_path, 0o700)

            applescript = (
                "on run argv\n"
                '  do shell script "/bin/bash " & (quoted form of item 1 of argv) with administrator privileges\n'
                "end run"
            )
            logs.append("Requesting single one-time macOS administrator authorization...")
            rc, out, err = await run_cmd(
                ["/usr/bin/osascript", "-e", applescript, "--", str(tmp_script_path)],
                timeout=90.0,
            )
            if rc != 0:
                reason = (err or out).strip() or f"Authorization exited with code {rc}."
                logs.append(f"Authorization cancelled or failed: {reason}")
                report = await diagnose_all_permissions()
                return {"ok": False, "error": reason, "logs": logs, "report": report}
            logs.append("Permanent least-privilege DFU/Reboot/Serial authorization installed cleanly.")
        finally:
            if tmp_script_path is not None:
                tmp_script_path.unlink(missing_ok=True)
    else:
        logs.append("Permanent DFU/Reboot/Serial authorization is already active.")

    report = await diagnose_all_permissions()
    return {
        "ok": bool(report["requiredReady"]),
        "logs": logs,
        "report": report,
    }


@app.post("/api/demo/toggle")
async def toggle_demo(req: DemoToggleRequest) -> dict[str, Any]:
    state["demo_mode"] = req.enabled
    devices = await get_current_devices()
    return {"demoMode": state["demo_mode"], "devices": devices}


@app.post("/api/settings")
@app.put("/api/settings")
async def update_settings(req: ScanSettingsRequest) -> dict[str, Any]:
    current = load_settings()
    if req.customFolders is not None:
        cleaned: list[str] = []
        for raw_dir in req.customFolders[:12]:
            d = raw_dir.strip()
            if not d:
                continue
            raw_norm = os.path.normpath(os.path.expanduser(d))
            p = Path(d).expanduser().resolve()
            p_str = str(p)
            blocked_exact = {"/", "/etc", "/private", "/private/etc", "/private/var", "/System", "/usr", "/bin", "/sbin", "/var"}
            blocked_prefixes = ("/etc/", "/private/etc/", "/private/var/", "/System/", "/usr/", "/bin/", "/sbin/", "/var/")
            if (
                raw_norm in blocked_exact
                or p_str in blocked_exact
                or any(raw_norm.startswith(pref) for pref in blocked_prefixes)
                or any(p_str.startswith(pref) for pref in blocked_prefixes)
            ):
                raise HTTPException(status_code=400, detail=f"Refusing protected system path: {d}")
            cleaned.append(p_str)
        current["customFolders"] = cleaned
    if req.autoPullSystemIpsw is not None:
        current["autoPullSystemIpsw"] = req.autoPullSystemIpsw
    if req.autoDownloadMissingIpsw is not None:
        current["autoDownloadMissingIpsw"] = req.autoDownloadMissingIpsw
    if req.autoUpdateFirmware is not None:
        current["autoUpdateFirmware"] = req.autoUpdateFirmware
    if req.ecidLogMode is not None:
        current["ecidLogMode"] = req.ecidLogMode
    save_settings(current)
    return {"ok": True, "settings": current}


# ------------------------------------------------------------------------------
# Device Telemetry & Persistent Per-ECID Session Endpoints
# ------------------------------------------------------------------------------
@app.get("/api/devices")
async def list_devices(force: bool = Query(default=True)) -> dict[str, Any]:
    devices = await get_current_devices(force=force)
    return {
        "demoMode": state["demo_mode"],
        "devices": devices,
        "firmwareAuto": dict(state["firmware_auto"]),
        "timestamp": utc_now_iso(),
    }


@app.get("/api/device-db")
@app.get("/api/devices/db")
async def get_device_db() -> dict[str, Any]:
    items = await device_db.get_all()
    return {"records": items, "count": len(items)}


@app.put("/api/device-db/{ecid}")
async def update_device_db_record(ecid: str, req: DeviceUpdateRequest) -> dict[str, Any]:
    record = await device_db.update_manual_fields(
        ecid=ecid,
        serial_number=req.serialNumber,
        model_name=req.modelName,
        repair_notes=req.repairNotes,
    )
    return {"record": record}


@app.put("/api/devices/{ecid}/serial")
async def update_device_serial_alias(ecid: str, req: DeviceUpdateRequest) -> dict[str, Any]:
    record = await device_db.update_manual_fields(
        ecid=ecid,
        serial_number=req.serialNumber,
        model_name=req.modelName,
        repair_notes=None,
    )
    return {"ok": True, "record": record}


@app.put("/api/devices/{ecid}/notes")
async def update_device_notes_alias(ecid: str, req: DeviceUpdateRequest) -> dict[str, Any]:
    record = await device_db.update_manual_fields(
        ecid=ecid,
        serial_number=None,
        model_name=None,
        repair_notes=req.repairNotes,
    )
    return {"ok": True, "record": record}


@app.post("/api/device-db/{ecid}/history")
async def add_device_history_entry(ecid: str, req: HistoryNoteRequest) -> dict[str, Any]:
    record = await device_db.append_history(
        ecid=ecid,
        action=req.action,
        status=req.status,
        summary=req.summary,
        build_id=req.buildId,
        ipsw_filename=req.ipswFilename,
        log_file=req.logFile,
    )
    return {"record": record}


@app.get("/api/device-db/{ecid}/log")
async def get_ecid_session_log(
    ecid: str,
    filename: Optional[str] = Query(default=None),
    tail_bytes: int = Query(default=262144, ge=0),
) -> dict[str, Any]:
    return await device_db.read_session_log(ecid, filename, tail_bytes=tail_bytes)


@app.get("/api/device-db/{ecid}/log/download")
async def download_ecid_session_log(ecid: str, filename: Optional[str] = Query(default=None)) -> FileResponse:
    canonical = normalize_ecid(ecid)
    if not canonical:
        raise HTTPException(status_code=400, detail="Invalid ECID format.")
    rec = await device_db.get_record(canonical)
    target_name = filename or (rec.get("activeSessionLogFile") if rec else None) or f"ECID_{ecid_slug(canonical)}.log"
    if not target_name.startswith(f"ECID_{ecid_slug(canonical)}"):
        raise HTTPException(status_code=400, detail="Log file does not belong to this ECID.")
    target = validate_safe_path(ECID_SESSIONS_DIR, target_name, ".log")
    if not target.exists():
        raise HTTPException(status_code=404, detail="Session log file not found for this ECID yet.")
    return FileResponse(path=str(target), filename=target.name, media_type="text/plain")


@app.get("/api/devices/{ecid}/logs/{filename}")
async def download_ecid_session_log_by_path(ecid: str, filename: str) -> FileResponse:
    return await download_ecid_session_log(ecid=ecid, filename=filename)


@app.post("/api/device-db/{ecid}/new-session-file")
@app.post("/api/devices/{ecid}/logs/new")
async def create_new_ecid_session_file(ecid: str) -> dict[str, Any]:
    record = await device_db.create_new_session_file(ecid)
    return {"ok": True, "record": record}


# ------------------------------------------------------------------------------
# One-Click USB-C DFU Mode Trigger (macvdmtool)
# ------------------------------------------------------------------------------
def _assert_no_active_flash_job(allow_dfu: bool = False) -> None:
    active_job = state.get("active_job")
    blocked_modes = ("revive", "restore") if allow_dfu else ("dfu", "revive", "restore")
    if active_job and active_job.get("status") == "running" and active_job.get("mode") in blocked_modes:
        raise HTTPException(
            status_code=409,
            detail=f"A firmware operation ({active_job.get('mode')}) is already running on {active_job.get('ecid')}. Abort it first or wait for completion.",
        )


@app.post("/api/device/enter-dfu")
@app.post("/api/device/dfu")
async def enter_dfu(req: EnterDfuRequest) -> dict[str, Any]:
    async with job_lock:
        _assert_no_active_flash_job(allow_dfu=True)
    canonical_ecid = normalize_ecid(req.ecid) if req.ecid else None
    target_device = await _resolve_target_device_for_guard(
        canonical_ecid,
        refresh_if_empty=bool(state["demo_mode"]),
    )
    workflow_profile = build_device_workflow_profile(target_device)

    # Hard-block USB-PD VDM DFU on targets that never support AppleHPM VDM (Intel T2 & iOS)
    if target_device is not None and workflow_profile["profileId"] in ("intel_t2", "ios"):
        raise HTTPException(
            status_code=400,
            detail=workflow_profile["blockedCommandReasons"].get(
                "enterDfuVdm",
                "USB-PD VDM DFU trigger is not supported for this target architecture.",
            ),
        )
    # In live mode, also hard-block macvdmtool on non-Apple-Silicon hosts or whenever profile disallows it
    if not state["demo_mode"] and (
        not HOST_IS_APPLE_SILICON
        or (target_device is not None and not workflow_profile["supportedCommands"]["enterDfuVdm"])
    ):
        raise HTTPException(
            status_code=400,
            detail=workflow_profile["blockedCommandReasons"].get(
                "enterDfuVdm",
                "macvdmtool AppleHPM VDM requires an Apple Silicon host Mac — use the manual hardware key combo on Intel hosts.",
            ),
        )

    job_id = f"dfu-{str(uuid.uuid4())[:8]}"
    attempt_meta: Optional[dict[str, Any]] = None
    if canonical_ecid:
        attempt_meta = await device_db.start_attempt_log(
            ecid=canonical_ecid,
            action="dfu",
            job_id=job_id,
            tool_used="macvdmtool",
        )
    attempt_filename = attempt_meta["filename"] if attempt_meta else None
    captured_lines: list[str] = []

    state["active_job"] = {
        "jobId": job_id,
        "ecid": canonical_ecid or "AUTO",
        "mode": "dfu",
        "stage": "Sending USB-PD VDM",
        "stageKey": None,
        "startedAt": utc_now_iso(),
        "progressPercent": 15,
        "toolUsed": "macvdmtool",
        "status": "running",
        "verdict": None,
        "attemptLogFile": attempt_filename,
        "failureReason": None,
        "logs": [],
    }

    async def _record_dfu_line(
        source: str,
        stage: str,
        pct: int,
        msg: str,
        status_val: Literal["running", "completed", "failed"] = "running",
    ) -> None:
        captured_lines.append(msg)
        if attempt_meta is not None:
            device_db.append_attempt_line(Path(attempt_meta["path"]), source, msg)
        await emit_job_log(
            job_id,
            stage,
            pct,
            msg,
            status_val,
            canonical_ecid,
            "dfu",
            attempt_log_file=attempt_filename,
            tool_used="macvdmtool",
        )
        await emit_serial_frame("system", f"[dfu/{source}] {msg}")

    await _record_dfu_line("macvdmtool", "Sending USB-PD VDM", 15, "Triggering USB-C PD VDM DFU sequence via macvdmtool...")

    if state["demo_mode"]:
        await asyncio.sleep(0.25)
        await _record_dfu_line(
            "macvdmtool",
            "Negotiating HPM VDM",
            55,
            "macvdmtool: Entering DFU mode via Apple Vendor Defined Message (0x05AC)...",
        )
        await asyncio.sleep(0.25)
        target_ecid = canonical_ecid
        for dev in state["demo_devices"]:
            if not target_ecid or dev["ecid"] == target_ecid:
                dev["mode"] = "DFU"
                dev["serialSource"] = "cached"
                target_ecid = dev["ecid"]
                break
        if target_ecid and attempt_meta is None:
            attempt_meta = await device_db.start_attempt_log(target_ecid, "dfu", job_id, "macvdmtool")
            attempt_filename = attempt_meta["filename"]
            for line in captured_lines:
                device_db.append_attempt_line(Path(attempt_meta["path"]), "macvdmtool", line)
        canonical_ecid = target_ecid

        # Immediately enrich returned DFU device with CPU/Architecture & auto-selected IPSW
        refreshed = await get_current_devices()
        detected_dev = next((d for d in refreshed if d["ecid"] == canonical_ecid), refreshed[0] if refreshed else None)
        fw_auto_snapshot: Optional[dict[str, Any]] = None
        if detected_dev is not None:
            hw_summary = (
                f"Detected {detected_dev.get('chipFamily')} ({detected_dev.get('architecture')}) · "
                f"ChipID {detected_dev.get('chipId')} · BoardID {detected_dev.get('boardId')} · "
                f"ProductType {detected_dev.get('productType')} -> requires {detected_dev.get('requiredFirmwareKind')} IPSW."
            )
            await _record_dfu_line("hw-detect", "Classifying CPU & Firmware", 85, hw_summary)
            fw_auto_snapshot = await _auto_ensure_firmware_for_device(dict(detected_dev), immediate=True, allow_remote_download=False)
            refreshed = await get_current_devices()
            detected_dev = next((d for d in refreshed if d["ecid"] == canonical_ecid), detected_dev)

        final_msg = (
            f"USB target re-enumerated in DFU Mode (0x1227) — "
            f"{detected_dev.get('chipFamily', 'Apple Silicon')} ready"
            + (f" with {detected_dev['recommendedIpsw']}." if detected_dev and detected_dev.get("recommendedIpsw") else ".")
        )
        captured_lines.append(final_msg)
        if attempt_meta is not None:
            device_db.append_attempt_line(Path(attempt_meta["path"]), "usb-enum", final_msg)
        passed, verdict, reason = evaluate_attempt_verdict("dfu", 0, captured_lines, verified_dfu=True)
        await emit_job_log(
            job_id,
            "DFU Verified (0x1227)",
            100,
            final_msg,
            "completed" if passed else "failed",
            canonical_ecid,
            "dfu",
            verdict=verdict,
            attempt_log_file=attempt_filename,
            failure_reason=reason,
            tool_used="macvdmtool",
        )
        await emit_serial_frame("system", f"[dfu] VERDICT: {verdict.upper()} — {final_msg}")
        if canonical_ecid and attempt_meta is not None:
            await device_db.finalize_attempt_log(
                ecid=canonical_ecid,
                attempt_meta=attempt_meta,
                action="dfu",
                passed=passed,
                summary="Triggered DFU Mode via USB-C PD VDM (0x1227 verified)",
                tool_used="macvdmtool",
                failure_reason=reason,
            )
        return {
            "ok": True,
            "jobId": job_id,
            "verifiedDfu": passed,
            "verdict": verdict,
            "attemptLogFile": attempt_filename,
            "failureReason": reason,
            "detectedDevice": detected_dev,
            "firmwareAuto": fw_auto_snapshot or dict(state["firmware_auto"]),
            "logs": state["active_job"]["logs"],
        }

    rc, out, err = await run_macvdmtool("dfu", use_elevation=req.useElevation)
    combined_lines = [ln.strip() for ln in (out + "\n" + err).splitlines() if ln.strip()]
    for ln in combined_lines:
        await _record_dfu_line("macvdmtool", "Sending USB-PD VDM", 40, ln)

    if rc != 0:
        reason_line = combined_lines[-1] if combined_lines else f"macvdmtool exited with code {rc}"
        passed, verdict, failure_reason = evaluate_attempt_verdict("dfu", rc, captured_lines, verified_dfu=False)
        await emit_job_log(
            job_id,
            "DFU Failed",
            100,
            f"DFU FAILED: {failure_reason or reason_line}",
            "failed",
            canonical_ecid,
            "dfu",
            verdict="failed",
            attempt_log_file=attempt_filename,
            failure_reason=failure_reason or reason_line,
            tool_used="macvdmtool",
        )
        await emit_serial_frame("system", f"[dfu] VERDICT: FAILED — {failure_reason or reason_line}")
        if canonical_ecid and attempt_meta is not None:
            await device_db.finalize_attempt_log(
                ecid=canonical_ecid,
                attempt_meta=attempt_meta,
                action="dfu",
                passed=False,
                summary=f"USB-C DFU trigger failed (rc={rc})",
                tool_used="macvdmtool",
                failure_reason=failure_reason or reason_line,
            )
        raise HTTPException(status_code=500, detail=failure_reason or reason_line)

    await _record_dfu_line(
        "usb-enum",
        "Verifying USB 0x1227",
        60,
        "VDM sent. Rapidly polling USB bus & irecovery every 0.5s for DFU Mode (0x1227)...",
    )

    verified = False
    detected_dev: Optional[dict[str, Any]] = None
    for poll_idx in range(24):
        await asyncio.sleep(0.5)
        devices = await poll_native_devices(device_db)
        dfu_match = next(
            (d for d in devices if d["mode"] == "DFU" and (not canonical_ecid or d["ecid"] == canonical_ecid)),
            None,
        )
        if dfu_match is None and canonical_ecid:
            # Also catch newly-enumerated DFU device if ECID changed/was unknown before VDM
            dfu_match = next((d for d in devices if d["mode"] == "DFU"), None)
        if dfu_match is not None:
            verified = True
            detected_dev = dfu_match
            if not canonical_ecid:
                canonical_ecid = dfu_match["ecid"]
                attempt_meta = await device_db.start_attempt_log(canonical_ecid, "dfu", job_id, "macvdmtool")
                attempt_filename = attempt_meta["filename"]
                for ln in captured_lines:
                    device_db.append_attempt_line(Path(attempt_meta["path"]), "macvdmtool", ln)
            # Enrich immediately with architecture/CPU/ChipID/BoardID & auto-selected IPSW
            cached_now = load_ipsw_cache_list(force=True)
            for d in devices:
                _enrich_device_with_firmware_match(d, cached_now)
            state["devices"] = devices
            detected_dev = dfu_match
            break

    fw_auto_snapshot: Optional[dict[str, Any]] = None
    if verified and detected_dev is not None:
        hw_summary = (
            f"Target identified: {detected_dev.get('chipFamily')} ({detected_dev.get('architecture')}) · "
            f"CPID {detected_dev.get('chipId')} · BDID {detected_dev.get('boardId')} · "
            f"ProductType {detected_dev.get('productType')} -> requires {detected_dev.get('requiredFirmwareKind')} firmware."
        )
        await _record_dfu_line("hw-detect", "Classifying CPU & Firmware", 85, hw_summary)
        # Kick off autonomous background local-pull -> Apple signed server download immediately without blocking!
        if detected_dev.get("recommendedIpsw"):
            await _record_dfu_line(
                "fw-auto",
                "Firmware Matched",
                92,
                f"Auto-selected local IPSW {detected_dev['recommendedIpsw']} (v{detected_dev.get('recommendedIpswVersion', '?')}). Checking Apple servers for updates in background...",
            )
            asyncio.create_task(_auto_ensure_firmware_for_device(dict(detected_dev), immediate=True))
        else:
            await _record_dfu_line(
                "fw-auto",
                "Auto-Fetching Firmware",
                92,
                f"No cached {detected_dev.get('requiredFirmwareKind')} IPSW yet. Automatically searching Finder/Apple Configurator & downloading latest signed Apple build in background...",
            )
            asyncio.create_task(_auto_ensure_firmware_for_device(dict(detected_dev), immediate=True))
        fw_auto_snapshot = dict(state["firmware_auto"])

    passed, verdict, failure_reason = evaluate_attempt_verdict("dfu", rc, captured_lines, verified_dfu=verified)
    if passed:
        ok_msg = (
            f"Target confirmed in DFU Mode (0x1227) — {detected_dev.get('chipFamily', 'Apple Hardware')} "
            f"({detected_dev.get('chipId', '')})"
            if detected_dev
            else "Target confirmed in Apple Mobile Device (DFU Mode / 0x1227)."
        )
        if attempt_meta is not None:
            device_db.append_attempt_line(Path(attempt_meta["path"]), "usb-enum", ok_msg)
        await emit_job_log(
            job_id,
            "DFU Verified (0x1227)",
            100,
            ok_msg,
            "completed",
            canonical_ecid,
            "dfu",
            verdict="passed",
            attempt_log_file=attempt_filename,
            failure_reason=None,
            tool_used="macvdmtool",
        )
        await emit_serial_frame("system", f"[dfu] VERDICT: PASSED — {ok_msg}")
        if canonical_ecid and attempt_meta is not None:
            await device_db.finalize_attempt_log(
                ecid=canonical_ecid,
                attempt_meta=attempt_meta,
                action="dfu",
                passed=True,
                summary="Entered DFU Mode via USB-C VDM (0x1227 confirmed)",
                tool_used="macvdmtool",
                failure_reason=None,
            )
    else:
        fail_msg = failure_reason or "VDM command completed, but DFU 0x1227 did not enumerate within 12s."
        if attempt_meta is not None:
            device_db.append_attempt_line(Path(attempt_meta["path"]), "usb-enum", f"DFU FAILED: {fail_msg}")
        await emit_job_log(
            job_id,
            "DFU Failed",
            100,
            f"DFU FAILED: {fail_msg}",
            "failed",
            canonical_ecid,
            "dfu",
            verdict="failed",
            attempt_log_file=attempt_filename,
            failure_reason=fail_msg,
            tool_used="macvdmtool",
        )
        await emit_serial_frame("system", f"[dfu] VERDICT: FAILED — {fail_msg}")
        if canonical_ecid and attempt_meta is not None:
            await device_db.finalize_attempt_log(
                ecid=canonical_ecid,
                attempt_meta=attempt_meta,
                action="dfu",
                passed=False,
                summary="USB-C DFU trigger failed — 0x1227 not detected",
                tool_used="macvdmtool",
                failure_reason=fail_msg,
            )

    return {
        "ok": passed,
        "jobId": job_id,
        "verifiedDfu": passed,
        "verdict": verdict,
        "attemptLogFile": attempt_filename,
        "failureReason": failure_reason,
        "detectedDevice": detected_dev,
        "firmwareAuto": fw_auto_snapshot or dict(state["firmware_auto"]),
        "logs": state["active_job"]["logs"],
    }


@app.post("/api/device/restart")
async def restart_target_device(req: EnterDfuRequest) -> dict[str, Any]:
    async with job_lock:
        _assert_no_active_flash_job(allow_dfu=True)
    job_id = f"reboot-{str(uuid.uuid4())[:8]}"
    canonical_ecid = normalize_ecid(req.ecid) if req.ecid else None
    target_device = await _resolve_target_device_for_guard(
        canonical_ecid,
        refresh_if_empty=bool(state["demo_mode"]),
    )
    if not canonical_ecid and target_device:
        canonical_ecid = target_device.get("ecid")
    workflow_profile = build_device_workflow_profile(target_device)
    profile_id = workflow_profile["profileId"]
    planned_tool = (
        "cfgutil"
        if profile_id == "intel_t2"
        else ("cfgutil / macvdmtool" if (profile_id == "apple_silicon" and HOST_IS_APPLE_SILICON) else "cfgutil")
        if profile_id == "apple_silicon"
        else "irecovery / idevicediagnostics"
        if profile_id == "ios"
        else "cfgutil / macvdmtool"
    )

    state["active_job"] = {
        "jobId": job_id,
        "ecid": canonical_ecid or "USB-C-TARGET",
        "mode": "dfu",
        "stage": "Restarting Target",
        "progressPercent": 20,
        "toolUsed": planned_tool,
        "status": "running",
        "verdict": None,
        "attemptLogFile": None,
        "failureReason": None,
        "diagnosis": None,
        "logs": [],
    }

    if state["demo_mode"]:
        demo_tool = "cfgutil" if profile_id == "intel_t2" else ("cfgutil / macvdmtool" if profile_id == "apple_silicon" else planned_tool)
        await emit_job_log(
            job_id,
            "Sending Reset Signal",
            50,
            f"Sending restart command via {demo_tool} to {canonical_ecid or 'target'} ({workflow_profile['shortBadge']})...",
            "running",
            canonical_ecid,
            "dfu",
            tool_used=demo_tool,
        )
        await asyncio.sleep(0.45)
        for dev in state["demo_devices"]:
            if not canonical_ecid or dev["ecid"] == canonical_ecid:
                dev["mode"] = "Normal"
                canonical_ecid = dev["ecid"]
                break
        await emit_job_log(
            job_id,
            "Restart Sent",
            100,
            f"Target restarted via {demo_tool} and returned to Normal boot state.",
            "completed",
            canonical_ecid,
            "dfu",
            verdict="passed",
            tool_used=demo_tool,
        )
        if canonical_ecid:
            await device_db.append_history(canonical_ecid, "dfu", "info", f"Restarted target device via {demo_tool}.")
        return {"ok": True, "jobId": job_id, "toolUsed": demo_tool, "message": f"Target restarted cleanly via {demo_tool}."}

    executed_tool = ""
    last_error = ""
    succeeded = False
    mode_now = (target_device or {}).get("mode", "")
    udid_now = (target_device or {}).get("udid", "")
    cfg_bin = resolve_tool_binary("cfgutil")

    if profile_id == "intel_t2":
        # Intel T2: ONLY cfgutil -e <ecid> restart is permitted.
        # NEVER send macvdmtool reboot, iOS irecovery setenv auto-boot, or idevicediagnostics!
        if cfg_bin and canonical_ecid:
            executed_tool = "cfgutil"
            rc, out, err = await run_cmd([cfg_bin, "-e", canonical_ecid, "restart"], timeout=12.0)
            if rc == 0:
                succeeded = True
            elif (err or out).strip():
                last_error = (err or out).strip()
        else:
            last_error = (
                "Intel T2 restart requires Apple Configurator (cfgutil -e <ecid> restart). "
                "macvdmtool and iOS irecovery commands are blocked for Intel T2 Macs."
            )
    elif profile_id == "apple_silicon":
        # Apple Silicon: cfgutil first, then macvdmtool reboot ONLY on an Apple Silicon host.
        # NEVER send iOS irecovery setenv auto-boot or idevicediagnostics!
        if cfg_bin and canonical_ecid:
            rc, out, err = await run_cmd([cfg_bin, "-e", canonical_ecid, "restart"], timeout=12.0)
            if rc == 0:
                executed_tool = "cfgutil"
                succeeded = True
            elif (err or out).strip():
                last_error = (err or out).strip()
        if not succeeded and HOST_IS_APPLE_SILICON:
            rc, out, err = await run_macvdmtool("reboot", use_elevation=req.useElevation)
            if rc == 0:
                executed_tool = "macvdmtool"
                succeeded = True
            elif (err or out).strip():
                last_error = (err or out).strip()
        elif not succeeded and not last_error:
            last_error = (
                "Could not restart Apple Silicon target via cfgutil (and AppleHPM macvdmtool reboot requires an Apple Silicon host Mac)."
            )
    elif profile_id == "ios":
        # iOS / iPadOS: irecovery (Recovery/RestoreOS), cfgutil, or idevicediagnostics (Normal). NEVER macvdmtool.
        irec_bin = resolve_tool_binary("irecovery")
        if not succeeded and irec_bin and mode_now in ("Recovery", "RestoreOS"):
            executed_tool = "irecovery"
            base = [irec_bin]
            if canonical_ecid:
                base.extend(["-e", canonical_ecid])
            await run_cmd([*base, "-c", "setenv auto-boot true"], timeout=6.0)
            await run_cmd([*base, "-c", "saveenv"], timeout=6.0)
            rc, out, err = await run_cmd([*base, "-c", "reboot"], timeout=8.0)
            if rc == 0:
                succeeded = True
            else:
                last_error = (err or out).strip()
        if not succeeded and cfg_bin and canonical_ecid:
            rc, out, err = await run_cmd([cfg_bin, "-e", canonical_ecid, "restart"], timeout=12.0)
            if rc == 0:
                executed_tool = "cfgutil"
                succeeded = True
            elif (err or out).strip():
                last_error = (err or out).strip()
        diag_bin = resolve_tool_binary("idevicediagnostics")
        if not succeeded and diag_bin and udid_now:
            rc, out, err = await run_cmd([diag_bin, "-u", udid_now, "restart"], timeout=10.0)
            if rc == 0:
                executed_tool = "idevicediagnostics"
                succeeded = True
            elif (err or out).strip():
                last_error = (err or out).strip()
    else:
        # Unknown / untracked target: cfgutil first, then macvdmtool ONLY on Apple Silicon hosts
        if cfg_bin and canonical_ecid:
            rc, out, err = await run_cmd([cfg_bin, "-e", canonical_ecid, "restart"], timeout=12.0)
            if rc == 0:
                executed_tool = "cfgutil"
                succeeded = True
            elif (err or out).strip():
                last_error = (err or out).strip()
        if not succeeded and HOST_IS_APPLE_SILICON:
            rc, out, err = await run_macvdmtool("reboot", use_elevation=req.useElevation)
            if rc == 0:
                executed_tool = "macvdmtool"
                succeeded = True
            elif (err or out).strip():
                last_error = (err or out).strip()

    if succeeded:
        msg = f"Restart command sent successfully via {executed_tool}."
        await emit_job_log(
            job_id,
            "Restart Sent",
            100,
            msg,
            "completed",
            canonical_ecid,
            "dfu",
            verdict="passed",
            tool_used=executed_tool,
        )
        if canonical_ecid:
            await device_db.append_history(canonical_ecid, "dfu", "info", msg)
        return {"ok": True, "jobId": job_id, "toolUsed": executed_tool, "message": msg}

    fail_msg = last_error or "Could not restart target via irecovery, macvdmtool, or cfgutil."
    await emit_job_log(
        job_id,
        "Restart Failed",
        100,
        fail_msg,
        "failed",
        canonical_ecid,
        "dfu",
        verdict="failed",
        failure_reason=fail_msg,
        tool_used=executed_tool or "restart",
    )
    raise HTTPException(status_code=500, detail=fail_msg)


@app.post("/api/device/recovery")
async def enter_recovery_mode(req: EnterDfuRequest) -> dict[str, Any]:
    async with job_lock:
        _assert_no_active_flash_job(allow_dfu=True)
    job_id = f"rec-{str(uuid.uuid4())[:8]}"
    canonical_ecid = normalize_ecid(req.ecid) if req.ecid else None
    target_device = await _resolve_target_device_for_guard(
        canonical_ecid,
        refresh_if_empty=bool(state["demo_mode"]),
    )
    if not canonical_ecid and target_device:
        canonical_ecid = target_device.get("ecid")

    workflow_profile = build_device_workflow_profile(target_device)
    if target_device is not None:
        if workflow_profile["profileId"] in ("intel_t2", "apple_silicon"):
            raise HTTPException(
                status_code=400,
                detail=workflow_profile["blockedCommandReasons"].get(
                    "enterRecovery",
                    "ideviceenterrecovery is an iOS-only command and is blocked for Mac targets.",
                ),
            )
        if target_device.get("mode") == "DFU":
            raise HTTPException(
                status_code=400,
                detail=workflow_profile["blockedCommandReasons"].get(
                    "enterRecovery",
                    "Target is currently in SecureROM DFU Mode (0x1227) and cannot receive ideviceenterrecovery.",
                ),
            )
        if not workflow_profile["supportedCommands"]["enterRecovery"] and target_device.get("mode") != "Recovery":
            raise HTTPException(
                status_code=400,
                detail=workflow_profile["blockedCommandReasons"].get(
                    "enterRecovery",
                    "ideviceenterrecovery is only supported for Normal-mode iOS / iPadOS targets.",
                ),
            )

    state["active_job"] = {
        "jobId": job_id,
        "ecid": canonical_ecid or "USB-C-TARGET",
        "mode": "dfu",
        "stage": "Entering Recovery Mode",
        "progressPercent": 20,
        "toolUsed": "ideviceenterrecovery / cfgutil",
        "status": "running",
        "verdict": None,
        "attemptLogFile": None,
        "failureReason": None,
        "diagnosis": None,
        "logs": [],
    }

    if state["demo_mode"]:
        await emit_job_log(
            job_id,
            "Switching to Recovery (0x1281)",
            55,
            f"Instructing {canonical_ecid or 'target'} to enter Recovery Mode (USB PID 0x1281)...",
            "running",
            canonical_ecid,
            "dfu",
            tool_used="ideviceenterrecovery",
        )
        await asyncio.sleep(0.45)
        for dev in state["demo_devices"]:
            if not canonical_ecid or dev["ecid"] == canonical_ecid:
                dev["mode"] = "Recovery"
                canonical_ecid = dev["ecid"]
                break
        await emit_job_log(
            job_id,
            "Recovery Mode Active (0x1281)",
            100,
            "Target enumerated in Apple Recovery Mode (USB PID 0x1281).",
            "completed",
            canonical_ecid,
            "dfu",
            verdict="passed",
            tool_used="ideviceenterrecovery",
        )
        if canonical_ecid:
            await device_db.append_history(canonical_ecid, "dfu", "info", "Entered Recovery Mode (0x1281).")
        return {"ok": True, "jobId": job_id, "message": "Target entered Recovery Mode (0x1281)."}

    mode_now = (target_device or {}).get("mode", "")
    udid_now = (target_device or {}).get("udid", "")

    if mode_now == "Recovery":
        msg = "Target is already enumerated in Recovery Mode (USB PID 0x1281)."
        await emit_job_log(job_id, "Recovery Active", 100, msg, "completed", canonical_ecid, "dfu", verdict="passed")
        return {"ok": True, "jobId": job_id, "message": msg}

    if mode_now == "DFU":
        fail_msg = (
            "Target is currently in SecureROM DFU Mode (0x1227). Apple BootROM cannot jump directly to macOS Recovery "
            "without booting a signed iBEC/IPSW — click Revive to boot RestoreOS, or Restart and hold Power for macOS Recovery."
        )
        await emit_job_log(
            job_id,
            "DFU State Active",
            100,
            fail_msg,
            "failed",
            canonical_ecid,
            "dfu",
            verdict="failed",
            failure_reason=fail_msg,
        )
        raise HTTPException(status_code=400, detail=fail_msg)

    enter_rec_bin = resolve_tool_binary("ideviceenterrecovery")
    if enter_rec_bin and udid_now:
        rc, out, err = await run_cmd([enter_rec_bin, udid_now], timeout=12.0)
        if rc == 0:
            msg = f"Sent Enter Recovery command via ideviceenterrecovery for UDID {udid_now}."
            await emit_job_log(
                job_id,
                "Recovery Mode Requested",
                100,
                msg,
                "completed",
                canonical_ecid,
                "dfu",
                verdict="passed",
                tool_used="ideviceenterrecovery",
            )
            if canonical_ecid:
                await device_db.append_history(canonical_ecid, "dfu", "info", msg)
            return {"ok": True, "jobId": job_id, "toolUsed": "ideviceenterrecovery", "message": msg}
        last_err = (err or out).strip()
    else:
        last_err = (
            "No Normal-mode usbmuxd UDID available for ideviceenterrecovery. "
            "For Apple Silicon Macs, hold the Power button until 'Loading startup options' appears, or use Enter DFU Mode."
        )

    await emit_job_log(
        job_id,
        "Recovery Failed",
        100,
        last_err,
        "failed",
        canonical_ecid,
        "dfu",
        verdict="failed",
        failure_reason=last_err,
        tool_used="ideviceenterrecovery",
    )
    raise HTTPException(status_code=500, detail=last_err)


SERIAL_PORT_SAFE_RE = re.compile(r"^/dev/cu\.[A-Za-z0-9._-]{1,80}$")
SERIAL_NUMBER_EXTRACT_PATTERNS: list[re.Pattern[str]] = [
    re.compile(r"(?:SerialNumber|SrNm|serial[_ -]?number|MLB_SN)\s*[:=]\s*([A-Z0-9]{10,12})\b", re.IGNORECASE),
    re.compile(r"SRNM:\[([A-Z0-9]{10,12})\]", re.IGNORECASE),
]


def _extract_serial_from_lines(lines: list[str]) -> Optional[str]:
    for line in reversed(lines):
        for pat in SERIAL_NUMBER_EXTRACT_PATTERNS:
            m = pat.search(line)
            if m:
                candidate = m.group(1).strip().upper()
                if 10 <= len(candidate) <= 12 and candidate.isalnum():
                    return candidate
    return None


@app.post("/api/device/pull-info")
async def pull_device_info(req: InfoPullRequest) -> dict[str, Any]:
    """Run a safe 4-stage hardware diagnostic pull (DFU/Recovery, Normal/USB, Serial UART, ECID Cache)."""
    pull_id = f"pull-{uuid.uuid4().hex[:8]}"
    started_iso = utc_now_iso()

    target_ecid: Optional[str] = None
    if req.ecid:
        target_ecid = normalize_ecid(req.ecid)
        if not target_ecid:
            raise HTTPException(status_code=400, detail="Invalid ECID format supplied.")

    if req.serialPort and not SERIAL_PORT_SAFE_RE.match(req.serialPort.strip()):
        raise HTTPException(status_code=400, detail="Invalid serial device path; expected /dev/cu.*")

    probe_flags = {
        "dfu_recovery": True,
        "normal_usb": True,
        "serial_uart": True,
        "ecid_cache": True,
    }
    if req.probes:
        for k in list(probe_flags.keys()):
            if k in req.probes:
                probe_flags[k] = bool(req.probes[k])

    if not any(probe_flags.values()):
        raise HTTPException(status_code=400, detail="Enable at least one diagnostic probe stage.")

    stages: list[dict[str, Any]] = [
        {
            "id": "dfu_recovery",
            "label": "USB DFU & Recovery",
            "status": "pending" if probe_flags["dfu_recovery"] else "skipped",
            "durationMs": 0,
            "toolsChecked": ["irecovery", "cfgutil"],
            "fieldsFoundCount": 0,
            "summary": "Waiting to probe SecureROM / Recovery bus" if probe_flags["dfu_recovery"] else "Disabled by user",
        },
        {
            "id": "normal_usb",
            "label": "Normal Mode & USB Bus",
            "status": "pending" if probe_flags["normal_usb"] else "skipped",
            "durationMs": 0,
            "toolsChecked": ["ideviceinfo", "system_profiler", "ioreg"],
            "fieldsFoundCount": 0,
            "summary": "Waiting to query usbmuxd / IORegistry" if probe_flags["normal_usb"] else "Disabled by user",
        },
        {
            "id": "serial_uart",
            "label": "USB-C Serial Console",
            "status": "pending" if probe_flags["serial_uart"] else "skipped",
            "durationMs": 0,
            "toolsChecked": ["uart_buffer", "pyserial"],
            "fieldsFoundCount": 0,
            "summary": "Waiting to inspect serial console" if probe_flags["serial_uart"] else "Disabled by user",
        },
        {
            "id": "ecid_cache",
            "label": "ECID Cache & Archive",
            "status": "pending" if probe_flags["ecid_cache"] else "skipped",
            "durationMs": 0,
            "toolsChecked": ["device_db", "session_log"],
            "fieldsFoundCount": 0,
            "summary": "Waiting to merge and save ECID snapshot" if probe_flags["ecid_cache"] else "Disabled by user",
        },
    ]
    stage_map = {s["id"]: s for s in stages}
    logs: list[str] = []

    async def _emit(stage_id: str, message: str, level: str = "info", done: bool = False) -> None:
        ts = utc_now_iso()
        formatted = f"[{ts}] [{stage_id}] {message}"
        logs.append(formatted)
        await hub.broadcast(
            "logs",
            {
                "type": "info_pull_progress",
                "pullId": pull_id,
                "stageId": stage_id,
                "level": level,
                "message": formatted,
                "stages": [dict(s) for s in stages],
                "done": done,
                "timestamp": ts,
            },
        )

    # Merged hardware report fields
    merged: dict[str, Any] = {
        "ecid": target_ecid or "",
        "ecidDecimal": ecid_to_decimal(target_ecid) if target_ecid else "",
        "udid": "",
        "serialNumber": "",
        "serialSource": "unavailable",
        "modelName": "",
        "productType": "",
        "chipFamily": "",
        "chipId": "",
        "boardId": "",
        "architecture": "unknown",
        "requiredFirmwareKind": "other",
        "mode": "Unknown",
        "usbLocation": "",
        "osVersion": "",
        "buildVersion": "",
        "bridgeOsVersion": "",
        "activationState": "",
        "hardwarePlatform": "",
        "hardwareModel": "",
        "cpuArchitecture": "",
        "deviceName": "",
        "modelNumber": "",
        "regionInfo": "",
        "bootromRegisters": {},
        "rawSources": [],
    }

    # Priority: live_normal (4) > live_recovery (3) > live_serial (2) > cached (1) > unavailable (0)
    serial_priority = {"unavailable": 0, "cached": 1, "live_serial": 2, "live_recovery": 3, "live_normal": 4}

    def _set_serial(value: str, source: str) -> None:
        clean = value.strip().upper()
        if not clean:
            return
        cur_p = serial_priority.get(str(merged["serialSource"]), 0)
        new_p = serial_priority.get(source, 0)
        if new_p >= cur_p:
            merged["serialNumber"] = clean
            merged["serialSource"] = source

    await _emit("system", f"Starting 4-stage Hardware Info Pull ({pull_id})...")

    # Demo / non-macOS mode path
    if state["demo_mode"]:
        demo_list = state["demo_devices"]
        demo_dev = next((d for d in demo_list if target_ecid and d["ecid"] == target_ecid), demo_list[0])
        merged["ecid"] = demo_dev["ecid"]
        merged["ecidDecimal"] = ecid_to_decimal(demo_dev["ecid"])
        merged["udid"] = demo_dev.get("udid", "")
        merged["productType"] = demo_dev.get("productType", "")
        merged["modelName"] = demo_dev.get("modelName", "")
        merged["chipId"] = demo_dev.get("chipId", "")
        merged["boardId"] = demo_dev.get("boardId", "")
        merged["mode"] = demo_dev.get("mode", "DFU")
        merged["usbLocation"] = demo_dev.get("usbLocation", "0x02100000")
        merged["bootromRegisters"] = dict(demo_dev.get("bootromRegisters") or {})

        if probe_flags["dfu_recovery"]:
            t0 = time.monotonic()
            stage_map["dfu_recovery"]["status"] = "running"
            await _emit("dfu_recovery", "Probing USB DFU/Recovery bus via irecovery -q & cfgutil...")
            await asyncio.sleep(0.35)
            stage_map["dfu_recovery"]["durationMs"] = int((time.monotonic() - t0) * 1000)
            stage_map["dfu_recovery"]["status"] = "completed"
            stage_map["dfu_recovery"]["fieldsFoundCount"] = 8
            stage_map["dfu_recovery"]["summary"] = f"Detected {merged['productType']} ({merged['chipId']}) in {merged['mode']} mode"
            merged["rawSources"].append("irecovery -q (demo)")
            await _emit(
                "dfu_recovery",
                f"ECID={merged['ecid']} CPID={merged['chipId']} BDID={merged['boardId']} MODE={merged['mode']}",
                "success",
            )

        demo_hw = classify_apple_device_hardware(
            merged.get("chipId"),
            merged.get("productType"),
            merged.get("modelName"),
        )
        demo_arch = demo_hw["architecture"]

        if probe_flags["normal_usb"]:
            if demo_arch in ("ibridge_t2", "apple_silicon") and merged["mode"] in ("DFU", "Recovery"):
                stage_map["normal_usb"]["status"] = "skipped"
                stage_map["normal_usb"]["durationMs"] = 0
                stage_map["normal_usb"]["fieldsFoundCount"] = 0
                stage_map["normal_usb"]["summary"] = "Skipped — not applicable for Mac DFU target"
                await _emit("normal_usb", stage_map["normal_usb"]["summary"])
            else:
                t0 = time.monotonic()
                stage_map["normal_usb"]["status"] = "running"
                await _emit("normal_usb", "Querying usbmuxd (ideviceinfo) & system_profiler SPUSBDataType...")
                await asyncio.sleep(0.35)
                stage_map["normal_usb"]["durationMs"] = int((time.monotonic() - t0) * 1000)
                if merged["mode"] == "Normal" and demo_dev.get("serialNumber"):
                    _set_serial(demo_dev["serialNumber"], "live_normal")
                    merged["osVersion"] = "15.3.2"
                    merged["buildVersion"] = "24D81"
                    merged["activationState"] = "Activated"
                    stage_map["normal_usb"]["status"] = "completed"
                    stage_map["normal_usb"]["fieldsFoundCount"] = 5
                    stage_map["normal_usb"]["summary"] = "Live Normal-mode serial & OS build read"
                else:
                    stage_map["normal_usb"]["status"] = "completed"
                    stage_map["normal_usb"]["fieldsFoundCount"] = 2
                    stage_map["normal_usb"]["summary"] = "USB descriptor parsed (SecureROM DFU omits USB serial)"
                await _emit("normal_usb", stage_map["normal_usb"]["summary"])

        if probe_flags["serial_uart"]:
            if demo_arch == "ibridge_t2":
                stage_map["serial_uart"]["status"] = "skipped"
                stage_map["serial_uart"]["durationMs"] = 0
                stage_map["serial_uart"]["fieldsFoundCount"] = 0
                stage_map["serial_uart"]["summary"] = "Skipped — Intel T2 does not expose 1.2V SBU UART"
                await _emit("serial_uart", stage_map["serial_uart"]["summary"])
            else:
                t0 = time.monotonic()
                stage_map["serial_uart"]["status"] = "running"
                await _emit("serial_uart", "Inspecting USB-C Serial debug console (/dev/cu.debug-console)...")
                await asyncio.sleep(0.3)
                stage_map["serial_uart"]["durationMs"] = int((time.monotonic() - t0) * 1000)
                if state.get("serial_active") and demo_dev.get("serialNumber"):
                    _set_serial(demo_dev["serialNumber"], "live_serial")
                    stage_map["serial_uart"]["status"] = "completed"
                    stage_map["serial_uart"]["fieldsFoundCount"] = 2
                    stage_map["serial_uart"]["summary"] = "Extracted SrNm from attached serial UART"
                else:
                    stage_map["serial_uart"]["status"] = "skipped"
                    stage_map["serial_uart"]["summary"] = "No active USB-C serial console attached"
                await _emit("serial_uart", stage_map["serial_uart"]["summary"])

        if probe_flags["ecid_cache"]:
            t0 = time.monotonic()
            stage_map["ecid_cache"]["status"] = "running"
            await _emit("ecid_cache", f"Checking local ECID database for {merged['ecid']}...")
            rec = await device_db.get_record(merged["ecid"])
            cached_sn = (rec or {}).get("serialNumber") or demo_dev.get("serialNumber") or ""
            if cached_sn and merged["serialSource"] == "unavailable":
                _set_serial(cached_sn, "cached")
            stage_map["ecid_cache"]["durationMs"] = int((time.monotonic() - t0) * 1000)
            stage_map["ecid_cache"]["status"] = "completed"
            stage_map["ecid_cache"]["fieldsFoundCount"] = 1 if cached_sn else 0
            stage_map["ecid_cache"]["summary"] = (
                f"Auto-filled cached serial ({cached_sn}) & archived snapshot"
                if cached_sn
                else "Archived snapshot to ECID session log"
            )
            await _emit("ecid_cache", stage_map["ecid_cache"]["summary"], "success")
    else:
        # ------------------------------------------------------------------
        # Stage 1: USB DFU & Recovery (irecovery -q, cfgutil JSON list & get)
        # ------------------------------------------------------------------
        if probe_flags["dfu_recovery"]:
            t0 = time.monotonic()
            stage_map["dfu_recovery"]["status"] = "running"
            found_count = 0
            await _emit("dfu_recovery", "Running irecovery -q and cfgutil --format JSON list...")
            irec_bin = resolve_tool_binary("irecovery")
            cfg_bin = resolve_tool_binary("cfgutil")

            if irec_bin:
                rc, out, err = await run_cmd([irec_bin, "-q"], timeout=4.5)
                if rc == 0 and out.strip():
                    merged["rawSources"].append("irecovery -q")
                    kv: dict[str, str] = {}
                    for ln in out.splitlines():
                        if ":" in ln:
                            k, v = ln.split(":", 1)
                            kv[k.strip().upper()] = v.strip()
                    irec_ecid = normalize_ecid(kv.get("ECID"), base_hint=16)
                    if irec_ecid and (not target_ecid or target_ecid == irec_ecid):
                        merged["ecid"] = irec_ecid
                        merged["ecidDecimal"] = ecid_to_decimal(irec_ecid)
                        found_count += 1
                    mode_raw = kv.get("MODE", "").upper()
                    if mode_raw:
                        merged["mode"] = (
                            "DFU"
                            if "DFU" in mode_raw
                            else "Recovery"
                            if ("REC" in mode_raw or "RESTORE" in mode_raw)
                            else merged["mode"]
                        )
                    if kv.get("CPID"):
                        merged["chipId"] = normalize_chip_id(kv["CPID"], base_hint=16)
                        found_count += 1
                    if kv.get("BDID"):
                        merged["boardId"] = normalize_board_id(kv["BDID"], base_hint=16)
                        found_count += 1
                    if kv.get("PRODUCT"):
                        merged["productType"] = kv["PRODUCT"]
                        found_count += 1
                    if kv.get("NAME") and not merged["modelName"]:
                        merged["modelName"] = kv["NAME"]
                    if kv.get("SRNM"):
                        _set_serial(kv["SRNM"], "live_recovery")
                        found_count += 1
                    regs = merged["bootromRegisters"]
                    for rkey in ("SRTG", "CPFM", "SCEP", "SDOM", "IBFL", "CPRV", "NONC", "PROD", "PWND"):
                        if kv.get(rkey):
                            regs[rkey.lower()] = kv[rkey]
                            found_count += 1
                    await _emit(
                        "dfu_recovery",
                        f"irecovery -q matched ECID={merged['ecid'] or 'N/A'} CPID={merged['chipId'] or 'N/A'} BDID={merged['boardId'] or 'N/A'} MODE={merged['mode']}",
                        "success",
                    )
                else:
                    await _emit("dfu_recovery", f"irecovery -q returned no DFU/Recovery device ({(err or 'none').strip()[:120]})")
            else:
                await _emit("dfu_recovery", "irecovery binary not found on host PATH.")

            if cfg_bin:
                rc, out, err = await run_cmd([cfg_bin, "--format", "JSON", "list"], timeout=5.0)
                if rc == 0 and out.strip():
                    try:
                        parsed = json.loads(out)
                        output_map = parsed.get("Output", {}) if isinstance(parsed, dict) else {}
                        for _, info in output_map.items():
                            if not isinstance(info, dict):
                                continue
                            cfg_ecid = normalize_ecid(info.get("ECID"))
                            if not cfg_ecid:
                                continue
                            if target_ecid and cfg_ecid != target_ecid:
                                continue
                            if merged["ecid"] and cfg_ecid != merged["ecid"]:
                                continue
                            merged["rawSources"].append("cfgutil list")
                            merged["ecid"] = cfg_ecid
                            merged["ecidDecimal"] = ecid_to_decimal(cfg_ecid)
                            if info.get("UDID"):
                                merged["udid"] = str(info["UDID"])
                                found_count += 1
                            if info.get("deviceType") or info.get("productType"):
                                merged["productType"] = str(info.get("deviceType") or info.get("productType"))
                                found_count += 1
                            if info.get("chipID") and not merged["chipId"]:
                                merged["chipId"] = normalize_chip_id(info.get("chipID"))
                            if info.get("boardID") and not merged["boardId"]:
                                merged["boardId"] = normalize_board_id(info.get("boardID"))
                            if info.get("serialNumber"):
                                mode_l = str(info.get("mode", "")).lower()
                                _set_serial(
                                    str(info["serialNumber"]),
                                    "live_normal" if "normal" in mode_l else "live_recovery",
                                )
                                found_count += 1
                            loc_raw = info.get("locationID")
                            if loc_raw is not None:
                                merged["usbLocation"] = f"0x{loc_raw:08X}" if isinstance(loc_raw, int) else str(loc_raw)
                            mode_raw = str(info.get("mode") or "").lower()
                            if "dfu" in mode_raw:
                                merged["mode"] = "DFU"
                            elif "recovery" in mode_raw or "restore" in mode_raw:
                                merged["mode"] = "Recovery"
                            elif "normal" in mode_raw:
                                merged["mode"] = "Normal"
                            # Query additional safe read-only cfgutil properties for this ECID
                            rc_g, out_g, _ = await run_cmd(
                                [
                                    cfg_bin,
                                    "--format",
                                    "JSON",
                                    "-e",
                                    ecid_to_decimal(cfg_ecid),
                                    "get",
                                    "serialNumber",
                                    "firmwareVersion",
                                    "buildVersion",
                                    "activationState",
                                    "name",
                                ],
                                timeout=4.5,
                            )
                            if rc_g == 0 and out_g.strip():
                                try:
                                    g_json = json.loads(out_g)
                                    g_out = g_json.get("Output", {}) if isinstance(g_json, dict) else {}
                                    for _, props in g_out.items():
                                        if not isinstance(props, dict):
                                            continue
                                        if props.get("serialNumber"):
                                            _set_serial(str(props["serialNumber"]), "live_recovery")
                                            found_count += 1
                                        if props.get("firmwareVersion"):
                                            merged["osVersion"] = str(props["firmwareVersion"])
                                            found_count += 1
                                        if props.get("buildVersion"):
                                            merged["buildVersion"] = str(props["buildVersion"])
                                            found_count += 1
                                        if props.get("activationState"):
                                            merged["activationState"] = str(props["activationState"])
                                            found_count += 1
                                        if props.get("name"):
                                            merged["deviceName"] = str(props["name"])
                                except Exception:
                                    pass
                            await _emit("dfu_recovery", f"cfgutil matched ECID={cfg_ecid} ({merged['productType']})", "success")
                            break
                    except Exception as exc:
                        await _emit("dfu_recovery", f"cfgutil JSON parse warning: {exc}", "warn")
            else:
                await _emit("dfu_recovery", "Apple Configurator cfgutil not found; skipping cfgutil probe.")

            stage_map["dfu_recovery"]["durationMs"] = int((time.monotonic() - t0) * 1000)
            stage_map["dfu_recovery"]["fieldsFoundCount"] = found_count
            stage_map["dfu_recovery"]["status"] = "completed" if found_count > 0 else "skipped"
            stage_map["dfu_recovery"]["summary"] = (
                f"Extracted {found_count} DFU/Recovery attributes"
                if found_count > 0
                else "No DFU or Recovery device answered irecovery/cfgutil"
            )

        # Compute interim hardware architecture so unsupported probes never send invalid signals to Macs / T2
        tracked_hint = next(
            (
                d
                for d in (state.get("devices") or [])
                if (target_ecid and d.get("ecid") == target_ecid)
                or (merged["ecid"] and d.get("ecid") == merged["ecid"])
            ),
            (state.get("devices") or [None])[0] if (not target_ecid and not merged["ecid"]) else None,
        )
        interim_chip = merged.get("chipId") or (tracked_hint.get("chipId") if tracked_hint else "")
        interim_ptype = merged.get("productType") or (tracked_hint.get("productType") if tracked_hint else "")
        interim_mname = merged.get("modelName") or (tracked_hint.get("modelName") if tracked_hint else "")
        interim_mode = merged.get("mode") if merged.get("mode") not in ("", "Unknown") else ((tracked_hint or {}).get("mode") or "Unknown")
        interim_arch = classify_apple_device_hardware(interim_chip, interim_ptype, interim_mname)["architecture"]

        # ------------------------------------------------------------------
        # Stage 2: Normal Mode & USB Bus (ideviceinfo, system_profiler, ioreg)
        # ------------------------------------------------------------------
        if probe_flags["normal_usb"] and interim_arch in ("ibridge_t2", "apple_silicon") and interim_mode in ("DFU", "Recovery"):
            stage_map["normal_usb"]["status"] = "skipped"
            stage_map["normal_usb"]["durationMs"] = 0
            stage_map["normal_usb"]["fieldsFoundCount"] = 0
            stage_map["normal_usb"]["summary"] = "Skipped — not applicable for Mac DFU target"
            await _emit("normal_usb", stage_map["normal_usb"]["summary"])
        elif probe_flags["normal_usb"]:
            t0 = time.monotonic()
            stage_map["normal_usb"]["status"] = "running"
            found_count = 0
            await _emit("normal_usb", "Querying usbmuxd (ideviceinfo) & macOS USB bus (system_profiler / ioreg)...")

            idevice_id_bin = resolve_tool_binary("idevice_id")
            ideviceinfo_bin = resolve_tool_binary("ideviceinfo")
            if idevice_id_bin and ideviceinfo_bin:
                rc, out, _ = await run_cmd([idevice_id_bin, "-l"], timeout=4.0)
                if rc == 0 and out.strip():
                    udids = [ln.strip() for ln in out.splitlines() if re.match(r"^[A-Za-z0-9_-]{8,64}$", ln.strip())]
                    for u in udids[:4]:
                        rc2, info_out, _ = await run_cmd([ideviceinfo_bin, "-u", u], timeout=4.5)
                        if rc2 != 0 or not info_out.strip():
                            continue
                        kv = {}
                        for ln in info_out.splitlines():
                            if ":" in ln:
                                k, v = ln.split(":", 1)
                                kv[k.strip()] = v.strip()
                        idev_ecid = normalize_ecid(kv.get("UniqueChipID"), base_hint=10)
                        if target_ecid and idev_ecid and idev_ecid != target_ecid:
                            continue
                        if merged["ecid"] and idev_ecid and idev_ecid != merged["ecid"]:
                            continue
                        merged["rawSources"].append("ideviceinfo")
                        if idev_ecid:
                            merged["ecid"] = idev_ecid
                            merged["ecidDecimal"] = ecid_to_decimal(idev_ecid)
                        merged["udid"] = u
                        merged["mode"] = "Normal"
                        if kv.get("SerialNumber"):
                            _set_serial(kv["SerialNumber"], "live_normal")
                            found_count += 1
                        if kv.get("ProductType"):
                            merged["productType"] = kv["ProductType"]
                            found_count += 1
                        if kv.get("ProductVersion"):
                            merged["osVersion"] = kv["ProductVersion"]
                            found_count += 1
                        if kv.get("BuildVersion"):
                            merged["buildVersion"] = kv["BuildVersion"]
                            found_count += 1
                        if kv.get("ActivationState"):
                            merged["activationState"] = kv["ActivationState"]
                            found_count += 1
                        if kv.get("HardwarePlatform"):
                            merged["hardwarePlatform"] = kv["HardwarePlatform"]
                            found_count += 1
                        if kv.get("HardwareModel"):
                            merged["hardwareModel"] = kv["HardwareModel"]
                        if kv.get("CPUArchitecture"):
                            merged["cpuArchitecture"] = kv["CPUArchitecture"]
                        if kv.get("DeviceName"):
                            merged["deviceName"] = kv["DeviceName"]
                        if kv.get("ModelNumber"):
                            merged["modelNumber"] = kv["ModelNumber"]
                        if kv.get("RegionInfo"):
                            merged["regionInfo"] = kv["RegionInfo"]
                        if kv.get("ChipID"):
                            merged["chipId"] = normalize_chip_id(kv["ChipID"], base_hint=10)
                        if kv.get("BoardId"):
                            merged["boardId"] = normalize_board_id(kv["BoardId"], base_hint=10)
                        await _emit(
                            "normal_usb",
                            f"ideviceinfo read Serial={merged['serialNumber'] or 'N/A'} OS={merged['osVersion'] or 'N/A'} ({merged['buildVersion'] or 'N/A'})",
                            "success",
                        )
                        break

            if IS_MACOS:
                rc_sp, out_sp, _ = await run_cmd(["/usr/sbin/system_profiler", "SPUSBDataType", "-json"], timeout=6.0)
                if rc_sp == 0 and out_sp.strip():
                    try:
                        sp = json.loads(out_sp)
                        usb_nodes: list[dict[str, Any]] = []
                        walk_usb_items(sp.get("SPUSBDataType", []), usb_nodes)
                        for node in usb_nodes:
                            name = str(node.get("_name", ""))
                            pid = str(node.get("product_id", "")).lower()
                            serial_str = str(node.get("serial_num", ""))
                            is_dfu = "dfu" in name.lower() or "0x1227" in pid or "0x1222" in pid
                            is_rec = "recovery" in name.lower() or "0x1281" in pid or "0x1881" in pid
                            if not (is_dfu or is_rec):
                                continue
                            ecid_m = re.search(r"ECID:([0-9A-Fa-f]+)", serial_str)
                            node_ecid = normalize_ecid(ecid_m.group(1), base_hint=16) if ecid_m else None
                            if target_ecid and node_ecid and node_ecid != target_ecid:
                                continue
                            if merged["ecid"] and node_ecid and node_ecid != merged["ecid"]:
                                continue
                            merged["rawSources"].append("system_profiler SPUSBDataType")
                            if node_ecid and not merged["ecid"]:
                                merged["ecid"] = node_ecid
                                merged["ecidDecimal"] = ecid_to_decimal(node_ecid)
                            if node.get("location_id") and not merged["usbLocation"]:
                                merged["usbLocation"] = str(node["location_id"])
                            cpid_m = re.search(r"CPID:([0-9A-Fa-f]+)", serial_str)
                            bdid_m = re.search(r"BDID:([0-9A-Fa-f]+)", serial_str)
                            srnm_m = re.search(r"SRNM:\[([A-Za-z0-9-]+)\]", serial_str)
                            srtg_m = re.search(r"SRTG:\[([^\]]+)\]", serial_str)
                            if cpid_m and not merged["chipId"]:
                                merged["chipId"] = normalize_chip_id(cpid_m.group(1), base_hint=16)
                                found_count += 1
                            if bdid_m and not merged["boardId"]:
                                merged["boardId"] = normalize_board_id(bdid_m.group(1), base_hint=16)
                                found_count += 1
                            if srnm_m:
                                _set_serial(srnm_m.group(1), "live_recovery")
                                found_count += 1
                            if srtg_m:
                                merged["bootromRegisters"]["srtg"] = srtg_m.group(1)
                                found_count += 1
                            for reg_k in ("CPFM", "SCEP", "SDOM", "IBFL", "CPRV"):
                                rm = re.search(rf"{reg_k}:([0-9A-Fa-f]+)", serial_str)
                                if rm and reg_k.lower() not in merged["bootromRegisters"]:
                                    merged["bootromRegisters"][reg_k.lower()] = f"0x{rm.group(1).upper()}"
                                    found_count += 1
                            await _emit("normal_usb", f"system_profiler matched USB descriptor ({pid or name})", "success")
                            break
                    except Exception:
                        pass

                # Quick non-blocking ioreg USB descriptor check for Apple vendor 0x05ac
                rc_io, out_io, _ = await run_cmd(["/usr/sbin/ioreg", "-p", "IOUSB", "-l", "-w", "0"], timeout=4.5)
                if rc_io == 0 and out_io:
                    m_ibridge = re.search(r"iBridge[0-9],[0-9]+", out_io)
                    if m_ibridge and not merged["productType"]:
                        merged["productType"] = m_ibridge.group(0)
                        found_count += 1
                    m_bridge_ver = re.search(r"BridgeOS\s*([0-9]+\.[0-9]+(?:\.[0-9]+)?)", out_io, re.IGNORECASE)
                    if m_bridge_ver and not merged["bridgeOsVersion"]:
                        merged["bridgeOsVersion"] = m_bridge_ver.group(1)
                        found_count += 1

            stage_map["normal_usb"]["durationMs"] = int((time.monotonic() - t0) * 1000)
            stage_map["normal_usb"]["fieldsFoundCount"] = found_count
            stage_map["normal_usb"]["status"] = "completed" if found_count > 0 else "skipped"
            stage_map["normal_usb"]["summary"] = (
                f"Collected {found_count} Normal-mode / USB bus fields"
                if found_count > 0
                else "No Normal-mode usbmuxd session active (device may be in DFU)"
            )

        # Refresh interim architecture in case Stage 2 discovered a T2 / Apple Silicon USB descriptor
        if interim_arch == "unknown" and (merged.get("chipId") or merged.get("productType")):
            interim_arch = classify_apple_device_hardware(
                merged.get("chipId"),
                merged.get("productType"),
                merged.get("modelName"),
            )["architecture"]

        # ------------------------------------------------------------------
        # Stage 3: USB-C Serial Debug Console (buffered frames + optional read)
        # ------------------------------------------------------------------
        if probe_flags["serial_uart"] and interim_arch == "ibridge_t2":
            stage_map["serial_uart"]["status"] = "skipped"
            stage_map["serial_uart"]["durationMs"] = 0
            stage_map["serial_uart"]["fieldsFoundCount"] = 0
            stage_map["serial_uart"]["summary"] = "Skipped — Intel T2 does not expose 1.2V SBU UART"
            await _emit("serial_uart", stage_map["serial_uart"]["summary"])
        elif probe_flags["serial_uart"]:
            t0 = time.monotonic()
            stage_map["serial_uart"]["status"] = "running"
            found_count = 0
            recent_lines = list(state.get("serial_recent_lines") or [])
            await _emit("serial_uart", f"Scanning {len(recent_lines)} buffered UART frames & checking serial ports...")

            uart_sn = _extract_serial_from_lines(recent_lines)
            if uart_sn:
                _set_serial(uart_sn, "live_serial")
                found_count += 1
                merged["rawSources"].append("serial_uart_buffer")
                await _emit("serial_uart", f"Extracted Serial Number {uart_sn} from live UART buffer.", "success")

            for ln in reversed(recent_lines[-120:]):
                if not merged["bridgeOsVersion"]:
                    m_bv = re.search(r"BridgeOS[:\s]+([0-9]+\.[0-9]+(?:\.[0-9]+)?)", ln, re.IGNORECASE)
                    if m_bv:
                        merged["bridgeOsVersion"] = m_bv.group(1)
                        found_count += 1

            ports = detect_serial_ports()
            port_details_map = {d["path"]: d for d in detect_serial_port_details()}
            selected_serial = req.serialPort.strip() if req.serialPort else (ports[0] if ports else None)
            is_verified_apple_debug = bool(
                selected_serial
                and (
                    "debug-console" in selected_serial.lower()
                    or port_details_map.get(selected_serial, {}).get("isAppleDebug", False)
                )
            )
            do_active_tx = bool(req.allowActiveSerialTx and (bool(req.serialPort) or is_verified_apple_debug))
            if selected_serial and not state.get("serial_active") and serial is not None:
                mode_desc = "active TX (printenv / syscfg)" if do_active_tx else "passive read-only listen"
                await _emit("serial_uart", f"Probing attached serial console {selected_serial} ({mode_desc})...")
                try:
                    def _probe_uart_sync(port_path: str, active_tx: bool) -> list[str]:
                        captured: list[str] = []
                        with serial.Serial(port_path, 115200, timeout=0.4, write_timeout=0.6) as ser:
                            if active_tx:
                                ser.reset_input_buffer()
                                ser.write(b"\r\n")
                                ser.flush()
                                time.sleep(0.25)
                                for cmd_bytes in (b"printenv\r\n", b"syscfg print SrNm\r\n"):
                                    ser.write(cmd_bytes)
                                    ser.flush()
                                    deadline = time.monotonic() + 0.7
                                    while time.monotonic() < deadline:
                                        raw_line = ser.readline()
                                        if not raw_line:
                                            break
                                        text = raw_line.decode("utf-8", errors="replace").strip()
                                        if text:
                                            captured.append(text)
                            else:
                                # Strict passive read-only listening: never transmit bytes to an unknown serial device
                                deadline = time.monotonic() + 0.8
                                while time.monotonic() < deadline:
                                    raw_line = ser.readline()
                                    if not raw_line:
                                        break
                                    text = raw_line.decode("utf-8", errors="replace").strip()
                                    if text:
                                        captured.append(text)
                        return captured

                    uart_out = await asyncio.to_thread(_probe_uart_sync, selected_serial, do_active_tx)
                    if uart_out:
                        merged["rawSources"].append(f"uart:{selected_serial}")
                        sn_live = _extract_serial_from_lines(uart_out)
                        if sn_live:
                            _set_serial(sn_live, "live_serial")
                            found_count += 1
                            await _emit("serial_uart", f"Read Serial Number {sn_live} directly from {selected_serial}.", "success")
                        else:
                            await _emit("serial_uart", f"Captured {len(uart_out)} lines from {selected_serial} (no SrNm key returned).")
                    else:
                        await _emit("serial_uart", f"Port {selected_serial} opened cleanly but produced no immediate console response.")
                except Exception as exc:
                    await _emit("serial_uart", f"Serial probe skipped on {selected_serial}: {exc}", "warn")
            elif not selected_serial and not recent_lines:
                await _emit("serial_uart", "No /dev/cu.debug-console or USB serial debug adapter detected.")

            stage_map["serial_uart"]["durationMs"] = int((time.monotonic() - t0) * 1000)
            stage_map["serial_uart"]["fieldsFoundCount"] = found_count
            if found_count > 0:
                stage_map["serial_uart"]["status"] = "completed"
                stage_map["serial_uart"]["summary"] = f"Extracted {found_count} field(s) from USB-C serial console"
            else:
                stage_map["serial_uart"]["status"] = "skipped"
                stage_map["serial_uart"]["summary"] = (
                    "Serial port checked; no readable serial output"
                    if selected_serial
                    else "No USB-C serial console attached"
                )

        # Fallback: if no live device answered Probes 1-3, check currently tracked state devices
        if not merged["ecid"] and state.get("devices"):
            fallback_dev = next(
                (d for d in state["devices"] if target_ecid and d.get("ecid") == target_ecid),
                state["devices"][0],
            )
            if fallback_dev and fallback_dev.get("ecid"):
                merged["ecid"] = fallback_dev["ecid"]
                merged["ecidDecimal"] = ecid_to_decimal(fallback_dev["ecid"])
                merged["productType"] = merged["productType"] or fallback_dev.get("productType", "")
                merged["modelName"] = merged["modelName"] or fallback_dev.get("modelName", "")
                merged["chipId"] = merged["chipId"] or fallback_dev.get("chipId", "")
                merged["boardId"] = merged["boardId"] or fallback_dev.get("boardId", "")
                merged["udid"] = merged["udid"] or fallback_dev.get("udid", "")
                merged["mode"] = fallback_dev.get("mode", merged["mode"])

        # ------------------------------------------------------------------
        # Stage 4: ECID Database Cache Lookup & Non-Destructive Merge
        # ------------------------------------------------------------------
        if probe_flags["ecid_cache"]:
            t0 = time.monotonic()
            stage_map["ecid_cache"]["status"] = "running"
            found_count = 0
            if merged["ecid"]:
                await _emit("ecid_cache", f"Looking up cached records for ECID {merged['ecid']}...")
                rec = await device_db.get_record(merged["ecid"])
                if rec:
                    if rec.get("serialNumber"):
                        _set_serial(str(rec["serialNumber"]), "cached")
                        found_count += 1
                    if rec.get("productType") and not merged["productType"]:
                        merged["productType"] = str(rec["productType"])
                    if rec.get("modelName") and not merged["modelName"]:
                        merged["modelName"] = str(rec["modelName"])
                    if rec.get("chipId") and not merged["chipId"]:
                        merged["chipId"] = str(rec["chipId"])
                    if rec.get("boardId") and not merged["boardId"]:
                        merged["boardId"] = str(rec["boardId"])
                    if rec.get("udid") and not merged["udid"]:
                        merged["udid"] = str(rec["udid"])
                    await _emit(
                        "ecid_cache",
                        f"Matched ECID record ({rec.get('sessionCount', 0)} past sessions · cached SN: {rec.get('serialNumber') or 'none'}).",
                        "success",
                    )
                else:
                    await _emit("ecid_cache", f"First diagnostic pull for ECID {merged['ecid']}; creating new local record.")
            else:
                await _emit("ecid_cache", "No target ECID detected across USB probes; skipping ECID lookup.", "warn")

            stage_map["ecid_cache"]["durationMs"] = int((time.monotonic() - t0) * 1000)
            stage_map["ecid_cache"]["fieldsFoundCount"] = found_count
            stage_map["ecid_cache"]["status"] = "completed" if merged["ecid"] else "skipped"
            stage_map["ecid_cache"]["summary"] = (
                f"Merged ECID cache ({'serial auto-filled' if merged['serialSource'] == 'cached' else 'synced'})"
                if merged["ecid"]
                else "No ECID available for cache lookup"
            )

    # Classify hardware architecture & human model name
    hw = classify_apple_device_hardware(
        merged.get("chipId", ""),
        merged.get("productType", ""),
        merged.get("modelName", ""),
    )
    merged["architecture"] = hw["architecture"]
    merged["chipFamily"] = hw["chipFamily"]
    merged["requiredFirmwareKind"] = hw["requiredFirmwareKind"]
    if not merged["modelName"] or merged["modelName"] == "Unknown":
        merged["modelName"] = APPLE_MODEL_MAP.get(merged.get("productType", ""), hw.get("chipFamily") or "Apple MacBook")
    elif merged.get("productType") in APPLE_MODEL_MAP:
        merged["modelName"] = APPLE_MODEL_MAP[merged["productType"]]
    merged["workflowProfile"] = build_device_workflow_profile(merged)

    # Persist merged snapshot to ECID device database and session log
    saved_log_file: Optional[str] = None
    if merged["ecid"]:
        live_serial = merged["serialNumber"] if str(merged["serialSource"]).startswith("live_") else ""
        await device_db.upsert_seen_device(
            ecid=merged["ecid"],
            product_type=merged["productType"] or "Unknown",
            model_name=merged["modelName"] or "Apple Device",
            chip_id=merged["chipId"],
            board_id=merged["boardId"],
            udid=merged["udid"],
            live_serial=live_serial,
        )
        summary_line = (
            f"Info Pull ({merged['mode']}): {merged['modelName']} · {merged['chipFamily']} "
            f"· SN: {merged['serialNumber'] or 'Not Exposed'} ({merged['serialSource']})"
        )
        detail_lines = [
            f"Pull ID: {pull_id}",
            f"Model: {merged['modelName']} ({merged['productType'] or 'Unknown'})",
            f"Chipset: {merged['chipFamily']} ({merged['chipId'] or 'N/A'}) · Board ID: {merged['boardId'] or 'N/A'}",
            f"ECID: {merged['ecid']} (Dec: {merged['ecidDecimal']})",
            f"Serial Number: {merged['serialNumber'] or 'Not Exposed in DFU'} [source={merged['serialSource']}]",
            f"UDID: {merged['udid'] or 'N/A'} · Mode: {merged['mode']}",
        ]
        if merged["osVersion"] or merged["buildVersion"]:
            detail_lines.append(f"OS / Build: {merged['osVersion'] or '—'} ({merged['buildVersion'] or '—'})")
        if merged["bootromRegisters"]:
            detail_lines.append(
                "BootROM Registers: "
                + ", ".join(f"{k.upper()}={v}" for k, v in merged["bootromRegisters"].items())
            )
        detail_lines.extend(logs[-25:])

        updated_rec = await device_db.append_history(
            ecid=merged["ecid"],
            action="info_pull",
            status="success",
            summary=summary_line,
            build_id=merged["buildVersion"] or None,
            detail_lines=detail_lines,
        )
        saved_log_file = updated_rec.get("activeSessionLogFile")

    completed_iso = utc_now_iso()
    await _emit(
        "system",
        (
            f"Hardware Info Pull complete for {merged['ecid'] or 'No Device'} "
            f"(SN: {merged['serialNumber'] or 'Not Exposed'} · source: {merged['serialSource']})."
        ),
        "success" if merged["ecid"] else "warn",
        done=True,
    )

    return {
        "pullId": pull_id,
        "timestamp": completed_iso,
        "startedAt": started_iso,
        "detected": bool(merged["ecid"]),
        "savedLogFile": saved_log_file,
        "stages": stages,
        "logs": logs,
        **merged,
    }



# ------------------------------------------------------------------------------
# Local IPSW Cache, System Hard-Drive Auto-Discovery & Apple API Resolver
# ------------------------------------------------------------------------------
REMOTE_CATALOG_TTL_SEC = 600.0
APPLE_MESU_MACOS_CATALOG_URL = (
    "https://mesu.apple.com/assets/macos/com_apple_MobileAsset_MacSoftwareUpdate/"
    "com_apple_MobileAsset_MacSoftwareUpdate.xml"
)


async def _fetch_apple_mesu_universal_mac_fallback(
    session: aiohttp.ClientSession,
) -> Optional[dict[str, Any]]:
    """
    Direct official Apple MESU XML catalog fallback for UniversalMac IPSWs
    in case api.ipsw.me is unreachable or rate-limited.
    """
    try:
        async with session.get(APPLE_MESU_MACOS_CATALOG_URL) as resp:
            if resp.status != 200:
                return None
            raw = await resp.read()
            parsed = plistlib.loads(raw)
            assets = parsed.get("Assets") if isinstance(parsed, dict) else None
            if not isinstance(assets, list):
                return None
            candidates: list[dict[str, Any]] = []
            for asset in assets:
                if not isinstance(asset, dict):
                    continue
                base_url = str(asset.get("__BaseURL") or "")
                rel_path = str(asset.get("__RelativePath") or "")
                full_url = f"{base_url}{rel_path}"
                if not full_url.lower().endswith(".ipsw"):
                    continue
                try:
                    safe_url = validate_firmware_url(full_url)
                except HTTPException:
                    continue
                ver = str(asset.get("OSVersion") or asset.get("ProductVersion") or "")
                bld = str(asset.get("Build") or "")
                size_bytes = int(asset.get("_DownloadSize") or 0)
                if ver and bld:
                    candidates.append(
                        {
                            "identifier": "UniversalMac",
                            "version": ver,
                            "buildId": bld,
                            "url": safe_url,
                            "sha1": "",
                            "sha256": "",
                            "sizeBytes": size_bytes,
                            "releaseDate": str(asset.get("PostingDate") or ""),
                            "signed": True,
                            "source": "Apple MESU Official Catalog",
                        }
                    )
            if not candidates:
                return None
            candidates.sort(key=parse_version_sort_key, reverse=True)
            return candidates[0]
    except Exception:
        return None


async def fetch_apple_latest_firmware(
    identifier: str,
    firmware_kind: Optional[str] = None,
    force_refresh: bool = False,
) -> tuple[Optional[dict[str, Any]], Optional[str]]:
    inferred_kind = firmware_kind
    if not inferred_kind:
        hw = classify_apple_device_hardware(None, identifier, None)
        inferred_kind = hw["requiredFirmwareKind"]

    cache_key = f"{inferred_kind}:{identifier}"
    catalog_cache: dict[str, dict[str, Any]] = state.setdefault("remote_catalog_cache", {})
    if not force_refresh and cache_key in catalog_cache:
        entry = catalog_cache[cache_key]
        if time.monotonic() - float(entry.get("ts", 0.0)) < REMOTE_CATALOG_TTL_SEC:
            return dict(entry["data"]), None

    candidates = [identifier]
    if inferred_kind == "ibridge" or identifier.startswith("iBridge"):
        for fb in ("iBridge2,14", "iBridge2,16", "iBridge2,19", "iBridge2,1"):
            if fb not in candidates:
                candidates.append(fb)
    elif inferred_kind == "universal_mac" or any(identifier.startswith(p) for p in APPLE_SILICON_PREFIXES):
        for fb in ("Mac15,6", "Mac14,2", "MacBookAir10,1"):
            if fb not in candidates:
                candidates.append(fb)

    last_err: Optional[str] = None
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=14)) as session:
            for cand in candidates:
                if not IDENTIFIER_RE.match(cand):
                    continue
                url = f"https://api.ipsw.me/v4/device/{cand}?type=ipsw"
                try:
                    async with session.get(url) as resp:
                        if resp.status != 200:
                            last_err = f"Apple catalog returned HTTP {resp.status} for {cand}"
                            continue
                        data = await resp.json()
                except Exception as req_exc:
                    last_err = f"Catalog lookup error for {cand}: {req_exc}"
                    continue

                firmwares = [fw for fw in data.get("firmwares", []) if fw.get("signed") is True]
                if not firmwares:
                    last_err = f"No signed IPSW returned by Apple catalog for {cand}"
                    continue

                # Sort strictly by version + release date so we always select the newest authentic signed build
                firmwares.sort(
                    key=lambda fw: (
                        tuple(
                            int(x)
                            for x in (re.findall(r"\d+", str(fw.get("version") or "0"))[:4] + ["0", "0", "0", "0"])[:4]
                        ),
                        str(fw.get("releasedate") or ""),
                    ),
                    reverse=True,
                )

                for latest in firmwares:
                    raw_fw_url = str(latest.get("url") or "").strip()
                    try:
                        validated_fw_url = validate_firmware_url(raw_fw_url)
                    except HTTPException:
                        continue
                    resolved = {
                        "identifier": cand,
                        "version": str(latest.get("version", "")),
                        "buildId": str(latest.get("buildid", "")),
                        "url": validated_fw_url,
                        "sha1": str(latest.get("sha1sum", "")),
                        "sha256": str(latest.get("sha256sum", "")),
                        "sizeBytes": int(latest.get("filesize", 0) or 0),
                        "releaseDate": str(latest.get("releasedate", "")),
                        "signed": True,
                        "source": "Apple Signed Server (ipsw.me + Apple CDN)",
                    }
                    catalog_cache[cache_key] = {"ts": time.monotonic(), "data": resolved}
                    return dict(resolved), None

            # Official Apple MESU XML fallback for Apple Silicon UniversalMac
            if inferred_kind == "universal_mac":
                mesu_fw = await _fetch_apple_mesu_universal_mac_fallback(session)
                if mesu_fw:
                    catalog_cache[cache_key] = {"ts": time.monotonic(), "data": mesu_fw}
                    return dict(mesu_fw), None

        return None, last_err or f"No signed IPSW returned by Apple servers for {identifier}"
    except Exception as exc:
        return None, f"Offline or unreachable: {exc}"


async def _open_validated_apple_download(
    session: aiohttp.ClientSession,
    initial_url: str,
    max_redirects: int = 5,
    headers: Optional[dict[str, str]] = None,
) -> aiohttp.ClientResponse:
    """
    Follow HTTP redirects manually while validating EVERY hop against ALLOWED_FIRMWARE_HOSTS
    (supporting relative redirects via urljoin) and requiring final binary downloads to come
    from official Apple CDN domains.
    """
    current_url = validate_firmware_url(initial_url, allow_ipsw_me=True)
    for _ in range(max_redirects + 1):
        resp = await session.get(current_url, allow_redirects=False, headers=headers)
        if resp.status in (301, 302, 303, 307, 308):
            location = resp.headers.get("Location")
            await resp.release()
            if not location:
                raise RuntimeError("Upstream redirect missing Location header.")
            resolved_next = urljoin(current_url, location)
            current_url = validate_firmware_url(resolved_next, allow_ipsw_me=True)
            continue
        # Final binary response must come from an Apple CDN host (api.ipsw.me is only allowed as redirector/metadata)
        validate_firmware_url(current_url, allow_ipsw_me=False)
        return resp
    raise RuntimeError("Exceeded maximum redirect hops while contacting Apple CDN.")


def purge_old_ipsw_builds(
    new_dest_path: Path,
    identifier: str,
    new_kind: str,
    pinned_files: Optional[list[str]] = None,
) -> list[str]:
    """
    Remove superseded IPSW builds from IPSW_CACHE_DIR while strictly respecting pinned files
    and exact device identifiers for non-Mac (iOS/iPadOS) firmware.
    """
    pinned_set = set(pinned_files if pinned_files is not None else load_settings().get("pinnedIpswFiles", []))
    removed: list[str] = []
    for old_file in IPSW_CACHE_DIR.glob("*.ipsw"):
        if old_file.name == new_dest_path.name:
            continue
        if old_file.name in pinned_set:
            continue
        old_kind = classify_ipsw_firmware_kind(old_file.name, "", [])
        if new_kind in ("ibridge", "universal_mac"):
            same_family = old_kind == new_kind
        else:
            # Match exact identifier prefix (e.g., iPhone16,2_ or iPhone16,2-), never identifier.split(',')[0]
            same_family = bool(
                identifier
                and (old_file.name.startswith(f"{identifier}_") or old_file.name.startswith(f"{identifier}-"))
            )
        if same_family:
            try:
                old_file.unlink()
                removed.append(old_file.name)
            except Exception:
                pass
    return removed


def _compute_file_hashes_sync(file_path: Path) -> tuple[str, str]:
    sha1 = hashlib.sha1()
    sha256 = hashlib.sha256()
    with file_path.open("rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            sha1.update(chunk)
            sha256.update(chunk)
    return sha1.hexdigest().lower(), sha256.hexdigest().lower()


def start_ipsw_download_task(
    identifier: str,
    url: str,
    version: str,
    build_id: str,
    sha1_expected: Optional[str],
    purge_old_builds: bool,
    firmware_kind_hint: Optional[str] = None,
    background: bool = False,
    sha256_expected: Optional[str] = None,
) -> tuple[str, str]:
    validated_url = validate_firmware_url(url)
    parsed_name = Path(urlparse(validated_url).path).name
    if not parsed_name.endswith(".ipsw") or not SAFE_FILENAME_RE.match(parsed_name):
        safe_id = re.sub(r"[^A-Za-z0-9._-]", "_", identifier)
        safe_ver = re.sub(r"[^A-Za-z0-9._-]", "_", version)
        safe_bld = re.sub(r"[^A-Za-z0-9._-]", "_", build_id)
        parsed_name = f"{safe_id}_{safe_ver}_{safe_bld}_Restore.ipsw"

    dest_path = validate_safe_path(IPSW_CACHE_DIR, parsed_name, ".ipsw")
    fw_kind = firmware_kind_hint or classify_ipsw_firmware_kind(parsed_name, identifier, [])

    # Deduplicate: if this exact file or firmwareKind is already downloading, reuse that active task
    existing_dl = _find_active_download_for_kind(fw_kind, filename=parsed_name)
    if existing_dl:
        return str(existing_dl["jobId"]), str(existing_dl["filename"])

    job_id = f"dl-{str(uuid.uuid4())[:8]}"
    dl_record: dict[str, Any] = {
        "jobId": job_id,
        "identifier": identifier,
        "filename": parsed_name,
        "firmwareKind": fw_kind,
        "version": version,
        "buildId": build_id,
        "progressPercent": 0,
        "status": "running",
        "error": None,
        "destPath": str(dest_path),
        "task": None,
    }
    state.setdefault("active_downloads", {})[job_id] = dl_record

    # Do not overwrite an actively running restore/revive/dfu job in state["active_job"]
    cur_job = state.get("active_job")
    busy_with_flash = (
        cur_job is not None
        and cur_job.get("status") == "running"
        and cur_job.get("mode") in ("dfu", "revive", "restore")
    )
    if not busy_with_flash:
        state["active_job"] = {
            "jobId": job_id,
            "ecid": identifier,
            "mode": "download",
            "stage": "Downloading IPSW",
            "stageKey": None,
            "startedAt": utc_now_iso(),
            "progressPercent": 0,
            "toolUsed": "Apple CDN",
            "status": "running",
            "logs": [],
        }

    async def _run_download() -> None:
        tmp_path = dest_path.with_suffix(".ipsw.part")
        delete_part_on_fail = True
        sleep_token = _acquire_sleep_assertion(f"ipsw_download:{parsed_name}")
        try:
            resume_offset = tmp_path.stat().st_size if tmp_path.exists() else 0
            await emit_job_log(
                job_id,
                "Connecting to Apple CDN",
                2,
                (
                    f"Resuming {parsed_name} from {resume_offset / (1024**2):.1f} MB ({version} / {build_id})..."
                    if resume_offset > 0
                    else f"Downloading {parsed_name} ({version} / {build_id})..."
                ),
                "running",
                identifier,
                "download",
            )
            async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=None, sock_read=60)) as session:
                req_headers = {"Range": f"bytes={resume_offset}-"} if resume_offset > 0 else None
                resp = await _open_validated_apple_download(session, validated_url, headers=req_headers)
                if resp.status == 416 and resume_offset > 0:
                    await resp.release()
                    tmp_path.unlink(missing_ok=True)
                    resume_offset = 0
                    resp = await _open_validated_apple_download(session, validated_url)

                async with resp:
                    if resp.status not in (200, 206):
                        raise RuntimeError(f"Upstream download returned HTTP {resp.status}")
                    is_resumed = resp.status == 206 and resume_offset > 0
                    file_mode = "ab" if is_resumed else "wb"
                    downloaded = resume_offset if is_resumed else 0
                    content_len = int(resp.headers.get("Content-Length", "0") or "0")
                    total = downloaded + content_len if is_resumed else content_len
                    content_range = resp.headers.get("Content-Range", "")
                    if is_resumed and "/" in content_range:
                        try:
                            total = int(content_range.rsplit("/", 1)[-1])
                        except ValueError:
                            pass
                    last_reported = -5
                    delete_part_on_fail = False
                    with tmp_path.open(file_mode) as fh:
                        async for chunk in resp.content.iter_chunked(1024 * 1024):
                            fh.write(chunk)
                            downloaded += len(chunk)
                            if total > 0:
                                pct = min(98, int((downloaded / total) * 100))
                                dl_record["progressPercent"] = pct
                                if pct >= last_reported + 5:
                                    last_reported = pct
                                    gb_done = downloaded / (1024**3)
                                    gb_tot = total / (1024**3)
                                    if state["firmware_auto"].get("activeDownloadJobId") == job_id:
                                        await _update_firmware_auto_state(
                                            phase="downloading",
                                            downloadProgress=pct,
                                            message=f"Auto-downloading {parsed_name}: {gb_done:.2f} GB / {gb_tot:.2f} GB ({pct}%)",
                                        )
                                    await emit_job_log(
                                        job_id,
                                        "Downloading IPSW",
                                        pct,
                                        f"Cached {gb_done:.2f} GB / {gb_tot:.2f} GB ({pct}%)",
                                        "running",
                                        identifier,
                                        "download",
                                    )

            delete_part_on_fail = True
            computed_sha1, computed_sha256 = await asyncio.to_thread(_compute_file_hashes_sync, tmp_path)
            verified = True
            if sha256_expected and sha256_expected.strip():
                if not hmac.compare_digest(sha256_expected.strip().lower(), computed_sha256):
                    verified = False
                    raise RuntimeError(f"SHA256 mismatch: expected {sha256_expected}, got {computed_sha256}")
            elif sha1_expected and sha1_expected.strip():
                if not hmac.compare_digest(sha1_expected.strip().lower(), computed_sha1):
                    verified = False
                    raise RuntimeError(f"SHA1 mismatch: expected {sha1_expected}, got {computed_sha1}")

            is_zip = await asyncio.to_thread(zipfile.is_zipfile, tmp_path)
            if not is_zip:
                raise RuntimeError("Downloaded archive failed IPSW ZIP integrity check (corrupt or truncated file).")

            os.replace(tmp_path, dest_path)

            new_kind = classify_ipsw_firmware_kind(dest_path.name, identifier, [])
            if purge_old_builds:
                purge_old_ipsw_builds(dest_path, identifier, new_kind)

            index = load_json_file(IPSW_META_FILE)
            entry = await asyncio.to_thread(inspect_ipsw_archive, dest_path, "Apple Signed Server Download")
            entry["identifier"] = identifier
            entry["version"] = version or entry.get("version", "Unknown")
            entry["buildId"] = build_id or entry.get("buildId", "Unknown")
            entry["sha1"] = computed_sha1
            entry["sha256"] = computed_sha256
            entry["verified"] = verified
            index[dest_path.name] = entry
            atomic_write_json(IPSW_META_FILE, index)
            cached_now = await asyncio.to_thread(load_ipsw_cache_list, True)

            # Immediately re-enrich connected devices with the newly cached IPSW
            for d in state.get("devices", []):
                _enrich_device_with_firmware_match(d, cached_now)

            dl_record["progressPercent"] = 100
            dl_record["status"] = "completed"
            await _update_firmware_auto_state(
                phase="ready",
                message=f"Verified & auto-selected {dest_path.name} (v{entry['version']} · {entry['buildId']}).",
                selectedFilename=dest_path.name,
                activeDownloadJobId=None,
                downloadProgress=100,
                updateAvailable=False,
            )

            await emit_job_log(
                job_id,
                "Cached & Verified",
                100,
                f"IPSW saved offline at ./ipsw_cache/{dest_path.name} (SHA1 + ZIP verified).",
                "completed",
                identifier,
                "download",
            )
        except Exception as exc:
            if delete_part_on_fail and tmp_path.exists():
                tmp_path.unlink(missing_ok=True)
            dl_record["status"] = "failed"
            dl_record["error"] = str(exc)
            if state["firmware_auto"].get("activeDownloadJobId") == job_id:
                await _update_firmware_auto_state(
                    phase="error",
                    message=f"Auto-download failed for {parsed_name}: {exc}",
                    activeDownloadJobId=None,
                    downloadProgress=0,
                )
            await emit_job_log(
                job_id,
                "Download Failed",
                100,
                f"IPSW download failed: {exc}",
                "failed",
                identifier,
                "download",
            )
        finally:
            _release_sleep_assertion(sleep_token)

    dl_task = asyncio.create_task(_run_download())
    dl_record["task"] = dl_task
    return job_id, parsed_name


@app.get("/api/ipsw/status")
async def ipsw_status(
    identifier: Optional[str] = Query(default=None),
    firmware_kind: Optional[Literal["ibridge", "universal_mac", "ios"]] = Query(default=None),
    check_online: bool = Query(default=False),
) -> dict[str, Any]:
    if identifier and not IDENTIFIER_RE.match(identifier):
        raise HTTPException(status_code=400, detail="Invalid Apple device identifier.")

    cached_files = await asyncio.to_thread(load_ipsw_cache_list)
    matching_cached = match_ipsw_for_identifier(cached_files, identifier, firmware_kind=firmware_kind)
    ibridge_files = [f for f in cached_files if f.get("firmwareKind") == "ibridge"]
    universal_files = [f for f in cached_files if f.get("firmwareKind") == "universal_mac"]

    remote_latest: Optional[dict[str, Any]] = None
    update_status: Literal["offline_cached", "up_to_date", "update_available", "no_local_cache"] = (
        "offline_cached" if matching_cached else "no_local_cache"
    )
    online_error: Optional[str] = None

    query_id = identifier
    if not query_id and firmware_kind == "ibridge":
        query_id = "iBridge2,14"
    elif not query_id and firmware_kind == "universal_mac":
        query_id = "MacBookAir10,1"

    if check_online and query_id:
        remote_latest, online_error = await fetch_apple_latest_firmware(
            query_id,
            firmware_kind=firmware_kind,
            force_refresh=True,
        )
    elif query_id:
        # Return cached remote catalog info instantly if already warmed in background
        inferred_k = firmware_kind or classify_apple_device_hardware(None, query_id, None)["requiredFirmwareKind"]
        cached_remote = state.get("remote_catalog_cache", {}).get(f"{inferred_k}:{query_id}")
        if cached_remote:
            remote_latest = dict(cached_remote["data"])

    if remote_latest:
        has_same_build = any(c.get("buildId") == remote_latest["buildId"] for c in cached_files)
        update_status = "up_to_date" if has_same_build else "update_available"

    active_dl_summary = [
        {
            "jobId": d["jobId"],
            "filename": d["filename"],
            "firmwareKind": d["firmwareKind"],
            "version": d["version"],
            "buildId": d["buildId"],
            "progressPercent": d["progressPercent"],
            "status": d["status"],
        }
        for d in state.get("active_downloads", {}).values()
        if d.get("status") == "running"
    ]

    return {
        "cacheDir": str(IPSW_CACHE_DIR),
        "files": cached_files,
        "matchingFiles": matching_cached,
        "ibridgeCount": len(ibridge_files),
        "universalMacCount": len(universal_files),
        "latestIbridge": ibridge_files[0] if ibridge_files else None,
        "latestUniversalMac": universal_files[0] if universal_files else None,
        "remoteLatest": remote_latest,
        "updateStatus": update_status,
        "onlineError": online_error,
        "firmwareAuto": dict(state["firmware_auto"]),
        "activeDownloads": active_dl_summary,
        "settings": load_settings(),
        "timestamp": utc_now_iso(),
    }


@app.get("/api/ipsw/system-scan")
@app.get("/api/ipsw/scan-system")
async def ipsw_system_scan(deep: bool = Query(default=True)) -> dict[str, Any]:
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(None, scan_macos_system_ipsws, deep)


@app.post("/api/ipsw/analyze-mac")
async def ipsw_analyze_whole_mac() -> dict[str, Any]:
    """
    Whole-MacBook Firmware Analyzer:
    Searches the entire MacBook (Spotlight + Configurator + Finder + Downloads/Desktop/Documents + Drive Walk)
    for ALL available iBridgeOS and UniversalMac restore IPSW versions and automatically pulls them into ./ipsw_cache/.
    """
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(None, pull_system_ipsw_files, None, "link", True)


@app.post("/api/ipsw/pull-system")
async def ipsw_pull_system(req: IpswPullSystemRequest) -> dict[str, Any]:
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(None, pull_system_ipsw_files, req.sourcePaths, req.mode, req.deepMacScan)


@app.post("/api/ipsw/auto-resolve")
async def ipsw_auto_resolve(req: IpswAutoResolveRequest) -> dict[str, Any]:
    if not IDENTIFIER_RE.match(req.identifier):
        raise HTTPException(status_code=400, detail="Invalid device identifier.")

    inferred_kind = req.firmwareKind
    if not inferred_kind:
        hw = classify_apple_device_hardware(None, req.identifier, None)
        inferred_kind = hw["requiredFirmwareKind"] if hw["requiredFirmwareKind"] in ("ibridge", "universal_mac", "ios") else None

    # Step 1: Check if a background download for this architecture is already running
    running_dl = _find_active_download_for_kind(inferred_kind)
    if running_dl:
        return {
            "resolution": "downloading_from_apple",
            "firmwareKind": inferred_kind,
            "message": f"Download already in progress: {running_dl['filename']} ({running_dl.get('progressPercent', 0)}%).",
            "jobId": running_dl["jobId"],
            "filename": running_dl["filename"],
            "firmwareAuto": dict(state["firmware_auto"]),
        }

    # Step 2: Check ./ipsw_cache/ (strictly filtered to inferred_kind) and compare against local MacBook folders
    cached = load_ipsw_cache_list(force=True)
    matches = match_ipsw_for_identifier(cached, req.identifier, firmware_kind=inferred_kind)
    if inferred_kind in ("ibridge", "universal_mac", "ios"):
        matches = [m for m in matches if m.get("firmwareKind") == inferred_kind]

    if matches and load_settings().get("autoPullSystemIpsw", True) and not state["demo_mode"]:
        loop = asyncio.get_running_loop()
        sys_scan_existing = await loop.run_in_executor(None, scan_macos_system_ipsws, True)
        sys_matches_existing = [
            m
            for m in match_ipsw_for_identifier(sys_scan_existing.get("discovered", []), req.identifier, firmware_kind=inferred_kind)
            if (not inferred_kind or m.get("firmwareKind") == inferred_kind)
        ]
        if sys_matches_existing and _compare_version_tuples(
            sys_matches_existing[0].get("version", ""), matches[0].get("version", "")
        ) > 0:
            pull_newer = await loop.run_in_executor(
                None,
                pull_system_ipsw_files,
                [sys_matches_existing[0]["sourcePath"]],
                "link",
                False,
                sys_scan_existing,
            )
            if pull_newer.get("pulled"):
                cached = load_ipsw_cache_list(force=True)
                matches = match_ipsw_for_identifier(cached, req.identifier, firmware_kind=inferred_kind)
                if inferred_kind in ("ibridge", "universal_mac", "ios"):
                    matches = [m for m in matches if m.get("firmwareKind") == inferred_kind]

    if matches:
        # Also check if a newer signed Apple version exists when autoUpdateFirmware is enabled
        api_id = "iBridge2,14" if inferred_kind == "ibridge" and not req.identifier.startswith("iBridge") else req.identifier
        remote, _ = await fetch_apple_latest_firmware(api_id, firmware_kind=inferred_kind)
        has_newer = False
        if remote and (matches[0].get("buildId") or "").lower() != (remote.get("buildId") or "").lower():
            if _compare_version_tuples(remote.get("version", ""), matches[0].get("version", "")) > 0:
                has_newer = True

        if has_newer and req.autoDownload and load_settings().get("autoUpdateFirmware", True) and not state["demo_mode"] and remote:
            job_id, filename = start_ipsw_download_task(
                identifier=remote["identifier"],
                url=remote["url"],
                version=remote["version"],
                build_id=remote["buildId"],
                sha1_expected=remote.get("sha1"),
                sha256_expected=remote.get("sha256"),
                purge_old_builds=req.purgeOldBuilds,
                firmware_kind_hint=inferred_kind,
                background=True,
            )
            return {
                "resolution": "downloading_from_apple",
                "firmwareKind": inferred_kind,
                "message": f"Cached {matches[0]['filename']} is ready; also auto-downloading newer signed Apple v{remote['version']} ({remote['buildId']}) in background.",
                "entry": matches[0],
                "selectedFile": matches[0],
                "jobId": job_id,
                "filename": filename,
                "remoteLatest": remote,
            }

        await _update_firmware_auto_state(
            phase="ready",
            message=f"Auto-selected cached IPSW {matches[0]['filename']} (v{matches[0].get('version', '?')}).",
            targetIdentifier=req.identifier,
            firmwareKind=inferred_kind,
            selectedFilename=matches[0]["filename"],
            remoteLatest=remote,
            updateAvailable=has_newer,
        )
        return {
            "resolution": "local_cache",
            "firmwareKind": inferred_kind,
            "message": f"Auto-selected cached {'iBridgeOS' if inferred_kind == 'ibridge' else 'UniversalMac' if inferred_kind == 'universal_mac' else 'matching'} IPSW: {matches[0]['filename']}",
            "entry": matches[0],
            "selectedFile": matches[0],
            "remoteLatest": remote,
        }

    # Step 3: Run Whole-MacBook Firmware Analyzer (Downloads + Desktop + Apple Configurator + Finder + custom folders) & pull newest matching firmwareKind
    loop = asyncio.get_running_loop()
    scan = await loop.run_in_executor(None, scan_macos_system_ipsws, True)
    sys_matches = [
        m
        for m in match_ipsw_for_identifier(scan["discovered"], req.identifier, firmware_kind=inferred_kind)
        if (not inferred_kind or m.get("firmwareKind") == inferred_kind)
    ]
    if sys_matches:
        pull_res = await loop.run_in_executor(
            None,
            pull_system_ipsw_files,
            [sys_matches[0]["sourcePath"]],
            "link",
            False,
            scan,
        )
        if pull_res["pulled"]:
            pulled_entry = pull_res["pulled"][0]
            await _update_firmware_auto_state(
                phase="ready",
                message=f"Pulled {pulled_entry['filename']} from {sys_matches[0]['source']}.",
                targetIdentifier=req.identifier,
                firmwareKind=inferred_kind,
                selectedFilename=pulled_entry["filename"],
            )
            return {
                "resolution": "pulled_from_macos",
                "firmwareKind": inferred_kind,
                "message": f"Found {sys_matches[0]['filename']} in {sys_matches[0]['source']} and pulled into ./ipsw_cache/ automatically.",
                "entry": pulled_entry,
                "selectedFile": pulled_entry,
            }

    # Step 4: Not found anywhere on MacBook — query signed Apple servers & download automatically
    api_identifier = "iBridge2,14" if inferred_kind == "ibridge" and not req.identifier.startswith("iBridge") else req.identifier
    remote, err = await fetch_apple_latest_firmware(api_identifier, firmware_kind=inferred_kind, force_refresh=True)
    if err or not remote:
        raise HTTPException(
            status_code=502,
            detail=err or f"No local IPSW found on MacBook and Apple signed servers could not resolve {api_identifier}.",
        )

    if req.autoDownload:
        job_id, filename = start_ipsw_download_task(
            identifier=remote["identifier"],
            url=remote["url"],
            version=remote["version"],
            build_id=remote["buildId"],
            sha1_expected=remote.get("sha1"),
            sha256_expected=remote.get("sha256"),
            purge_old_builds=req.purgeOldBuilds,
            firmware_kind_hint=inferred_kind,
            background=False,
        )
        await _update_firmware_auto_state(
            phase="downloading",
            message=f"Downloading authentic signed Apple build v{remote['version']} ({remote['buildId']}) -> {filename}...",
            targetIdentifier=req.identifier,
            firmwareKind=inferred_kind,
            selectedFilename=filename,
            activeDownloadJobId=job_id,
            downloadProgress=2,
            remoteLatest=remote,
            updateAvailable=True,
        )
        return {
            "resolution": "downloading_from_apple",
            "firmwareKind": inferred_kind,
            "message": f"Not found locally. Automatically downloading signed v{remote['version']} ({remote['buildId']}) from Apple servers.",
            "jobId": job_id,
            "filename": filename,
            "remoteLatest": remote,
        }

    return {
        "resolution": "remote_found",
        "firmwareKind": inferred_kind,
        "message": f"Found signed build v{remote['version']} ({remote['buildId']}) on Apple servers.",
        "remoteLatest": remote,
    }


@app.post("/api/ipsw/download")
async def download_ipsw(req: IpswDownloadRequest) -> dict[str, Any]:
    if not IDENTIFIER_RE.match(req.identifier):
        raise HTTPException(status_code=400, detail="Invalid device identifier.")
    job_id, parsed_name = start_ipsw_download_task(
        identifier=req.identifier,
        url=req.url,
        version=req.version,
        build_id=req.buildId,
        sha1_expected=req.sha1,
        sha256_expected=req.sha256,
        purge_old_builds=req.purgeOldBuilds,
    )
    return {"ok": True, "jobId": job_id, "filename": parsed_name}


@app.post("/api/ipsw/upload")
async def upload_ipsw(file: UploadFile = File(...)) -> dict[str, Any]:
    raw_name = Path(file.filename or "").name
    dest_path = validate_safe_path(IPSW_CACHE_DIR, raw_name, ".ipsw")
    tmp_path = dest_path.with_suffix(".ipsw.part")
    sha1 = hashlib.sha1()
    sha256 = hashlib.sha256()
    try:
        with tmp_path.open("wb") as fh:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                fh.write(chunk)
                sha1.update(chunk)
                sha256.update(chunk)
        os.replace(tmp_path, dest_path)
    except Exception as exc:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail=f"Failed to import IPSW: {exc}") from exc

    is_valid_zip = await asyncio.to_thread(zipfile.is_zipfile, dest_path)
    entry = await asyncio.to_thread(inspect_ipsw_archive, dest_path, "Manual Upload")
    entry["sha1"] = sha1.hexdigest().lower()
    entry["sha256"] = sha256.hexdigest().lower()
    # Never mark corrupt/non-ZIP uploads as verified
    entry["verified"] = bool(is_valid_zip and entry.get("verified"))
    index = load_json_file(IPSW_META_FILE)
    index[dest_path.name] = entry
    atomic_write_json(IPSW_META_FILE, index)
    await asyncio.to_thread(load_ipsw_cache_list, True)
    return {"ok": True, "entry": entry}


@app.delete("/api/ipsw/{filename}")
async def delete_ipsw(filename: str) -> dict[str, Any]:
    target = validate_safe_path(
        IPSW_CACHE_DIR,
        filename,
        ".ipsw",
        allow_symlink_file=True,
        allow_dangling_symlink=True,
    )
    if not (target.exists() or target.is_symlink()):
        raise HTTPException(status_code=404, detail="Cached IPSW not found.")
    target.unlink()
    index = load_json_file(IPSW_META_FILE)
    index.pop(filename, None)
    atomic_write_json(IPSW_META_FILE, index)
    await asyncio.to_thread(load_ipsw_cache_list, True)
    return {"ok": True, "deleted": filename}


# ------------------------------------------------------------------------------
# Revive & Erase/Restore Engine (cfgutil primary, idevicerestore fallback)
# Automatically creates a unique attempt .log file per ECID & reads device logs
# ------------------------------------------------------------------------------
async def _tap_device_console_during_restore(
    stop_event: asyncio.Event,
    on_device_line: Any,
) -> None:
    """
    Opportunistically read live device UART (/dev/cu.debug-console or usbserial)
    during restore/revive whenever the serial port isn't already held open by the user.
    """
    if state["demo_mode"] or state.get("serial_active") or serial is None:
        return
    ports = detect_serial_ports()
    if not ports:
        return
    port = ports[0]
    loop = asyncio.get_running_loop()
    ser_conn = None
    try:
        ser_conn = serial.Serial(port, baudrate=115200, timeout=0.25)
        await on_device_line("uart_tap", f"Attached device console tap on {port} (115200 8N1)")
        while not stop_event.is_set():
            raw = await loop.run_in_executor(None, ser_conn.readline)
            if raw:
                line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
                if line:
                    await on_device_line("uart_tap", line)
            else:
                await asyncio.sleep(0.05)
    except Exception:
        # Port unavailable or busy; cfgutil/idevicerestore stdout/stderr still streams
        return
    finally:
        if ser_conn is not None:
            try:
                ser_conn.close()
            except Exception:
                pass


async def _tap_amp_agent_logs(
    stop_event: asyncio.Event,
    profile_id: str,
    on_amp_event: Any,
) -> None:
    """
    Stream live macOS AMPDevicesAgent logs during active cfgutil restores to surface
    exact AMRestore checkpoint IDs, USB debounce transitions, and Level 6 attestation
    without tainting cfgutil's pass/fail verdict buffer.
    """
    if not IS_MACOS or state.get("demo_mode"):
        return
    log_bin = "/usr/bin/log" if Path("/usr/bin/log").is_file() else shutil.which("log")
    if not log_bin:
        return
    proc = None
    try:
        proc = await asyncio.create_subprocess_exec(
            log_bin,
            "stream",
            "--style",
            "compact",
            "--predicate",
            'process == "AMPDevicesAgent" OR process == "com.apple.configurator.xpc.DeviceService" OR process == "DeviceService" OR process == "Apple Configurator"',
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        assert proc.stdout is not None
        while not stop_event.is_set():
            try:
                raw = await asyncio.wait_for(proc.stdout.readline(), timeout=0.4)
            except asyncio.TimeoutError:
                continue
            if not raw:
                break
            line = raw.decode("utf-8", errors="replace").strip()
            if not line:
                continue
            parsed = parse_amp_log_line(line, profile_id=profile_id)
            if any(
                parsed.get(k) is not None
                for k in ("checkpointId", "transitionState", "attestationLevel", "boardConfig", "progress", "stageKey")
            ):
                await on_amp_event(parsed, line)
    except asyncio.CancelledError:
        raise
    except Exception:
        return
    finally:
        await _terminate_subprocess(proc, timeout=1.2)


def _parse_ioreg_apple_usb_modes(ioreg_text: str) -> dict[str, Any]:
    """
    Parse read-only `/usr/sbin/ioreg -p IOUSB -w0 -l` output for Apple USB boot modes
    without ever opening a USB pipe or interfering with cfgutil / idevicerestore.
    Returns: {"modes": set[str], "pids": list[int], "ecidMatched": bool, "rawMode": Optional[str]}
    """
    modes: set[str] = set()
    pids: list[int] = []
    # Split into per-device property blocks bounded by `{ ... }`
    blocks = re.split(r"\n\s*\+-o\s+", ioreg_text or "")
    for blk in blocks:
        m_vid = re.search(r'"idVendor"\s*=\s*(0x[0-9a-fA-F]+|\d+)', blk)
        if not m_vid:
            continue
        try:
            vid = int(m_vid.group(1), 0)
        except ValueError:
            continue
        if vid != 0x05AC:
            continue
        m_pid = re.search(r'"idProduct"\s*=\s*(0x[0-9a-fA-F]+|\d+)', blk)
        if not m_pid:
            continue
        try:
            pid = int(m_pid.group(1), 0)
        except ValueError:
            continue
        pids.append(pid)
        if pid == 0x1227:
            modes.add("DFU")
        elif pid == 0x1281:
            modes.add("Recovery")
        elif pid == 0x1881:
            modes.add("RestoreOS")
        elif pid in (0x12A8, 0x12AB, 0x1338, 0x1905):
            modes.add("Normal")
    primary = (
        "RestoreOS"
        if "RestoreOS" in modes
        else "Recovery"
        if "Recovery" in modes
        else "DFU"
        if "DFU" in modes
        else "Normal"
        if "Normal" in modes
        else None
    )
    return {"modes": modes, "pids": pids, "primaryMode": primary}


def _parse_netstat_anri_obytes(
    netstat_text: str,
    baseline_ifaces: Optional[set[str]] = None,
) -> dict[str, int]:
    """
    Parse read-only `/usr/sbin/netstat -ibn` `<Link#N>` rows to extract outgoing byte counts
    (Obytes) for Apple's RestoreOS USB-NCM interfaces (`anri*`, plus any newly created `en*`
    interface that appeared after the restore job started).
    """
    result: dict[str, int] = {}
    for line in (netstat_text or "").splitlines():
        if "<Link#" not in line:
            continue
        parts = line.split()
        if len(parts) < 10:
            continue
        iface = parts[0].rstrip("*")
        is_anri = iface.startswith("anri")
        is_new_en = baseline_ifaces is not None and iface.startswith("en") and iface not in baseline_ifaces
        if not (is_anri or is_new_en):
            continue
        # On macOS netstat -ibn, <Link#N> rows end with: ... Ibytes Opkts Oerrs Obytes Coll
        try:
            obytes = int(parts[-2])
        except (ValueError, IndexError):
            continue
        result[iface] = max(result.get(iface, 0), obytes)
    return result


def _compute_ncm_restore_progress(
    delta_bytes: int,
    profile_id: str,
    stalled_secs: float = 0.0,
) -> tuple[int, str, RestoreStageKey, str]:
    """
    Map live RestoreOS USB-NCM transmitted bytes to architecture-accurate progress percentage,
    stage label, stageKey, and transition banner text.
    """
    mb = max(0.0, delta_bytes / (1024.0 * 1024.0))
    if profile_id == "intel_t2":
        # Real measured Intel T2 bridgeOS ASR USB-NCM payload is ~240 MB over anri*,
        # followed by ~60–190s of internal Stockholm SE + MacEFI SPI + AHT/IPD + SEP flashing.
        if delta_bytes <= 0:
            return 48, "NAND, SEP & MacEFI Init", "sep", "RestoreOS (0x1881) · Initializing NAND/SEP/MacEFI"
        if mb >= 238.0 or (mb >= 60.0 and stalled_secs >= 6.0):
            # Post-ASR firmware flashing (Stockholm SE 0x132F + MacEFI SPI 0x667 + SEP commit)
            # Ramp gently from 83% -> 94% over ~185 seconds instead of rushing to 90% in 16s.
            spi_bonus = min(11, int(max(0.0, stalled_secs - 5.0) * 0.06))
            pct = min(94, 83 + spi_bonus)
            return (
                pct,
                "Flashing Stockholm SE, MacEFI SPI & SEP",
                "sep",
                f"RestoreOS (0x1881) · ASR Sent ({mb:.0f} MB) → Flashing SE, MacEFI SPI & SEP (do not unplug)",
            )
        ratio = min(1.0, mb / 240.0)
        pct = min(82, max(57, 57 + int(ratio * 25)))
        return (
            pct,
            "Streaming bridgeOS ASR Image",
            "filesystem",
            f"RestoreOS USB-NCM · Streaming bridgeOS ASR ({mb:.1f} / ~240 MB)",
        )

    # Apple Silicon UniversalMac (~11.3 GB ASR + ~2.5 GB Cryptex1 + Paired RecoveryOS)
    gb = mb / 1024.0
    if delta_bytes <= 0:
        return 44, "NAND, SEP & Coprocessor Init", "sep", "RestoreOS (0x1881) · Initializing NAND/SEP/TCON/Retimer"
    if gb < 10.8 and not (gb >= 8.0 and stalled_secs >= 10.0):
        ratio = min(1.0, gb / 10.8)
        pct = min(76, max(55, 55 + int(ratio * 21)))
        return (
            pct,
            "Streaming macOS APFS ASR Image",
            "filesystem",
            f"RestoreOS USB-NCM · Streaming macOS APFS ({gb:.2f} / ~11.3 GB)",
        )
    if gb < 13.5 and stalled_secs < 12.0:
        ratio = min(1.0, max(0.0, (gb - 10.8) / 2.7))
        pct = min(87, max(77, 77 + int(ratio * 10)))
        return (
            pct,
            "Installing Cryptex1 & LocalPolicy",
            "cryptex",
            f"RestoreOS USB-NCM · Cryptex1 SPLAT & LocalPolicy ({gb:.2f} GB sent)",
        )
    rec_bonus = min(7, int(max(0.0, stalled_secs) * 0.25))
    pct = min(95, 88 + rec_bonus)
    return (
        pct,
        "Populating RecoveryOS & L6 Attest",
        "recoveryos",
        f"RestoreOS (0x1881) · RecoveryOS & Level 6 Attestation ({gb:.2f} GB sent)",
    )


async def _verify_post_restore_boot(
    profile_id: str,
    mode: str,
    max_wait_secs: float = 15.0,
) -> dict[str, Any]:
    """
    15-second passive read-only `ioreg` post-restore boot verification watchdog.
    Confirms whether the restored Mac transitioned cleanly out of RestoreOS (0x1881)
    into BootedOS/macOS boot instead of silently dropping back into Recovery (0x1281)
    or looping into DFU (0x1227).
    """
    started = time.monotonic()
    if state.get("demo_mode") or not IS_MACOS:
        return {
            "status": "verified_boot",
            "label": "Boot Transition Verified",
            "detail": (
                "Target transitioned cleanly out of RestoreOS (0x1881). "
                + (
                    "For Intel T2 Erase & Restore, boot into Internet Recovery (⌘⌥R) to reinstall macOS."
                    if profile_id == "intel_t2" and mode == "restore"
                    else "Device is booting normally into macOS / Setup Assistant."
                )
            ),
            "observedMode": "Normal",
            "elapsedSeconds": round(time.monotonic() - started, 2),
            "checkedAt": utc_now_iso(),
        }

    observed_mode: Optional[str] = None
    saw_clear_disconnect = False
    deadline = started + max(1.0, max_wait_secs)
    while time.monotonic() < deadline:
        rc, out, _ = await run_cmd(["/usr/sbin/ioreg", "-p", "IOUSB", "-w0", "-l"], timeout=2.5)
        if rc == 0:
            info = _parse_ioreg_apple_usb_modes(out)
            pm = info.get("primaryMode")
            if pm == "Normal":
                observed_mode = "Normal (BootedOS)"
                return {
                    "status": "verified_boot",
                    "label": "BootedOS Verified",
                    "detail": (
                        "Target Apple device enumerated cleanly in BootedOS / Normal mode after RestoreOS exited. "
                        + (
                            "Intel T2 bridgeOS is healthy — hold ⌘⌥R to enter Internet Recovery and reinstall macOS."
                            if profile_id == "intel_t2" and mode == "restore"
                            else "Firmware and OS commit confirmed."
                        )
                    ),
                    "observedMode": observed_mode,
                    "elapsedSeconds": round(time.monotonic() - started, 2),
                    "checkedAt": utc_now_iso(),
                }
            if pm is None:
                saw_clear_disconnect = True
                if time.monotonic() - started >= 4.0:
                    return {
                        "status": "verified_boot",
                        "label": "Clean Exit from RestoreOS",
                        "detail": (
                            "Target cleanly exited RestoreOS (0x1881) without falling back to DFU or Recovery. "
                            + (
                                "On Intel T2 Erase & Restore, power on and hold ⌘⌥R to reinstall macOS over Internet Recovery."
                                if profile_id == "intel_t2" and mode == "restore"
                                else "Target Mac is booting macOS / Setup Assistant."
                            )
                        ),
                        "observedMode": None,
                        "elapsedSeconds": round(time.monotonic() - started, 2),
                        "checkedAt": utc_now_iso(),
                    }
            elif pm in ("Recovery", "DFU"):
                observed_mode = pm
                if time.monotonic() - started >= 6.0:
                    if pm == "Recovery":
                        return {
                            "status": "recovery_fallback",
                            "label": "Fell Back to Recovery Mode (0x1281)",
                            "detail": (
                                "Restore tool exited 0, but target re-enumerated in Recovery Mode (0x1281) instead of booting. "
                                "Device is NOT bricked — attach a 30W–67W charger to the second USB-C port, re-enter DFU (0x1227), and verify logs in Offline AI Brain."
                            ),
                            "observedMode": "Recovery (0x1281)",
                            "elapsedSeconds": round(time.monotonic() - started, 2),
                            "checkedAt": utc_now_iso(),
                        }
                    return {
                        "status": "dfu_loop",
                        "label": "Looped Back to DFU Mode (0x1227)",
                        "detail": (
                            "Target re-enumerated in BootROM DFU Mode (0x1227) after restore finished. "
                            "Check NAND/SEP/SLPS2R power rails or run Offline AI Brain on the attempt log."
                        ),
                        "observedMode": "DFU (0x1227)",
                        "elapsedSeconds": round(time.monotonic() - started, 2),
                        "checkedAt": utc_now_iso(),
                    }
            else:
                observed_mode = pm
        await asyncio.sleep(1.5)

    if saw_clear_disconnect:
        return {
            "status": "verified_boot",
            "label": "Clean Exit from RestoreOS",
            "detail": "Target exited RestoreOS cleanly and did not revert to DFU or Recovery.",
            "observedMode": None,
            "elapsedSeconds": round(time.monotonic() - started, 2),
            "checkedAt": utc_now_iso(),
        }
    return {
        "status": "unconfirmed",
        "label": "Post-Restore State Pending",
        "detail": f"Restore completed; last observed USB mode was {observed_mode or 'transitioning'}. Allow 30–60s for first boot.",
        "observedMode": observed_mode,
        "elapsedSeconds": round(time.monotonic() - started, 2),
        "checkedAt": utc_now_iso(),
    }


async def _monitor_live_restore_telemetry(
    stop_event: asyncio.Event,
    profile_id: str,
    on_telemetry_update: Any,
    on_ibridge_log_line: Any,
) -> None:
    """
    100% passive, read-only kernel telemetry monitor during active cfgutil/idevicerestore runs.
    Never opens USB pipes — reads only:
      1. `/usr/sbin/ioreg -p IOUSB -w0 -l` (exact live DFU 0x1227 -> Recovery 0x1281 -> RestoreOS 0x1881 -> Reboot)
      2. `/usr/sbin/netstat -ibn` (exact live USB-NCM `anri*`/new `en*` byte counter & MB/s speed)
      3. `~/Library/Logs/iBridge Updater Logs/iBridgeUpdater-*.log` (new lines written during T2 restores)
    """
    if not IS_MACOS or state.get("demo_mode"):
        return

    # Capture baseline network interfaces before RestoreOS creates its USB-NCM interface
    baseline_ifaces: set[str] = set()
    rc_base, out_base, _ = await run_cmd(["/usr/sbin/netstat", "-ibn"], timeout=2.5)
    if rc_base == 0 and out_base:
        for ln in out_base.splitlines():
            if "<Link#" in ln:
                parts = ln.split()
                if parts:
                    baseline_ifaces.add(parts[0].rstrip("*"))

    start_wall_ts = time.time()
    ibridge_log_dir = Path.home() / "Library" / "Logs" / "iBridge Updater Logs"
    tailed_log_path: Optional[Path] = None
    tailed_offset = 0

    last_usb_mode: Optional[str] = None
    saw_restoreos = False
    saw_recovery_count = 0
    ncm_baseline_by_iface: dict[str, int] = {}
    last_total_delta = 0
    last_bytes_change_ts = time.monotonic()
    last_sample_ts = time.monotonic()
    last_emit_pct = -1
    last_emit_stage = ""
    last_emit_ts = 0.0

    while not stop_event.is_set():
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=1.15)
            break
        except asyncio.TimeoutError:
            pass

        now_m = time.monotonic()
        # 1. Read-only IORegistry USB PID poll
        rc_io, out_io, _ = await run_cmd(["/usr/sbin/ioreg", "-p", "IOUSB", "-w0", "-l"], timeout=2.5)
        if rc_io == 0 and out_io:
            usb_info = _parse_ioreg_apple_usb_modes(out_io)
            mode = usb_info["primaryMode"]
            if mode != last_usb_mode:
                prev_mode = last_usb_mode
                last_usb_mode = mode
                if mode == "DFU":
                    await on_telemetry_update(
                        20,
                        "Sending iBSS",
                        "ibss",
                        "DFU Mode (0x1227) · Sending iBSS / TSS",
                        "Kernel USB telemetry: Target active in DFU Mode (PID 0x1227)",
                    )
                elif mode == "Recovery":
                    saw_recovery_count += 1
                    if saw_recovery_count >= 2 and profile_id != "intel_t2":
                        await on_telemetry_update(
                            34,
                            "Sending iBEC (Recovery #2)",
                            "ibec",
                            "Recovery #2 (0x1281 · iBEC) → Booting RestoreOS",
                            "Kernel USB telemetry: Target re-enumerated in Recovery #2 (PID 0x1281 · iBEC)",
                        )
                    else:
                        await on_telemetry_update(
                            30,
                            "Recovery Mode & iBEC",
                            "ibec",
                            "Recovery Mode (0x1281) · Loading iBEC & Ramdisk",
                            "Kernel USB telemetry: Target transitioned to Recovery Mode (PID 0x1281)",
                        )
                elif mode == "RestoreOS":
                    saw_restoreos = True
                    last_bytes_change_ts = now_m
                    await on_telemetry_update(
                        46 if profile_id == "intel_t2" else 42,
                        "NAND, SEP & MacEFI Init" if profile_id == "intel_t2" else "NAND, SEP & Coprocessor Init",
                        "sep",
                        "RestoreOS (0x1881) · USB-NCM Connected",
                        "Kernel USB telemetry: Target entered RestoreOS (PID 0x1881) — tracking live USB-NCM image transfer",
                    )
                elif mode is None and saw_restoreos and prev_mode == "RestoreOS":
                    await on_telemetry_update(
                        97,
                        "Commit & Target Reboot" if profile_id == "intel_t2" else "APFS Seal & Target Reboot",
                        "seal",
                        "RestoreOS Disconnected · Target Rebooting & Committing",
                        "Kernel USB telemetry: RestoreOS (0x1881) detached — target is finalizing firmware commit & rebooting",
                    )

        # 2. Read-only USB-NCM byte counter poll while RestoreOS is active (or any anri* exists)
        rc_ns, out_ns, _ = await run_cmd(["/usr/sbin/netstat", "-ibn"], timeout=2.5)
        if rc_ns == 0 and out_ns:
            anri_map = _parse_netstat_anri_obytes(out_ns, baseline_ifaces=baseline_ifaces)
            if anri_map:
                saw_restoreos = True
                total_delta = 0
                for iface, obytes in anri_map.items():
                    if iface not in ncm_baseline_by_iface:
                        # If interface is brand new (appeared after restore started), baseline is 0 so we don't miss initial burst
                        ncm_baseline_by_iface[iface] = 0 if iface not in baseline_ifaces else obytes
                    total_delta += max(0, obytes - ncm_baseline_by_iface[iface])

                dt = max(0.25, now_m - last_sample_ts)
                speed_mb_s = max(0.0, (total_delta - last_total_delta) / (1024.0 * 1024.0) / dt)
                if total_delta > last_total_delta + 65536:
                    last_bytes_change_ts = now_m
                last_total_delta = total_delta
                last_sample_ts = now_m
                stalled_secs = max(0.0, now_m - last_bytes_change_ts)

                pct, st_label, st_key, trans_txt = _compute_ncm_restore_progress(
                    total_delta, profile_id, stalled_secs=stalled_secs
                )
                if speed_mb_s >= 0.5:
                    trans_txt = f"{trans_txt} ({speed_mb_s:.1f} MB/s)"

                if (
                    pct > last_emit_pct
                    or st_label != last_emit_stage
                    or (now_m - last_emit_ts) >= 4.0
                ):
                    last_emit_pct = max(last_emit_pct, pct)
                    last_emit_stage = st_label
                    last_emit_ts = now_m
                    mb_sent = total_delta / (1024.0 * 1024.0)
                    iface_names = ",".join(sorted(anri_map.keys()))
                    speed_str = f" @ {speed_mb_s:.1f} MB/s" if speed_mb_s >= 0.2 else ""
                    await on_telemetry_update(
                        pct,
                        st_label,
                        st_key,
                        trans_txt,
                        f"USB-NCM ({iface_names}): {mb_sent:.1f} MB transferred{speed_str} — {st_label} ({pct}%)",
                    )

        # 3. Passive tail of any new iBridgeUpdater-*.log file written during this restore
        if ibridge_log_dir.is_dir():
            try:
                if tailed_log_path is None:
                    newest: Optional[Path] = None
                    newest_mtime = start_wall_ts - 2.0
                    for cand in ibridge_log_dir.glob("iBridgeUpdater-*.log"):
                        try:
                            mt = cand.stat().st_mtime
                            if mt >= newest_mtime:
                                newest_mtime = mt
                                newest = cand
                        except OSError:
                            continue
                    if newest is not None:
                        tailed_log_path = newest
                        tailed_offset = 0
                if tailed_log_path is not None and tailed_log_path.is_file():
                    with tailed_log_path.open("r", encoding="utf-8", errors="replace") as fh:
                        fh.seek(tailed_offset)
                        new_chunk = fh.read(65536)
                        tailed_offset = fh.tell()
                    if new_chunk:
                        for raw_ln in new_chunk.splitlines():
                            ln = raw_ln.strip()
                            if not ln:
                                continue
                            parsed = parse_amp_log_line(ln, profile_id=profile_id)
                            low_ln = ln.lower()
                            if (
                                any(
                                    parsed.get(k) is not None
                                    for k in ("checkpointId", "transitionState", "attestationLevel", "boardConfig", "progress", "stageKey")
                                )
                                or "ipd update failed" in low_ln
                                or "restore checkpoint fingerprint" in low_ln
                            ):
                                await on_ibridge_log_line(parsed, ln)
            except Exception:
                pass


def validate_ipsw_file_for_device(
    ipsw_path: Path,
    target_device: Optional[dict[str, Any]],
    mode: Optional[str] = None,
) -> dict[str, Any]:
    """
    Pre-flight IPSW integrity, architecture, and BuildManifest.plist BuildIdentities[] verification:
    1. Confirms file exists and is non-empty valid ZIP with BuildManifest.plist / Restore.plist.
    2. Confirms architecture matches target device (never flash UniversalMac onto T2 or iBridge onto Apple Silicon).
    3. When BuildIdentities[] is present and target ChipID/BoardID is known, strictly rejects mismatches.
    """
    if not ipsw_path.exists():
        raise HTTPException(status_code=404, detail=f"Cached IPSW not found: {ipsw_path.name}")
    try:
        st = ipsw_path.stat()
    except OSError as exc:
        raise HTTPException(status_code=400, detail=f"Cannot read IPSW file {ipsw_path.name}: {exc}") from exc
    if st.st_size <= 0:
        raise HTTPException(status_code=400, detail=f"IPSW archive {ipsw_path.name} is empty (0 bytes).")
    if not zipfile.is_zipfile(ipsw_path):
        raise HTTPException(
            status_code=400,
            detail=f"IPSW archive {ipsw_path.name} failed ZIP integrity check (corrupt or truncated download).",
        )

    target_profile = build_device_workflow_profile(target_device) if target_device else None
    req_kind = target_profile["requiredFirmwareKind"] if target_profile else None
    chip_id = target_device.get("chipId") if target_device else None
    board_id = target_device.get("boardId") if target_device else None

    try:
        manifest_info = inspect_ipsw_build_manifest(
            ipsw_path,
            chip_id=chip_id,
            board_id=board_id,
            mode=mode,
            required_firmware_kind=req_kind,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail=f"IPSW archive {ipsw_path.name} manifest could not be parsed: {exc}",
        ) from exc

    supported_devices = manifest_info.get("supportedProductTypes") or []
    product_version = manifest_info.get("productVersion") or "Unknown"
    build_id = manifest_info.get("buildId") or "Unknown"
    ipsw_kind = classify_ipsw_firmware_kind(ipsw_path.name, None, supported_devices)

    if target_device and target_profile:
        if req_kind in ("ibridge", "universal_mac", "ios") and ipsw_kind != req_kind:
            raise HTTPException(
                status_code=400,
                detail=_build_firmware_mismatch_detail(target_profile, ipsw_path.name, ipsw_kind),
            )
        verification = manifest_info.get("verification") or {}
        if (
            manifest_info.get("identityCount", 0) > 0
            and (parse_hex_id(chip_id, allow_decimal_chip=True) is not None or parse_hex_id(board_id) is not None)
            and not verification.get("matched", True)
        ):
            raise HTTPException(
                status_code=400,
                detail=verification.get("detail") or f"BuildManifest.plist verification failed for {ipsw_path.name}.",
            )

    return {
        "filename": ipsw_path.name,
        "firmwareKind": ipsw_kind,
        "version": product_version,
        "buildId": build_id,
        "supportedDevices": supported_devices[:32],
        "sizeBytes": st.st_size,
        "manifestVerification": manifest_info.get("verification"),
        "manifest": manifest_info,
    }


def build_restore_command(
    mode: Literal["revive", "restore"],
    canonical_ecid: str,
    ipsw_path: Path | str,
    cfgutil_bin: Optional[str] = None,
    idevicerestore_bin: Optional[str] = None,
) -> tuple[list[str], str, Optional[str]]:
    """
    Build the exact CLI argument array for cfgutil (preferred) or idevicerestore (fallback).
    IMPORTANT:
    - `cfgutil restore` uses Apple's clean standard flags: `-v -e <ECID> restore -I <ipsw>`.
      We intentionally omit `--progress` (which dumps raw multi-line Objective-C NSDictionary
      structs into stdout) and `--ignore-boot-transition-timeout` (an iOS passcode-locked flag;
      T2 and Apple Silicon RestoreOS transitions are tracked cleanly via passive ioreg/netstat/XPC).
    - `cfgutil revive` does NOT accept `-I` (`cfgutil: error: Unknown option 'I'`); it revives
      non-destructively using Apple Configurator's managed firmware service.
    - `idevicerestore` uses `-i <decimal_ecid>` for ECID targeting (NEVER `-e`, which means
      --erase!). `--erase` is appended ONLY when mode == 'restore'.
    """
    if cfgutil_bin:
        if mode == "restore":
            return (
                [
                    cfgutil_bin,
                    "-v",
                    "-e",
                    canonical_ecid,
                    "restore",
                    "-I",
                    str(ipsw_path),
                ],
                "cfgutil",
                None,
            )
        return (
            [cfgutil_bin, "-v", "-e", canonical_ecid, "revive"],
            "cfgutil",
            "Using Apple Configurator native 'cfgutil revive' (preserves macOS & user data; cfgutil manages IPSW matching automatically without -I).",
        )
    if not idevicerestore_bin:
        raise ValueError("Neither cfgutil nor idevicerestore binary is available.")
    cmd = [idevicerestore_bin, "-d", "-i", ecid_to_decimal(canonical_ecid)]
    warning: Optional[str] = None
    if mode == "restore":
        cmd.append("--erase")
    else:
        warning = (
            "WARNING: Falling back to idevicerestore for Revive. "
            "Apple Configurator (cfgutil) is strongly recommended for Apple Silicon / T2 non-destructive Revive."
        )
    cmd.append(str(ipsw_path))
    return cmd, "idevicerestore", warning


@app.post("/api/ipsw/restore")
async def restore_or_revive(req: RestoreRequest) -> dict[str, Any]:
    async with job_lock:
        _assert_no_active_flash_job(allow_dfu=False)

    canonical_ecid = normalize_ecid(req.ecid)
    if not canonical_ecid:
        raise HTTPException(status_code=400, detail="Valid ECID is required.")
    if req.mode == "restore" and (req.confirmErase or "").strip() != "RESTORE":
        raise HTTPException(status_code=400, detail="Destructive Erase & Restore requires typing RESTORE confirmation.")

    # Ensure we have up-to-date target hardware/architecture telemetry & workflowProfile for this ECID
    target_device = next((d for d in state.get("devices", []) if d.get("ecid") == canonical_ecid), None)
    if target_device is None:
        refreshed_devices = await get_current_devices()
        target_device = next((d for d in refreshed_devices if d.get("ecid") == canonical_ecid), None)

    workflow_profile = build_device_workflow_profile(target_device)
    req_kind = workflow_profile["requiredFirmwareKind"] if target_device else None
    requested_filename = (req.ipswFilename or "").strip()
    auto_corrected_note: Optional[str] = None
    selected_filename = requested_filename
    pending_download_record: Optional[dict[str, Any]] = None

    # Strict architecture guardrail: ALWAYS hard-reject an explicitly requested IPSW whose firmwareKind
    # does not match the target's workflowProfile.requiredFirmwareKind (never flash cross-architecture IPSWs!).
    if (
        selected_filename
        and selected_filename.upper() != "AUTO"
        and target_device
        and req_kind in ("ibridge", "universal_mac", "ios")
    ):
        sel_kind = classify_ipsw_firmware_kind(selected_filename, "", [])
        # If the file exists locally in cache, inspect its actual BuildManifest.plist firmwareKind too
        try:
            candidate_path = validate_safe_path(IPSW_CACHE_DIR, selected_filename, ".ipsw", allow_symlink_file=True)
            if candidate_path.exists():
                cached_meta = validate_ipsw_file_for_device(candidate_path, target_device, mode=req.mode)
                sel_kind = str(cached_meta.get("firmwareKind") or sel_kind)
        except HTTPException as exc:
            # Propagate 400 validation / architecture mismatch immediately; ignore 404 when checking demo / name-only
            if exc.status_code == 400:
                raise
        if sel_kind != req_kind:
            raise HTTPException(
                status_code=400,
                detail=_build_firmware_mismatch_detail(workflow_profile, selected_filename, sel_kind),
            )

    # Auto-resolve latest architecture-matched IPSW (strictly filtered to req_kind ONLY!)
    if not selected_filename or selected_filename.upper() == "AUTO":
        cached_now = load_ipsw_cache_list(force=True)
        best = (
            select_best_ipsw_for_device(cached_now, target_device)
            if target_device
            else (cached_now[0] if cached_now else None)
        )

        if not best and not state["demo_mode"]:
            # Step A: Scan local MacBook folders (Downloads, Desktop, Apple Configurator, custom) strictly for req_kind
            loop = asyncio.get_running_loop()
            sys_scan = await loop.run_in_executor(None, scan_macos_system_ipsws, True)
            if target_device and req_kind in ("ibridge", "universal_mac", "ios"):
                sys_matches = [
                    m
                    for m in match_ipsw_for_identifier(
                        sys_scan.get("discovered", []),
                        target_device.get("productType"),
                        firmware_kind=req_kind,
                    )
                    if m.get("firmwareKind") == req_kind
                ]
                if sys_matches:
                    await loop.run_in_executor(
                        None,
                        pull_system_ipsw_files,
                        [sys_matches[0]["sourcePath"]],
                        "link",
                        False,
                        sys_scan,
                    )
            else:
                await loop.run_in_executor(None, pull_system_ipsw_files, None, "link", False, sys_scan)
            cached_now = load_ipsw_cache_list(force=True)
            best = (
                select_best_ipsw_for_device(cached_now, target_device)
                if target_device
                else (cached_now[0] if cached_now else None)
            )

        if best:
            selected_filename = best["filename"]
        elif state["demo_mode"] and target_device:
            selected_filename = (
                "iBridge2,14_8.5_21P5072_Restore.ipsw"
                if req_kind == "ibridge"
                else "iPhone16,2_18.2_22C152_Restore.ipsw"
                if req_kind == "ios"
                else "UniversalMac_15.2_24C101_Restore.ipsw"
            )
        else:
            # Step B: Check if a background download for this architecture is ALREADY running
            running_dl = _find_active_download_for_kind(req_kind)
            if running_dl:
                pending_download_record = running_dl
                selected_filename = str(running_dl["filename"])
            else:
                # Step C: Automatically fetch latest signed firmware from Apple servers & download
                api_id = (
                    "iBridge2,14"
                    if req_kind == "ibridge"
                    else (
                        target_device.get("productType")
                        if target_device
                        and target_device.get("productType") not in (None, "", "Unknown", "Apple Silicon / T2 Target")
                        else (target_device.get("fallbackApiIdentifier") if target_device else "MacBookAir10,1")
                    )
                )
                remote, remote_err = await fetch_apple_latest_firmware(
                    str(api_id or "MacBookAir10,1"),
                    firmware_kind=req_kind,
                    force_refresh=True,
                )
                if not remote:
                    needed = "iBridgeOS (T2)" if req_kind == "ibridge" else "UniversalMac (Apple Silicon)"
                    raise HTTPException(
                        status_code=404,
                        detail=remote_err or f"No cached {needed} IPSW found and Apple signed servers could not be reached.",
                    )
                dl_job_id, dl_filename = start_ipsw_download_task(
                    identifier=remote["identifier"],
                    url=remote["url"],
                    version=remote["version"],
                    build_id=remote["buildId"],
                    sha1_expected=remote.get("sha1"),
                    sha256_expected=remote.get("sha256"),
                    purge_old_builds=True,
                    firmware_kind_hint=req_kind,
                    background=True,
                )
                pending_download_record = state.get("active_downloads", {}).get(dl_job_id)
                selected_filename = dl_filename

    ipsw_path: Optional[Path] = None
    preflight_meta: Optional[dict[str, Any]] = None
    if not state["demo_mode"] and pending_download_record is None:
        ipsw_path = validate_safe_path(IPSW_CACHE_DIR, selected_filename, ".ipsw", allow_symlink_file=True)
        preflight_meta = validate_ipsw_file_for_device(ipsw_path, target_device, mode=req.mode)

    cfgutil_bin = resolve_tool_binary("cfgutil")
    idevicerestore_bin = resolve_tool_binary("idevicerestore")
    tool_used = "cfgutil" if cfgutil_bin else "idevicerestore" if idevicerestore_bin else "demo-engine"

    if not state["demo_mode"] and not (cfgutil_bin or idevicerestore_bin):
        raise HTTPException(status_code=500, detail="Neither cfgutil nor idevicerestore is installed. Open Helper Tools Manager in the app to install them.")

    job_id = f"{req.mode}-{str(uuid.uuid4())[:8]}"
    attempt_meta = await device_db.start_attempt_log(
        ecid=canonical_ecid,
        action=req.mode,
        job_id=job_id,
        tool_used=tool_used,
        ipsw_filename=selected_filename,
    )
    attempt_filename = str(attempt_meta["filename"])
    attempt_path = Path(attempt_meta["path"])

    initial_stage = "Downloading Firmware" if pending_download_record is not None else "Loading IPSW"
    state["active_job"] = {
        "jobId": job_id,
        "ecid": canonical_ecid,
        "mode": req.mode,
        "stage": initial_stage,
        "stageKey": None,
        "startedAt": utc_now_iso(),
        "progressPercent": 3 if pending_download_record is not None else 5,
        "toolUsed": tool_used,
        "status": "running",
        "verdict": None,
        "attemptLogFile": attempt_filename,
        "failureReason": None,
        "diagnosis": None,
        "checkpointId": None,
        "checkpointName": None,
        "checkpointHardware": None,
        "transitionState": None,
        "attestationLevel": None,
        "sleepAssertionActive": False,
        "ipswFilename": selected_filename,
        "logs": [],
    }

    async def _run_restore_job() -> None:
        nonlocal ipsw_path, preflight_meta, selected_filename
        action_label = "Revive (Preserve Data)" if req.mode == "revive" else "Erase & Restore (Factory Reset)"
        captured_lines: list[str] = []
        current_stage = initial_stage
        current_stage_key: Optional[RestoreStageKey] = None
        current_pct = 5
        last_checkpoint: Optional[dict[str, Any]] = None
        current_transition_state: Optional[str] = None
        current_attestation_level: Optional[str] = None
        sleep_token = _acquire_sleep_assertion(f"{req.mode}:{canonical_ecid}")

        async def _record_line(
            source: str,
            line: str,
            stage_override: Optional[str] = None,
            pct_override: Optional[int] = None,
            include_in_verdict: bool = True,
            stage_key_override: Optional[RestoreStageKey] = None,
        ) -> None:
            nonlocal current_stage, current_stage_key, current_pct
            if stage_override:
                current_stage = stage_override
            if stage_key_override is not None:
                current_stage_key = stage_key_override
            if pct_override is not None:
                current_pct = pct_override
            # Keep passive UART tap, AMP agent tap, and benign Apple lines out of captured_lines
            if (
                include_in_verdict
                and source not in ("uart_tap", "amp_agent", "usb_telemetry")
                and not is_amp_benign_line(line)
            ):
                captured_lines.append(line)
            device_db.append_attempt_line(attempt_path, source, line)
            await emit_job_log(
                job_id,
                current_stage,
                current_pct,
                f"[{source}] {line}",
                "running",
                canonical_ecid,
                req.mode,
                attempt_log_file=attempt_filename,
                tool_used=tool_used,
                stage_key=stage_key_override if stage_key_override is not None else current_stage_key,
                checkpoint_id=last_checkpoint["id"] if last_checkpoint else None,
                checkpoint_name=last_checkpoint["name"] if last_checkpoint else None,
                checkpoint_hardware=last_checkpoint["hardware"] if last_checkpoint else None,
                transition_state=current_transition_state,
                attestation_level=current_attestation_level,
            )
            await emit_serial_frame(
                "uart" if source in ("device-uart", "uart_tap") else "system",
                f"[{req.mode}/{source}] {line}",
            )

        async def _record_uart_tap_line(source: str, line: str) -> None:
            await _record_line("uart_tap", line, include_in_verdict=False)

        async def _on_amp_event(parsed: dict[str, Any], raw_line: str) -> None:
            nonlocal current_stage, current_stage_key, current_pct, last_checkpoint
            nonlocal current_transition_state, current_attestation_level
            if parsed.get("checkpointId"):
                last_checkpoint = {
                    "id": parsed["checkpointId"],
                    "name": parsed.get("checkpointName") or parsed["checkpointId"],
                    "hardware": parsed.get("checkpointHardware") or "",
                    "stage": parsed.get("stage") or current_stage,
                }
            if parsed.get("transitionState"):
                current_transition_state = parsed["transitionState"]
            if parsed.get("attestationLevel"):
                current_attestation_level = parsed["attestationLevel"]
            if parsed.get("stage"):
                current_stage = parsed["stage"]
            if parsed.get("stageKey"):
                current_stage_key = parsed["stageKey"]
            if parsed.get("progress") is not None:
                current_pct = max(current_pct, min(99, int(parsed["progress"])))
            summary_parts: list[str] = []
            if parsed.get("checkpointId"):
                hw_txt = f" [{parsed['checkpointHardware']}]" if parsed.get("checkpointHardware") else ""
                summary_parts.append(f"Checkpoint {parsed['checkpointId']} ({parsed.get('checkpointName')}){hw_txt}")
            elif parsed.get("transitionState"):
                summary_parts.append(parsed["transitionState"])
            elif parsed.get("attestationLevel"):
                summary_parts.append(f"Attestation: {parsed['attestationLevel']}")
            elif parsed.get("boardConfig"):
                summary_parts.append(f"Detected boardConfig={parsed['boardConfig']}")
            else:
                summary_parts.append(raw_line[:240])
            await _record_line(
                "amp_agent",
                " · ".join(summary_parts),
                current_stage,
                current_pct,
                include_in_verdict=False,
                stage_key_override=current_stage_key,
            )

        stop_console_tap = asyncio.Event()
        console_tap_task: Optional[asyncio.Task[Any]] = None
        amp_tap_task: Optional[asyncio.Task[Any]] = None
        live_telemetry_task: Optional[asyncio.Task[Any]] = None
        restoreos_phase_reached = False

        async def _on_live_telemetry(
            pct: int,
            stage_label: str,
            stage_key: RestoreStageKey,
            transition_txt: str,
            log_msg: str,
        ) -> None:
            nonlocal current_stage, current_stage_key, current_pct, current_transition_state, restoreos_phase_reached
            if stage_key in ("sep", "filesystem", "cryptex", "recoveryos", "seal"):
                restoreos_phase_reached = True
            current_stage = stage_label
            current_stage_key = stage_key
            current_transition_state = transition_txt
            current_pct = max(current_pct, min(99, int(pct)))
            await _record_line(
                "usb_telemetry",
                log_msg,
                current_stage,
                current_pct,
                include_in_verdict=False,
                stage_key_override=current_stage_key,
            )

        try:
            if auto_corrected_note:
                await _record_line("fw-auto", auto_corrected_note, current_stage, 5)

            if state["demo_mode"]:
                if workflow_profile["profileId"] == "intel_t2":
                    stages = [
                        ("T2 SecureROM", 8, "demo-engine", f"Verified iBridgeOS archive ./ipsw_cache/{selected_filename} for Intel T2 (CPID 0x8012)"),
                        ("Sending iBSS", 28, "cfgutil", f"[T2-DFU] ECID {canonical_ecid}: Uploaded signed bridgeOS iBSS & iBEC stage 1/2 (100%)"),
                        ("Flashing SEP", 54, "cfgutil", f"[T2-SEP] Updating T2 Secure Enclave firmware, SPI NOR, and keybag ({action_label}) (100%)"),
                        ("Restoring Filesystem", 78, "cfgutil", f"[bridgeOS] Flashing bridgeOS volume & Apple TSS personalization (90%)"),
                        (
                            "Verifying APFS Seal",
                            95,
                            "cfgutil",
                            "[bridgeOS] Verified T2 bridgeOS cryptographic seal. "
                            + ("Note: Hold Cmd+R after reboot to reinstall macOS." if req.mode == "restore" else "macOS & user data preserved."),
                        ),
                        ("Complete", 100, "demo-engine", f"{action_label} completed cleanly for Intel T2 {canonical_ecid}."),
                    ]
                else:
                    stages = [
                        ("Loading IPSW", 8, "demo-engine", f"Verified & loaded UniversalMac archive ./ipsw_cache/{selected_filename}"),
                        ("Sending iBSS", 25, "device-uart", f"[iBoot-DFU] ECID {canonical_ecid}: Uploaded signed iBSS stage 1 (100%) — DRAM calibrated"),
                        ("Sending iBEC", 46, "device-uart", f"[iBoot-DFU] APTicket verified; booted signed iBEC into Recovery/RestoreOS handoff (100%)"),
                        ("Flashing SEP", 68, "device-uart", f"[SEP/LLB] Updating SEPOS enclave firmware, LLB, and SPI NOR partitions (100%)"),
                        ("Restoring Filesystem", 88, "device-uart", f"[APFS] Writing macOS System & RecoveryOS volume ({action_label}) (92%)"),
                        ("Verifying APFS Seal", 96, "device-uart", "[APFS] Verified APFS cryptographic seal, SEP nonce, and BootROM secure boot chain (0 errors)."),
                        ("Complete", 100, "demo-engine", f"{action_label} completed cleanly for {canonical_ecid}. Device rebooting."),
                    ]
                for st_name, pct, src, msg in stages:
                    await _record_line(src, msg, st_name, pct)
                    await asyncio.sleep(0.35)
                for dev in state["demo_devices"]:
                    if dev["ecid"] == canonical_ecid:
                        dev["mode"] = "Normal"
                passed, verdict, failure_reason = evaluate_attempt_verdict(req.mode, 0, captured_lines)
                diagnosis = None if passed else diagnose_dfu_failure("\n".join(captured_lines))
                post_verify = await _verify_post_restore_boot(workflow_profile["profileId"], req.mode) if passed else None
                ai_analysis: Optional[dict[str, Any]] = None
                if not passed:
                    try:
                        ai_analysis = await asyncio.to_thread(
                            analyze_failed_device_offline,
                            log_text="\n".join(captured_lines),
                            device=target_device or {"ecid": canonical_ecid},
                            data_dir=DATA_DIR,
                        )
                    except Exception:
                        ai_analysis = None
                await emit_job_log(
                    job_id,
                    "Complete" if passed else "Failed",
                    100,
                    f"VERDICT: {verdict.upper()} — {action_label} {'succeeded' if passed else 'failed'} (Log: {attempt_filename})",
                    "completed" if passed else "failed",
                    canonical_ecid,
                    req.mode,
                    verdict=verdict,
                    attempt_log_file=attempt_filename,
                    failure_reason=failure_reason,
                    tool_used=tool_used,
                    diagnosis=diagnosis,
                    post_restore_verification=post_verify,
                    ai_board_analysis=ai_analysis,
                )
                await device_db.finalize_attempt_log(
                    ecid=canonical_ecid,
                    attempt_meta=attempt_meta,
                    action=req.mode,
                    passed=passed,
                    summary=f"{action_label} {'passed' if passed else 'failed'} via {tool_used}",
                    tool_used=tool_used,
                    failure_reason=failure_reason,
                    ipsw_filename=selected_filename,
                    diagnosis=diagnosis,
                    post_restore_verification=post_verify,
                    ai_board_analysis=ai_analysis,
                )
                return

            # If waiting on a background Apple CDN download, monitor & hand off seamlessly
            if pending_download_record is not None:
                await _record_line(
                    "fw-auto",
                    f"Waiting for authentic signed Apple firmware download to finish: {selected_filename}...",
                    "Downloading Firmware",
                    5,
                )
                last_dl_pct = -1
                dl_task = pending_download_record.get("task")
                while pending_download_record.get("status") == "running":
                    dl_pct = int(pending_download_record.get("progressPercent", 0))
                    if dl_pct >= last_dl_pct + 10:
                        last_dl_pct = dl_pct
                        mapped_pct = min(14, max(5, 5 + int(dl_pct * 0.09)))
                        await _record_line(
                            "fw-auto",
                            f"Downloading {selected_filename} from Apple CDN ({dl_pct}%)...",
                            "Downloading Firmware",
                            mapped_pct,
                        )
                    if dl_task is not None and dl_task.done():
                        break
                    await asyncio.sleep(0.25)

                if pending_download_record.get("status") != "completed":
                    raise RuntimeError(
                        f"Automatic Apple firmware download failed: {pending_download_record.get('error') or 'cancelled'}"
                    )
                ipsw_path = validate_safe_path(IPSW_CACHE_DIR, selected_filename, ".ipsw", allow_symlink_file=True)
                preflight_meta = validate_ipsw_file_for_device(ipsw_path, target_device, mode=req.mode)

            assert ipsw_path is not None
            ver_info = (
                f" (v{preflight_meta['version']} / {preflight_meta['buildId']}, {preflight_meta['firmwareKind']})"
                if preflight_meta
                else ""
            )
            await _record_line(
                "preflight",
                f"IPSW pre-flight verified: {ipsw_path.name}{ver_info} — ZIP + BuildManifest.plist + architecture OK.",
                "Loading IPSW",
                12,
            )

            if target_device and target_device.get("mode") == "Normal":
                await _record_line(
                    "preflight",
                    "Note: Target was last seen in Normal Mode. If cfgutil waits for DFU, click 'Enter DFU' first.",
                    "Loading IPSW",
                    13,
                )

            await _record_line(
                tool_used,
                f"Starting {action_label} using {tool_used} and {ipsw_path.name} -> {attempt_filename}",
                "Loading IPSW",
                15,
            )

            if workflow_profile.get("supportedCommands", {}).get("uart1v2Serial", False):
                console_tap_task = asyncio.create_task(
                    _tap_device_console_during_restore(stop_console_tap, _record_uart_tap_line)
                )
            if tool_used == "cfgutil":
                amp_tap_task = asyncio.create_task(
                    _tap_amp_agent_logs(stop_console_tap, workflow_profile["profileId"], _on_amp_event)
                )
            live_telemetry_task = asyncio.create_task(
                _monitor_live_restore_telemetry(
                    stop_console_tap,
                    workflow_profile["profileId"],
                    _on_live_telemetry,
                    _on_amp_event,
                )
            )

            cmd, _, fallback_warning = build_restore_command(
                mode=req.mode,
                canonical_ecid=canonical_ecid,
                ipsw_path=ipsw_path,
                cfgutil_bin=cfgutil_bin,
                idevicerestore_bin=idevicerestore_bin,
            )
            if fallback_warning:
                await _record_line("preflight", fallback_warning, "Loading IPSW", 16, include_in_verdict=False)

            proc = await asyncio.create_subprocess_exec(
                *cmd,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
                limit=1024 * 1024,
            )
            state["active_proc"] = proc
            assert proc.stdout is not None
            current_stage = "Sending iBSS"
            current_pct = 18

            # Stream chunks split on BOTH \r and \n so cfgutil/idevicerestore progress bars
            # (which often emit >64KB of \r-delimited updates around 50-55% without a \n)
            # NEVER trigger asyncio LimitOverrunError or flood WKWebView with thousands of frames/sec.
            stream_buf = bytearray()
            last_progress_emit_ts = 0.0
            last_emitted_pct = -1

            async def _handle_output_line(raw_text: str) -> None:
                nonlocal current_stage, current_stage_key, current_pct, last_progress_emit_ts, last_emitted_pct
                nonlocal last_checkpoint, current_transition_state, current_attestation_level
                text = raw_text.strip()
                if not text:
                    return
                if len(text) > 1200:
                    text = text[:1200] + "…"
                low = text.lower()
                prev_stage = current_stage

                amp_parsed = parse_amp_log_line(text, profile_id=workflow_profile["profileId"])
                if amp_parsed.get("checkpointId"):
                    last_checkpoint = {
                        "id": amp_parsed["checkpointId"],
                        "name": amp_parsed.get("checkpointName") or amp_parsed["checkpointId"],
                        "hardware": amp_parsed.get("checkpointHardware") or "",
                        "stage": amp_parsed.get("stage") or current_stage,
                    }
                if amp_parsed.get("transitionState"):
                    current_transition_state = amp_parsed["transitionState"]
                if amp_parsed.get("attestationLevel"):
                    current_attestation_level = amp_parsed["attestationLevel"]
                if amp_parsed.get("stage"):
                    current_stage = amp_parsed["stage"]
                if amp_parsed.get("stageKey"):
                    current_stage_key = amp_parsed["stageKey"]
                if amp_parsed.get("progress") is not None:
                    current_pct = max(current_pct, min(99, int(amp_parsed["progress"])))

                if not amp_parsed.get("stage"):
                    if "ibss" in low or ("sending" in low and current_pct < 24):
                        current_stage, current_stage_key, current_pct = "Sending iBSS", "ibss", max(current_pct, 24)
                    elif "ibec" in low or "apticket" in low or "tss" in low or "restoreos" in low:
                        current_stage, current_stage_key, current_pct = "Sending iBEC", "ibec", max(current_pct, 42)
                    elif "cryptex" in low or "splat" in low or "localpolicy" in low:
                        current_stage, current_stage_key, current_pct = "Installing Cryptex1", "cryptex", max(current_pct, 80)
                    elif "recoveryos" in low or "recovery os" in low or "attest" in low:
                        current_stage, current_stage_key, current_pct = "Populating RecoveryOS", "recoveryos", max(current_pct, 90)
                    elif "sep" in low or "sepos" in low or "llb" in low or "nor" in low or "baseband" in low:
                        current_stage, current_stage_key, current_pct = "Flashing SEP", "sep", max(current_pct, 62)
                    elif "filesystem" in low or "apfs" in low or "system volume" in low or "nand" in low or "bridge" in low or "flash" in low or "restoring" in low:
                        current_stage, current_stage_key, current_pct = "Restoring Filesystem", "filesystem", max(current_pct, 78)
                    elif "verify" in low or "seal" in low or "unmount" in low:
                        current_stage, current_stage_key, current_pct = "Verifying APFS Seal", "seal", max(current_pct, 92)

                pct_match = re.search(r"(\d{1,3})(?:\.\d+)?\s*%", text)
                is_pure_progress_bar = bool(pct_match) and (
                    "[=" in text
                    or "====" in text
                    or "...." in text
                    or (len(text) < 90 and not any(k in low for k in ("error", "fail", "panic", "warn", "amrestore", "complete", "verdict")))
                )
                if pct_match:
                    parsed_pct = int(pct_match.group(1))
                    if 0 <= parsed_pct <= 99:
                        # cfgutil jumps immediately to 49% right after DFU finishes and sits silent for minutes
                        # while RestoreOS transfers the actual image. Cap that premature jump at 32% so live
                        # USB-PID + USB-NCM byte-transfer telemetry drives smooth stage 02 -> 06/07 progress.
                        if (
                            tool_used == "cfgutil"
                            and "installing system" in low
                            and parsed_pct <= 49
                            and not restoreos_phase_reached
                            and current_pct < 45
                        ):
                            mapped_cfg_pct = min(32, max(20, int(parsed_pct * 0.65)))
                            current_pct = max(current_pct, mapped_cfg_pct)
                            if current_stage_key in (None, "ibss"):
                                current_stage = "Recovery Mode & iBEC"
                                current_stage_key = "ibec"
                        else:
                            current_pct = max(current_pct, parsed_pct)

                now_m = time.monotonic()
                if (
                    is_pure_progress_bar
                    and current_stage == prev_stage
                    and current_pct == last_emitted_pct
                    and (now_m - last_progress_emit_ts) < 0.35
                ):
                    return
                if is_pure_progress_bar:
                    last_progress_emit_ts = now_m
                    last_emitted_pct = current_pct

                # Keep in-memory verdict buffer bounded while full log stays on disk
                if len(captured_lines) > 4000:
                    del captured_lines[:1000]
                await _record_line(tool_used, text, current_stage, current_pct)

            while True:
                chunk = await proc.stdout.read(4096)
                if not chunk:
                    if stream_buf:
                        await _handle_output_line(stream_buf.decode("utf-8", errors="replace"))
                        stream_buf.clear()
                    break
                stream_buf.extend(chunk)
                # Flush on either \n or \r, or if a runaway line exceeds 8KB without delimiter
                while True:
                    nl_idx = stream_buf.find(b"\n")
                    cr_idx = stream_buf.find(b"\r")
                    if nl_idx == -1 and cr_idx == -1:
                        if len(stream_buf) >= 8192:
                            part = bytes(stream_buf[:4096])
                            del stream_buf[:4096]
                            await _handle_output_line(part.decode("utf-8", errors="replace"))
                            continue
                        break
                    if nl_idx == -1:
                        sep_idx = cr_idx
                    elif cr_idx == -1:
                        sep_idx = nl_idx
                    else:
                        sep_idx = min(nl_idx, cr_idx)
                    raw_segment = bytes(stream_buf[:sep_idx])
                    del stream_buf[: sep_idx + 1]
                    if raw_segment:
                        await _handle_output_line(raw_segment.decode("utf-8", errors="replace"))

            rc = await proc.wait()
            stop_console_tap.set()
            for tap_t in (console_tap_task, amp_tap_task, live_telemetry_task):
                if tap_t is not None:
                    try:
                        await asyncio.wait_for(tap_t, timeout=1.5)
                    except Exception:
                        tap_t.cancel()

            passed, verdict, failure_reason = evaluate_attempt_verdict(req.mode, rc, captured_lines)
            diagnosis = None if passed else diagnose_dfu_failure("\n".join(captured_lines), last_checkpoint=last_checkpoint)
            post_verify: Optional[dict[str, Any]] = None
            ai_analysis: Optional[dict[str, Any]] = None
            if passed:
                await _record_line(
                    "boot-verify",
                    "Restore tool exited cleanly — running 15s passive ioreg USB boot verification watchdog...",
                    "Verifying Boot",
                    98,
                    include_in_verdict=False,
                )
                try:
                    post_verify = await _verify_post_restore_boot(workflow_profile["profileId"], req.mode, max_wait_secs=15.0)
                    await _record_line(
                        "boot-verify",
                        f"Post-Restore Watchdog [{post_verify.get('status')}]: {post_verify.get('label')} — {post_verify.get('detail')}",
                        "Complete",
                        99,
                        include_in_verdict=False,
                    )
                except Exception as verify_exc:
                    logger.debug("Post-restore boot verification skipped: %s", verify_exc)
                final_summary = f"{action_label} passed via {tool_used}"
                await emit_job_log(
                    job_id,
                    "Complete",
                    100,
                    f"VERDICT: PASSED — {final_summary} (Log: {attempt_filename})",
                    "completed",
                    canonical_ecid,
                    req.mode,
                    verdict="passed",
                    attempt_log_file=attempt_filename,
                    failure_reason=None,
                    tool_used=tool_used,
                    checkpoint_id=last_checkpoint["id"] if last_checkpoint else None,
                    checkpoint_name=last_checkpoint["name"] if last_checkpoint else None,
                    checkpoint_hardware=last_checkpoint["hardware"] if last_checkpoint else None,
                    transition_state=current_transition_state,
                    attestation_level=current_attestation_level,
                    post_restore_verification=post_verify,
                )
                await emit_serial_frame("system", f"[{req.mode}] VERDICT: PASSED — {final_summary}")
            else:
                final_summary = f"{action_label} failed via {tool_used} (rc={rc})"
                detail_msg = failure_reason or f"{tool_used} exited with error code {rc}."
                if diagnosis:
                    diag_cause = diagnosis.get("rootCause") or diagnosis.get("likelyCause") or ""
                    await _record_line("diagnostics", f"[{diagnosis.get('code', 'ERR')}] {diagnosis.get('title', 'DFU Error')} — {diag_cause}")
                try:
                    ibridge_excerpt = await asyncio.to_thread(_read_latest_ibridge_updater_log)
                    ai_analysis = await asyncio.to_thread(
                        analyze_failed_device_offline,
                        log_text="\n".join(captured_lines),
                        device=target_device or {"ecid": canonical_ecid},
                        checkpoints=[last_checkpoint] if last_checkpoint else None,
                        ibridge_log_text=ibridge_excerpt,
                        data_dir=DATA_DIR,
                    )
                    if ai_analysis:
                        dev_sum = ai_analysis.get("deviceSummary") or {}
                        b_label = ", ".join(dev_sum.get("boardNumbers") or []) or dev_sum.get("boardConfig") or "Unknown"
                        p_fault = ai_analysis.get("primaryFault") or {}
                        matched_cnt = len(ai_analysis.get("schematicMatches") or [])
                        await _record_line(
                            "offline-ai",
                            f"Offline AI Brain [{b_label}]: {p_fault.get('title', 'Fault Isolated')} ({ai_analysis.get('confidence', 0)}% confidence · {matched_cnt} schematic match(es))",
                            "Failed",
                            100,
                            include_in_verdict=False,
                        )
                except Exception as ai_exc:
                    logger.warning("Offline AI board analysis failed cleanly: %s", ai_exc)
                    ai_analysis = None
                await emit_job_log(
                    job_id,
                    "Failed",
                    100,
                    f"VERDICT: FAILED — {detail_msg} (Log: {attempt_filename})",
                    "failed",
                    canonical_ecid,
                    req.mode,
                    verdict="failed",
                    attempt_log_file=attempt_filename,
                    failure_reason=detail_msg,
                    tool_used=tool_used,
                    diagnosis=diagnosis,
                    checkpoint_id=last_checkpoint["id"] if last_checkpoint else None,
                    checkpoint_name=last_checkpoint["name"] if last_checkpoint else None,
                    checkpoint_hardware=last_checkpoint["hardware"] if last_checkpoint else None,
                    transition_state=current_transition_state,
                    attestation_level=current_attestation_level,
                    ai_board_analysis=ai_analysis,
                )
                await emit_serial_frame("system", f"[{req.mode}] VERDICT: FAILED — {detail_msg}")

            await device_db.finalize_attempt_log(
                ecid=canonical_ecid,
                attempt_meta=attempt_meta,
                action=req.mode,
                passed=passed,
                summary=final_summary,
                tool_used=tool_used,
                failure_reason=failure_reason,
                ipsw_filename=selected_filename,
                diagnosis=diagnosis,
                post_restore_verification=post_verify,
                ai_board_analysis=ai_analysis,
            )
        except asyncio.CancelledError:
            stop_console_tap.set()
            for tap_t in (console_tap_task, amp_tap_task, live_telemetry_task):
                if tap_t is not None and not tap_t.done():
                    tap_t.cancel()
            await _terminate_subprocess(state.get("active_proc"))
            device_db.append_attempt_line(attempt_path, "engine", "Operation aborted by technician.")
            await device_db.finalize_attempt_log(
                ecid=canonical_ecid,
                attempt_meta=attempt_meta,
                action=req.mode,
                passed=False,
                summary=f"{action_label} aborted by technician",
                tool_used=tool_used,
                failure_reason="Aborted by technician.",
                ipsw_filename=selected_filename,
            )
            raise
        except Exception as exc:
            stop_console_tap.set()
            for tap_t in (console_tap_task, amp_tap_task, live_telemetry_task):
                if tap_t is not None and not tap_t.done():
                    tap_t.cancel()
            err_msg = f"Restore engine error: {exc}"
            diagnosis = diagnose_dfu_failure(err_msg + "\n" + "\n".join(captured_lines), last_checkpoint=last_checkpoint)
            ai_analysis_exc: Optional[dict[str, Any]] = None
            try:
                ibridge_excerpt = await asyncio.to_thread(_read_latest_ibridge_updater_log)
                ai_analysis_exc = await asyncio.to_thread(
                    analyze_failed_device_offline,
                    log_text=err_msg + "\n" + "\n".join(captured_lines),
                    device=target_device or {"ecid": canonical_ecid},
                    checkpoints=[last_checkpoint] if last_checkpoint else None,
                    ibridge_log_text=ibridge_excerpt,
                    data_dir=DATA_DIR,
                )
            except Exception:
                ai_analysis_exc = None
            device_db.append_attempt_line(attempt_path, "engine", err_msg)
            await emit_job_log(
                job_id,
                "Failed",
                100,
                f"VERDICT: FAILED — {err_msg}",
                "failed",
                canonical_ecid,
                req.mode,
                verdict="failed",
                attempt_log_file=attempt_filename,
                failure_reason=err_msg,
                tool_used=tool_used,
                diagnosis=diagnosis,
                ai_board_analysis=ai_analysis_exc,
            )
            await emit_serial_frame("system", f"[{req.mode}] VERDICT: FAILED — {err_msg}")
            await device_db.finalize_attempt_log(
                ecid=canonical_ecid,
                attempt_meta=attempt_meta,
                action=req.mode,
                passed=False,
                summary=f"{action_label} exception: {exc}",
                tool_used=tool_used,
                failure_reason=err_msg,
                ipsw_filename=selected_filename,
                diagnosis=diagnosis,
                ai_board_analysis=ai_analysis_exc,
            )
        finally:
            _release_sleep_assertion(sleep_token)
            if state.get("active_proc") is not None:
                state["active_proc"] = None
            if state.get("active_job_task") is asyncio.current_task():
                state["active_job_task"] = None

    job_task = asyncio.create_task(_run_restore_job())
    state["active_job_task"] = job_task
    return {
        "ok": True,
        "jobId": job_id,
        "toolUsed": tool_used,
        "ipswFilename": selected_filename,
        "waitingForDownload": pending_download_record is not None,
        "autoCorrected": auto_corrected_note,
        "attemptLogFile": attempt_filename,
    }


@app.post("/api/jobs/abort")
async def abort_active_job() -> dict[str, Any]:
    proc = state.get("active_proc")
    task = state.get("active_job_task")
    active = state.get("active_job")
    terminated = await _terminate_subprocess(proc, timeout=2.0)
    state["active_proc"] = None
    if task is not None and not task.done():
        task.cancel()
        terminated = True
    state["active_job_task"] = None
    if active and active.get("status") == "running":
        await emit_job_log(
            active["jobId"],
            "Aborted",
            100,
            "Operation aborted by technician.",
            "failed",
            active.get("ecid"),
            active.get("mode"),
            verdict="failed",
            attempt_log_file=active.get("attemptLogFile"),
            failure_reason="Aborted by technician.",
            tool_used=active.get("toolUsed"),
        )
    return {"ok": True, "terminated": terminated}


@app.get("/api/diagnostics/dfu-errors")
async def list_dfu_errors() -> dict[str, Any]:
    return {"errors": list(DFU_ERROR_KB.values())}


@app.post("/api/diagnostics/decode")
async def decode_dfu_error(req: DiagnoseErrorRequest) -> dict[str, Any]:
    match = diagnose_dfu_failure(req.query)
    return {"matched": match is not None, "diagnosis": match}



# ------------------------------------------------------------------------------
# One-Click USB-C UART Serial & idevicesyslog Streaming Engine
# ------------------------------------------------------------------------------
def detect_serial_ports() -> list[str]:
    candidates: list[str] = []
    for pattern in ("/dev/cu.debug-console", "/dev/cu.usbserial*", "/dev/cu.usbmodem*"):
        candidates.extend(sorted(glob.glob(pattern)))
    seen: set[str] = set()
    unique: list[str] = []
    for port in candidates:
        if port not in seen:
            seen.add(port)
            unique.append(port)
    return unique


def detect_serial_port_details() -> list[dict[str, Any]]:
    details_by_path: dict[str, dict[str, Any]] = {}
    if serial_list_ports is not None:
        try:
            for p in serial_list_ports.comports():
                dev_path = str(getattr(p, "device", "") or "")
                if not dev_path:
                    continue
                desc = str(getattr(p, "description", "") or "")
                mfg = str(getattr(p, "manufacturer", "") or "")
                vid = getattr(p, "vid", None)
                pid = getattr(p, "pid", None)
                is_apple_debug = bool(
                    "debug-console" in dev_path.lower()
                    or vid == 0x05AC
                    or "apple" in mfg.lower()
                    or "apple" in desc.lower()
                    or "bonobo" in desc.lower()
                )
                details_by_path[dev_path] = {
                    "path": dev_path,
                    "description": desc or "USB Serial Device",
                    "manufacturer": mfg or "Unknown",
                    "vid": f"0x{vid:04X}" if isinstance(vid, int) else None,
                    "pid": f"0x{pid:04X}" if isinstance(pid, int) else None,
                    "isAppleDebug": is_apple_debug,
                }
        except Exception:
            pass
    for path in detect_serial_ports():
        if path not in details_by_path:
            is_debug = "debug-console" in path.lower()
            details_by_path[path] = {
                "path": path,
                "description": "Apple USB-C Debug Console" if is_debug else "USB Serial Adapter",
                "manufacturer": "Apple Inc." if is_debug else "Unknown",
                "vid": "0x05AC" if is_debug else None,
                "pid": None,
                "isAppleDebug": is_debug,
            }
    return list(details_by_path.values())


async def stop_serial_stream_internal() -> None:
    state["serial_active"] = False
    task = state.get("serial_task")
    if task and not task.done():
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
    await _terminate_subprocess(state.get("serial_proc"), timeout=2.0)
    ser_conn = state.get("serial_conn")
    if ser_conn is not None:
        try:
            ser_conn.close()
        except Exception:
            pass
    state["serial_task"] = None
    state["serial_proc"] = None
    state["serial_conn"] = None
    state["serial_port"] = None


@app.get("/api/serial/ports")
async def get_serial_ports() -> dict[str, Any]:
    ports = detect_serial_ports()
    port_details = detect_serial_port_details()
    if state["demo_mode"] and not ports:
        ports = ["/dev/cu.debug-console (Simulated UART)"]
        port_details = [
            {
                "path": "/dev/cu.debug-console (Simulated UART)",
                "description": "Apple USB-C Debug Console (Simulated)",
                "manufacturer": "Apple Inc.",
                "vid": "0x05AC",
                "pid": "0x1227",
                "isAppleDebug": True,
            }
        ]
    return {
        "ports": ports,
        "portDetails": port_details,
        "active": state["serial_active"],
        "activePort": state["serial_port"],
        "activeLogFile": state["serial_log_file"],
    }


_IBOOT_USB_ALLOWED_PREFIXES = (
    "getenv",
    "printenv",
    "setenv auto-boot ",
    "setenv boot-args ",
    "saveenv",
    "help",
    "devicetree",
    "reboot",
    "fsboot",
    "go",
    "bgcolor",
    "diags",
    "syscfg",
)

_CHECKPOINT_DECODE_HINTS: dict[str, str] = {
    "0x60e": "NAND / ANS2 storage firmware update (PP2V5_NAND / U8600)",
    "0x667": "MacEFI SPI ROM firmware commit (PP3V3_G3H / U6100 SPI)",
    "0x1304": "Display TCON / eDP / Touch ID firmware handoff (J8500 / PP3V3_S0SW_LCD)",
    "0x130a": "Battery Management Unit (BMU) / Charger SMBUS update (U7000 / I2C_PWR)",
    "0x130c": "Trackpad / IPD / AHT flex firmware update (J6700 / PP3V3_S4_TPAD)",
    "0x1311": "Wi-Fi / Bluetooth PCIe module update (WLAN / BT radio)",
    "0x132f": "Stockholm Secure Element (SE) personalization & TSS ticket commit",
    "0x1330": "Touch Bar / DFR / Embedded controller firmware update",
}


def _validate_iboot_usb_command(raw_cmd: str) -> str:
    """Strictly validate an iBoot USB command before passing to irecovery -c (blocks shell metacharacters)."""
    clean = (raw_cmd or "").strip()
    if not clean or len(clean) > 120:
        raise HTTPException(status_code=400, detail="iBoot command must be 1–120 characters.")
    if any(ch in clean for ch in (";", "|", "&", "$", "`", "\n", "\r", ">", "<")):
        raise HTTPException(status_code=400, detail="Invalid control characters in iBoot command.")
    low = clean.lower()
    allowed = False
    for pref in _IBOOT_USB_ALLOWED_PREFIXES:
        if pref.endswith(" "):
            if low.startswith(pref) and len(low) > len(pref):
                allowed = True
                break
        elif low == pref or low.startswith(pref + " "):
            allowed = True
            break
    if not allowed:
        raise HTTPException(
            status_code=400,
            detail=(
                f"iBoot USB command '{clean}' is not in the safe allow-list. "
                "Allowed: getenv, getenv <var>, printenv, setenv auto-boot <true|false>, saveenv, devicetree, help, fsboot, diags, syscfg, reboot."
            ),
        )
    return clean


def _parse_ioreg_apple_usb_snapshot(out: str) -> list[dict[str, str]]:
    """Parse passive ioreg -p IOUSB output for Apple (VID 0x05AC) devices."""
    pid_labels = {
        0x1227: "BootROM DFU (0x1227)",
        0x1281: "Recovery / iBoot (0x1281)",
        0x1881: "RestoreOS (0x1881)",
        0x1901: "Apple Silicon BootedOS (0x1901)",
        0x1905: "Apple Bridge / T2 BootedOS (0x1905)",
    }
    spd_map = {
        "0": "1.5 Mbps",
        "1": "12 Mbps",
        "2": "480 Mbps (High-Speed)",
        "3": "5 Gbps (SuperSpeed)",
        "4": "10 Gbps (SuperSpeed+)",
    }
    found: list[dict[str, str]] = []
    for blk in re.split(r"\n\s*\+-o\s+", out or ""):
        m_vid = re.search(r'"idVendor"\s*=\s*(0x[0-9a-fA-F]+|\d+)', blk)
        if not m_vid or int(m_vid.group(1), 0) != 0x05AC:
            continue
        first_line = blk.splitlines()[0].strip().split("<")[0].strip() if blk.splitlines() else "Apple USB Device"
        m_pid = re.search(r'"idProduct"\s*=\s*(0x[0-9a-fA-F]+|\d+)', blk)
        m_loc = re.search(r'"locationID"\s*=\s*(0x[0-9a-fA-F]+|\d+)', blk)
        m_ser = re.search(r'"USB Serial Number"\s*=\s*"([^"]+)"', blk)
        m_spd = re.search(r'"Device Speed"\s*=\s*(\d+)', blk)
        pid = int(m_pid.group(1), 0) if m_pid else 0
        found.append(
            {
                "name": first_line,
                "pidHex": f"0x{pid:04X}",
                "modeLabel": pid_labels.get(pid, f"PID 0x{pid:04X}"),
                "location": f"0x{int(m_loc.group(1), 0):08X}" if m_loc else "Unknown",
                "speed": spd_map.get(m_spd.group(1), "Unknown") if m_spd else "Unknown",
                "serialString": m_ser.group(1) if m_ser else "",
            }
        )
    return found


def _read_recent_panic_and_crash_summaries(max_files: int = 8) -> list[str]:
    """Read headers & fault lines from recent macOS/BridgeOS .panic and .ips diagnostic reports."""
    if not IS_MACOS or state.get("demo_mode"):
        return []
    dirs = [
        Path("/Library/Logs/DiagnosticReports"),
        Path.home() / "Library" / "Logs" / "DiagnosticReports",
    ]
    candidates: list[Path] = []
    for d in dirs:
        if not d.is_dir():
            continue
        try:
            for pat in ("*.panic", "*.ips", "*BridgeOS*", "*AMPDevices*", "*iBridge*"):
                for fp in d.glob(pat):
                    if fp.is_file():
                        candidates.append(fp)
        except Exception:
            continue
    # Deduplicate and sort newest first
    unique: dict[str, Path] = {str(p): p for p in candidates}
    ordered = sorted(
        unique.values(),
        key=lambda x: x.stat().st_mtime if x.exists() else 0.0,
        reverse=True,
    )[:max_files]
    out: list[str] = []
    for fp in ordered:
        try:
            mtime_iso = datetime.fromtimestamp(fp.stat().st_mtime, tz=timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
            out.append(f"=== {fp.name} ({mtime_iso}) ===")
            text = fp.read_text(encoding="utf-8", errors="replace")[:4000]
            interesting = [
                ln.strip()
                for ln in text.splitlines()
                if any(
                    k in ln.lower()
                    for k in (
                        "panic(",
                        "panicstring",
                        "debugger message",
                        "product",
                        "build",
                        "macososversion",
                        "bridgeos",
                        "soc",
                        "ans2",
                        "sep",
                        "pmgr",
                        "i2c",
                        "exception",
                        "termination",
                        "amrestore",
                    )
                )
            ][:8]
            if interesting:
                for ln in interesting:
                    out.append(f"  {ln[:220]}")
            else:
                first_lines = [ln.strip()[:180] for ln in text.splitlines() if ln.strip()][:3]
                for ln in first_lines:
                    out.append(f"  {ln}")
        except Exception:
            continue
    return out


def _extract_checkpoint_timeline(raw_text: str) -> list[str]:
    """Extract Apple restore checkpoints and AMRestore errors with hardware subsystem hints."""
    lines_out: list[str] = []
    seen_last = ""
    for ln in (raw_text or "").splitlines():
        s = ln.strip()
        if not s:
            continue
        low = s.lower()
        m_cp = re.search(r"(0x[0-9a-fA-F]{3,4})", s)
        is_cp = "checkpoint" in low or "update_" in low or "amrestoreerrordomain" in low or "restoreos" in low or "bootedos" in low or "personaliz" in low or "status 0xe000" in low or "error " in low
        if not is_cp:
            continue
        if s == seen_last:
            continue
        seen_last = s
        hint = ""
        if m_cp:
            code_low = m_cp.group(1).lower()
            if code_low in _CHECKPOINT_DECODE_HINTS:
                hint = f"  <-- [{_CHECKPOINT_DECODE_HINTS[code_low]}]"
        lines_out.append(f"{s[:240]}{hint}")
    return lines_out[-60:]


@app.post("/api/serial/start")
async def start_serial_stream(req: SerialStartRequest) -> dict[str, Any]:
    canonical_ecid_guard = normalize_ecid(req.ecid) if req.ecid else None
    target_device = await _resolve_target_device_for_guard(
        canonical_ecid_guard,
        refresh_if_empty=bool(state["demo_mode"]),
    )
    workflow_profile = build_device_workflow_profile(target_device)

    # Cable-only USB-C streams (usbc_dfu_stream, usbc_port_watch, ibridge_tail_stream, iboot_usb_console)
    # require ZERO extra hardware and work on BOTH Apple Silicon & Intel T2 Macs!
    if req.mode == "iboot_usb_console" and _is_restore_job_running():
        raise HTTPException(
            status_code=409,
            detail="Cannot attach interactive USB-C iBoot console while a DFU restore/revive is running. Use 'Stream USB-C Boot & Restore Logs' (100% passive) instead.",
        )

    if req.mode in ("attach", "reboot_serial"):
        if target_device is not None and workflow_profile["profileId"] in ("intel_t2", "ios"):
            raise HTTPException(
                status_code=400,
                detail=workflow_profile["blockedCommandReasons"].get(
                    "uart1v2Serial",
                    "1.2V SBU1/SBU2 USB-C UART is not supported for this target architecture.",
                ),
            )
        if not state["demo_mode"] and (
            not HOST_IS_APPLE_SILICON
            or (target_device is not None and not workflow_profile["supportedCommands"]["uart1v2Serial"])
        ):
            raise HTTPException(
                status_code=400,
                detail=workflow_profile["blockedCommandReasons"].get(
                    "uart1v2Serial",
                    "1.2V SBU1/SBU2 UART trigger via macvdmtool requires an Apple Silicon host Mac.",
                ),
            )
    elif req.mode == "idevicesyslog":
        if target_device is not None and not workflow_profile["supportedCommands"]["idevicesyslog"]:
            raise HTTPException(
                status_code=400,
                detail=workflow_profile["blockedCommandReasons"].get(
                    "idevicesyslog",
                    "idevicesyslog is an iOS/iPadOS Normal-mode stream and is blocked for this target.",
                ),
            )

    await stop_serial_stream_internal()

    if req.port and not state["demo_mode"] and req.mode in ("attach", "reboot_serial"):
        if not SERIAL_PORT_RE.match(req.port):
            raise HTTPException(status_code=400, detail="Serial port must be a valid /dev/cu.* path.")

    tag_prefix = (req.serialNumber or req.ecid or "apple_target").replace("0x", "")
    tag_prefix = re.sub(r"[^A-Za-z0-9_-]", "", tag_prefix)[:32] or "apple_target"
    ts_slug = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    log_filename = f"{tag_prefix}_{req.mode}_{ts_slug}.log"
    log_path = validate_safe_path(SERIAL_LOGS_DIR, log_filename, ".log")

    state["serial_active"] = True
    state["serial_mode"] = req.mode
    state["serial_log_file"] = log_filename

    canonical_ecid = normalize_ecid(req.ecid) if req.ecid else None
    if canonical_ecid:
        await device_db.append_history(
            ecid=canonical_ecid,
            action="serial",
            status="info",
            summary=f"Started {req.mode} cable log capture -> {log_filename}",
            log_file=log_filename,
        )

    async def _demo_serial_runner() -> None:
        with log_path.open("a", encoding="utf-8") as log_fh:
            mode_labels = {
                "usbc_dfu_stream": ("usb-c:dfu-log-stream", "Live USB-C DFU / RestoreOS / iBoot Unified Stream active (Zero extra hardware · Passive)"),
                "usbc_port_watch": ("usb-c:port-ncm-watch", "Live USB-C DFU Port Enumeration & anri0 NCM Monitor active (Zero extra hardware · Passive)"),
                "ibridge_tail_stream": ("usb-c:ibridge-tail", "Live iBridgeUpdater / Restore Log Tailer active (Zero extra hardware · Passive)"),
                "iboot_usb_console": ("usb-c:iboot-irecovery", "Interactive Pure USB-C iBoot Console active via irecovery (Zero extra hardware) — type getenv, printenv, devicetree, reboot"),
                "idevicesyslog": ("usbmuxd:idevicesyslog", "Attached to idevicesyslog stream over USB..."),
            }
            port_lbl, banner = mode_labels.get(
                req.mode,
                ("/dev/cu.debug-console", f"macvdmtool {'reboot serial' if req.mode == 'reboot_serial' else 'serial'} -> 1.2V UART debug console enabled ({req.baudrate} 8N1)"),
            )
            state["serial_port"] = port_lbl
            await emit_serial_frame("system", banner, log_fh)
            if req.mode == "iboot_usb_console":
                await emit_serial_frame("usb-probe", "CPID: 0x8122  BDID: 0x0A  ECID: 0x001E008C26D30026  MODE: Recovery (0x1281)", log_fh)
                await emit_serial_frame("usb-probe", "SRTG: iBoot-11881.41.5  CPFM: 0x03  PROD: true  auto-boot=true", log_fh)
                while state["serial_active"]:
                    await asyncio.sleep(0.5)
                return
            demo_feed = (
                [
                    "[AMPDevicesAgent] Target enumerated over USB-C DFU port: VID=0x05AC PID=0x1227 (BootROM DFU) @480Mbps",
                    "[AMRestore] Sending iBSS -> iBEC over USB-C DFU endpoint...",
                    "[IOUSBHost] Target transitioned PID 0x1227 (DFU) -> 0x1881 (RestoreOS) on anri0 USB-NCM",
                    "[iBridgeUpdater] Started checkpoint id: 0x60E (update_NAND_firmware) — ANS2 healthy",
                    "[iBridgeUpdater] Started checkpoint id: 0x132F (await_update_se) — Stockholm SE TSS OK",
                    "[AMPDevicesAgent] RestoreOS ASR transfer 240.0 MB TX (anri0 Oerrs=0) -> sealing BootedOS",
                ]
                if req.mode in ("usbc_dfu_stream", "usbc_port_watch", "ibridge_tail_stream")
                else DEMO_SERIAL_LINES
            )
            frame_src = "usb-probe" if req.mode in ("usbc_dfu_stream", "usbc_port_watch", "ibridge_tail_stream") else ("syslog" if req.mode == "idevicesyslog" else "uart")
            idx = 0
            while state["serial_active"]:
                line = demo_feed[idx % len(demo_feed)]
                await emit_serial_frame(frame_src, line, log_fh)
                idx += 1
                await asyncio.sleep(0.95)

    async def _native_serial_runner() -> None:
        with log_path.open("a", encoding="utf-8") as log_fh:
            # --- 1. Pure USB-C Cable Live Unified DFU / iBoot / RestoreOS / Kernel Stream (Zero Extra Hardware) ---
            if req.mode == "usbc_dfu_stream":
                state["serial_port"] = "usb-c:dfu-log-stream"
                await emit_serial_frame(
                    "system",
                    f"Pure USB-C Cable Live Log Stream active (AMPDevicesAgent / AMRestore / iBridgeUpdater / usbmuxd / AppleHPM / IOUSB) — Zero extra hardware. Recording -> ./serial_logs/{log_filename}",
                    log_fh,
                )
                predicate = (
                    'process IN {"AMPDevicesAgent", "AMPDeviceDiscoveryAgent", "iBridgeUpdater", "usbmuxd", '
                    '"Apple Configurator", "MobileDeviceUpdater", "mobiledevice", "cfgutil"} '
                    'OR subsystem BEGINSWITH "com.apple.MobileDevice" '
                    'OR subsystem BEGINSWITH "com.apple.amp" '
                    'OR eventMessage CONTAINS[c] "AMRestore" '
                    'OR eventMessage CONTAINS[c] "RestoreOS" '
                    'OR eventMessage CONTAINS[c] "iBoot" '
                    'OR eventMessage CONTAINS[c] "AppleHPM" '
                    'OR eventMessage CONTAINS[c] "0x1227" '
                    'OR eventMessage CONTAINS[c] "0x1281" '
                    'OR eventMessage CONTAINS[c] "0x1881"'
                )
                proc = None
                try:
                    proc = await asyncio.create_subprocess_exec(
                        "/usr/bin/log",
                        "stream",
                        "--style",
                        "compact",
                        "--predicate",
                        predicate,
                        stdout=asyncio.subprocess.PIPE,
                        stderr=asyncio.subprocess.STDOUT,
                    )
                    state["serial_proc"] = proc
                    assert proc.stdout is not None
                    while state["serial_active"]:
                        raw = await proc.stdout.readline()
                        if not raw:
                            break
                        decoded = raw.decode("utf-8", errors="replace").rstrip()
                        if decoded and not decoded.startswith("Filtering the log data"):
                            await emit_serial_frame("usb-probe", decoded, log_fh)
                except Exception as exc:
                    await emit_serial_frame("system", f"error: macOS unified log stream failed: {exc}", log_fh)
                finally:
                    await _terminate_subprocess(proc, timeout=2.0)
                    state["serial_proc"] = None
                    state["serial_active"] = False
                    state["serial_port"] = None
                return

            # --- 2. Pure USB-C DFU Port Enumeration & RestoreOS NCM Live Monitor (Zero Extra Hardware · 100% Passive) ---
            if req.mode == "usbc_port_watch":
                state["serial_port"] = "usb-c:port-ncm-watch"
                await emit_serial_frame(
                    "system",
                    f"Pure USB-C Port & RestoreOS NCM Monitor started (100% passive ioreg + netstat anri0 — safe during active restores). Recording -> ./serial_logs/{log_filename}",
                    log_fh,
                )
                last_sig = ""
                last_tx = -1
                last_ts = time.monotonic()
                try:
                    while state["serial_active"]:
                        rc_io, out_io, _ = await run_cmd(["/usr/sbin/ioreg", "-p", "IOUSB", "-w0", "-l"], timeout=3.5)
                        devs = _parse_ioreg_apple_usb_snapshot(out_io) if rc_io == 0 else []
                        sig = "|".join(f"{d['pidHex']}@{d['location']}@{d['speed']}" for d in devs)
                        if sig != last_sig:
                            last_sig = sig
                            if not devs:
                                await emit_serial_frame("usb-probe", "[USB-C Port] No Apple target (VID 0x05AC) currently enumerated on DFU port.", log_fh)
                            else:
                                for d in devs:
                                    await emit_serial_frame(
                                        "usb-probe",
                                        f"[USB-C Transition] {d['name']} -> {d['modeLabel']} | Location={d['location']} | Speed={d['speed']}",
                                        log_fh,
                                    )
                                    if d["serialString"]:
                                        await emit_serial_frame("usb-probe", f"  BootROM / USB Serial String: {d['serialString']}", log_fh)

                        rc_ns, out_ns, _ = await run_cmd(["/usr/sbin/netstat", "-ibn"], timeout=2.5)
                        if rc_ns == 0 and out_ns:
                            now_t = time.monotonic()
                            for ln in out_ns.splitlines():
                                if ln.startswith("anri") and "Link#" in ln:
                                    cols = ln.split()
                                    if len(cols) >= 10 and cols[9].isdigit():
                                        obytes = int(cols[9])
                                        ibytes = int(cols[6]) if cols[6].isdigit() else 0
                                        oerrs = cols[8]
                                        if last_tx != obytes:
                                            dt = max(0.2, now_t - last_ts)
                                            rate_mbps = ((obytes - last_tx) / (1024 * 1024) / dt) if last_tx >= 0 and obytes >= last_tx else 0.0
                                            last_tx = obytes
                                            last_ts = now_t
                                            await emit_serial_frame(
                                                "usb-probe",
                                                f"[RestoreOS NCM {cols[0]}] TX={obytes / (1024 * 1024):.2f} MB ({rate_mbps:.2f} MB/s) | RX={ibytes / (1024 * 1024):.2f} MB | Oerrs={oerrs}",
                                                log_fh,
                                            )
                                    break
                        await asyncio.sleep(1.5)
                finally:
                    state["serial_active"] = False
                    state["serial_port"] = None
                return

            # --- 3. Pure USB-C Live iBridgeUpdater / Restore File Tailer (Zero Extra Hardware · 100% Passive) ---
            if req.mode == "ibridge_tail_stream":
                state["serial_port"] = "usb-c:ibridge-tail"
                logs_dir = Path.home() / "Library" / "Logs" / "iBridge Updater Logs"
                await emit_serial_frame(
                    "system",
                    f"Watching {logs_dir} for live iBridgeUpdater / Restore checkpoints (Zero extra hardware). Recording -> ./serial_logs/{log_filename}",
                    log_fh,
                )
                current_file: Optional[Path] = None
                file_offset = 0
                try:
                    while state["serial_active"]:
                        newest: Optional[Path] = None
                        if logs_dir.is_dir():
                            cands = sorted(
                                logs_dir.glob("iBridgeUpdater-*.log"),
                                key=lambda x: x.stat().st_mtime if x.exists() else 0.0,
                                reverse=True,
                            )
                            if cands:
                                newest = cands[0]
                        if newest is not None and newest != current_file:
                            current_file = newest
                            raw_bytes = newest.read_bytes()
                            file_offset = len(raw_bytes)
                            raw_init = raw_bytes.decode("utf-8", errors="replace")
                            await emit_serial_frame("system", f"Tailing {newest.name} (showing latest 25 lines + live updates)...", log_fh)
                            for ln in raw_init.splitlines()[-25:]:
                                if ln.strip():
                                    await emit_serial_frame("usb-probe", ln.strip(), log_fh)
                        elif current_file is not None and current_file.is_file():
                            size_now = current_file.stat().st_size
                            if size_now > file_offset:
                                with current_file.open("rb") as fh:
                                    fh.seek(file_offset)
                                    chunk = fh.read(size_now - file_offset)
                                file_offset = size_now
                                for ln in chunk.decode("utf-8", errors="replace").splitlines():
                                    if ln.strip():
                                        await emit_serial_frame("usb-probe", ln.strip(), log_fh)
                        await asyncio.sleep(1.0)
                finally:
                    state["serial_active"] = False
                    state["serial_port"] = None
                return

            # --- 4. Pure USB-C Interactive iBoot Console via irecovery (Zero Extra Hardware!) ---
            if req.mode == "iboot_usb_console":
                irec_bin = resolve_tool_binary("irecovery")
                if not irec_bin:
                    await emit_serial_frame(
                        "system",
                        "error: irecovery is not installed. Install libirecovery via Helper Tools Manager to run Pure USB-C iBoot Console.",
                        log_fh,
                    )
                    state["serial_active"] = False
                    return
                state["serial_port"] = "usb-c:iboot-irecovery"
                await emit_serial_frame(
                    "system",
                    f"Pure USB-C Interactive iBoot Console attached via {irec_bin} (Zero extra hardware). Pulling BootROM/iBoot identity...",
                    log_fh,
                )
                rc_q, out_q, err_q = await run_cmd([irec_bin, "-q"], timeout=6.0)
                combined_q = (out_q or "") + ("\n" + err_q if err_q else "")
                q_lines = [ln.strip() for ln in combined_q.splitlines() if ln.strip()]
                if q_lines:
                    for ln in q_lines:
                        await emit_serial_frame("usb-probe", ln, log_fh)
                else:
                    await emit_serial_frame(
                        "system",
                        f"warn: irecovery -q returned rc={rc_q}. Connect MacBook via USB-C DFU port in DFU (0x1227) or Recovery/iBoot (0x1281).",
                        log_fh,
                    )
                await emit_serial_frame(
                    "system",
                    "Ready for Pure USB-C iBoot commands (in Recovery 0x1281): getenv, getenv boot-args, getenv auto-boot, getenv serial-number, setenv auto-boot true, saveenv, reboot.",
                    log_fh,
                )
                try:
                    while state["serial_active"]:
                        await asyncio.sleep(0.5)
                finally:
                    state["serial_active"] = False
                    state["serial_port"] = None
                return

            # --- 5. Optional iOS/iPadOS idevicesyslog ---
            if req.mode == "idevicesyslog":
                syslog_bin = resolve_tool_binary("idevicesyslog")
                if not syslog_bin:
                    await emit_serial_frame("system", "error: idevicesyslog not found. Run ./setup_and_run.sh.", log_fh)
                    state["serial_active"] = False
                    return
                state["serial_port"] = "usbmuxd:idevicesyslog"
                await emit_serial_frame("system", "Attached to idevicesyslog stream over USB...", log_fh)
                proc = None
                try:
                    proc = await asyncio.create_subprocess_exec(
                        syslog_bin,
                        stdout=asyncio.subprocess.PIPE,
                        stderr=asyncio.subprocess.STDOUT,
                    )
                    state["serial_proc"] = proc
                    assert proc.stdout is not None
                    while state["serial_active"]:
                        raw = await proc.stdout.readline()
                        if not raw:
                            break
                        await emit_serial_frame("syslog", raw.decode("utf-8", errors="replace").rstrip(), log_fh)
                finally:
                    await _terminate_subprocess(proc, timeout=2.0)
                    state["serial_proc"] = None
                    state["serial_active"] = False
                    state["serial_port"] = None
                return

            # --- 6. Optional External 1.2V Hardware UART Adapter (attach / reboot_serial) ---
            subcmd: Literal["serial", "reboot_serial"] = "reboot_serial" if req.mode == "reboot_serial" else "serial"
            await emit_serial_frame("system", f"Sending USB-PD VDM via macvdmtool ({subcmd})...", log_fh)
            rc, out, err = await run_macvdmtool(subcmd, use_elevation=req.useElevation)
            if out.strip():
                await emit_serial_frame("system", out.strip(), log_fh)
            if rc != 0 and err.strip():
                await emit_serial_frame(
                    "system",
                    f"warn: macvdmtool returned rc={rc}: {err.strip()} — scanning existing /dev/cu.* ports anyway.",
                    log_fh,
                )

            selected_port = req.port
            if not selected_port:
                for _ in range(8):
                    ports = detect_serial_ports()
                    if ports:
                        selected_port = ports[0]
                        break
                    await asyncio.sleep(0.5)

            if not selected_port:
                await emit_serial_frame(
                    "system",
                    "error: No /dev/cu.debug-console or /dev/cu.usbserial* hardware UART adapter detected. Use 'Stream USB-C Boot & Restore Logs' or 'Open USB-C iBoot Console' for zero-extra-hardware USB-C DFU logging.",
                    log_fh,
                )
                state["serial_active"] = False
                return

            if serial is None:
                await emit_serial_frame("system", "error: pyserial is not installed in Python environment.", log_fh)
                state["serial_active"] = False
                return

            state["serial_port"] = selected_port
            await emit_serial_frame(
                "system",
                f"Opened {selected_port} at {req.baudrate} baud (8N1). Recording to ./serial_logs/{log_filename}",
                log_fh,
            )

            loop = asyncio.get_running_loop()
            ser_conn = None
            try:
                ser_conn = serial.Serial(selected_port, baudrate=req.baudrate, timeout=0.25)
                state["serial_conn"] = ser_conn
                while state["serial_active"]:
                    raw_bytes = await loop.run_in_executor(None, ser_conn.readline)
                    if raw_bytes:
                        decoded = raw_bytes.decode("utf-8", errors="replace").rstrip("\r\n")
                        if decoded:
                            await emit_serial_frame("uart", decoded, log_fh)
                    else:
                        await asyncio.sleep(0.05)
            except Exception as exc:
                await emit_serial_frame("system", f"error: Serial port read error on {selected_port}: {exc}", log_fh)
            finally:
                state["serial_conn"] = None
                if ser_conn is not None:
                    try:
                        ser_conn.close()
                    except Exception:
                        pass
                state["serial_active"] = False

    runner = _demo_serial_runner() if state["demo_mode"] else _native_serial_runner()
    state["serial_task"] = asyncio.create_task(runner)
    return {
        "ok": True,
        "mode": req.mode,
        "logFile": log_filename,
        "port": state["serial_port"],
    }


@app.post("/api/serial/send")
async def send_serial_command(req: SerialSendRequest) -> dict[str, Any]:
    if not state.get("serial_active"):
        raise HTTPException(
            status_code=400,
            detail="Console is not active. Click 'Open USB-C iBoot Console' (cable-only) or attach an optional UART adapter first.",
        )

    # Pure USB-C Interactive iBoot Shell via irecovery -c (Zero Extra Hardware!)
    if state.get("serial_mode") == "iboot_usb_console":
        if _is_restore_job_running():
            raise HTTPException(
                status_code=409,
                detail="Blocked interactive iBoot USB command while a DFU restore/revive is running.",
            )
        clean_cmd = _validate_iboot_usb_command(req.command)
        await emit_serial_frame("system", f"USB-C iBoot TX> {clean_cmd}")
        if state["demo_mode"] or not IS_MACOS:
            demo_reply = {
                "getenv": "auto-boot=true | boot-args=-v | boot-stage=iBoot-11881.41.5 | serial-number=C02DEMO12345",
                "getenv auto-boot": "auto-boot=true",
                "getenv boot-args": "boot-args=-v debug=0x144",
                "getenv serial-number": "serial-number=C02DEMO12345",
                "printenv": "auto-boot=true  boot-args=-v  oblit-inprogress=0  config=j514sap",
                "reboot": "[iBoot USB] Rebooting target SoC over USB-C DFU cable...",
            }.get(clean_cmd.lower(), f"[iBoot USB] Executed '{clean_cmd}' over USB-C DFU port (demo)")
            await emit_serial_frame("usb-probe", demo_reply)
            return {"ok": True, "bytesWritten": len(clean_cmd.encode("utf-8")), "output": demo_reply}

        irec_bin = resolve_tool_binary("irecovery")
        if not irec_bin:
            raise HTTPException(status_code=400, detail="irecovery is not installed. Install libirecovery in Helper Tools Manager.")
        low_cmd = clean_cmd.lower()
        if low_cmd.startswith("getenv ") and len(clean_cmd.split(None, 1)) == 2:
            var_name = clean_cmd.split(None, 1)[1].strip()
            rc, out, err = await run_cmd([irec_bin, "-g", var_name], timeout=6.0)
        else:
            rc, out, err = await run_cmd([irec_bin, "-c", clean_cmd], timeout=6.0)
        combined = (out or "") + ("\n" + err if err else "")
        reply_lines = [ln.strip() for ln in combined.splitlines() if ln.strip()] or [
            f"irecovery exited rc={rc} (interactive iBoot commands require Recovery Mode 0x1281; DFU 0x1227 only supports irecovery -q)."
        ]
        for ln in reply_lines[:40]:
            await emit_serial_frame("usb-probe", ln)
        return {
            "ok": rc == 0,
            "bytesWritten": len(clean_cmd.encode("utf-8")),
            "output": "\n".join(reply_lines),
        }

    suffix = "\r\n" if req.appendNewline else ""
    payload = f"{req.command}{suffix}"
    if state["demo_mode"]:
        await emit_serial_frame("system", f"TX> {req.command}")
        await emit_serial_frame("uart", f"[iBoot-sh] ack '{req.command}' (simulated UART loopback)")
        return {"ok": True, "bytesWritten": len(payload.encode("utf-8"))}

    ser_conn = state.get("serial_conn")
    if ser_conn is None or not getattr(ser_conn, "is_open", False):
        raise HTTPException(
            status_code=400,
            detail="Current stream is read-only. Click 'Open USB-C iBoot Console' to send iBoot commands over a plain USB-C cable.",
        )
    loop = asyncio.get_running_loop()
    written = await loop.run_in_executor(None, ser_conn.write, payload.encode("utf-8", errors="replace"))
    await emit_serial_frame("system", f"TX> {req.command}")
    return {"ok": True, "bytesWritten": int(written or 0)}


class SerialUsbProbeRequest(BaseModel):
    probe: Literal[
        "ioreg_usb_tree",
        "usb_pd_power",
        "cfgutil_identity",
        "irecovery_bootrom",
        "iboot_env_pull",
        "iboot_cmd_exec",
        "amp_unified_log_pull",
        "usb_kernel_events_pull",
        "checkpoint_timeline_pull",
        "panic_crash_logs_pull",
        "vdm_serial_enable",
        "vdm_dfu_trigger",
        "vdm_reboot",
        "ncm_restore_stats",
        "ibridge_logs_tail",
        "idevice_diagnostics",
    ]
    ecid: Optional[str] = None
    arg: Optional[str] = None


_PASSIVE_USB_PROBES = {
    "ioreg_usb_tree",
    "usb_pd_power",
    "ncm_restore_stats",
    "ibridge_logs_tail",
    "amp_unified_log_pull",
    "usb_kernel_events_pull",
    "checkpoint_timeline_pull",
    "panic_crash_logs_pull",
}
_VDM_USB_PROBES = {"vdm_serial_enable", "vdm_dfu_trigger", "vdm_reboot"}


def _is_restore_job_running() -> bool:
    aj = state.get("active_job")
    return bool(
        isinstance(aj, dict)
        and aj.get("status") == "running"
        and aj.get("mode") in ("revive", "restore")
    )


@app.post("/api/serial/usb-probe")
async def run_serial_usb_probe(req: SerialUsbProbeRequest) -> dict[str, Any]:
    """
    Execute an allow-listed cable-only hardware diagnostic command over the MacBook USB-C DFU port
    (zero extra hardware required) and stream the extracted output directly into the Serial Console.
    Active USB control probes are strictly blocked while a restore/revive job is running.
    """
    probe_id = req.probe
    is_passive = probe_id in _PASSIVE_USB_PROBES

    if not is_passive and _is_restore_job_running():
        raise HTTPException(
            status_code=409,
            detail=(
                f"Blocked '{probe_id}' while a DFU restore/revive is actively running. "
                "Only passive read-only probes (ioreg, USB-PD, anri0 NCM, unified logs, iBridge log, checkpoints, panics) are allowed during flashing."
            ),
        )

    validated_iboot_cmd: Optional[str] = None
    if probe_id == "iboot_cmd_exec":
        validated_iboot_cmd = _validate_iboot_usb_command(req.arg or "getenv")

    # Resolve target workflow profile to enforce Intel T2 vs Apple Silicon VDM hardware guard
    target_dev: Optional[dict[str, Any]] = None
    live_list = state.get("demo_devices", []) if state.get("demo_mode") else state.get("devices", [])
    if req.ecid:
        want = normalize_ecid(req.ecid)
        target_dev = next((d for d in live_list if normalize_ecid(d.get("ecid")) == want), None)
    if target_dev is None and live_list:
        target_dev = live_list[0]
    wf = build_device_workflow_profile(target_dev)

    if probe_id in _VDM_USB_PROBES and target_dev is not None and not wf.get("supportedCommands", {}).get("enterDfuVdm", False):
        reason = wf.get("blockedCommandReasons", {}).get("enterDfuVdm") or (
            "USB-C PD VDM commands (macvdmtool) require an Apple Silicon target and an Apple Silicon host Mac."
        )
        raise HTTPException(status_code=400, detail=reason)

    lines_out: list[str] = []
    cmd_label = probe_id
    title = probe_id

    if state.get("demo_mode") or not IS_MACOS:
        demo_map: dict[str, tuple[str, str, list[str]]] = {
            "ioreg_usb_tree": (
                "USB-C DFU Enumeration Tree (ioreg)",
                "/usr/sbin/ioreg -p IOUSB -w0 -l (filtered 0x05AC)",
                [
                    "Apple USB Device @0x02100000: Apple Mobile Device (DFU Mode) | VID=0x05AC PID=0x1227 (BootROM DFU)",
                    "  bcdDevice=0x0802 | USB Speed=480 Mbps (High-Speed DFU) | Passive Read-Only OK",
                ],
            ),
            "usb_pd_power": (
                "USB-C Power Delivery & AppleHPM Port Telemetry",
                "ioreg AppleHPM + system_profiler SPPowerDataType / SPUSBDataType",
                [
                    "USB-C Port PD Contract: 20.0V / 3.25A (65.0W) — Healthy 20V PD negotiation",
                    "DFU Link Speed: High-Speed 480 Mbps direct host port (no hub detected)",
                ],
            ),
            "cfgutil_identity": (
                "Apple Target Identity & Boot State (cfgutil)",
                "cfgutil list && cfgutil get ECID UDID locationID deviceType boardID chipID serialNumber bootedState",
                [
                    f"ECID: {(target_dev or {}).get('ecid', '0x001E008C26D30026')} | Type: {(target_dev or {}).get('productType', 'Mac15,6')}",
                    f"ChipID: {(target_dev or {}).get('chipId', '0x8122')} | BoardID: {(target_dev or {}).get('boardId', '0x0A')} | Mode: {(target_dev or {}).get('mode', 'DFU')}",
                ],
            ),
            "irecovery_bootrom": (
                "BootROM / SecureROM Registers (irecovery -q)",
                "irecovery -q",
                [
                    f"CPID: {(target_dev or {}).get('chipId', '0x8122')}  BDID: {(target_dev or {}).get('boardId', '0x0A')}  ECID: {(target_dev or {}).get('ecid', '0x001E008C26D30026')}",
                    "CPFM: 0x03 (Production)  SCEP: 0x01  SDOM: 0x01  PROD: true  MODE: DFU",
                    "SRTG: iBoot-11881.41.5  NONC: 4A8F1C09E2... (APNonce live)",
                ],
            ),
            "iboot_env_pull": (
                "iBoot NVRAM & Boot Variables Over USB-C (irecovery -g)",
                "irecovery -g auto-boot / boot-args / boot-stage / serial-number / config",
                [
                    "auto-boot: true",
                    "boot-args: -v",
                    "boot-stage: iBoot-11881.41.5",
                    f"serial-number: {(target_dev or {}).get('serialNumber', 'C02DEMO12345')}",
                    f"config: {(target_dev or {}).get('boardConfig', 'j514sap')}",
                ],
            ),
            "iboot_cmd_exec": (
                f"iBoot USB-C Command: {validated_iboot_cmd or 'getenv'}",
                f"irecovery -c \"{validated_iboot_cmd or 'getenv'}\"",
                [
                    f"[iBoot USB-C] Command '{validated_iboot_cmd or 'getenv'}' executed over plain USB-C DFU cable.",
                    "auto-boot=true | boot-stage=iBoot-11881.41.5 | status=OK",
                ],
            ),
            "amp_unified_log_pull": (
                "Apple DFU / AMRestore / AMPDevicesAgent Unified Log (Last 30m)",
                "/usr/bin/log show --last 30m (AMPDevicesAgent / AMRestore / iBridgeUpdater / usbmuxd)",
                [
                    "[AMPDevicesAgent] DFU target attached on USB-C port (PID 0x1227 -> 0x1881 RestoreOS)",
                    "[AMRestore] Personalization TSS ticket verified -> flashing iBSS/iBEC/SEP/BootedOS",
                ],
            ),
            "usb_kernel_events_pull": (
                "USB-C / AppleHPM / IOUSBHost Kernel Log (Last 30m)",
                "/usr/bin/log show --last 30m (IOUSBHostFamily / AppleHPM / AppleTypeC)",
                [
                    "[AppleHPM] USB-C DFU port negotiated 20.0V PD contract — zero overcurrent faults",
                    "[IOUSBHost] High-Speed 480 Mbps direct connection stable on Apple Mobile Device (DFU)",
                ],
            ),
            "checkpoint_timeline_pull": (
                "Decoded Restore Checkpoint & Error Timeline",
                "Parse iBridgeUpdater / Restore session logs -> Apple checkpoint decoder",
                [
                    "Checkpoint 0x60E (update_NAND_firmware)  <-- [NAND / ANS2 storage firmware update (PP2V5_NAND / U8600)]",
                    "Checkpoint 0x132F (await_update_se)  <-- [Stockholm Secure Element (SE) personalization & TSS ticket commit]",
                    "Checkpoint 0x130C (update_aht)  <-- [Trackpad / IPD / AHT flex firmware update (J6700 / PP3V3_S4_TPAD)]",
                ],
            ),
            "panic_crash_logs_pull": (
                "macOS / BridgeOS Kernel Panic & Crash Reports",
                "Scan /Library/Logs/DiagnosticReports & ~/Library/Logs/DiagnosticReports",
                [
                    "=== Demo: Kernel Panic / Crash Scanner Ready ===",
                    "  In live macOS mode, scans newest .panic, .ips, BridgeOS, and AMPDevicesAgent crash logs automatically.",
                ],
            ),
            "vdm_serial_enable": (
                "Enable 1.2V Serial UART over USB-C (macvdmtool)",
                "macvdmtool serial",
                [
                    "[macvdmtool] Apple Silicon HPM VDM sent -> target USB-C DFU port switched to 1.2V SBU1/SBU2 UART mode.",
                    "[macvdmtool] Note: reading raw 1.2V SBU1/SBU2 UART requires an optional 1.2V USB-UART adapter; for zero-extra-hardware logging use the Pure USB-C Streams above.",
                ],
            ),
            "vdm_dfu_trigger": (
                "Force BootROM DFU via USB-C VDM (macvdmtool)",
                "macvdmtool dfu",
                [
                    "[macvdmtool] Sent Apple VDM DFU enter sequence over USB-C CC pins -> target entering DFU (0x1227).",
                ],
            ),
            "vdm_reboot": (
                "Warm SoC Reboot via USB-C VDM (macvdmtool)",
                "macvdmtool reboot",
                [
                    "[macvdmtool] Sent Apple VDM reboot command over USB-C CC pins -> target SoC resetting cleanly.",
                ],
            ),
            "ncm_restore_stats": (
                "RestoreOS USB-NCM Transfer Counters (anri0)",
                "/usr/sbin/netstat -ibn (anri*/RestoreOS interfaces)",
                [
                    "anri0 (RestoreOS USB-NCM): Obytes=251,658,240 (240.0 MB TX) | Ibytes=4,194,304 (4.0 MB RX) | Oerrs=0",
                ],
            ),
            "ibridge_logs_tail": (
                "macOS iBridgeUpdater / AMP Failure Log Tail",
                "tail ~/Library/Logs/iBridge Updater Logs/iBridgeUpdater-*.log",
                [
                    "[Demo] No live macOS iBridgeUpdater log on host — in live macOS mode this pulls the latest ~/Library/Logs/iBridge Updater Logs/iBridgeUpdater-*.log tail.",
                ],
            ),
            "idevice_diagnostics": (
                "Apple MobileDevice Lockdownd Info (ideviceinfo)",
                "ideviceinfo",
                [
                    f"DeviceName: {(target_dev or {}).get('modelName', 'Apple Device')} | ProductType: {(target_dev or {}).get('productType', 'iPhone16,2')}",
                    "HardwareModel: D84AP | ActivationState: Activated",
                ],
            ),
        }
        title, cmd_label, lines_out = demo_map[probe_id]
        await emit_serial_frame("system", f"[USB-C Cable Pull] {title} ({cmd_label})")
        for ln in lines_out:
            await emit_serial_frame("usb-probe", ln)
        return {
            "ok": True,
            "probeId": probe_id,
            "title": title,
            "commandRun": cmd_label,
            "passive": is_passive,
            "demoMode": True,
            "lines": lines_out,
            "output": "\n".join(lines_out),
        }

    # --- Live macOS execution (100% Pure USB-C Cable — Zero Extra Hardware) ---
    if probe_id == "ioreg_usb_tree":
        title = "USB-C DFU Enumeration Tree (ioreg)"
        cmd_label = "/usr/sbin/ioreg -p IOUSB -w0 -l"
        rc, out, err = await run_cmd(["/usr/sbin/ioreg", "-p", "IOUSB", "-w0", "-l"], timeout=4.0)
        if rc != 0:
            lines_out = [f"ioreg returned rc={rc}: {err.strip() or 'no output'}"]
        else:
            devs = _parse_ioreg_apple_usb_snapshot(out)
            for d in devs:
                lines_out.append(f"• {d['name']} | {d['modeLabel']} | Location={d['location']} | Speed={d['speed']}")
                if d["serialString"]:
                    lines_out.append(f"  USB Serial / BootROM String: {d['serialString']}")
            if not lines_out:
                lines_out = ["No Apple (VID 0x05AC) USB targets currently enumerated in IOUSB."]

    elif probe_id == "usb_pd_power":
        title = "USB-C Power Delivery & AppleHPM Port Telemetry"
        cmd_label = "ioreg AppleHPM + system_profiler SPUSBDataType + SPPowerDataType"
        rc_hpm, out_hpm, _ = await run_cmd(["/usr/sbin/ioreg", "-r", "-c", "AppleHPM", "-d", "2", "-w0"], timeout=4.0)
        if rc_hpm == 0 and out_hpm:
            for ln in out_hpm.splitlines():
                low_ln = ln.lower()
                if any(k in low_ln for k in ("voltage", "current", "power", "port", "pdo", "contract", "rid", "ccstatus", "vbus")):
                    lines_out.append(f"[AppleHPM] {ln.strip()[:200]}")
        rc_u, out_u, _ = await run_cmd(["/usr/sbin/system_profiler", "SPUSBDataType"], timeout=6.0)
        if rc_u == 0 and out_u:
            for ln in out_u.splitlines():
                low_ln = ln.lower()
                if any(k in low_ln for k in ("apple mobile", "dfu", "recovery", "restore", "speed:", "location id:", "current required", "product id:", "serial number:")):
                    lines_out.append(ln.strip())
        rc_p, out_p, _ = await run_cmd(["/usr/sbin/system_profiler", "SPPowerDataType"], timeout=6.0)
        if rc_p == 0 and out_p:
            for ln in out_p.splitlines():
                low_ln = ln.lower()
                if any(k in low_ln for k in ("wattage", "charging", "connected:", "ac charger", "voltage", "amperage")):
                    lines_out.append(f"[Host Power] {ln.strip()}")
        if not lines_out:
            lines_out = ["No USB-C power/link telemetry lines returned by AppleHPM or system_profiler."]

    elif probe_id == "ncm_restore_stats":
        title = "RestoreOS USB-NCM Byte Transfer Counters (anri0)"
        cmd_label = "/usr/sbin/netstat -ibn"
        rc, out, err = await run_cmd(["/usr/sbin/netstat", "-ibn"], timeout=3.0)
        if rc == 0 and out:
            for ln in out.splitlines():
                if ln.startswith(("Name", "anri", "en")):
                    if ln.startswith("Name") or "Link#" in ln:
                        lines_out.append(ln)
        if not lines_out:
            lines_out = [err.strip() or "No active USB-NCM (anri*) RestoreOS interfaces right now."]

    elif probe_id == "ibridge_logs_tail":
        title = "Latest macOS iBridgeUpdater / AMP Failure Log"
        cmd_label = "tail ~/Library/Logs/iBridge Updater Logs/iBridgeUpdater-*.log"
        raw_ib = await asyncio.to_thread(_read_latest_ibridge_updater_log, 8000)
        if raw_ib.strip():
            lines_out = [ln for ln in raw_ib.splitlines()[-65:] if ln.strip()]
        else:
            lines_out = ["No ~/Library/Logs/iBridge Updater Logs/iBridgeUpdater-*.log files found on this Mac yet."]

    elif probe_id == "amp_unified_log_pull":
        title = "Apple DFU / AMRestore / AMPDevicesAgent Unified Log (Last 30m)"
        cmd_label = "/usr/bin/log show --last 30m --style compact (AMPDevicesAgent / AMRestore / iBridgeUpdater / usbmuxd)"
        pred = (
            'process IN {"AMPDevicesAgent", "AMPDeviceDiscoveryAgent", "iBridgeUpdater", "usbmuxd", "Apple Configurator", "cfgutil"} '
            'OR eventMessage CONTAINS[c] "AMRestore" OR eventMessage CONTAINS[c] "RestoreOS" OR eventMessage CONTAINS[c] "iBoot"'
        )
        rc, out, err = await run_cmd(["/usr/bin/log", "show", "--last", "30m", "--style", "compact", "--predicate", pred], timeout=12.0)
        if rc == 0 and out.strip():
            filtered = [ln.strip() for ln in out.splitlines() if ln.strip() and not ln.startswith("Timestamp")]
            lines_out = filtered[-75:] if filtered else ["No Apple DFU/AMRestore unified log entries found in the last 30 minutes."]
        else:
            lines_out = [err.strip() or f"log show exited rc={rc} with no matching DFU/AMRestore entries in last 30m."]

    elif probe_id == "usb_kernel_events_pull":
        title = "USB-C / AppleHPM / IOUSBHost Kernel Log (Last 30m)"
        cmd_label = "/usr/bin/log show --last 30m --style compact (IOUSBHostFamily / AppleHPM / AppleTypeC)"
        pred = (
            'eventMessage CONTAINS[c] "AppleHPM" OR eventMessage CONTAINS[c] "AppleTypeC" '
            'OR eventMessage CONTAINS[c] "0x1227" OR eventMessage CONTAINS[c] "0x1281" OR eventMessage CONTAINS[c] "0x1881" '
            'OR eventMessage CONTAINS[c] "Apple Mobile Device" OR eventMessage CONTAINS[c] "overcurrent"'
        )
        rc, out, err = await run_cmd(["/usr/bin/log", "show", "--last", "30m", "--style", "compact", "--predicate", pred], timeout=12.0)
        if rc == 0 and out.strip():
            filtered = [ln.strip() for ln in out.splitlines() if ln.strip() and not ln.startswith("Timestamp")]
            lines_out = filtered[-75:] if filtered else ["No USB-C / AppleHPM / IOUSBHost events found in the last 30 minutes."]
        else:
            lines_out = [err.strip() or f"log show exited rc={rc} with no matching USB-C kernel events in last 30m."]

    elif probe_id == "checkpoint_timeline_pull":
        title = "Decoded Restore Checkpoint & Error Timeline"
        cmd_label = "Parse iBridgeUpdater + active session logs -> Apple checkpoint decoder"
        chunks: list[str] = []
        raw_ib = await asyncio.to_thread(_read_latest_ibridge_updater_log, 24000)
        if raw_ib.strip():
            chunks.append(raw_ib)
        aj = state.get("active_job")
        if isinstance(aj, dict) and aj.get("logs"):
            chunks.append("\n".join(str(x) for x in aj["logs"][-200:]))
        if target_dev and target_dev.get("ecid"):
            try:
                sess = await device_db.read_session_log(str(target_dev["ecid"]))
                if isinstance(sess, dict) and sess.get("content"):
                    chunks.append(str(sess["content"])[-16000:])
            except Exception:
                pass
        lines_out = _extract_checkpoint_timeline("\n".join(chunks))
        if not lines_out:
            lines_out = ["No Apple restore checkpoints (0x60E, 0x130C, 0x132F, etc.) found in recent logs yet."]

    elif probe_id == "panic_crash_logs_pull":
        title = "macOS / BridgeOS Kernel Panic & Crash Reports"
        cmd_label = "Scan /Library/Logs/DiagnosticReports & ~/Library/Logs/DiagnosticReports"
        lines_out = await asyncio.to_thread(_read_recent_panic_and_crash_summaries, 8)
        if not lines_out:
            lines_out = ["No recent .panic, .ips, BridgeOS, or AMPDevicesAgent crash reports found in DiagnosticReports."]

    elif probe_id == "cfgutil_identity":
        title = "Apple Target Identity & Boot State (cfgutil)"
        cfg_bin = resolve_tool_binary("cfgutil")
        if not cfg_bin:
            raise HTTPException(status_code=400, detail="cfgutil is not installed. Install Apple Configurator CLI via Helper Tools Manager.")
        cmd_label = f"{cfg_bin} list && cfgutil get ..."
        rc1, out1, err1 = await run_cmd([cfg_bin, "list"], timeout=6.0)
        if out1.strip():
            lines_out.extend(out1.strip().splitlines())
        elif err1.strip():
            lines_out.append(err1.strip())
        rc2, out2, _ = await run_cmd(
            [cfg_bin, "get", "ECID", "UDID", "locationID", "deviceType", "boardID", "chipID", "serialNumber", "bootedState", "firmwareVersion", "buildVersion"],
            timeout=6.0,
        )
        if rc2 == 0 and out2.strip():
            lines_out.extend(out2.strip().splitlines())
        if not lines_out:
            lines_out = ["cfgutil returned no connected Apple devices."]

    elif probe_id == "irecovery_bootrom":
        title = "BootROM / SecureROM Registers (irecovery -q)"
        irec_bin = resolve_tool_binary("irecovery")
        if not irec_bin:
            raise HTTPException(status_code=400, detail="irecovery is not installed. Install libirecovery via Helper Tools Manager.")
        cmd_label = f"{irec_bin} -q"
        rc, out, err = await run_cmd([irec_bin, "-q"], timeout=6.0)
        combined = (out or "") + ("\n" + err if err else "")
        lines_out = [ln.strip() for ln in combined.splitlines() if ln.strip()] or [f"irecovery -q exited with rc={rc} (no DFU/Recovery device responded)."]

    elif probe_id == "iboot_env_pull":
        title = "iBoot NVRAM & Boot Variables Over USB-C (irecovery -g)"
        irec_bin = resolve_tool_binary("irecovery")
        if not irec_bin:
            raise HTTPException(status_code=400, detail="irecovery is not installed. Install libirecovery via Helper Tools Manager.")
        cmd_label = f"{irec_bin} -q && irecovery -g <auto-boot, boot-args, boot-stage, serial-number, config>"
        rc_q, out_q, err_q = await run_cmd([irec_bin, "-q"], timeout=5.0)
        if out_q.strip():
            lines_out.extend(out_q.strip().splitlines())
        vars_to_read = ("auto-boot", "boot-args", "boot-stage", "serial-number", "config", "oblit-inprogress", "build-style")
        got_any_env = False
        for vname in vars_to_read:
            rc_v, out_v, _ = await run_cmd([irec_bin, "-g", vname], timeout=3.0)
            val = (out_v or "").strip()
            if rc_v == 0 and val:
                got_any_env = True
                lines_out.append(f"{vname} = {val}")
        if not got_any_env:
            lines_out.append("Note: NVRAM getenv variables are readable in Recovery/iBoot Mode (0x1281). In BootROM DFU (0x1227), only SecureROM registers above are exposed.")
        if not lines_out:
            lines_out = [err_q.strip() or f"No DFU/Recovery target responded to irecovery (rc={rc_q})."]

    elif probe_id == "iboot_cmd_exec":
        irec_bin = resolve_tool_binary("irecovery")
        if not irec_bin:
            raise HTTPException(status_code=400, detail="irecovery is not installed. Install libirecovery via Helper Tools Manager.")
        cmd_to_run = validated_iboot_cmd or "getenv"
        title = f"iBoot USB-C Command: {cmd_to_run}"
        low_c = cmd_to_run.lower()
        if low_c.startswith("getenv ") and len(cmd_to_run.split(None, 1)) == 2:
            vname = cmd_to_run.split(None, 1)[1].strip()
            cmd_label = f"{irec_bin} -g {vname}"
            rc, out, err = await run_cmd([irec_bin, "-g", vname], timeout=6.0)
        else:
            cmd_label = f'{irec_bin} -c "{cmd_to_run}"'
            rc, out, err = await run_cmd([irec_bin, "-c", cmd_to_run], timeout=6.0)
        combined = (out or "") + ("\n" + err if err else "")
        lines_out = [ln.strip() for ln in combined.splitlines() if ln.strip()] or [
            f"irecovery exited rc={rc} (interactive iBoot commands require Recovery Mode 0x1281 over USB-C)."
        ]

    elif probe_id in _VDM_USB_PROBES:
        vdm_bin = resolve_tool_binary("macvdmtool")
        if not vdm_bin:
            raise HTTPException(status_code=400, detail="macvdmtool is not installed. Install it in Helper Tools Manager (Apple Silicon host required).")
        subcmd = {"vdm_serial_enable": "serial", "vdm_dfu_trigger": "dfu", "vdm_reboot": "reboot"}[probe_id]
        title = {
            "vdm_serial_enable": "Enable 1.2V Serial UART Over USB-C (macvdmtool serial)",
            "vdm_dfu_trigger": "Force DFU Mode via USB-C VDM (macvdmtool dfu)",
            "vdm_reboot": "Warm SoC Reboot via USB-C VDM (macvdmtool reboot)",
        }[probe_id]
        cmd_label = f"{vdm_bin} {subcmd}"
        rc, out, err = await run_cmd([vdm_bin, subcmd], timeout=8.0)
        combined = (out or "") + ("\n" + err if err else "")
        lines_out = [ln.strip() for ln in combined.splitlines() if ln.strip()] or [f"macvdmtool {subcmd} finished (rc={rc})."]

    elif probe_id == "idevice_diagnostics":
        title = "Apple MobileDevice Lockdownd Info (ideviceinfo)"
        id_bin = resolve_tool_binary("ideviceinfo")
        if not id_bin:
            raise HTTPException(status_code=400, detail="ideviceinfo is not installed or disabled (libimobiledevice).")
        cmd_label = f"{id_bin}"
        rc, out, err = await run_cmd([id_bin], timeout=6.0)
        if rc == 0 and out.strip():
            keep_keys = ("DeviceName", "ProductType", "ProductVersion", "BuildVersion", "HardwareModel", "SerialNumber", "UniqueChipID", "CPUArchitecture", "ActivationState")
            lines_out = [ln.strip() for ln in out.splitlines() if any(ln.startswith(k + ":") for k in keep_keys)] or out.strip().splitlines()[:30]
        else:
            lines_out = [err.strip() or f"ideviceinfo returned rc={rc} (requires Normal/iOS device with Trust accepted)."]

    lines_out = lines_out[:80]
    await emit_serial_frame("system", f"[USB-C Cable Pull] {title} ({cmd_label})")
    for ln in lines_out:
        await emit_serial_frame("usb-probe", ln)

    return {
        "ok": True,
        "probeId": probe_id,
        "title": title,
        "commandRun": cmd_label,
        "passive": is_passive,
        "demoMode": False,
        "lines": lines_out,
        "output": "\n".join(lines_out),
    }


@app.post("/api/serial/stop")
async def stop_serial_stream() -> dict[str, Any]:
    last_log = state.get("serial_log_file")
    await stop_serial_stream_internal()
    await emit_serial_frame("system", "Serial capture stopped.")
    return {"ok": True, "savedLogFile": last_log}


@app.get("/api/serial/logs")
async def list_serial_logs() -> dict[str, Any]:
    files = []
    for p in sorted(SERIAL_LOGS_DIR.glob("*.log"), key=lambda x: x.stat().st_mtime, reverse=True)[:50]:
        st = p.stat()
        files.append(
            {
                "filename": p.name,
                "sizeBytes": st.st_size,
                "modifiedAt": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat(),
            }
        )
    return {"logs": files}


@app.get("/api/serial/logs/{filename}")
async def download_serial_log(filename: str) -> FileResponse:
    target = validate_safe_path(SERIAL_LOGS_DIR, filename, ".log")
    if not target.exists():
        raise HTTPException(status_code=404, detail="Serial log file not found.")
    return FileResponse(path=str(target), filename=target.name, media_type="text/plain")



# ------------------------------------------------------------------------------
# High-Value Diagnostics, Preflight, Signing Status, Pinning & Support Bundle
# ------------------------------------------------------------------------------
PANIC_FAULT_RULES: list[dict[str, Any]] = [
    {
        "id": "ans2_nand",
        "subsystem": "ANS2 / NVMe NAND Storage",
        "severity": "critical",
        "title": "ANS2 / NVMe NAND Controller Fault",
        "pattern": re.compile(
            r"(?:\bANS2\b|AppleEmbeddedNVMe|nvme.*(?:timeout|abort|panic|error|fail)|nand.*(?:timeout|error|panic|fail|uncorrectable)|FTL\s+commit|effaceable)",
            re.IGNORECASE,
        ),
        "detail": "Kernel or iBoot reported an ANS2 / NVMe NAND flash storage controller timeout, FTL commit failure, or uncorrectable media fault.",
        "remediation": [
            "Measure NAND power rails (PP2V5_NAND, PP0V9_NAND, PP1V8_NAND) for shorts or droop during restore.",
            "Try a full Erase & Restore to rule out corrupt APFS/FTL metadata before NAND reball/replacement.",
        ],
    },
    {
        "id": "sep_panic",
        "subsystem": "SEP / Secure Enclave",
        "severity": "critical",
        "title": "SEP / SEPOS Secure Enclave Panic",
        "pattern": re.compile(
            r"(?:\bSEPOS\b|AppleSEPOS|AppleSEP(?:KeyStore|Manager)?.*(?:panic|crash|timeout|error|fault)|SEP\s+Panic|sep-firmware|tz0.*(?:fault|panic))",
            re.IGNORECASE,
        ),
        "detail": "Secure Enclave Processor (SEP/SEPOS) panicked or failed cryptographic/biometric handoff.",
        "remediation": [
            "Check Touch ID / Mesa flex cable and Lid Angle Sensor connectors for liquid damage or shorts.",
            "Verify SEP/TZ0 power rails and re-flash paired firmware via Revive/Restore.",
        ],
    },
    {
        "id": "pmgr_brownout",
        "subsystem": "PMGR / Power Rails",
        "severity": "critical",
        "title": "PMGR Power-Rail Brownout or Watchdog Reset",
        "pattern": re.compile(
            r"(?:\bPMGR\b.*(?:brownout|fault|timeout|reset|panic|rail)|brownout|ApplePMGR|PPBUS_?[A-Z0-9_]*|VDD_[A-Z0-9_]+.*(?:drop|fault|undervolt)|WDT\s+timeout|power\s+rail.*(?:droop|fault))",
            re.IGNORECASE,
        ),
        "detail": "Power Management Controller (PMGR) detected a SoC voltage rail brownout, undervoltage droop, or watchdog reset.",
        "remediation": [
            "Inspect PPBUS_AON / PPBUS_G3H and SoC buck converter phases (P-Core, E-Core, GPU, DRAM) with thermal camera / oscilloscope.",
            "Test with a known-good battery and 67W-140W Apple USB-C power adapter.",
        ],
    },
    {
        "id": "usb_pd_cd3217_ace2",
        "subsystem": "CD3217 / ACE2 USB-PD Controller",
        "severity": "warning",
        "title": "CD3217 / ACE2 USB-C Power Delivery Controller Fault",
        "pattern": re.compile(
            r"(?:\bCD3217\b|\bCD3215\b|\bACE2\b|AppleHPM.*(?:error|fail|fault|timeout|reset)|USB-PD.*(?:fault|fail|drop|reset)|VBUS.*(?:overcurrent|drop|fault)|VCONN.*(?:fault|short))",
            re.IGNORECASE,
        ),
        "detail": "USB-C PD controller (CD3217/ACE2/AppleHPM) logged a VBUS/VCONN fault, overcurrent, or HPM communication reset.",
        "remediation": [
            "Check USB-C meter negotiation (should step cleanly from 5V to 20V) across every USB-C port.",
            "Inspect CD3217/ACE2 ICs, CC1/CC2 lines, and LDO rails (3V3_UPC / 1V5_UPC) for shorts.",
        ],
    },
    {
        "id": "i2c_smc_sensor_loop",
        "subsystem": "I2C / SMC Thermal Sensor Bus",
        "severity": "critical",
        "title": "I2C / SMC 3-Minute Sensor Watchdog Reboot Loop",
        "pattern": re.compile(
            r"(?:userspace\s+watchdog\s+timeout|thermalmonitord|missing\s+sensor|sensor\s+.*(?:missing|timeout|fail)|\b(?:TG0B|TG0V|prs0|mic1|TM0P|Ts0P)\b|\bi2c\d*\b.*(?:timeout|nack|error|fail|bus\s+hang)|\bSMC\b.*(?:panic|watchdog|timeout|assertion)|180\s*(?:s|sec|seconds))",
            re.IGNORECASE,
        ),
        "detail": "Missing or unresponsive I2C/SMC sensor (e.g., thermalmonitord / battery / trackpad / charging flex) triggered the classic 180-second (3-minute) watchdog panic loop.",
        "remediation": [
            "Check the exact missing sensor code (e.g., TG0B = battery gas gauge, prs0 = pressure/barometer, trackpad/lid sensor) in the panic header.",
            "Disconnect suspect flex cables (trackpad, lid angle, audio/charging board) one at a time and test I2C SDA/SCL diode readings.",
        ],
    },
    {
        "id": "bridgeos_t81xx_abort",
        "subsystem": "BridgeOS / Apple Silicon Kernel",
        "severity": "critical",
        "title": "BridgeOS / AppleT81xx Synchronous Kernel Data Abort",
        "pattern": re.compile(
            r"(?:BridgeOS.*(?:panic|crash|abort|reset)|iBridge.*(?:panic|crash)|AppleT81\d{2}.*(?:panic|abort|fault)|Data\s+Abort|Synchronous\s+External\s+Abort|ESR\s*[:=]?\s*0x96[0-9A-Fa-f]*|panic\(cpu\s+\d+)",
            re.IGNORECASE,
        ),
        "detail": "Kernel encountered a synchronous data abort or BridgeOS/SoC exception — commonly linked to BridgeOS corruption, DRAM/SoC instability, or failing peripheral driver.",
        "remediation": [
            "Perform a non-destructive DFU Revive first to repair BridgeOS/iBoot firmware.",
            "If ESR 0x9600xxxx Data Abort repeats across clean macOS installs, suspect SoC/DRAM or peripheral PCIe bus hardware fault.",
        ],
    },
    {
        "id": "apfs_corruption",
        "subsystem": "APFS Filesystem / Volume Seal",
        "severity": "warning",
        "title": "APFS Container / System Volume Mount Corruption",
        "pattern": re.compile(
            r"(?:apfs_vfsop_mount|nx_mount|container_superblock|APFS.*(?:corrupt|invalid|mismatch|seal|mount\s+failed|error)|fsck_apfs|obj-id.*(?:invalid|corrupt))",
            re.IGNORECASE,
        ),
        "detail": "macOS failed to verify or mount the APFS container superblock or signed system volume seal.",
        "remediation": [
            "Run First Aid (fsck_apfs) from macOS Recovery if data must be preserved, or attempt DFU Revive.",
            "If container superblock is irreparably damaged, perform a full Erase & Restore.",
        ],
    },
]

_SOC_EXTRACT_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\bt8012\b|iBridge2,\d+", re.IGNORECASE), "Apple T2 (t8012)"),
    (re.compile(r"\bt8103\b|AppleT8103", re.IGNORECASE), "Apple M1 (t8103)"),
    (re.compile(r"\bt6000\b|AppleT6000", re.IGNORECASE), "Apple M1 Pro (t6000)"),
    (re.compile(r"\bt6001\b|AppleT6001", re.IGNORECASE), "Apple M1 Max (t6001)"),
    (re.compile(r"\bt6002\b|AppleT6002", re.IGNORECASE), "Apple M1 Ultra (t6002)"),
    (re.compile(r"\bt8112\b|AppleT8112", re.IGNORECASE), "Apple M2 (t8112)"),
    (re.compile(r"\bt6020\b|AppleT6020", re.IGNORECASE), "Apple M2 Pro (t6020)"),
    (re.compile(r"\bt6021\b|AppleT6021", re.IGNORECASE), "Apple M2 Max (t6021)"),
    (re.compile(r"\bt6022\b|AppleT6022", re.IGNORECASE), "Apple M2 Ultra (t6022)"),
    (re.compile(r"\bt8122\b|AppleT8122", re.IGNORECASE), "Apple M3 (t8122)"),
    (re.compile(r"\bt6030\b|AppleT6030", re.IGNORECASE), "Apple M3 Pro (t6030)"),
    (re.compile(r"\bt6031\b|AppleT6031|\bt6034\b", re.IGNORECASE), "Apple M3 Max (t6031)"),
    (re.compile(r"\bt8132\b|AppleT8132", re.IGNORECASE), "Apple M4 (t8132)"),
    (re.compile(r"\bt6040\b|AppleT6040", re.IGNORECASE), "Apple M4 Pro (t6040)"),
    (re.compile(r"\bt6041\b|AppleT6041", re.IGNORECASE), "Apple M4 Max (t6041)"),
]


def analyze_panic_log(text: str) -> dict[str, Any]:
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    soc: Optional[str] = None
    for pat, label in _SOC_EXTRACT_PATTERNS:
        if pat.search(text):
            soc = label
            break

    findings: list[dict[str, Any]] = []
    for rule in PANIC_FAULT_RULES:
        matched_lines = [ln[:300] for ln in lines if rule["pattern"].search(ln)][:6]
        if matched_lines:
            findings.append(
                {
                    "id": rule["id"],
                    "subsystem": rule["subsystem"],
                    "severity": rule["severity"],
                    "title": rule["title"],
                    "detail": rule["detail"],
                    "likelyCause": rule["detail"],
                    "matchedLines": matched_lines,
                    "remediation": rule["remediation"],
                    "actions": rule["remediation"],
                }
            )

    if not findings:
        return {
            "matched": False,
            "panicType": "No Hardware Panic Detected",
            "soc": soc,
            "findings": [],
            "summary": "No known Apple board-level panic signatures (ANS2/NAND, SEP, PMGR, CD3217/ACE2, I2C/SMC, BridgeOS, or APFS) were detected in the supplied log.",
        }

    # Prioritize critical specific subsystems over generic kernel abort
    specific = [f for f in findings if f["id"] != "bridgeos_t81xx_abort"]
    primary = specific[0] if specific else findings[0]
    summary = (
        f"Detected {len(findings)} board-level fault signature(s); primary suspect: {primary['title']}"
        + (f" on {soc}." if soc else ".")
    )
    return {
        "matched": True,
        "panicType": primary["title"],
        "soc": soc,
        "findings": findings,
        "summary": summary,
    }


def _inspect_usb_topology_for_ecid(
    nodes: list[dict[str, Any]],
    target_ecid: Optional[str],
    under_hub: bool = False,
) -> Optional[dict[str, Any]]:
    for node in nodes:
        if not isinstance(node, dict):
            continue
        name = str(node.get("_name", ""))
        name_low = name.lower()
        vendor_id = str(node.get("vendor_id", "")).lower()
        pid = str(node.get("product_id", "")).lower()
        serial_str = str(node.get("serial_num", ""))
        is_hub = "hub" in name_low and "0x05ac" not in vendor_id
        is_apple_target = (
            "0x05ac" in vendor_id
            and (
                "dfu" in name_low
                or "recovery" in name_low
                or "0x1227" in pid
                or "0x1222" in pid
                or "0x1281" in pid
                or "0x1881" in pid
                or "ECID:" in serial_str
            )
        )
        if is_apple_target:
            ecid_m = re.search(r"ECID:([0-9A-Fa-f]+)", serial_str)
            node_ecid = normalize_ecid(ecid_m.group(1), base_hint=16) if ecid_m else None
            if not target_ecid or not node_ecid or node_ecid == target_ecid:
                return {
                    "ecid": node_ecid,
                    "usbSpeed": str(node.get("device_speed") or "unknown"),
                    "hubDetected": under_hub,
                    "name": name,
                    "locationId": str(node.get("location_id") or ""),
                }
        children = node.get("_items")
        if isinstance(children, list):
            found = _inspect_usb_topology_for_ecid(children, target_ecid, under_hub=(under_hub or is_hub))
            if found is not None:
                return found
    return None


def _format_usb_pd_info(info: Optional[dict[str, Any]]) -> Optional[str]:
    if not info or not isinstance(info, dict):
        return None
    parts: list[str] = []
    vmv = info.get("voltageMv")
    cma = info.get("currentMa")
    role = str(info.get("role") or "").strip()
    if isinstance(vmv, (int, float)) and vmv > 0:
        parts.append(f"{vmv / 1000.0:.1f}V" if vmv >= 1000 else f"{int(vmv)}mV")
    if isinstance(cma, (int, float)) and cma > 0:
        parts.append(f"{cma / 1000.0:.2f}A" if cma >= 1000 else f"{int(cma)}mA")
    power_str = " / ".join(parts)
    if power_str and role:
        return f"AppleHPM USB-PD · {power_str} ({role})"
    if power_str:
        return f"AppleHPM USB-PD · {power_str}"
    if role:
        return f"AppleHPM USB-PD · {role}"
    return "AppleHPM USB-PD Controller Active"


def _parse_apple_hpm_usb_pd_metrics(out: str) -> dict[str, Any]:
    info: dict[str, Any] = {"present": True}
    m_volt = re.search(r'"(?:PortVoltage|OperatingVoltage|Voltage)"\s*=\s*(\d+)', out)
    m_curr = re.search(r'"(?:PortCurrent|OperatingCurrent|Current)"\s*=\s*(\d+)', out)
    m_role = re.search(r'"(?:PowerRole|DataRole)"\s*=\s*"?([^"\n]+)"?', out)
    m_loc = re.search(r'"(?:LocationID|locationID)"\s*=\s*(0x[0-9A-Fa-f]+|\d+)', out)
    if m_volt:
        vmv = int(m_volt.group(1))
        info["voltageMv"] = vmv
        info["usbPdVoltage"] = round(vmv / 1000.0, 2) if vmv >= 100 else float(vmv)
    if m_curr:
        cma = int(m_curr.group(1))
        info["currentMa"] = cma
        info["usbPdCurrent"] = round(cma / 1000.0, 2) if cma >= 100 else float(cma)
    if info.get("usbPdVoltage") is not None and info.get("usbPdCurrent") is not None:
        info["usbPdWatts"] = round(float(info["usbPdVoltage"]) * float(info["usbPdCurrent"]), 1)
    if m_role:
        info["role"] = m_role.group(1).strip()
    if m_loc:
        raw_loc = m_loc.group(1)
        info["usbLocationId"] = raw_loc if raw_loc.lower().startswith("0x") else f"0x{int(raw_loc):08X}"
    return info


async def _probe_apple_hpm_usb_pd_details() -> tuple[Optional[str], dict[str, Any]]:
    if not IS_MACOS or state.get("demo_mode"):
        return None, {}
    rc, out, _ = await run_cmd(["/usr/sbin/ioreg", "-r", "-c", "AppleHPM", "-w", "0"], timeout=3.5)
    if rc != 0 or not out.strip():
        return None, {}
    metrics = _parse_apple_hpm_usb_pd_metrics(out)
    return _format_usb_pd_info(metrics), metrics


async def _probe_apple_hpm_usb_pd() -> Optional[str]:
    formatted, _ = await _probe_apple_hpm_usb_pd_details()
    return formatted


_TSS_PROBE_CACHE: dict[str, Any] = {"ts": 0.0, "reachable": None, "latencyMs": None, "hijacked": False}


def _parse_version_tuple(raw: Optional[str]) -> tuple[int, ...]:
    nums = re.findall(r"\d+", str(raw or ""))
    return tuple(int(n) for n in nums[:3]) if nums else ()


async def _detect_conflicting_usb_apps() -> list[str]:
    """Detect GUI Apple restore clients (e.g. Apple Configurator) that compete for the DFU USB interface."""
    if not IS_MACOS or state.get("demo_mode"):
        return []
    conflicts: list[str] = []
    for proc_name in ("Apple Configurator", "Apple Configurator 2"):
        rc, out, _ = await run_cmd(["/usr/bin/pgrep", "-x", proc_name], timeout=2.0)
        if rc == 0 and out.strip():
            conflicts.append(proc_name)
    return conflicts


async def _probe_apple_tss_reachability() -> dict[str, Any]:
    """Fast 30s-cached live TCP probe to gs.apple.com:443 + /etc/hosts hijack check."""
    if state.get("demo_mode"):
        return {"reachable": True, "latencyMs": 18.0, "hijacked": False}
    now = time.monotonic()
    if _TSS_PROBE_CACHE["ts"] > 0 and (now - float(_TSS_PROBE_CACHE["ts"])) < 30.0:
        return {
            "reachable": _TSS_PROBE_CACHE["reachable"],
            "latencyMs": _TSS_PROBE_CACHE["latencyMs"],
            "hijacked": _TSS_PROBE_CACHE["hijacked"],
        }
    hijacked = False
    try:
        hosts_text = Path("/etc/hosts").read_text(encoding="utf-8", errors="ignore")
        for ln in hosts_text.splitlines():
            clean = ln.split("#", 1)[0].strip().lower()
            if "gs.apple.com" in clean:
                hijacked = True
                break
    except Exception:
        pass
    reachable: Optional[bool] = None
    latency_ms: Optional[float] = None
    t0 = time.monotonic()
    try:
        reader, writer = await asyncio.wait_for(asyncio.open_connection("gs.apple.com", 443), timeout=2.5)
        latency_ms = round((time.monotonic() - t0) * 1000.0, 1)
        reachable = True
        writer.close()
        try:
            await writer.wait_closed()
        except Exception:
            pass
    except Exception:
        reachable = False
        latency_ms = None
    _TSS_PROBE_CACHE.update({"ts": now, "reachable": reachable, "latencyMs": latency_ms, "hijacked": hijacked})
    return {"reachable": reachable, "latencyMs": latency_ms, "hijacked": hijacked}


@app.post("/api/preflight/quit-conflicts")
async def quit_conflicting_usb_apps() -> dict[str, Any]:
    """Gracefully quit conflicting Apple Configurator GUI windows so cfgutil has exclusive USB ownership."""
    if not IS_MACOS or state.get("demo_mode"):
        return {"ok": True, "closed": []}
    closed: list[str] = []
    for app_name in await _detect_conflicting_usb_apps():
        rc, _, _ = await run_cmd(
            ["/usr/bin/osascript", "-e", f'tell application "{app_name}" to quit'],
            timeout=3.0,
        )
        if rc == 0:
            closed.append(app_name)
    _clear_preflight_cache()
    return {"ok": True, "closed": closed}


_PREFLIGHT_CACHE: dict[tuple[Any, ...], tuple[float, dict[str, Any]]] = {}
_PREFLIGHT_CACHE_TTL_SECONDS = 8.0


def _clear_preflight_cache() -> None:
    _PREFLIGHT_CACHE.clear()


@app.get("/api/device/preflight")
async def device_preflight(
    ecid: Optional[str] = Query(default=None),
    ipsw: Optional[str] = Query(default=None),
    force: bool = Query(default=False),
) -> dict[str, Any]:
    canonical_ecid = normalize_ecid(ecid) if ecid else None
    active_job = state.get("active_job")
    job_running = bool(
        active_job
        and active_job.get("status") == "running"
        and active_job.get("mode") in ("revive", "restore", "dfu")
    )

    # HARD FREEZE DURING ACTIVE FIRMWARE JOBS:
    # Never spawn cfgutil, irecovery, system_profiler, ioreg, or zipfile reads while a restore/revive
    # is executing — keeps host CPU idle and the USB-C / USB-NCM bus 100% dedicated to Apple RestoreOS.
    if job_running:
        cached_devices = list(state.get("devices") or [])
        target_device = next(
            (d for d in cached_devices if canonical_ecid and d.get("ecid") == canonical_ecid),
            cached_devices[0] if cached_devices else None,
        )
        if target_device and not canonical_ecid:
            canonical_ecid = target_device.get("ecid")
        workflow_profile = build_device_workflow_profile(target_device)
        usage = shutil.disk_usage(DATA_DIR)
        free_bytes = int(usage.free)
        free_gb = round(free_bytes / (1024**3), 2)
        req_disk_gb = float(workflow_profile.get("requiredHostDiskGb") or 35)
        return {
            "ready": True,
            "frozenDuringRestore": True,
            "ecid": canonical_ecid,
            "usbSpeed": "locked_for_restore",
            "hubDetected": False,
            "usbPdInfo": None,
            "usbPdVoltage": None,
            "usbPdCurrent": None,
            "usbPdWatts": None,
            "usbLocationId": str((target_device or {}).get("usbLocation") or "") or None,
            "freeDiskBytes": free_bytes,
            "freeDiskGb": free_gb,
            "requiredHostDiskGb": req_disk_gb,
            "manifestVerification": None,
            "checks": [
                {
                    "id": "restore_bus_lock",
                    "label": "Dedicated USB-C Flash Bus Lock",
                    "status": "pass",
                    "detail": (
                        f"Pre-flight probes paused while {active_job.get('mode', 'firmware')} job is active "
                        "so USB-C & CPU remain 100% dedicated to Apple RestoreOS."
                    ),
                }
            ],
            "workflowProfile": workflow_profile,
            "timestamp": utc_now_iso(),
        }

    # Read from background watcher cache first to avoid duplicate cfgutil/irecovery/system_profiler bursts.
    devices = list(state.get("devices") or [])
    if not devices:
        devices = await get_current_devices()
    target_device = next(
        (d for d in devices if canonical_ecid and d.get("ecid") == canonical_ecid),
        devices[0] if devices else None,
    )
    if target_device and not canonical_ecid:
        canonical_ecid = target_device.get("ecid")

    cache_key = (
        canonical_ecid,
        (ipsw or "").strip() or None,
        (target_device or {}).get("mode"),
        (target_device or {}).get("chipId"),
        (target_device or {}).get("boardId"),
        bool(state.get("demo_mode")),
    )
    now_mono = time.monotonic()
    if not force:
        cached_hit = _PREFLIGHT_CACHE.get(cache_key)
        if cached_hit and (now_mono - cached_hit[0]) < _PREFLIGHT_CACHE_TTL_SECONDS:
            return dict(cached_hit[1])

    workflow_profile = build_device_workflow_profile(target_device)
    checks: list[dict[str, str]] = []

    # (a) Target detected in DFU / Recovery
    if target_device is None:
        checks.append(
            {
                "id": "target_mode",
                "label": "Target Device in DFU / Recovery",
                "status": "fail",
                "detail": "No Apple DFU/Recovery target detected on USB.",
            }
        )
    elif target_device.get("mode") == "DFU":
        checks.append(
            {
                "id": "target_mode",
                "label": "Target Device in DFU / Recovery",
                "status": "pass",
                "detail": f"Target {target_device.get('modelName', 'Apple Device')} ({canonical_ecid}) detected in clean BootROM DFU Mode (0x1227).",
            }
        )
    elif target_device.get("mode") == "Recovery" and workflow_profile.get("profileId") == "intel_t2":
        checks.append(
            {
                "id": "target_mode",
                "label": "Target Device in DFU / Recovery",
                "status": "warn",
                "detail": (
                    f"Target {target_device.get('modelName', 'Intel T2 Mac')} ({canonical_ecid}) is in Recovery Mode (0x1281 — NOT bricked). "
                    "For highest T2 reliability and to avoid Error 4010, plug a 30W–67W USB-C charger into the target's second USB-C port and re-enter clean DFU Mode (0x1227) before retrying."
                ),
            }
        )
    elif target_device.get("mode") == "Recovery":
        checks.append(
            {
                "id": "target_mode",
                "label": "Target Device in DFU / Recovery",
                "status": "pass",
                "detail": f"Target {target_device.get('modelName', 'Apple Device')} ({canonical_ecid}) detected in Recovery mode.",
            }
        )
    else:
        checks.append(
            {
                "id": "target_mode",
                "label": "Target Device in DFU / Recovery",
                "status": "warn",
                "detail": f"Target {canonical_ecid} is currently in {target_device.get('mode', 'Normal')} mode; enter DFU Mode (0x1227) before Revive/Restore.",
            }
        )

    # (b) USB link speed, hub detection, and AppleHPM USB-PD info + structured metrics
    usb_speed = "unknown"
    hub_detected = False
    usb_pd_info: Optional[str] = None
    usb_pd_voltage: Optional[float] = None
    usb_pd_current: Optional[float] = None
    usb_pd_watts: Optional[float] = None
    usb_location_id: Optional[str] = str((target_device or {}).get("usbLocation") or "") or None

    if state.get("demo_mode"):
        usb_speed = "super_speed (5 Gbps simulated)"
        hub_detected = False
        usb_pd_info = "AppleHPM USB-PD · 20.0V / 3.25A (Source · Simulated)"
        usb_pd_voltage = 20.0
        usb_pd_current = 3.25
        usb_pd_watts = 65.0
        usb_location_id = usb_location_id or "0x02100000"
        checks.append(
            {
                "id": "usb_link",
                "label": "Direct USB-C Link & Power Delivery",
                "status": "pass",
                "detail": "Simulated direct SuperSpeed USB-C link (20.0V / 3.25A · 65.0W, no hub).",
            }
        )
    else:
        if IS_MACOS:
            rc_sp, out_sp, _ = await run_cmd(["/usr/sbin/system_profiler", "SPUSBDataType", "-json"], timeout=5.0)
            if rc_sp == 0 and out_sp.strip():
                try:
                    sp = json.loads(out_sp)
                    topo = _inspect_usb_topology_for_ecid(sp.get("SPUSBDataType", []), canonical_ecid)
                    if topo:
                        usb_speed = topo["usbSpeed"]
                        hub_detected = bool(topo["hubDetected"])
                        if topo.get("locationId"):
                            usb_location_id = topo["locationId"]
                except Exception:
                    pass
            usb_pd_info, pd_metrics = await _probe_apple_hpm_usb_pd_details()
            usb_pd_voltage = pd_metrics.get("usbPdVoltage")
            usb_pd_current = pd_metrics.get("usbPdCurrent")
            usb_pd_watts = pd_metrics.get("usbPdWatts")
            if pd_metrics.get("usbLocationId") and not usb_location_id:
                usb_location_id = pd_metrics["usbLocationId"]

        if hub_detected:
            checks.append(
                {
                    "id": "usb_link",
                    "label": "Direct USB-C Link & Power Delivery",
                    "status": "warn",
                    "detail": f"External USB hub detected in path (link speed: {usb_speed}). Connect directly to the Host Mac's Thunderbolt/USB-C port to prevent Error 9/4013.",
                }
            )
        elif target_device is not None:
            checks.append(
                {
                    "id": "usb_link",
                    "label": "Direct USB-C Link & Power Delivery",
                    "status": "pass",
                    "detail": f"Direct USB connection detected (link speed: {usb_speed}).",
                }
            )
        else:
            checks.append(
                {
                    "id": "usb_link",
                    "label": "Direct USB-C Link & Power Delivery",
                    "status": "warn",
                    "detail": "Waiting for target enumeration to verify USB link speed and hub topology.",
                }
            )

    # (c) Architecture-specific Host free disk space (Intel T2 >= 4 GB, Apple Silicon >= 35 GB, iOS >= 15 GB)
    req_disk_gb = float(workflow_profile.get("requiredHostDiskGb") or 35)
    warn_disk_gb = round(max(2.0, req_disk_gb * 0.5), 1)
    usage = shutil.disk_usage(DATA_DIR)
    free_bytes = int(usage.free)
    free_gb = round(free_bytes / (1024**3), 2)
    profile_label = workflow_profile.get("shortBadge") or workflow_profile.get("profileId") or "target"
    if free_gb >= req_disk_gb:
        disk_status = "pass"
        disk_detail = f"{free_gb:.1f} GB free on host storage (meets >= {req_disk_gb:.0f} GB requirement for {profile_label})."
    elif free_gb >= warn_disk_gb:
        disk_status = "warn"
        disk_detail = (
            f"{free_gb:.1f} GB free on host storage ({warn_disk_gb:.0f}–{req_disk_gb:.0f} GB; "
            f"recommended >= {req_disk_gb:.0f} GB for {profile_label} IPSW staging)."
        )
    else:
        disk_status = "fail"
        disk_detail = (
            f"Only {free_gb:.1f} GB free on host storage (< {warn_disk_gb:.0f} GB minimum / "
            f"{req_disk_gb:.0f} GB required for {profile_label})."
        )
    checks.append(
        {
            "id": "disk_space",
            "label": "Host Disk Space",
            "status": disk_status,
            "detail": disk_detail,
        }
    )

    # (d) Selected / recommended IPSW cached, verified, architecture-matched & BuildManifest inspected
    cached_files = await asyncio.to_thread(load_ipsw_cache_list)
    selected_name = (ipsw or "").strip() or (target_device.get("recommendedIpsw") if target_device else None)
    matched_entry = next((c for c in cached_files if selected_name and c.get("filename") == selected_name), None)
    req_fw_kind = workflow_profile["requiredFirmwareKind"]
    manifest_verification: Optional[dict[str, Any]] = None

    if matched_entry is not None:
        try:
            ipsw_candidate = validate_safe_path(
                IPSW_CACHE_DIR, matched_entry["filename"], ".ipsw", allow_symlink_file=True
            )
            if ipsw_candidate.exists():
                m_info = await asyncio.to_thread(
                    inspect_ipsw_build_manifest,
                    ipsw_candidate,
                    chip_id=target_device.get("chipId") if target_device else None,
                    board_id=target_device.get("boardId") if target_device else None,
                    required_firmware_kind=req_fw_kind if target_device else None,
                )
                manifest_verification = m_info.get("verification")
        except Exception:
            manifest_verification = None

        if (
            target_device is not None
            and req_fw_kind in ("ibridge", "universal_mac", "ios")
            and matched_entry.get("firmwareKind") != req_fw_kind
        ):
            checks.append(
                {
                    "id": "ipsw_ready",
                    "label": "Cached & Verified IPSW Firmware",
                    "status": "fail",
                    "detail": _build_firmware_mismatch_detail(
                        workflow_profile,
                        matched_entry["filename"],
                        str(matched_entry.get("firmwareKind") or "other"),
                    ),
                }
            )
        elif manifest_verification is not None and not manifest_verification.get("matched", True):
            checks.append(
                {
                    "id": "ipsw_ready",
                    "label": "Cached & Verified IPSW Firmware",
                    "status": "fail",
                    "detail": str(manifest_verification.get("detail") or "BuildManifest.plist identity mismatch."),
                }
            )
        elif matched_entry.get("verified"):
            checks.append(
                {
                    "id": "ipsw_ready",
                    "label": "Cached & Verified IPSW Firmware",
                    "status": "pass",
                    "detail": f"{matched_entry['filename']} (v{matched_entry.get('version', '?')} / {matched_entry.get('buildId', '?')}) is cached and verified.",
                }
            )
        else:
            checks.append(
                {
                    "id": "ipsw_ready",
                    "label": "Cached & Verified IPSW Firmware",
                    "status": "warn",
                    "detail": f"{matched_entry['filename']} is cached locally but has not passed full manifest/checksum verification.",
                }
            )
    elif state.get("demo_mode"):
        checks.append(
            {
                "id": "ipsw_ready",
                "label": "Cached & Verified IPSW Firmware",
                "status": "pass",
                "detail": "Simulated Lab mode ready with virtual UniversalMac / iBridgeOS firmware.",
            }
        )
    else:
        checks.append(
            {
                "id": "ipsw_ready",
                "label": "Cached & Verified IPSW Firmware",
                "status": "fail",
                "detail": (
                    f"Requested IPSW '{selected_name}' was not found in ./ipsw_cache/."
                    if selected_name
                    else "No architecture-matched IPSW cached locally yet. Run Auto-Fetch IPSW or Analyze MacBook."
                ),
            }
        )

    # (e) Required macOS tools (cfgutil / idevicerestore)
    cfg_bin = resolve_tool_binary("cfgutil")
    idevicerestore_bin = resolve_tool_binary("idevicerestore")
    if cfg_bin:
        checks.append(
            {
                "id": "restore_tools",
                "label": "Apple Firmware Restore Engine",
                "status": "pass",
                "detail": f"Apple Configurator cfgutil ready at {cfg_bin}.",
            }
        )
    elif idevicerestore_bin:
        checks.append(
            {
                "id": "restore_tools",
                "label": "Apple Firmware Restore Engine",
                "status": "warn",
                "detail": f"Using idevicerestore fallback ({idevicerestore_bin}); installing Apple Configurator (cfgutil) is strongly recommended for Apple Silicon / T2 Revive.",
            }
        )
    elif state.get("demo_mode"):
        checks.append(
            {
                "id": "restore_tools",
                "label": "Apple Firmware Restore Engine",
                "status": "pass",
                "detail": "Demo restore engine active (Simulated Lab Mode).",
            }
        )
    else:
        checks.append(
            {
                "id": "restore_tools",
                "label": "Apple Firmware Restore Engine",
                "status": "fail",
                "detail": "Neither cfgutil nor idevicerestore is installed. Open Helper Tools Manager to install.",
            }
        )

    # (f) Proactive Host App Conflicts, Live Apple TSS Reachability, Host macOS Version & T2 USB-PD Rail Check
    conflicting_apps = await _detect_conflicting_usb_apps()
    if conflicting_apps:
        checks.append(
            {
                "id": "host_conflicts",
                "label": "Exclusive USB Client Ownership",
                "status": "warn",
                "detail": (
                    f"{', '.join(conflicting_apps)} GUI is currently open and may fight cfgutil for the DFU USB interface. "
                    "Quit it before flashing."
                ),
            }
        )
    else:
        checks.append(
            {
                "id": "host_conflicts",
                "label": "Exclusive USB Client Ownership",
                "status": "pass",
                "detail": "No conflicting Apple Configurator GUI process detected.",
            }
        )

    tss_info = await _probe_apple_tss_reachability()
    if tss_info["hijacked"]:
        checks.append(
            {
                "id": "apple_tss",
                "label": "Apple TSS Signing (gs.apple.com)",
                "status": "fail",
                "detail": "/etc/hosts contains a gs.apple.com redirect — remove it or TSS personalization will fail with Error 3194/3014.",
            }
        )
    elif tss_info["reachable"] is True:
        checks.append(
            {
                "id": "apple_tss",
                "label": "Apple TSS Signing (gs.apple.com)",
                "status": "pass",
                "detail": f"gs.apple.com:443 reachable ({tss_info['latencyMs']} ms) — SHSH/APTicket signing ready.",
            }
        )
    elif tss_info["reachable"] is False:
        checks.append(
            {
                "id": "apple_tss",
                "label": "Apple TSS Signing (gs.apple.com)",
                "status": "warn",
                "detail": "Could not reach gs.apple.com:443 within 2.5s — check internet/VPN before restoring to avoid Error 3014/3194.",
            }
        )

    host_macos_version = platform.mac_ver()[0] if IS_MACOS else None
    if (
        host_macos_version
        and matched_entry is not None
        and req_fw_kind == "universal_mac"
        and matched_entry.get("version")
    ):
        host_v = _parse_version_tuple(host_macos_version)
        ipsw_v = _parse_version_tuple(str(matched_entry.get("version")))
        if host_v and ipsw_v and host_v[0] < ipsw_v[0]:
            checks.append(
                {
                    "id": "host_macos_version",
                    "label": "Host macOS vs IPSW Version Gate",
                    "status": "warn",
                    "detail": (
                        f"Host macOS {host_macos_version} is older than target UniversalMac IPSW {matched_entry.get('version')} — "
                        "Apple Configurator may fail with Error 10 unless Host macOS / Device Support is updated."
                    ),
                }
            )

    if (
        workflow_profile.get("profileId") == "intel_t2"
        and target_device is not None
        and not state.get("demo_mode")
        and (
            (usb_pd_watts is not None and usb_pd_watts < 15.0)
            or (usb_pd_voltage is not None and usb_pd_voltage <= 5.5)
        )
    ):
        checks.append(
            {
                "id": "t2_power_rail",
                "label": "Intel T2 PPBUS_G3H Power Margin",
                "status": "warn",
                "detail": (
                    f"Low USB-C PD delivery detected ({usb_pd_voltage or '?'}V / {usb_pd_watts or '?'}W). "
                    "Plug a 30W–67W Apple USB-C charger into the target Mac's SECOND USB-C port to prevent Error 4010 rail droop."
                ),
            }
        )

    ready = all(c["status"] != "fail" for c in checks)
    payload = {
        "ready": ready,
        "frozenDuringRestore": False,
        "conflictingApps": conflicting_apps,
        "tssReachable": tss_info["reachable"],
        "tssLatencyMs": tss_info["latencyMs"],
        "hostsHijackDetected": bool(tss_info["hijacked"]),
        "hostMacosVersion": host_macos_version,
        "ecid": canonical_ecid,
        "usbSpeed": usb_speed,
        "hubDetected": hub_detected,
        "usbPdInfo": usb_pd_info,
        "usbPdVoltage": usb_pd_voltage,
        "usbPdCurrent": usb_pd_current,
        "usbPdWatts": usb_pd_watts,
        "usbLocationId": usb_location_id,
        "freeDiskBytes": free_bytes,
        "freeDiskGb": free_gb,
        "requiredHostDiskGb": req_disk_gb,
        "manifestVerification": manifest_verification,
        "checks": checks,
        "workflowProfile": workflow_profile,
        "timestamp": utc_now_iso(),
    }
    _PREFLIGHT_CACHE[cache_key] = (time.monotonic(), payload)
    if len(_PREFLIGHT_CACHE) > 24:
        oldest_key = min(_PREFLIGHT_CACHE, key=lambda k: _PREFLIGHT_CACHE[k][0])
        _PREFLIGHT_CACHE.pop(oldest_key, None)
    return dict(payload)


@app.post("/api/diagnostics/panic-analyze")
async def panic_analyze_endpoint(req: PanicAnalyzeRequest) -> dict[str, Any]:
    return analyze_panic_log(req.text)


@app.get("/api/ipsw/signing-status")
async def ipsw_signing_status(
    filename: str = Query(...),
    identifier: Optional[str] = Query(default=None),
) -> dict[str, Any]:
    target = validate_safe_path(IPSW_CACHE_DIR, filename, ".ipsw", allow_symlink_file=True)
    if not target.exists():
        raise HTTPException(status_code=404, detail="Cached IPSW not found.")

    cached_files = await asyncio.to_thread(load_ipsw_cache_list)
    entry = next((f for f in cached_files if f.get("filename") == filename), None)
    if entry is None:
        entry = await asyncio.to_thread(inspect_ipsw_archive, target, "Local Cache")

    build_id = str(entry.get("buildId") or "Unknown").strip()
    fw_kind = str(entry.get("firmwareKind") or "other")
    resolved_id = (identifier or "").strip() or str(entry.get("identifier") or "")
    if resolved_id in ("", "Unknown", "UniversalMac"):
        supported = entry.get("supportedDevices") or []
        if supported:
            resolved_id = str(supported[0])
        elif fw_kind == "ibridge":
            resolved_id = "iBridge2,14"
        else:
            resolved_id = "MacBookAir10,1"

    checked_at = utc_now_iso()
    if build_id in ("", "Unknown"):
        return {
            "filename": filename,
            "identifier": resolved_id,
            "buildId": build_id,
            "signed": None,
            "status": "unknown",
            "checkedAt": checked_at,
            "detail": "Could not extract ProductBuildVersion from IPSW BuildManifest.plist.",
        }

    # Check warm remote catalog cache first for exact latest match
    catalog_cache = state.get("remote_catalog_cache", {})
    for c_entry in catalog_cache.values():
        cdata = c_entry.get("data") or {}
        if str(cdata.get("buildId") or "").lower() == build_id.lower() and cdata.get("signed") is True:
            return {
                "filename": filename,
                "identifier": resolved_id,
                "buildId": build_id,
                "signed": True,
                "status": "signed",
                "checkedAt": checked_at,
                "detail": f"Build {build_id} matches the currently signed Apple release in catalog cache.",
            }

    # Query api.ipsw.me v4 for full build list to check signed/unsigned status
    if not IDENTIFIER_RE.match(resolved_id):
        return {
            "filename": filename,
            "identifier": resolved_id,
            "buildId": build_id,
            "signed": None,
            "status": "unknown",
            "checkedAt": checked_at,
            "detail": f"Invalid device identifier '{resolved_id}' for signing lookup.",
        }

    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=10)) as session:
            url = f"https://api.ipsw.me/v4/device/{resolved_id}?type=ipsw"
            async with session.get(url) as resp:
                if resp.status == 200:
                    data = await resp.json()
                    for fw in data.get("firmwares", []):
                        if str(fw.get("buildid") or "").strip().lower() == build_id.lower():
                            is_signed = bool(fw.get("signed"))
                            return {
                                "filename": filename,
                                "identifier": resolved_id,
                                "buildId": build_id,
                                "signed": is_signed,
                                "status": "signed" if is_signed else "unsigned",
                                "checkedAt": checked_at,
                                "detail": (
                                    f"Apple TSS is currently signing build {build_id} for {resolved_id}."
                                    if is_signed
                                    else f"Apple has stopped signing build {build_id} for {resolved_id} (restoring will fail with Error 3194)."
                                ),
                            }
                    return {
                        "filename": filename,
                        "identifier": resolved_id,
                        "buildId": build_id,
                        "signed": None,
                        "status": "unknown",
                        "checkedAt": checked_at,
                        "detail": f"Build {build_id} was not listed in Apple's catalog for {resolved_id}.",
                    }
    except Exception as exc:
        return {
            "filename": filename,
            "identifier": resolved_id,
            "buildId": build_id,
            "signed": None,
            "status": "unknown",
            "checkedAt": checked_at,
            "detail": f"Signing status check offline or unreachable: {exc}",
        }

    return {
        "filename": filename,
        "identifier": resolved_id,
        "buildId": build_id,
        "signed": None,
        "status": "unknown",
        "checkedAt": checked_at,
        "detail": f"Apple signing catalog did not return data for {resolved_id}.",
    }


@app.post("/api/ipsw/inspect")
async def inspect_ipsw_endpoint(req: IpswInspectRequest) -> dict[str, Any]:
    path = validate_safe_path(IPSW_CACHE_DIR, req.filename, ".ipsw", allow_symlink_file=True)
    if not path.exists():
        raise HTTPException(status_code=404, detail=f"Cached IPSW not found: {req.filename}")
    try:
        return await asyncio.to_thread(
            inspect_ipsw_build_manifest,
            path,
            chip_id=req.chipId,
            board_id=req.boardId,
            mode=req.mode,
            required_firmware_kind=req.requiredFirmwareKind,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/ipsw/pin")
async def pin_ipsw_file(req: IpswPinRequest) -> dict[str, Any]:
    validate_safe_path(
        IPSW_CACHE_DIR,
        req.filename,
        ".ipsw",
        allow_symlink_file=True,
        allow_dangling_symlink=True,
    )
    settings = load_settings()
    pinned: list[str] = list(settings.get("pinnedIpswFiles", []))
    if req.pinned:
        if req.filename not in pinned:
            pinned.append(req.filename)
    else:
        pinned = [f for f in pinned if f != req.filename]
    settings["pinnedIpswFiles"] = pinned
    save_settings(settings)
    await asyncio.to_thread(load_ipsw_cache_list, True)
    return {"ok": True, "pinnedFiles": pinned}


@app.get("/api/devices/{ecid}/bundle")
async def download_device_diagnostics_bundle(ecid: str) -> Response:
    canonical = normalize_ecid(ecid)
    if not canonical:
        raise HTTPException(status_code=400, detail="Invalid ECID format.")
    rec = await device_db.get_record(canonical)
    slug = ecid_slug(canonical)
    log_files = sorted(ECID_SESSIONS_DIR.glob(f"ECID_{slug}*.log"))
    if rec is None and not log_files:
        raise HTTPException(status_code=404, detail=f"No records or session logs found for ECID {canonical}.")

    def _build_bundle_zip() -> bytes:
        buf = io.BytesIO()
        record_obj = rec or {"ecid": canonical, "ecidDecimal": ecid_to_decimal(canonical), "history": [], "repairNotes": ""}
        spec_obj = {k: v for k, v in record_obj.items() if k != "history"}
        history_obj = record_obj.get("history") or []
        repair_notes_text = str(record_obj.get("repairNotes") or "")
        with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("device_spec.json", json.dumps(spec_obj, indent=2, sort_keys=True))
            zf.writestr("repair_notes.txt", repair_notes_text)
            zf.writestr("history.json", json.dumps(history_obj, indent=2))
            for lf in log_files:
                if lf.is_file():
                    try:
                        zf.write(lf, arcname=f"logs/{lf.name}")
                    except OSError:
                        pass
        return buf.getvalue()

    zip_bytes = await asyncio.to_thread(_build_bundle_zip)
    bundle_name = f"ECID_{slug}_diagnostics_bundle.zip"
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{bundle_name}"'},
    )


@app.get("/api/devices/{ecid}/service-report")
async def get_device_service_report(ecid: str) -> HTMLResponse:
    canonical = normalize_ecid(ecid)
    if not canonical:
        raise HTTPException(status_code=400, detail="Invalid ECID format.")

    rec = await device_db.get_record(canonical)
    live_dev = next((d for d in state.get("devices", []) if d.get("ecid") == canonical), None)
    if rec is None and live_dev is None:
        raise HTTPException(status_code=404, detail=f"No device record found for ECID {canonical}.")

    merged: dict[str, Any] = {}
    if isinstance(rec, dict):
        merged.update(rec)
    if isinstance(live_dev, dict):
        for k, v in live_dev.items():
            if v not in (None, "", [], {}):
                merged[k] = v

    chip_id = normalize_chip_id(merged.get("chipId")) or str(merged.get("chipId") or "Unknown")
    board_id = normalize_board_id(merged.get("boardId")) or str(merged.get("boardId") or "Unknown")
    board_info = lookup_apple_board(chip_id, board_id)
    board_config = (
        merged.get("boardConfig")
        or (board_info["boardConfig"] if board_info else None)
        or "N/A"
    )
    model_name = (
        (board_info["modelName"] if board_info and merged.get("modelName") in (None, "", "Unknown", "Apple Target (DFU)") else None)
        or merged.get("modelName")
        or "Apple Hardware Target"
    )
    product_type = (
        merged.get("productType")
        or (board_info["productType"] if board_info else None)
        or "Unknown"
    )
    serial_number = str(merged.get("serialNumber") or "Not Recorded")
    ecid_dec = ecid_to_decimal(canonical)
    workflow_profile = build_device_workflow_profile(merged)
    bootrom_regs = merged.get("bootromRegisters") if isinstance(merged.get("bootromRegisters"), dict) else {}
    history = merged.get("history") if isinstance(merged.get("history"), list) else []
    repair_notes = str(merged.get("repairNotes") or "").strip()
    report_ts = utc_now_iso()

    def _esc(val: Any) -> str:
        return html.escape(str(val if val is not None else ""))

    reg_rows = "".join(
        f"<tr><td class='mono'>{_esc(k.upper())}</td><td class='mono'>{_esc(v)}</td></tr>"
        for k, v in sorted(bootrom_regs.items())
    ) or "<tr><td colspan='2' class='muted'>No BootROM registers captured in this session.</td></tr>"

    history_rows_list: list[str] = []
    diagnosis_cards: list[str] = []
    for entry in reversed(history[-30:]):
        if not isinstance(entry, dict):
            continue
        ts = _esc(entry.get("timestamp") or "—")
        action = _esc(str(entry.get("action") or "event").upper())
        status = str(entry.get("status") or entry.get("verdict") or "info").lower()
        badge_cls = "ok" if status in ("passed", "success", "completed") else ("fail" if status in ("failed", "error") else "warn")
        tool = _esc(entry.get("toolUsed") or "—")
        ipsw_f = _esc(entry.get("ipswFilename") or "—")
        summary = _esc(entry.get("summary") or entry.get("failureReason") or "—")
        history_rows_list.append(
            f"<tr><td class='mono'>{ts}</td><td><span class='badge {badge_cls}'>{action} · {_esc(status.upper())}</span></td>"
            f"<td class='mono'>{tool}</td><td class='mono'>{ipsw_f}</td><td>{summary}</td></tr>"
        )
        diag = entry.get("diagnosis")
        if isinstance(diag, dict) and diag.get("title"):
            d_code = _esc(diag.get("code") or "ERR")
            d_title = _esc(diag.get("title"))
            d_cause = _esc(diag.get("likelyCause") or diag.get("rootCause") or "")
            cp_hw = diag.get("checkpointHardware")
            cp_id = diag.get("checkpointId")
            cp_line = (
                f"<div class='cp'>Checkpoint: <span class='mono'>{_esc(cp_id)}</span> · {_esc(cp_hw)}</div>"
                if cp_id or cp_hw
                else ""
            )
            steps_html = "".join(f"<li>{_esc(s)}</li>" for s in (diag.get("steps") or [])[:5])
            diagnosis_cards.append(
                f"<div class='diag-card'><div class='diag-head'><span class='badge fail'>{d_code}</span> <strong>{d_title}</strong></div>"
                f"{cp_line}<p>{d_cause}</p><ul>{steps_html}</ul></div>"
            )

    history_rows = "".join(history_rows_list) or "<tr><td colspan='5' class='muted'>No DFU / restore attempts recorded yet.</td></tr>"
    diagnoses_html = "".join(diagnosis_cards) or "<p class='muted'>No fault diagnoses recorded — device history is clean.</p>"
    notes_html = f"<pre class='notes'>{_esc(repair_notes)}</pre>" if repair_notes else "<p class='muted'>No technician bench notes recorded.</p>"

    latest_ai_analysis = next(
        (e.get("aiBoardAnalysis") for e in history if isinstance(e, dict) and isinstance(e.get("aiBoardAnalysis"), dict)),
        None,
    )
    latest_boot_verify = next(
        (e.get("postRestoreVerification") for e in history if isinstance(e, dict) and isinstance(e.get("postRestoreVerification"), dict)),
        None,
    )
    boot_verify_html = ""
    if latest_boot_verify:
        bv_status = str(latest_boot_verify.get("status") or "unknown")
        bv_cls = "ok" if bv_status == "verified_boot" else ("fail" if bv_status in ("dfu_loop", "recovery_fallback") else "warn")
        boot_verify_html = (
            f"<div class='card'><h2>Post-Restore Boot Verification Watchdog</h2>"
            f"<div style='margin-bottom:6px;'><span class='badge {bv_cls}'>{_esc(latest_boot_verify.get('label') or bv_status)}</span> "
            f"<span class='meta'>Observed: <strong class='mono'>{_esc(latest_boot_verify.get('observedMode') or 'N/A')}</strong> · "
            f"{_esc(latest_boot_verify.get('elapsedSeconds', 0))}s</span></div>"
            f"<p style='margin:0;'>{_esc(latest_boot_verify.get('detail') or '')}</p></div>"
        )

    ai_section_html = ""
    if latest_ai_analysis:
        dev_s = latest_ai_analysis.get("deviceSummary") or {}
        p_fault = latest_ai_analysis.get("primaryFault") or {}
        board_nums_str = ", ".join(dev_s.get("boardNumbers") or []) or dev_s.get("boardConfig") or "Unknown"
        model_nums_str = ", ".join(dev_s.get("modelNumbers") or [])
        sch_matches = latest_ai_analysis.get("schematicMatches") or []
        rail_rows = "".join(
            f"<tr><td class='mono'><strong>{_esc(r.get('rail'))}</strong></td>"
            f"<td class='mono'>{_esc(r.get('nominalVoltage'))}</td>"
            f"<td class='mono'>{_esc(r.get('diodeModeRef'))}</td>"
            f"<td class='mono'>{_esc(r.get('componentRef'))}</td>"
            f"<td>{_esc(r.get('notes'))}</td></tr>"
            for r in (latest_ai_analysis.get("railMeasurements") or [])[:12]
        )
        sch_items = "".join(
            f"<li><strong class='mono'>{_esc(m.get('filename'))}</strong> — {_esc(m.get('matchReason'))} "
            + (
                f"(Pages: <span class='mono'>{_esc(', '.join(str(p.get('page')) for p in (m.get('pages') or [])[:6]))}</span>)"
                if m.get("pages")
                else ""
            )
            + "</li>"
            for m in sch_matches[:6]
        ) or "<li class='muted'>No matching local schematic PDF/boardview indexed for this board yet.</li>"
        ai_steps = "".join(
            f"<li><strong>{_esc(st.get('title'))}</strong> — {_esc(st.get('action'))}</li>"
            for st in (latest_ai_analysis.get("diagnosticSteps") or [])[:8]
        )
        rails_block = (
            f"<table><thead><tr><th>Rail</th><th>Nominal</th><th>Diode Mode Ref</th><th>Test Point / IC</th><th>Notes</th></tr></thead><tbody>{rail_rows}</tbody></table>"
            if rail_rows
            else ""
        )
        ai_section_html = (
            f"<div class='card'><h2>Offline AI Board &amp; Schematic Analysis</h2>"
            f"<p style='margin:0 0 8px 0;'><strong>Logic Board:</strong> <span class='mono'>{_esc(board_nums_str)}</span>"
            + (f" ({_esc(model_nums_str)})" if model_nums_str else "")
            + f" · <strong>Confidence:</strong> {_esc(latest_ai_analysis.get('confidence', 0))}% · "
            f"<strong>Subsystem:</strong> {_esc(p_fault.get('subsystem') or 'Unknown')}</p>"
            f"<p style='margin:0 0 10px 0;'><strong>Primary Fault:</strong> {_esc(p_fault.get('title') or '')} — {_esc(p_fault.get('rootCause') or '')}</p>"
            f"<div class='kv-label' style='margin-bottom:4px;'>Matched Local Schematics &amp; Pages</div><ul>{sch_items}</ul>"
            f"{rails_block}"
            + (f"<div class='kv-label' style='margin:12px 0 4px 0;'>Board-Level Diagnostic Procedure</div><ol>{ai_steps}</ol>" if ai_steps else "")
            + "</div>"
        )

    ibridge_tail = _read_latest_ibridge_updater_log(max_chars=4000)
    ibridge_html = (
        f"<div class='card'><h2>Latest macOS iBridgeUpdater Diagnostic Excerpt</h2><pre class='notes mono'>{_esc(ibridge_tail)}</pre></div>"
        if ibridge_tail
        else ""
    )

    html_doc = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Apple Service Bench Report — {_esc(canonical)}</title>
  <style>
    :root {{
      --bg: #0b0f17;
      --card: rgba(20, 26, 38, 0.88);
      --border: rgba(148, 163, 184, 0.22);
      --text: #e2e8f0;
      --muted: #94a3b8;
      --accent: #38bdf8;
      --ok: #22c55e;
      --warn: #f59e0b;
      --fail: #ef4444;
    }}
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0;
      padding: 28px;
      background: radial-gradient(circle at top, #131b2e 0%, var(--bg) 65%);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", Arial, sans-serif;
      line-height: 1.5;
    }}
    .wrap {{ max-width: 1020px; margin: 0 auto; }}
    .header {{
      display: flex; justify-content: space-between; align-items: flex-start; gap: 16px;
      padding: 22px 24px; border-radius: 14px; background: var(--card); border: 1px solid var(--border);
      margin-bottom: 18px;
    }}
    h1 {{ margin: 0 0 6px 0; font-size: 22px; letter-spacing: -0.02em; }}
    h2 {{ margin: 0 0 12px 0; font-size: 14px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--accent); }}
    .meta {{ color: var(--muted); font-size: 12px; }}
    .mono {{ font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 12px; }}
    .print-btn {{
      background: #0ea5e9; color: #041019; border: 0; border-radius: 8px; padding: 9px 14px;
      font-weight: 600; cursor: pointer; font-size: 13px;
    }}
    .grid {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; margin-bottom: 18px; }}
    .card {{
      background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 16px 18px;
      margin-bottom: 16px;
    }}
    .kv-label {{ font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }}
    .kv-val {{ font-size: 15px; font-weight: 600; margin-top: 2px; word-break: break-word; }}
    table {{ width: 100%; border-collapse: collapse; font-size: 13px; }}
    th, td {{ text-align: left; padding: 9px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }}
    th {{ font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }}
    .badge {{
      display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600;
      border: 1px solid transparent;
    }}
    .badge.ok {{ background: rgba(34, 197, 94, 0.16); color: #86efac; border-color: rgba(34, 197, 94, 0.35); }}
    .badge.warn {{ background: rgba(245, 158, 11, 0.16); color: #fcd34d; border-color: rgba(245, 158, 11, 0.35); }}
    .badge.fail {{ background: rgba(239, 68, 68, 0.16); color: #fca5a5; border-color: rgba(239, 68, 68, 0.35); }}
    .diag-card {{
      border: 1px solid rgba(239, 68, 68, 0.32); background: rgba(239, 68, 68, 0.07);
      border-radius: 10px; padding: 12px 14px; margin-bottom: 10px;
    }}
    .diag-head {{ display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }}
    .cp {{ font-size: 12px; color: #fcd34d; margin-bottom: 4px; }}
    .notes {{
      margin: 0; white-space: pre-wrap; background: rgba(15, 23, 42, 0.65); padding: 12px;
      border-radius: 8px; border: 1px solid var(--border); font-family: inherit; font-size: 13px;
    }}
    .muted {{ color: var(--muted); }}
    .signoff {{ display: grid; grid-template-columns: repeat(3, 1fr); gap: 18px; margin-top: 10px; }}
    .sig-line {{ border-bottom: 1px solid var(--muted); height: 28px; margin-bottom: 4px; }}
    @media print {{
      body {{ background: #ffffff; color: #0f172a; padding: 12px; }}
      .card, .header {{ background: #ffffff; border: 1px solid #cbd5e1; box-shadow: none; break-inside: avoid; }}
      .print-btn {{ display: none !important; }}
      h2 {{ color: #0369a1; }}
      .meta, .kv-label, th, .muted {{ color: #475569; }}
      .badge.ok {{ background: #dcfce7; color: #166534; border-color: #86efac; }}
      .badge.warn {{ background: #fef3c7; color: #92400e; border-color: #fcd34d; }}
      .badge.fail {{ background: #fee2e2; color: #991b1b; border-color: #fca5a5; }}
      .diag-card {{ background: #fff5f5; border-color: #fca5a5; }}
      .notes {{ background: #f8fafc; color: #0f172a; border-color: #cbd5e1; }}
    }}
  </style>
</head>
<body>
  <div class="wrap">
    <div class="header">
      <div>
        <h1>Apple Service Bench Report</h1>
        <div class="meta">AppleDFU &amp; Serial Workbench v{_esc(APP_VERSION)} · Generated {_esc(report_ts)}</div>
        <div class="meta">Architecture Profile: <strong>{_esc(workflow_profile.get("displayName"))}</strong> ({_esc(workflow_profile.get("shortBadge"))})</div>
      </div>
      <button class="print-btn" onclick="window.print()">Print / Save PDF</button>
    </div>

    <div class="grid">
      <div class="card">
        <div class="kv-label">Model Name</div>
        <div class="kv-val">{_esc(model_name)}</div>
        <div class="meta">ProductType: <span class="mono">{_esc(product_type)}</span></div>
      </div>
      <div class="card">
        <div class="kv-label">ECID (Hex / Decimal)</div>
        <div class="kv-val mono">{_esc(canonical)}</div>
        <div class="meta mono">{_esc(ecid_dec)}</div>
      </div>
      <div class="card">
        <div class="kv-label">Hardware Identity</div>
        <div class="kv-val mono">{_esc(chip_id)} / {_esc(board_id)}</div>
        <div class="meta">Board Config: <strong class="mono">{_esc(board_config)}</strong></div>
      </div>
      <div class="card">
        <div class="kv-label">Serial Number &amp; Stats</div>
        <div class="kv-val mono">{_esc(serial_number)}</div>
        <div class="meta">Passed: {_esc(merged.get("passedCount", 0))} · Failed: {_esc(merged.get("failedCount", 0))} · Sessions: {_esc(merged.get("sessionCount", 0))}</div>
      </div>
    </div>

    <div class="card">
      <h2>DFU Port &amp; Firmware Specification</h2>
      <p style="margin:0 0 6px 0;"><strong>Designated DFU Port:</strong> {_esc(workflow_profile.get("dfuPortHint"))}</p>
      <p style="margin:0;"><strong>Payload Profile:</strong> {_esc(workflow_profile.get("payloadSummary"))} · Revive: {_esc(workflow_profile.get("estimatedReviveLabel"))} · Restore: {_esc(workflow_profile.get("estimatedRestoreLabel"))}</p>
    </div>

    <div class="card">
      <h2>BootROM &amp; Secure Boot Registers</h2>
      <table>
        <thead><tr><th>Register</th><th>Captured Value</th></tr></thead>
        <tbody>{reg_rows}</tbody>
      </table>
    </div>

    <div class="card">
      <h2>Restore &amp; Service History Timeline</h2>
      <table>
        <thead><tr><th>Timestamp (UTC)</th><th>Operation / Verdict</th><th>Engine</th><th>IPSW Archive</th><th>Summary</th></tr></thead>
        <tbody>{history_rows}</tbody>
      </table>
    </div>

    {boot_verify_html}

    {ai_section_html}

    <div class="card">
      <h2>Diagnostic Findings &amp; Checkpoint Fault Isolation</h2>
      {diagnoses_html}
    </div>

    {ibridge_html}

    <div class="card">
      <h2>Technician Repair Notes</h2>
      {notes_html}
    </div>

    <div class="card">
      <h2>Technician Sign-Off</h2>
      <div class="signoff">
        <div><div class="sig-line"></div><div class="kv-label">Lead Technician Name &amp; ID</div></div>
        <div><div class="sig-line"></div><div class="kv-label">QA / Post-Restore Verification</div></div>
        <div><div class="sig-line"></div><div class="kv-label">Signature &amp; Date</div></div>
      </div>
    </div>
  </div>
</body>
</html>"""
    return HTMLResponse(content=html_doc, status_code=200)


@app.get("/api/diagnostics/backend-log")
async def get_backend_server_log(lines: int = Query(default=200, ge=1, le=5000)) -> dict[str, Any]:
    def _read_tail_lines() -> list[str]:
        if not SERVER_LOG_FILE.exists():
            return []
        try:
            content = SERVER_LOG_FILE.read_text(encoding="utf-8", errors="replace")
            all_lines = content.splitlines()
            return all_lines[-lines:]
        except OSError:
            return []

    tail_lines = await asyncio.to_thread(_read_tail_lines)
    return {
        "logFile": str(SERVER_LOG_FILE),
        "lines": tail_lines,
        "count": len(tail_lines),
        "timestamp": utc_now_iso(),
    }


# ------------------------------------------------------------------------------
# WebSocket Endpoints (Strict Origin + Optional Bearer Token Enforcement)
# ------------------------------------------------------------------------------
async def _validate_ws_connection(ws: WebSocket) -> bool:
    origin = (ws.headers.get("origin") or "").strip()
    if origin and origin not in ALLOWED_ORIGINS:
        logger.warning("Rejected WebSocket connection from disallowed origin: %s", origin)
        await ws.close(code=1008, reason="Origin not allowed")
        return False
    expected = _get_effective_auth_token()
    if expected:
        provided = (
            (ws.query_params.get("token") or "").strip()
            or (ws.headers.get("x-workbench-token") or "").strip()
        )
        if not provided:
            auth = (ws.headers.get("authorization") or "").strip()
            if auth.lower().startswith("bearer "):
                provided = auth[7:].strip()
        if not provided or not hmac.compare_digest(provided, expected):
            await ws.close(code=1008, reason="Unauthorized")
            return False
    return True


@app.websocket("/ws/telemetry")
async def ws_telemetry(ws: WebSocket) -> None:
    if not await _validate_ws_connection(ws):
        return
    await hub.connect("telemetry", ws)
    try:
        devices = await get_current_devices()
        await ws.send_json(
            {
                "type": "telemetry_snapshot",
                "timestamp": utc_now_iso(),
                "demoMode": state["demo_mode"],
                "devices": devices,
                "firmwareAuto": dict(state["firmware_auto"]),
                "serialActive": state["serial_active"],
                "serialPort": state["serial_port"],
                "serialLogFile": state["serial_log_file"],
            }
        )
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        hub.disconnect("telemetry", ws)
    except Exception:
        hub.disconnect("telemetry", ws)


@app.websocket("/ws/logs")
async def ws_logs(ws: WebSocket) -> None:
    if not await _validate_ws_connection(ws):
        return
    await hub.connect("logs", ws)
    try:
        if state["active_job"]:
            await ws.send_json({"type": "job_snapshot", "job": state["active_job"]})
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        hub.disconnect("logs", ws)
    except Exception:
        hub.disconnect("logs", ws)


@app.websocket("/ws/serial")
async def ws_serial(ws: WebSocket) -> None:
    if not await _validate_ws_connection(ws):
        return
    await hub.connect("serial", ws)
    try:
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        hub.disconnect("serial", ws)
    except Exception:
        hub.disconnect("serial", ws)


# ------------------------------------------------------------------------------
# Optional Static Frontend Serving (Used by Native Xcode macOS .app Wrapper)
# ------------------------------------------------------------------------------
DIST_DIR = Path(os.environ.get("APPLEDFU_DIST_DIR", str(ROOT_DIR / "dist"))).resolve()


@app.get("/", include_in_schema=False)
async def serve_spa_root() -> FileResponse:
    index_file = DIST_DIR / "index.html"
    if index_file.is_file():
        return FileResponse(path=str(index_file), media_type="text/html")
    raise HTTPException(status_code=404, detail="Frontend bundle (dist/index.html) not found. Run npm run build.")


@app.get("/{full_path:path}", include_in_schema=False)
async def serve_spa_assets(full_path: str) -> FileResponse:
    if full_path.startswith("api/") or full_path.startswith("ws/"):
        raise HTTPException(status_code=404, detail="Not found")
    if not DIST_DIR.is_dir():
        raise HTTPException(status_code=404, detail="Frontend bundle not found.")
    candidate = (DIST_DIR / full_path).resolve()
    try:
        candidate.relative_to(DIST_DIR)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid asset path.")
    if candidate.is_file():
        return FileResponse(path=str(candidate))
    index_file = DIST_DIR / "index.html"
    if index_file.is_file():
        return FileResponse(path=str(index_file), media_type="text/html")
    raise HTTPException(status_code=404, detail="Not found")


if __name__ == "__main__":
    import uvicorn

    requested_host = os.environ.get("APPLEDFU_HOST", "127.0.0.1")
    host = resolve_bind_host(requested_host, _get_effective_auth_token())
    port = int(os.environ.get("APPLEDFU_PORT", "8765"))
    uvicorn.run(app, host=host, port=port, log_level="info")

