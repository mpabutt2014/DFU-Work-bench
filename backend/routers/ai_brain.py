"""
FastAPI Router for the 100% Local Offline Apple Hardware & Firmware AI Brain
and Automatic Schematic & Boardview Vault/Folder Indexer.

Mount in server.py via:
    from routers.ai_brain import configure_ai_router, router as ai_brain_router
    configure_ai_router(lambda: DATA_DIR, state, device_db, ibridge_log_reader_fn)
    app.include_router(ai_brain_router)
"""

from __future__ import annotations

import inspect
import mimetypes
import platform
import re
import subprocess
from pathlib import Path
from typing import Any, Callable, Literal, Optional
from urllib.parse import unquote

from fastapi import APIRouter, File, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

try:
    from ..core.offline_ai_brain import (
        ENGINE_NAME,
        LOGIC_BOARD_MAP,
        SUPPORTED_SCHEMATIC_EXTENSIONS,
        SchematicLibrary,
        analyze_failed_device_offline,
        detect_local_ollama,
        is_protected_system_folder,
    )
except ImportError:
    from core.offline_ai_brain import (
        ENGINE_NAME,
        LOGIC_BOARD_MAP,
        SUPPORTED_SCHEMATIC_EXTENSIONS,
        SchematicLibrary,
        analyze_failed_device_offline,
        detect_local_ollama,
        is_protected_system_folder,
    )

router = APIRouter(prefix="/api/ai", tags=["Offline AI Brain"])

MAX_SCHEMATIC_UPLOAD_BYTES = 200 * 1024 * 1024  # 200 MB
_SAFE_SCHEMATIC_NAME_RE = re.compile(r"^[A-Za-z0-9 ._()+\[\]-]{1,200}$")

_router_ctx: dict[str, Any] = {
    "data_dir_fn": lambda: Path.cwd(),
    "state_ref": {},
    "device_db_ref": None,
    "ibridge_log_reader_fn": None,
    "library_cache_dir": None,
    "library_instance": None,
}


def configure_ai_router(
    data_dir_fn: Callable[[], Path] | Path | str,
    state_ref: Optional[dict[str, Any]] = None,
    device_db_ref: Any = None,
    ibridge_log_reader_fn: Optional[Callable[..., Any]] = None,
) -> None:
    """Wire server.py state, data_dir resolver, device_db, and optional iBridge log reader."""
    if callable(data_dir_fn):
        _router_ctx["data_dir_fn"] = data_dir_fn
    else:
        fixed_path = Path(data_dir_fn)
        _router_ctx["data_dir_fn"] = lambda: fixed_path
    _router_ctx["state_ref"] = state_ref if state_ref is not None else {}
    _router_ctx["device_db_ref"] = device_db_ref
    _router_ctx["ibridge_log_reader_fn"] = ibridge_log_reader_fn
    _router_ctx["library_cache_dir"] = None
    _router_ctx["library_instance"] = None


def _get_data_dir() -> Path:
    fn = _router_ctx["data_dir_fn"]
    return Path(fn()).expanduser().resolve()


def _get_library() -> SchematicLibrary:
    data_dir = _get_data_dir()
    cached_dir = _router_ctx.get("library_cache_dir")
    cached_lib = _router_ctx.get("library_instance")
    if cached_lib is not None and cached_dir == data_dir:
        return cached_lib
    lib = SchematicLibrary(data_dir)
    _router_ctx["library_cache_dir"] = data_dir
    _router_ctx["library_instance"] = lib
    return lib


def _validate_safe_schematic_filename(raw_name: str) -> str:
    """Strictly validate a schematic filename and reject any path-traversal attempts."""
    if not raw_name:
        raise HTTPException(status_code=400, detail="Filename is required.")
    decoded = unquote(raw_name)
    for candidate in (raw_name, decoded):
        if (
            "/" in candidate
            or "\\" in candidate
            or "\x00" in candidate
            or ".." in candidate
            or candidate.startswith(".")
        ):
            raise HTTPException(status_code=400, detail="Invalid filename: path traversal is not allowed.")
    clean = decoded.strip()
    if not clean or not _SAFE_SCHEMATIC_NAME_RE.match(clean):
        raise HTTPException(status_code=400, detail="Invalid schematic filename characters.")
    ext = Path(clean).suffix.lower()
    if ext not in SUPPORTED_SCHEMATIC_EXTENSIONS:
        allowed = ", ".join(sorted(SUPPORTED_SCHEMATIC_EXTENSIONS))
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported schematic file extension '{ext or '(none)'}'. Supported: {allowed}",
        )
    return clean


def _canonical_ecid_key(raw_ecid: Optional[str]) -> str:
    s = (raw_ecid or "").strip().lower()
    if s.startswith("0x"):
        s = s[2:]
    return s.lstrip("0")


async def _maybe_await(val: Any) -> Any:
    if inspect.isawaitable(val):
        return await val
    return val


# ------------------------------------------------------------------------------
# Request Models
# ------------------------------------------------------------------------------
class SchematicFolderRequest(BaseModel):
    action: Literal["add", "remove", "reindex"] = "add"
    path: Optional[str] = None


class ActiveSchematicRequest(BaseModel):
    filename: Optional[str] = None


class AnalyzeDeviceRequest(BaseModel):
    ecid: Optional[str] = None
    logText: Optional[str] = None
    panicText: Optional[str] = None
    ibridgeLogText: Optional[str] = None
    productType: Optional[str] = None
    boardConfig: Optional[str] = None
    chipId: Optional[str] = None
    boardId: Optional[str] = None
    modelName: Optional[str] = None
    checkpoints: Optional[list[Any]] = Field(default=None)
    usbPdMetrics: Optional[dict[str, Any]] = Field(default=None)
    useLocalOllama: bool = False
    selectedSchematic: Optional[str] = None
    strictSchematicOnly: bool = True


# ------------------------------------------------------------------------------
# Endpoints
# ------------------------------------------------------------------------------
@router.get("/status")
async def get_ai_status() -> dict[str, Any]:
    lib = _get_library()
    indexed = lib.refresh_index()
    folders = lib.get_configured_folders()
    ollama = detect_local_ollama(timeout=0.25)
    return {
        "ready": True,
        "offlineOnly": True,
        "engine": ENGINE_NAME,
        "indexedSchematics": len(indexed),
        "totalSchematics": len(indexed),
        "configuredFolders": folders,
        "folders": folders,
        "vaultDir": str(lib.vault_dir),
        "supportedBoardsCount": len(LOGIC_BOARD_MAP),
        "supportedBoardCount": len(LOGIC_BOARD_MAP),
        "supportedExtensions": sorted(SUPPORTED_SCHEMATIC_EXTENSIONS),
        "activeSchematic": lib.get_active_schematic(),
        "vaultStorageMode": "application_support_persistent",
        "localOllama": ollama,
        "localOllamaAvailable": bool(ollama.get("available")),
    }


@router.get("/boards")
async def get_supported_boards(q: Optional[str] = Query(default=None, max_length=120)) -> dict[str, Any]:
    items = list(LOGIC_BOARD_MAP.values())
    if q and q.strip():
        needle = q.strip().lower()
        filtered: list[dict[str, Any]] = []
        for b in items:
            haystack = " ".join(
                [
                    b["boardConfig"],
                    b["productType"],
                    b["modelName"],
                    b["codename"],
                    b["chipId"],
                    b["boardId"],
                    *b["boardNumbers"],
                    *b["modelNumbers"],
                ]
            ).lower()
            if needle in haystack:
                filtered.append(b)
        items = filtered
    return {
        "count": len(items),
        "boards": items,
    }


@router.get("/schematics")
async def list_schematics() -> dict[str, Any]:
    lib = _get_library()
    items = lib.list_schematics()
    return {
        "count": len(items),
        "vaultDir": str(lib.vault_dir),
        "folders": lib.get_configured_folders(),
        "schematics": items,
    }


@router.post("/schematics/upload")
async def upload_schematic(file: UploadFile = File(...)) -> dict[str, Any]:
    raw_name = file.filename or ""
    clean_name = _validate_safe_schematic_filename(raw_name)
    lib = _get_library()

    dest = (lib.vault_dir / clean_name).resolve()
    try:
        dest.relative_to(lib.vault_dir.resolve())
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid destination path.")

    content = await file.read(MAX_SCHEMATIC_UPLOAD_BYTES + 1)
    if len(content) > MAX_SCHEMATIC_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Uploaded schematic exceeds 200 MB limit.")
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded schematic file is empty.")

    dest.write_bytes(content)
    all_entries = lib.refresh_index(force=False)
    indexed_entry = next((e for e in all_entries if e["path"] == str(dest)), None)
    summary = (
        {
            "filename": indexed_entry["filename"],
            "path": indexed_entry["path"],
            "source": indexed_entry["source"],
            "format": indexed_entry["format"],
            "sizeBytes": indexed_entry["sizeBytes"],
            "pageCount": indexed_entry["pageCount"],
            "boardNumbers": indexed_entry["boardNumbers"],
            "modelNumbers": indexed_entry["modelNumbers"],
            "codenames": indexed_entry["codenames"],
            "netCount": indexed_entry["netCount"],
            "componentCount": indexed_entry["componentCount"],
            "indexedAt": indexed_entry["indexedAt"],
        }
        if indexed_entry
        else {"filename": clean_name, "path": str(dest)}
    )
    return {
        "ok": True,
        "schematic": summary,
        "indexedCount": len(all_entries),
    }


@router.get("/schematics/folders")
async def get_schematic_folders() -> dict[str, Any]:
    lib = _get_library()
    entries = lib.refresh_index()
    folders_out: list[dict[str, Any]] = []
    for fpath in lib.get_configured_folders():
        p = Path(fpath)
        file_count = sum(1 for e in entries if e["source"] == "folder" and e["path"].startswith(str(p.resolve()) + "/"))
        folders_out.append(
            {
                "path": fpath,
                "exists": p.is_dir(),
                "fileCount": file_count,
            }
        )
    return {
        "vaultDir": str(lib.vault_dir),
        "folders": folders_out,
        "totalIndexed": len(entries),
    }


@router.post("/schematics/folders")
async def manage_schematic_folders(req: SchematicFolderRequest) -> dict[str, Any]:
    lib = _get_library()
    if req.action == "reindex":
        entries = lib.refresh_index(force=True)
        return {
            "ok": True,
            "action": "reindex",
            "folders": lib.get_configured_folders(),
            "totalIndexed": len(entries),
        }

    raw_path = (req.path or "").strip()
    if not raw_path:
        raise HTTPException(status_code=400, detail="Folder path is required.")

    if req.action == "add":
        if is_protected_system_folder(raw_path):
            raise HTTPException(
                status_code=400,
                detail=f"Protected system directory cannot be added: {raw_path}",
            )
        try:
            folders = lib.add_folder(raw_path)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        entries = lib.refresh_index()
        return {
            "ok": True,
            "action": "add",
            "folders": folders,
            "totalIndexed": len(entries),
        }

    # action == "remove"
    folders = lib.remove_folder(raw_path)
    entries = lib.refresh_index()
    return {
        "ok": True,
        "action": "remove",
        "folders": folders,
        "totalIndexed": len(entries),
    }


@router.post("/schematics/active")
async def set_active_schematic(req: ActiveSchematicRequest) -> dict[str, Any]:
    lib = _get_library()
    if req.filename is None or not req.filename.strip():
        lib.set_active_schematic(None)
        return {"ok": True, "activeSchematic": None, "details": None}
    clean_name = _validate_safe_schematic_filename(req.filename)
    try:
        saved = lib.set_active_schematic(clean_name)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    details = lib.get_schematic_details(clean_name)
    return {
        "ok": True,
        "activeSchematic": saved,
        "details": details,
    }


@router.get("/schematics/preview/{filename:path}")
async def preview_schematic(filename: str) -> dict[str, Any]:
    clean_name = _validate_safe_schematic_filename(filename)
    lib = _get_library()
    details = lib.get_schematic_details(clean_name)
    if details is None:
        raise HTTPException(status_code=404, detail=f"Schematic '{clean_name}' not found.")
    return details


@router.get("/schematics/search")
async def search_schematic_nets(
    filename: str = Query(..., min_length=1, max_length=240),
    q: str = Query(..., min_length=1, max_length=120),
    limit: int = Query(default=20, ge=1, le=50),
) -> dict[str, Any]:
    clean_name = _validate_safe_schematic_filename(filename)
    lib = _get_library()
    try:
        return lib.search_schematic(clean_name, q, limit=limit)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/schematics/reveal")
async def reveal_schematic_vault() -> dict[str, Any]:
    """Open the persistent Application Support schematic vault folder in macOS Finder."""
    lib = _get_library()
    lib.vault_dir.mkdir(parents=True, exist_ok=True)
    opened = False
    if platform.system() == "Darwin" and not (_router_ctx.get("state_ref") or {}).get("demo_mode"):
        try:
            subprocess.Popen(["/usr/bin/open", str(lib.vault_dir)])
            opened = True
        except Exception:
            opened = False
    return {
        "ok": True,
        "vaultDir": str(lib.vault_dir),
        "openedInFinder": opened,
    }


@router.get("/schematics/file/{filename:path}")
async def serve_schematic_file(filename: str) -> FileResponse:
    clean_name = _validate_safe_schematic_filename(filename)
    lib = _get_library()
    target = lib.resolve_file_path(clean_name)
    if target is None or not target.is_file():
        raise HTTPException(status_code=404, detail=f"Schematic file not found: {clean_name}")

    ext = target.suffix.lower()
    if ext == ".pdf":
        media_type = "application/pdf"
    elif ext == ".json":
        media_type = "application/json"
    else:
        guessed, _ = mimetypes.guess_type(target.name)
        media_type = guessed or "text/plain; charset=utf-8"

    return FileResponse(
        path=str(target),
        media_type=media_type,
        headers={"Content-Disposition": f'inline; filename="{clean_name}"'},
    )


@router.delete("/schematics/{filename:path}")
async def delete_schematic(filename: str) -> dict[str, Any]:
    clean_name = _validate_safe_schematic_filename(filename)
    lib = _get_library()
    target = (lib.vault_dir / clean_name).resolve()
    try:
        target.relative_to(lib.vault_dir.resolve())
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid filename.")
    if not target.is_file():
        raise HTTPException(status_code=404, detail=f"Schematic '{clean_name}' not found in vault.")
    target.unlink()
    entries = lib.refresh_index()
    return {
        "ok": True,
        "deleted": clean_name,
        "indexedCount": len(entries),
    }


@router.post("/analyze")
async def analyze_device(req: AnalyzeDeviceRequest) -> dict[str, Any]:
    lib = _get_library()
    state_ref = _router_ctx.get("state_ref") or {}
    device_db_ref = _router_ctx.get("device_db_ref")
    ibridge_reader = _router_ctx.get("ibridge_log_reader_fn")

    device_info: dict[str, Any] = {}
    pulled_log_chunks: list[str] = []
    pulled_ibridge_text = ""
    pulled_checkpoints: list[Any] = list(req.checkpoints or [])

    if req.ecid and req.ecid.strip():
        want_key = _canonical_ecid_key(req.ecid)
        device_info["ecid"] = req.ecid.strip()

        # 1. Check live devices in server state
        live_list = list(state_ref.get("devices") or [])
        if state_ref.get("demo_mode"):
            live_list.extend(state_ref.get("demo_devices") or [])
        for dev in live_list:
            if isinstance(dev, dict) and _canonical_ecid_key(dev.get("ecid")) == want_key:
                for k in ("ecid", "productType", "boardConfig", "chipId", "boardId", "modelName", "mode", "architecture"):
                    if dev.get(k):
                        device_info[k] = dev[k]
                break

        # 2. Check persistent DeviceDatabase record & latest session log
        if device_db_ref is not None:
            try:
                rec = await _maybe_await(device_db_ref.get_record(req.ecid))
                if isinstance(rec, dict):
                    for k in ("ecid", "productType", "boardConfig", "chipId", "boardId", "modelName"):
                        if rec.get(k) and not device_info.get(k):
                            device_info[k] = rec[k]
            except Exception:
                pass

            try:
                sess = await _maybe_await(device_db_ref.read_session_log(req.ecid))
                if isinstance(sess, dict) and sess.get("content"):
                    pulled_log_chunks.append(str(sess["content"]))
            except Exception:
                pass

        # 3. Auto-pull active job log lines if matching ECID
        active_job = state_ref.get("active_job")
        if isinstance(active_job, dict) and _canonical_ecid_key(active_job.get("ecid")) == want_key:
            if active_job.get("error"):
                pulled_log_chunks.append(str(active_job["error"]))
            if isinstance(active_job.get("checkpoints"), list):
                pulled_checkpoints.extend(active_job["checkpoints"])

        # 4. Auto-pull iBridgeUpdater log if reader configured
        if ibridge_reader is not None and not req.ibridgeLogText:
            try:
                res = await _maybe_await(ibridge_reader())
                if isinstance(res, str) and res.strip():
                    pulled_ibridge_text = res
            except Exception:
                pass

    # Explicit request overrides always take precedence over auto-pulled fields
    for field_name in ("productType", "boardConfig", "chipId", "boardId", "modelName"):
        val = getattr(req, field_name)
        if val is not None and str(val).strip():
            device_info[field_name] = str(val).strip()

    combined_log = "\n".join(p for p in (req.logText or "", *pulled_log_chunks) if p and p.strip())
    final_ibridge = req.ibridgeLogText if req.ibridgeLogText is not None else pulled_ibridge_text

    selected_sch: Optional[str] = None
    if req.selectedSchematic and req.selectedSchematic.strip():
        selected_sch = _validate_safe_schematic_filename(req.selectedSchematic)

    return analyze_failed_device_offline(
        log_text=combined_log,
        device=device_info,
        checkpoints=pulled_checkpoints or None,
        ibridge_log_text=final_ibridge,
        usb_pd_metrics=req.usbPdMetrics,
        panic_text=req.panicText or "",
        data_dir=_get_data_dir(),
        enable_local_ollama=bool(req.useLocalOllama),
        schematic_library=lib,
        selected_schematic=selected_sch,
        strict_schematic_only=bool(req.strictSchematicOnly),
    )
