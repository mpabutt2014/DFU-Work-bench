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
    # Revive: cfgutil 2.21 does NOT accept -I on `revive` ("Unknown option 'I'")
    cmd_rev, tool_rev, warn_rev = server_mod.build_restore_command(
        mode="revive",
        canonical_ecid=ecid,
        ipsw_path=Path("/tmp/test.ipsw"),
        cfgutil_bin="/Applications/Apple Configurator.app/Contents/MacOS/cfgutil",
        idevicerestore_bin="/opt/homebrew/bin/idevicerestore",
    )
    assert tool_rev == "cfgutil"
    assert warn_rev is not None and "cfgutil revive" in warn_rev
    assert "-I" not in cmd_rev
    assert "--progress" not in cmd_rev
    assert cmd_rev == ["/Applications/Apple Configurator.app/Contents/MacOS/cfgutil", "-v", "-e", ecid, "revive"]

    # Restore: clean Apple-standard flags (-v -e <ECID> restore -I <ipsw>) without --progress flood or iOS passcode flag
    cmd_res, tool_res, warn_res = server_mod.build_restore_command(
        mode="restore",
        canonical_ecid=ecid,
        ipsw_path=Path("/tmp/test.ipsw"),
        cfgutil_bin="/Applications/Apple Configurator.app/Contents/MacOS/cfgutil",
        idevicerestore_bin="/opt/homebrew/bin/idevicerestore",
    )
    assert tool_res == "cfgutil"
    assert warn_res is None
    assert "--progress" not in cmd_res
    assert "--ignore-boot-transition-timeout" not in cmd_res
    assert cmd_res == [
        "/Applications/Apple Configurator.app/Contents/MacOS/cfgutil",
        "-v",
        "-e",
        ecid,
        "restore",
        "-I",
        "/tmp/test.ipsw",
    ]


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


# ------------------------------------------------------------------------------
# 8. Architecture-Aware Workflow Profiles & Strict Command/Firmware Guardrails
# ------------------------------------------------------------------------------
def test_build_device_workflow_profile_intel_t2(server_mod, monkeypatch):
    monkeypatch.setattr(server_mod, "HOST_IS_APPLE_SILICON", True)
    t2_dev = {
        "ecid": "0x001C88407F2A0918",
        "architecture": "ibridge_t2",
        "mode": "DFU",
        "productType": "iBridge2,14",
        "modelName": 'Apple T2 Security Chip (MacBook Pro 16" 2019)',
        "chipFamily": "Apple T2 (iBridgeOS)",
        "chipId": "0x8012",
    }
    prof = server_mod.build_device_workflow_profile(t2_dev)
    assert prof["profileId"] == "intel_t2"
    assert prof["displayName"] == "Intel Mac + Apple T2 (bridgeOS)"
    assert prof["shortBadge"] == "INTEL T2 · bridgeOS"
    assert prof["firmwareClassLabel"] == "iBridgeOS (bridgeOS .ipsw)"
    assert prof["requiredFirmwareKind"] == "ibridge"
    assert prof["hostIsAppleSilicon"] is True
    assert "bridgeOS" in prof["reviveEffect"]
    assert "Cmd+R" in prof["postRestoreNote"]
    assert "front-left" in prof["dfuPortHint"].lower()
    assert "3 seconds" in prof["keyComboHint"]
    assert len(prof["technicianChecklist"]) >= 4

    cmds = prof["supportedCommands"]
    assert cmds["enterDfuVdm"] is False
    assert cmds["enterRecovery"] is False
    assert cmds["restart"] is True
    assert cmds["revive"] is True
    assert cmds["restore"] is True
    assert cmds["uart1v2Serial"] is False
    assert cmds["idevicesyslog"] is False

    reasons = prof["blockedCommandReasons"]
    assert "enterDfuVdm" in reasons and "T2" in reasons["enterDfuVdm"]
    assert "enterRecovery" in reasons
    assert "uart1v2Serial" in reasons
    assert "idevicesyslog" in reasons

    stage_ids = [s["id"] for s in prof["stages"]]
    stage_keys = [s["key"] for s in prof["stages"]]
    assert stage_ids == ["dfu_tss", "recovery_iboot", "nand_sep_macefi", "bridgeos_asr", "se_macefi_fw", "seal_ready"]
    assert stage_keys == ["ibss", "ibec", "sep", "filesystem", "sep", "seal"]
    assert prof["requiredHostDiskGb"] == 4
    assert prof["tssRequestCount"] == 2
    assert prof["supportsAttestation"] is False
    assert "61s" in prof["estimatedReviveLabel"]
    assert "96s" in prof["estimatedRestoreLabel"]
    assert "179 MB" in prof["payloadSummary"]
    assert len(prof["reviveCheckpoints"]) >= 5
    assert len(prof["restoreCheckpoints"]) >= 6


def test_build_device_workflow_profile_apple_silicon_arm64_and_x86_hosts(server_mod, monkeypatch):
    m4_air = {
        "architecture": "apple_silicon",
        "mode": "DFU",
        "productType": "Mac16,12",
        "modelName": 'MacBook Air 13" (M4, 2025)',
        "chipFamily": "Apple M4",
        "chipId": "0x8132",
    }
    monkeypatch.setattr(server_mod, "HOST_IS_APPLE_SILICON", True)
    prof_arm = server_mod.build_device_workflow_profile(m4_air)
    assert prof_arm["profileId"] == "apple_silicon"
    assert prof_arm["requiredFirmwareKind"] == "universal_mac"
    assert prof_arm["hostIsAppleSilicon"] is True
    assert prof_arm["supportedCommands"]["enterDfuVdm"] is True
    assert prof_arm["supportedCommands"]["uart1v2Serial"] is True
    assert prof_arm["supportedCommands"]["enterRecovery"] is False
    assert prof_arm["supportedCommands"]["idevicesyslog"] is False
    assert "FRONT left-side" in prof_arm["dfuPortHint"]
    assert [s["id"] for s in prof_arm["stages"]] == [
        "dfu_dual_tss",
        "mboot_ibec_chain",
        "nand_sep_coproc",
        "macos_apfs_asr",
        "cryptex_localpolicy",
        "recoveryos_attest",
        "seal_setup",
    ]
    assert [s["key"] for s in prof_arm["stages"]] == [
        "ibss",
        "ibec",
        "sep",
        "filesystem",
        "cryptex",
        "recoveryos",
        "seal",
    ]
    assert prof_arm["requiredHostDiskGb"] == 35
    assert prof_arm["tssRequestCount"] == 6
    assert prof_arm["supportsAttestation"] is True
    assert "687s" in prof_arm["estimatedRestoreLabel"]
    assert "11.3 GB" in prof_arm["payloadSummary"]
    assert len(prof_arm["reviveCheckpoints"]) >= 6
    assert len(prof_arm["restoreCheckpoints"]) >= 8

    # Base M4 14" MacBook Pro (Mac16,1) must also warn about FRONT left-side port
    base_m4_mbp = dict(m4_air, productType="Mac16,1", modelName='MacBook Pro 14" (M4, 2024)')
    assert "FRONT left-side" in server_mod.build_device_workflow_profile(base_m4_mbp)["dfuPortHint"]

    # Mac Studio & Mac mini M4 dynamic DFU port hints
    studio = dict(m4_air, productType="Mac14,14", modelName="Mac Studio (M2 Ultra, 2023)")
    assert "10Gb" in server_mod.build_device_workflow_profile(studio)["dfuPortHint"]
    mini_m4 = dict(m4_air, productType="Mac16,10", modelName="Mac mini (M4, 2024)")
    assert "CENTER rear" in server_mod.build_device_workflow_profile(mini_m4)["dfuPortHint"]

    # On an Intel host (x86_64), AppleHPM VDM DFU and 1.2V UART must be disabled with reasons
    monkeypatch.setattr(server_mod, "HOST_IS_APPLE_SILICON", False)
    prof_x86 = server_mod.build_device_workflow_profile(m4_air)
    assert prof_x86["hostIsAppleSilicon"] is False
    assert prof_x86["supportedCommands"]["enterDfuVdm"] is False
    assert prof_x86["supportedCommands"]["uart1v2Serial"] is False
    assert prof_x86["supportedCommands"]["revive"] is True
    assert prof_x86["supportedCommands"]["restore"] is True
    assert "enterDfuVdm" in prof_x86["blockedCommandReasons"]
    assert "uart1v2Serial" in prof_x86["blockedCommandReasons"]


def test_build_device_workflow_profile_ios_normal_vs_dfu(server_mod):
    ios_normal = {
        "architecture": "ios",
        "mode": "Normal",
        "productType": "iPhone16,2",
        "modelName": "iPhone 15 Pro Max",
    }
    p_norm = server_mod.build_device_workflow_profile(ios_normal)
    assert p_norm["profileId"] == "ios"
    assert p_norm["requiredFirmwareKind"] == "ios"
    assert p_norm["supportedCommands"]["enterDfuVdm"] is False
    assert p_norm["supportedCommands"]["uart1v2Serial"] is False
    assert p_norm["supportedCommands"]["enterRecovery"] is True
    assert p_norm["supportedCommands"]["idevicesyslog"] is True
    assert p_norm["supportedCommands"]["restart"] is True

    ios_dfu = dict(ios_normal, mode="DFU")
    p_dfu = server_mod.build_device_workflow_profile(ios_dfu)
    assert p_dfu["supportedCommands"]["enterRecovery"] is False
    assert p_dfu["supportedCommands"]["idevicesyslog"] is False
    assert "enterRecovery" in p_dfu["blockedCommandReasons"]
    assert "idevicesyslog" in p_dfu["blockedCommandReasons"]


def test_demo_devices_preflight_and_pull_info_attach_workflow_profiles(client):
    r_dev = client.get("/api/devices")
    assert r_dev.status_code == 200
    devices = r_dev.json()["devices"]
    assert len(devices) >= 2
    profiles_by_id = {d["workflowProfile"]["profileId"]: d for d in devices}
    assert "apple_silicon" in profiles_by_id
    assert "intel_t2" in profiles_by_id
    assert profiles_by_id["apple_silicon"]["chipId"] == "0x6041"
    assert "M4 Max" in profiles_by_id["apple_silicon"]["modelName"]
    assert profiles_by_id["intel_t2"]["productType"] == "iBridge2,14"
    assert profiles_by_id["intel_t2"]["chipId"] == "0x8012"

    t2_ecid = profiles_by_id["intel_t2"]["ecid"]
    r_pre = client.get("/api/device/preflight", params={"ecid": t2_ecid})
    assert r_pre.status_code == 200
    assert r_pre.json()["workflowProfile"]["profileId"] == "intel_t2"

    r_pull = client.post("/api/device/pull-info", json={"ecid": t2_ecid})
    assert r_pull.status_code == 200
    pull_data = r_pull.json()
    assert pull_data["workflowProfile"]["profileId"] == "intel_t2"
    stage_by_id = {s["id"]: s for s in pull_data["stages"]}
    assert stage_by_id["normal_usb"]["status"] == "skipped"
    assert "not applicable for Mac DFU target" in stage_by_id["normal_usb"]["summary"]
    assert stage_by_id["serial_uart"]["status"] == "skipped"
    assert "Intel T2 does not expose 1.2V SBU UART" in stage_by_id["serial_uart"]["summary"]


def test_restore_hard_rejects_cross_architecture_ipsws(server_mod, client):
    ipsw_dir = server_mod.IPSW_CACHE_DIR
    umac = _make_valid_ipsw(ipsw_dir / "UniversalMac_15.2_24C101_Restore.ipsw", "Mac16,5", "15.2", "24C101")
    ibridge = _make_valid_ipsw(ipsw_dir / "iBridge2,14_8.5_21P5072_Restore.ipsw", "iBridge2,14", "8.5", "21P5072")
    ios_fw = _make_valid_ipsw(ipsw_dir / "iPhone16,2_18.1_22B83_Restore.ipsw", "iPhone16,2", "18.1", "22B83")

    t2_ecid = "0x001C88407F2A0918"
    as_ecid = "0x000F9210A47B1104"

    # 1. UniversalMac IPSW on Intel T2 target MUST hard-reject with HTTP 400 (even with autoSelectLatest=True)
    r1 = client.post(
        "/api/ipsw/restore",
        json={"ecid": t2_ecid, "ipswFilename": umac.name, "mode": "revive", "autoSelectLatest": True},
    )
    assert r1.status_code == 400
    assert "ibridge" in r1.json()["detail"].lower()

    # 2. iBridge IPSW on Apple Silicon target MUST hard-reject with HTTP 400
    r2 = client.post(
        "/api/ipsw/restore",
        json={"ecid": as_ecid, "ipswFilename": ibridge.name, "mode": "revive", "autoSelectLatest": True},
    )
    assert r2.status_code == 400
    assert "universal_mac" in r2.json()["detail"].lower()

    # 3. iOS IPSW on Intel T2 or Apple Silicon Mac MUST hard-reject with HTTP 400
    r3 = client.post("/api/ipsw/restore", json={"ecid": t2_ecid, "ipswFilename": ios_fw.name, "mode": "revive"})
    assert r3.status_code == 400
    r4 = client.post("/api/ipsw/restore", json={"ecid": as_ecid, "ipswFilename": ios_fw.name, "mode": "revive"})
    assert r4.status_code == 400

    # 4. AUTO selection for Intel T2 with ONLY UniversalMac cached must NOT select UniversalMac
    ibridge.unlink()
    server_mod.load_ipsw_cache_list(force=True)
    t2_dev = {"ecid": t2_ecid, "productType": "iBridge2,14", "requiredFirmwareKind": "ibridge"}
    assert server_mod.select_best_ipsw_for_device(server_mod.load_ipsw_cache_list(force=True), t2_dev) is None


def test_enter_dfu_hard_rejects_vdm_on_intel_t2_and_intel_host(server_mod, client, monkeypatch):
    vdm_called = False

    async def fake_vdm(*_args, **_kwargs):
        nonlocal vdm_called
        vdm_called = True
        return 0, "ok", ""

    monkeypatch.setattr(server_mod, "run_macvdmtool", fake_vdm)

    # Intel T2 target in demo mode -> HTTP 400, macvdmtool never invoked
    t2_ecid = "0x001C88407F2A0918"
    r_t2 = client.post("/api/device/enter-dfu", json={"ecid": t2_ecid})
    assert r_t2.status_code == 400
    assert "t2" in r_t2.json()["detail"].lower()
    assert vdm_called is False

    # Live mode on Intel host (HOST_IS_APPLE_SILICON=False) -> HTTP 400, macvdmtool never invoked
    server_mod.state["demo_mode"] = False
    server_mod.state["devices"] = [
        {
            "ecid": "0x000F9210A47B1104",
            "architecture": "apple_silicon",
            "mode": "Normal",
            "productType": "Mac16,5",
            "chipId": "0x6041",
        }
    ]
    monkeypatch.setattr(server_mod, "HOST_IS_APPLE_SILICON", False)
    r_x86 = client.post("/api/device/enter-dfu", json={"ecid": "0x000F9210A47B1104"})
    assert r_x86.status_code == 400
    assert "apple silicon host" in r_x86.json()["detail"].lower()
    assert vdm_called is False


def test_enter_recovery_hard_rejects_intel_t2_and_apple_silicon(server_mod, client, monkeypatch):
    cmd_calls: list[list[str]] = []

    async def fake_run_cmd(args, timeout=10.0):
        cmd_calls.append(list(args))
        return 0, "", ""

    monkeypatch.setattr(server_mod, "run_cmd", fake_run_cmd)

    r_t2 = client.post("/api/device/recovery", json={"ecid": "0x001C88407F2A0918"})
    assert r_t2.status_code == 400
    assert "ideviceenterrecovery" in r_t2.json()["detail"].lower()

    r_as = client.post("/api/device/recovery", json={"ecid": "0x000F9210A47B1104"})
    assert r_as.status_code == 400
    assert "ideviceenterrecovery" in r_as.json()["detail"].lower()
    assert cmd_calls == []


def test_serial_start_hard_rejects_uart_on_t2_and_idevicesyslog_on_macs(server_mod, client, monkeypatch):
    t2_ecid = "0x001C88407F2A0918"
    as_ecid = "0x000F9210A47B1104"

    # 1.2V UART attach & reboot_serial blocked on Intel T2
    r1 = client.post("/api/serial/start", json={"mode": "attach", "ecid": t2_ecid})
    assert r1.status_code == 400
    assert "uart" in r1.json()["detail"].lower()

    r2 = client.post("/api/serial/start", json={"mode": "reboot_serial", "ecid": t2_ecid})
    assert r2.status_code == 400
    assert "uart" in r2.json()["detail"].lower()

    # idevicesyslog blocked on both Intel T2 and Apple Silicon Macs
    r3 = client.post("/api/serial/start", json={"mode": "idevicesyslog", "ecid": t2_ecid})
    assert r3.status_code == 400
    assert "idevicesyslog" in r3.json()["detail"].lower()

    r4 = client.post("/api/serial/start", json={"mode": "idevicesyslog", "ecid": as_ecid})
    assert r4.status_code == 400
    assert "idevicesyslog" in r4.json()["detail"].lower()

    # Live mode on Intel host blocks 1.2V UART even for Apple Silicon target
    server_mod.state["demo_mode"] = False
    server_mod.state["devices"] = [
        {
            "ecid": as_ecid,
            "architecture": "apple_silicon",
            "mode": "DFU",
            "productType": "Mac16,5",
            "chipId": "0x6041",
        }
    ]
    monkeypatch.setattr(server_mod, "HOST_IS_APPLE_SILICON", False)
    r5 = client.post("/api/serial/start", json={"mode": "attach", "ecid": as_ecid})
    assert r5.status_code == 400
    assert "apple silicon host" in r5.json()["detail"].lower()


def test_restart_target_device_strict_toolchain_intel_t2_never_runs_vdm_or_irecovery(server_mod, client, monkeypatch):
    server_mod.state["demo_mode"] = False
    t2_ecid = "0x001C88407F2A0918"
    server_mod.state["devices"] = [
        {
            "ecid": t2_ecid,
            "udid": "00008012-000B41C20E20001E",
            "architecture": "ibridge_t2",
            "mode": "Recovery",
            "productType": "iBridge2,14",
            "chipId": "0x8012",
        }
    ]

    cmd_calls: list[list[str]] = []
    vdm_calls: list[str] = []

    async def fake_run_cmd(args, timeout=10.0):
        cmd_calls.append(list(args))
        return 0, "restarted", ""

    async def fake_vdm(subcmd, use_elevation=True):
        vdm_calls.append(subcmd)
        return 0, "", ""

    monkeypatch.setattr(server_mod, "run_cmd", fake_run_cmd)
    monkeypatch.setattr(server_mod, "run_macvdmtool", fake_vdm)
    monkeypatch.setattr(
        server_mod,
        "resolve_tool_binary",
        lambda name: f"/usr/local/bin/{name}",
    )

    resp = client.post("/api/device/restart", json={"ecid": t2_ecid})
    assert resp.status_code == 200
    assert resp.json()["toolUsed"] == "cfgutil"
    assert vdm_calls == []
    assert cmd_calls == [["/usr/local/bin/cfgutil", "-e", t2_ecid, "restart"]]

    # Even when cfgutil fails on Intel T2, MUST NOT fall back to macvdmtool, irecovery, or idevicediagnostics
    cmd_calls.clear()

    async def failing_run_cmd(args, timeout=10.0):
        cmd_calls.append(list(args))
        return 1, "", "cfgutil error"

    monkeypatch.setattr(server_mod, "run_cmd", failing_run_cmd)
    resp_fail = client.post("/api/device/restart", json={"ecid": t2_ecid})
    assert resp_fail.status_code == 500
    assert vdm_calls == []
    assert cmd_calls == [["/usr/local/bin/cfgutil", "-e", t2_ecid, "restart"]]
    assert not any("irecovery" in c[0] or "idevicediagnostics" in c[0] for c in cmd_calls)


def test_pull_device_info_live_skips_ios_and_uart_for_t2_dfu(server_mod, client, monkeypatch):
    server_mod.state["demo_mode"] = False
    server_mod.state["devices"] = []
    monkeypatch.setattr(server_mod, "IS_MACOS", False)
    monkeypatch.setattr(server_mod, "detect_serial_ports", lambda: ["/dev/cu.debug-console"])

    cmd_calls: list[list[str]] = []

    async def fake_run_cmd(args, timeout=10.0):
        cmd_calls.append(list(args))
        if "-q" in args:
            return 0, "ECID: 0x001C88407F2A0918\nCPID: 0x8012\nBDID: 0x08\nMODE: DFU\n", ""
        return 127, "", ""

    monkeypatch.setattr(
        server_mod,
        "resolve_tool_binary",
        lambda name: f"/usr/local/bin/{name}" if name in ("irecovery", "idevice_id", "ideviceinfo") else None,
    )
    monkeypatch.setattr(server_mod, "run_cmd", fake_run_cmd)

    resp = client.post(
        "/api/device/pull-info",
        json={"probes": {"dfu_recovery": True, "normal_usb": True, "serial_uart": True, "ecid_cache": True}},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["architecture"] == "ibridge_t2"
    assert body["workflowProfile"]["profileId"] == "intel_t2"
    stages = {s["id"]: s for s in body["stages"]}
    assert stages["normal_usb"]["status"] == "skipped"
    assert "not applicable for Mac DFU target" in stages["normal_usb"]["summary"]
    assert stages["serial_uart"]["status"] == "skipped"
    assert "Intel T2 does not expose 1.2V SBU UART" in stages["serial_uart"]["summary"]
    assert not any("ideviceinfo" in c[0] or "idevice_id" in c[0] for c in cmd_calls)


# ------------------------------------------------------------------------------
# 9. Apple-Grade Board Catalog, BuildManifest Verifier, AMP Parser & New Endpoints
# ------------------------------------------------------------------------------
def _make_manifest_ipsw(
    path: Path,
    *,
    product_version: str = "15.2",
    build_id: str = "24C101",
    supported_types: list[str] | None = None,
    identities: list[dict[str, Any]] | None = None,
) -> Path:
    manifest: dict[str, Any] = {
        "ProductVersion": product_version,
        "ProductBuildVersion": build_id,
        "SupportedProductTypes": supported_types or ["MacBookAir10,1"],
    }
    if identities is not None:
        manifest["BuildIdentities"] = identities
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("BuildManifest.plist", plistlib.dumps(manifest))
    return path


def test_board_catalog_lookup_and_normalization(server_mod):
    # Real user boards + hex normalization variants
    mba_t2 = server_mod.lookup_apple_board("0x00008012", "0x37")
    assert mba_t2 is not None
    assert mba_t2["boardConfig"] == "j140aap"
    assert mba_t2["productType"] == "iBridge2,8"
    assert mba_t2["modelName"] == 'MacBook Air 13" Retina (2018–2019, T2)'
    assert "Front-left" in mba_t2["dfuPortHint"]

    # Non-prefixed hex & uppercase BoardID
    assert server_mod.lookup_apple_board("8012", "37")["boardConfig"] == "j140aap"

    mbp_t2_2020 = server_mod.lookup_apple_board("0x8012", "0x3F")
    assert mbp_t2_2020 is not None
    assert mbp_t2_2020["boardConfig"] == "j230kap"
    assert mbp_t2_2020["productType"] == "iBridge2,16"
    assert mbp_t2_2020["modelName"] == 'MacBook Pro 13" (2020, 2-TB3, T2)'

    mba_m1 = server_mod.lookup_apple_board(0x8103, 0x26)
    assert mba_m1 is not None
    assert mba_m1["boardConfig"] == "j313ap"
    assert mba_m1["productType"] == "MacBookAir10,1"
    assert mba_m1["modelName"] == 'MacBook Air 13" (M1, 2020)'
    assert "Rear-left" in mba_m1["dfuPortHint"]

    # Major M-series & T2 catalog coverage
    assert server_mod.lookup_apple_board("0x8012", "0x26")["boardConfig"] == "j152fap"
    assert server_mod.lookup_apple_board("0x6000", "0x08")["boardConfig"] == "j314sap"
    assert server_mod.lookup_apple_board("0x8112", "0x28")["boardConfig"] == "j413ap"
    assert server_mod.lookup_apple_board("0x8132", "0x28")["boardConfig"] == "j713ap"
    assert server_mod.lookup_apple_board("0x6041", "0x0A")["boardConfig"] == "j616cap"
    assert server_mod.lookup_apple_board("0x8142", "0x24")["boardConfig"] == "j704ap"
    assert server_mod.lookup_apple_board("0x9999", "0xFF") is None

    # _enrich_device_with_firmware_match populates exact boardConfig/modelName/productType/port hint
    raw_dfu = {
        "ecid": "0x001C88407F2A0918",
        "chipId": "0x8012",
        "boardId": "0x37",
        "productType": "Unknown",
        "modelName": "Apple Mobile Device (DFU Mode)",
        "mode": "DFU",
    }
    enriched = server_mod._enrich_device_with_firmware_match(raw_dfu, [])
    assert enriched["boardConfig"] == "j140aap"
    assert enriched["boardModelLabel"] == 'MacBook Air 13" Retina (2018–2019, T2)'
    assert enriched["productType"] == "iBridge2,8"
    assert enriched["modelName"] == 'MacBook Air 13" Retina (2018–2019, T2)'
    assert "Front-left" in enriched["workflowProfile"]["dfuPortHint"]


def test_manifest_verifier_chip_board_variant_and_recoveryos(server_mod, tmp_path):
    ipsw_path = _make_manifest_ipsw(
        tmp_path / "UniversalMac_15.2_24C101_Restore.ipsw",
        product_version="15.2",
        build_id="24C101",
        supported_types=["MacBookAir10,1"],
        identities=[
            {
                "ApChipID": "0x8103",
                "ApBoardID": "0x26",
                "ApSecurityDomain": "0x01",
                "Info": {
                    "DeviceClass": "j313ap",
                    "RestoreBehavior": "Update",
                    "Variant": "Customer Upgrade Install (IPSW)",
                },
            },
            {
                "ApChipID": "0x8103",
                "ApBoardID": "0x26",
                "ApSecurityDomain": "0x01",
                "Info": {
                    "DeviceClass": "j313ap",
                    "RestoreBehavior": "Erase",
                    "Variant": "macOS Customer",
                },
            },
        ],
    )

    # Exact match for Revive (Update)
    res_ok = server_mod.inspect_ipsw_build_manifest(ipsw_path, chip_id="0x8103", board_id="0x26", mode="revive")
    assert res_ok["identityCount"] == 2
    assert res_ok["hasUpdateVariant"] is True
    assert res_ok["hasEraseVariant"] is True
    assert res_ok["recoveryOsPresent"] is True
    assert "0x8103" in res_ok["chipIds"]
    assert "j313ap" in res_ok["boardConfigs"]
    assert res_ok["verification"]["matched"] is True
    assert res_ok["verification"]["chipIdMatched"] is True
    assert res_ok["verification"]["boardIdMatched"] is True
    assert res_ok["verification"]["variantMatched"] is True
    assert res_ok["verification"]["boardConfig"] == "j313ap"
    assert res_ok["verification"]["recoveryOsPresent"] is True

    # ChipID mismatch (Intel T2 0x8012 against M1 IPSW)
    res_bad_chip = server_mod.inspect_ipsw_build_manifest(ipsw_path, chip_id="0x8012", board_id="0x37", mode="restore")
    assert res_bad_chip["verification"]["matched"] is False
    assert res_bad_chip["verification"]["chipIdMatched"] is False

    # BoardID mismatch (same ChipID 0x8103, wrong BoardID 0x99)
    res_bad_board = server_mod.inspect_ipsw_build_manifest(ipsw_path, chip_id="0x8103", board_id="0x99", mode="restore")
    assert res_bad_board["verification"]["matched"] is False
    assert res_bad_board["verification"]["chipIdMatched"] is True
    assert res_bad_board["verification"]["boardIdMatched"] is False

    # Variant mismatch (Update-only manifest checked with mode="restore")
    update_only_ipsw = _make_manifest_ipsw(
        tmp_path / "iBridge2,8_8.5_21P5072_UpdateOnly.ipsw",
        product_version="8.5",
        build_id="21P5072",
        supported_types=["iBridge2,8"],
        identities=[
            {
                "ApChipID": "0x8012",
                "ApBoardID": "0x37",
                "Info": {
                    "DeviceClass": "j140aap",
                    "RestoreBehavior": "Update",
                    "Variant": "Customer Upgrade Install (IPSW)",
                },
            }
        ],
    )
    res_bad_var = server_mod.inspect_ipsw_build_manifest(update_only_ipsw, chip_id="0x8012", board_id="0x37", mode="restore")
    assert res_bad_var["verification"]["matched"] is False
    assert res_bad_var["verification"]["chipIdMatched"] is True
    assert res_bad_var["verification"]["boardIdMatched"] is True
    assert res_bad_var["verification"]["variantMatched"] is False

    # validate_ipsw_file_for_device strictly rejects mismatched BoardID with HTTP 400
    with pytest.raises(server_mod.HTTPException) as exc_info:
        server_mod.validate_ipsw_file_for_device(
            ipsw_path,
            {"architecture": "apple_silicon", "chipId": "0x8103", "boardId": "0x99", "productType": "MacBookAir10,1"},
            mode="restore",
        )
    assert exc_info.value.status_code == 400
    assert "0x99" in str(exc_info.value.detail)


def test_amp_benign_patterns_never_false_fail_passing_restore(server_mod):
    real_passing_amp_lines = [
        "AMPDevicesAgent: command device request for 'getenv anid' failed: 2008",
        "AMPDevicesAgent: command device request for 'getenv epochs' failed: 2008",
        "AMPDevicesAgent: command device request for 'getenv ota-uuid' failed: 2008",
        "AMPDevicesAgent: command device request for 'set_spin_on_panic default' failed: 2008",
        "AMPDevicesAgent: Failed to copy env variable, error:21",
        "AMPDevicesAgent: error setting interface's alternate setting: 2001 (expected, not fatal)",
        "AMPDevicesAgent: AMRUSBDevice error (-536854449)",
        "AMPDevicesAgent: AMRUSBDevice error (-536870195)",
        "AMPDevicesAgent: DeviceRequest failed: 0xe000404f",
        "AMPDevicesAgent: DeviceRequest failed: 0xe00002cd",
        "AMPDevicesAgent: failed to parse version property: 1952607603, error:1",
        "AMPDevicesAgent: could not get tbms property, status:23",
        "AMPDevicesAgent: could not get tbmr property, status:23",
        "AMPDevicesAgent: AMRestorableDeviceCopyPSDProbe: Failure to locate probe",
        "AMPDevicesAgent: unable to open device_map.txt",
        "AMPDevicesAgent: _CFDictionaryGetBoolean: dict is NULL",
        "AMPDevicesAgent: no override trust object found",
        "AMPDevicesAgent: Failed to get URL for key: RestoreLogo",
        "AMPDevicesAgent: device did not return saved USB log",
        "AMPDevicesAgent: _copyDeviceProperty() failed for restore bootargs",
        "AMPDevicesAgent: Failed to create recovery OS variant",
        "AMPDevicesAgent: source boot object doesn't exist, skipping",
    ]
    for ln in real_passing_amp_lines:
        assert server_mod.is_amp_benign_line(ln) is True, f"Expected benign: {ln}"

    passed, verdict, reason = server_mod.evaluate_attempt_verdict("revive", 0, real_passing_amp_lines)
    assert passed is True
    assert verdict == "passed"
    assert reason is None

    # diagnose_dfu_failure must also ignore all benign AMP lines (no false Error 21 / Error 1!)
    assert server_mod.diagnose_dfu_failure("\n".join(real_passing_amp_lines)) is None


def test_parse_amp_log_line_t2_and_apple_silicon_checkpoints_and_transitions(server_mod):
    # Intel T2 checkpoints & boardConfig
    p_efi = server_mod.parse_amp_log_line("Started checkpoint id: 0x666 (boot_mac_efi)", profile_id="intel_t2")
    assert p_efi["checkpointId"] == "0x666"
    assert p_efi["checkpointName"] == "boot_mac_efi"
    assert p_efi["stageKey"] == "sep"
    assert "MacEFI" in p_efi["checkpointHardware"]

    p_se = server_mod.parse_amp_log_line("Completed checkpoint id: 0x132F (await_update_se)", profile_id="intel_t2")
    assert p_se["checkpointId"] == "0x132F"
    assert p_se["stageKey"] == "sep"
    assert "Stockholm" in p_se["checkpointHardware"]

    p_bc = server_mod.parse_amp_log_line("found device map entry for chip=0x8012 boardConfig=j140aap", profile_id="intel_t2")
    assert p_bc["boardConfig"] == "j140aap"

    p_noatt = server_mod.parse_amp_log_line("Attested restore unsupported for this device", profile_id="intel_t2")
    assert p_noatt["attestationLevel"] == "Not attestable (T2)"

    # Apple Silicon M1 checkpoints, transitions, operation progress & Level 6 attestation
    p_splat = server_mod.parse_amp_log_line("Started checkpoint id: 0x6A6 (install_splat)", profile_id="apple_silicon")
    assert p_splat["checkpointId"] == "0x6A6"
    assert p_splat["stageKey"] == "cryptex"
    assert "Cryptex1" in p_splat["checkpointHardware"]

    p_rt = server_mod.parse_amp_log_line("Started checkpoint id: 0x1318 (update_usbcretimer)", profile_id="apple_silicon")
    assert p_rt["checkpointId"] == "0x1318"
    assert p_rt["stageKey"] == "sep"
    assert "Retimer" in p_rt["checkpointHardware"]

    p_att_cp = server_mod.parse_amp_log_line("Started checkpoint id: 0x6BF (attest_restore)", profile_id="apple_silicon")
    assert p_att_cp["checkpointId"] == "0x6BF"
    assert p_att_cp["stageKey"] == "recoveryos"
    assert "Level 6" in p_att_cp["checkpointHardware"]

    p_att_ok = server_mod.parse_amp_log_line("Successfully restored (Level 6 attested)", profile_id="apple_silicon")
    assert p_att_ok["attestationLevel"] == "Level 6 attested"
    assert p_att_ok["stageKey"] == "seal"

    p_tr1 = server_mod.parse_amp_log_line("Finished DFU Restore Phase: Successful")
    assert p_tr1["transitionState"] == "DFU → Recovery"
    assert not p_tr1["transitionState"].startswith("Transitioning:")

    p_tr2 = server_mod.parse_amp_log_line("bootstrapping restore with iBEC")
    assert p_tr2["transitionState"] == "Recovery #1 → Recovery #2 (iBEC)"
    assert not p_tr2["transitionState"].startswith("Transitioning:")

    p_ipd = server_mod.parse_amp_log_line("Restore Checkpoint Fingerprint: 130C.FFFF", profile_id="intel_t2")
    assert p_ipd["checkpointId"] == "0x130C"
    assert p_ipd["checkpointName"] == "update_aht"
    assert "IPD" in p_ipd["checkpointHardware"]

    p_tr3 = server_mod.parse_amp_log_line("Creating timer to wait for USB debounce")
    assert p_tr3["transitionState"] == "RestoreOS (2s USB Debounce)"

    p_op13 = server_mod.parse_amp_log_line("<Restore Device 0x7f>: operation 13 progress 50", profile_id="apple_silicon")
    assert p_op13["stageKey"] == "filesystem"
    assert p_op13["progress"] is not None and 60 <= p_op13["progress"] <= 75

    # Checkpoint-enriched failure diagnosis
    diag = server_mod.diagnose_dfu_failure(
        "AMRestoreErrorDomain error 4013",
        last_checkpoint={"id": "0x1318", "name": "update_usbcretimer", "hardware": "USB-C / Thunderbolt Retimer (rt13m0)"},
    )
    assert diag is not None
    assert diag["code"] == "4013"
    assert diag["checkpointId"] == "0x1318"
    assert "Retimer" in diag["checkpointHardware"]
    assert "0x1318" in diag["likelyCause"]


def test_ipsw_inspect_endpoint_and_service_report_endpoint(server_mod, client):
    ipsw_path = _make_manifest_ipsw(
        server_mod.IPSW_CACHE_DIR / "iBridge2,8_8.5_21P5072_Restore.ipsw",
        product_version="8.5",
        build_id="21P5072",
        supported_types=["iBridge2,8"],
        identities=[
            {
                "ApChipID": "0x8012",
                "ApBoardID": "0x37",
                "Info": {
                    "DeviceClass": "j140aap",
                    "RestoreBehavior": "Erase",
                    "Variant": "Customer Erase Install (IPSW)",
                },
            }
        ],
    )

    resp = client.post(
        "/api/ipsw/inspect",
        json={"filename": ipsw_path.name, "chipId": "0x8012", "boardId": "0x37", "mode": "restore"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["productVersion"] == "8.5"
    assert body["buildId"] == "21P5072"
    assert body["verification"]["matched"] is True
    assert body["verification"]["boardConfig"] == "j140aap"

    # Missing IPSW returns 404
    resp_404 = client.post("/api/ipsw/inspect", json={"filename": "DoesNotExist_1.0_1A1_Restore.ipsw"})
    assert resp_404.status_code == 404

    # Seed ECID record and fetch standalone HTML Service Bench Report
    ecid = "0x001C88407F2A0918"
    client.put(f"/api/device-db/{ecid}", json={"repairNotes": "Checked <script>alert(1)</script> PP2V5_NAND rail."})
    r_hist = client.post(
        f"/api/device-db/{ecid}/history",
        json={"action": "revive", "status": "success", "summary": "T2 bridgeOS Revive completed in 61s"},
    )
    assert r_hist.status_code == 200
    rep = client.get(f"/api/devices/{ecid}/service-report")
    assert rep.status_code == 200
    assert "text/html" in rep.headers["content-type"]
    html_body = rep.text
    assert "Apple Service Bench Report" in html_body
    assert "@media print" in html_body
    assert ecid in html_body
    assert "Technician Sign-Off" in html_body
    assert "T2 bridgeOS Revive completed in 61s" in html_body
    # XSS must be escaped
    assert "<script>alert(1)</script>" not in html_body
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in html_body

    # Unknown ECID returns 404
    assert client.get("/api/devices/0x0000000000009999/service-report").status_code == 404


def test_preflight_architecture_specific_disk_thresholds_and_usb_pd_metrics(server_mod, client, monkeypatch):
    from collections import namedtuple

    DiskUsage = namedtuple("DiskUsage", ["total", "used", "free"])
    # Simulate 10 GB free: PASS for Intel T2 (needs 4 GB), FAIL for Apple Silicon (needs 35 GB, warn 17.5 GB)
    ten_gb = int(10 * (1024**3))
    monkeypatch.setattr(server_mod.shutil, "disk_usage", lambda _path: DiskUsage(100 * (1024**3), 90 * (1024**3), ten_gb))

    # Intel T2 demo target
    r_t2 = client.get("/api/device/preflight", params={"ecid": "0x001C88407F2A0918"})
    assert r_t2.status_code == 200
    d_t2 = r_t2.json()
    assert d_t2["requiredHostDiskGb"] == 4
    disk_check_t2 = next(c for c in d_t2["checks"] if c["id"] == "disk_space")
    assert disk_check_t2["status"] == "pass"

    # Apple Silicon M4 Max demo target
    r_as = client.get("/api/device/preflight", params={"ecid": "0x000F9210A47B1104"})
    assert r_as.status_code == 200
    d_as = r_as.json()
    assert d_as["requiredHostDiskGb"] == 35
    disk_check_as = next(c for c in d_as["checks"] if c["id"] == "disk_space")
    assert disk_check_as["status"] == "fail"
    # Structured USB-PD fields + usbPdInfo remains a string
    assert isinstance(d_as["usbPdInfo"], str)
    assert d_as["usbPdVoltage"] == 20.0
    assert d_as["usbPdCurrent"] == 3.25
    assert d_as["usbPdWatts"] == 65.0
    assert d_as["usbLocationId"]


def test_sleep_assertion_and_active_restore_usb_poll_freeze(server_mod, client):
    # Sleep assertion reference counting & /api/health reporting
    assert client.get("/api/health").json()["sleepAssertionActive"] is False
    tok1 = server_mod._acquire_sleep_assertion("test_restore")
    tok2 = server_mod._acquire_sleep_assertion("test_download")
    assert client.get("/api/health").json()["sleepAssertionActive"] is True
    server_mod._release_sleep_assertion(tok1)
    assert client.get("/api/health").json()["sleepAssertionActive"] is True
    server_mod._release_sleep_assertion(tok2)
    assert client.get("/api/health").json()["sleepAssertionActive"] is False

    # Active-restore USB polling freeze preserves sticky target with transitioning=True
    server_mod.state["demo_mode"] = False
    server_mod.state["devices"] = [
        {
            "ecid": "0x000F9210A47B1104",
            "productType": "MacBookAir10,1",
            "modelName": 'MacBook Air 13" (M1, 2020)',
            "chipId": "0x8103",
            "boardId": "0x26",
            "mode": "DFU",
        }
    ]
    server_mod.state["active_job"] = {
        "jobId": "restore-sticky",
        "ecid": "0x000F9210A47B1104",
        "mode": "restore",
        "status": "running",
        "stage": "RestoreOS Handoff",
        "transitionState": "RestoreOS (2s USB Debounce)",
        "progressPercent": 36,
        "logs": [],
    }
    polled = asyncio.run(server_mod.poll_native_devices(server_mod.device_db))
    assert len(polled) == 1
    assert polled[0]["ecid"] == "0x000F9210A47B1104"
    assert polled[0]["transitioning"] is True
    assert polled[0]["transitionState"] == "RestoreOS (2s USB Debounce)"

# ------------------------------------------------------------------------------
# 10. v2.13.0 Live Hardware Telemetry, Crash-Prevention & T2 Restore Regression Tests
# ------------------------------------------------------------------------------
def test_preflight_zero_connected_devices_returns_200_not_500(server_mod, client, monkeypatch):
    """Regression: /api/device/preflight must never HTTP 500 when 0 devices are connected."""
    server_mod.state["demo_mode"] = False
    server_mod.state["devices"] = []
    monkeypatch.setattr(server_mod, "IS_MACOS", False)
    monkeypatch.setattr(server_mod, "resolve_tool_binary", lambda _name: None)

    resp = client.get("/api/device/preflight")
    assert resp.status_code == 200
    body = resp.json()
    assert body["ready"] is False
    assert body["usbLocationId"] is None
    assert any(c["id"] == "target_mode" and c["status"] == "fail" for c in body["checks"])


def test_broken_idevice_id_circuit_breaker_stops_crash_storm(server_mod, monkeypatch):
    """Regression: SIGABRT/missing-dylib idevice_id must be disabled after first crash, never spawned every 2s."""
    server_mod.state["demo_mode"] = False
    server_mod._broken_tool_binaries.clear()
    calls: list[list[str]] = []

    async def fake_run_cmd(args, timeout=10.0):
        calls.append(list(args))
        if "idevice_id" in args[0]:
            return (
                -6,
                "",
                "dyld[1234]: Library not loaded: /opt/homebrew/opt/libplist/lib/libplist-2.0.4.dylib",
            )
        return 127, "", ""

    monkeypatch.setattr(server_mod, "IS_MACOS", False)
    monkeypatch.setattr(server_mod, "run_cmd", fake_run_cmd)
    monkeypatch.setattr(
        server_mod,
        "resolve_tool_binary",
        lambda name: f"/opt/homebrew/bin/{name}" if name in ("idevice_id", "ideviceinfo") else None,
    )

    asyncio.run(server_mod.poll_native_devices(server_mod.device_db))
    first_idevice_calls = sum(1 for c in calls if "idevice_id" in c[0])
    assert first_idevice_calls == 1
    assert "/opt/homebrew/bin/idevice_id" in server_mod._broken_tool_binaries

    # Subsequent polls must NOT invoke broken idevice_id again
    asyncio.run(server_mod.poll_native_devices(server_mod.device_db))
    asyncio.run(server_mod.poll_native_devices(server_mod.device_db))
    total_idevice_calls = sum(1 for c in calls if "idevice_id" in c[0])
    assert total_idevice_calls == 1


def test_ioreg_and_netstat_ncm_live_progress_tracker(server_mod):
    """Verify read-only IORegistry USB-PID + netstat USB-NCM byte counters drive smooth T2 & M-Series stages."""
    ioreg_dfu = """
    +-o Apple Mobile Device (DFU Mode)@01100000 <class IOUSBHostDevice>
      {
        "idVendor" = 1452
        "idProduct" = 4647
      }
    """
    assert server_mod._parse_ioreg_apple_usb_modes(ioreg_dfu)["primaryMode"] == "DFU"

    ioreg_restoreos = """
    +-o Apple Mobile Device (Restore Mode)@01100000 <class IOUSBHostDevice>
      {
        "idVendor" = 1452
        "idProduct" = 6273
      }
    """
    assert server_mod._parse_ioreg_apple_usb_modes(ioreg_restoreos)["primaryMode"] == "RestoreOS"

    netstat_sample = """Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll
lo0        16384 <Link#1>                       4102666     0 5059139702  4102666     0 5059139702     0
en4        1500  <Link#7>    02:00:00:00:00:00       42     0       7992       75     0      35184     0
anri0      1500  <Link#14>   02:00:00:00:00:01     1200     0     140000    65000     0   94371840     0
en9        1500  <Link#15>   02:00:00:00:00:02      500     0      80000    12000     0   20971520     0
"""
    parsed = server_mod._parse_netstat_anri_obytes(netstat_sample, baseline_ifaces={"lo0", "en4"})
    assert parsed["anri0"] == 94371840
    assert parsed["en9"] == 20971520
    assert "en4" not in parsed

    # Intel T2 progression: 0 MB -> 120 MB (ASR / ~240 MB) -> 240 MB (Stockholm SE, MacEFI SPI & SEP gentle ramp)
    p0, _, k0, _ = server_mod._compute_ncm_restore_progress(0, "intel_t2", stalled_secs=0.0)
    p50, _, k50, _ = server_mod._compute_ncm_restore_progress(120 * 1024 * 1024, "intel_t2", stalled_secs=0.0)
    p_spi_early, _, k_spi, _ = server_mod._compute_ncm_restore_progress(240 * 1024 * 1024, "intel_t2", stalled_secs=10.0)
    p_spi_late, _, _, _ = server_mod._compute_ncm_restore_progress(240 * 1024 * 1024, "intel_t2", stalled_secs=180.0)
    assert k0 == "sep" and 45 <= p0 <= 52
    assert k50 == "filesystem" and 65 <= p50 <= 75
    assert k_spi == "sep" and 83 <= p_spi_early <= 85
    assert 92 <= p_spi_late <= 94

    # Apple Silicon progression: 5.4 GB (ASR) -> 12.1 GB (Cryptex1) -> 14 GB (RecoveryOS)
    m_asr, _, mk_asr, _ = server_mod._compute_ncm_restore_progress(int(5.4 * 1024**3), "apple_silicon", stalled_secs=0.0)
    m_cry, _, mk_cry, _ = server_mod._compute_ncm_restore_progress(int(12.1 * 1024**3), "apple_silicon", stalled_secs=0.0)
    m_rec, _, mk_rec, _ = server_mod._compute_ncm_restore_progress(int(14.0 * 1024**3), "apple_silicon", stalled_secs=8.0)
    assert mk_asr == "filesystem" and 60 <= m_asr <= 72
    assert mk_cry == "cryptex" and 78 <= m_cry <= 86
    assert mk_rec == "recoveryos" and 88 <= m_rec <= 95


def test_diagnose_dfu_failure_130c_ipd_flex_error(server_mod):
    diag = server_mod.diagnose_dfu_failure(
        "update_aht_block_invoke: ipd update failed with code 0xE00002C0\nRestore Checkpoint Fingerprint: 130C.FFFF"
    )
    assert diag is not None
    assert diag["code"] == "130C"
    assert "Trackpad" in diag["title"] or "IPD" in diag["title"]



def test_diagnose_dfu_failure_4010_restoreos_drop(server_mod):
    """Mid-RestoreOS Error 4010 disconnect must map to board-level 4010_RESTOREOS_DROP, not iBEC personalization."""
    log_text = (
        "cfgutil: error: AMRestorePerformRestoreModeRestoreWithError failed with error: 4010 "
        "[AMRestoreErrorDomain – 0xFAA (4010) [RestoreOS device removed before restored completed]]"
    )
    diag = server_mod.diagnose_dfu_failure(log_text)
    assert diag is not None
    assert diag["code"] == "4010"
    assert "RestoreOS" in diag["stage"]
    assert "NOT bricked" in diag["likelyCause"]
    assert any("SECOND USB-C" in step or "second USB-C" in step.lower() for step in diag["steps"])
    assert any("J6700" in step for step in diag["steps"])

    diag2 = server_mod.diagnose_dfu_failure("failed to get board config from recovery mode device")
    assert diag2 is not None
    assert diag2["code"] == "4010"
    assert "Recovery" in diag2["title"]


def test_preflight_hard_freezes_during_active_restore_zero_subprocesses(server_mod, client, monkeypatch):
    """While a restore/revive job is active, /api/device/preflight must freeze with 0 subprocess calls."""
    calls: list[Any] = []

    async def _forbidden_run_cmd(*args, **kwargs):
        calls.append(args)
        raise AssertionError("run_cmd must NOT be called during active restore preflight freeze!")

    monkeypatch.setattr(server_mod, "run_cmd", _forbidden_run_cmd)
    server_mod.state["demo_mode"] = False
    server_mod.state["devices"] = [
        {
            "ecid": "0x001E008C26D30026",
            "mode": "RestoreOS",
            "chipId": "0x8012",
            "boardId": "0x37",
            "modelName": "MacBook Air (Retina, 13-inch, 2019)",
            "productType": "iBridge2,12",
        }
    ]
    server_mod.state["active_job"] = {
        "jobId": "job-freeze-test",
        "mode": "restore",
        "status": "running",
        "ecid": "0x001E008C26D30026",
    }

    res = client.get("/api/device/preflight?ecid=0x001E008C26D30026")
    assert res.status_code == 200
    body = res.json()
    assert body["frozenDuringRestore"] is True
    assert body["usbSpeed"] == "locked_for_restore"
    assert calls == []


def test_preflight_intel_t2_recovery_mode_0x1281_warns_not_bricked(server_mod, client, monkeypatch):
    """Intel T2 detected in Recovery Mode (0x1281) must warn technician to plug charger + re-enter DFU (0x1227)."""
    server_mod.state["demo_mode"] = False
    server_mod.state["active_job"] = None
    server_mod.state["devices"] = [
        {
            "ecid": "0x001E008C26D30026",
            "mode": "Recovery",
            "chipId": "0x8012",
            "boardId": "0x37",
            "boardConfig": "j140aap",
            "modelName": "MacBook Air (Retina, 13-inch, 2019)",
            "productType": "iBridge2,12",
        }
    ]

    async def _fake_run_cmd(*args, **kwargs):
        return (0, "", "")

    monkeypatch.setattr(server_mod, "run_cmd", _fake_run_cmd)
    server_mod._clear_preflight_cache()

    res = client.get("/api/device/preflight?ecid=0x001E008C26D30026&force=1")
    assert res.status_code == 200
    body = res.json()
    mode_check = next(c for c in body["checks"] if c["id"] == "target_mode")
    assert mode_check["status"] == "warn"
    assert "NOT bricked" in mode_check["detail"]
    assert "0x1227" in mode_check["detail"]


def test_manifest_verifier_caches_parsed_plist_by_mtime_and_size(tmp_path):
    """inspect_ipsw_build_manifest must cache parsed BuildManifest.plist so large IPSWs are not re-unzipped."""
    from backend.core import manifest_verifier

    manifest_verifier._MANIFEST_PLIST_CACHE.clear()
    ipsw_path = _make_valid_ipsw(tmp_path / "iBridge2,12_test.ipsw", product_type="iBridge2,12", version="9.4", build_id="22P4248")

    first = manifest_verifier.inspect_ipsw_build_manifest(ipsw_path)
    assert first["buildId"] == "22P4248"
    assert len(manifest_verifier._MANIFEST_PLIST_CACHE) == 1

    # Second call with identical file mtime & size hits the in-memory cache without re-opening ZipFile
    orig_zip = manifest_verifier.zipfile.ZipFile
    try:
        def _boom(*args, **kwargs):
            raise AssertionError("ZipFile should not be reopened on cache hit!")
        manifest_verifier.zipfile.ZipFile = _boom  # type: ignore[assignment]
        second = manifest_verifier.inspect_ipsw_build_manifest(ipsw_path)
        assert second["buildId"] == "22P4248"
        assert second["productVersion"] == "9.4"
    finally:
        manifest_verifier.zipfile.ZipFile = orig_zip  # type: ignore[assignment]


def test_parse_amp_log_line_deviceservice_se_ticket_and_bootedos():
    """Verify real com.apple.configurator.xpc.DeviceService MobileDevice events update progress cleanly."""
    from backend.core.amp_log_parser import parse_amp_log_line

    se_evt = parse_amp_log_line(
        "com.apple.configurator.xpc.DeviceService: personalize_firmware: requesting SE/SE,Ticket from TSS",
        profile_id="intel_t2",
    )
    assert se_evt["stageKey"] == "sep"
    assert se_evt["progress"] == 84

    tss_evt = parse_amp_log_line(
        "com.apple.configurator.xpc.DeviceService: received tss response for SE ticket",
        profile_id="intel_t2",
    )
    assert tss_evt["stageKey"] == "sep"
    assert tss_evt["progress"] == 86

    boot_evt = parse_amp_log_line(
        "com.apple.configurator.xpc.DeviceService: BootedOS mode device connected (ECID 0x001E008C26D30026)",
        profile_id="intel_t2",
    )
    assert boot_evt["stageKey"] == "seal"
    assert boot_evt["progress"] == 98


def test_health_exposes_pid_and_active_flash_job_flag(server_mod, client):
    """#2 Stale-backend handshake & active flash guard rely on pid + activeFlashJob in /api/health."""
    server_mod.state["active_job"] = None
    r1 = client.get("/api/health")
    assert r1.status_code == 200
    d1 = r1.json()
    assert isinstance(d1.get("pid"), int) and d1["pid"] > 0
    assert d1.get("activeFlashJob") is False

    server_mod.state["active_job"] = {"jobId": "job-1", "status": "running", "mode": "restore"}
    try:
        r2 = client.get("/api/health")
        assert r2.status_code == 200
        assert r2.json().get("activeFlashJob") is True
    finally:
        server_mod.state["active_job"] = None


def test_passive_ioreg_fingerprint_gate_skips_redundant_heavy_polls(server_mod, monkeypatch):
    """#1 Event-driven passive ioreg fingerprint gate skips heavy cfgutil/irecovery when USB topology is unchanged."""
    sample_ioreg = """
    +-o Apple Mobile Device (DFU Mode)@02100000 <class IOUSBHostDevice>
      {
        "idVendor" = 1452
        "idProduct" = 4647
        "locationID" = 34603008
      }
    """
    fp = server_mod._compute_ioreg_apple_usb_fingerprint(sample_ioreg)
    assert len(fp) == 1

    calls: list[list[str]] = []

    async def fake_run_cmd(args, timeout=10.0):
        calls.append(list(args))
        if args[0] == "/usr/sbin/ioreg":
            return 0, sample_ioreg, ""
        return 0, "", ""

    monkeypatch.setattr(server_mod, "IS_MACOS", True)
    monkeypatch.setattr(server_mod, "run_cmd", fake_run_cmd)
    monkeypatch.setattr(
        server_mod,
        "resolve_tool_binary",
        lambda name: f"/usr/local/bin/{name}" if name in ("cfgutil", "irecovery") else None,
    )
    server_mod.state["demo_mode"] = False
    server_mod.state["active_job"] = None
    server_mod._USB_FINGERPRINT_CACHE["fingerprint"] = None
    server_mod._USB_FINGERPRINT_CACHE["devices"] = None
    server_mod._USB_FINGERPRINT_CACHE["ts"] = 0.0

    # First poll: cache miss -> runs ioreg + cfgutil/irecovery
    asyncio.run(server_mod._poll_native_devices_locked(server_mod.device_db, force=False))
    first_heavy = sum(1 for c in calls if "cfgutil" in c[0] or "irecovery" in c[0])
    assert first_heavy >= 1

    # Second poll with identical ioreg topology -> ZERO heavy cfgutil/irecovery calls
    calls.clear()
    asyncio.run(server_mod._poll_native_devices_locked(server_mod.device_db, force=False))
    second_heavy = sum(1 for c in calls if "cfgutil" in c[0] or "irecovery" in c[0])
    assert second_heavy == 0

    # Forced refresh bypasses fingerprint cache and runs heavy probes again
    calls.clear()
    asyncio.run(server_mod._poll_native_devices_locked(server_mod.device_db, force=True))
    forced_heavy = sum(1 for c in calls if "cfgutil" in c[0] or "irecovery" in c[0])
    assert forced_heavy >= 1


def test_proactive_preflight_conflicts_tss_and_quit_conflicts_endpoint(server_mod, client, monkeypatch):
    """#4 Proactive pre-flight checks detect host Apple Configurator conflict, TSS status, and expose quit-conflicts."""
    server_mod.state["demo_mode"] = False
    server_mod.state["active_job"] = None
    server_mod.state["devices"] = [
        {
            "ecid": "0x001E008C26D30026",
            "mode": "DFU",
            "chipId": "0x8012",
            "boardId": "0x37",
            "boardConfig": "j140aap",
            "modelName": "MacBook Air (Retina, 13-inch, 2019)",
            "productType": "iBridge2,12",
        }
    ]

    async def fake_conflicts():
        return ["Apple Configurator"]

    async def fake_tss():
        return {"reachable": True, "latencyMs": 28, "hijacked": False}

    async def fake_run_cmd(args, timeout=10.0):
        if args and "osascript" in args[0]:
            return 0, "", ""
        return 0, "", ""

    monkeypatch.setattr(server_mod, "IS_MACOS", True)
    monkeypatch.setattr(server_mod, "_detect_conflicting_usb_apps", fake_conflicts)
    monkeypatch.setattr(server_mod, "_probe_apple_tss_reachability", fake_tss)
    monkeypatch.setattr(server_mod, "run_cmd", fake_run_cmd)
    server_mod._clear_preflight_cache()

    res = client.get("/api/device/preflight?ecid=0x001E008C26D30026&force=1")
    assert res.status_code == 200
    body = res.json()
    assert body.get("conflictingApps") == ["Apple Configurator"]
    check_ids = {c["id"] for c in body["checks"]}
    assert "host_conflicts" in check_ids
    assert "apple_tss" in check_ids

    quit_res = client.post("/api/preflight/quit-conflicts")
    assert quit_res.status_code == 200
    assert quit_res.json()["ok"] is True
    assert "Apple Configurator" in quit_res.json()["closed"]


def test_post_restore_boot_verification_watchdog_states(server_mod, monkeypatch):
    """#5 Passive ioreg post-restore watchdog distinguishes BootedOS, Recovery drop, and DFU boot loop."""
    monkeypatch.setattr(server_mod, "IS_MACOS", True)
    server_mod.state["demo_mode"] = False
    orig_sleep = asyncio.sleep

    async def fast_sleep(_s):
        await orig_sleep(0.01)

    async def fake_ioreg_normal(args, timeout=10.0):
        return 0, '+-o Apple Mobile Device@02100000 { "idVendor" = 1452 "idProduct" = 4776 }', ""

    monkeypatch.setattr(server_mod, "run_cmd", fake_ioreg_normal)
    v_ok = asyncio.run(server_mod._verify_post_restore_boot("intel_t2", "restore", max_wait_secs=1.0))
    assert v_ok["status"] == "verified_boot"

    async def fake_ioreg_recovery(args, timeout=10.0):
        return 0, '+-o Apple Mobile Device (Recovery Mode)@02100000 { "idVendor" = 1452 "idProduct" = 4737 }', ""

    clock = {"t": 100.0}
    def fake_monotonic():
        val = clock["t"]
        clock["t"] += 3.5
        return val

    monkeypatch.setattr(server_mod, "run_cmd", fake_ioreg_recovery)
    monkeypatch.setattr(server_mod.asyncio, "sleep", fast_sleep)
    monkeypatch.setattr(server_mod.time, "monotonic", fake_monotonic)
    v_rec = asyncio.run(server_mod._verify_post_restore_boot("intel_t2", "restore", max_wait_secs=15.0))
    assert v_rec["status"] == "recovery_fallback"


def test_mounted_ai_router_and_service_report_embeds_offline_ai_analysis(server_mod, client):
    """#6 Mounted /api/ai/status exposes frontend aliases and /service-report embeds Offline AI + Boot Verify."""
    st_res = client.get("/api/ai/status")
    assert st_res.status_code == 200
    st = st_res.json()
    assert st["ready"] is True
    assert st["offlineOnly"] is True
    assert st["totalSchematics"] == st["indexedSchematics"]
    assert st["supportedBoardCount"] == st["supportedBoardsCount"]
    assert "folders" in st
    assert "localOllamaAvailable" in st

    ecid = "0x001E008C26D30026"
    attempt_meta = asyncio.run(
        server_mod.device_db.start_attempt_log(
            ecid=ecid,
            action="restore",
            job_id="job-ai-srv-1",
            tool_used="cfgutil",
            ipsw_filename="iBridge2,12_9.4.ipsw",
        )
    )
    ai_report = server_mod.analyze_failed_device_offline(
        log_text="AMRestoreErrorDomain 4010 RestoreOS device removed before restored completed\nupdate_aht: ipd failed 0xE00002C0 checkpoint 0x130C",
        device={
            "ecid": ecid,
            "productType": "iBridge2,12",
            "boardConfig": "j140aap",
            "chipId": "0x8012",
            "boardId": "0x37",
        },
        data_dir=server_mod.DATA_DIR,
    )
    asyncio.run(
        server_mod.device_db.finalize_attempt_log(
            ecid=ecid,
            attempt_meta=attempt_meta,
            action="restore",
            passed=False,
            summary="Erase & Restore failed via cfgutil (rc=1)",
            tool_used="cfgutil",
            failure_reason="AMRestoreErrorDomain 4010",
            ipsw_filename="iBridge2,12_9.4.ipsw",
            ai_board_analysis=ai_report,
            post_restore_verification={
                "status": "recovery_fallback",
                "label": "Reverted to Recovery Mode",
                "detail": "Target re-enumerated in Recovery (0x1281).",
                "observedMode": "Recovery",
                "elapsedSeconds": 5.2,
            },
        )
    )

    rep = client.get(f"/api/devices/{ecid}/service-report")
    assert rep.status_code == 200
    assert "Offline AI Board" in rep.text
    assert "820-01521" in rep.text
    assert "PPBUS_G3H" in rep.text
    assert "Post-Restore Boot Verification Watchdog" in rep.text


def test_tauri_and_xcode_bundle_manifests_include_all_local_backend_packages():
    """Every local Python package under backend/ imported by server.py MUST be bundled in Tauri & Xcode .app."""
    import ast
    import json
    from pathlib import Path

    repo_root = Path(__file__).resolve().parents[2]
    backend_dir = repo_root / "backend"
    server_ast = ast.parse((backend_dir / "server.py").read_text(encoding="utf-8"))

    local_pkgs = {
        p.name
        for p in backend_dir.iterdir()
        if p.is_dir() and (p / "__init__.py").is_file() and p.name != "tests"
    }
    imported_local_pkgs: set[str] = set()
    for node in ast.walk(server_ast):
        if isinstance(node, ast.ImportFrom) and node.module:
            top = node.module.split(".")[0]
            if top in local_pkgs:
                imported_local_pkgs.add(top)
        elif isinstance(node, ast.Import):
            for alias in node.names:
                top = alias.name.split(".")[0]
                if top in local_pkgs:
                    imported_local_pkgs.add(top)

    assert {"core", "routers"}.issubset(imported_local_pkgs)

    tauri_conf = json.loads((repo_root / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))
    resources = tauri_conf["bundle"]["resources"]
    build_script = (repo_root / "build_macos_apps.sh").read_text(encoding="utf-8")

    for pkg in sorted(imported_local_pkgs):
        assert any(f"backend/{pkg}/" in r for r in resources), (
            f"Local backend package '{pkg}' is imported by server.py but missing from src-tauri/tauri.conf.json bundle.resources!"
        )
        assert f"backend/{pkg}" in build_script, (
            f"Local backend package '{pkg}' is imported by server.py but missing from build_macos_apps.sh!"
        )


def test_serial_usb_probe_endpoints_and_safety_guards(server_mod, client):
    """POST /api/serial/usb-probe executes USB-C DFU port probes, blocks active probes during restore (409), and blocks VDM on Intel T2 (400)."""
    server_mod.state["demo_mode"] = True
    server_mod.state["active_job"] = None
    server_mod.state["demo_devices"] = [
        {
            "ecid": "0x001E008C26D30026",
            "productType": "Mac15,6",
            "boardConfig": "j514sap",
            "chipId": "0x6030",
            "boardId": "0x0A",
            "architecture": "apple_silicon",
            "mode": "DFU",
        }
    ]

    # Passive read-only probe succeeds
    r_io = client.post("/api/serial/usb-probe", json={"probe": "ioreg_usb_tree"})
    assert r_io.status_code == 200
    b_io = r_io.json()
    assert b_io["ok"] is True
    assert b_io["passive"] is True
    assert len(b_io["lines"]) >= 1

    # Active BootROM probe succeeds when no restore job is running
    r_ir = client.post("/api/serial/usb-probe", json={"probe": "irecovery_bootrom"})
    assert r_ir.status_code == 200
    assert r_ir.json()["passive"] is False
    assert "CPID" in r_ir.json()["output"]

    # While a restore job is running: active probe MUST be blocked (HTTP 409), passive probe STILL allowed (HTTP 200)
    server_mod.state["active_job"] = {
        "jobId": "job-usb-guard",
        "ecid": "0x001E008C26D30026",
        "mode": "restore",
        "status": "running",
    }
    try:
        r_blocked = client.post("/api/serial/usb-probe", json={"probe": "irecovery_bootrom"})
        assert r_blocked.status_code == 409

        r_passive_ok = client.post("/api/serial/usb-probe", json={"probe": "ncm_restore_stats"})
        assert r_passive_ok.status_code == 200
        assert "anri0" in r_passive_ok.json()["output"]
    finally:
        server_mod.state["active_job"] = None

    # On Intel T2 target, Apple Silicon VDM probes MUST be blocked (HTTP 400)
    server_mod.state["demo_devices"] = [
        {
            "ecid": "0x001C88407F2A0918",
            "productType": "iBridge2,12",
            "boardConfig": "j140aap",
            "chipId": "0x8012",
            "boardId": "0x37",
            "architecture": "ibridge_t2",
            "mode": "DFU",
        }
    ]
    r_vdm_t2 = client.post(
        "/api/serial/usb-probe",
        json={"probe": "vdm_serial_enable", "ecid": "0x001C88407F2A0918"},
    )
    assert r_vdm_t2.status_code == 400


def test_tauri_csp_allows_inline_localhost_pdf_schematics():
    """Tauri security CSP must permit frame-src and object-src for local 127.0.0.1:8765 PDF schematic previews."""
    import json
    from pathlib import Path

    repo_root = Path(__file__).resolve().parents[2]
    tauri_conf = json.loads((repo_root / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))
    csp = tauri_conf["app"]["security"]["csp"]
    assert "frame-src" in csp and "http://127.0.0.1:8765" in csp
    assert "object-src" in csp


def test_pure_usbc_cable_stream_modes_work_on_both_intel_t2_and_apple_silicon(server_mod, client):
    """All 4 pure USB-C cable-only stream modes work with zero extra hardware on BOTH Intel T2 and Apple Silicon."""
    server_mod.state["demo_mode"] = True
    server_mod.state["active_job"] = None
    t2_ecid = "0x001C88407F2A0918"
    as_ecid = "0x000F9210A47B1104"

    for ecid in (t2_ecid, as_ecid):
        for mode in ("usbc_dfu_stream", "usbc_port_watch", "ibridge_tail_stream", "iboot_usb_console"):
            r = client.post("/api/serial/start", json={"mode": mode, "ecid": ecid})
            assert r.status_code == 200, f"Expected 200 for {mode} on {ecid}, got {r.status_code}: {r.text}"
            body = r.json()
            assert body["ok"] is True
            assert body["mode"] == mode
            assert body["logFile"].endswith(".log")
            client.post("/api/serial/stop")

    # During an active restore: passive usbc_dfu_stream stays allowed (200), active iboot_usb_console is blocked (409)
    server_mod.state["active_job"] = {
        "jobId": "job-stream-guard",
        "ecid": t2_ecid,
        "mode": "restore",
        "status": "running",
    }
    try:
        r_passive = client.post("/api/serial/start", json={"mode": "usbc_dfu_stream", "ecid": t2_ecid})
        assert r_passive.status_code == 200
        client.post("/api/serial/stop")

        r_blocked = client.post("/api/serial/start", json={"mode": "iboot_usb_console", "ecid": t2_ecid})
        assert r_blocked.status_code == 409
    finally:
        server_mod.state["active_job"] = None
        client.post("/api/serial/stop")


def test_iboot_usb_console_interactive_send_and_security_guards(server_mod, client, monkeypatch):
    """Interactive pure USB-C iBoot console routes allow-listed commands to irecovery -g/-c and blocks unsafe inputs/active restores."""
    server_mod.state["demo_mode"] = True
    server_mod.state["active_job"] = None

    r_start = client.post("/api/serial/start", json={"mode": "iboot_usb_console", "ecid": "0x000F9210A47B1104"})
    assert r_start.status_code == 200

    # Valid allow-listed commands succeed
    r_ok = client.post("/api/serial/send", json={"command": "getenv boot-args"})
    assert r_ok.status_code == 200
    assert r_ok.json()["ok"] is True
    assert "boot-args" in r_ok.json()["output"]

    r_set = client.post("/api/serial/send", json={"command": "setenv auto-boot true"})
    assert r_set.status_code == 200

    # Unsafe / non-allow-listed / shell-injection commands MUST return HTTP 400
    for bad_cmd in ("rm -rf /; reboot", "getenv boot-args | cat", "gobble", "setenv boot-args ", "nand_erase"):
        r_bad = client.post("/api/serial/send", json={"command": bad_cmd})
        assert r_bad.status_code == 400, f"Expected HTTP 400 for unsafe iBoot command {bad_cmd!r}"

    # Active restore guard MUST return HTTP 409
    server_mod.state["active_job"] = {
        "jobId": "job-iboot-tx-guard",
        "ecid": "0x000F9210A47B1104",
        "mode": "revive",
        "status": "running",
    }
    try:
        r_guard = client.post("/api/serial/send", json={"command": "getenv auto-boot"})
        assert r_guard.status_code == 409
    finally:
        server_mod.state["active_job"] = None

    # Live macOS routing: getenv <var> -> irecovery -g <var>; saveenv -> irecovery -c saveenv
    cmd_calls: list[list[str]] = []

    async def fake_run_cmd(args, timeout=10.0):
        cmd_calls.append(list(args))
        if "-g" in args:
            return 0, "-v keepsyms=1", ""
        return 0, "saved", ""

    monkeypatch.setattr(server_mod, "IS_MACOS", True)
    monkeypatch.setattr(server_mod, "run_cmd", fake_run_cmd)
    monkeypatch.setattr(
        server_mod,
        "resolve_tool_binary",
        lambda name: "/opt/homebrew/bin/irecovery" if name == "irecovery" else None,
    )
    server_mod.state["demo_mode"] = False
    server_mod.state["serial_active"] = True
    server_mod.state["serial_mode"] = "iboot_usb_console"

    r_live_g = client.post("/api/serial/send", json={"command": "getenv boot-args"})
    assert r_live_g.status_code == 200
    assert cmd_calls[-1] == ["/opt/homebrew/bin/irecovery", "-g", "boot-args"]

    r_live_c = client.post("/api/serial/send", json={"command": "saveenv"})
    assert r_live_c.status_code == 200
    assert cmd_calls[-1] == ["/opt/homebrew/bin/irecovery", "-c", "saveenv"]

    client.post("/api/serial/stop")


def test_new_pure_usbc_cable_probes_and_helpers(server_mod, client):
    """All 6 new pure USB-C cable probes work cleanly with strict passive vs active restore guards and checkpoint hints."""
    server_mod.state["demo_mode"] = True
    server_mod.state["active_job"] = None

    # All 6 new probes succeed when idle
    passive_new = ("amp_unified_log_pull", "usb_kernel_events_pull", "checkpoint_timeline_pull", "panic_crash_logs_pull")
    for probe in passive_new:
        r = client.post("/api/serial/usb-probe", json={"probe": probe})
        assert r.status_code == 200, f"Failed {probe}: {r.text}"
        body = r.json()
        assert body["ok"] is True
        assert body["passive"] is True
        assert len(body["lines"]) >= 1

    r_env = client.post("/api/serial/usb-probe", json={"probe": "iboot_env_pull"})
    assert r_env.status_code == 200
    assert r_env.json()["passive"] is False
    assert "auto-boot" in r_env.json()["output"]

    r_cmd = client.post("/api/serial/usb-probe", json={"probe": "iboot_cmd_exec", "arg": "printenv"})
    assert r_cmd.status_code == 200
    assert r_cmd.json()["passive"] is False

    # Shell injection via iboot_cmd_exec arg MUST fail with HTTP 400
    r_inj = client.post("/api/serial/usb-probe", json={"probe": "iboot_cmd_exec", "arg": "getenv; id"})
    assert r_inj.status_code == 400

    # During active restore: 4 passive probes still HTTP 200, 2 active iBoot probes blocked with HTTP 409
    server_mod.state["active_job"] = {
        "jobId": "job-new-probes",
        "ecid": "0x001C88407F2A0918",
        "mode": "restore",
        "status": "running",
    }
    try:
        for probe in passive_new:
            assert client.post("/api/serial/usb-probe", json={"probe": probe}).status_code == 200
        assert client.post("/api/serial/usb-probe", json={"probe": "iboot_env_pull"}).status_code == 409
        assert client.post("/api/serial/usb-probe", json={"probe": "iboot_cmd_exec", "arg": "getenv"}).status_code == 409
    finally:
        server_mod.state["active_job"] = None

    # Verify ioreg snapshot parser & checkpoint timeline decoder directly
    sample_ioreg = """
    +-o Apple Mobile Device (Recovery Mode)@01100000 <class IOUSBHostDevice>
      {
        "idVendor" = 1452
        "idProduct" = 4737
        "locationID" = 17825792
        "Device Speed" = 2
        "USB Serial Number" = "CPID:8012 CPRV:10 CPFM:03 SCEP:01 BDID:37 ECID:001C88407F2A0918"
      }
    """
    snaps = server_mod._parse_ioreg_apple_usb_snapshot(sample_ioreg)
    assert len(snaps) == 1
    assert snaps[0]["pidHex"] == "0x1281"
    assert "Recovery" in snaps[0]["modeLabel"]
    assert "480 Mbps" in snaps[0]["speed"]
    assert "CPID:8012" in snaps[0]["serialString"]

    timeline = server_mod._extract_checkpoint_timeline(
        "Started checkpoint id: 0x60E (update_NAND_firmware)\n"
        "update_aht failed at 0x130C status 0xE00002C0\n"
        "Completed checkpoint 0x132F (await_update_se)\n"
    )
    assert len(timeline) == 3
    assert "PP2V5_NAND" in timeline[0]
    assert "Trackpad / IPD" in timeline[1]
    assert "Stockholm Secure Element" in timeline[2]
