"""Make the Hermes plugin module importable from the repository-level suite."""

from pathlib import Path
import sys


PLUGIN_DIR = Path(__file__).resolve().parents[1] / "hermes-plugin"
if str(PLUGIN_DIR) not in sys.path:
    sys.path.insert(0, str(PLUGIN_DIR))
