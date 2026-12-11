"""
Apple Mac Hardware Board Catalog keyed by (ChipID, BoardID).
Covers Intel T2 (0x8012) and Apple Silicon M1–M5 SoCs for exact DFU boardConfig,
productType, modelName, and physical DFU USB-C port identification.
"""

from __future__ import annotations

import re
from typing import Any, Optional

_HEX_RE = re.compile(r"^[0-9A-Fa-f]{1,8}$")

# ChipID -> (architecture, chipFamily, requiredFirmwareKind)
CHIP_FAMILY_META: dict[int, tuple[str, str, str]] = {
    0x8012: ("ibridge_t2", "Apple T2 (iBridgeOS)", "ibridge"),
    0x8103: ("apple_silicon", "Apple M1", "universal_mac"),
    0x6000: ("apple_silicon", "Apple M1 Pro", "universal_mac"),
    0x6001: ("apple_silicon", "Apple M1 Max", "universal_mac"),
    0x6002: ("apple_silicon", "Apple M1 Ultra", "universal_mac"),
    0x8112: ("apple_silicon", "Apple M2", "universal_mac"),
    0x6020: ("apple_silicon", "Apple M2 Pro", "universal_mac"),
    0x6021: ("apple_silicon", "Apple M2 Max", "universal_mac"),
    0x6022: ("apple_silicon", "Apple M2 Ultra", "universal_mac"),
    0x8122: ("apple_silicon", "Apple M3", "universal_mac"),
    0x6030: ("apple_silicon", "Apple M3 Pro", "universal_mac"),
    0x6031: ("apple_silicon", "Apple M3 Max", "universal_mac"),
    0x6032: ("apple_silicon", "Apple M3 Ultra", "universal_mac"),
    0x6034: ("apple_silicon", "Apple M3 Max", "universal_mac"),
    0x8132: ("apple_silicon", "Apple M4", "universal_mac"),
    0x6040: ("apple_silicon", "Apple M4 Pro", "universal_mac"),
    0x6041: ("apple_silicon", "Apple M4 Max", "universal_mac"),
    0x6042: ("apple_silicon", "Apple M4 Ultra", "universal_mac"),
    0x8142: ("apple_silicon", "Apple M5", "universal_mac"),
}

_KNOWN_CHIP_DECIMALS = set(CHIP_FAMILY_META.keys())

_T2_LAPTOP_DFU_PORT = "Front-left USB-C port (closest to trackpad)"
_AS_LAPTOP_REAR_DFU_PORT = "Rear-left USB-C port (closest to hinge)"
_AS_LAPTOP_MAGSAFE_DFU_PORT = "Rear-left USB-C port (beside MagSafe 3 / closest to hinge)"
_AS_M4_M5_FRONT_DFU_PORT = (
    "WARNING (M4/M5): FRONT left-side USB-C port (closest to trackpad), NOT the rear port beside MagSafe 3"
)

# (chip_id_int, board_id_int) -> board metadata
APPLE_BOARD_CATALOG: dict[tuple[int, int], dict[str, str]] = {
    # ------------------------------------------------------------------
    # Intel Mac + Apple T2 Security Chip (CPID 0x8012 / iBridgeOS)
    # ------------------------------------------------------------------
    (0x8012, 0x0A): {
        "boardConfig": "j137ap",
        "productType": "iBridge2,1",
        "modelName": 'iMac Pro 27" (2017, T2)',
        "dfuPortHint": "Rear rightmost Thunderbolt 3 port (closest to 10Gb Ethernet)",
    },
    (0x8012, 0x0C): {
        "boardConfig": "j680ap",
        "productType": "iBridge2,3",
        "modelName": 'MacBook Pro 15" (2018–2019, T2)',
        "dfuPortHint": _T2_LAPTOP_DFU_PORT,
    },
    (0x8012, 0x0E): {
        "boardConfig": "j132ap",
        "productType": "iBridge2,4",
        "modelName": 'MacBook Pro 13" (2018–2019, 4-TB3, T2)',
        "dfuPortHint": _T2_LAPTOP_DFU_PORT,
    },
    (0x8012, 0x20): {
        "boardConfig": "j174ap",
        "productType": "iBridge2,5",
        "modelName": "Mac mini (2018, T2)",
        "dfuPortHint": "Rear rightmost Thunderbolt 3 port (closest to HDMI)",
    },
    (0x8012, 0x22): {
        "boardConfig": "j160ap",
        "productType": "iBridge2,6",
        "modelName": "Mac Pro (2019, T2)",
        "dfuPortHint": "Top-right Thunderbolt 3 port farthest from power button (tower) / front-left TB3 (rack)",
    },
    (0x8012, 0x24): {
        "boardConfig": "j213ap",
        "productType": "iBridge2,10",
        "modelName": 'MacBook Pro 13" (2019, 2-TB3, T2)',
        "dfuPortHint": _T2_LAPTOP_DFU_PORT,
    },
    (0x8012, 0x26): {
        "boardConfig": "j152fap",
        "productType": "iBridge2,14",
        "modelName": 'MacBook Pro 16" (2019, T2)',
        "dfuPortHint": _T2_LAPTOP_DFU_PORT,
    },
    (0x8012, 0x28): {
        "boardConfig": "j214kap",
        "productType": "iBridge2,15",
        "modelName": 'MacBook Pro 13" (2020, 4-TB3, T2)',
        "dfuPortHint": _T2_LAPTOP_DFU_PORT,
    },
    (0x8012, 0x2A): {
        "boardConfig": "j140kap",
        "productType": "iBridge2,12",
        "modelName": 'MacBook Air 13" (2020, T2)',
        "dfuPortHint": _T2_LAPTOP_DFU_PORT,
    },
    (0x8012, 0x36): {
        "boardConfig": "j185ap",
        "productType": "iBridge2,19",
        "modelName": 'iMac 27" (2020, T2)',
        "dfuPortHint": "Rear rightmost Thunderbolt 3 port (closest to Ethernet)",
    },
    (0x8012, 0x37): {
        "boardConfig": "j140aap",
        "productType": "iBridge2,8",
        "modelName": 'MacBook Air 13" Retina (2018–2019, T2)',
        "dfuPortHint": _T2_LAPTOP_DFU_PORT,
    },
    (0x8012, 0x3F): {
        "boardConfig": "j230kap",
        "productType": "iBridge2,16",
        "modelName": 'MacBook Pro 13" (2020, 2-TB3, T2)',
        "dfuPortHint": _T2_LAPTOP_DFU_PORT,
    },
    # ------------------------------------------------------------------
    # Apple Silicon M1 Family (0x8103 / 0x6000 / 0x6001 / 0x6002)
    # ------------------------------------------------------------------
    (0x8103, 0x22): {
        "boardConfig": "j274ap",
        "productType": "Macmini9,1",
        "modelName": "Mac mini (M1, 2020)",
        "dfuPortHint": "Rear Thunderbolt port closest to Ethernet",
    },
    (0x8103, 0x24): {
        "boardConfig": "j293ap",
        "productType": "MacBookPro17,1",
        "modelName": 'MacBook Pro 13" (M1, 2020)',
        "dfuPortHint": _AS_LAPTOP_REAR_DFU_PORT,
    },
    (0x8103, 0x26): {
        "boardConfig": "j313ap",
        "productType": "MacBookAir10,1",
        "modelName": 'MacBook Air 13" (M1, 2020)',
        "dfuPortHint": _AS_LAPTOP_REAR_DFU_PORT,
    },
    (0x8103, 0x28): {
        "boardConfig": "j456ap",
        "productType": "iMac21,1",
        "modelName": 'iMac 24" (M1, 4-Port, 2021)',
        "dfuPortHint": "Rear Thunderbolt port closest to power cord",
    },
    (0x8103, 0x2A): {
        "boardConfig": "j457ap",
        "productType": "iMac21,2",
        "modelName": 'iMac 24" (M1, 2-Port, 2021)',
        "dfuPortHint": "Rear Thunderbolt port closest to power cord",
    },
    (0x6000, 0x08): {
        "boardConfig": "j314sap",
        "productType": "MacBookPro18,3",
        "modelName": 'MacBook Pro 14" (M1 Pro, 2021)',
        "dfuPortHint": _AS_LAPTOP_MAGSAFE_DFU_PORT,
    },
    (0x6000, 0x0A): {
        "boardConfig": "j316sap",
        "productType": "MacBookPro18,1",
        "modelName": 'MacBook Pro 16" (M1 Pro, 2021)',
        "dfuPortHint": _AS_LAPTOP_MAGSAFE_DFU_PORT,
    },
    (0x6001, 0x08): {
        "boardConfig": "j314cap",
        "productType": "MacBookPro18,4",
        "modelName": 'MacBook Pro 14" (M1 Max, 2021)',
        "dfuPortHint": _AS_LAPTOP_MAGSAFE_DFU_PORT,
    },
    (0x6001, 0x0A): {
        "boardConfig": "j316cap",
        "productType": "MacBookPro18,2",
        "modelName": 'MacBook Pro 16" (M1 Max, 2021)',
        "dfuPortHint": _AS_LAPTOP_MAGSAFE_DFU_PORT,
    },
    (0x6001, 0x0C): {
        "boardConfig": "j375cap",
        "productType": "Mac13,1",
        "modelName": "Mac Studio (M1 Max, 2022)",
        "dfuPortHint": "Rear rightmost Thunderbolt port next to 10Gb Ethernet",
    },
    (0x6002, 0x0C): {
        "boardConfig": "j375dap",
        "productType": "Mac13,2",
        "modelName": "Mac Studio (M1 Ultra, 2022)",
        "dfuPortHint": "Rear rightmost Thunderbolt port next to 10Gb Ethernet",
    },
    # ------------------------------------------------------------------
    # Apple Silicon M2 Family (0x8112 / 0x6020 / 0x6021 / 0x6022)
    # ------------------------------------------------------------------
    (0x8112, 0x22): {
        "boardConfig": "j473ap",
        "productType": "Mac14,3",
        "modelName": "Mac mini (M2, 2023)",
        "dfuPortHint": "Rear Thunderbolt port closest to Ethernet",
    },
    (0x8112, 0x24): {
        "boardConfig": "j493ap",
        "productType": "Mac14,7",
        "modelName": 'MacBook Pro 13" (M2, 2022)',
        "dfuPortHint": _AS_LAPTOP_REAR_DFU_PORT,
    },
    (0x8112, 0x28): {
        "boardConfig": "j413ap",
        "productType": "Mac14,2",
        "modelName": 'MacBook Air 13" (M2, 2022)',
        "dfuPortHint": _AS_LAPTOP_MAGSAFE_DFU_PORT,
    },
    (0x8112, 0x2A): {
        "boardConfig": "j415ap",
        "productType": "Mac14,15",
        "modelName": 'MacBook Air 15" (M2, 2023)',
        "dfuPortHint": _AS_LAPTOP_MAGSAFE_DFU_PORT,
    },
    (0x6020, 0x04): {
        "boardConfig": "j474sap",
        "productType": "Mac14,12",
        "modelName": "Mac mini (M2 Pro, 2023)",
        "dfuPortHint": "Rear Thunderbolt port closest to Ethernet",
    },
    (0x6020, 0x08): {
        "boardConfig": "j414sap",
        "productType": "Mac14,9",
        "modelName": 'MacBook Pro 14" (M2 Pro, 2023)',
        "dfuPortHint": _AS_LAPTOP_MAGSAFE_DFU_PORT,
    },
    (0x6020, 0x0A): {
        "boardConfig": "j416sap",
        "productType": "Mac14,10",
        "modelName": 'MacBook Pro 16" (M2 Pro, 2023)',
        "dfuPortHint": _AS_LAPTOP_MAGSAFE_DFU_PORT,
    },
    (0x6021, 0x08): {
        "boardConfig": "j414cap",
        "productType": "Mac14,5",
        "modelName": 'MacBook Pro 14" (M2 Max, 2023)',
        "dfuPortHint": _AS_LAPTOP_MAGSAFE_DFU_PORT,
    },
    (0x6021, 0x0A): {
        "boardConfig": "j416cap",
        "productType": "Mac14,6",
        "modelName": 'MacBook Pro 16" (M2 Max, 2023)',
        "dfuPortHint": _AS_LAPTOP_MAGSAFE_DFU_PORT,
    },
    (0x6021, 0x0C): {
        "boardConfig": "j475cap",
        "productType": "Mac14,13",
        "modelName": "Mac Studio (M2 Max, 2023)",
        "dfuPortHint": "Rear rightmost Thunderbolt port next to 10Gb Ethernet",
    },
    (0x6022, 0x0C): {
        "boardConfig": "j475dap",
        "productType": "Mac14,14",
        "modelName": "Mac Studio (M2 Ultra, 2023)",
        "dfuPortHint": "Rear rightmost Thunderbolt port next to 10Gb Ethernet",
    },
    (0x6022, 0x0E): {
        "boardConfig": "j180dap",
        "productType": "Mac14,8",
        "modelName": "Mac Pro (M2 Ultra, 2023)",
        "dfuPortHint": "Rear Thunderbolt port farthest from power button",
    },
    # ------------------------------------------------------------------
    # Apple Silicon M3 Family (0x8122 / 0x6030 / 0x6031 / 0x6032)
    # ------------------------------------------------------------------
    (0x8122, 0x24): {
        "boardConfig": "j504ap",
        "productType": "Mac15,3",
        "modelName": 'MacBook Pro 14" (M3, 2023)',
        "dfuPortHint": _AS_LAPTOP_MAGSAFE_DFU_PORT,
    },
    (0x8122, 0x28): {
        "boardConfig": "j613ap",
        "productType": "Mac15,12",
        "modelName": 'MacBook Air 13" (M3, 2024)',
        "dfuPortHint": _AS_LAPTOP_MAGSAFE_DFU_PORT,
    },
    (0x8122, 0x2A): {
        "boardConfig": "j615ap",
        "productType": "Mac15,13",
        "modelName": 'MacBook Air 15" (M3, 2024)',
        "dfuPortHint": _AS_LAPTOP_MAGSAFE_DFU_PORT,
    },
    (0x6030, 0x08): {
        "boardConfig": "j514sap",
        "productType": "Mac15,6",
        "modelName": 'MacBook Pro 14" (M3 Pro, 2023)',
        "dfuPortHint": _AS_LAPTOP_MAGSAFE_DFU_PORT,
    },
    (0x6030, 0x0A): {
        "boardConfig": "j516sap",
        "productType": "Mac15,7",
        "modelName": 'MacBook Pro 16" (M3 Pro, 2023)',
        "dfuPortHint": _AS_LAPTOP_MAGSAFE_DFU_PORT,
    },
    (0x6031, 0x08): {
        "boardConfig": "j514cap",
        "productType": "Mac15,8",
        "modelName": 'MacBook Pro 14" (M3 Max, 2023)',
        "dfuPortHint": _AS_LAPTOP_MAGSAFE_DFU_PORT,
    },
    (0x6031, 0x0A): {
        "boardConfig": "j516cap",
        "productType": "Mac15,9",
        "modelName": 'MacBook Pro 16" (M3 Max, 2023)',
        "dfuPortHint": _AS_LAPTOP_MAGSAFE_DFU_PORT,
    },
    (0x6032, 0x0C): {
        "boardConfig": "j575dap",
        "productType": "Mac15,14",
        "modelName": "Mac Studio (M3 Ultra, 2025)",
        "dfuPortHint": "Rear rightmost Thunderbolt port next to 10Gb Ethernet",
    },
    # ------------------------------------------------------------------
    # Apple Silicon M4 Family (0x8132 / 0x6040 / 0x6041)
    # ------------------------------------------------------------------
    (0x8132, 0x22): {
        "boardConfig": "j773gap",
        "productType": "Mac16,10",
        "modelName": "Mac mini (M4, 2024)",
        "dfuPortHint": "CENTER rear Thunderbolt port (middle of the three rear Thunderbolt ports)",
    },
    (0x8132, 0x24): {
        "boardConfig": "j604ap",
        "productType": "Mac16,1",
        "modelName": 'MacBook Pro 14" (M4, 2024)',
        "dfuPortHint": _AS_M4_M5_FRONT_DFU_PORT,
    },
    (0x8132, 0x28): {
        "boardConfig": "j713ap",
        "productType": "Mac16,12",
        "modelName": 'MacBook Air 13" (M4, 2025)',
        "dfuPortHint": _AS_M4_M5_FRONT_DFU_PORT,
    },
    (0x8132, 0x2A): {
        "boardConfig": "j715ap",
        "productType": "Mac16,13",
        "modelName": 'MacBook Air 15" (M4, 2025)',
        "dfuPortHint": _AS_M4_M5_FRONT_DFU_PORT,
    },
    (0x6040, 0x04): {
        "boardConfig": "j773sap",
        "productType": "Mac16,11",
        "modelName": "Mac mini (M4 Pro, 2024)",
        "dfuPortHint": "CENTER rear Thunderbolt port (middle of the three rear Thunderbolt ports)",
    },
    (0x6040, 0x08): {
        "boardConfig": "j614sap",
        "productType": "Mac16,8",
        "modelName": 'MacBook Pro 14" (M4 Pro, 2024)',
        "dfuPortHint": _AS_LAPTOP_MAGSAFE_DFU_PORT,
    },
    (0x6040, 0x0A): {
        "boardConfig": "j616sap",
        "productType": "Mac16,7",
        "modelName": 'MacBook Pro 16" (M4 Pro, 2024)',
        "dfuPortHint": _AS_LAPTOP_MAGSAFE_DFU_PORT,
    },
    (0x6041, 0x08): {
        "boardConfig": "j614cap",
        "productType": "Mac16,6",
        "modelName": 'MacBook Pro 14" (M4 Max, 2024)',
        "dfuPortHint": _AS_LAPTOP_MAGSAFE_DFU_PORT,
    },
    (0x6041, 0x0A): {
        "boardConfig": "j616cap",
        "productType": "Mac16,5",
        "modelName": 'MacBook Pro 16" (M4 Max, 2024)',
        "dfuPortHint": _AS_LAPTOP_MAGSAFE_DFU_PORT,
    },
    # ------------------------------------------------------------------
    # Apple Silicon M5 Family (0x8142)
    # ------------------------------------------------------------------
    (0x8142, 0x24): {
        "boardConfig": "j704ap",
        "productType": "Mac17,2",
        "modelName": 'MacBook Pro 14" (M5, 2025)',
        "dfuPortHint": _AS_M4_M5_FRONT_DFU_PORT,
    },
    (0x8142, 0x28): {
        "boardConfig": "j813ap",
        "productType": "Mac17,3",
        "modelName": 'MacBook Air 13" (M5, 2026)',
        "dfuPortHint": _AS_M4_M5_FRONT_DFU_PORT,
    },
}


def parse_hex_id(raw: Any, *, allow_decimal_chip: bool = False) -> Optional[int]:
    """
    Normalize ChipID or BoardID from int or hex/decimal strings like:
    '0x8012', '8012', '0x00008012', '0x37', '37', '0x3F', '3F', '32786'.
    """
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, int):
        return raw if raw >= 0 else None
    s = str(raw).strip()
    if not s:
        return None
    if s.lower().startswith("0x"):
        hex_part = s[2:]
        if _HEX_RE.match(hex_part):
            return int(hex_part, 16)
        return None
    if allow_decimal_chip and s.isdigit() and len(s) >= 5:
        dec_val = int(s, 10)
        if dec_val in _KNOWN_CHIP_DECIMALS:
            return dec_val
    if _HEX_RE.match(s):
        return int(s, 16)
    return None


def lookup_apple_board(chip_id: Any, board_id: Any) -> Optional[dict[str, str]]:
    """
    Look up exact Apple Mac board metadata from (ChipID, BoardID).
    Accepts ints or hex strings ('0x8012', '8012', '0x00008012', '0x37', '37', '0x3F').
    """
    c_int = parse_hex_id(chip_id, allow_decimal_chip=True)
    b_int = parse_hex_id(board_id, allow_decimal_chip=False)
    if c_int is None or b_int is None:
        return None
    entry = APPLE_BOARD_CATALOG.get((c_int, b_int))
    if not entry:
        return None
    arch, family, fw_kind = CHIP_FAMILY_META.get(c_int, ("unknown", "Apple Hardware Target", "universal_mac"))
    return {
        "chipId": f"0x{c_int:04X}",
        "boardId": f"0x{b_int:02X}",
        "boardConfig": entry["boardConfig"],
        "productType": entry["productType"],
        "modelName": entry["modelName"],
        "dfuPortHint": entry["dfuPortHint"],
        "architecture": arch,
        "chipFamily": family,
        "requiredFirmwareKind": fw_kind,
    }
