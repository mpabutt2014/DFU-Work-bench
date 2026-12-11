"""
Apple AMPDevicesAgent / cfgutil / AMRestore real-time log telemetry parser.
Grounded directly in real Intel T2 (iBridgeOS) and Apple Silicon (UniversalMac) restore logs:
- Filters benign Apple AMPDevicesAgent lines that occur in 100% of passing restores
- Decodes exact AMRestore checkpoint IDs (0x60E..0x1614) to logic-board hardware subsystems
- Tracks DFU -> Recovery -> iBEC -> RestoreOS (2s USB debounce) transitions & Level 6 attestation
"""

from __future__ import annotations

import re
from typing import Any, Optional

# ------------------------------------------------------------------------------
# Benign AMPDevicesAgent lines observed in passing Intel T2 & Apple Silicon restores.
# These MUST NEVER trigger verdict failures or false DFU Error 21 / Error 1 diagnoses.
# ------------------------------------------------------------------------------
AMP_BENIGN_PATTERNS: list[re.Pattern[str]] = [
    re.compile(
        r"command device request for 'getenv (?:anid|epochs|ota-uuid|radio-error|boot-stage|ramdisk-delay)' failed:\s*2008",
        re.IGNORECASE,
    ),
    re.compile(
        r"command device request for 'set_spin_on_panic default' failed:\s*2008",
        re.IGNORECASE,
    ),
    re.compile(r"Failed to copy env variable,\s*error:21", re.IGNORECASE),
    re.compile(r"error setting interface's alternate setting:\s*2001\s*\(expected,\s*not fatal\)", re.IGNORECASE),
    re.compile(r"AMRUSBDevice error \(-536854449\)|AMRUSBDevice error \(-536870195\)", re.IGNORECASE),
    re.compile(r"DeviceRequest failed:\s*0xe000404f|DeviceRequest failed:\s*0xe00002cd", re.IGNORECASE),
    re.compile(r"failed to parse version property:\s*\d+,\s*error:1", re.IGNORECASE),
    re.compile(r"could not get tbm[sr] property,\s*status:23", re.IGNORECASE),
    re.compile(r"AMRestorableDeviceCopyPSDProbe:\s*Failure to locate probe", re.IGNORECASE),
    re.compile(r"unable to open device_map\.txt", re.IGNORECASE),
    re.compile(r"_CFDictionaryGetBoolean:\s*dict is NULL", re.IGNORECASE),
    re.compile(r"no override trust object found", re.IGNORECASE),
    re.compile(r"Failed to get URL for key:\s*RestoreLogo|Failed to locate boot graphic", re.IGNORECASE),
    re.compile(r"device did not return saved (?:USB|panic) log", re.IGNORECASE),
    re.compile(r"_copyDeviceProperty\(\)\s*failed for (?:restore bootargs|mpn)", re.IGNORECASE),
    re.compile(r"Failed to create recovery OS variant|Couldn't find recovery OS variant", re.IGNORECASE),
    re.compile(r"source boot object doesn't exist,\s*skipping", re.IGNORECASE),
]

# ------------------------------------------------------------------------------
# Real Apple AMRestore Checkpoint Map (Intel T2 & Apple Silicon M-Series)
# ------------------------------------------------------------------------------
AMP_CHECKPOINT_MAP: dict[str, dict[str, Any]] = {
    "0x60E": {
        "name": "update_NAND_firmware",
        "stage": "Updating NAND Firmware",
        "stageKey": "sep",
        "hardware": "NAND / ANS2 Storage Controller",
        "progress": 42,
    },
    "0x609": {
        "name": "load_sep_os",
        "stage": "Loading SEP OS",
        "stageKey": "sep",
        "hardware": "SEP Secure Enclave Coprocessor",
        "progress": 46,
    },
    "0x666": {
        "name": "boot_mac_efi",
        "stage": "Booting MacEFI Firmware",
        "stageKey": "sep",
        "hardware": "MacEFI x86 UEFI Firmware ROM (T2)",
        "progress": 50,
    },
    "0x667": {
        "name": "wait_for_macefi_firmware_update",
        "stage": "Updating MacEFI SPI Flash",
        "stageKey": "sep",
        "hardware": "MacEFI x86 SPI Flash (T2)",
        "progress": 84,
    },
    "0x61F": {
        "name": "format_effaceable_storage",
        "stage": "Formatting Effaceable Storage",
        "stageKey": "filesystem",
        "hardware": "NVMe APFS / Effaceable Storage",
        "progress": 54,
    },
    "0x621": {
        "name": "create_filesystem_partitions",
        "stage": "Creating APFS Partitions",
        "stageKey": "filesystem",
        "hardware": "NVMe APFS / Effaceable Storage",
        "progress": 56,
    },
    "0x658": {
        "name": "format_media",
        "stage": "Formatting NVMe Media",
        "stageKey": "filesystem",
        "hardware": "NVMe APFS / Effaceable Storage",
        "progress": 58,
    },
    "0x65B": {
        "name": "restore_system_image",
        "stage": "Restoring System Image (ASR)",
        "stageKey": "filesystem",
        "hardware": "APFS System Volume (ASR Stream)",
        "progress": 68,
    },
    "0x6B4": {
        "name": "await_system_image_invert_retry",
        "stage": "Verifying System Image (ASR)",
        "stageKey": "filesystem",
        "hardware": "APFS System Volume (ASR Stream)",
        "progress": 75,
    },
    "0x1300": {
        "name": "update_iBoot",
        "stage": "Updating iBoot / LLB",
        "stageKey": "sep",
        "hardware": "iBoot / LLB / SPI NOR",
        "progress": 48,
    },
    "0x1312": {
        "name": "update_ean",
        "stage": "Updating EAN Storage",
        "stageKey": "sep",
        "hardware": "iBoot / LLB / SPI NOR",
        "progress": 50,
    },
    "0x130A": {
        "name": "install_fud",
        "stage": "Installing FUD Coprocessor FW",
        "stageKey": "sep",
        "hardware": "FUD Coprocessor Firmware",
        "progress": 51,
    },
    "0x130C": {
        "name": "update_aht",
        "stage": "Updating Trackpad / IPD Controller (AHT)",
        "stageKey": "sep",
        "hardware": "IPD Flex Cable / Trackpad & Keyboard AHT Controller",
        "progress": 53,
    },
    "0x1332": {
        "name": "await_update_appletcon",
        "stage": "Updating AppleTCON Display",
        "stageKey": "sep",
        "hardware": "AppleTCON Display Timing Controller / eDP Flex",
        "progress": 52,
    },
    "0x131D": {
        "name": "update_ace3",
        "stage": "Updating ACE3 USB-C PD",
        "stageKey": "sep",
        "hardware": "ACE3 USB-C Power Delivery Controller",
        "progress": 53,
    },
    "0x1318": {
        "name": "update_usbcretimer",
        "stage": "Updating USB-C Retimer",
        "stageKey": "sep",
        "hardware": "USB-C / Thunderbolt Retimer (rt13m0)",
        "progress": 54,
    },
    "0x132F": {
        "name": "await_update_se",
        "stage": "Updating Stockholm SE",
        "stageKey": "sep",
        "hardware": "Stockholm Secure Element (SE / NFC)",
        "progress": 86,
    },
    "0x66F": {
        "name": "commit_sep_os",
        "stage": "Committing SEP OS",
        "stageKey": "sep",
        "hardware": "SEP OS Enclave Commit",
        "progress": 90,
    },
    "0x6A6": {
        "name": "install_splat",
        "stage": "Installing Cryptex1 SPLAT",
        "stageKey": "cryptex",
        "hardware": "Cryptex1 SPLAT (SystemOS / AppOS / RosettaOS)",
        "progress": 80,
    },
    "0x68D": {
        "name": "preserve_source_boot_objects",
        "stage": "Preserving BootabilityBundle",
        "stageKey": "cryptex",
        "hardware": "BootabilityBundle & LocalPolicy",
        "progress": 83,
    },
    "0x68E": {
        "name": "generate_default_local_policy",
        "stage": "Generating LocalPolicy",
        "stageKey": "cryptex",
        "hardware": "BootabilityBundle & LocalPolicy",
        "progress": 85,
    },
    "0x691": {
        "name": "populate_paired_recovery_volume",
        "stage": "Populating Paired RecoveryOS",
        "stageKey": "recoveryos",
        "hardware": "Paired & System RecoveryOS Volume",
        "progress": 88,
    },
    "0x1600": {
        "name": "recovery_os_restore",
        "stage": "Restoring RecoveryOS",
        "stageKey": "recoveryos",
        "hardware": "Paired & System RecoveryOS Volume",
        "progress": 90,
    },
    "0x1614": {
        "name": "macos_populate_system_recovery_os",
        "stage": "Populating System RecoveryOS",
        "stageKey": "recoveryos",
        "hardware": "Paired & System RecoveryOS Volume",
        "progress": 92,
    },
    "0x6BF": {
        "name": "attest_restore",
        "stage": "Attesting DFU Restore",
        "stageKey": "recoveryos",
        "hardware": "DFU Cryptographic Attestation (Level 6)",
        "progress": 94,
    },
    "0x68B": {
        "name": "seal_system_volume",
        "stage": "Sealing APFS System Volume",
        "stageKey": "seal",
        "hardware": "APFS Cryptographic Seal & Snapshot",
        "progress": 96,
    },
    "0x669": {
        "name": "create_system_snapshot",
        "stage": "Creating APFS System Snapshot",
        "stageKey": "seal",
        "hardware": "APFS Cryptographic Seal & Snapshot",
        "progress": 98,
    },
}

AMP_CHECKPOINT_BY_NAME: dict[str, tuple[str, dict[str, Any]]] = {
    entry["name"].lower(): (cp_id, entry) for cp_id, entry in AMP_CHECKPOINT_MAP.items()
}

_CHECKPOINT_RE = re.compile(
    r"(?:(?:Started|Completed)\s+checkpoint\s+id:\s*(0x[0-9A-Fa-f]+)(?:\s*\(([^)]+)\))?|Restore\s+Checkpoint\s+Fingerprint:\s*([0-9A-Fa-f]{3,4})(?:\.[0-9A-Fa-f]+)?)",
    re.IGNORECASE,
)
_OPERATION_PROGRESS_RE = re.compile(
    r"(?:<(DFU|Recovery|Restore)\s+Device[^>]*>:\s*)?operation\s+(\d+)\s+progress\s+(\d+)",
    re.IGNORECASE,
)
_BOARD_CONFIG_RE = re.compile(r"found device map entry[^\n]*?boardConfig=([a-zA-Z0-9_-]+)", re.IGNORECASE)
_ATTESTED_RE = re.compile(r"Successfully restored\s*\((Level\s+\d+\s+attested)\)", re.IGNORECASE)


def is_amp_benign_line(line: str) -> bool:
    """Return True if a log line matches a known non-fatal Apple AMPDevicesAgent message."""
    if not line:
        return False
    return any(pat.search(line) for pat in AMP_BENIGN_PATTERNS)


def _normalize_checkpoint_hex(raw_hex: str) -> str:
    try:
        return f"0x{int(raw_hex, 16):X}"
    except ValueError:
        return raw_hex.upper()


def parse_amp_log_line(line: str, profile_id: str = "apple_silicon") -> dict[str, Any]:
    """
    Parse a single AMPDevicesAgent / cfgutil restore log line into structured telemetry:
    checkpoint ID/name/hardware, stage/stageKey, progress, USB transition state,
    cryptographic attestation level, and boardConfig.
    """
    text = (line or "").strip()
    result: dict[str, Any] = {
        "isBenign": is_amp_benign_line(text),
        "stage": None,
        "stageKey": None,
        "progress": None,
        "checkpointId": None,
        "checkpointName": None,
        "checkpointHardware": None,
        "transitionState": None,
        "attestationLevel": None,
        "boardConfig": None,
    }
    if not text:
        return result

    # 1. Board config discovery
    m_bc = _BOARD_CONFIG_RE.search(text)
    if m_bc:
        result["boardConfig"] = m_bc.group(1).lower()

    # 2. Checkpoint ID & Name
    m_cp = _CHECKPOINT_RE.search(text)
    if m_cp:
        raw_hex_val = m_cp.group(1) or (f"0x{m_cp.group(3)}" if m_cp.group(3) else "")
        norm_hex = _normalize_checkpoint_hex(raw_hex_val)
        raw_name = (m_cp.group(2) or "").strip()
        meta = AMP_CHECKPOINT_MAP.get(norm_hex)
        if meta is None and raw_name:
            found_by_name = AMP_CHECKPOINT_BY_NAME.get(raw_name.lower())
            if found_by_name:
                norm_hex, meta = found_by_name
        result["checkpointId"] = norm_hex
        if meta is not None:
            result["checkpointName"] = raw_name or meta["name"]
            result["checkpointHardware"] = meta["hardware"]
            result["stage"] = meta["stage"]
            result["stageKey"] = meta["stageKey"]
            result["progress"] = int(meta["progress"])
        else:
            result["checkpointName"] = raw_name or norm_hex
            result["checkpointHardware"] = f"AMRestore Checkpoint {norm_hex}"

    # 3. Operation progress telemetry (<DFU Device>: operation 2, <Restore Device>: op 13/14/78/81)
    m_op = _OPERATION_PROGRESS_RE.search(text)
    if m_op:
        op_num = int(m_op.group(2))
        op_pct = max(0, min(100, int(m_op.group(3))))
        if op_num == 2:
            result["stage"] = result["stage"] or "Sending iBSS / DFU Payload"
            result["stageKey"] = result["stageKey"] or "ibss"
            result["progress"] = min(22, 6 + int(op_pct * 0.16))
        elif op_num == 13:
            result["stage"] = result["stage"] or (
                "Streaming bridgeOS ASR Image" if profile_id == "intel_t2" else "Streaming macOS APFS ASR Image"
            )
            result["stageKey"] = result["stageKey"] or "filesystem"
            result["progress"] = min(78, 56 + int(op_pct * 0.22))
        elif op_num == 14:
            result["stage"] = result["stage"] or "Verifying ASR System Image"
            result["stageKey"] = result["stageKey"] or "filesystem"
            result["progress"] = min(84, 78 + int(op_pct * 0.06))
        elif op_num == 78:
            result["stage"] = result["stage"] or "Installing Cryptex1 / RecoveryOS"
            result["stageKey"] = result["stageKey"] or ("recoveryos" if profile_id == "intel_t2" else "cryptex")
            result["progress"] = min(93, 84 + int(op_pct * 0.09))
        elif op_num == 81:
            result["stage"] = result["stage"] or "Finalizing System Volume Seal"
            result["stageKey"] = result["stageKey"] or "seal"
            result["progress"] = min(98, 93 + int(op_pct * 0.05))

    # 4. USB / Boot Phase Transitions
    low = text.lower()
    if "finished dfu restore phase: successful" in low or "dfu mode device disconnected" in low:
        result["transitionState"] = "DFU → Recovery"
        result["stage"] = result["stage"] or "DFU → Recovery Handoff"
        result["stageKey"] = result["stageKey"] or "ibec"
        if result["progress"] is None:
            result["progress"] = 22
    elif "bootstrapping restore with ibec" in low:
        result["transitionState"] = "Recovery #1 → Recovery #2 (iBEC)"
        result["stage"] = result["stage"] or "Bootstrapping iBEC"
        result["stageKey"] = result["stageKey"] or "ibec"
        if result["progress"] is None:
            result["progress"] = 30
    elif "recovery mode device connected" in low:
        result["transitionState"] = "Recovery Mode (iBoot/mBoot)"
        result["stage"] = result["stage"] or "Recovery Mode (iBoot/mBoot)"
        result["stageKey"] = result["stageKey"] or "ibec"
        if result["progress"] is None:
            result["progress"] = 26
    elif "restoreos mode device connected" in low or "creating timer to wait for usb debounce" in low:
        result["transitionState"] = "RestoreOS (2s USB Debounce)"
        result["stage"] = result["stage"] or "RestoreOS Handoff"
        result["stageKey"] = result["stageKey"] or "sep"
        if result["progress"] is None:
            result["progress"] = 36
    elif "se/se,ticket" in low or "amauthinstallupdatercopyresponse" in low:
        result["transitionState"] = "RestoreOS · Stockholm SE TSS Personalization"
        result["stage"] = result["stage"] or "Flashing Stockholm SE & MacEFI SPI"
        result["stageKey"] = result["stageKey"] or "sep"
        if result["progress"] is None:
            result["progress"] = 84
    elif "received tss response" in low and profile_id == "intel_t2":
        result["transitionState"] = "RestoreOS · SE Ticket Signed → Flashing MacEFI SPI & SEP"
        result["stage"] = result["stage"] or "Flashing Stockholm SE & MacEFI SPI"
        result["stageKey"] = result["stageKey"] or "sep"
        if result["progress"] is None:
            result["progress"] = 86
    elif "bootedos mode device connected" in low:
        result["transitionState"] = "BootedOS Connected · Verifying bridgeOS"
        result["stage"] = result["stage"] or "Commit & T2 Ready"
        result["stageKey"] = result["stageKey"] or "seal"
        if result["progress"] is None:
            result["progress"] = 98

    # 5. Cryptographic Attestation
    m_att = _ATTESTED_RE.search(text)
    if m_att:
        result["attestationLevel"] = m_att.group(1)
        result["stage"] = result["stage"] or "Restore Attested & Sealed"
        result["stageKey"] = result["stageKey"] or "seal"
        if result["progress"] is None:
            result["progress"] = 99
    elif "attested restore unsupported" in low:
        result["attestationLevel"] = "Not attestable (T2)"

    return result
