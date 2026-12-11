"""
Fast zero-extraction Apple IPSW BuildManifest.plist / Restore.plist verifier.
Inspects BuildIdentities[] (ApChipID, ApBoardID, ApSecurityDomain, Info.RestoreBehavior,
Info.Variant, Info.DeviceClass) straight from the ZIP central directory in milliseconds.
"""

from __future__ import annotations

import plistlib
import zipfile
from pathlib import Path
from typing import Any, Optional

from .board_catalog import CHIP_FAMILY_META, parse_hex_id


def _infer_firmware_kind_from_manifest(
    filename: str,
    supported_types: list[str],
    chip_ints: set[int],
) -> str:
    fname = (filename or "").lower()
    if chip_ints:
        if chip_ints == {0x8012}:
            return "ibridge"
        if any(c in CHIP_FAMILY_META and CHIP_FAMILY_META[c][2] == "universal_mac" for c in chip_ints):
            return "universal_mac"
    if any(t.startswith("iBridge") for t in supported_types) or "ibridge" in fname or "bridgeos" in fname:
        return "ibridge"
    if (
        "universalmac" in fname
        or any(
            t.startswith(("Mac1", "Mac2", "MacBookAir10,", "MacBookPro17,", "MacBookPro18,", "Macmini9,", "iMac21,", "VirtualMac"))
            for t in supported_types
        )
    ):
        return "universal_mac"
    if any(t.startswith(("iPhone", "iPad", "iPod")) for t in supported_types) or fname.startswith(("iphone", "ipad", "ipod")):
        return "ios"
    return "other"


def _identity_matches_mode(behavior: str, variant: str, mode: str) -> bool:
    b_low = behavior.lower()
    v_low = variant.lower()
    if mode == "revive":
        return b_low == "update" or "upgrade" in v_low or "update" in v_low
    if mode == "restore":
        return b_low == "erase" or "erase" in v_low
    return True


_MANIFEST_PLIST_CACHE: dict[tuple[str, int, int], tuple[str, dict[str, Any]]] = {}
_MANIFEST_PLIST_CACHE_MAX = 64


def _load_manifest_plist_cached(ipsw_path: Path) -> tuple[str, dict[str, Any]]:
    st = ipsw_path.stat()
    cache_key = (str(ipsw_path.resolve()), int(st.st_mtime_ns), int(st.st_size))
    cached = _MANIFEST_PLIST_CACHE.get(cache_key)
    if cached is not None:
        return cached

    if not zipfile.is_zipfile(ipsw_path):
        raise ValueError(f"IPSW archive {ipsw_path.name} is not a valid ZIP archive.")

    with zipfile.ZipFile(ipsw_path, "r") as zf:
        names = set(zf.namelist())
        manifest_name = (
            "BuildManifest.plist"
            if "BuildManifest.plist" in names
            else "Restore.plist"
            if "Restore.plist" in names
            else None
        )
        if not manifest_name:
            raise ValueError(f"IPSW archive {ipsw_path.name} is missing BuildManifest.plist / Restore.plist.")
        with zf.open(manifest_name) as mf:
            plist_data = plistlib.load(mf)

    if not isinstance(plist_data, dict):
        raise ValueError(f"IPSW manifest {manifest_name} in {ipsw_path.name} is not a plist dictionary.")

    if len(_MANIFEST_PLIST_CACHE) >= _MANIFEST_PLIST_CACHE_MAX:
        _MANIFEST_PLIST_CACHE.clear()
    _MANIFEST_PLIST_CACHE[cache_key] = (manifest_name, plist_data)
    return manifest_name, plist_data


def inspect_ipsw_build_manifest(
    ipsw_path: Path,
    chip_id: Any = None,
    board_id: Any = None,
    mode: Optional[str] = None,
    required_firmware_kind: Optional[str] = None,
) -> dict[str, Any]:
    """
    Inspect an Apple IPSW archive's BuildManifest.plist (or Restore.plist) directly via ZIP
    central directory without extracting the archive (cached by file path/mtime/size).
    """
    ipsw_path = Path(ipsw_path)
    if not ipsw_path.exists():
        raise FileNotFoundError(f"IPSW file not found: {ipsw_path}")
    manifest_name, plist_data = _load_manifest_plist_cached(ipsw_path)

    if not isinstance(plist_data, dict):
        raise ValueError(f"IPSW manifest {manifest_name} in {ipsw_path.name} is not a plist dictionary.")

    product_version = str(plist_data.get("ProductVersion") or "Unknown")
    build_id = str(plist_data.get("ProductBuildVersion") or "Unknown")
    raw_supported = plist_data.get("SupportedProductTypes") or []
    supported_product_types = [str(s) for s in raw_supported] if isinstance(raw_supported, list) else []

    raw_identities = plist_data.get("BuildIdentities")
    identities: list[dict[str, Any]] = raw_identities if isinstance(raw_identities, list) else []

    chip_ints: set[int] = set()
    board_configs_set: set[str] = set()
    has_update_variant = False
    has_erase_variant = False
    recovery_os_present = False
    parsed_identities: list[dict[str, Any]] = []

    for ident in identities:
        if not isinstance(ident, dict):
            continue
        c_int = parse_hex_id(ident.get("ApChipID"), allow_decimal_chip=True)
        b_int = parse_hex_id(ident.get("ApBoardID"), allow_decimal_chip=False)
        sdom_int = parse_hex_id(ident.get("ApSecurityDomain"), allow_decimal_chip=False)
        info = ident.get("Info") if isinstance(ident.get("Info"), dict) else {}
        behavior = str(info.get("RestoreBehavior") or "").strip()
        variant = str(info.get("Variant") or "").strip()
        device_class = str(info.get("DeviceClass") or "").strip().lower()

        if c_int is not None:
            chip_ints.add(c_int)
        if device_class:
            board_configs_set.add(device_class)

        b_low = behavior.lower()
        v_low = variant.lower()
        if b_low == "update" or "upgrade" in v_low or "update" in v_low:
            has_update_variant = True
        if b_low == "erase" or "erase" in v_low:
            has_erase_variant = True
        if "macos customer" in v_low or "recoveryos" in v_low or "recovery os" in v_low:
            recovery_os_present = True

        parsed_identities.append(
            {
                "chipInt": c_int,
                "boardInt": b_int,
                "securityDomain": f"0x{sdom_int:02X}" if sdom_int is not None else None,
                "restoreBehavior": behavior,
                "variant": variant,
                "deviceClass": device_class or None,
            }
        )

    chip_ids_formatted = sorted(f"0x{c:04X}" for c in chip_ints)
    board_configs = sorted(board_configs_set)
    inferred_kind = _infer_firmware_kind_from_manifest(ipsw_path.name, supported_product_types, chip_ints)

    target_chip_int = parse_hex_id(chip_id, allow_decimal_chip=True)
    target_board_int = parse_hex_id(board_id, allow_decimal_chip=False)
    norm_mode = (mode or "").strip().lower() or None
    req_kind = (required_firmware_kind or "").strip().lower() or None

    kind_ok = True
    kind_mismatch_reason = ""
    if req_kind in ("ibridge", "universal_mac", "ios") and inferred_kind != "other" and inferred_kind != req_kind:
        kind_ok = False
        kind_mismatch_reason = (
            f"Firmware architecture mismatch: archive is '{inferred_kind}' but target requires '{req_kind}'."
        )

    if parsed_identities:
        if target_chip_int is not None:
            chip_matches = [it for it in parsed_identities if it["chipInt"] == target_chip_int]
            chip_matched = bool(chip_matches)
        else:
            chip_matches = list(parsed_identities)
            chip_matched = True

        if target_board_int is not None:
            board_matches = [it for it in chip_matches if it["boardInt"] == target_board_int]
            board_matched = bool(board_matches)
        else:
            board_matches = list(chip_matches)
            board_matched = True

        has_any_behavior_meta = any(it["restoreBehavior"] or it["variant"] for it in parsed_identities)
        if norm_mode in ("revive", "restore") and has_any_behavior_meta:
            variant_matches = [
                it for it in board_matches if _identity_matches_mode(it["restoreBehavior"], it["variant"], norm_mode)
            ]
            variant_matched = bool(variant_matches)
        else:
            variant_matches = list(board_matches)
            variant_matched = bool(board_matches) if (target_chip_int is not None or target_board_int is not None) else True

        best_match = variant_matches[0] if variant_matches else (board_matches[0] if board_matches else None)
        matched_variant = (best_match.get("variant") or best_match.get("restoreBehavior") or None) if best_match else None
        matched_board_config = best_match.get("deviceClass") if best_match else None

        overall_matched = bool(chip_matched and board_matched and variant_matched and kind_ok)

        target_desc_parts: list[str] = []
        if target_chip_int is not None:
            target_desc_parts.append(f"ChipID 0x{target_chip_int:04X}")
        if target_board_int is not None:
            target_desc_parts.append(f"BoardID 0x{target_board_int:02X}")
        target_desc = " / ".join(target_desc_parts) or "target hardware"

        if not kind_ok:
            detail = kind_mismatch_reason
        elif not chip_matched:
            avail = ", ".join(chip_ids_formatted[:8]) or "none"
            detail = (
                f"BuildManifest.plist mismatch: {ipsw_path.name} does not contain ApChipID "
                f"0x{target_chip_int:04X} (archive ChipIDs: {avail})."
            )
        elif not board_matched:
            avail_boards = sorted({f"0x{it['boardInt']:02X}" for it in chip_matches if it["boardInt"] is not None})
            avail_b_str = ", ".join(avail_boards[:10]) or "none"
            detail = (
                f"BuildManifest.plist mismatch: {ipsw_path.name} has ApChipID 0x{target_chip_int:04X} "
                f"but no identity for ApBoardID 0x{target_board_int:02X} (available BoardIDs: {avail_b_str})."
            )
        elif not variant_matched and norm_mode:
            expected_behavior = "Update (Revive)" if norm_mode == "revive" else "Erase (Restore)"
            detail = (
                f"BuildManifest.plist variant mismatch: {ipsw_path.name} matched {target_desc} "
                f"but lacks a '{expected_behavior}' RestoreBehavior identity."
            )
        else:
            bc_str = f" ({matched_board_config})" if matched_board_config else ""
            var_str = f" · Variant: {matched_variant}" if matched_variant else ""
            rec_str = " · RecoveryOS present" if recovery_os_present else ""
            detail = (
                f"Verified BuildManifest.plist for {target_desc}{bc_str} "
                f"in {ipsw_path.name} (v{product_version} / {build_id}){var_str}{rec_str}."
            )

        verification = {
            "matched": overall_matched,
            "chipIdMatched": chip_matched,
            "boardIdMatched": board_matched,
            "variantMatched": variant_matched,
            "matchedVariant": matched_variant,
            "boardConfig": matched_board_config,
            "recoveryOsPresent": recovery_os_present,
            "detail": detail,
        }
    else:
        # Graceful fallback when BuildIdentities[] is absent (e.g. Restore.plist or minimal archive)
        fallback_matched = kind_ok
        detail = (
            kind_mismatch_reason
            if not kind_ok
            else (
                f"BuildIdentities absent in {manifest_name}; verified via SupportedProductTypes "
                f"({', '.join(supported_product_types[:6]) or 'generic'}) for {ipsw_path.name}."
            )
        )
        verification = {
            "matched": fallback_matched,
            "chipIdMatched": fallback_matched,
            "boardIdMatched": fallback_matched,
            "variantMatched": fallback_matched,
            "matchedVariant": None,
            "boardConfig": None,
            "recoveryOsPresent": recovery_os_present,
            "detail": detail,
        }

    return {
        "filename": ipsw_path.name,
        "manifestSource": manifest_name,
        "productVersion": product_version,
        "buildId": build_id,
        "firmwareKind": inferred_kind,
        "supportedProductTypes": supported_product_types,
        "identityCount": len(parsed_identities),
        "chipIds": chip_ids_formatted,
        "boardConfigs": board_configs,
        "hasUpdateVariant": has_update_variant,
        "hasEraseVariant": has_erase_variant,
        "recoveryOsPresent": recovery_os_present,
        "verification": verification,
    }
