"""Resolve optional local parity-test inputs without distributing machine paths."""
import os
from pathlib import Path
import subprocess


ROOT = Path(__file__).resolve().parents[1]


def _fixture(env_name, setting):
    value = os.environ.get(env_name)
    if value:
        return Path(value)
    if not (ROOT / ".git").exists():
        return None
    try:
        result = subprocess.run(
            ["git", "-C", str(ROOT), "config", "--local", "--path", "--get", setting],
            capture_output=True, encoding="utf-8",
        )
    except FileNotFoundError:
        return None
    value = result.stdout.rstrip("\r\n")
    return Path(value) if result.returncode == 0 and value else None


def legacy_baseline():
    return _fixture("PM_TEST_LEGACY_BASELINE_EXE", "pmtest.legacyBaselineExe")


def validation_data():
    configured = _fixture("PM_TEST_VALIDATION_DATA_DIR", "pmtest.validationData")
    if configured is not None:
        return configured
    # Older setups can keep the database beside their validation license.
    legacy = os.environ.get("PM_TEST_LICENSE_DIR")
    if legacy:
        directory = Path(legacy)
        if (directory / "bidding.db").is_file() and (directory / "data_key.dpapi").is_file():
            return directory
    return None
