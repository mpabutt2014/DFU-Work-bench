from __future__ import annotations

import sys
import zlib
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

REPO_ROOT = str(Path(__file__).resolve().parents[2])
if REPO_ROOT not in sys.path:
    sys.path.insert(0, REPO_ROOT)

from backend.core.board_catalog import APPLE_BOARD_CATALOG
from backend.core.offline_ai_brain import (
    ENGINE_NAME,
    LOGIC_BOARD_MAP,
    SchematicLibrary,
    _extract_pdf_pages_pure_python,
    analyze_failed_device_offline,
    resolve_logic_board_identity,
)
from backend.routers.ai_brain import configure_ai_router, router as ai_brain_router


def _build_flate_pdf(page_texts: list[str]) -> bytes:
    """
    Build a valid multi-page PDF 1.4 document with FlateDecode-compressed content streams
    using both Tj and TJ operators so pure-Python PDF extraction is thoroughly verified.
    """
    objects: list[tuple[int, bytes]] = []
    # Obj 1: Catalog, Obj 2: Pages, Obj 3: Font
    page_ids: list[int] = []
    next_id = 4
    page_content_pairs: list[tuple[int, int, bytes]] = []
    for idx, txt in enumerate(page_texts):
        page_id = next_id
        content_id = next_id + 1
        next_id += 2
        page_ids.append(page_id)
        escaped = txt.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
        lines = escaped.splitlines()
        ops: list[str] = ["BT", "/F1 10 Tf", "36 750 Td"]
        for li, line in enumerate(lines):
            if idx % 2 == 0 or li % 2 == 0:
                ops.append(f"({line}) Tj 0 -14 Td")
            else:
                # Exercise TJ array with kerning
                mid = max(1, len(line) // 2)
                ops.append(f"[({line[:mid]}) -20 ({line[mid:]})] TJ 0 -14 Td")
        ops.append("ET")
        raw_stream = "\n".join(ops).encode("latin-1")
        compressed = zlib.compress(raw_stream)
        page_content_pairs.append((page_id, content_id, compressed))

    kids_str = " ".join(f"{pid} 0 R" for pid in page_ids).encode("ascii")
    objects.append((1, b"<< /Type /Catalog /Pages 2 0 R >>"))
    objects.append((2, b"<< /Type /Pages /Kids [ " + kids_str + b" ] /Count " + str(len(page_ids)).encode("ascii") + b" >>"))
    objects.append((3, b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"))

    for pid, cid, comp in page_content_pairs:
        page_dict = (
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            f"/Resources << /Font << /F1 3 0 R >> >> /Contents {cid} 0 R >>"
        ).encode("ascii")
        stream_obj = (
            f"<< /Length {len(comp)} /Filter /FlateDecode >>\nstream\n".encode("ascii")
            + comp
            + b"\nendstream"
        )
        objects.append((pid, page_dict))
        objects.append((cid, stream_obj))

    buf = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets: dict[int, int] = {}
    for oid, body in objects:
        offsets[oid] = len(buf)
        buf.extend(f"{oid} 0 obj\n".encode("ascii"))
        buf.extend(body)
        buf.extend(b"\nendobj\n")

    xref_pos = len(buf)
    total_objs = len(objects) + 1
    buf.extend(f"xref\n0 {total_objs}\n".encode("ascii"))
    buf.extend(b"0000000000 65535 f \n")
    for oid in range(1, total_objs):
        buf.extend(f"{offsets[oid]:010d} 00000 n \n".encode("ascii"))
    buf.extend(
        f"trailer\n<< /Size {total_objs} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("ascii")
    )
    return bytes(buf)


def _sample_820_01521_pdf() -> bytes:
    return _build_flate_pdf(
        [
            "APPLE CONFIDENTIAL SCHEMATIC 820-01521 J140A A1932 MacBook Air 13 Retina T2",
            "PAGE 2 CHARGER POWER U7000 ISL9240 PPBUS_G3H PP3V3_G3H_RTC F7000 U3100 CD3215",
            "PAGE 3 TRACKPAD IPD FLEX CONNECTOR J6700 PP3V3_S4_TPAD PP5V_S4_TPAD SPI_IPD_MOSI SPI_IPD_CLK",
            "PAGE 4 T2 PMU U7800 PP1V8_SLPS2R PP1V8_AWAKE PP0V8_SLPS2R U6100 SPI_BIOS_CLK",
        ]
    )


def _sample_820_02016_brd() -> str:
    return "\n".join(
        [
            "# Boardview 820-02016 A2337 J313 MacBook Air M1",
            "PARTS:",
            "U8600 NAND_FLASH_256G",
            "U7700 MPMU_338S00739",
            "U8100 SPMU_338S00740",
            "U5200 CD3217B12",
            "U5700 ISL9240",
            "NETS:",
            "PP2V5_NAND_SSD0 U8600.A1 U7700.B4",
            "P2V5_NAND U8600.A2 C8601.1",
            "PP0V9_SSD0 U8600.C3 U7700.D2",
            "PP1V8_SSD0 U8600.E1 U7700.F5",
            "PPBUS_AON U5700.L1 U7700.A1",
            "PP3V8_AON U5700.B2 U7700.G3",
            "PP1V25_S2 U7700.H4 U8100.K1",
            "PPVDD_SOC_S1 U8100.M2",
        ]
    )


# ------------------------------------------------------------------------------
# 1. Logic Board Knowledge Base & Resolution Tests
# ------------------------------------------------------------------------------
def test_every_board_catalog_entry_mapped_in_logic_board_map():
    for (_cpid, _bdid), entry in APPLE_BOARD_CATALOG.items():
        bc = entry["boardConfig"].lower()
        assert bc in LOGIC_BOARD_MAP, f"Missing LOGIC_BOARD_MAP entry for {bc}"
        mapped = LOGIC_BOARD_MAP[bc]
        assert mapped["boardNumbers"], f"Missing 820-XXXXX for {bc}"
        assert mapped["modelNumbers"], f"Missing AXXXX for {bc}"
        assert mapped["codename"], f"Missing codename for {bc}"


def test_resolve_logic_board_identity_major_models():
    a1932 = resolve_logic_board_identity(chip_id="0x8012", board_id="0x37")
    assert a1932["boardConfig"] == "j140aap"
    assert "820-01521" in a1932["boardNumbers"]
    assert "A1932" in a1932["modelNumbers"]
    assert a1932["codename"] == "J140A"
    assert a1932["architecture"] == "ibridge_t2"

    a2337 = resolve_logic_board_identity(product_type="MacBookAir10,1")
    assert a2337["boardConfig"] == "j313ap"
    assert "820-02016" in a2337["boardNumbers"]
    assert "A2337" in a2337["modelNumbers"]
    assert a2337["codename"] == "J313"
    assert a2337["architecture"] == "apple_silicon"

    a2442 = resolve_logic_board_identity(board_config="j314sap")
    assert "820-02098" in a2442["boardNumbers"]
    assert "A2442" in a2442["modelNumbers"]
    assert a2442["codename"] == "J314"

    a3113 = resolve_logic_board_identity(chip_id="0x8122", board_id="0x28")
    assert a3113["boardConfig"] == "j613ap"
    assert "820-03115" in a3113["boardNumbers"]
    assert "A3113" in a3113["modelNumbers"]
    assert a3113["codename"] == "J613"

    # Resolve directly from raw restore log text
    from_log = resolve_logic_board_identity(
        log_text="found device map entry: boardConfig=j152fap product=iBridge2,14"
    )
    assert "820-01700" in from_log["boardNumbers"]
    assert "A2141" in from_log["modelNumbers"]
    assert from_log["codename"] == "J152F"


# ------------------------------------------------------------------------------
# 2. Pure-Python PDF Extractor, Boardview Parser & SchematicLibrary Indexing
# ------------------------------------------------------------------------------
def test_pure_python_flate_pdf_extraction_and_boardview_indexing(tmp_path: Path):
    pdf_bytes = _sample_820_01521_pdf()
    pages = _extract_pdf_pages_pure_python(pdf_bytes)
    assert len(pages) == 4
    assert "820-01521" in pages[0]
    assert "U7000" in pages[1] and "PPBUS_G3H" in pages[1]
    assert "J6700" in pages[2] and "PP3V3_S4_TPAD" in pages[2]
    assert "U7800" in pages[3] and "PP1V8_SLPS2R" in pages[3]

    lib = SchematicLibrary(tmp_path)
    (lib.vault_dir / "820-01521_J140A_A1932.pdf").write_bytes(pdf_bytes)
    (lib.vault_dir / "820-02016_A2337_J313.brd").write_text(_sample_820_02016_brd(), encoding="utf-8")

    indexed = lib.refresh_index()
    assert len(indexed) == 2
    assert lib.index_file.is_file()

    pdf_entry = next(e for e in indexed if e["format"] == "pdf")
    assert pdf_entry["pageCount"] == 4
    assert "820-01521" in pdf_entry["boardNumbers"]
    assert "A1932" in pdf_entry["modelNumbers"]
    assert "J6700" in pdf_entry["components"]
    assert "PP3V3_S4_TPAD" in pdf_entry["nets"]

    brd_entry = next(e for e in indexed if e["format"] == "brd")
    assert "820-02016" in brd_entry["boardNumbers"]
    assert "A2337" in brd_entry["modelNumbers"]
    assert "PP2V5_NAND_SSD0" in brd_entry["nets"]
    assert "U8600" in brd_entry["components"]

    # Reload library from disk cache and verify cached entries load cleanly
    lib2 = SchematicLibrary(tmp_path)
    assert len(lib2.list_schematics()) == 2


# ------------------------------------------------------------------------------
# 3. End-to-End Offline AI Diagnosis & Automatic Schematic Localization
# ------------------------------------------------------------------------------
def test_offline_ai_error_4010_and_0x130c_ipd_a1932(tmp_path: Path):
    lib = SchematicLibrary(tmp_path)
    (lib.vault_dir / "820-01521_J140A_A1932.pdf").write_bytes(_sample_820_01521_pdf())
    (lib.vault_dir / "820-02016_A2337_J313.brd").write_text(_sample_820_02016_brd(), encoding="utf-8")

    log_text = "\n".join(
        [
            "found device map entry: boardConfig=j140aap",
            "Started checkpoint id: 0x130C (update_aht)",
            "ipd update failed with status 0xE00002C0",
            "RestoreOS device removed before restored completed",
            "AMRestoreErrorDomain error 4010",
        ]
    )
    report = analyze_failed_device_offline(
        log_text=log_text,
        device={"chipId": "0x8012", "boardId": "0x37", "ecid": "0x001C88407F2A0918"},
        data_dir=tmp_path,
        schematic_library=lib,
    )

    assert report["engine"] == ENGINE_NAME
    assert report["offlineOnly"] is True
    assert report["severity"] == "critical"
    assert report["confidence"] >= 88
    assert report["deviceSummary"]["boardConfig"] == "j140aap"
    assert "820-01521" in report["deviceSummary"]["boardNumbers"]
    assert report["primaryFault"]["subsystem"] == "ipd_aht_trackpad"
    assert "0x130C" in report["primaryFault"]["checkpoints"]
    assert "4010" in report["primaryFault"]["errorCodes"]

    # Automatic schematic pull must pick ONLY 820-01521 (not wrong-board 820-02016)
    matches = report["schematicMatches"]
    assert len(matches) == 1
    top = matches[0]
    assert top["filename"] == "820-01521_J140A_A1932.pdf"
    assert "820-01521" in top["matchedBoards"]
    page_nums = [p["page"] for p in top["pages"]]
    assert 3 in page_nums  # J6700 / PP3V3_S4_TPAD page
    p3 = next(p for p in top["pages"] if p["page"] == 3)
    assert "J6700" in p3["matchedComponents"]
    assert "PP3V3_S4_TPAD" in p3["matchedNets"]
    assert any(r["rail"] == "PP3V3_S4_TPAD" for r in report["railMeasurements"])
    assert len(report["diagnosticSteps"]) >= 2


def test_offline_ai_error_4013_ans2_nand_apple_silicon_a2337(tmp_path: Path):
    lib = SchematicLibrary(tmp_path)
    (lib.vault_dir / "820-01521_J140A_A1932.pdf").write_bytes(_sample_820_01521_pdf())
    (lib.vault_dir / "820-02016_A2337_J313.brd").write_text(_sample_820_02016_brd(), encoding="utf-8")

    log_text = "\n".join(
        [
            "Started checkpoint id: 0x60E (update_NAND_firmware)",
            "ANS2 NVMe controller failed to initialize NAND storage",
            "AMRestoreErrorDomain error 4013",
        ]
    )
    report = analyze_failed_device_offline(
        log_text=log_text,
        device={"productType": "MacBookAir10,1", "boardConfig": "j313ap"},
        data_dir=tmp_path,
        schematic_library=lib,
    )

    assert report["severity"] == "critical"
    assert report["deviceSummary"]["architecture"] == "apple_silicon"
    assert "820-02016" in report["deviceSummary"]["boardNumbers"]
    assert report["primaryFault"]["subsystem"] == "nand_ans2_storage"
    assert "4013" in report["primaryFault"]["errorCodes"]

    matches = report["schematicMatches"]
    assert len(matches) == 1
    assert matches[0]["filename"] == "820-02016_A2337_J313.brd"
    assert "PP2V5_NAND_SSD0" in matches[0]["allMatchedNets"]
    assert "U8600" in matches[0]["allMatchedComponents"]
    assert "U7700" in matches[0]["allMatchedComponents"]


def test_offline_ai_benign_amp_lines_do_not_false_trigger(tmp_path: Path):
    benign_log = "\n".join(
        [
            "Failed to copy env variable, error:21",
            "command device request for 'getenv boot-stage' failed: 2008",
            "error setting interface's alternate setting: 2001 (expected, not fatal)",
            "failed to parse version property: 1, error:1",
        ]
    )
    report = analyze_failed_device_offline(
        log_text=benign_log,
        device={"boardConfig": "j313ap"},
        data_dir=tmp_path,
    )
    assert report["primaryFault"]["subsystem"] == "general_dfu_triage"
    assert "21" not in report["primaryFault"]["errorCodes"]


def test_offline_ai_usb_pd_5v_stuck_and_stockholm_and_macefi(tmp_path: Path):
    pd_report = analyze_failed_device_offline(
        device={"boardConfig": "j140aap"},
        usb_pd_metrics={"voltageV": 5.02, "currentA": 0.03, "powerW": 0.15},
        data_dir=tmp_path,
    )
    assert pd_report["primaryFault"]["subsystem"] == "usb_pd_power"
    assert pd_report["confidence"] >= 85

    se_report = analyze_failed_device_offline(
        log_text="Started checkpoint id: 0x132F (await_update_se)\nStockholm SE,Ticket personalization failed Error 53",
        device={"boardConfig": "j152fap"},
        data_dir=tmp_path,
    )
    assert se_report["primaryFault"]["subsystem"] == "stockholm_se"

    efi_report = analyze_failed_device_offline(
        log_text="Started checkpoint id: 0x667 (wait_for_macefi_firmware_update)\nMacEFI SPI ROM verify failed",
        device={"boardConfig": "j140aap"},
        data_dir=tmp_path,
    )
    assert efi_report["primaryFault"]["subsystem"] == "macefi_spi"


# ------------------------------------------------------------------------------
# 4. FastAPI Router Endpoints & Security Tests
# ------------------------------------------------------------------------------
class _MockDeviceDB:
    def __init__(self) -> None:
        self._records: dict[str, dict[str, Any]] = {
            "0x001C88407F2A0918": {
                "ecid": "0x001C88407F2A0918",
                "productType": "iBridge2,8",
                "boardConfig": "j140aap",
                "chipId": "0x8012",
                "boardId": "0x37",
                "modelName": 'MacBook Air 13" Retina (2018–2019, T2)',
            }
        }
        self._logs: dict[str, str] = {
            "0x001C88407F2A0918": "AMRestoreErrorDomain error 4010\nRestoreOS device removed before restored completed\n"
        }

    async def get_record(self, ecid: str) -> dict[str, Any] | None:
        return self._records.get(ecid)

    async def read_session_log(self, ecid: str) -> dict[str, Any]:
        return {"ecid": ecid, "content": self._logs.get(ecid, "")}


@pytest.fixture()
def ai_client(tmp_path: Path):
    app = FastAPI()
    mock_state: dict[str, Any] = {
        "demo_mode": False,
        "devices": [
            {
                "ecid": "0x001C88407F2A0918",
                "chipId": "0x8012",
                "boardId": "0x37",
                "boardConfig": "j140aap",
            }
        ],
    }
    mock_db = _MockDeviceDB()

    def _mock_ibridge_reader() -> str:
        return "Started checkpoint id: 0x130C (update_aht)\nipd update failed 0xE00002C0\n"

    configure_ai_router(
        data_dir_fn=lambda: tmp_path,
        state_ref=mock_state,
        device_db_ref=mock_db,
        ibridge_log_reader_fn=_mock_ibridge_reader,
    )
    app.include_router(ai_brain_router)
    with TestClient(app) as client:
        yield client, tmp_path


def test_ai_router_full_lifecycle_and_security(ai_client):
    client, tmp_path = ai_client

    # 1. Status & Boards
    r_status = client.get("/api/ai/status")
    assert r_status.status_code == 200
    st = r_status.json()
    assert st["ready"] is True
    assert st["offlineOnly"] is True
    assert st["supportedBoardsCount"] >= len(APPLE_BOARD_CATALOG)

    r_boards = client.get("/api/ai/boards", params={"q": "820-01521"})
    assert r_boards.status_code == 200
    assert r_boards.json()["count"] == 1
    assert r_boards.json()["boards"][0]["boardConfig"] == "j140aap"

    # 2. Upload valid PDF schematic
    pdf_bytes = _sample_820_01521_pdf()
    r_up = client.post(
        "/api/ai/schematics/upload",
        files={"file": ("820-01521_J140A_A1932.pdf", pdf_bytes, "application/pdf")},
    )
    assert r_up.status_code == 200
    up_body = r_up.json()
    assert up_body["ok"] is True
    assert up_body["schematic"]["pageCount"] == 4
    assert "820-01521" in up_body["schematic"]["boardNumbers"]

    # 3. List & serve file inline
    r_list = client.get("/api/ai/schematics")
    assert r_list.status_code == 200
    assert r_list.json()["count"] == 1

    r_file = client.get("/api/ai/schematics/file/820-01521_J140A_A1932.pdf")
    assert r_file.status_code == 200
    assert r_file.headers["content-type"].startswith("application/pdf")
    assert "inline" in r_file.headers["content-disposition"].lower()
    assert r_file.content == pdf_bytes

    # 4. Add external local schematic folder & verify indexing + file serve
    ext_folder = tmp_path / "my_local_schematics"
    ext_folder.mkdir()
    (ext_folder / "820-02016_A2337_J313.brd").write_text(_sample_820_02016_brd(), encoding="utf-8")

    r_add = client.post("/api/ai/schematics/folders", json={"action": "add", "path": str(ext_folder)})
    assert r_add.status_code == 200
    assert r_add.json()["totalIndexed"] == 2

    r_folders = client.get("/api/ai/schematics/folders")
    assert r_folders.status_code == 200
    assert len(r_folders.json()["folders"]) == 1
    assert r_folders.json()["folders"][0]["fileCount"] == 1

    r_ext_file = client.get("/api/ai/schematics/file/820-02016_A2337_J313.brd")
    assert r_ext_file.status_code == 200
    assert "PP2V5_NAND_SSD0" in r_ext_file.text

    # 5. Block protected system directories
    for forbidden in ("/System", "/etc", "/usr", "/bin", "/private/var/db"):
        r_bad_dir = client.post("/api/ai/schematics/folders", json={"action": "add", "path": forbidden})
        assert r_bad_dir.status_code == 400

    # 6. Auto-pull analyze by ECID (pulls state + device_db session log + iBridgeUpdater log)
    r_analyze = client.post("/api/ai/analyze", json={"ecid": "0x001C88407F2A0918"})
    assert r_analyze.status_code == 200
    diag = r_analyze.json()
    assert diag["primaryFault"]["subsystem"] == "ipd_aht_trackpad"
    assert "4010" in diag["primaryFault"]["errorCodes"]
    assert "0x130C" in diag["primaryFault"]["checkpoints"]
    assert len(diag["schematicMatches"]) == 1
    assert diag["schematicMatches"][0]["filename"] == "820-01521_J140A_A1932.pdf"
    assert any(p["page"] == 3 for p in diag["schematicMatches"][0]["pages"])

    # 7. Path-traversal & bad extension rejection across upload, serve, delete
    r_trav_up = client.post(
        "/api/ai/schematics/upload",
        files={"file": ("../escape.pdf", pdf_bytes, "application/pdf")},
    )
    assert r_trav_up.status_code == 400

    r_bad_ext = client.post(
        "/api/ai/schematics/upload",
        files={"file": ("malware.exe", b"MZ", "application/octet-stream")},
    )
    assert r_bad_ext.status_code == 400

    r_trav_get = client.get("/api/ai/schematics/file/..%2F..%2Fetc%2Fpasswd")
    assert r_trav_get.status_code == 400

    r_trav_del = client.delete("/api/ai/schematics/..%2Fsecret.pdf")
    assert r_trav_del.status_code == 400

    # 8. Remove folder & delete vault schematic
    r_rem = client.post("/api/ai/schematics/folders", json={"action": "remove", "path": str(ext_folder)})
    assert r_rem.status_code == 200
    assert r_rem.json()["totalIndexed"] == 1

    r_del = client.delete("/api/ai/schematics/820-01521_J140A_A1932.pdf")
    assert r_del.status_code == 200
    assert r_del.json()["indexedCount"] == 0

    r_del_again = client.delete("/api/ai/schematics/820-01521_J140A_A1932.pdf")
    assert r_del_again.status_code == 404


def test_offline_ai_t2_bridgeos_tss_and_kernel_panic_domains(tmp_path: Path):
    # Error 75 / 78 T2 BridgeOS
    t2_rep = analyze_failed_device_offline(
        log_text="AMRestoreErrorDomain error 75: bridgeOS RecoveryOS keybag failed",
        device={"boardConfig": "j132ap"},
        data_dir=tmp_path,
    )
    assert t2_rep["primaryFault"]["subsystem"] == "t2_bridgeos_recovery"
    assert "820-00850" in t2_rep["deviceSummary"]["boardNumbers"]
    assert "A1989" in t2_rep["deviceSummary"]["modelNumbers"]

    # Error 3194 / TSS signing
    tss_rep = analyze_failed_device_offline(
        log_text="TSS personalization failed contacting gs.apple.com Error 3194",
        device={"boardConfig": "j613ap"},
        data_dir=tmp_path,
    )
    assert tss_rep["primaryFault"]["subsystem"] == "host_tss_usb_retimer"
    assert "3194" in tss_rep["primaryFault"]["errorCodes"]

    # Kernel Panic / UART PMGR watchdog
    panic_rep = analyze_failed_device_offline(
        panic_text="panic(cpu 0 caller 0xfffffe001234): AppleSMC PMGR watchdog timeout on i2c0",
        device={"boardConfig": "j314sap"},
        data_dir=tmp_path,
    )
    assert panic_rep["primaryFault"]["subsystem"] == "kernel_panic_uart"
    assert panic_rep["severity"] == "critical"
    assert "820-02098" in panic_rep["deviceSummary"]["boardNumbers"]


def test_strict_single_schematic_lock_persistence_preview_and_search(ai_client):
    """Clicking a schematic persists it in Application Support prefs, previews rails/ICs, searches nets, and locks AI analysis strictly to that file."""
    client, tmp_path = ai_client
    pdf_bytes = _sample_820_01521_pdf()

    # Upload 2 distinct board schematics into persistent vault
    r1 = client.post(
        "/api/ai/schematics/upload",
        files={"file": ("820-01521_J140A_A1932.pdf", pdf_bytes, "application/pdf")},
    )
    assert r1.status_code == 200
    r2 = client.post(
        "/api/ai/schematics/upload",
        files={"file": ("820-02016_A2337_J313.brd", _sample_820_02016_brd().encode("utf-8"), "text/plain")},
    )
    assert r2.status_code == 200

    # Lock active schematic via POST /api/ai/schematics/active
    r_act = client.post("/api/ai/schematics/active", json={"filename": "820-01521_J140A_A1932.pdf"})
    assert r_act.status_code == 200
    act_body = r_act.json()
    assert act_body["ok"] is True
    assert act_body["activeSchematic"] == "820-01521_J140A_A1932.pdf"
    assert "PP3V3_S4_TPAD" in act_body["details"]["powerRails"]
    assert "J6700" in act_body["details"]["keyComponents"]

    # Verify persistence in GET /api/ai/status & prefs file
    r_st = client.get("/api/ai/status")
    assert r_st.status_code == 200
    st = r_st.json()
    assert st["activeSchematic"] == "820-01521_J140A_A1932.pdf"
    assert st["vaultStorageMode"] == "application_support_persistent"
    assert (tmp_path / "ai_brain_prefs.json").is_file()

    # Verify preview endpoint
    r_prev = client.get("/api/ai/schematics/preview/820-01521_J140A_A1932.pdf")
    assert r_prev.status_code == 200
    assert r_prev.json()["pageCount"] == 4
    assert len(r_prev.json()["keyPages"]) >= 1

    # Verify live net/IC search inside the locked schematic
    r_search = client.get(
        "/api/ai/schematics/search",
        params={"filename": "820-01521_J140A_A1932.pdf", "q": "PP3V3_S4_TPAD"},
    )
    assert r_search.status_code == 200
    s_body = r_search.json()
    assert s_body["totalHits"] >= 1
    assert any(p["page"] == 3 for p in s_body["pages"])

    # Run strict single-schematic diagnosis — even with a generic log & no boardConfig, AI locks exclusively to 820-01521!
    r_ana = client.post(
        "/api/ai/analyze",
        json={
            "logText": "Started checkpoint id: 0x130C (update_aht)\nAMRestoreErrorDomain error 4010",
            "selectedSchematic": "820-01521_J140A_A1932.pdf",
            "strictSchematicOnly": True,
        },
    )
    assert r_ana.status_code == 200
    diag = r_ana.json()
    assert diag["lockedSchematic"] is not None
    assert diag["lockedSchematic"]["filename"] == "820-01521_J140A_A1932.pdf"
    assert diag["lockedSchematic"]["strictMode"] is True
    assert len(diag["schematicMatches"]) == 1
    assert diag["schematicMatches"][0]["filename"] == "820-01521_J140A_A1932.pdf"
    assert any(r.get("foundInSchematic") and 3 in (r.get("schematicPages") or []) for r in diag["railMeasurements"])

    # Verify reveal vault endpoint
    r_rev = client.post("/api/ai/schematics/reveal")
    assert r_rev.status_code == 200
    assert r_rev.json()["ok"] is True

    # Unlock active schematic
    r_unlock = client.post("/api/ai/schematics/active", json={"filename": None})
    assert r_unlock.status_code == 200
    assert r_unlock.json()["activeSchematic"] is None


def test_offline_ai_new_hardware_fault_domains_v217(tmp_path: Path):
    # Display / eDP / Touch ID / Backlight-only hang
    disp = analyze_failed_device_offline(
        log_text="Started checkpoint id: 0x1304 (update_tcon)\nbacklight only black screen eDP HPD timeout",
        device={"boardConfig": "j140aap"},
        data_dir=tmp_path,
    )
    assert disp["primaryFault"]["subsystem"] == "display_touchid_backlight"

    # Battery / BMU / Charger SMBUS pull-down
    bmu = analyze_failed_device_offline(
        log_text="Started checkpoint id: 0x130A (update_bmu)\nI2C_PWR_SCL battery gas gauge NACK",
        device={"boardConfig": "j313ap"},
        data_dir=tmp_path,
    )
    assert bmu["primaryFault"]["subsystem"] == "battery_charger_smbus"

    # LPDDR / DRAM training failure
    dram = analyze_failed_device_offline(
        log_text="LPDDR5 training failed on channel 1 — DRAM ECC uncorrectable error during iBoot",
        device={"boardConfig": "j314sap"},
        data_dir=tmp_path,
    )
    assert dram["primaryFault"]["subsystem"] == "dram_lpddr_training"

    # Wi-Fi / Bluetooth / PCIe enumeration failure
    wlan = analyze_failed_device_offline(
        log_text="Started checkpoint id: 0x1311 (update_wifi)\nAppleBCMWLANCore PCIe link down timeout",
        device={"boardConfig": "j313ap"},
        data_dir=tmp_path,
    )
    assert wlan["primaryFault"]["subsystem"] == "wlan_bt_pcie"
