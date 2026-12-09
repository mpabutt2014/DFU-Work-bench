from __future__ import annotations

import asyncio
import importlib
import io
import os
import plistlib
import sys
import zipfile
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def server_mod(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Import/reload backend.server pointed at an isolated temporary APPLEDFU_DATA_DIR."""
    monkeypatch.setenv("APPLEDFU_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("APPLEDFU_AUTH_TOKEN", raising=False)
    monkeypatch.delenv("APPLEDFU_ALLOW_CUSTOM_UPDATE_REPO", raising=False)

    repo_root = str(Path(__file__).resolve().parents[2])
    if repo_root not in sys.path:
        sys.path.insert(0, repo_root)

    import backend.server as srv

    srv = importlib.reload(srv)
    # Keep tests deterministic and isolated from live USB hardware & host Spotlight scans
    async def _noop_async() -> None:
        return None

    monkeypatch.setattr(srv, "auto_pull_on_startup", _noop_async)
    monkeypatch.setattr(srv, "telemetry_poller_loop", _noop_async)
    srv.state["demo_mode"] = True
    srv.state["devices"] = []
    srv.state["active_job"] = None
    srv.state["active_proc"] = None
    srv.state["active_job_task"] = None
    srv.state["serial_active"] = False
    return srv


@pytest.fixture()
def client(server_mod):
    with TestClient(server_mod.app) as c:
        yield c


def _make_valid_ipsw(path: Path, product_type: str = "MacBookAir10,1", version: str = "15.2", build_id: str = "24C101") -> Path:
    manifest = plistlib.dumps(
        {
            "ProductVersion": version,
            "ProductBuildVersion": build_id,
            "SupportedProductTypes": [product_type],
        }
    )
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("BuildManifest.plist", manifest)
    return path


# ------------------------------------------------------------------------------
# 1. Hardware Classification & pull_device_info Regression Tests
# ------------------------------------------------------------------------------
def test_classify_apple_device_hardware_variants(server_mod):
    t2 = server_mod.classify_apple_device_hardware("0x8012", "Unknown", "")
    assert t2["architecture"] == "ibridge_t2"
    assert t2["requiredFirmwareKind"] == "ibridge"

    m3 = server_mod.classify_apple_device_hardware("0x8122", "Unknown", "")
    assert m3["architecture"] == "apple_silicon"
    assert m3["chipFamily"] == "Apple M3"
    assert m3["requiredFirmwareKind"] == "universal_mac"

    m4 = server_mod.classify_apple_device_hardware("0x8132", "Unknown", "")
    assert m4["architecture"] == "apple_silicon"
    assert m4["chipFamily"] == "Apple M4"
    assert m4["requiredFirmwareKind"] == "universal_mac"

    ios = server_mod.classify_apple_device_hardware("", "iPhone16,2", "")
    assert ios["architecture"] == "ios"
    assert ios["requiredFirmwareKind"] == "ios"
    assert ios["fallbackApiIdentifier"] == "iPhone16,2"


def test_pull_device_info_classify_arg_order_and_unknown_default(server_mod, client, monkeypatch):
    # Test regression: pull_device_info must pass (chipId, productType, modelName)
    # and default mode to "Unknown" when no device is detected.
    server_mod.state["demo_mode"] = False
    server_mod.state["devices"] = []
    monkeypatch.setattr(server_mod, "resolve_tool_binary", lambda _name: None)
    monkeypatch.setattr(server_mod, "detect_serial_ports", lambda: [])
    monkeypatch.setattr(server_mod, "IS_MACOS", False)

    resp = client.post("/api/device/pull-info", json={"probes": {"dfu_recovery": True, "normal_usb": False, "serial_uart": False, "ecid_cache": False}})
    assert resp.status_code == 200
    body = resp.json()
    assert body["detected"] is False
    assert body["mode"] == "Unknown"

    # Now verify correct classification when irecovery returns CPID=0x8012 (T2) with empty ProductType
    async def fake_run_cmd(args, timeout=10.0):
        if "-q" in args:
            return (
                0,
                "ECID: 0x001C88407F2A0918\nCPID: 0x8012\nBDID: 0x08\nMODE: DFU\n",
                "",
            )
        return 127, "", ""

    monkeypatch.setattr(server_mod, "resolve_tool_binary", lambda name: "/usr/local/bin/irecovery" if name == "irecovery" else None)
    monkeypatch.setattr(server_mod, "run_cmd", fake_run_cmd)

    resp2 = client.post("/api/device/pull-info", json={"probes": {"dfu_recovery": True, "normal_usb": False, "serial_uart": False, "ecid_cache": False}})
    assert resp2.status_code == 200
    body2 = resp2.json()
    assert body2["detected"] is True
    assert body2["architecture"] == "ibridge_t2"
    assert body2["requiredFirmwareKind"] == "ibridge"
    assert body2["mode"] == "DFU"


def test_pull_device_info_passive_serial_does_not_tx_by_default(server_mod, client, monkeypatch):
    server_mod.state["demo_mode"] = False
    server_mod.state["devices"] = []
    monkeypatch.setattr(server_mod, "IS_MACOS", False)
    monkeypatch.setattr(server_mod, "resolve_tool_binary", lambda _name: None)
    monkeypatch.setattr(server_mod, "detect_serial_ports", lambda: ["/dev/cu.debug-console"])

    writes: list[bytes] = []

    class DummySerial:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def reset_input_buffer(self):
            pass

        def write(self, data: bytes):
            writes.append(data)
            return len(data)

        def flush(self):
            pass

        def readline(self):
            return b""

    class DummySerialModule:
        Serial = DummySerial

    monkeypatch.setattr(server_mod, "serial", DummySerialModule)

    # Default allowActiveSerialTx=False -> ZERO writes
    resp = client.post("/api/device/pull-info", json={"probes": {"dfu_recovery": False, "normal_usb": False, "serial_uart": True, "ecid_cache": False}})
    assert resp.status_code == 200
    assert writes == []

    # Explicit allowActiveSerialTx=True on verified debug-console -> transmits printenv/syscfg
    resp2 = client.post(
        "/api/device/pull-info",
        json={
            "allowActiveSerialTx": True,
            "probes": {"dfu_recovery": False, "normal_usb": False, "serial_uart": True, "ecid_cache": False},
        },
    )
    assert resp2.status_code == 200
    assert any(b"printenv" in w for w in writes)


# ------------------------------------------------------------------------------
# 2. DFU Error Diagnostics & False-Positive Regression Tests
# ------------------------------------------------------------------------------
def test_diagnose_dfu_failure_no_false_positives_on_percentages_and_timestamps(server_mod):
    benign = "Restoring 9% ... 14% ... 21% ... 53% ... 75% ... 100% 14:21:53"
    assert server_mod.diagnose_dfu_failure(benign) is None

    # Even with a failure word, percentages & timestamps must NOT false-match short codes
    benign_with_ts = "2026-10-14 14:21:53 Progress 9% complete, 75% verified"
    assert server_mod.diagnose_dfu_failure(benign_with_ts) is None


@pytest.mark.parametrize(
    "line,expected_code",
    [
        ("AMRestoreErrorDomain error 4047 - failed to restore device", "4047"),
        ("cfgutil: Restore failed with error 4010", "4010"),
        ("AMRestoreErrorDomain error 78: BridgeOS update failed", "78"),
        ("Restore failed: error 4013", "4013"),
        ("AMRestoreErrorDomain error 9 (USB bulk timeout)", "9"),
        ("macOS displayed 'Allow accessory to connect' and blocked USB", "USB_ACCESSORY_BLOCKED"),
        ("cfgutil: error: no devices matching ECID 0x1234", "CFGUTIL_NO_DEVICE"),
    ],
)
def test_diagnose_dfu_failure_accurate_matches_and_root_cause(server_mod, line: str, expected_code: str):
    diag = server_mod.diagnose_dfu_failure(line)
    assert diag is not None
    assert diag["code"] == expected_code
    assert diag["likelyCause"]
    assert diag["rootCause"] == diag["likelyCause"]
    assert diag["matchedLine"] == line.strip()


def test_every_dfu_kb_entry_has_both_likely_and_root_cause(server_mod):
    for code, entry in server_mod.DFU_ERROR_KB.items():
        assert entry.get("likelyCause"), f"Missing likelyCause on {code}"
        assert entry.get("rootCause") == entry.get("likelyCause"), f"Missing/mismatched rootCause on {code}"


# ------------------------------------------------------------------------------
# 3. build_restore_command Helper Tests (cfgutil vs idevicerestore -i / --erase)
# ------------------------------------------------------------------------------
def test_build_restore_command_cfgutil(server_mod):
    ecid = "0x000F9210A47B1104"
    cmd, tool, warn = server_mod.build_restore_command(
        mode="revive",
        canonical_ecid=ecid,
        ipsw_path=Path("/tmp/test.ipsw"),
        cfgutil_bin="/Applications/Apple Configurator.app/Contents/MacOS/cfgutil",
        idevicerestore_bin="/opt/homebrew/bin/idevicerestore",
    )
    assert tool == "cfgutil"
    assert warn is None
    assert cmd == ["/Applications/Apple Configurator.app/Contents/MacOS/cfgutil", "-v", "-e", ecid, "revive", "-I", "/tmp/test.ipsw"]


def test_build_restore_command_idevicerestore_revive_never_uses_e_or_erase(server_mod):
    ecid = "0x000F9210A47B1104"
    dec_ecid = server_mod.ecid_to_decimal(ecid)
    cmd, tool, warn = server_mod.build_restore_command(
        mode="revive",
        canonical_ecid=ecid,
        ipsw_path=Path("/tmp/test.ipsw"),
        cfgutil_bin=None,
        idevicerestore_bin="/opt/homebrew/bin/idevicerestore",
    )
    assert tool == "idevicerestore"
    assert "-i" in cmd
    assert cmd[cmd.index("-i") + 1] == dec_ecid
    assert "-e" not in cmd
    assert "--erase" not in cmd
    assert warn is not None and "cfgutil" in warn.lower()


def test_build_restore_command_idevicerestore_restore_uses_i_and_erase(server_mod):
    ecid = "0x000F9210A47B1104"
    dec_ecid = server_mod.ecid_to_decimal(ecid)
    cmd, tool, warn = server_mod.build_restore_command(
        mode="restore",
        canonical_ecid=ecid,
        ipsw_path=Path("/tmp/test.ipsw"),
        cfgutil_bin=None,
        idevicerestore_bin="/opt/homebrew/bin/idevicerestore",
    )
    assert tool == "idevicerestore"
    assert "-i" in cmd
    assert cmd[cmd.index("-i") + 1] == dec_ecid
    assert "-e" not in cmd
    assert "--erase" in cmd
    assert warn is None


# ------------------------------------------------------------------------------
# 4. Panic Analyzer Endpoint Tests
# ------------------------------------------------------------------------------
def test_panic_analyze_ans2_nand(client):
    text = 'panic(cpu 2 caller 0xfffffe0018a4c910): "ANS2 NAND controller timeout waiting for FTL commit" t8122'
    resp = client.post("/api/diagnostics/panic-analyze", json={"text": text})
    assert resp.status_code == 200
    data = resp.json()
    assert data["matched"] is True
    assert data["soc"] == "Apple M3 (t8122)"
    assert any(f["id"] == "ans2_nand" for f in data["findings"])


def test_panic_analyze_sep_panic(client):
    text = "AppleSEPOS: SEP Panic detected in tz0 keybag init on t8103"
    resp = client.post("/api/diagnostics/panic-analyze", json={"text": text})
    assert resp.status_code == 200
    data = resp.json()
    assert data["matched"] is True
    assert data["soc"] == "Apple M1 (t8103)"
    assert any(f["id"] == "sep_panic" for f in data["findings"])


def test_panic_analyze_i2c_sensor_reboot_loop(client):
    text = "userspace watchdog timeout: no successful checkins from thermalmonitord in 180 seconds; missing sensor(s): TG0B prs0"
    resp = client.post("/api/diagnostics/panic-analyze", json={"text": text})
    assert resp.status_code == 200
    data = resp.json()
    assert data["matched"] is True
    assert any(f["id"] == "i2c_smc_sensor_loop" for f in data["findings"])


def test_panic_analyze_clean_non_panic_text(client):
    text = "Booting macOS normally. All subsystems initialized cleanly with 0 warnings."
    resp = client.post("/api/diagnostics/panic-analyze", json={"text": text})
    assert resp.status_code == 200
    data = resp.json()
    assert data["matched"] is False
    assert data["findings"] == []


# ------------------------------------------------------------------------------
# 5. Preflight, IPSW Pinning, Dangling Symlinks, Purge & Diagnostics Bundle
# ------------------------------------------------------------------------------
def test_preflight_endpoint(client):
    resp = client.get("/api/device/preflight")
    assert resp.status_code == 200
    data = resp.json()
    assert "ready" in data
    assert "freeDiskBytes" in data and data["freeDiskBytes"] > 0
    assert "freeDiskGb" in data
    assert isinstance(data["checks"], list) and len(data["checks"]) >= 5
    ids = {c["id"] for c in data["checks"]}
    assert {"target_mode", "usb_link", "disk_space", "ipsw_ready", "restore_tools"}.issubset(ids)


def test_ipsw_pin_and_purge_protection_and_exact_identifier_match(server_mod, client):
    ipsw_dir = server_mod.IPSW_CACHE_DIR
    f_iphone1 = _make_valid_ipsw(ipsw_dir / "iPhone16,1_18.0_22A3354_Restore.ipsw", "iPhone16,1", "18.0", "22A3354")
    f_iphone2_old = _make_valid_ipsw(ipsw_dir / "iPhone16,2_18.0_22A3354_Restore.ipsw", "iPhone16,2", "18.0", "22A3354")
    f_iphone2_new = _make_valid_ipsw(ipsw_dir / "iPhone16,2_18.1_22B83_Restore.ipsw", "iPhone16,2", "18.1", "22B83")
    f_mac_pinned = _make_valid_ipsw(ipsw_dir / "UniversalMac_15.0_24A335_Restore.ipsw", "MacBookAir10,1", "15.0", "24A335")
    f_mac_new = _make_valid_ipsw(ipsw_dir / "UniversalMac_15.2_24C101_Restore.ipsw", "MacBookAir10,1", "15.2", "24C101")

    # Pin UniversalMac_15.0 via POST /api/ipsw/pin
    pin_resp = client.post("/api/ipsw/pin", json={"filename": f_mac_pinned.name, "pinned": True})
    assert pin_resp.status_code == 200
    assert f_mac_pinned.name in pin_resp.json()["pinnedFiles"]

    # Cache list reports pinned=True
    cached = server_mod.load_ipsw_cache_list(force=True)
    pinned_entry = next(e for e in cached if e["filename"] == f_mac_pinned.name)
    assert pinned_entry["pinned"] is True

    # Purging old iPhone16,2 builds MUST remove iPhone16,2_18.0 but MUST NOT remove iPhone16,1_18.0
    removed_ios = server_mod.purge_old_ipsw_builds(f_iphone2_new, "iPhone16,2", "ios")
    assert f_iphone2_old.name in removed_ios
    assert f_iphone1.exists()
    assert f_iphone2_new.exists()

    # Purging old UniversalMac builds MUST NOT remove pinned UniversalMac_15.0
    removed_mac = server_mod.purge_old_ipsw_builds(f_mac_new, "UniversalMac", "universal_mac")
    assert f_mac_pinned.name not in removed_mac
    assert f_mac_pinned.exists()


def test_dangling_symlink_deletion_in_ipsw_cache(server_mod, client):
    broken_link = server_mod.IPSW_CACHE_DIR / "UniversalMac_14.5_23F79_Restore.ipsw"
    broken_link.symlink_to(server_mod.DATA_DIR / "nonexistent_external_drive_file.ipsw")
    assert broken_link.is_symlink() and not broken_link.exists()

    resp = client.delete(f"/api/ipsw/{broken_link.name}")
    assert resp.status_code == 200
    assert resp.json()["deleted"] == broken_link.name
    assert not broken_link.is_symlink()


def test_device_diagnostics_bundle_zip(server_mod, client):
    ecid = "0x000F9210A47B1104"
    # Update notes & add a history entry so session log exists
    r1 = client.put(f"/api/device-db/{ecid}", json={"repairNotes": "Replaced CD3217 U3100; 20V restored."})
    assert r1.status_code == 200
    r2 = client.post(
        f"/api/device-db/{ecid}/history",
        json={"action": "revive", "status": "success", "summary": "Revive completed cleanly"},
    )
    assert r2.status_code == 200

    resp = client.get(f"/api/devices/{ecid}/bundle")
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "application/zip"
    assert "ECID_000F9210A47B1104_diagnostics_bundle.zip" in resp.headers.get("content-disposition", "")

    with zipfile.ZipFile(io.BytesIO(resp.content), "r") as zf:
        names = set(zf.namelist())
        assert "device_spec.json" in names
        assert "repair_notes.txt" in names
        assert "history.json" in names
        assert "Replaced CD3217 U3100" in zf.read("repair_notes.txt").decode("utf-8")
        assert any(n.startswith("logs/ECID_000F9210A47B1104") and n.endswith(".log") for n in names)


def test_backend_log_endpoint(server_mod, client):
    server_mod.logger.info("pytest backend-log verification marker")
    resp = client.get("/api/diagnostics/backend-log?lines=50")
    assert resp.status_code == 200
    data = resp.json()
    assert "lines" in data and isinstance(data["lines"], list)
    assert any("pytest backend-log verification marker" in ln for ln in data["lines"])


# ------------------------------------------------------------------------------
# 6. Security Hardening Tests (Auth Token, WS Origin, customFolders, DMG URL)
# ------------------------------------------------------------------------------
def test_optional_auth_token_enforcement(server_mod, client, monkeypatch):
    secret = "test-workbench-secret-token-999"
    monkeypatch.setenv("APPLEDFU_AUTH_TOKEN", secret)

    # /api/health remains open
    assert client.get("/api/health").status_code == 200

    # Protected /api/* returns 401 without token
    assert client.get("/api/devices").status_code == 401
    assert client.get("/api/devices", headers={"X-Workbench-Token": "wrong"}).status_code == 401

    # Accepted via X-Workbench-Token, Authorization Bearer, or ?token=
    assert client.get("/api/devices", headers={"X-Workbench-Token": secret}).status_code == 200
    assert client.get("/api/devices", headers={"Authorization": f"Bearer {secret}"}).status_code == 200
    assert client.get(f"/api/devices?token={secret}").status_code == 200

    # WebSocket rejected without token
    with pytest.raises(Exception):
        with client.websocket_connect("/ws/telemetry"):
            pass

    # WebSocket rejected with disallowed Origin even with valid token
    with pytest.raises(Exception):
        with client.websocket_connect(f"/ws/telemetry?token={secret}", headers={"Origin": "https://evil.example.com"}):
            pass

    # WebSocket succeeds with valid token and allowed Origin, and includes firmwareAuto
    with client.websocket_connect(f"/ws/telemetry?token={secret}", headers={"Origin": "http://127.0.0.1:5173"}) as ws:
        snap = ws.receive_json()
        assert snap["type"] == "telemetry_snapshot"
        assert "firmwareAuto" in snap


def test_resolve_bind_host_refuses_non_loopback_without_token(server_mod):
    assert server_mod.resolve_bind_host("0.0.0.0", "") == "127.0.0.1"
    assert server_mod.resolve_bind_host("0.0.0.0", "my-secret") == "0.0.0.0"
    assert server_mod.resolve_bind_host("127.0.0.1", "") == "127.0.0.1"


def test_custom_folders_blocks_protected_system_paths(client):
    for bad in ("/", "/etc", "/private", "/System", "/usr", "/bin", "/sbin", "/var", "/etc/ssh"):
        resp = client.post("/api/settings", json={"customFolders": [bad]})
        assert resp.status_code == 400, f"Expected 400 for protected path {bad}"


def test_download_dmg_blocks_unapproved_github_repo(client):
    resp = client.post(
        "/api/updates/download-dmg",
        json={"url": "https://github.com/attacker/evil-repo/releases/download/v1.0/fake.dmg", "openInstaller": False},
    )
    assert resp.status_code == 400


# ------------------------------------------------------------------------------
# 7. Upload Verification, Monotonic totalAttempts, tail_bytes, Concurrency Guards
# ------------------------------------------------------------------------------
def test_upload_corrupt_ipsw_not_marked_verified(client):
    resp = client.post(
        "/api/ipsw/upload",
        files={"file": ("CorruptTest_1.0_1A1_Restore.ipsw", b"not-a-valid-zip-archive", "application/octet-stream")},
    )
    assert resp.status_code == 200
    entry = resp.json()["entry"]
    assert entry["verified"] is False
    assert entry["sha256"]


def test_monotonic_total_attempts_and_tail_bytes(server_mod, client):
    ecid = "0x000F9210A47B1104"
    # Seed 200 historical entries so history hits the 200-item trim cap
    async def _seed():
        rec = await server_mod.device_db.upsert_seen_device(ecid=ecid, product_type="MacBookAir10,1")
        assert rec["ecid"] == ecid
        async with server_mod.device_db._lock:
            server_mod.device_db._data[ecid]["history"] = [{"id": str(i)} for i in range(200)]
            server_mod.device_db._data[ecid]["totalAttempts"] = 200
        a1 = await server_mod.device_db.start_attempt_log(ecid, "revive", "job1", "cfgutil")
        a2 = await server_mod.device_db.start_attempt_log(ecid, "revive", "job2", "cfgutil")
        return a1["attemptNumber"], a2["attemptNumber"]

    n1, n2 = asyncio.run(_seed())
    assert n1 == 201
    assert n2 == 202

    # Test tail_bytes pagination on GET /api/device-db/{ecid}/log
    log_file = server_mod.ECID_SESSIONS_DIR / f"ECID_{server_mod.ecid_slug(ecid)}_big.log"
    payload = ("A" * 500) + "TAIL_MARKER_END"
    log_file.write_text(payload, encoding="utf-8")

    r_tail = client.get(f"/api/device-db/{ecid}/log", params={"filename": log_file.name, "tail_bytes": 64})
    assert r_tail.status_code == 200
    d_tail = r_tail.json()
    assert d_tail["truncated"] is True
    assert d_tail["returnedBytes"] == 64
    assert "TAIL_MARKER_END" in d_tail["content"]

    r_full = client.get(f"/api/device-db/{ecid}/log", params={"filename": log_file.name, "tail_bytes": 0})
    assert r_full.status_code == 200
    assert r_full.json()["truncated"] is False
    assert len(r_full.json()["content"]) == len(payload)


def test_dfu_restart_recovery_blocked_while_restore_running(server_mod, client):
    server_mod.state["active_job"] = {
        "jobId": "revive-busy",
        "ecid": "0x000F9210A47B1104",
        "mode": "revive",
        "status": "running",
        "stage": "Sending iBEC",
        "progressPercent": 45,
        "logs": [],
    }
    assert client.post("/api/device/enter-dfu", json={}).status_code == 409
    assert client.post("/api/device/restart", json={}).status_code == 409
    assert client.post("/api/device/recovery", json={}).status_code == 409


def test_run_cmd_timeout_kills_process(server_mod):
    rc, _out, err = asyncio.run(server_mod.run_cmd([sys.executable, "-c", "import time; time.sleep(10)"], timeout=0.2))
    assert rc == 124
    assert "timed out" in err.lower()


def test_emit_job_log_sets_stage_key_and_started_at(server_mod):
    server_mod.state["active_job"] = {
        "jobId": "revive-stage-test",
        "ecid": "0x000F9210A47B1104",
        "mode": "revive",
        "stage": "Loading IPSW",
        "stageKey": None,
        "startedAt": server_mod.utc_now_iso(),
        "progressPercent": 5,
        "status": "running",
        "logs": [],
    }
    asyncio.run(server_mod.emit_job_log("revive-stage-test", "Sending iBEC", 42, "Booting iBEC", "running"))
    assert server_mod.state["active_job"]["stageKey"] == "ibec"
    assert server_mod.state["active_job"]["startedAt"]


def test_ipsw_signing_status_from_catalog_cache(server_mod, client):
    ipsw_path = _make_valid_ipsw(
        server_mod.IPSW_CACHE_DIR / "UniversalMac_15.2_24C101_Restore.ipsw",
        product_type="MacBookAir10,1",
        version="15.2",
        build_id="24C101",
    )
    server_mod.state["remote_catalog_cache"]["universal_mac:MacBookAir10,1"] = {
        "ts": 9999999999.0,
        "data": {"identifier": "MacBookAir10,1", "version": "15.2", "buildId": "24C101", "signed": True},
    }
    resp = client.get("/api/ipsw/signing-status", params={"filename": ipsw_path.name})
    assert resp.status_code == 200
    data = resp.json()
    assert data["filename"] == ipsw_path.name
    assert data["buildId"] == "24C101"
    assert data["signed"] is True
    assert data["status"] == "signed"


def test_serial_ports_returns_port_details(client):
    resp = client.get("/api/serial/ports")
    assert resp.status_code == 200
    data = resp.json()
    assert "ports" in data
    assert "portDetails" in data and isinstance(data["portDetails"], list)
    assert len(data["portDetails"]) >= 1
    first = data["portDetails"][0]
    assert {"path", "description", "manufacturer", "vid", "pid", "isAppleDebug"}.issubset(first.keys())


def test_preflight_usb_pd_info_is_string_never_dict(client, server_mod):
    r = client.get("/api/device/preflight")
    assert r.status_code == 200
    data = r.json()
    assert data["usbPdInfo"] is None or isinstance(data["usbPdInfo"], str)
    # Also verify helper formats dict without returning a raw dict
    formatted = server_mod._format_usb_pd_info({"present": True})
    assert isinstance(formatted, str) and "AppleHPM" in formatted
    formatted_full = server_mod._format_usb_pd_info({"present": True, "voltageMv": 20000, "currentMa": 3250, "role": "Source"})
    assert formatted_full == "AppleHPM USB-PD · 20.0V / 3.25A (Source)"


def test_panic_analyze_findings_include_frontend_contract_fields(client):
    r = client.post(
        "/api/diagnostics/panic-analyze",
        json={"text": "panic(cpu 0): AppleANS2NVMeController: NAND write timeout"},
    )
    assert r.status_code == 200
    findings = r.json()["findings"]
    assert len(findings) >= 1
    for f in findings:
        assert isinstance(f["likelyCause"], str) and f["likelyCause"]
        assert isinstance(f["actions"], list) and len(f["actions"]) >= 1
