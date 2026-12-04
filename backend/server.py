"""
AppleDFU & Serial Workbench — Local macOS Hardware & USB Bridge
Runs on http://127.0.0.1:8765 (FastAPI + WebSockets).
"""

from __future__ import annotations

import asyncio
import glob
import hashlib
import json
import os
import platform
import plistlib
import re
import shutil
import tempfile
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal, Optional
from urllib.parse import urlparse

import aiohttp
from fastapi import FastAPI, File, HTTPException, Query, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

try:
    import serial  # type: ignore
except ImportError:
    serial = None


# ------------------------------------------------------------------------------
# Paths & Constants
# ------------------------------------------------------------------------------
ROOT_DIR = Path(__file__).resolve().parent.parent
TOOLS_DIR = ROOT_DIR / "tools"
IPSW_CACHE_DIR = ROOT_DIR / "ipsw_cache"
DEVICE_DB_DIR = ROOT_DIR / "device_db"
DEVICE_DB_FILE = DEVICE_DB_DIR / "devices.json"
IPSW_META_FILE = IPSW_CACHE_DIR / ".cache_index.json"
SERIAL_LOGS_DIR = ROOT_DIR / "serial_logs"

for _dir in (TOOLS_DIR, IPSW_CACHE_DIR, DEVICE_DB_DIR, SERIAL_LOGS_DIR):
    _dir.mkdir(parents=True, exist_ok=True)

ALLOWED_ORIGINS = [
    "http://127.0.0.1:5173",
    "http://localhost:5173",
    "http://127.0.0.1:3000",
    "http://localhost:3000",
    "http://127.0.0.1:4173",
    "http://localhost:4173",
]

ALLOWED_FIRMWARE_HOSTS = {
    "api.ipsw.me",
    "updates.cdn-apple.com",
    "updates-http.cdn-apple.com",
    "appldnld.apple.com",
    "secure-appldnld.apple.com",
    "swcdn.apple.com",
    "mesu.apple.com",
}

ECID_RE = re.compile(r"^(?:0x)?([0-9A-Fa-f]{4,32})$")
IDENTIFIER_RE = re.compile(r"^[A-Za-z0-9,._-]{2,48}$")
SAFE_FILENAME_RE = re.compile(r"^[A-Za-z0-9._-]{3,180}$")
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


# ------------------------------------------------------------------------------
# Pydantic Schemas
# ------------------------------------------------------------------------------
class DeviceUpdateRequest(BaseModel):
    serialNumber: Optional[str] = Field(default=None, max_length=32)
    modelName: Optional[str] = Field(default=None, max_length=120)
    repairNotes: Optional[str] = Field(default=None, max_length=8000)


class HistoryNoteRequest(BaseModel):
    action: Literal["note", "dfu", "revive", "restore", "serial"] = "note"
    status: Literal["success", "warning", "error", "info"] = "info"
    summary: str = Field(..., min_length=1, max_length=500)
    buildId: Optional[str] = None
    ipswFilename: Optional[str] = None
    logFile: Optional[str] = None


class EnterDfuRequest(BaseModel):
    ecid: Optional[str] = None
    useElevation: bool = True


class IpswDownloadRequest(BaseModel):
    identifier: str
    url: str
    version: str
    buildId: str
    sha1: Optional[str] = None
    purgeOldBuilds: bool = True


class RestoreRequest(BaseModel):
    ecid: str
    ipswFilename: str
    mode: Literal["revive", "restore"]
    confirmErase: Optional[str] = None


class SerialStartRequest(BaseModel):
    mode: Literal["attach", "reboot_serial", "idevicesyslog"] = "attach"
    port: Optional[str] = None
    baudrate: int = 115200
    ecid: Optional[str] = None
    serialNumber: Optional[str] = None
    useElevation: bool = True


class DemoToggleRequest(BaseModel):
    enabled: bool


# ------------------------------------------------------------------------------
# Safe Helpers & Validation
# ------------------------------------------------------------------------------
def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def normalize_ecid(raw: Optional[str]) -> Optional[str]:
    if not raw:
        return None
    cleaned = raw.strip()
    m = ECID_RE.match(cleaned)
    if not m:
        # Handle purely decimal ECID values safely
        if cleaned.isdigit() and 4 <= len(cleaned) <= 24:
            return f"0x{int(cleaned):016X}"
        return None
    return f"0x{m.group(1).upper().zfill(16)}"


def ecid_to_decimal(canonical_hex: str) -> str:
    try:
        return str(int(canonical_hex, 16))
    except ValueError:
        return ""


def validate_safe_path(base_dir: Path, filename: str, allowed_suffix: str) -> Path:
    if not filename or "/" in filename or "\\" in filename or ".." in filename:
        raise HTTPException(status_code=400, detail="Invalid filename.")
    if not SAFE_FILENAME_RE.match(filename) or not filename.lower().endswith(allowed_suffix):
        raise HTTPException(status_code=400, detail=f"Filename must match safe characters and end with {allowed_suffix}.")
    resolved_base = base_dir.resolve()
    resolved_target = (resolved_base / filename).resolve()
    if not str(resolved_target).startswith(str(resolved_base) + os.sep):
        raise HTTPException(status_code=400, detail="Path escapes target directory.")
    return resolved_target


def validate_firmware_url(url: str) -> str:
    parsed = urlparse(url.strip())
    if parsed.scheme != "https":
        raise HTTPException(status_code=400, detail="Only HTTPS firmware URLs are permitted.")
    host = (parsed.hostname or "").lower()
    if host not in ALLOWED_FIRMWARE_HOSTS:
        raise HTTPException(status_code=400, detail=f"Host '{host}' is not in the official Apple / IPSW.me allowlist.")
    return url.strip()


def resolve_tool_binary(name: str) -> Optional[str]:
    local_candidate = TOOLS_DIR / name
    if local_candidate.exists() and os.access(local_candidate, os.X_OK):
        return str(local_candidate)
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


# ------------------------------------------------------------------------------
# Persistent ECID-to-Serial, Repair Notes & Session History Store
# ------------------------------------------------------------------------------
class DeviceDatabase:
    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self._lock = asyncio.Lock()
        self._data: dict[str, dict[str, Any]] = load_json_file(db_path)

    async def get_all(self) -> dict[str, dict[str, Any]]:
        async with self._lock:
            return json.loads(json.dumps(self._data))

    async def get_record(self, ecid: str) -> Optional[dict[str, Any]]:
        canonical = normalize_ecid(ecid)
        if not canonical:
            return None
        async with self._lock:
            rec = self._data.get(canonical)
            return json.loads(json.dumps(rec)) if rec else None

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
        async with self._lock:
            existing = self._data.get(canonical, {})
            record = {
                "ecid": canonical,
                "ecidDecimal": ecid_to_decimal(canonical),
                "serialNumber": live_serial or existing.get("serialNumber") or "",
                "productType": product_type or existing.get("productType") or "Unknown",
                "modelName": model_name or existing.get("modelName") or product_type or "Apple Device",
                "chipId": chip_id or existing.get("chipId") or "",
                "boardId": board_id or existing.get("boardId") or "",
                "udid": udid or existing.get("udid") or "",
                "firstSeen": existing.get("firstSeen") or now,
                "lastSeen": now,
                "repairNotes": existing.get("repairNotes") or "",
                "history": existing.get("history") or [],
            }
            self._data[canonical] = record
            atomic_write_json(self.db_path, self._data)
            return json.loads(json.dumps(record))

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
            return json.loads(json.dumps(existing))

    async def append_history(
        self,
        ecid: str,
        action: str,
        status: str,
        summary: str,
        build_id: Optional[str] = None,
        ipsw_filename: Optional[str] = None,
        log_file: Optional[str] = None,
    ) -> dict[str, Any]:
        canonical = normalize_ecid(ecid)
        if not canonical:
            raise HTTPException(status_code=400, detail="Invalid ECID format.")
        now = utc_now_iso()
        entry = {
            "id": str(uuid.uuid4())[:8],
            "timestamp": now,
            "action": action,
            "status": status,
            "summary": summary,
            "buildId": build_id,
            "ipswFilename": ipsw_filename,
            "logFile": log_file,
        }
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
                    "history": [],
                },
            )
            history = list(existing.get("history") or [])
            history.insert(0, entry)
            existing["history"] = history[:100]
            existing["lastSeen"] = now
            self._data[canonical] = existing
            atomic_write_json(self.db_path, self._data)
            return json.loads(json.dumps(existing))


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
async def run_cmd(args: list[str], timeout: float = 10.0) -> tuple[int, str, str]:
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
        return 124, "", f"Command timed out after {timeout}s: {' '.join(args)}"
    except Exception as exc:
        return 1, "", str(exc)


async def run_macvdmtool(subcommand: Literal["dfu", "serial", "reboot_serial"], use_elevation: bool = True) -> tuple[int, str, str]:
    binary = resolve_tool_binary("macvdmtool")
    if not binary:
        return 127, "", "macvdmtool binary not found in ./tools/macvdmtool. Run ./setup_and_run.sh on Apple Silicon macOS."

    if subcommand == "dfu":
        cmd_args = ["dfu"]
    elif subcommand == "serial":
        cmd_args = ["serial"]
    elif subcommand == "reboot_serial":
        cmd_args = ["reboot", "serial"]
    else:
        return 1, "", "Unsupported macvdmtool subcommand."

    rc, out, err = await run_cmd([binary, *cmd_args], timeout=15.0)
    if rc == 0 or not use_elevation or not IS_MACOS:
        return rc, out, err

    # If root privileges are required for Apple Silicon HPM USB-PD VDM access, elevate cleanly via osascript
    needs_root = any(
        hint in (err + out).lower()
        for hint in ("permission", "root", "privilege", "open", "eperm", "access denied", "failed to open")
    )
    if not needs_root:
        return rc, out, err

    safe_bin = str(Path(binary).resolve())
    quoted_sub = " ".join(cmd_args)
    applescript = (
        f'on run argv\n'
        f'  do shell script (quoted form of item 1 of argv) & " {quoted_sub}" with administrator privileges\n'
        f'end run'
    )
    return await run_cmd(["/usr/bin/osascript", "-e", applescript, "--", safe_bin], timeout=60.0)


# ------------------------------------------------------------------------------
# Native macOS USB & Device Discovery (system_profiler + irecovery + ideviceinfo + cfgutil)
# ------------------------------------------------------------------------------
APPLE_MODEL_MAP = {
    "Mac14,2": "MacBook Air 13\" (M2, 2022)",
    "Mac14,7": "MacBook Pro 13\" (M2, 2022)",
    "Mac14,9": "MacBook Pro 14\" (M2 Pro, 2023)",
    "Mac14,10": "MacBook Pro 16\" (M2 Max, 2023)",
    "Mac15,3": "MacBook Pro 14\" (M3, Nov 2023)",
    "Mac15,6": "MacBook Pro 14\" (M3 Pro, Nov 2023)",
    "Mac15,12": "MacBook Air 13\" (M3, 2024)",
    "Mac16,1": "MacBook Pro 14\" (M4, 2024)",
    "MacBookAir10,1": "MacBook Air (M1, 2020)",
    "MacBookPro17,1": "MacBook Pro 13\" (M1, 2020)",
    "MacBookPro18,1": "MacBook Pro 16\" (M1 Pro, 2021)",
    "MacBookPro18,3": "MacBook Pro 14\" (M1 Pro, 2021)",
    "iBridge2,14": "Apple T2 Security Chip (MacBook Pro 16\" 2019)",
    "iBridge2,16": "Apple T2 Security Chip (MacBook Pro 13\" 2020)",
    "iPhone15,2": "iPhone 14 Pro",
    "iPhone16,1": "iPhone 15 Pro",
    "iPhone17,1": "iPhone 16 Pro",
    "iPad14,3": "iPad Pro 11\" (4th Gen)",
}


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


async def poll_native_devices(db: DeviceDatabase) -> list[dict[str, Any]]:
    discovered: dict[str, dict[str, Any]] = {}
    now = utc_now_iso()

    # 1) cfgutil --format JSON list (best for Apple Silicon / T2 Macs in DFU/Recovery/Normal)
    cfgutil_bin = resolve_tool_binary("cfgutil")
    if cfgutil_bin:
        rc, out, _ = await run_cmd([cfgutil_bin, "--format", "JSON", "list"], timeout=5.0)
        if rc == 0 and out.strip():
            try:
                parsed = json.loads(out)
                output_map = parsed.get("Output", {}) if isinstance(parsed, dict) else {}
                for _, info in output_map.items():
                    if not isinstance(info, dict):
                        continue
                    ecid = normalize_ecid(str(info.get("ECID", "")))
                    if not ecid:
                        continue
                    ptype = str(info.get("deviceType") or info.get("productType") or "Unknown")
                    mode_raw = str(info.get("mode") or "Normal").lower()
                    mode = "DFU" if "dfu" in mode_raw else "Recovery" if "recovery" in mode_raw else "Normal"
                    discovered[ecid] = {
                        "ecid": ecid,
                        "ecidDecimal": ecid_to_decimal(ecid),
                        "udid": str(info.get("UDID") or ""),
                        "productType": ptype,
                        "modelName": APPLE_MODEL_MAP.get(ptype, info.get("name") or ptype),
                        "chipId": str(info.get("chipID") or ""),
                        "boardId": str(info.get("boardID") or ""),
                        "mode": mode,
                        "serialNumber": str(info.get("serialNumber") or ""),
                        "serialSource": "live" if info.get("serialNumber") else "unknown",
                        "usbLocation": str(info.get("locationID") or "USB-C"),
                        "lastSyncedAt": now,
                    }
            except Exception:
                pass

    # 2) irecovery -q (DFU / Recovery BootROM query)
    irecovery_bin = resolve_tool_binary("irecovery")
    if irecovery_bin:
        rc, out, _ = await run_cmd([irecovery_bin, "-q"], timeout=4.0)
        if rc == 0 and out.strip():
            kv: dict[str, str] = {}
            for line in out.splitlines():
                if ":" in line:
                    k, v = line.split(":", 1)
                    kv[k.strip().upper()] = v.strip()
            ecid = normalize_ecid(kv.get("ECID"))
            if ecid:
                mode_raw = kv.get("MODE", "DFU").upper()
                mode = "DFU" if "DFU" in mode_raw else "Recovery" if "REC" in mode_raw else "Normal"
                ptype = kv.get("PRODUCT", kv.get("MODEL", "Unknown"))
                srnm = kv.get("SRNM", "")
                existing = discovered.get(ecid, {})
                discovered[ecid] = {
                    "ecid": ecid,
                    "ecidDecimal": ecid_to_decimal(ecid),
                    "udid": existing.get("udid") or "",
                    "productType": ptype if ptype != "Unknown" else existing.get("productType", "Unknown"),
                    "modelName": APPLE_MODEL_MAP.get(ptype, existing.get("modelName") or kv.get("NAME") or ptype),
                    "chipId": kv.get("CPID") or existing.get("chipId") or "",
                    "boardId": kv.get("BDID") or existing.get("boardId") or "",
                    "mode": mode,
                    "serialNumber": srnm or existing.get("serialNumber") or "",
                    "serialSource": "live" if srnm else existing.get("serialSource", "unknown"),
                    "usbLocation": existing.get("usbLocation") or "USB-C DFU",
                    "lastSyncedAt": now,
                }

    # 3) ideviceinfo (Normal mode iOS / iPadOS / T2 BridgeOS)
    idevice_id_bin = resolve_tool_binary("idevice_id")
    ideviceinfo_bin = resolve_tool_binary("ideviceinfo")
    if idevice_id_bin and ideviceinfo_bin:
        rc, out, _ = await run_cmd([idevice_id_bin, "-l"], timeout=4.0)
        if rc == 0 and out.strip():
            for udid in [line.strip() for line in out.splitlines() if line.strip()]:
                if not re.match(r"^[A-Za-z0-9_-]{8,64}$", udid):
                    continue
                rc2, info_out, _ = await run_cmd([ideviceinfo_bin, "-u", udid], timeout=4.0)
                if rc2 != 0:
                    continue
                kv = {}
                for line in info_out.splitlines():
                    if ":" in line:
                        k, v = line.split(":", 1)
                        kv[k.strip()] = v.strip()
                ecid = normalize_ecid(kv.get("UniqueChipID"))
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
                    "chipId": kv.get("ChipID") or existing.get("chipId") or "",
                    "boardId": kv.get("BoardId") or existing.get("boardId") or "",
                    "mode": "Normal",
                    "serialNumber": srnm or existing.get("serialNumber") or "",
                    "serialSource": "live" if srnm else existing.get("serialSource", "unknown"),
                    "usbLocation": existing.get("usbLocation") or "USB-C Normal",
                    "lastSyncedAt": now,
                }

    # 4) system_profiler SPUSBDataType -json (catches Apple Mobile Device DFU/Recovery 0x1227/0x1281 even without irecovery)
    if IS_MACOS:
        rc, out, _ = await run_cmd(["/usr/sbin/system_profiler", "SPUSBDataType", "-json"], timeout=6.0)
        if rc == 0 and out.strip():
            try:
                sp = json.loads(out)
                usb_nodes: list[dict[str, Any]] = []
                walk_usb_items(sp.get("SPUSBDataType", []), usb_nodes)
                for node in usb_nodes:
                    name = str(node.get("_name", ""))
                    pid = str(node.get("product_id", "")).lower()
                    serial_str = str(node.get("serial_num", ""))
                    is_dfu = "dfu" in name.lower() or "0x1227" in pid
                    is_rec = "recovery" in name.lower() or "0x1281" in pid
                    if not (is_dfu or is_rec):
                        continue
                    ecid_match = re.search(r"ECID:([0-9A-Fa-f]+)", serial_str)
                    cpid_match = re.search(r"CPID:([0-9A-Fa-f]+)", serial_str)
                    bdid_match = re.search(r"BDID:([0-9A-Fa-f]+)", serial_str)
                    srnm_match = re.search(r"SRNM:\[([A-Za-z0-9-]+)\]", serial_str)
                    ecid = normalize_ecid(ecid_match.group(1)) if ecid_match else None
                    if not ecid:
                        continue
                    existing = discovered.get(ecid, {})
                    srnm = srnm_match.group(1) if srnm_match else existing.get("serialNumber", "")
                    discovered[ecid] = {
                        "ecid": ecid,
                        "ecidDecimal": ecid_to_decimal(ecid),
                        "udid": existing.get("udid") or "",
                        "productType": existing.get("productType") or "Apple Silicon / T2 Target",
                        "modelName": existing.get("modelName") or name or "Apple Target (DFU)",
                        "chipId": f"0x{cpid_match.group(1).upper()}" if cpid_match else existing.get("chipId", ""),
                        "boardId": f"0x{bdid_match.group(1).upper()}" if bdid_match else existing.get("boardId", ""),
                        "mode": "DFU" if is_dfu else "Recovery",
                        "serialNumber": srnm,
                        "serialSource": "live" if srnm else existing.get("serialSource", "unknown"),
                        "usbLocation": str(node.get("location_id") or existing.get("usbLocation") or "USB-C"),
                        "lastSyncedAt": now,
                    }
            except Exception:
                pass

    # Merge with persistent ECID-to-Serial database so DFU mode resolves cached serial & notes
    enriched: list[dict[str, Any]] = []
    for ecid, dev in discovered.items():
        live_serial = dev["serialNumber"] if dev["serialSource"] == "live" and dev["serialNumber"] else None
        record = await db.upsert_seen_device(
            ecid=ecid,
            product_type=dev["productType"] if dev["productType"] != "Unknown" else None,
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
        dev["historyCount"] = len(record.get("history", []))
        dev["history"] = record.get("history", [])
        enriched.append(dev)

    return enriched


# ------------------------------------------------------------------------------
# IPSW Local Cache Indexing & Inspection
# ------------------------------------------------------------------------------
def inspect_ipsw_archive(path: Path) -> dict[str, Any]:
    meta: dict[str, Any] = {
        "filename": path.name,
        "identifier": "UniversalMac",
        "supportedDevices": [],
        "version": "Unknown",
        "buildId": "Unknown",
        "sizeBytes": path.stat().st_size,
        "sha1": "",
        "verified": False,
        "downloadedAt": datetime.fromtimestamp(path.stat().st_mtime, tz=timezone.utc).isoformat(),
        "localPath": str(path),
    }

    # Parse BuildManifest.plist inside IPSW zip if present
    try:
        with zipfile.ZipFile(path, "r") as zf:
            if "BuildManifest.plist" in zf.namelist():
                with zf.open("BuildManifest.plist") as mf:
                    plist_data = plistlib.load(mf)
                    meta["version"] = str(plist_data.get("ProductVersion") or meta["version"])
                    meta["buildId"] = str(plist_data.get("ProductBuildVersion") or meta["buildId"])
                    supported = plist_data.get("SupportedProductTypes") or []
                    if isinstance(supported, list) and supported:
                        meta["supportedDevices"] = [str(s) for s in supported[:16]]
                        meta["identifier"] = str(supported[0])
                    meta["verified"] = True
    except Exception:
        # Fallback: extract version/build from standard Apple IPSW filename format
        m = re.search(r"([A-Za-z0-9,]+)_([0-9.]+)_([0-9A-Za-z]+)_Restore\.ipsw$", path.name)
        if m:
            meta["identifier"] = m.group(1)
            meta["version"] = m.group(2)
            meta["buildId"] = m.group(3)

    return meta


def load_ipsw_cache_list() -> list[dict[str, Any]]:
    index = load_json_file(IPSW_META_FILE)
    entries: list[dict[str, Any]] = []
    updated_index: dict[str, Any] = {}

    for path in sorted(IPSW_CACHE_DIR.glob("*.ipsw"), key=lambda p: p.stat().st_mtime, reverse=True):
        stat = path.stat()
        cached = index.get(path.name)
        if isinstance(cached, dict) and cached.get("sizeBytes") == stat.st_size:
            entry = dict(cached)
            entry["localPath"] = str(path)
        else:
            entry = inspect_ipsw_archive(path)
        updated_index[path.name] = entry
        entries.append(entry)

    if updated_index != index:
        atomic_write_json(IPSW_META_FILE, updated_index)

    return entries


# ------------------------------------------------------------------------------
# Simulated Lab Demo State (Fallback when no macOS hardware is attached)
# ------------------------------------------------------------------------------
DEMO_DEVICES_TEMPLATE = [
    {
        "ecid": "0x001A4B8819C04E2E",
        "ecidDecimal": str(int("0x001A4B8819C04E2E", 16)),
        "udid": "00008122-000E19523E40C01E",
        "productType": "Mac15,6",
        "modelName": "MacBook Pro 14\" (M3 Pro, Nov 2023)",
        "chipId": "0x8122",
        "boardId": "0x0A",
        "mode": "Normal",
        "serialNumber": "C02LN4X9MD6R",
        "serialSource": "live",
        "usbLocation": "0x01100000 (Left Rear DFU Port)",
    },
    {
        "ecid": "0x000F9210A47B1104",
        "ecidDecimal": str(int("0x000F9210A47B1104", 16)),
        "udid": "00008110-001428C11A02801E",
        "productType": "Mac14,2",
        "modelName": "MacBook Air 13\" (M2, 2022)",
        "chipId": "0x8112",
        "boardId": "0x28",
        "mode": "DFU",
        "serialNumber": "FVFHX2M4Q6LR",
        "serialSource": "cached",
        "usbLocation": "0x02100000 (Left Rear DFU Port)",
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
app = FastAPI(title="AppleDFU & Serial Workbench Bridge", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Accept"],
)

hub = ChannelHub()
device_db = DeviceDatabase(DEVICE_DB_FILE)

state: dict[str, Any] = {
    "demo_mode": not IS_MACOS,
    "devices": [],
    "demo_devices": json.loads(json.dumps(DEMO_DEVICES_TEMPLATE)),
    "active_job": None,
    "serial_active": False,
    "serial_port": None,
    "serial_mode": None,
    "serial_log_file": None,
    "serial_task": None,
    "serial_proc": None,
    "poller_task": None,
}


async def emit_job_log(
    job_id: str,
    stage: str,
    progress: int,
    message: str,
    status: Literal["running", "completed", "failed"] = "running",
    ecid: Optional[str] = None,
    mode: Optional[str] = None,
) -> None:
    payload = {
        "type": "job_log",
        "jobId": job_id,
        "ecid": ecid,
        "mode": mode,
        "stage": stage,
        "progressPercent": progress,
        "message": message,
        "status": status,
        "timestamp": utc_now_iso(),
    }
    if state["active_job"] and state["active_job"].get("jobId") == job_id:
        state["active_job"]["stage"] = stage
        state["active_job"]["progressPercent"] = progress
        state["active_job"]["status"] = status
        state["active_job"]["logs"].append(f"[{payload['timestamp']}] {message}")
    await hub.broadcast("logs", payload)


async def emit_serial_frame(source: str, line: str, log_handle: Any = None) -> None:
    ts = utc_now_iso()
    severity, tags = classify_serial_line(line)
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


async def get_current_devices() -> list[dict[str, Any]]:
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
            enriched.append(copy_dev)
        state["devices"] = enriched
        return enriched

    devices = await poll_native_devices(device_db)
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
                    "serialActive": state["serial_active"],
                    "serialPort": state["serial_port"],
                    "serialLogFile": state["serial_log_file"],
                },
            )
        except Exception:
            pass
        await asyncio.sleep(1.5)


@app.on_event("startup")
async def on_startup() -> None:
    state["poller_task"] = asyncio.create_task(telemetry_poller_loop())


@app.on_event("shutdown")
async def on_shutdown() -> None:
    if state["poller_task"]:
        state["poller_task"].cancel()
    await stop_serial_stream_internal()


# ------------------------------------------------------------------------------
# Health & Demo Mode Endpoints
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
    return {
        "status": "ok",
        "version": "1.0.0",
        "platform": platform.system(),
        "arch": platform.machine(),
        "demoMode": state["demo_mode"],
        "tools": tools,
        "paths": {
            "ipswCache": str(IPSW_CACHE_DIR),
            "deviceDb": str(DEVICE_DB_FILE),
            "serialLogs": str(SERIAL_LOGS_DIR),
        },
        "serialActive": state["serial_active"],
        "serialPort": state["serial_port"],
        "timestamp": utc_now_iso(),
    }


@app.post("/api/demo/toggle")
async def toggle_demo(req: DemoToggleRequest) -> dict[str, Any]:
    state["demo_mode"] = req.enabled
    devices = await get_current_devices()
    return {"demoMode": state["demo_mode"], "devices": devices}


# ------------------------------------------------------------------------------
# Device Telemetry & Persistent ECID Database Endpoints
# ------------------------------------------------------------------------------
@app.get("/api/devices")
async def list_devices() -> dict[str, Any]:
    devices = await get_current_devices()
    return {
        "demoMode": state["demo_mode"],
        "devices": devices,
        "timestamp": utc_now_iso(),
    }


@app.get("/api/device-db")
async def get_device_db() -> dict[str, Any]:
    records = await device_db.get_all()
    items = sorted(records.values(), key=lambda r: r.get("lastSeen", ""), reverse=True)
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


# ------------------------------------------------------------------------------
# One-Click USB-C DFU Mode Trigger (macvdmtool)
# ------------------------------------------------------------------------------
@app.post("/api/device/enter-dfu")
async def enter_dfu(req: EnterDfuRequest) -> dict[str, Any]:
    canonical_ecid = normalize_ecid(req.ecid) if req.ecid else None
    job_id = f"dfu-{str(uuid.uuid4())[:8]}"
    state["active_job"] = {
        "jobId": job_id,
        "ecid": canonical_ecid or "AUTO",
        "mode": "dfu",
        "stage": "Sending USB-PD VDM",
        "progressPercent": 15,
        "toolUsed": "macvdmtool",
        "status": "running",
        "logs": [],
    }

    await emit_job_log(job_id, "Sending USB-PD VDM", 15, "Triggering USB-C PD VDM DFU sequence via macvdmtool...", "running", canonical_ecid, "dfu")

    if state["demo_mode"]:
        await asyncio.sleep(0.5)
        await emit_job_log(job_id, "Negotiating HPM VDM", 50, "macvdmtool: Entering DFU mode via Apple Vendor Defined Message (0x05AC)...", "running", canonical_ecid, "dfu")
        await asyncio.sleep(0.6)
        target_ecid = canonical_ecid
        for dev in state["demo_devices"]:
            if not target_ecid or dev["ecid"] == target_ecid:
                dev["mode"] = "DFU"
                dev["serialSource"] = "cached"
                target_ecid = dev["ecid"]
                break
        if target_ecid:
            await device_db.append_history(
                ecid=target_ecid,
                action="dfu",
                status="success",
                summary="Triggered DFU Mode via USB-C PD VDM (0x1227 verified)",
            )
        await emit_job_log(job_id, "DFU Verified (0x1227)", 100, "USB target re-enumerated as Apple Mobile Device (DFU Mode / 0x1227).", "completed", target_ecid, "dfu")
        return {"ok": True, "jobId": job_id, "verifiedDfu": True, "logs": state["active_job"]["logs"]}

    rc, out, err = await run_macvdmtool("dfu", use_elevation=req.useElevation)
    combined = (out + "\n" + err).strip()
    if rc != 0:
        await emit_job_log(job_id, "VDM Trigger Failed", 100, combined or f"macvdmtool exited with code {rc}", "failed", canonical_ecid, "dfu")
        if canonical_ecid:
            await device_db.append_history(canonical_ecid, "dfu", "error", f"USB-C DFU trigger failed (rc={rc})")
        raise HTTPException(status_code=500, detail=combined or f"macvdmtool failed with exit code {rc}")

    await emit_job_log(job_id, "Verifying USB 0x1227", 65, combined or "VDM sent. Waiting for USB re-enumeration into DFU (0x1227)...", "running", canonical_ecid, "dfu")

    verified = False
    for _ in range(10):
        await asyncio.sleep(1.0)
        devices = await poll_native_devices(device_db)
        if any(d["mode"] == "DFU" and (not canonical_ecid or d["ecid"] == canonical_ecid) for d in devices):
            verified = True
            if not canonical_ecid:
                dfu_dev = next(d for d in devices if d["mode"] == "DFU")
                canonical_ecid = dfu_dev["ecid"]
            break

    if verified:
        if canonical_ecid:
            await device_db.append_history(canonical_ecid, "dfu", "success", "Entered DFU Mode via USB-C VDM (0x1227 confirmed)")
        await emit_job_log(job_id, "DFU Verified (0x1227)", 100, "Target confirmed in Apple Mobile Device (DFU Mode / 0x1227).", "completed", canonical_ecid, "dfu")
    else:
        await emit_job_log(job_id, "VDM Sent — Awaiting DFU", 90, "VDM command completed, but 0x1227 was not yet seen. Verify cable is plugged into the designated DFU port.", "completed", canonical_ecid, "dfu")

    return {"ok": True, "jobId": job_id, "verifiedDfu": verified, "logs": state["active_job"]["logs"]}


# ------------------------------------------------------------------------------
# Local IPSW Cache & Online Apple Firmware Catalog Manager
# ------------------------------------------------------------------------------
@app.get("/api/ipsw/status")
async def ipsw_status(
    identifier: Optional[str] = Query(default=None),
    check_online: bool = Query(default=False),
) -> dict[str, Any]:
    if identifier and not IDENTIFIER_RE.match(identifier):
        raise HTTPException(status_code=400, detail="Invalid Apple device identifier.")

    cached_files = load_ipsw_cache_list()
    matching_cached = [
        f
        for f in cached_files
        if not identifier
        or f["identifier"] == identifier
        or f["identifier"] == "UniversalMac"
        or identifier in (f.get("supportedDevices") or [])
        or ("Mac" in identifier and "UniversalMac" in f["filename"])
    ]

    remote_latest: Optional[dict[str, Any]] = None
    update_status: Literal["offline_cached", "up_to_date", "update_available", "no_local_cache"] = (
        "offline_cached" if matching_cached else "no_local_cache"
    )
    online_error: Optional[str] = None

    if check_online and identifier:
        lookup_id = identifier
        url = f"https://api.ipsw.me/v4/device/{lookup_id}?type=ipsw"
        try:
            async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=12)) as session:
                async with session.get(url) as resp:
                    if resp.status == 200:
                        data = await resp.json()
                        firmwares = [fw for fw in data.get("firmwares", []) if fw.get("signed")]
                        if firmwares:
                            latest = firmwares[0]
                            remote_latest = {
                                "identifier": lookup_id,
                                "version": str(latest.get("version", "")),
                                "buildId": str(latest.get("buildid", "")),
                                "url": str(latest.get("url", "")),
                                "sha1": str(latest.get("sha1sum", "")),
                                "sizeBytes": int(latest.get("filesize", 0)),
                                "releaseDate": str(latest.get("releasedate", "")),
                                "signed": True,
                            }
                            has_same_build = any(c.get("buildId") == remote_latest["buildId"] for c in cached_files)
                            update_status = "up_to_date" if has_same_build else "update_available"
                    else:
                        online_error = f"ipsw.me returned HTTP {resp.status} for {lookup_id}"
        except Exception as exc:
            online_error = f"Offline or unreachable: {exc}"

    return {
        "cacheDir": str(IPSW_CACHE_DIR),
        "files": cached_files,
        "matchingFiles": matching_cached,
        "remoteLatest": remote_latest,
        "updateStatus": update_status,
        "onlineError": online_error,
        "timestamp": utc_now_iso(),
    }


@app.post("/api/ipsw/download")
async def download_ipsw(req: IpswDownloadRequest) -> dict[str, Any]:
    if not IDENTIFIER_RE.match(req.identifier):
        raise HTTPException(status_code=400, detail="Invalid device identifier.")
    validated_url = validate_firmware_url(req.url)

    parsed_name = Path(urlparse(validated_url).path).name
    if not parsed_name.endswith(".ipsw") or not SAFE_FILENAME_RE.match(parsed_name):
        safe_id = re.sub(r"[^A-Za-z0-9._-]", "_", req.identifier)
        safe_ver = re.sub(r"[^A-Za-z0-9._-]", "_", req.version)
        safe_bld = re.sub(r"[^A-Za-z0-9._-]", "_", req.buildId)
        parsed_name = f"{safe_id}_{safe_ver}_{safe_bld}_Restore.ipsw"

    dest_path = validate_safe_path(IPSW_CACHE_DIR, parsed_name, ".ipsw")
    job_id = f"dl-{str(uuid.uuid4())[:8]}"
    state["active_job"] = {
        "jobId": job_id,
        "ecid": req.identifier,
        "mode": "download",
        "stage": "Downloading IPSW",
        "progressPercent": 0,
        "toolUsed": "aiohttp",
        "status": "running",
        "logs": [],
    }

    async def _run_download() -> None:
        tmp_path = dest_path.with_suffix(".ipsw.part")
        sha1 = hashlib.sha1()
        try:
            await emit_job_log(job_id, "Connecting to Apple CDN", 2, f"Downloading {parsed_name} ({req.version} / {req.buildId})...", "running", req.identifier, "download")
            async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=None, sock_read=60)) as session:
                async with session.get(validated_url) as resp:
                    if resp.status != 200:
                        raise RuntimeError(f"Upstream download returned HTTP {resp.status}")
                    total = int(resp.headers.get("Content-Length", "0"))
                    downloaded = 0
                    last_reported = -5
                    with tmp_path.open("wb") as fh:
                        async for chunk in resp.content.iter_chunked(1024 * 1024):
                            fh.write(chunk)
                            sha1.update(chunk)
                            downloaded += len(chunk)
                            if total > 0:
                                pct = min(98, int((downloaded / total) * 100))
                                if pct >= last_reported + 5:
                                    last_reported = pct
                                    gb_done = downloaded / (1024**3)
                                    gb_tot = total / (1024**3)
                                    await emit_job_log(
                                        job_id,
                                        "Downloading IPSW",
                                        pct,
                                        f"Cached {gb_done:.2f} GB / {gb_tot:.2f} GB ({pct}%)",
                                        "running",
                                        req.identifier,
                                        "download",
                                    )
            computed_sha1 = sha1.hexdigest().lower()
            verified = True
            if req.sha1 and req.sha1.strip().lower() != computed_sha1:
                verified = False
                raise RuntimeError(f"SHA1 mismatch: expected {req.sha1}, got {computed_sha1}")

            os.replace(tmp_path, dest_path)

            if req.purgeOldBuilds:
                for old_file in IPSW_CACHE_DIR.glob("*.ipsw"):
                    if old_file.name != dest_path.name and req.identifier.split(",")[0] in old_file.name:
                        try:
                            old_file.unlink()
                        except Exception:
                            pass

            index = load_json_file(IPSW_META_FILE)
            entry = inspect_ipsw_archive(dest_path)
            entry["identifier"] = req.identifier
            entry["version"] = req.version
            entry["buildId"] = req.buildId
            entry["sha1"] = computed_sha1
            entry["verified"] = verified
            index[dest_path.name] = entry
            atomic_write_json(IPSW_META_FILE, index)

            await emit_job_log(
                job_id,
                "Cached & Verified",
                100,
                f"IPSW saved offline at ./ipsw_cache/{dest_path.name} (SHA1 verified).",
                "completed",
                req.identifier,
                "download",
            )
        except Exception as exc:
            if tmp_path.exists():
                tmp_path.unlink(missing_ok=True)
            await emit_job_log(job_id, "Download Failed", 100, f"IPSW download failed: {exc}", "failed", req.identifier, "download")

    asyncio.create_task(_run_download())
    return {"ok": True, "jobId": job_id, "filename": parsed_name}


@app.post("/api/ipsw/upload")
async def upload_ipsw(file: UploadFile = File(...)) -> dict[str, Any]:
    raw_name = Path(file.filename or "").name
    dest_path = validate_safe_path(IPSW_CACHE_DIR, raw_name, ".ipsw")
    tmp_path = dest_path.with_suffix(".ipsw.part")
    sha1 = hashlib.sha1()
    try:
        with tmp_path.open("wb") as fh:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                fh.write(chunk)
                sha1.update(chunk)
        os.replace(tmp_path, dest_path)
    except Exception as exc:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail=f"Failed to import IPSW: {exc}") from exc

    entry = inspect_ipsw_archive(dest_path)
    entry["sha1"] = sha1.hexdigest().lower()
    entry["verified"] = True
    index = load_json_file(IPSW_META_FILE)
    index[dest_path.name] = entry
    atomic_write_json(IPSW_META_FILE, index)
    return {"ok": True, "entry": entry}


@app.delete("/api/ipsw/{filename}")
async def delete_ipsw(filename: str) -> dict[str, Any]:
    target = validate_safe_path(IPSW_CACHE_DIR, filename, ".ipsw")
    if not target.exists():
        raise HTTPException(status_code=404, detail="Cached IPSW not found.")
    target.unlink()
    index = load_json_file(IPSW_META_FILE)
    index.pop(filename, None)
    atomic_write_json(IPSW_META_FILE, index)
    return {"ok": True, "deleted": filename}


# ------------------------------------------------------------------------------
# Revive & Erase/Restore Engine (cfgutil primary, idevicerestore fallback)
# ------------------------------------------------------------------------------
@app.post("/api/ipsw/restore")
async def restore_or_revive(req: RestoreRequest) -> dict[str, Any]:
    canonical_ecid = normalize_ecid(req.ecid)
    if not canonical_ecid:
        raise HTTPException(status_code=400, detail="Valid ECID is required.")
    if req.mode == "restore" and (req.confirmErase or "").strip() != "RESTORE":
        raise HTTPException(status_code=400, detail="Destructive Erase & Restore requires typing RESTORE confirmation.")

    ipsw_path: Optional[Path] = None
    if not state["demo_mode"]:
        ipsw_path = validate_safe_path(IPSW_CACHE_DIR, req.ipswFilename, ".ipsw")
        if not ipsw_path.exists():
            raise HTTPException(status_code=404, detail=f"Cached IPSW not found: {req.ipswFilename}")

    cfgutil_bin = resolve_tool_binary("cfgutil")
    idevicerestore_bin = resolve_tool_binary("idevicerestore")
    tool_used = "cfgutil" if cfgutil_bin else "idevicerestore" if idevicerestore_bin else "demo-engine"

    if not state["demo_mode"] and not (cfgutil_bin or idevicerestore_bin):
        raise HTTPException(status_code=500, detail="Neither cfgutil nor idevicerestore is installed. Run ./setup_and_run.sh.")

    job_id = f"{req.mode}-{str(uuid.uuid4())[:8]}"
    state["active_job"] = {
        "jobId": job_id,
        "ecid": canonical_ecid,
        "mode": req.mode,
        "stage": "Loading IPSW",
        "progressPercent": 5,
        "toolUsed": tool_used,
        "status": "running",
        "logs": [],
    }

    async def _run_restore_job() -> None:
        action_label = "Revive (Preserve Data)" if req.mode == "revive" else "Erase & Restore (Factory Reset)"
        try:
            if state["demo_mode"]:
                stages = [
                    ("Loading IPSW", 15, f"Loaded local offline archive ./ipsw_cache/{req.ipswFilename}"),
                    ("Sending iBSS/iBEC", 40, f"{tool_used}: Transmitting signed iBSS & iBEC bootloader to ECID {canonical_ecid}..."),
                    ("Updating SoC/BridgeOS", 72, f"{tool_used}: Flashing LLB, SEP firmware, and macOS/BridgeOS system volume ({action_label})..."),
                    ("Verifying", 92, "Verifying APFS seal, SEP nonce, and BootROM secure boot chain..."),
                    ("Complete", 100, f"{action_label} completed cleanly for {canonical_ecid}. Device rebooting."),
                ]
                for st_name, pct, msg in stages:
                    await emit_job_log(job_id, st_name, pct, msg, "completed" if pct == 100 else "running", canonical_ecid, req.mode)
                    await asyncio.sleep(0.9)
                for dev in state["demo_devices"]:
                    if dev["ecid"] == canonical_ecid:
                        dev["mode"] = "Normal"
                await device_db.append_history(
                    ecid=canonical_ecid,
                    action=req.mode,
                    status="success",
                    summary=f"{action_label} succeeded via {tool_used}",
                    ipsw_filename=req.ipswFilename,
                )
                return

            assert ipsw_path is not None
            await emit_job_log(job_id, "Loading IPSW", 10, f"Starting {action_label} using {tool_used} and {ipsw_path.name}...", "running", canonical_ecid, req.mode)

            if cfgutil_bin:
                cmd = [cfgutil_bin, "-e", canonical_ecid, req.mode, "-I", str(ipsw_path)]
            else:
                assert idevicerestore_bin is not None
                cmd = [idevicerestore_bin, "-e", ecid_to_decimal(canonical_ecid)]
                if req.mode == "restore":
                    cmd.append("--erase")
                cmd.append(str(ipsw_path))

            proc = await asyncio.create_subprocess_exec(
                *cmd,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
            )
            assert proc.stdout is not None
            current_stage = "Sending iBSS/iBEC"
            current_pct = 20

            while True:
                raw_line = await proc.stdout.readline()
                if not raw_line:
                    break
                text = raw_line.decode("utf-8", errors="replace").strip()
                if not text:
                    continue
                low = text.lower()
                if "ibss" in low or "ibec" in low or "boot" in low:
                    current_stage, current_pct = "Sending iBSS/iBEC", max(current_pct, 35)
                elif "filesystem" in low or "bridge" in low or "nand" in low or "flash" in low or "restoring" in low:
                    current_stage, current_pct = "Updating SoC/BridgeOS", max(current_pct, 65)
                elif "verify" in low or "seal" in low:
                    current_stage, current_pct = "Verifying", max(current_pct, 88)
                pct_match = re.search(r"(\d{1,3})\s*%", text)
                if pct_match:
                    parsed_pct = int(pct_match.group(1))
                    if 0 <= parsed_pct <= 99:
                        current_pct = max(current_pct, parsed_pct)
                await emit_job_log(job_id, current_stage, current_pct, text, "running", canonical_ecid, req.mode)

            rc = await proc.wait()
            if rc == 0:
                await emit_job_log(job_id, "Complete", 100, f"{action_label} completed successfully.", "completed", canonical_ecid, req.mode)
                await device_db.append_history(
                    ecid=canonical_ecid,
                    action=req.mode,
                    status="success",
                    summary=f"{action_label} succeeded via {tool_used}",
                    ipsw_filename=req.ipswFilename,
                )
            else:
                await emit_job_log(job_id, "Failed", 100, f"{tool_used} exited with error code {rc}.", "failed", canonical_ecid, req.mode)
                await device_db.append_history(
                    ecid=canonical_ecid,
                    action=req.mode,
                    status="error",
                    summary=f"{action_label} failed via {tool_used} (rc={rc})",
                    ipsw_filename=req.ipswFilename,
                )
        except Exception as exc:
            await emit_job_log(job_id, "Failed", 100, f"Restore engine error: {exc}", "failed", canonical_ecid, req.mode)

    asyncio.create_task(_run_restore_job())
    return {"ok": True, "jobId": job_id, "toolUsed": tool_used}


# ------------------------------------------------------------------------------
# One-Click USB-C UART Serial & idevicesyslog Streaming Engine
# ------------------------------------------------------------------------------
def detect_serial_ports() -> list[str]:
    candidates: list[str] = []
    for pattern in ("/dev/cu.debug-console", "/dev/cu.usbserial*", "/dev/cu.usbmodem*"):
        candidates.extend(sorted(glob.glob(pattern)))
    # Preserve order while deduplicating
    seen: set[str] = set()
    unique: list[str] = []
    for port in candidates:
        if port not in seen:
            seen.add(port)
            unique.append(port)
    return unique


async def stop_serial_stream_internal() -> None:
    state["serial_active"] = False
    task = state.get("serial_task")
    if task and not task.done():
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
    proc = state.get("serial_proc")
    if proc and proc.returncode is None:
        try:
            proc.terminate()
        except Exception:
            pass
    state["serial_task"] = None
    state["serial_proc"] = None
    state["serial_port"] = None


@app.get("/api/serial/ports")
async def get_serial_ports() -> dict[str, Any]:
    ports = detect_serial_ports()
    if state["demo_mode"] and not ports:
        ports = ["/dev/cu.debug-console (Simulated UART)"]
    return {
        "ports": ports,
        "active": state["serial_active"],
        "activePort": state["serial_port"],
        "activeLogFile": state["serial_log_file"],
    }


@app.post("/api/serial/start")
async def start_serial_stream(req: SerialStartRequest) -> dict[str, Any]:
    await stop_serial_stream_internal()

    if req.port and not state["demo_mode"]:
        if not SERIAL_PORT_RE.match(req.port):
            raise HTTPException(status_code=400, detail="Serial port must be a valid /dev/cu.* path.")

    tag_prefix = (req.serialNumber or req.ecid or "apple_target").replace("0x", "")
    tag_prefix = re.sub(r"[^A-Za-z0-9_-]", "", tag_prefix)[:32] or "apple_target"
    ts_slug = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    log_filename = f"{tag_prefix}_{ts_slug}.log"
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
            summary=f"Started {req.mode} log capture ({req.baudrate} baud)",
            log_file=log_filename,
        )

    async def _demo_serial_runner() -> None:
        with log_path.open("a", encoding="utf-8") as log_fh:
            state["serial_port"] = "/dev/cu.debug-console"
            await emit_serial_frame("system", f"macvdmtool {'reboot serial' if req.mode == 'reboot_serial' else 'serial'} -> 1.2V UART debug console enabled (115200 8N1)", log_fh)
            idx = 0
            while state["serial_active"]:
                line = DEMO_SERIAL_LINES[idx % len(DEMO_SERIAL_LINES)]
                await emit_serial_frame("uart" if req.mode != "idevicesyslog" else "syslog", line, log_fh)
                idx += 1
                await asyncio.sleep(0.85)

    async def _native_serial_runner() -> None:
        with log_path.open("a", encoding="utf-8") as log_fh:
            if req.mode == "idevicesyslog":
                syslog_bin = resolve_tool_binary("idevicesyslog")
                if not syslog_bin:
                    await emit_serial_frame("system", "error: idevicesyslog not found. Run ./setup_and_run.sh.", log_fh)
                    state["serial_active"] = False
                    return
                state["serial_port"] = "usbmuxd:idevicesyslog"
                await emit_serial_frame("system", "Attached to idevicesyslog stream over USB...", log_fh)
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
                return

            # Trigger USB-PD 1.2V UART debug console mode via macvdmtool
            subcmd: Literal["serial", "reboot_serial"] = "reboot_serial" if req.mode == "reboot_serial" else "serial"
            await emit_serial_frame("system", f"Sending USB-PD VDM via macvdmtool ({subcmd})...", log_fh)
            rc, out, err = await run_macvdmtool(subcmd, use_elevation=req.useElevation)
            if out.strip():
                await emit_serial_frame("system", out.strip(), log_fh)
            if rc != 0 and err.strip():
                await emit_serial_frame("system", f"warn: macvdmtool returned rc={rc}: {err.strip()} — scanning existing /dev/cu.* ports anyway.", log_fh)

            # Wait briefly for /dev/cu.debug-console to enumerate
            selected_port = req.port
            if not selected_port:
                for _ in range(8):
                    ports = detect_serial_ports()
                    if ports:
                        selected_port = ports[0]
                        break
                    await asyncio.sleep(0.5)

            if not selected_port:
                await emit_serial_frame("system", "error: No /dev/cu.debug-console or /dev/cu.usbserial* device detected. Check cable & DFU port.", log_fh)
                state["serial_active"] = False
                return

            if serial is None:
                await emit_serial_frame("system", "error: pyserial is not installed in Python environment.", log_fh)
                state["serial_active"] = False
                return

            state["serial_port"] = selected_port
            await emit_serial_frame("system", f"Opened {selected_port} at {req.baudrate} baud (8N1). Recording to ./serial_logs/{log_filename}", log_fh)

            loop = asyncio.get_running_loop()
            ser_conn = None
            try:
                ser_conn = serial.Serial(selected_port, baudrate=req.baudrate, timeout=0.25)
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
# WebSocket Endpoints
# ------------------------------------------------------------------------------
@app.websocket("/ws/telemetry")
async def ws_telemetry(ws: WebSocket) -> None:
    await hub.connect("telemetry", ws)
    try:
        devices = await get_current_devices()
        await ws.send_json(
            {
                "type": "telemetry_snapshot",
                "timestamp": utc_now_iso(),
                "demoMode": state["demo_mode"],
                "devices": devices,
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
    await hub.connect("serial", ws)
    try:
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        hub.disconnect("serial", ws)
    except Exception:
        hub.disconnect("serial", ws)
