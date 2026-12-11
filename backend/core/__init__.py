"""AppleDFU Workbench core hardware catalog, IPSW manifest verifier, and AMPDevicesAgent telemetry parser."""

from .board_catalog import APPLE_BOARD_CATALOG, lookup_apple_board, parse_hex_id
from .manifest_verifier import inspect_ipsw_build_manifest
from .amp_log_parser import (
    AMP_BENIGN_PATTERNS,
    AMP_CHECKPOINT_MAP,
    is_amp_benign_line,
    parse_amp_log_line,
)

__all__ = [
    "APPLE_BOARD_CATALOG",
    "lookup_apple_board",
    "parse_hex_id",
    "inspect_ipsw_build_manifest",
    "AMP_BENIGN_PATTERNS",
    "AMP_CHECKPOINT_MAP",
    "is_amp_benign_line",
    "parse_amp_log_line",
]
