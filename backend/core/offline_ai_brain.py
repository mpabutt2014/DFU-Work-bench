"""
AppleDFU Offline Hardware & Firmware AI Brain + Automatic Schematic & Boardview Analyzer.

100% local, offline, deterministic diagnostic engine for Intel T2 and Apple Silicon (M1–M5) Macs:
- Complete Apple Logic Board & Model Knowledge Base (820-XXXXX / AXXXX / JXXX / boardConfig / CPID+BDID)
- Multi-folder Offline Schematic & Boardview Vault & Indexer (PDF + .brd/.fz/.bv/.cad/.asc/.bvr/.txt/.md/.json)
- Pure-Python FlateDecode PDF per-page text extractor (with optional pypdf / pdftotext acceleration)
- Multi-signal rule & scoring engine for DFU/Restore/Revive errors, AMRestore checkpoints,
  iBridgeUpdater logs, kernel panics, UART output, and USB-PD power anomalies
- Optional strictly-loopback (127.0.0.1:11434) local Ollama summary synthesis (disabled by default)
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zlib
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

from .amp_log_parser import AMP_CHECKPOINT_MAP, is_amp_benign_line, parse_amp_log_line
from .board_catalog import APPLE_BOARD_CATALOG, CHIP_FAMILY_META, lookup_apple_board, parse_hex_id

try:
    from pypdf import PdfReader as _PyPdfReader  # type: ignore
except Exception:
    _PyPdfReader = None

ENGINE_NAME = "AppleDFU Offline Hardware & Firmware AI Brain v2.15"
LOCAL_OLLAMA_ENDPOINT = "http://127.0.0.1:11434"

SUPPORTED_SCHEMATIC_EXTENSIONS: frozenset[str] = frozenset(
    {".pdf", ".brd", ".fz", ".bv", ".cad", ".asc", ".bvr", ".txt", ".md", ".json"}
)

PROTECTED_SYSTEM_PATHS: tuple[str, ...] = (
    "/",
    "/System",
    "/usr",
    "/bin",
    "/sbin",
    "/etc",
    "/private/etc",
    "/private/var/db",
    "/var/db",
    "/dev",
)

# ------------------------------------------------------------------------------
# Architecture Default ICs & Power Rails
# ------------------------------------------------------------------------------
T2_DEFAULT_KEY_ICS: list[dict[str, str]] = [
    {"ref": "U7000", "part": "ISL9240", "role": "USB-C Buck-Boost Battery Charger & PPBUS_G3H Controller"},
    {"ref": "U7800", "part": "338S00342 / 338S00456", "role": "Apple T2 PMU (SLPS2R / AWAKE / SoC Rails)"},
    {"ref": "U3100/U3200", "part": "CD3215 / CD3217", "role": "USB-C Power Delivery & DFU ACE Controller"},
    {"ref": "J6700", "part": "IPD Flex Connector", "role": "Trackpad / Keyboard AHT SPI & Power Flex"},
    {"ref": "U6100", "part": "MX25U6473F", "role": "MacEFI x86 SPI Flash ROM (T2 Bridge)"},
    {"ref": "U9500/U9580", "part": "TPS62180", "role": "NAND SSD0 Power Buck Regulator (PP2V5_NAND_SSD0)"},
    {"ref": "U3900", "part": "Stockholm NFCC", "role": "Secure Element / NFC Controller"},
]

T2_DEFAULT_PRIMARY_RAILS: list[str] = [
    "PPBUS_G3H",
    "PP3V3_G3H_RTC",
    "PP1V8_SLPS2R",
    "PP1V1_SLPS2R",
    "PP0V8_SLPS2R",
    "PP1V8_AWAKE",
    "PP1V2_AWAKE",
    "PP3V3_S4_TPAD",
    "PP5V_S4_TPAD",
    "PP2V5_NAND_SSD0",
    "PP0V9_SSD0",
    "PP1V8_SSD0",
    "PP3V3_UPC_XA_LDO",
]

APPLE_SILICON_DEFAULT_KEY_ICS: list[dict[str, str]] = [
    {"ref": "U5200/UF400/UF500", "part": "CD3217 / SN2501", "role": "USB-C ACE Power Delivery & DFU Controller"},
    {"ref": "U5700/U5200", "part": "ISL9240 / SN2501", "role": "Primary Buck-Boost Charger (PPBUS_AON)"},
    {"ref": "U7700", "part": "MPMU (338S00739+)", "role": "Master PMU (AON / S2 / SoC / NAND Sequencer)"},
    {"ref": "U8100", "part": "SPMU", "role": "Slave PMU (CPU / GPU / DRAM / I/O Buck Phases)"},
    {"ref": "U8600/UN000", "part": "Apple NAND", "role": "On-Board NVMe NAND Storage (ANS2)"},
    {"ref": "U2800/UF260", "part": "USB-C Retimer", "role": "Thunderbolt / USB4 High-Speed Retimer"},
    {"ref": "JP600/JT400", "part": "IPD Flex Connector", "role": "Trackpad / Keyboard AHT Interface"},
]

APPLE_SILICON_DEFAULT_PRIMARY_RAILS: list[str] = [
    "PPBUS_AON",
    "PP3V8_AON",
    "PP1V8_AON",
    "PP1V25_S2",
    "PPVDD_SOC_S1",
    "PP2V5_NAND_SSD0",
    "P2V5_NAND",
    "PP0V9_SSD0",
    "PP1V8_SSD0",
    "PP3V3_S2_UPC",
    "PP5V_S2",
    "PP1V8_S2",
]


def _make_board_entry(
    board_config: str,
    product_type: str,
    chip_id: str,
    board_id: str,
    model_name: str,
    architecture: str,
    codename: str,
    board_numbers: list[str],
    model_numbers: list[str],
    key_ics: Optional[list[dict[str, str]]] = None,
    primary_rails: Optional[list[str]] = None,
) -> dict[str, Any]:
    default_ics = T2_DEFAULT_KEY_ICS if architecture == "ibridge_t2" else APPLE_SILICON_DEFAULT_KEY_ICS
    default_rails = T2_DEFAULT_PRIMARY_RAILS if architecture == "ibridge_t2" else APPLE_SILICON_DEFAULT_PRIMARY_RAILS
    return {
        "boardConfig": board_config.lower(),
        "productType": product_type,
        "chipId": chip_id,
        "boardId": board_id,
        "modelName": model_name,
        "architecture": architecture,
        "codename": codename.upper(),
        "boardNumbers": list(board_numbers),
        "modelNumbers": list(model_numbers),
        "keyIcs": list(key_ics) if key_ics is not None else [dict(ic) for ic in default_ics],
        "primaryRails": list(primary_rails) if primary_rails is not None else list(default_rails),
    }


# ------------------------------------------------------------------------------
# Apple Logic Board & Model Knowledge Base (keyed by lowercase boardConfig)
# Covers all Intel T2 (0x8012) and Apple Silicon M1–M5 entries from board_catalog.py
# ------------------------------------------------------------------------------
LOGIC_BOARD_MAP: dict[str, dict[str, Any]] = {
    # ---------------- Intel Mac + Apple T2 Security Chip ----------------
    "j137ap": _make_board_entry(
        "j137ap", "iBridge2,1", "0x8012", "0x0A", 'iMac Pro 27" (2017, T2)',
        "ibridge_t2", "J137", ["820-00689"], ["A1862"],
    ),
    "j680ap": _make_board_entry(
        "j680ap", "iBridge2,3", "0x8012", "0x0C", 'MacBook Pro 15" (2018–2019, T2)',
        "ibridge_t2", "J680", ["820-01041", "820-01814"], ["A1990"],
    ),
    "j132ap": _make_board_entry(
        "j132ap", "iBridge2,4", "0x8012", "0x0E", 'MacBook Pro 13" (2018–2019, 4-TB3, T2)',
        "ibridge_t2", "J132", ["820-00850"], ["A1989"],
    ),
    "j174ap": _make_board_entry(
        "j174ap", "iBridge2,5", "0x8012", "0x20", "Mac mini (2018, T2)",
        "ibridge_t2", "J174", ["820-01236"], ["A1993"],
    ),
    "j160ap": _make_board_entry(
        "j160ap", "iBridge2,6", "0x8012", "0x22", "Mac Pro (2019, T2)",
        "ibridge_t2", "J160", ["820-01159"], ["A1991", "A2304"],
    ),
    "j213ap": _make_board_entry(
        "j213ap", "iBridge2,10", "0x8012", "0x24", 'MacBook Pro 13" (2019, 2-TB3, T2)',
        "ibridge_t2", "J213", ["820-01598"], ["A2159"],
    ),
    "j152fap": _make_board_entry(
        "j152fap", "iBridge2,14", "0x8012", "0x26", 'MacBook Pro 16" (2019, T2)',
        "ibridge_t2", "J152F", ["820-01700"], ["A2141"],
    ),
    "j214kap": _make_board_entry(
        "j214kap", "iBridge2,15", "0x8012", "0x28", 'MacBook Pro 13" (2020, 4-TB3, T2)',
        "ibridge_t2", "J214K", ["820-01949"], ["A2251"],
    ),
    "j140kap": _make_board_entry(
        "j140kap", "iBridge2,12", "0x8012", "0x2A", 'MacBook Air 13" (2020, T2)',
        "ibridge_t2", "J140K", ["820-01958"], ["A2179"],
    ),
    "j185ap": _make_board_entry(
        "j185ap", "iBridge2,19", "0x8012", "0x36", 'iMac 27" (2020, T2)',
        "ibridge_t2", "J185", ["820-01992"], ["A2115"],
    ),
    "j140aap": _make_board_entry(
        "j140aap", "iBridge2,8", "0x8012", "0x37", 'MacBook Air 13" Retina (2018–2019, T2)',
        "ibridge_t2", "J140A", ["820-01521"], ["A1932"],
    ),
    "j230kap": _make_board_entry(
        "j230kap", "iBridge2,16", "0x8012", "0x3F", 'MacBook Pro 13" (2020, 2-TB3, T2)',
        "ibridge_t2", "J230K", ["820-01987"], ["A2289"],
    ),
    # ---------------- Apple Silicon M1 Family ----------------
    "j274ap": _make_board_entry(
        "j274ap", "Macmini9,1", "0x8103", "0x22", "Mac mini (M1, 2020)",
        "apple_silicon", "J274", ["820-02037"], ["A2348"],
    ),
    "j293ap": _make_board_entry(
        "j293ap", "MacBookPro17,1", "0x8103", "0x24", 'MacBook Pro 13" (M1, 2020)',
        "apple_silicon", "J293", ["820-02020"], ["A2338"],
    ),
    "j313ap": _make_board_entry(
        "j313ap", "MacBookAir10,1", "0x8103", "0x26", 'MacBook Air 13" (M1, 2020)',
        "apple_silicon", "J313", ["820-02016"], ["A2337"],
    ),
    "j456ap": _make_board_entry(
        "j456ap", "iMac21,1", "0x8103", "0x28", 'iMac 24" (M1, 4-Port, 2021)',
        "apple_silicon", "J456", ["820-02014"], ["A2438"],
    ),
    "j457ap": _make_board_entry(
        "j457ap", "iMac21,2", "0x8103", "0x2A", 'iMac 24" (M1, 2-Port, 2021)',
        "apple_silicon", "J457", ["820-02263"], ["A2439"],
    ),
    "j314sap": _make_board_entry(
        "j314sap", "MacBookPro18,3", "0x6000", "0x08", 'MacBook Pro 14" (M1 Pro, 2021)',
        "apple_silicon", "J314", ["820-02098"], ["A2442"],
    ),
    "j316sap": _make_board_entry(
        "j316sap", "MacBookPro18,1", "0x6000", "0x0A", 'MacBook Pro 16" (M1 Pro, 2021)',
        "apple_silicon", "J316", ["820-02100"], ["A2485"],
    ),
    "j314cap": _make_board_entry(
        "j314cap", "MacBookPro18,4", "0x6001", "0x08", 'MacBook Pro 14" (M1 Max, 2021)',
        "apple_silicon", "J314", ["820-02098"], ["A2442"],
    ),
    "j316cap": _make_board_entry(
        "j316cap", "MacBookPro18,2", "0x6001", "0x0A", 'MacBook Pro 16" (M1 Max, 2021)',
        "apple_silicon", "J316", ["820-02100"], ["A2485"],
    ),
    "j375cap": _make_board_entry(
        "j375cap", "Mac13,1", "0x6001", "0x0C", "Mac Studio (M1 Max, 2022)",
        "apple_silicon", "J375", ["820-02442"], ["A2615"],
    ),
    "j375dap": _make_board_entry(
        "j375dap", "Mac13,2", "0x6002", "0x0C", "Mac Studio (M1 Ultra, 2022)",
        "apple_silicon", "J375", ["820-02443"], ["A2615"],
    ),
    # ---------------- Apple Silicon M2 Family ----------------
    "j473ap": _make_board_entry(
        "j473ap", "Mac14,3", "0x8112", "0x22", "Mac mini (M2, 2023)",
        "apple_silicon", "J473", ["820-02918"], ["A2686"],
    ),
    "j493ap": _make_board_entry(
        "j493ap", "Mac14,7", "0x8112", "0x24", 'MacBook Pro 13" (M2, 2022)',
        "apple_silicon", "J493", ["820-02773"], ["A2338"],
    ),
    "j413ap": _make_board_entry(
        "j413ap", "Mac14,2", "0x8112", "0x28", 'MacBook Air 13" (M2, 2022)',
        "apple_silicon", "J413", ["820-02536"], ["A2681"],
    ),
    "j415ap": _make_board_entry(
        "j415ap", "Mac14,15", "0x8112", "0x2A", 'MacBook Air 15" (M2, 2023)',
        "apple_silicon", "J415", ["820-02841"], ["A2941"],
    ),
    "j474sap": _make_board_entry(
        "j474sap", "Mac14,12", "0x6020", "0x04", "Mac mini (M2 Pro, 2023)",
        "apple_silicon", "J474", ["820-02919"], ["A2816"],
    ),
    "j414sap": _make_board_entry(
        "j414sap", "Mac14,9", "0x6020", "0x08", 'MacBook Pro 14" (M2 Pro, 2023)',
        "apple_silicon", "J414", ["820-02862"], ["A2779"],
    ),
    "j416sap": _make_board_entry(
        "j416sap", "Mac14,10", "0x6020", "0x0A", 'MacBook Pro 16" (M2 Pro, 2023)',
        "apple_silicon", "J416", ["820-02890"], ["A2780"],
    ),
    "j414cap": _make_board_entry(
        "j414cap", "Mac14,5", "0x6021", "0x08", 'MacBook Pro 14" (M2 Max, 2023)',
        "apple_silicon", "J414", ["820-02862"], ["A2779"],
    ),
    "j416cap": _make_board_entry(
        "j416cap", "Mac14,6", "0x6021", "0x0A", 'MacBook Pro 16" (M2 Max, 2023)',
        "apple_silicon", "J416", ["820-02890"], ["A2780"],
    ),
    "j475cap": _make_board_entry(
        "j475cap", "Mac14,13", "0x6021", "0x0C", "Mac Studio (M2 Max, 2023)",
        "apple_silicon", "J475", ["820-03112"], ["A2901"],
    ),
    "j475dap": _make_board_entry(
        "j475dap", "Mac14,14", "0x6022", "0x0C", "Mac Studio (M2 Ultra, 2023)",
        "apple_silicon", "J475", ["820-03113"], ["A2901"],
    ),
    "j180dap": _make_board_entry(
        "j180dap", "Mac14,8", "0x6022", "0x0E", "Mac Pro (M2 Ultra, 2023)",
        "apple_silicon", "J180", ["820-02784"], ["A2786", "A2787"],
    ),
    # ---------------- Apple Silicon M3 Family ----------------
    "j504ap": _make_board_entry(
        "j504ap", "Mac15,3", "0x8122", "0x24", 'MacBook Pro 14" (M3, 2023)',
        "apple_silicon", "J504", ["820-02936"], ["A2918"],
    ),
    "j613ap": _make_board_entry(
        "j613ap", "Mac15,12", "0x8122", "0x28", 'MacBook Air 13" (M3, 2024)',
        "apple_silicon", "J613", ["820-03115"], ["A3113"],
    ),
    "j615ap": _make_board_entry(
        "j615ap", "Mac15,13", "0x8122", "0x2A", 'MacBook Air 15" (M3, 2024)',
        "apple_silicon", "J615", ["820-03116"], ["A3114"],
    ),
    "j514sap": _make_board_entry(
        "j514sap", "Mac15,6", "0x6030", "0x08", 'MacBook Pro 14" (M3 Pro, 2023)',
        "apple_silicon", "J514", ["820-02915"], ["A2992"],
    ),
    "j516sap": _make_board_entry(
        "j516sap", "Mac15,7", "0x6030", "0x0A", 'MacBook Pro 16" (M3 Pro, 2023)',
        "apple_silicon", "J516", ["820-02916"], ["A2991"],
    ),
    "j514cap": _make_board_entry(
        "j514cap", "Mac15,8", "0x6031", "0x08", 'MacBook Pro 14" (M3 Max, 2023)',
        "apple_silicon", "J514", ["820-02915"], ["A2992"],
    ),
    "j516cap": _make_board_entry(
        "j516cap", "Mac15,9", "0x6031", "0x0A", 'MacBook Pro 16" (M3 Max, 2023)',
        "apple_silicon", "J516", ["820-02916"], ["A2991"],
    ),
    "j575dap": _make_board_entry(
        "j575dap", "Mac15,14", "0x6032", "0x0C", "Mac Studio (M3 Ultra, 2025)",
        "apple_silicon", "J575", ["820-03410"], ["A3115"],
    ),
    # ---------------- Apple Silicon M4 Family ----------------
    "j773gap": _make_board_entry(
        "j773gap", "Mac16,10", "0x8132", "0x22", "Mac mini (M4, 2024)",
        "apple_silicon", "J773", ["820-03320"], ["A3238"],
    ),
    "j604ap": _make_board_entry(
        "j604ap", "Mac16,1", "0x8132", "0x24", 'MacBook Pro 14" (M4, 2024)',
        "apple_silicon", "J604", ["820-03344"], ["A3112"],
    ),
    "j713ap": _make_board_entry(
        "j713ap", "Mac16,12", "0x8132", "0x28", 'MacBook Air 13" (M4, 2025)',
        "apple_silicon", "J713", ["820-03440"], ["A3240"],
    ),
    "j715ap": _make_board_entry(
        "j715ap", "Mac16,13", "0x8132", "0x2A", 'MacBook Air 15" (M4, 2025)',
        "apple_silicon", "J715", ["820-03441"], ["A3241"],
    ),
    "j773sap": _make_board_entry(
        "j773sap", "Mac16,11", "0x6040", "0x04", "Mac mini (M4 Pro, 2024)",
        "apple_silicon", "J773", ["820-03321"], ["A3239"],
    ),
    "j614sap": _make_board_entry(
        "j614sap", "Mac16,8", "0x6040", "0x08", 'MacBook Pro 14" (M4 Pro, 2024)',
        "apple_silicon", "J614", ["820-03345"], ["A3401"],
    ),
    "j616sap": _make_board_entry(
        "j616sap", "Mac16,7", "0x6040", "0x0A", 'MacBook Pro 16" (M4 Pro, 2024)',
        "apple_silicon", "J616", ["820-03346"], ["A3403"],
    ),
    "j614cap": _make_board_entry(
        "j614cap", "Mac16,6", "0x6041", "0x08", 'MacBook Pro 14" (M4 Max, 2024)',
        "apple_silicon", "J614", ["820-03345"], ["A3185"],
    ),
    "j616cap": _make_board_entry(
        "j616cap", "Mac16,5", "0x6041", "0x0A", 'MacBook Pro 16" (M4 Max, 2024)',
        "apple_silicon", "J616", ["820-03346"], ["A3186"],
    ),
    # ---------------- Apple Silicon M5 Family ----------------
    "j704ap": _make_board_entry(
        "j704ap", "Mac17,2", "0x8142", "0x24", 'MacBook Pro 14" (M5, 2025)',
        "apple_silicon", "J704", ["820-03604"], ["A3434"],
    ),
    "j813ap": _make_board_entry(
        "j813ap", "Mac17,3", "0x8142", "0x28", 'MacBook Air 13" (M5, 2026)',
        "apple_silicon", "J813", ["820-03613"], ["A3440"],
    ),
}

# Build fast reverse lookup indexes
_BY_PRODUCT_TYPE: dict[str, dict[str, Any]] = {}
_BY_BOARD_NUMBER: dict[str, dict[str, Any]] = {}
_BY_MODEL_NUMBER: dict[str, list[dict[str, Any]]] = {}
_BY_CODENAME: dict[str, list[dict[str, Any]]] = {}

for _bc, _meta in LOGIC_BOARD_MAP.items():
    _BY_PRODUCT_TYPE[_meta["productType"].lower()] = _meta
    for _bn in _meta["boardNumbers"]:
        _BY_BOARD_NUMBER.setdefault(_bn.upper(), _meta)
    for _mn in _meta["modelNumbers"]:
        _BY_MODEL_NUMBER.setdefault(_mn.upper(), []).append(_meta)
    _BY_CODENAME.setdefault(_meta["codename"].upper(), []).append(_meta)

_BOARD_NUM_RE = re.compile(r"\b(820-\d{5})\b", re.IGNORECASE)
_MODEL_NUM_RE = re.compile(r"\b(A(?:1\d{3}|2\d{3}|3\d{3}))\b")
_CODENAME_RE = re.compile(r"\b(J\d{3}[A-Z]?)\b")
_BOARD_CFG_INLINE_RE = re.compile(r"\b(j\d{3}[a-z]{0,2}ap)\b", re.IGNORECASE)
_PRODUCT_TYPE_INLINE_RE = re.compile(
    r"\b(iBridge\d+,\d+|MacBook(?:Air|Pro)\d+,\d+|Macmini\d+,\d+|iMac(?:Pro)?\d+,\d+|MacPro\d+,\d+|Mac\d+,\d+)\b"
)
_CPID_INLINE_RE = re.compile(r"\b(?:CPID|chipId|ChipID)[:=\s]+(0x[0-9A-Fa-f]{4,8}|[0-9A-Fa-f]{4})\b")
_BDID_INLINE_RE = re.compile(r"\b(?:BDID|boardId|BoardID)[:=\s]+(0x[0-9A-Fa-f]{1,4}|[0-9A-Fa-f]{2})\b")

_NET_TOKEN_RE = re.compile(
    r"\b("
    r"PP[0-9A-Z_]{2,}|"
    r"P\dV\d[0-9A-Z_]*|"
    r"(?:SPI|I2C|USB|USBC|UPC|PMU|SOC|DFU|SMC|AHT|IPD|TPAD|NAND|SSD\d*|SE|NFC|EFI|BIOS|CHGR|TBT|EDP|LPDP|PM|SYS)_[0-9A-Z_]{2,}"
    r")\b"
)
_COMPONENT_TOKEN_RE = re.compile(
    r"\b("
    r"(?:U|UB|UF|UN|J|JP|JT|C|R|L|Q|D|F|FB|FL|TP)\d{2,5}[A-Z]?|"
    r"CD321[57][A-Z0-9]*|"
    r"ISL92[34]0[A-Z0-9]*|"
    r"SN2501[A-Z0-9]*|"
    r"TPS62180[A-Z0-9]*|"
    r"NFCC"
    r")\b"
)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _atomic_write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=2, sort_keys=False)
        os.replace(tmp_path, path)
    finally:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass


def _dedupe_preserve(items: list[str]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for item in items:
        if item and item not in seen:
            seen.add(item)
            out.append(item)
    return out


def resolve_logic_board_identity(
    product_type: Optional[str] = None,
    board_config: Optional[str] = None,
    chip_id: Any = None,
    board_id: Any = None,
    model_name: Optional[str] = None,
    log_text: str = "",
) -> dict[str, Any]:
    """
    Resolve full Apple logic board identity (820-XXXXX, AXXXX, codename, architecture,
    key ICs, primary rails) from any combination of productType, boardConfig,
    (chipId, boardId), modelName, and raw restore/panic log text.
    """
    combined_text = " ".join(
        p for p in (str(model_name or ""), str(board_config or ""), str(product_type or ""), str(log_text or "")) if p
    )

    matched: Optional[dict[str, Any]] = None

    # 1. Exact boardConfig match
    bc_clean = (board_config or "").strip().lower()
    if bc_clean and bc_clean in LOGIC_BOARD_MAP:
        matched = LOGIC_BOARD_MAP[bc_clean]

    # 2. Exact (chipId, boardId) lookup via board_catalog
    if matched is None and chip_id is not None and board_id is not None:
        cat_hit = lookup_apple_board(chip_id, board_id)
        if cat_hit:
            cat_bc = cat_hit["boardConfig"].lower()
            matched = LOGIC_BOARD_MAP.get(cat_bc)

    # 3. Exact productType match
    pt_clean = (product_type or "").strip()
    if matched is None and pt_clean:
        matched = _BY_PRODUCT_TYPE.get(pt_clean.lower())

    # 4. Inline boardConfig / 820-XXXXX / AXXXX / productType / (CPID, BDID) / codename from text
    extracted_boards = _dedupe_preserve([m.upper() for m in _BOARD_NUM_RE.findall(combined_text)])
    extracted_models = _dedupe_preserve([m.upper() for m in _MODEL_NUM_RE.findall(combined_text)])
    extracted_codenames = _dedupe_preserve([m.upper() for m in _CODENAME_RE.findall(combined_text)])

    if matched is None:
        for m_bc in _BOARD_CFG_INLINE_RE.findall(combined_text):
            cand = LOGIC_BOARD_MAP.get(m_bc.lower())
            if cand:
                matched = cand
                break

    if matched is None:
        for bn in extracted_boards:
            cand = _BY_BOARD_NUMBER.get(bn)
            if cand:
                matched = cand
                break

    if matched is None:
        for m_pt in _PRODUCT_TYPE_INLINE_RE.findall(combined_text):
            cand = _BY_PRODUCT_TYPE.get(m_pt.lower())
            if cand:
                matched = cand
                break

    if matched is None:
        m_cp = _CPID_INLINE_RE.search(combined_text)
        m_bd = _BDID_INLINE_RE.search(combined_text)
        if m_cp and m_bd:
            cat_hit = lookup_apple_board(m_cp.group(1), m_bd.group(1))
            if cat_hit:
                matched = LOGIC_BOARD_MAP.get(cat_hit["boardConfig"].lower())

    if matched is None:
        for mn in extracted_models:
            cands = _BY_MODEL_NUMBER.get(mn)
            if cands:
                # If multiple boards share an A-number (e.g. A2338 M1 vs M2), use hint from text
                if len(cands) > 1 and "m2" in combined_text.lower():
                    for c in cands:
                        if "m2" in c["modelName"].lower():
                            matched = c
                            break
                matched = matched or cands[0]
                break

    if matched is None:
        for cn in extracted_codenames:
            cands = _BY_CODENAME.get(cn)
            if cands:
                matched = cands[0]
                break

    if matched is not None:
        boards = _dedupe_preserve(list(matched["boardNumbers"]) + extracted_boards)
        models = _dedupe_preserve(list(matched["modelNumbers"]) + extracted_models)
        return {
            "boardNumbers": boards,
            "modelNumbers": models,
            "codename": matched["codename"],
            "modelName": matched["modelName"],
            "architecture": matched["architecture"],
            "keyIcs": [dict(ic) for ic in matched["keyIcs"]],
            "primaryRails": list(matched["primaryRails"]),
            "boardConfig": matched["boardConfig"],
            "productType": matched["productType"],
            "chipId": matched["chipId"],
            "boardId": matched["boardId"],
        }

    # 5. Fallback heuristic when board is unknown
    c_int = parse_hex_id(chip_id, allow_decimal_chip=True)
    arch = "unknown"
    if c_int is not None and c_int in CHIP_FAMILY_META:
        arch = CHIP_FAMILY_META[c_int][0]
    else:
        low = combined_text.lower()
        if any(tok in low for tok in ("0x8012", "ibridge", "bridgeos", "t2", "macefi", "ppbus_g3h", "cd3215")):
            arch = "ibridge_t2"
        elif any(tok in low for tok in ("apple silicon", "universalmac", "ppbus_aon", "m1", "m2", "m3", "m4", "m5")):
            arch = "apple_silicon"

    fallback_ics = T2_DEFAULT_KEY_ICS if arch == "ibridge_t2" else APPLE_SILICON_DEFAULT_KEY_ICS
    fallback_rails = T2_DEFAULT_PRIMARY_RAILS if arch == "ibridge_t2" else APPLE_SILICON_DEFAULT_PRIMARY_RAILS
    return {
        "boardNumbers": extracted_boards,
        "modelNumbers": extracted_models,
        "codename": extracted_codenames[0] if extracted_codenames else "",
        "modelName": (model_name or "").strip() or "Apple Mac Hardware Target",
        "architecture": arch,
        "keyIcs": [dict(ic) for ic in fallback_ics],
        "primaryRails": list(fallback_rails),
        "boardConfig": bc_clean,
        "productType": pt_clean,
        "chipId": f"0x{c_int:04X}" if c_int is not None else (str(chip_id or "").strip()),
        "boardId": str(board_id or "").strip(),
    }


# ------------------------------------------------------------------------------
# Pure-Python PDF Page Text Extraction + Boardview Token Parser
# ------------------------------------------------------------------------------
_PDF_OBJ_RE = re.compile(rb"(\d+)\s+\d+\s+obj\b(.*?)endobj", re.DOTALL)
_PDF_STREAM_RE = re.compile(rb"stream\r?\n(.*?)\r?\n?endstream", re.DOTALL)
_PDF_REF_RE = re.compile(rb"(\d+)\s+\d+\s+R\b")


def _unescape_pdf_literal(raw: bytes) -> str:
    out = bytearray()
    i = 0
    n = len(raw)
    while i < n:
        b = raw[i]
        if b == 92 and i + 1 < n:  # backslash
            nxt = raw[i + 1]
            if nxt == ord("n"):
                out.append(10)
                i += 2
            elif nxt == ord("r"):
                out.append(13)
                i += 2
            elif nxt == ord("t"):
                out.append(9)
                i += 2
            elif nxt == ord("b"):
                out.append(8)
                i += 2
            elif nxt == ord("f"):
                out.append(12)
                i += 2
            elif nxt in (ord("("), ord(")"), ord("\\")):
                out.append(nxt)
                i += 2
            elif nxt in (10, 13):
                # Line continuation
                i += 2
                if nxt == 13 and i < n and raw[i] == 10:
                    i += 1
            elif 48 <= nxt <= 55:
                # Octal escape up to 3 digits
                oct_digits = bytes([nxt])
                j = i + 2
                while j < n and len(oct_digits) < 3 and 48 <= raw[j] <= 55:
                    oct_digits += bytes([raw[j]])
                    j += 1
                out.append(int(oct_digits, 8) & 0xFF)
                i = j
            else:
                out.append(nxt)
                i += 2
        else:
            out.append(b)
            i += 1
    return out.decode("latin-1", errors="replace")


def _decode_pdf_hex_string(hex_bytes: bytes) -> str:
    cleaned = re.sub(rb"\s+", b"", hex_bytes)
    if len(cleaned) % 2 == 1:
        cleaned += b"0"
    try:
        raw = bytes.fromhex(cleaned.decode("ascii"))
    except ValueError:
        return ""
    if raw.startswith(b"\xfe\xff"):
        return raw[2:].decode("utf-16-be", errors="replace")
    return raw.decode("latin-1", errors="replace")


def _extract_text_from_pdf_stream(stream_bytes: bytes) -> str:
    """
    Extract readable text from a PDF content stream by parsing Tj / TJ / ' / "
    operators (both literal (...) and hex <...> strings) plus fallback ASCII tokens.
    """
    chunks: list[str] = []
    i = 0
    n = len(stream_bytes)

    def _read_literal(pos: int) -> tuple[str, int]:
        # pos points to '('
        depth = 1
        j = pos + 1
        buf = bytearray()
        while j < n and depth > 0:
            ch = stream_bytes[j]
            if ch == 92 and j + 1 < n:
                buf.append(ch)
                buf.append(stream_bytes[j + 1])
                j += 2
                continue
            if ch == 40:  # '('
                depth += 1
                buf.append(ch)
            elif ch == 41:  # ')'
                depth -= 1
                if depth > 0:
                    buf.append(ch)
            else:
                buf.append(ch)
            j += 1
        return _unescape_pdf_literal(bytes(buf)), j

    while i < n:
        ch = stream_bytes[i]
        if ch == 40:  # '(' literal string -> may precede Tj / ' / "
            txt, nxt = _read_literal(i)
            # Peek ahead past whitespace for Tj, ', or "
            k = nxt
            while k < n and stream_bytes[k] in (9, 10, 13, 32):
                k += 1
            if k < n and (
                stream_bytes[k : k + 2] == b"Tj"
                or stream_bytes[k : k + 1] in (b"'", b'"')
            ):
                if txt:
                    chunks.append(txt)
                    chunks.append(" ")
            i = nxt
            continue
        if ch == 91:  # '[' TJ array
            j = i + 1
            arr_parts: list[str] = []
            while j < n and stream_bytes[j] != 93:  # ']'
                c2 = stream_bytes[j]
                if c2 == 40:
                    txt, j = _read_literal(j)
                    arr_parts.append(txt)
                elif c2 == 60 and j + 1 < n and stream_bytes[j + 1] != 60:
                    end_hex = stream_bytes.find(b">", j + 1)
                    if end_hex == -1:
                        break
                    arr_parts.append(_decode_pdf_hex_string(stream_bytes[j + 1 : end_hex]))
                    j = end_hex + 1
                elif c2 == 45 or (48 <= c2 <= 57):
                    num_start = j
                    j += 1
                    while j < n and (48 <= stream_bytes[j] <= 57 or stream_bytes[j] == 46):
                        j += 1
                    try:
                        kern = float(stream_bytes[num_start:j])
                        if kern <= -120.0:
                            arr_parts.append(" ")
                    except ValueError:
                        pass
                else:
                    j += 1
            if j < n and stream_bytes[j] == 93:
                j += 1
            k = j
            while k < n and stream_bytes[k] in (9, 10, 13, 32):
                k += 1
            if stream_bytes[k : k + 2] == b"TJ" and arr_parts:
                chunks.append("".join(arr_parts))
                chunks.append(" ")
            i = j
            continue
        if ch == 60 and i + 1 < n and stream_bytes[i + 1] != 60:  # '<...>' hex string
            end_hex = stream_bytes.find(b">", i + 1)
            if end_hex != -1:
                k = end_hex + 1
                while k < n and stream_bytes[k] in (9, 10, 13, 32):
                    k += 1
                if stream_bytes[k : k + 2] == b"Tj":
                    decoded = _decode_pdf_hex_string(stream_bytes[i + 1 : end_hex])
                    if decoded:
                        chunks.append(decoded)
                        chunks.append(" ")
                i = end_hex + 1
                continue
        i += 1

    text = "".join(chunks)
    if not text.strip():
        # Fallback: extract ASCII schematic tokens directly if non-standard text encoding was used
        ascii_runs = re.findall(rb"[A-Za-z0-9_./:-]{3,}", stream_bytes)
        text = " ".join(tok.decode("latin-1", errors="ignore") for tok in ascii_runs)
    return re.sub(r"[ \t]+", " ", text).strip()


def _decompress_pdf_obj_stream(obj_body: bytes) -> bytes:
    m_stream = _PDF_STREAM_RE.search(obj_body)
    if not m_stream:
        return b""
    raw = m_stream.group(1)
    header = obj_body[: m_stream.start()]
    is_flate = b"/FlateDecode" in header or (len(raw) >= 2 and raw[0] == 0x78 and raw[1] in (0x01, 0x5E, 0x9C, 0xDA))
    if is_flate:
        for candidate in (raw, raw.rstrip(b"\r\n"), raw.strip()):
            try:
                return zlib.decompress(candidate)
            except zlib.error:
                try:
                    return zlib.decompress(candidate, -zlib.MAX_WBITS)
                except zlib.error:
                    continue
    return raw


def _extract_pdf_pages_pure_python(pdf_bytes: bytes) -> list[str]:
    """
    Pure-Python per-page PDF text extractor supporting uncompressed and FlateDecode
    content streams, page tree ordering (/Pages -> /Kids -> /Page), and single/array /Contents.
    """
    objects: dict[int, bytes] = {}
    for m in _PDF_OBJ_RE.finditer(pdf_bytes):
        obj_num = int(m.group(1))
        objects[obj_num] = m.group(2)

    if not objects:
        # Fallback for malformed/minimal PDFs
        ascii_runs = re.findall(rb"[A-Za-z0-9_./:-]{3,}", pdf_bytes)
        joined = " ".join(tok.decode("latin-1", errors="ignore") for tok in ascii_runs)
        return [joined] if joined else []

    # Discover page order by walking /Type /Pages tree first
    page_objs: list[int] = []
    seen_nodes: set[int] = set()

    def _is_page_obj(body: bytes) -> bool:
        return bool(re.search(rb"/Type\s*/Page(?![a-zA-Z])", body))

    def _is_pages_obj(body: bytes) -> bool:
        return bool(re.search(rb"/Type\s*/Pages\b", body))

    def _walk_pages(node_id: int) -> None:
        if node_id in seen_nodes or node_id not in objects:
            return
        seen_nodes.add(node_id)
        body = objects[node_id]
        if _is_page_obj(body):
            page_objs.append(node_id)
            return
        m_kids = re.search(rb"/Kids\s*\[(.*?)\]", body, re.DOTALL)
        if m_kids:
            for ref in _PDF_REF_RE.findall(m_kids.group(1)):
                _walk_pages(int(ref))

    # Find root /Pages node (prefer one referenced by /Catalog /Pages)
    root_pages_id: Optional[int] = None
    for oid, body in objects.items():
        if re.search(rb"/Type\s*/Catalog\b", body):
            m_p = re.search(rb"/Pages\s+(\d+)\s+\d+\s+R", body)
            if m_p:
                root_pages_id = int(m_p.group(1))
                break
    if root_pages_id is not None:
        _walk_pages(root_pages_id)
    else:
        for oid in sorted(objects.keys()):
            if _is_pages_obj(objects[oid]) and b"/Parent" not in objects[oid]:
                _walk_pages(oid)

    # Fallback: all /Type /Page objects in numeric order
    if not page_objs:
        page_objs = [oid for oid in sorted(objects.keys()) if _is_page_obj(objects[oid])]

    pages_text: list[str] = []
    for p_oid in page_objs:
        p_body = objects[p_oid]
        content_ids: list[int] = []
        m_arr = re.search(rb"/Contents\s*\[(.*?)\]", p_body, re.DOTALL)
        if m_arr:
            content_ids = [int(r) for r in _PDF_REF_RE.findall(m_arr.group(1))]
        else:
            m_single = re.search(rb"/Contents\s+(\d+)\s+\d+\s+R", p_body)
            if m_single:
                content_ids = [int(m_single.group(1))]

        page_chunks: list[str] = []
        for c_id in content_ids:
            c_body = objects.get(c_id)
            if not c_body:
                continue
            decompressed = _decompress_pdf_obj_stream(c_body)
            if decompressed:
                txt = _extract_text_from_pdf_stream(decompressed)
                if txt:
                    page_chunks.append(txt)
        pages_text.append("\n".join(page_chunks).strip())

    # If no page objects yielded text, scan all stream objects as individual pages
    if not any(pages_text):
        stream_pages: list[str] = []
        for oid in sorted(objects.keys()):
            dec = _decompress_pdf_obj_stream(objects[oid])
            if dec:
                txt = _extract_text_from_pdf_stream(dec)
                if txt:
                    stream_pages.append(txt)
        if stream_pages:
            return stream_pages

    return pages_text


def extract_pdf_pages(pdf_path: Path) -> list[str]:
    """
    3-tier 100% offline PDF per-page text extraction:
      1. pypdf (if installed)
      2. pdftotext CLI (if installed at /opt/homebrew/bin/pdftotext or PATH)
      3. Built-in pure-Python FlateDecode PDF parser (zero external dependencies)
    """
    # Tier 1: pypdf
    if _PyPdfReader is not None:
        try:
            reader = _PyPdfReader(str(pdf_path))
            pages = [(page.extract_text() or "").strip() for page in reader.pages]
            if pages and any(pages):
                return pages
        except Exception:
            pass

    # Tier 2: pdftotext
    pdftotext_bin = (
        "/opt/homebrew/bin/pdftotext"
        if Path("/opt/homebrew/bin/pdftotext").is_file()
        else shutil.which("pdftotext")
    )
    if pdftotext_bin:
        try:
            proc = subprocess.run(
                [pdftotext_bin, "-enc", "UTF-8", str(pdf_path), "-"],
                capture_output=True,
                text=True,
                timeout=15,
                check=False,
            )
            if proc.returncode == 0 and proc.stdout.strip():
                raw_pages = proc.stdout.split("\f")
                if raw_pages and not raw_pages[-1].strip():
                    raw_pages = raw_pages[:-1]
                if raw_pages:
                    return [p.strip() for p in raw_pages]
        except Exception:
            pass

    # Tier 3: Pure-Python FlateDecode PDF extractor
    try:
        pdf_bytes = pdf_path.read_bytes()
    except OSError:
        return []
    return _extract_pdf_pages_pure_python(pdf_bytes)


def _read_boardview_or_text(path: Path) -> list[str]:
    """
    Parse boardview (.brd, .fz, .bv, .cad, .asc, .bvr) or text/markdown/json schematic
    files into logical chunks/pages while gracefully handling binary .brd sections.
    """
    try:
        raw = path.read_bytes()
    except OSError:
        return []
    if not raw:
        return []
    if b"\x00" in raw[:4096]:
        runs = re.findall(rb"[ -~]{3,}", raw)
        text = "\n".join(r.decode("latin-1", errors="ignore") for r in runs)
    else:
        text = raw.decode("utf-8", errors="replace")

    # Split large text files into logical 120-line pages for clean excerpting
    lines = text.splitlines()
    if len(lines) <= 160:
        return [text]
    pages: list[str] = []
    chunk_size = 120
    for start in range(0, len(lines), chunk_size):
        pages.append("\n".join(lines[start : start + chunk_size]))
    return pages


def _extract_tokens(text: str) -> tuple[list[str], list[str]]:
    nets = _dedupe_preserve([m.upper() for m in _NET_TOKEN_RE.findall(text)])
    comps = _dedupe_preserve([m.upper() for m in _COMPONENT_TOKEN_RE.findall(text)])
    return nets, comps


def is_protected_system_folder(path_str: str) -> bool:
    try:
        resolved = str(Path(path_str).expanduser().resolve())
    except Exception:
        return True
    for protected in PROTECTED_SYSTEM_PATHS:
        if protected == "/":
            if resolved == "/":
                return True
        elif resolved == protected or resolved.startswith(protected + "/"):
            return True
    return False


# ------------------------------------------------------------------------------
# Offline Schematic & Boardview Vault + Multi-Folder Indexer
# ------------------------------------------------------------------------------
class SchematicLibrary:
    """
    Manages the local schematic vault (DATA_DIR / 'schematics') plus user-configured
    macOS schematic folders (DATA_DIR / 'schematic_folders.json'), indexing PDFs and
    boardviews into a fast disk+memory cache (DATA_DIR / 'schematic_index.json').
    """

    def __init__(self, data_dir: Path) -> None:
        self.data_dir = Path(data_dir).expanduser().resolve()
        self.vault_dir = self.data_dir / "schematics"
        self.folders_file = self.data_dir / "schematic_folders.json"
        self.index_file = self.data_dir / "schematic_index.json"
        self.prefs_file = self.data_dir / "ai_brain_prefs.json"
        self.vault_dir.mkdir(parents=True, exist_ok=True)
        self._cache: dict[str, dict[str, Any]] = {}
        self._load_index_cache()

    def get_active_schematic(self) -> Optional[str]:
        """Return persisted active/locked schematic basename if it still exists in the library."""
        if not self.prefs_file.is_file():
            return None
        try:
            data = json.loads(self.prefs_file.read_text(encoding="utf-8"))
            fname = data.get("activeSchematic") if isinstance(data, dict) else None
            if isinstance(fname, str) and fname.strip():
                if self.resolve_file_path(fname.strip()) is not None:
                    return fname.strip()
        except Exception:
            pass
        return None

    def set_active_schematic(self, filename: Optional[str]) -> Optional[str]:
        """Persist active/locked schematic filename in Application Support so it survives restarts."""
        clean = (filename or "").strip() or None
        if clean is not None:
            if self.resolve_file_path(clean) is None:
                raise FileNotFoundError(f"Schematic '{clean}' not found in local vault or linked folders.")
        _atomic_write_json(
            self.prefs_file,
            {"activeSchematic": clean, "updatedAt": _utc_now_iso()},
        )
        return clean

    def get_entry_by_filename(self, filename: str) -> Optional[dict[str, Any]]:
        clean = (filename or "").strip()
        if not clean:
            return None
        entries = self.refresh_index()
        # Prefer vault file on exact basename match
        for e in entries:
            if e.get("filename") == clean and e.get("source") == "vault":
                return e
        for e in entries:
            if e.get("filename") == clean:
                return e
        return None

    def get_schematic_details(self, filename: str) -> Optional[dict[str, Any]]:
        """Return rich metadata, extracted power rails, key ICs, and page preview summaries for one schematic."""
        entry = self.get_entry_by_filename(filename)
        if not entry:
            return None
        nets = list(entry.get("nets") or [])
        comps = list(entry.get("components") or [])
        power_rails = [
            n for n in nets
            if n.upper().startswith(("PP", "P2V", "P3V", "P1V", "P5V", "P0V", "PPV"))
        ][:40]
        key_ics = [
            c for c in comps
            if c.upper().startswith(("U", "J", "F", "CD32", "ISL", "SN25", "TPS"))
        ][:40]
        key_pages: list[dict[str, Any]] = []
        for pg in (entry.get("pages") or []):
            p_nets = pg.get("nets") or []
            p_comps = pg.get("components") or []
            p_text = pg.get("text") or ""
            if p_nets or p_comps or p_text:
                key_pages.append(
                    {
                        "page": int(pg["page"]),
                        "netCount": len(p_nets),
                        "componentCount": len(p_comps),
                        "sampleNets": p_nets[:8],
                        "sampleComponents": p_comps[:8],
                        "snippet": p_text[:180],
                    }
                )
        key_pages.sort(key=lambda x: (-(x["netCount"] + x["componentCount"]), x["page"]))
        return {
            "filename": entry["filename"],
            "path": entry["path"],
            "source": entry["source"],
            "format": entry["format"],
            "sizeBytes": entry["sizeBytes"],
            "pageCount": entry["pageCount"],
            "boardNumbers": entry["boardNumbers"],
            "modelNumbers": entry["modelNumbers"],
            "codenames": entry["codenames"],
            "netCount": entry["netCount"],
            "componentCount": entry["componentCount"],
            "powerRails": power_rails,
            "keyComponents": key_ics,
            "keyPages": key_pages[:15],
            "indexedAt": entry["indexedAt"],
        }

    def search_schematic(self, filename: str, query: str, limit: int = 20) -> dict[str, Any]:
        """Search a specific loaded schematic for any net, component designator, or keyword."""
        entry = self.get_entry_by_filename(filename)
        if not entry:
            raise FileNotFoundError(f"Schematic '{filename}' not found.")
        q_clean = (query or "").strip()
        if not q_clean:
            return {"filename": entry["filename"], "query": "", "totalHits": 0, "pages": []}
        tokens = [t.upper() for t in re.split(r"[\s,;]+", q_clean) if t.strip()]
        hits: list[dict[str, Any]] = []
        for pg in (entry.get("pages") or []):
            p_nets = [n.upper() for n in (pg.get("nets") or [])]
            p_comps = [c.upper() for c in (pg.get("components") or [])]
            p_text = pg.get("text") or ""
            p_text_up = p_text.upper()

            matched_nets = _dedupe_preserve([n for n in p_nets if any(tok in n for tok in tokens)])
            matched_comps = _dedupe_preserve([c for c in p_comps if any(tok in c for tok in tokens)])
            text_hit = any(tok in p_text_up for tok in tokens)
            if not (matched_nets or matched_comps or text_hit):
                continue

            anchor = (matched_comps + matched_nets + tokens)[0]
            pos = p_text_up.find(anchor)
            if pos >= 0:
                start = max(0, pos - 70)
                end = min(len(p_text), pos + 160)
                snippet = f"{'...' if start > 0 else ''}{p_text[start:end].strip()}{'...' if end < len(p_text) else ''}"
            else:
                snippet = p_text[:200]
            hits.append(
                {
                    "page": int(pg["page"]),
                    "matchedNets": matched_nets[:12],
                    "matchedComponents": matched_comps[:12],
                    "snippet": snippet,
                }
            )
        hits.sort(key=lambda h: (-(len(h["matchedNets"]) + len(h["matchedComponents"]) * 1.5), h["page"]))
        return {
            "filename": entry["filename"],
            "query": q_clean,
            "totalHits": len(hits),
            "pages": hits[:limit],
        }

    def _load_index_cache(self) -> None:
        if not self.index_file.is_file():
            self._cache = {}
            return
        try:
            raw = json.loads(self.index_file.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                self._cache = raw
        except Exception:
            self._cache = {}

    def _save_index_cache(self) -> None:
        try:
            _atomic_write_json(self.index_file, self._cache)
        except Exception:
            pass

    def get_configured_folders(self) -> list[str]:
        if not self.folders_file.is_file():
            return []
        try:
            data = json.loads(self.folders_file.read_text(encoding="utf-8"))
            if isinstance(data, list):
                return [str(p) for p in data if isinstance(p, str) and p.strip()]
            if isinstance(data, dict) and isinstance(data.get("folders"), list):
                return [str(p) for p in data["folders"] if isinstance(p, str) and p.strip()]
        except Exception:
            pass
        return []

    def save_configured_folders(self, folders: list[str]) -> list[str]:
        cleaned = _dedupe_preserve([str(Path(f).expanduser().resolve()) for f in folders if f.strip()])
        _atomic_write_json(self.folders_file, {"folders": cleaned, "updatedAt": _utc_now_iso()})
        return cleaned

    def add_folder(self, folder_path: str) -> list[str]:
        if is_protected_system_folder(folder_path):
            raise ValueError(f"Protected system directory cannot be indexed: {folder_path}")
        resolved = Path(folder_path).expanduser().resolve()
        if not resolved.is_dir():
            raise FileNotFoundError(f"Schematic folder does not exist: {resolved}")
        current = self.get_configured_folders()
        if str(resolved) not in current:
            current.append(str(resolved))
        saved = self.save_configured_folders(current)
        self.refresh_index()
        return saved

    def remove_folder(self, folder_path: str) -> list[str]:
        resolved = str(Path(folder_path).expanduser().resolve())
        current = [f for f in self.get_configured_folders() if f != resolved and f != folder_path]
        saved = self.save_configured_folders(current)
        self.refresh_index()
        return saved

    def _iter_source_files(self) -> list[tuple[Path, str]]:
        """Yield (file_path, source_label) from vault and configured folders."""
        results: list[tuple[Path, str]] = []
        seen_paths: set[str] = set()

        def _scan_dir(root: Path, source_label: str, max_depth: int = 4) -> None:
            if not root.is_dir():
                return
            root_depth = len(root.parts)
            for dirpath, dirnames, filenames in os.walk(root):
                cur = Path(dirpath)
                # Skip hidden dirs and cap recursion depth
                dirnames[:] = [d for d in dirnames if not d.startswith(".")]
                if len(cur.parts) - root_depth >= max_depth:
                    dirnames[:] = []
                for fname in sorted(filenames):
                    if fname.startswith("."):
                        continue
                    ext = Path(fname).suffix.lower()
                    if ext not in SUPPORTED_SCHEMATIC_EXTENSIONS:
                        continue
                    fpath = (cur / fname).resolve()
                    try:
                        fpath.relative_to(root.resolve())
                    except ValueError:
                        continue
                    key = str(fpath)
                    if key not in seen_paths and fpath.is_file():
                        seen_paths.add(key)
                        results.append((fpath, source_label))

        _scan_dir(self.vault_dir, "vault", max_depth=2)
        for folder in self.get_configured_folders():
            if not is_protected_system_folder(folder):
                _scan_dir(Path(folder), "folder", max_depth=4)
        return results

    def _parse_file(self, fpath: Path, source: str, mtime_ns: int, size: int) -> dict[str, Any]:
        ext = fpath.suffix.lower()
        fmt = ext.lstrip(".")
        if ext == ".pdf":
            pages_raw = extract_pdf_pages(fpath)
        else:
            pages_raw = _read_boardview_or_text(fpath)

        fname_upper = fpath.name.upper()
        all_boards: list[str] = [m.upper() for m in _BOARD_NUM_RE.findall(fname_upper)]
        all_models: list[str] = [m.upper() for m in _MODEL_NUM_RE.findall(fname_upper)]
        all_codenames: list[str] = [m.upper() for m in _CODENAME_RE.findall(fname_upper)]
        all_nets: list[str] = []
        all_comps: list[str] = []
        indexed_pages: list[dict[str, Any]] = []

        for idx, page_text in enumerate(pages_raw, start=1):
            p_boards = _BOARD_NUM_RE.findall(page_text)
            p_models = _MODEL_NUM_RE.findall(page_text)
            p_codes = _CODENAME_RE.findall(page_text)
            p_nets, p_comps = _extract_tokens(page_text)

            all_boards.extend(b.upper() for b in p_boards)
            all_models.extend(m.upper() for m in p_models)
            all_codenames.extend(c.upper() for c in p_codes)
            all_nets.extend(p_nets)
            all_comps.extend(p_comps)

            # Store trimmed page text (capped per page to keep index compact & <10ms)
            compact_text = re.sub(r"\s+", " ", page_text).strip()[:4000]
            indexed_pages.append(
                {
                    "page": idx,
                    "nets": p_nets[:200],
                    "components": p_comps[:200],
                    "text": compact_text,
                }
            )

        # Also infer linked boardNumbers / modelNumbers from LOGIC_BOARD_MAP if codename/model found
        uniq_boards = _dedupe_preserve(all_boards)
        uniq_models = _dedupe_preserve(all_models)
        uniq_codes = _dedupe_preserve(all_codenames)
        for bn in list(uniq_boards):
            meta = _BY_BOARD_NUMBER.get(bn)
            if meta:
                uniq_models = _dedupe_preserve(uniq_models + list(meta["modelNumbers"]))
                uniq_codes = _dedupe_preserve(uniq_codes + [meta["codename"]])

        uniq_nets = _dedupe_preserve(all_nets)
        uniq_comps = _dedupe_preserve(all_comps)

        return {
            "filename": fpath.name,
            "path": str(fpath),
            "source": source,
            "format": fmt,
            "mtimeNs": mtime_ns,
            "sizeBytes": size,
            "pageCount": len(indexed_pages),
            "boardNumbers": uniq_boards,
            "modelNumbers": uniq_models,
            "codenames": uniq_codes,
            "nets": uniq_nets[:600],
            "components": uniq_comps[:600],
            "netCount": len(uniq_nets),
            "componentCount": len(uniq_comps),
            "pages": indexed_pages,
            "indexedAt": _utc_now_iso(),
        }

    def refresh_index(self, force: bool = False) -> list[dict[str, Any]]:
        """Incrementally index vault + configured folders, caching by (abs_path, mtime_ns, size)."""
        files = self._iter_source_files()
        active_paths: set[str] = set()
        dirty = False

        for fpath, source in files:
            key = str(fpath)
            active_paths.add(key)
            try:
                st = fpath.stat()
            except OSError:
                continue
            cached = self._cache.get(key)
            if (
                not force
                and isinstance(cached, dict)
                and cached.get("mtimeNs") == st.st_mtime_ns
                and cached.get("sizeBytes") == st.st_size
                and cached.get("source") == source
            ):
                continue
            self._cache[key] = self._parse_file(fpath, source, st.st_mtime_ns, st.st_size)
            dirty = True

        # Prune removed files
        stale = [k for k in list(self._cache.keys()) if k not in active_paths]
        if stale:
            for k in stale:
                self._cache.pop(k, None)
            dirty = True

        if dirty or not self.index_file.is_file():
            self._save_index_cache()

        return sorted(self._cache.values(), key=lambda e: (e.get("source") != "vault", e.get("filename", "").lower()))

    def list_schematics(self) -> list[dict[str, Any]]:
        entries = self.refresh_index()
        return [
            {
                "filename": e["filename"],
                "path": e["path"],
                "source": e["source"],
                "format": e["format"],
                "sizeBytes": e["sizeBytes"],
                "pageCount": e["pageCount"],
                "boardNumbers": e["boardNumbers"],
                "modelNumbers": e["modelNumbers"],
                "codenames": e["codenames"],
                "netCount": e["netCount"],
                "componentCount": e["componentCount"],
                "indexedAt": e["indexedAt"],
            }
            for e in entries
        ]

    def resolve_file_path(self, filename: str) -> Optional[Path]:
        """
        Safely resolve a schematic file by exact basename inside the vault or registered folders.
        Blocks any path traversal attempts.
        """
        if not filename or "/" in filename or "\\" in filename or "\x00" in filename or ".." in filename:
            return None
        if Path(filename).suffix.lower() not in SUPPORTED_SCHEMATIC_EXTENSIONS:
            return None

        # 1. Check vault first
        vault_candidate = (self.vault_dir / filename).resolve()
        try:
            vault_candidate.relative_to(self.vault_dir.resolve())
            if vault_candidate.is_file():
                return vault_candidate
        except ValueError:
            return None

        # 2. Check indexed files in configured folders
        entries = self.refresh_index()
        allowed_roots = [Path(f).expanduser().resolve() for f in self.get_configured_folders() if not is_protected_system_folder(f)]
        for e in entries:
            if e.get("filename") == filename:
                cand = Path(e["path"]).resolve()
                for root in allowed_roots:
                    try:
                        cand.relative_to(root)
                        if cand.is_file():
                            return cand
                    except ValueError:
                        continue
        return None

    def find_matching_schematics(
        self,
        board_identity: dict[str, Any],
        target_nets: list[str],
        target_components: list[str],
        selected_schematic: Optional[str] = None,
    ) -> list[dict[str, Any]]:
        """
        Automatically pull all schematics/boardviews matching the failed Mac's
        820-XXXXX / AXXXX / codename, OR restrict strictly to `selected_schematic`
        when the technician has clicked/locked a specific schematic PDF/boardview.
        """
        entries = self.refresh_index()
        if not entries:
            return []

        locked_name = (selected_schematic or "").strip() or None
        if locked_name:
            locked_entry = self.get_entry_by_filename(locked_name)
            entries = [locked_entry] if locked_entry else []
            if not entries:
                return []

        want_boards = {b.upper() for b in board_identity.get("boardNumbers") or [] if b}
        want_models = {m.upper() for m in board_identity.get("modelNumbers") or [] if m}
        want_codename = (board_identity.get("codename") or "").upper()
        want_bc = (board_identity.get("boardConfig") or "").upper()

        norm_nets = [n.upper().strip() for n in target_nets if n and n.strip()]
        norm_comps = [c.upper().strip() for c in target_components if c and c.strip()]

        def _net_matches(candidate_net: str, pattern: str) -> bool:
            if pattern.endswith("*"):
                return candidate_net.startswith(pattern[:-1])
            return candidate_net == pattern or candidate_net.startswith(pattern + "_")

        def _match_page(page_entry: dict[str, Any]) -> tuple[list[str], list[str], str]:
            p_nets = [n.upper() for n in page_entry.get("nets", [])]
            p_comps = [c.upper() for c in page_entry.get("components", [])]
            p_text = page_entry.get("text", "")
            p_text_up = p_text.upper()

            hit_nets: list[str] = []
            for pat in norm_nets:
                if pat.endswith("*"):
                    prefix = pat[:-1]
                    for cn in p_nets:
                        if cn.startswith(prefix):
                            hit_nets.append(cn)
                    if prefix and prefix in p_text_up and not any(h.startswith(prefix) for h in hit_nets):
                        for tok in _NET_TOKEN_RE.findall(p_text_up):
                            if tok.startswith(prefix):
                                hit_nets.append(tok)
                else:
                    for cn in p_nets:
                        if _net_matches(cn, pat):
                            hit_nets.append(cn)
                    if pat in p_text_up and pat not in hit_nets:
                        hit_nets.append(pat)

            hit_comps: list[str] = []
            for comp in norm_comps:
                for cc in p_comps:
                    if cc == comp or (len(comp) >= 5 and cc.startswith(comp)):
                        hit_comps.append(cc)
                if re.search(rf"\b{re.escape(comp)}\b", p_text_up) and comp not in hit_comps:
                    hit_comps.append(comp)

            hit_nets = _dedupe_preserve(hit_nets)
            hit_comps = _dedupe_preserve(hit_comps)

            # Build focused snippet around first matched component or net
            snippet = ""
            if p_text and (hit_nets or hit_comps):
                anchor = (hit_comps + hit_nets)[0]
                pos = p_text_up.find(anchor)
                if pos >= 0:
                    start = max(0, pos - 70)
                    end = min(len(p_text), pos + 150)
                    prefix = "..." if start > 0 else ""
                    suffix = "..." if end < len(p_text) else ""
                    snippet = f"{prefix}{p_text[start:end].strip()}{suffix}"
                else:
                    snippet = p_text[:200]
            return hit_nets, hit_comps, snippet

        matches: list[tuple[int, dict[str, Any]]] = []
        for entry in entries:
            e_boards = {b.upper() for b in entry.get("boardNumbers", [])}
            e_models = {m.upper() for m in entry.get("modelNumbers", [])}
            e_codes = {c.upper() for c in entry.get("codenames", [])}
            fname_up = entry.get("filename", "").upper()

            matched_boards = sorted(want_boards & e_boards)
            matched_models = sorted(want_models & e_models)
            codename_hit = bool(want_codename and (want_codename in e_codes or want_codename in fname_up))
            bc_hit = bool(want_bc and want_bc in fname_up)

            score = 0
            reason = ""
            if locked_name:
                score = 120
                b_tag = ", ".join(matched_boards or entry.get("boardNumbers") or [])
                reason = (
                    f"Locked Active Schematic ({b_tag}) — Strict Single-Schematic Diagnosis"
                    if b_tag
                    else "Locked Active Schematic — Strict Single-Schematic Diagnosis"
                )
            elif matched_boards:
                score = 100
                reason = f"Exact logic board {', '.join(matched_boards)} match"
            elif matched_models:
                score = 85
                reason = f"Model number {', '.join(matched_models)} match"
            elif codename_hit or bc_hit:
                score = 75
                reason = f"Board codename {want_codename or want_bc} match"
            else:
                # If the schematic explicitly belongs to a different board, skip it
                if want_boards and e_boards and not (want_boards & e_boards):
                    continue
                if want_models and e_models and not (want_models & e_models):
                    continue
                # Otherwise allow generic/untagged schematic only if strong net/component overlap exists
                score = 0

            page_hits: list[dict[str, Any]] = []
            all_hit_nets: list[str] = []
            all_hit_comps: list[str] = []
            for p_entry in entry.get("pages", []):
                hn, hc, snip = _match_page(p_entry)
                if hn or hc:
                    all_hit_nets.extend(hn)
                    all_hit_comps.extend(hc)
                    page_hits.append(
                        {
                            "page": int(p_entry["page"]),
                            "matchedNets": hn,
                            "matchedComponents": hc,
                            "snippet": snip,
                        }
                    )

            all_hit_nets = _dedupe_preserve(all_hit_nets)
            all_hit_comps = _dedupe_preserve(all_hit_comps)

            if score == 0:
                if len(all_hit_nets) + len(all_hit_comps) >= 2:
                    score = 35
                    reason = "Subsystem net/component reference match (verify board revision)"
                else:
                    continue

            page_hits.sort(
                key=lambda p: (-(len(p["matchedNets"]) + len(p["matchedComponents"]) * 1.2), p["page"])
            )
            total_rank = score + min(40, len(all_hit_nets) * 4 + len(all_hit_comps) * 5)
            matches.append(
                (
                    total_rank,
                    {
                        "filename": entry["filename"],
                        "path": entry["path"],
                        "source": entry["source"],
                        "format": entry["format"],
                        "pageCount": entry["pageCount"],
                        "matchReason": reason,
                        "matchedBoards": matched_boards or entry.get("boardNumbers", []),
                        "pages": page_hits[:12],
                        "allMatchedNets": all_hit_nets,
                        "allMatchedComponents": all_hit_comps,
                    },
                )
            )

        matches.sort(key=lambda pair: (-pair[0], pair[1]["filename"].lower()))
        return [m for _, m in matches]


# ------------------------------------------------------------------------------
# Local Loopback-Only Ollama Detection & Optional Synthesis
# ------------------------------------------------------------------------------
def detect_local_ollama(timeout: float = 0.35) -> dict[str, Any]:
    """Check strictly local 127.0.0.1:11434 Ollama daemon without touching any network."""
    url = f"{LOCAL_OLLAMA_ENDPOINT}/api/tags"
    parsed = urllib.parse.urlparse(url)
    if parsed.hostname != "127.0.0.1":
        return {"available": False, "endpoint": LOCAL_OLLAMA_ENDPOINT, "models": []}
    try:
        req = urllib.request.Request(url, method="GET")
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status == 200:
                payload = json.loads(resp.read().decode("utf-8", errors="replace"))
                models = [
                    str(m.get("name"))
                    for m in (payload.get("models") or [])
                    if isinstance(m, dict) and m.get("name")
                ]
                return {"available": True, "endpoint": LOCAL_OLLAMA_ENDPOINT, "models": models}
    except Exception:
        pass
    return {"available": False, "endpoint": LOCAL_OLLAMA_ENDPOINT, "models": []}


def _synthesize_local_ollama_summary(report: dict[str, Any], timeout: float = 3.0) -> Optional[str]:
    """Optionally ask local 127.0.0.1:11434 Ollama for a concise board-level bench summary."""
    status = detect_local_ollama(timeout=0.5)
    if not status["available"] or not status["models"]:
        return None
    url = f"{LOCAL_OLLAMA_ENDPOINT}/api/generate"
    parsed = urllib.parse.urlparse(url)
    if parsed.hostname != "127.0.0.1":
        return None
    model = status["models"][0]
    prompt = (
        "Summarize this Apple logic-board DFU diagnostic report in 3 concise bench-repair sentences. "
        "Cite exact board number, rails, and schematic pages if present:\n"
        f"Device: {report['deviceSummary']}\n"
        f"Primary Fault: {report['primaryFault']}\n"
        f"Schematics: {report['schematicMatches'][:2]}"
    )
    body = json.dumps({"model": model, "prompt": prompt, "stream": False}).encode("utf-8")
    try:
        req = urllib.request.Request(
            url,
            data=body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=min(3.0, timeout)) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode("utf-8", errors="replace"))
                txt = str(data.get("response") or "").strip()
                return txt or None
    except Exception:
        return None
    return None


# ------------------------------------------------------------------------------
# Multi-Signal Apple Hardware & Firmware Diagnostic Rule Engine
# ------------------------------------------------------------------------------
_ERROR_CODE_PATTERNS: list[re.Pattern[str]] = [
    re.compile(r"\b(?:AMRestoreErrorDomain|AMRestore|iBridgeUpdater|Apple\s*Configurator|Restore)\s*(?:error|code)?\s*[:=#(\s]+(\d{1,5})\b", re.IGNORECASE),
    re.compile(r"\bError\s*[:=#(\s]+(\d{1,5})\b", re.IGNORECASE),
    re.compile(r"\berror\s+code\s*[:=]?\s*(\d{1,5})\b", re.IGNORECASE),
    re.compile(r"\b(4010|4013|4014|4005|4045|4047|3194|3014)\b"),
]


def _extract_non_benign_text_and_signals(
    log_text: str,
    ibridge_log_text: str,
    panic_text: str,
    explicit_checkpoints: Optional[list[Any]],
) -> tuple[str, list[str], list[str], list[str]]:
    """
    Filter benign AMPDevicesAgent lines, extract checkpoints & error codes, and collect
    clean signal lines for deterministic fault scoring.
    """
    raw_combined = "\n".join(p for p in (log_text or "", ibridge_log_text or "", panic_text or "") if p)
    clean_lines: list[str] = []
    checkpoints: list[str] = []
    error_codes: list[str] = []

    if explicit_checkpoints:
        for cp in explicit_checkpoints:
            if isinstance(cp, dict):
                cid = cp.get("checkpointId") or cp.get("id") or cp.get("hex")
                if cid:
                    checkpoints.append(str(cid).upper().replace("0X", "0x"))
            elif isinstance(cp, str) and cp.strip():
                checkpoints.append(cp.strip().upper().replace("0X", "0x"))

    for raw_ln in raw_combined.splitlines():
        ln = raw_ln.strip()
        if not ln:
            continue
        if is_amp_benign_line(ln):
            continue
        clean_lines.append(ln)
        parsed = parse_amp_log_line(ln)
        if parsed.get("checkpointId"):
            checkpoints.append(str(parsed["checkpointId"]))
        for pat in _ERROR_CODE_PATTERNS:
            for m in pat.findall(ln):
                code = str(m).strip()
                if code and code not in ("0", "2001", "2008"):
                    error_codes.append(code)

    # Also match standalone checkpoint hex IDs like 0x130C, 0x132F, 0x667, 0x60E
    for m_hex in re.findall(r"\b(0x(?:130C|132F|131D|1318|1332|1300|667|666|60E|609|61F|658|66F|6BF))\b", "\n".join(clean_lines), re.IGNORECASE):
        norm = f"0x{int(m_hex, 16):X}"
        checkpoints.append(norm)

    return (
        "\n".join(clean_lines),
        clean_lines,
        _dedupe_preserve(checkpoints),
        _dedupe_preserve(error_codes),
    )


def _find_evidence_lines(clean_lines: list[str], keywords: list[str], limit: int = 6) -> list[str]:
    hits: list[str] = []
    low_keys = [k.lower() for k in keywords]
    for ln in clean_lines:
        low_ln = ln.lower()
        if any(k in low_ln for k in low_keys):
            hits.append(ln[:220])
            if len(hits) >= limit:
                break
    return hits


def _build_rail_measurements(subsystem: str, arch: str) -> list[dict[str, str]]:
    if arch == "ibridge_t2":
        common_t2 = [
            {
                "rail": "PPBUS_G3H",
                "nominalVoltage": "12.3V–12.6V (battery/adapter)",
                "diodeModeRef": "0.380V–0.440V",
                "componentRef": "U7000 (ISL9240) / F7000",
                "notes": "Verify stable under RestoreOS USB-NCM load; droop triggers Error 4010 disconnect.",
            },
            {
                "rail": "PP1V8_SLPS2R",
                "nominalVoltage": "1.80V",
                "diodeModeRef": "0.320V–0.400V",
                "componentRef": "U7800 (T2 PMU)",
                "notes": "Always-on T2 SoC rail required for DFU/BridgeOS handoff.",
            },
        ]
        if subsystem == "ipd_aht_trackpad":
            return [
                {
                    "rail": "PP3V3_S4_TPAD",
                    "nominalVoltage": "3.30V",
                    "diodeModeRef": "0.400V–0.470V",
                    "componentRef": "J6700 (IPD Flex)",
                    "notes": "Check for liquid corrosion/short on J6700 pins; causes 0x130C / 0xE00002C0 update_aht abort.",
                },
                {
                    "rail": "PP5V_S4_TPAD",
                    "nominalVoltage": "5.00V",
                    "diodeModeRef": "0.440V–0.520V",
                    "componentRef": "J6700 (IPD Flex)",
                    "notes": "Force Touch actuator & trackpad supply; disconnect J6700 to isolate.",
                },
                *common_t2,
            ]
        if subsystem == "stockholm_se":
            return [
                {
                    "rail": "PP1V8_SLPS2R",
                    "nominalVoltage": "1.80V",
                    "diodeModeRef": "0.320V–0.400V",
                    "componentRef": "U3900 (Stockholm NFCC) / U7800",
                    "notes": "Powers Stockholm SE; check I2C_SE pull-up resistors & reset line.",
                },
                {
                    "rail": "PP3V3_G3H_RTC",
                    "nominalVoltage": "3.30V",
                    "diodeModeRef": "0.380V–0.460V",
                    "componentRef": "U7800 / U6960",
                    "notes": "Required for RTC & Secure Element ticket personalization.",
                },
            ]
        if subsystem == "macefi_spi":
            return [
                {
                    "rail": "PP3V3_G3H_RTC",
                    "nominalVoltage": "3.30V",
                    "diodeModeRef": "0.380V–0.460V",
                    "componentRef": "U6100 (MacEFI SPI ROM)",
                    "notes": "VCC rail for x86 UEFI SPI ROM; inspect termination resistors R6100–R6120.",
                },
                *common_t2,
            ]
        if subsystem == "nand_ans2_storage":
            return [
                {
                    "rail": "PP2V5_NAND_SSD0",
                    "nominalVoltage": "2.50V",
                    "diodeModeRef": "0.340V–0.420V",
                    "componentRef": "U9500 / U9580 (TPS62180)",
                    "notes": "Primary NAND core rail; short to ground causes instant Error 4013/4014/9.",
                },
                {
                    "rail": "PP0V9_SSD0",
                    "nominalVoltage": "0.90V",
                    "diodeModeRef": "0.240V–0.330V",
                    "componentRef": "U9500 / SSD0",
                    "notes": "NAND I/O controller supply; verify clean ramp during 0x60E.",
                },
                {
                    "rail": "PP1V8_SSD0",
                    "nominalVoltage": "1.80V",
                    "diodeModeRef": "0.310V–0.390V",
                    "componentRef": "U9500 / SSD0",
                    "notes": "NAND auxiliary rail.",
                },
                *common_t2,
            ]
        if subsystem == "usb_pd_power":
            return [
                {
                    "rail": "PPBUS_G3H",
                    "nominalVoltage": "12.3V–12.6V",
                    "diodeModeRef": "0.380V–0.440V",
                    "componentRef": "U7000 (ISL9240)",
                    "notes": "If stuck at 5V USB-PD, check PPBUS_G3H for short before replacing CD3215/CD3217.",
                },
                {
                    "rail": "PP3V3_UPC_XA_LDO",
                    "nominalVoltage": "3.30V",
                    "diodeModeRef": "0.450V–0.540V",
                    "componentRef": "U3100 / U3200 (CD3215/CD3217)",
                    "notes": "Compare diode mode across all CD3215/CD3217 LDOs (3V3, 1V8D, 1V8A, 1V1).",
                },
                {
                    "rail": "PP3V3_G3H_RTC",
                    "nominalVoltage": "3.30V",
                    "diodeModeRef": "0.380V–0.460V",
                    "componentRef": "U6960 / U7800",
                    "notes": "Must be present to boot T2 & negotiate 20V USB-PD.",
                },
            ]
        return [
            *common_t2,
            {
                "rail": "PP1V8_AWAKE",
                "nominalVoltage": "1.80V",
                "diodeModeRef": "0.310V–0.390V",
                "componentRef": "U7800 (T2 PMU)",
                "notes": "Must stay rock-solid across DFU -> Recovery -> RestoreOS transitions.",
            },
            {
                "rail": "PP3V3_G3H_RTC",
                "nominalVoltage": "3.30V",
                "diodeModeRef": "0.380V–0.460V",
                "componentRef": "U6960 / U7800",
                "notes": "Core always-on T2 RTC & SPI reference supply.",
            },
        ]

    # Apple Silicon (M1–M5) rail measurements
    common_as = [
        {
            "rail": "PPBUS_AON",
            "nominalVoltage": "12.0V–12.6V",
            "diodeModeRef": "0.390V–0.450V",
            "componentRef": "U5200 / U5700 (ISL9240/SN2501)",
            "notes": "Primary system bus; must remain stable without current-limit foldback.",
        },
        {
            "rail": "PP3V8_AON",
            "nominalVoltage": "3.80V",
            "diodeModeRef": "0.320V–0.390V",
            "componentRef": "U5700 / U7700 (MPMU)",
            "notes": "Feeds MPMU & SPMU primary LDOs/bucks; short here kills DFU.",
        },
        {
            "rail": "PP1V8_AON",
            "nominalVoltage": "1.80V",
            "diodeModeRef": "0.300V–0.380V",
            "componentRef": "U7700 (MPMU)",
            "notes": "Always-on Apple Silicon logic & SEP/SMC reference rail.",
        },
    ]
    if subsystem == "nand_ans2_storage":
        return [
            {
                "rail": "PP2V5_NAND_SSD0 / P2V5_NAND",
                "nominalVoltage": "2.50V",
                "diodeModeRef": "0.310V–0.400V",
                "componentRef": "U7700 (MPMU) / U8600 (NAND)",
                "notes": "Shorted NAND decoupling cap on P2V5_NAND causes Error 4013/4014/21/9 during ANS2 init.",
            },
            {
                "rail": "PP0V9_SSD0",
                "nominalVoltage": "0.90V",
                "diodeModeRef": "0.230V–0.320V",
                "componentRef": "U7700 / U8600",
                "notes": "Verify clean 0.9V ramp when iBoot probes ANS2 NVMe controller.",
            },
            {
                "rail": "PP1V25_S2",
                "nominalVoltage": "1.25V",
                "diodeModeRef": "0.260V–0.340V",
                "componentRef": "U7700 / U8100",
                "notes": "S2 power rail feeding NAND/SoC I/O.",
            },
            *common_as,
        ]
    if subsystem == "usb_pd_power":
        return [
            {
                "rail": "PP3V3_S2_UPC",
                "nominalVoltage": "3.30V",
                "diodeModeRef": "0.430V–0.520V",
                "componentRef": "UF400 / UF500 (CD3217/SN2501)",
                "notes": "ACE USB-C controller supply; compare CC1/CC2 diode readings across ports.",
            },
            *common_as,
        ]
    return [
        *common_as,
        {
            "rail": "PPVDD_SOC_S1",
            "nominalVoltage": "0.65V–0.90V (dynamic)",
            "diodeModeRef": "0.040V–0.110V",
            "componentRef": "U7700 / U8100 (MPMU/SPMU)",
            "notes": "Core Apple Silicon SoC rail; verify zero dead short (<0.015V diode mode).",
        },
        {
            "rail": "PP1V25_S2",
            "nominalVoltage": "1.25V",
            "diodeModeRef": "0.260V–0.340V",
            "componentRef": "U7700 (MPMU)",
            "notes": "Required during RecoveryOS / RestoreOS handoff.",
        },
    ]


def _format_schematic_hint(schematic_matches: list[dict[str, Any]], target_refs: list[str]) -> str:
    if not schematic_matches:
        return f"Inspect {', '.join(target_refs[:4])} on logic board schematic/boardview."
    top = schematic_matches[0]
    fname = top["filename"]
    pages = top.get("pages") or []
    if pages:
        best_pages = [str(p["page"]) for p in pages[:3]]
        refs = _dedupe_preserve(
            [c for p in pages[:2] for c in p.get("matchedComponents", [])[:3]]
            + [n for p in pages[:2] for n in p.get("matchedNets", [])[:3]]
        )
        ref_txt = f" ({', '.join(refs[:5])})" if refs else ""
        return f"Open {fname} page(s) {', '.join(best_pages)}{ref_txt}"
    return f"Open {fname} and search for {', '.join(target_refs[:4])}"


def analyze_failed_device_offline(
    log_text: str = "",
    device: Optional[dict[str, Any]] = None,
    checkpoints: Optional[list[Any]] = None,
    ibridge_log_text: str = "",
    usb_pd_metrics: Optional[dict[str, Any]] = None,
    panic_text: str = "",
    data_dir: Optional[Path] = None,
    enable_local_ollama: bool = False,
    schematic_library: Optional[SchematicLibrary] = None,
    selected_schematic: Optional[str] = None,
    strict_schematic_only: bool = True,
) -> dict[str, Any]:
    """
    100% offline Apple hardware & firmware diagnostic engine with automatic
    schematic/boardview matching, strict single-schematic lock mode, and exact
    PDF page localization.
    """
    dev = dict(device or {})
    combined_raw = "\n".join(p for p in (log_text or "", ibridge_log_text or "", panic_text or "") if p)

    lib = schematic_library
    if lib is None and data_dir is not None:
        lib = SchematicLibrary(Path(data_dir))

    locked_schematic_name = (selected_schematic or "").strip() or None
    locked_entry: Optional[dict[str, Any]] = None
    if locked_schematic_name and lib is not None:
        locked_entry = lib.get_entry_by_filename(locked_schematic_name)

    # When locked to a specific schematic, feed its board/model tags into board resolution
    # so the AI Brain scopes architecture, rails, and components strictly to THAT schematic!
    schematic_identity_hint = ""
    if locked_entry is not None:
        schematic_identity_hint = " ".join(
            [
                locked_entry.get("filename", ""),
                *(locked_entry.get("boardNumbers") or []),
                *(locked_entry.get("modelNumbers") or []),
                *(locked_entry.get("codenames") or []),
            ]
        )
        # If technician explicitly locked a schematic that identifies a specific logic board,
        # prioritize that schematic's board over generic/empty device metadata.
        if (locked_entry.get("boardNumbers") or locked_entry.get("modelNumbers")) and strict_schematic_only:
            board_identity = resolve_logic_board_identity(
                product_type=None,
                board_config=None,
                chip_id=None,
                board_id=None,
                model_name=None,
                log_text=schematic_identity_hint,
            )
            if not board_identity.get("boardNumbers"):
                board_identity = resolve_logic_board_identity(
                    product_type=dev.get("productType"),
                    board_config=dev.get("boardConfig"),
                    chip_id=dev.get("chipId"),
                    board_id=dev.get("boardId"),
                    model_name=dev.get("modelName"),
                    log_text=combined_raw + "\n" + schematic_identity_hint,
                )
        else:
            board_identity = resolve_logic_board_identity(
                product_type=dev.get("productType"),
                board_config=dev.get("boardConfig"),
                chip_id=dev.get("chipId"),
                board_id=dev.get("boardId"),
                model_name=dev.get("modelName"),
                log_text=combined_raw + "\n" + schematic_identity_hint,
            )
    else:
        board_identity = resolve_logic_board_identity(
            product_type=dev.get("productType"),
            board_config=dev.get("boardConfig"),
            chip_id=dev.get("chipId"),
            board_id=dev.get("boardId"),
            model_name=dev.get("modelName"),
            log_text=combined_raw,
        )
    arch = board_identity["architecture"]

    clean_text, clean_lines, found_checkpoints, found_errors = _extract_non_benign_text_and_signals(
        log_text=log_text,
        ibridge_log_text=ibridge_log_text,
        panic_text=panic_text,
        explicit_checkpoints=checkpoints,
    )
    low = clean_text.lower()
    cp_set = {c.upper().replace("0X", "0x") for c in found_checkpoints}
    err_set = set(found_errors)

    # ------------------------------------------------------------------
    # Multi-Signal Candidate Scoring Matrix
    # ------------------------------------------------------------------
    candidates: list[dict[str, Any]] = []

    # 1. Trackpad / IPD Flex & AHT Controller (0x130C / 0xE00002C0 / update_aht / ipd update failed)
    ipd_score = 0
    if "0x130C" in cp_set or "0xe00002c0" in low or "update_aht" in low or "ipd update failed" in low:
        ipd_score += 88
    if "trackpad" in low or "j6700" in low or "aht" in low:
        ipd_score += 12
    if "4010" in err_set and ipd_score > 0:
        ipd_score += 7  # Classic Intel T2 0x130C -> Error 4010 RestoreOS abort chain
    if ipd_score > 0:
        ipd_nets = ["PP3V3_S4_TPAD", "PP5V_S4_TPAD", "SPI_IPD_*", "IPD_SPI_*", "PPBUS_G3H", "PP1V8_SLPS2R"]
        ipd_comps = ["J6700", "U7800", "U7000", "JP600", "JT400", "U4800"]
        candidates.append(
            {
                "subsystem": "ipd_aht_trackpad",
                "score": min(98, ipd_score),
                "severity": "critical",
                "title": "IPD Flex / Trackpad AHT Controller Failure (Checkpoint 0x130C)",
                "rootCause": (
                    "AMRestore aborted during checkpoint 0x130C (update_aht / 0xE00002C0) while flashing "
                    "the Trackpad/Keyboard AHT coprocessor. Liquid damage, pinched IPD flex cable, or a "
                    "shorted PP3V3_S4_TPAD / PP5V_S4_TPAD rail on J6700 causes T2/RestoreOS to drop off USB "
                    "(often surfacing as Error 4010)."
                ),
                "evidence": _find_evidence_lines(
                    clean_lines,
                    ["0x130c", "0xe00002c0", "update_aht", "ipd update failed", "4010", "restoreos device removed"],
                ),
                "targetNets": ipd_nets,
                "targetComponents": ipd_comps,
            }
        )

    # 2. Error 4010 / RestoreOS Disconnect & Power Rail Droop
    e4010_score = 0
    if "4010" in err_set or "error 4010" in low:
        e4010_score += 78
    if "restoreos device removed before restored completed" in low or "restoreos device removed" in low:
        e4010_score += 20
    if "failed to get board config from recovery mode device" in low:
        e4010_score += 18
    if e4010_score > 0:
        nets_4010 = (
            ["PPBUS_G3H", "PP3V3_G3H_RTC", "PP1V8_SLPS2R", "PP3V3_S4_TPAD", "SPI_IPD_*", "PP3V3_UPC_*"]
            if arch == "ibridge_t2"
            else ["PPBUS_AON", "PP3V8_AON", "PP1V8_AON", "PP1V25_S2", "PP3V3_S2_UPC"]
        )
        comps_4010 = (
            ["U7000", "ISL9240", "U7800", "J6700", "CD3215", "CD3217", "U3100", "U3200"]
            if arch == "ibridge_t2"
            else ["U5200", "U5700", "U7700", "U8100", "CD3217", "SN2501"]
        )
        candidates.append(
            {
                "subsystem": "restoreos_power_disconnect",
                "score": min(95, e4010_score),
                "severity": "critical",
                "title": "Error 4010 — RestoreOS USB Disconnect / Power Rail Droop or Flex Contention",
                "rootCause": (
                    "The target Mac dropped off USB during the DFU -> Recovery -> RestoreOS handoff "
                    "(Error 4010 / RestoreOS device removed). Primary bench causes are: (1) PPBUS_G3H / "
                    "PPBUS_AON voltage droop or degraded battery rail under RestoreOS load, (2) shorted "
                    "IPD/Trackpad flex (J6700) dragging down S4/SPI rails, (3) Recovery Mode entered "
                    "instead of true DFU, or (4) USB-C host port/hub contention."
                ),
                "evidence": _find_evidence_lines(
                    clean_lines,
                    ["4010", "restoreos device removed", "failed to get board config", "recovery mode device"],
                ),
                "targetNets": nets_4010,
                "targetComponents": comps_4010,
            }
        )

    # 3. Stockholm NFC / Secure Element (0x132F / Stockholm / SE,Ticket / Error 53 / 56)
    se_score = 0
    if "0x132F" in cp_set or "await_update_se" in low or "stockholm" in low or "se,ticket" in low:
        se_score += 85
    if "53" in err_set or "56" in err_set:
        se_score += 75
    if se_score > 0:
        candidates.append(
            {
                "subsystem": "stockholm_se",
                "score": min(96, se_score),
                "severity": "critical",
                "title": "Stockholm Secure Element / NFC Personalization Fault (0x132F / Error 53/56)",
                "rootCause": (
                    "Restore failed during Stockholm Secure Element (SE) firmware update or SE,Ticket "
                    "personalization (0x132F / Error 53/56). Inspect U3900/NFCC power (PP1V8_SLPS2R / "
                    "PP1V8_AON), I2C_SE clock/data pull-ups, and verify board-paired SE IC integrity."
                ),
                "evidence": _find_evidence_lines(
                    clean_lines,
                    ["0x132f", "stockholm", "se,ticket", "await_update_se", "53", "56"],
                ),
                "targetNets": ["PP1V8_SLPS2R", "PP1V8_AON", "I2C_SE*", "SPI_SE*", "SE_RESET*", "PP3V3_G3H_RTC"],
                "targetComponents": ["U3900", "NFCC", "U7800", "U7700"],
            }
        )

    # 4. MacEFI SPI ROM (0x667 / 0x666 / MacEFI / EFI SPI)
    efi_score = 0
    if "0x667" in cp_set or "wait_for_macefi_firmware_update" in low or "macefi" in low:
        efi_score += 86
    if "0x666" in cp_set or "efi spi" in low or "spi_bios" in low or "u6100" in low:
        efi_score += 22
    if efi_score > 0:
        candidates.append(
            {
                "subsystem": "macefi_spi",
                "score": min(95, efi_score),
                "severity": "critical",
                "title": "MacEFI x86 SPI Flash ROM Update Fault (Checkpoint 0x667)",
                "rootCause": (
                    "T2 failed while flashing or verifying the MacEFI x86 SPI ROM (U6100) at checkpoint "
                    "0x667. Check PP3V3_G3H_RTC at U6100, corroded SPI_BIOS_* series termination resistors, "
                    "or corrupted/locked SPI flash chip."
                ),
                "evidence": _find_evidence_lines(
                    clean_lines,
                    ["0x667", "0x666", "macefi", "efi", "spi", "u6100"],
                ),
                "targetNets": ["PP3V3_G3H_RTC", "SPI_BIOS_*", "SPI_SOC_ROM_*", "PP1V8_SLPS2R"],
                "targetComponents": ["U6100", "U7800", "R6100", "R6110"],
            }
        )

    # 5. NAND / ANS2 Storage & SoC/PMU (Error 4013 / 4014 / 21 / 35 / 4005 / 9 + ANS2 / NAND / SEP / iBoot / DRAM)
    nand_score = 0
    nand_err_hits = err_set & {"4013", "4014", "21", "35", "4005", "9"}
    if nand_err_hits:
        nand_score += 74
    if any(tok in low for tok in ("ans2", "nand", "nvme", "effaceable", "apfs", "update_nand_firmware")):
        nand_score += 22
    if any(cp in cp_set for cp in ("0x60E", "0x61F", "0x658", "0x1300", "0x609")):
        nand_score += 14
    if any(tok in low for tok in ("sep", "iboot", "dram", "ddr")) and nand_err_hits:
        nand_score += 10
    if nand_score > 0:
        nand_nets = (
            ["PP2V5_NAND_SSD0", "PP0V9_SSD0", "PP1V8_SSD0", "PP1V8_SLPS2R", "PP0V9_SLPDDR", "PPBUS_G3H", "PP3V3_UPC_*"]
            if arch == "ibridge_t2"
            else [
                "PP2V5_NAND_SSD0",
                "P2V5_NAND",
                "PP0V9_SSD0",
                "PP1V8_SSD0",
                "PPBUS_AON",
                "PP3V8_AON",
                "PP1V8_AON",
                "PP1V25_S2",
                "PPVDD_SOC_S1",
                "USBC_*_CC1",
            ]
        )
        nand_comps = (
            ["U9500", "U9580", "TPS62180", "U7800", "CD3215", "CD3217", "U7000"]
            if arch == "ibridge_t2"
            else ["U8600", "UN000", "U7700", "U8100", "U5200", "U5700", "CD3217", "SN2501"]
        )
        err_label = "/".join(sorted(nand_err_hits)) if nand_err_hits else "ANS2/NAND"
        candidates.append(
            {
                "subsystem": "nand_ans2_storage",
                "score": min(97, nand_score),
                "severity": "critical",
                "title": f"NAND / ANS2 Storage Rail or SoC/PMU Communication Fault (Error {err_label})",
                "rootCause": (
                    f"Restore aborted with {err_label} during NAND/ANS2 storage initialization, iBoot/DRAM "
                    "handoff, or SEP bring-up. On Mac logic boards this strongly indicates a shorted or "
                    "missing NAND rail (PP2V5_NAND_SSD0 / P2V5_NAND, PP0V9_SSD0, PP1V8_SSD0), failing "
                    "TPS62180/MPMU regulator, bad NAND module, or SoC/PMU rail collapse under load."
                ),
                "evidence": _find_evidence_lines(
                    clean_lines,
                    ["4013", "4014", "4005", "ans2", "nand", "nvme", "sep", "iboot", "dram", "0x60e", "0x61f", "0x658"],
                ),
                "targetNets": nand_nets,
                "targetComponents": nand_comps,
            }
        )

    # 6. Intel T2 BridgeOS / RecoveryOS Failure (Error 75 / 78 / 6 / 4047)
    t2_bridge_score = 0
    t2_err_hits = err_set & {"75", "78", "6", "4047"}
    if t2_err_hits:
        t2_bridge_score += 80
    if ("bridgeos" in low or "keybag" in low) and (t2_err_hits or arch == "ibridge_t2"):
        t2_bridge_score += 14
    if t2_bridge_score > 0:
        candidates.append(
            {
                "subsystem": "t2_bridgeos_recovery",
                "score": min(94, t2_bridge_score),
                "severity": "critical",
                "title": f"Intel T2 BridgeOS / RecoveryOS Restore Failure (Error {'/'.join(sorted(t2_err_hits)) or 'BridgeOS'})",
                "rootCause": (
                    "Intel T2 BridgeOS/RecoveryOS failed during Revive or Restore. Common hardware causes "
                    "include unstable T2 SLPS2R/AWAKE rails (U7800), SSD keybag/NAND corruption, corrupt "
                    "BridgeOS volume requiring full Restore (not Revive), or IPD/TouchBar flex interference."
                ),
                "evidence": _find_evidence_lines(
                    clean_lines,
                    ["75", "78", "4047", "bridgeos", "keybag", "recoveryos", "touchbar"],
                ),
                "targetNets": ["PP1V8_SLPS2R", "PP1V1_SLPS2R", "PP0V8_SLPS2R", "PP1V8_AWAKE", "PP2V5_NAND_SSD0", "PP3V3_S4_TPAD", "PPBUS_G3H"],
                "targetComponents": ["U7800", "U9500", "U9580", "J6700", "U6100", "U7000"],
            }
        )

    # 7. Host / TSS / USB-C Retimer / Cable Drop (Error 10 / 3194 / 3014 / 4045 / 0x1318 / 0x131D)
    host_tss_score = 0
    host_err_hits = err_set & {"10", "3194", "3014", "4045"}
    if host_err_hits:
        host_tss_score += 78
    if any(tok in low for tok in ("gs.apple.com", "tss", "personalization failed", "0x1318", "0x131d", "usbcretimer", "ace3")):
        host_tss_score += 20
    if host_tss_score > 0:
        candidates.append(
            {
                "subsystem": "host_tss_usb_retimer",
                "score": min(92, host_tss_score),
                "severity": "warning" if (host_err_hits & {"10", "3194", "3014"}) else "critical",
                "title": f"Host macOS / TSS Signing or USB-C Retimer / ACE3 Fault (Error {'/'.join(sorted(host_err_hits)) or 'TSS/USB-C'})",
                "rootCause": (
                    "Failure indicates either host macOS/Apple Configurator version mismatch or blocked "
                    "TSS signing (gs.apple.com) for Error 10/3194/3014, OR USB-C retimer / ACE3 PD "
                    "communication drop (Error 4045 / 0x1318 / 0x131D) caused by damaged USB-C cable or port IC."
                ),
                "evidence": _find_evidence_lines(
                    clean_lines,
                    ["3194", "3014", "4045", "error 10", "gs.apple.com", "tss", "0x1318", "0x131d", "retimer"],
                ),
                "targetNets": ["PP3V3_UPC_*", "PP3V3_S2_UPC", "USBC_*_CC1", "USBC_*_CC2", "PPBUS_AON", "PPBUS_G3H"],
                "targetComponents": ["CD3215", "CD3217", "SN2501", "U3100", "U3200", "U5200", "UF400", "UF500", "U2800", "UF260"],
            }
        )

    # 8. Kernel Panic / UART Hardware Signatures
    panic_combined = "\n".join(p for p in (panic_text or "", clean_text) if p)
    p_low = panic_combined.lower()
    if any(tok in p_low for tok in ("panic(", "kernel panic", "watchdog timeout", "applesmc", "pmgr", "dcp", "i2c")):
        panic_score = 82 if (panic_text or "panic(" in p_low or "kernel panic" in p_low) else 60
        p_nets = ["PPBUS_AON", "PP3V8_AON", "PP1V8_AON", "PPVDD_SOC_S1", "PP1V25_S2"] if arch != "ibridge_t2" else ["PPBUS_G3H", "PP1V8_SLPS2R", "PP1V8_AWAKE", "PP3V3_G3H_RTC"]
        p_comps = ["U7700", "U8100", "U5200"] if arch != "ibridge_t2" else ["U7800", "U7000"]
        sub_detail = "SoC / PMGR / SMC"
        if "ans2" in p_low or "nvme" in p_low:
            sub_detail = "ANS2 NVMe / NAND Storage"
            p_nets = ["PP2V5_NAND_SSD0", "P2V5_NAND", "PP0V9_SSD0", "PP1V8_SSD0"] + p_nets
            p_comps = ["U8600", "UN000", "U9500", "U9580"] + p_comps
        elif "dcp" in p_low or "0x1332" in cp_set:
            sub_detail = "DCP / Display TCON (eDP)"
            p_nets = ["EDP_*", "LPDP_*", "PP3V3_S2", "PP5V_S2"] + p_nets
            p_comps = ["U5900", "J8500"] + p_comps
        elif "i2c" in p_low or "applesmc" in p_low:
            sub_detail = "I2C Bus / AppleSMC Sensor & PMU"
            p_nets = ["I2C_*", "SMC_*"] + p_nets
        candidates.append(
            {
                "subsystem": "kernel_panic_uart",
                "score": min(94, panic_score),
                "severity": "critical",
                "title": f"Kernel Panic / UART Hardware Fault ({sub_detail})",
                "rootCause": (
                    f"Kernel panic or UART trace implicates {sub_detail}. Hardware bus timeouts, PMGR "
                    "watchdog resets, or sensor I2C/SMC NAKs typically stem from a pulled-down rail, "
                    "corroded I2C pull-up resistor, or failing PMU/NAND/TCON IC."
                ),
                "evidence": _find_evidence_lines(
                    panic_combined.splitlines(),
                    ["panic", "watchdog", "ans2", "sep", "pmgr", "dcp", "applesmc", "i2c"],
                ),
                "targetNets": _dedupe_preserve(p_nets),
                "targetComponents": _dedupe_preserve(p_comps),
            }
        )

    # 9. USB-PD Power Delivery Anomaly (5V stuck / <15W / low amperage)
    pd_score = 0
    pd_evidence: list[str] = []
    if isinstance(usb_pd_metrics, dict) and usb_pd_metrics:
        volts = usb_pd_metrics.get("voltageV") if usb_pd_metrics.get("voltageV") is not None else usb_pd_metrics.get("voltage")
        amps = usb_pd_metrics.get("currentA") if usb_pd_metrics.get("currentA") is not None else usb_pd_metrics.get("current")
        watts = usb_pd_metrics.get("powerW") if usb_pd_metrics.get("powerW") is not None else usb_pd_metrics.get("watts")
        try:
            v_val = float(volts) if volts is not None else None
            a_val = float(amps) if amps is not None else None
            w_val = float(watts) if watts is not None else (v_val * a_val if v_val is not None and a_val is not None else None)
            if v_val is not None and 0.5 < v_val <= 5.6:
                pd_score += 80
                pd_evidence.append(f"USB-PD stuck at {v_val:.2f}V (failed to negotiate 20V PD contract)")
            if w_val is not None and w_val < 15.0:
                pd_score += 12
                pd_evidence.append(f"Low input power draw: {w_val:.2f}W (< 15W threshold)")
            if a_val is not None and a_val <= 0.05:
                pd_score += 8
                pd_evidence.append(f"Near-zero current draw ({a_val:.3f}A) — CD3215/CD3217 or primary rail blocked")
        except (TypeError, ValueError):
            pass
    if "5v stuck" in low or "stuck at 5v" in low or "cd3215" in low or "cd3217" in low:
        pd_score = max(pd_score, 76)
        pd_evidence.extend(_find_evidence_lines(clean_lines, ["5v", "cd3215", "cd3217", "isl9240", "ppbus"]))

    if pd_score > 0:
        pd_nets = (
            ["PPBUS_G3H", "PP3V3_G3H_RTC", "PP3V3_UPC_*", "PP1V5_UPC_*", "USBC_*_CC1", "USBC_*_CC2", "PPDCIN_G3H"]
            if arch == "ibridge_t2"
            else ["PPBUS_AON", "PP3V8_AON", "PP3V3_S2_UPC", "USBC_*_CC1", "USBC_*_CC2", "PPDCIN_AON"]
        )
        pd_comps = (
            ["CD3215", "CD3217", "U3100", "U3200", "UB300", "UB400", "U7000", "ISL9240", "F7000"]
            if arch == "ibridge_t2"
            else ["CD3217", "SN2501", "U5200", "U5700", "UF400", "UF500", "U7700"]
        )
        candidates.append(
            {
                "subsystem": "usb_pd_power",
                "score": min(95, pd_score),
                "severity": "critical",
                "title": "USB-PD Stuck at 5V / ACE Controller or Primary Power Bus Fault",
                "rootCause": (
                    "USB-C power delivery failed to negotiate 20V (< 15W). On Intel T2 and Apple Silicon "
                    "boards this points to a shorted PPBUS_G3H/PPBUS_AON rail, missing 3V3/1V8/1V1 ACE "
                    "LDOs, damaged CD3215/CD3217/SN2501 controller, or faulty ISL9240 buck-boost charger."
                ),
                "evidence": _dedupe_preserve(pd_evidence)[:6],
                "targetNets": pd_nets,
                "targetComponents": pd_comps,
            }
        )

    # 10. Display / eDP TCON / Touch ID / Backlight-Only Post-Restore Hang
    disp_score = 0
    if any(cp in cp_set for cp in ("0x1304", "0x1305", "0x1308", "0x1332")):
        disp_score += 82
    if any(tok in low for tok in ("backlight", "edp", "tcon", "alscam", "mesa", "touchid", "touch id", "lid angle", "displaypipe")):
        disp_score += 76
    if disp_score > 0:
        disp_nets = (
            ["PP5V_S0_ALSCAM", "PP3V3_S0SW_LCD", "PP5V_S0SW_LCD", "EDP_*", "I2C_ALS_*", "MESA_*", "PPBUS_G3H"]
            if arch == "ibridge_t2"
            else ["PP3V3_S2_DISP", "PP5V_S2_DISP", "PP1V8_S2", "LPDP_*", "EDP_*", "I2C_DISP_*", "MESA_*", "PPBUS_AON"]
        )
        disp_comps = (
            ["J8500", "J6600", "U8400", "U8500", "U7800"]
            if arch == "ibridge_t2"
            else ["JP600", "J8500", "J6600", "U5900", "UP800", "U7700"]
        )
        candidates.append(
            {
                "subsystem": "display_touchid_backlight",
                "score": min(93, disp_score),
                "severity": "critical",
                "title": "Display eDP / TCON / Backlight or Touch ID (Mesa) Bus Fault",
                "rootCause": (
                    "Log/symptoms point to Display eDP/TCON, Backlight driver, Ambient Light Sensor, or "
                    "Touch ID (Mesa) flex interference. A shorted ALSCAM/LCD rail or faulty display/Touch ID "
                    "flex commonly causes backlight-only hangs after progress bar completion or aborts at 0x1304/0x1332."
                ),
                "evidence": _find_evidence_lines(
                    clean_lines,
                    ["backlight", "edp", "tcon", "alscam", "mesa", "touch", "display", "0x1304", "0x1308", "0x1332"],
                ),
                "targetNets": disp_nets,
                "targetComponents": disp_comps,
            }
        )

    # 11. Battery Gas Gauge / Charger IC / I2C SMBUS Pull-Down (Mid-Restore 80-90% Shutdown)
    bmu_score = 0
    if "0x130A" in cp_set or any(tok in low for tok in ("bmu", "gas gauge", "smbus", "i2c_pwr", "charger", "isl9240", "sn2501", "battery health", "battery disconnect")):
        bmu_score += 80
    if bmu_score > 0:
        bmu_nets = (
            ["PPBUS_G3H", "PPVBAT_G3H_CHGR_REG", "SMC_BC_ACOK", "I2C_PWR_SCL", "I2C_PWR_SDA", "CHGR_*", "PP3V3_G3H_RTC"]
            if arch == "ibridge_t2"
            else ["PPBUS_AON", "PPVBAT_AON", "I2C_SMC_PWR_*", "CHGR_*", "PP3V8_AON"]
        )
        bmu_comps = ["U7000", "ISL9240", "J6950", "F7000", "Q7030", "Q7040"] if arch == "ibridge_t2" else ["U5200", "U5700", "SN2501", "J5150"]
        candidates.append(
            {
                "subsystem": "battery_charger_smbus",
                "score": min(92, bmu_score),
                "severity": "critical",
                "title": "Battery Gas Gauge (BMU) / Charger IC / I2C Power Bus Fault",
                "rootCause": (
                    "Battery management unit (BMU) or charger IC (ISL9240/SN2501) telemetry fault. A failing "
                    "battery pulling I2C_PWR_SCL/SDA low or unstable charging current frequently causes mid-restore "
                    "power cuts at 80–90% when RestoreOS spikes CPU + NAND current."
                ),
                "evidence": _find_evidence_lines(
                    clean_lines,
                    ["0x130a", "bmu", "gas gauge", "smbus", "i2c_pwr", "charger", "isl9240", "sn2501", "battery"],
                ),
                "targetNets": bmu_nets,
                "targetComponents": bmu_comps,
            }
        )

    # 12. DRAM / LPDDR Memory Calibration & Training Fault
    dram_score = 0
    if any(tok in low for tok in ("lpddr", "dram training", "ddr calibration", "memtest", "memory error", "ram init")):
        dram_score += 85
    if dram_score > 0:
        dram_nets = (
            ["PP0V9_SLPDDR", "PP1V1_S3", "PP1V8_SLPS2R", "PPBUS_G3H"]
            if arch == "ibridge_t2"
            else ["PPVDD_DRAM_S1", "PP1V06_S2", "PP1V25_S2", "PPVDD_SOC_S1", "PP3V8_AON"]
        )
        dram_comps = ["U7800", "U1000", "U7000"] if arch == "ibridge_t2" else ["U7700", "U8100", "U0600"]
        candidates.append(
            {
                "subsystem": "dram_lpddr_training",
                "score": min(94, dram_score),
                "severity": "critical",
                "title": "LPDDR / DRAM Calibration or Memory Rail Instability",
                "rootCause": (
                    "iBSS/iBoot reported DRAM training or memory initialization failure. Indicates missing or noisy "
                    "LPDDR supply rail (PP1V1_S3 / PP0V9_SLPDDR / PPVDD_DRAM_S1), cracked solder ball under SoC/RAM, "
                    "or PMU buck phase failure."
                ),
                "evidence": _find_evidence_lines(clean_lines, ["lpddr", "dram", "ddr", "memtest", "memory", "ram"]),
                "targetNets": dram_nets,
                "targetComponents": dram_comps,
            }
        )

    # 13. Wi-Fi / Bluetooth / PCIe Enumeration Fault
    wlan_score = 0
    if "0x1311" in cp_set or any(tok in low for tok in ("update_wlan", "wlan", "bluetooth", "pcie link", "broadcom", "airport")):
        wlan_score += 78
    if wlan_score > 0:
        wlan_nets = ["PP3V3_S2_WLBT", "PP3V3_S4_WLBT", "PP1V8_S2_WLBT", "PCIE_WLBT_*", "PP3V8_AON", "PPBUS_G3H"]
        wlan_comps = ["U3700", "UW000", "J3700", "U7800", "U7700"]
        candidates.append(
            {
                "subsystem": "wlan_bt_pcie",
                "score": min(90, wlan_score),
                "severity": "warning",
                "title": "Wi-Fi / Bluetooth Module or PCIe Rail Enumeration Fault",
                "rootCause": (
                    "RestoreOS or XNU failed to initialize the Wi-Fi/BT PCIe module. Check WLBT 3.3V/1.8V "
                    "supplies, PCIe AC coupling capacitors, and corrosion around the wireless IC."
                ),
                "evidence": _find_evidence_lines(clean_lines, ["0x1311", "wlan", "bluetooth", "pcie", "broadcom", "airport"]),
                "targetNets": wlan_nets,
                "targetComponents": wlan_comps,
            }
        )

    # Sort candidates by score descending
    candidates.sort(key=lambda c: -c["score"])

    if candidates:
        primary = candidates[0]
        secondary = candidates[1:4]
    else:
        default_nets = list(board_identity["primaryRails"][:8])
        default_comps = [ic["ref"].split("/")[0] for ic in board_identity["keyIcs"][:6]]
        primary = {
            "subsystem": "general_dfu_triage",
            "score": 45 if clean_lines else 30,
            "severity": "info" if not clean_lines else "warning",
            "title": "Baseline DFU / Logic Board Triage (No Fatal Error Signature Detected)",
            "rootCause": (
                "No fatal AMRestore error code, hardware checkpoint abort, or kernel panic signature was "
                "found after filtering benign Apple AMPDevicesAgent lines. Proceed with standard DFU port "
                "verification, cable check, and baseline primary power rail inspection."
            ),
            "evidence": clean_lines[:4] if clean_lines else ["No raw error log lines supplied; resolved hardware profile only."],
            "targetNets": default_nets,
            "targetComponents": default_comps,
        }
        secondary = []

    # Merge primary + top secondary target nets/components so schematic lookup covers full fault path
    combined_target_nets = list(primary["targetNets"])
    combined_target_comps = list(primary["targetComponents"])
    for sec in secondary[:2]:
        combined_target_nets.extend(sec["targetNets"][:4])
        combined_target_comps.extend(sec["targetComponents"][:4])
    combined_target_nets = _dedupe_preserve(combined_target_nets)
    combined_target_comps = _dedupe_preserve(combined_target_comps)

    # ------------------------------------------------------------------
    # Automatic Schematic & Boardview Pulling (or Strict Locked Schematic Mode)
    # ------------------------------------------------------------------
    schematic_matches: list[dict[str, Any]] = []
    total_indexed = 0
    if lib is not None:
        all_indexed = lib.refresh_index()
        total_indexed = len(all_indexed)
        schematic_matches = lib.find_matching_schematics(
            board_identity=board_identity,
            target_nets=combined_target_nets,
            target_components=combined_target_comps,
            selected_schematic=locked_schematic_name if strict_schematic_only else None,
        )

    boards_searched = list(board_identity["boardNumbers"])
    if locked_entry is not None and strict_schematic_only:
        coverage_hint = (
            f"LOCKED strictly to '{locked_entry['filename']}' — diagnosing exclusively from this schematic "
            f"({locked_entry.get('pageCount', 0)} pages, {locked_entry.get('netCount', 0)} indexed nets)."
        )
    elif schematic_matches:
        coverage_hint = (
            f"Automatically matched {len(schematic_matches)} local schematic/boardview file(s) "
            f"for {', '.join(boards_searched or board_identity['modelNumbers'] or ['this board'])}."
        )
    elif total_indexed == 0:
        coverage_hint = (
            f"No schematics indexed yet. Drop {', '.join(boards_searched) or 'your 820-XXXXX'} "
            "PDF/boardview into the Schematic Vault or link your local macOS schematics folder."
        )
    else:
        coverage_hint = (
            f"Indexed {total_indexed} schematic(s), but none matched {', '.join(boards_searched or ['this board'])}. "
            "Add the matching 820-XXXXX PDF or .brd boardview to auto-localize exact pages."
        )

    # ------------------------------------------------------------------
    # Tailored Bench Diagnostic Steps & Rail Measurements
    # ------------------------------------------------------------------
    rail_measurements: list[dict[str, Any]] = [
        dict(r) for r in _build_rail_measurements(primary["subsystem"], arch)
    ]

    # Cross-reference every rail against the matched/locked schematic's real indexed pages
    if schematic_matches:
        primary_sm = schematic_matches[0]
        primary_entry = lib.get_entry_by_filename(primary_sm["filename"]) if lib is not None else None
        if primary_entry is not None:
            for rm in rail_measurements:
                rail_tokens = [tok.strip().upper() for tok in rm["rail"].split("/") if tok.strip()]
                found_pages: list[int] = []
                for pg in (primary_entry.get("pages") or []):
                    p_nets_up = {n.upper() for n in (pg.get("nets") or [])}
                    p_txt_up = (pg.get("text") or "").upper()
                    if any(rt in p_nets_up or rt in p_txt_up for rt in rail_tokens):
                        found_pages.append(int(pg["page"]))
                rm["foundInSchematic"] = len(found_pages) > 0
                rm["schematicPages"] = found_pages[:6]

            # In strict single-schematic mode, also surface extra real power rails found directly
            # on the matched fault pages of THAT schematic so the technician sees the exact board nets!
            if locked_entry is not None and strict_schematic_only:
                existing_rails = {r["rail"].upper() for r in rail_measurements}
                discovered_map: dict[str, list[int]] = {}
                for pg_hit in primary_sm.get("pages", [])[:8]:
                    pnum = int(pg_hit["page"])
                    for net_name in pg_hit.get("matchedNets", []):
                        up = net_name.upper()
                        if up.startswith(("PP", "P2V", "P3V", "P1V", "P5V", "P0V")) and not any(up in er for er in existing_rails):
                            discovered_map.setdefault(up, []).append(pnum)
                for extra_net, pnums in list(discovered_map.items())[:5]:
                    rail_measurements.append(
                        {
                            "rail": extra_net,
                            "nominalVoltage": "Verify per schematic",
                            "diodeModeRef": "Compare vs known-good (no 0.000V short)",
                            "componentRef": f"{primary_sm['filename']} p.{pnums[0]}",
                            "notes": f"Extracted directly from locked schematic '{primary_sm['filename']}' on fault-matched page(s) {', '.join(str(p) for p in sorted(set(pnums))[:4])}.",
                            "foundInSchematic": True,
                            "schematicPages": sorted(set(pnums))[:6],
                        }
                    )
    top_hint = _format_schematic_hint(schematic_matches, combined_target_comps + combined_target_nets)

    diagnostic_steps = _build_diagnostic_steps(
        subsystem=primary["subsystem"],
        arch=arch,
        board_identity=board_identity,
        schematic_matches=schematic_matches,
        default_hint=top_hint,
    )

    device_summary = {
        "modelName": board_identity["modelName"],
        "productType": board_identity["productType"] or dev.get("productType") or "",
        "boardConfig": board_identity["boardConfig"] or dev.get("boardConfig") or "",
        "chipId": board_identity["chipId"] or dev.get("chipId") or "",
        "boardId": board_identity["boardId"] or dev.get("boardId") or "",
        "ecid": dev.get("ecid") or "",
        "architecture": arch,
        "boardNumbers": board_identity["boardNumbers"],
        "modelNumbers": board_identity["modelNumbers"],
        "codename": board_identity["codename"],
    }

    report: dict[str, Any] = {
        "analysisId": f"ai-{uuid.uuid4().hex[:12]}",
        "generatedAt": _utc_now_iso(),
        "engine": ENGINE_NAME,
        "offlineOnly": True,
        "confidence": int(primary["score"]),
        "severity": primary["severity"],
        "deviceSummary": device_summary,
        "primaryFault": {
            "subsystem": primary["subsystem"],
            "title": primary["title"],
            "rootCause": primary["rootCause"],
            "evidence": primary["evidence"],
            "errorCodes": found_errors,
            "checkpoints": found_checkpoints,
        },
        "secondarySuspects": [
            {
                "subsystem": s["subsystem"],
                "confidence": int(s["score"]),
                "reason": s["rootCause"],
                "targetNets": s["targetNets"],
                "targetComponents": s["targetComponents"],
            }
            for s in secondary
        ],
        "schematicMatches": schematic_matches,
        "schematicCoverage": {
            "matchedCount": len(schematic_matches),
            "totalIndexed": total_indexed,
            "boardNumbersSearched": boards_searched,
            "hint": coverage_hint,
        },
        "railMeasurements": rail_measurements,
        "diagnosticSteps": diagnostic_steps,
        "lockedSchematic": (
            {
                "filename": locked_entry["filename"],
                "path": locked_entry["path"],
                "format": locked_entry["format"],
                "pageCount": locked_entry["pageCount"],
                "boardNumbers": locked_entry["boardNumbers"],
                "modelNumbers": locked_entry["modelNumbers"],
                "netCount": locked_entry["netCount"],
                "componentCount": locked_entry["componentCount"],
                "strictMode": bool(strict_schematic_only),
                "vaultDir": str(lib.vault_dir) if lib is not None else "",
            }
            if locked_entry is not None
            else None
        ),
        "localLlmSummary": None,
    }

    if enable_local_ollama:
        report["localLlmSummary"] = _synthesize_local_ollama_summary(report, timeout=3.0)

    return report


def _build_diagnostic_steps(
    subsystem: str,
    arch: str,
    board_identity: dict[str, Any],
    schematic_matches: list[dict[str, Any]],
    default_hint: str,
) -> list[dict[str, Any]]:
    board_lbl = ", ".join(board_identity.get("boardNumbers") or []) or board_identity.get("modelName", "Logic Board")

    def _hint_for(targets: list[str]) -> str:
        if not schematic_matches:
            return default_hint
        want = {t.upper() for t in targets}
        for sm in schematic_matches:
            for p in sm.get("pages", []):
                p_all = {x.upper() for x in (p.get("matchedComponents", []) + p.get("matchedNets", []))}
                if want & p_all:
                    return f"Open {sm['filename']} page {p['page']} ({', '.join(sorted(want & p_all)[:4])})"
        return default_hint

    if subsystem == "ipd_aht_trackpad":
        return [
            {
                "stepNumber": 1,
                "phase": "Isolation",
                "title": "Disconnect IPD / Trackpad Flex (J6700) & Retry DFU",
                "action": "Power off board, disconnect battery and J6700 IPD flex cable, then re-enter DFU and test Revive/Restore.",
                "expectedResult": "Restore progresses past checkpoint 0x130C if trackpad/flex was dragging down SPI or S4 rails.",
                "schematicHint": _hint_for(["J6700", "PP3V3_S4_TPAD", "PP5V_S4_TPAD"]),
            },
            {
                "stepNumber": 2,
                "phase": "Microscopy",
                "title": "Inspect J6700 Connector & Trackpad Power Rails",
                "action": "Inspect J6700 under microscope for green corrosion/bridged pins; measure diode mode on PP3V3_S4_TPAD and PP5V_S4_TPAD.",
                "expectedResult": "Clean pins and diode mode ~0.400V–0.520V with no short to ground.",
                "schematicHint": _hint_for(["J6700", "PP3V3_S4_TPAD", "PP5V_S4_TPAD"]),
            },
            {
                "stepNumber": 3,
                "phase": "Power Verification",
                "title": "Confirm PPBUS_G3H & T2 PMU (U7800) Stability",
                "action": f"On {board_lbl}, verify PPBUS_G3H (12.6V) and PP1V8_SLPS2R (1.8V) remain steady during RestoreOS USB-NCM transfer.",
                "expectedResult": "Zero voltage droop during RestoreOS enumeration.",
                "schematicHint": _hint_for(["PPBUS_G3H", "U7000", "U7800", "PP1V8_SLPS2R"]),
            },
        ]

    if subsystem == "restoreos_power_disconnect":
        return [
            {
                "stepNumber": 1,
                "phase": "DFU & Cable Check",
                "title": "Verify True DFU Entry & Direct Host USB-C Cable",
                "action": "Use a direct Apple USB-C charge/data cable (no hub) into the exact DFU port; confirm DFU (not Recovery) before starting.",
                "expectedResult": "Stable DFU -> Recovery -> RestoreOS (2s USB debounce) handoff without premature disconnect.",
                "schematicHint": _hint_for(["CD3215", "CD3217", "U3100", "U3200", "U5200"]),
            },
            {
                "stepNumber": 2,
                "phase": "Flex Isolation",
                "title": "Isolate J6700 IPD Flex & Peripherals",
                "action": "Disconnect non-essential flex cables (especially J6700 IPD/Trackpad & TouchBar) and test bare-board DFU restore with known-good power.",
                "expectedResult": "Eliminates peripheral short or SPI contention dropping RestoreOS.",
                "schematicHint": _hint_for(["J6700", "PP3V3_S4_TPAD"]),
            },
            {
                "stepNumber": 3,
                "phase": "Primary Bus Check",
                "title": "Measure Primary Bus Under Load",
                "action": f"Probe {'PPBUS_G3H (U7000/ISL9240)' if arch == 'ibridge_t2' else 'PPBUS_AON & PP3V8_AON (U5700/U7700)'} with oscilloscope or bench PSU during RestoreOS boot.",
                "expectedResult": "Rail holds steady at ~12.6V without collapsing during USB-NCM activation.",
                "schematicHint": _hint_for(["PPBUS_G3H", "PPBUS_AON", "U7000", "U5700", "U7800", "U7700"]),
            },
        ]

    if subsystem == "nand_ans2_storage":
        return [
            {
                "stepNumber": 1,
                "phase": "Diode Mode Check",
                "title": "Check NAND Storage Rails for Short to Ground",
                "action": f"On {board_lbl}, measure diode mode on PP2V5_NAND_SSD0 / P2V5_NAND, PP0V9_SSD0, and PP1V8_SSD0 with power disconnected.",
                "expectedResult": "PP2V5_NAND ~0.310V–0.420V; PP0V9_SSD0 ~0.230V–0.330V (no 0.000V dead short).",
                "schematicHint": _hint_for(["PP2V5_NAND_SSD0", "P2V5_NAND", "PP0V9_SSD0", "U9500", "U8600"]),
            },
            {
                "stepNumber": 2,
                "phase": "Regulator Check",
                "title": "Verify NAND Buck Regulator / MPMU Output",
                "action": f"Probe {'U9500/U9580 (TPS62180)' if arch == 'ibridge_t2' else 'U7700 (MPMU) & U8600 NAND decoupling caps'} under thermal camera if shorted; verify 2.5V and 0.9V ramp during DFU.",
                "expectedResult": "Clean 2.50V and 0.90V rails with no thermal hotspot.",
                "schematicHint": _hint_for(["U9500", "U9580", "TPS62180", "U7700", "U8600"]),
            },
            {
                "stepNumber": 3,
                "phase": "SoC / PMU Verification",
                "title": "Verify Core SoC & PMU Sequencing Rails",
                "action": f"Verify {'PP1V8_SLPS2R / PP0V9_SLPDDR at U7800' if arch == 'ibridge_t2' else 'PPBUS_AON, PP3V8_AON, PP1V25_S2, and PPVDD_SOC_S1 at U7700/U8100'}.",
                "expectedResult": "All S2/AON/SLPS2R rails present and within ±3% tolerance.",
                "schematicHint": _hint_for(["U7800", "U7700", "U8100", "PPBUS_AON", "PP3V8_AON", "PPVDD_SOC_S1"]),
            },
        ]

    if subsystem == "stockholm_se":
        return [
            {
                "stepNumber": 1,
                "phase": "SE Power Check",
                "title": "Measure Stockholm Secure Element Supply (U3900)",
                "action": "Verify 1.8V on PP1V8_SLPS2R/PP1V8_AON at U3900 (NFCC) and inspect surrounding capacitors for liquid damage.",
                "expectedResult": "Stable 1.80V supply and clean diode mode reading.",
                "schematicHint": _hint_for(["U3900", "NFCC", "PP1V8_SLPS2R", "PP1V8_AON"]),
            },
            {
                "stepNumber": 2,
                "phase": "Bus Integrity",
                "title": "Probe I2C_SE / SPI_SE Pull-Ups & Reset",
                "action": "Measure diode mode and pull-up voltages on I2C_SE / SPI_SE lines between U3900 and T2/SoC.",
                "expectedResult": "Matching diode readings on SDA/SCL and clean 1.8V pull-ups.",
                "schematicHint": _hint_for(["I2C_SE", "SPI_SE", "U3900", "U7800"]),
            },
        ]

    if subsystem == "macefi_spi":
        return [
            {
                "stepNumber": 1,
                "phase": "SPI Power & Resistors",
                "title": "Inspect MacEFI SPI ROM (U6100) & Termination Resistors",
                "action": "Measure PP3V3_G3H_RTC (3.3V) at U6100 pin 8 and check SPI_BIOS_* series resistors (R6100–R6120) for open/corroded joints.",
                "expectedResult": "3.30V at U6100 VCC and nominal resistor continuity (15–33 ohm).",
                "schematicHint": _hint_for(["U6100", "PP3V3_G3H_RTC", "R6100"]),
            },
            {
                "stepNumber": 2,
                "phase": "Flash Verification",
                "title": "Backup & Verify SPI Flash Chip Integrity",
                "action": "If rails and resistors pass, dump U6100 with an external SPI programmer to verify chip responsiveness before full DFU Restore.",
                "expectedResult": "Clean JEDEC ID read and writable SPI flash.",
                "schematicHint": _hint_for(["U6100", "U7800"]),
            },
        ]

    if subsystem == "usb_pd_power":
        return [
            {
                "stepNumber": 1,
                "phase": "Primary Short Check",
                "title": "Check PPBUS & Always-On Rails Before Swapping ACE ICs",
                "action": f"Measure diode mode on {'PPBUS_G3H and PP3V3_G3H_RTC' if arch == 'ibridge_t2' else 'PPBUS_AON and PP3V8_AON'} to rule out downstream shorts blocking 20V negotiation.",
                "expectedResult": "Diode mode ~0.380V–0.450V (not shorted).",
                "schematicHint": _hint_for(["PPBUS_G3H", "PPBUS_AON", "PP3V8_AON", "U7000", "U5700"]),
            },
            {
                "stepNumber": 2,
                "phase": "USB-C ACE LDO Check",
                "title": "Compare CD3215 / CD3217 / SN2501 LDOs Across All Ports",
                "action": "Measure 3V3, 1V8D, 1V8A, and 1V1 LDO rails + CC1/CC2 diode mode on every USB-C controller IC.",
                "expectedResult": "All ports match within ±0.030V; any outlier indicates a faulty ACE IC.",
                "schematicHint": _hint_for(["CD3215", "CD3217", "SN2501", "U3100", "U3200", "U5200", "UF400"]),
            },
        ]

    return [
        {
            "stepNumber": 1,
            "phase": "Power & Telemetry",
            "title": f"Verify Baseline Primary Rails on {board_lbl}",
            "action": f"Confirm USB-PD negotiates 20V and verify {', '.join(board_identity['primaryRails'][:4])} are present and stable.",
            "expectedResult": "20V PD negotiation and clean primary power rails.",
            "schematicHint": default_hint,
        },
        {
            "stepNumber": 2,
            "phase": "DFU Verification",
            "title": "Test Bare-Board DFU Revive/Restore With Known-Good IPSW",
            "action": "Use direct USB-C cable into exact DFU port, disconnect non-essential flexes, and capture full AMRestore / iBridgeUpdater log.",
            "expectedResult": "Clean completion or exact checkpoint ID for targeted schematic pinpointing.",
            "schematicHint": default_hint,
        },
    ]
