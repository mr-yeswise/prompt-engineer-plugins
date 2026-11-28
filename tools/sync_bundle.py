#!/usr/bin/env python3
"""Bundle parity checker and deployer for the Prompt Enhancer 4-IDE suite.

Verifies byte-for-byte parity (`--check`) or deploys updated files (`--sync`)
between this master folder (`prompt-enanc`) and the live IDE locations on disk:

1. Hermes CLI Python plugin  -> %LOCALAPPDATA%/hermes/plugins/prompt_enhancer (or ~/.hermes/...)
2. Hermes Desktop ESM copy   -> %LOCALAPPDATA%/hermes/desktop-plugins/prompt-enhancer/plugin.js
3. Claude Code local mod     -> ~/.claude/local-mods/prompt-enhancer
4. Antigravity plugin        -> ~/.gemini/config/plugins/prompt-enhancer
5. Codex skill + prompts     -> ~/.codex/skills/prompt-enhancer + ~/.codex/prompts

Design notes:
- Performs file-level comparisons and copies only mapped deliverables, leaving
  host-specific runtime files (such as `.letta/settings.local.json`) untouched.
- Never prints or touches `.env` secrets or stored credentials.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import pathlib
import shutil
import sys
from dataclasses import dataclass
from typing import Iterable

ROOT = pathlib.Path(__file__).resolve().parent.parent
IGNORE_DIRS = {"__pycache__", ".pytest_cache", ".git", "node_modules"}
IGNORE_EXTS = {".pyc", ".pyo"}


@dataclass(frozen=True)
class FileMapping:
    label: str
    src: pathlib.Path
    dst: pathlib.Path


def _hermes_home() -> pathlib.Path:
    env_home = os.environ.get("HERMES_HOME", "").strip()
    if env_home:
        return pathlib.Path(env_home)
    if os.name == "nt":
        local_app = os.environ.get("LOCALAPPDATA", "").strip()
        if local_app:
            return pathlib.Path(local_app) / "hermes"
        return pathlib.Path.home() / "AppData" / "Local" / "hermes"
    return pathlib.Path.home() / ".hermes"


def _codex_home() -> pathlib.Path:
    env_codex = os.environ.get("CODEX_HOME", "").strip()
    return pathlib.Path(env_codex) if env_codex else pathlib.Path.home() / ".codex"


def _iter_source_files(base_dir: pathlib.Path) -> Iterable[pathlib.Path]:
    for path in sorted(base_dir.rglob("*")):
        if not path.is_file():
            continue
        if any(part in IGNORE_DIRS for part in path.parts):
            continue
        if path.suffix.lower() in IGNORE_EXTS:
            continue
        yield path


def build_mappings(targets: set[str] | None = None) -> list[FileMapping]:
    """Build exact source -> installed target file mappings across all 4 IDEs."""
    home = pathlib.Path.home()
    hermes = _hermes_home()
    codex = _codex_home()
    mappings: list[FileMapping] = []

    def want(name: str) -> bool:
        return not targets or name in targets

    if want("hermes"):
        hermes_src = ROOT / "hermes-plugin"
        hermes_py_dst = hermes / "plugins" / "prompt_enhancer"
        for src in _iter_source_files(hermes_src):
            rel = src.relative_to(hermes_src)
            mappings.append(FileMapping("hermes", src, hermes_py_dst / rel))
        # Enforces the 3-copy rule for the Hermes Desktop ESM renderer bundle.
        mappings.append(
            FileMapping(
                "hermes",
                hermes_src / "desktop" / "plugin.js",
                hermes / "desktop-plugins" / "prompt-enhancer" / "plugin.js",
            )
        )

    if want("claude-code"):
        cc_src = ROOT / "claude-code-plugin"
        cc_dst = home / ".claude" / "local-mods" / "prompt-enhancer"
        for src in _iter_source_files(cc_src):
            rel = src.relative_to(cc_src)
            mappings.append(FileMapping("claude-code", src, cc_dst / rel))

    if want("antigravity"):
        ag_src = ROOT / "antigravity-plugin"
        ag_dst = home / ".gemini" / "config" / "plugins" / "prompt-enhancer"
        for src in _iter_source_files(ag_src):
            rel = src.relative_to(ag_src)
            mappings.append(FileMapping("antigravity", src, ag_dst / rel))
        # Also expose prompt-enhancer in top-level ~/.gemini/config/skills/ so T3 Code
        # Antigravity harness instances (which link only config/skills, not config/plugins)
        # discover /prompt-enhancer in the T3 Code composer menu and agent skill list.
        ag_skill_dst = home / ".gemini" / "config" / "skills" / "prompt-enhancer"
        mappings.extend(
            [
                FileMapping(
                    "antigravity",
                    ag_src / "skills" / "prompt-enhancer" / "SKILL.md",
                    ag_skill_dst / "SKILL.md",
                ),
                FileMapping(
                    "antigravity",
                    ag_src / "scripts" / "enhance.py",
                    ag_skill_dst / "scripts" / "enhance.py",
                ),
                FileMapping(
                    "antigravity",
                    ag_src / "scripts" / "pre_invocation_hook.py",
                    ag_skill_dst / "scripts" / "pre_invocation_hook.py",
                ),
            ]
        )

    if want("codex"):
        cx_src = ROOT / "codex-plugin"
        mappings.extend(
            [
                FileMapping(
                    "codex",
                    cx_src / "skills" / "prompt-enhancer" / "SKILL.md",
                    codex / "skills" / "prompt-enhancer" / "SKILL.md",
                ),
                FileMapping(
                    "codex",
                    cx_src / "scripts" / "enhance.py",
                    codex / "skills" / "prompt-enhancer" / "scripts" / "enhance.py",
                ),
                FileMapping(
                    "codex",
                    cx_src / "prompts" / "enhance.md",
                    codex / "prompts" / "enhance.md",
                ),
                FileMapping(
                    "codex",
                    cx_src / "prompts" / "grammar.md",
                    codex / "prompts" / "grammar.md",
                ),
            ]
        )

    return mappings


def _sha256(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def check_or_sync(mappings: list[FileMapping], *, do_sync: bool) -> dict:
    """Compare or synchronize every FileMapping and return structured telemetry."""
    in_sync = 0
    synced: list[dict[str, str]] = []
    drifted: list[dict[str, str]] = []
    missing_src: list[str] = []

    for m in mappings:
        if not m.src.is_file():
            missing_src.append(str(m.src))
            continue

        same = m.dst.is_file() and _sha256(m.src) == _sha256(m.dst)
        if same:
            in_sync += 1
            continue

        status = "missing" if not m.dst.exists() else "different"
        if do_sync:
            m.dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(m.src, m.dst)
            synced.append(
                {
                    "surface": m.label,
                    "reason": status,
                    "src": str(m.src),
                    "dst": str(m.dst),
                }
            )
            in_sync += 1
        else:
            drifted.append(
                {
                    "surface": m.label,
                    "reason": status,
                    "src": str(m.src),
                    "dst": str(m.dst),
                }
            )

    ok = not drifted and not missing_src
    return {
        "ok": ok,
        "mode": "sync" if do_sync else "check",
        "total_files": len(mappings),
        "in_sync": in_sync,
        "synced_count": len(synced),
        "drifted_count": len(drifted),
        "missing_src": missing_src,
        "synced": synced,
        "drifted": drifted,
    }


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Verify or sync Prompt Enhancer master bundle files to live IDE locations."
    )
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--check", action="store_true", help="Check parity without writing (default).")
    group.add_argument("--sync", action="store_true", help="Copy master files to live IDE locations.")
    parser.add_argument(
        "--target",
        action="append",
        choices=("hermes", "claude-code", "antigravity", "codex"),
        help="Limit check/sync to one or more IDE surfaces.",
    )
    parser.add_argument("--json", action="store_true", help="Print JSON summary.")
    args = parser.parse_args()

    mappings = build_mappings(set(args.target) if args.target else None)
    report = check_or_sync(mappings, do_sync=bool(args.sync))

    if args.json:
        print(json.dumps(report, indent=2))
    else:
        mode = "SYNC" if args.sync else "CHECK"
        print(
            f"[{mode}] {report['in_sync']}/{report['total_files']} files in sync "
            f"(synced={report['synced_count']}, drifted={report['drifted_count']}, "
            f"missing_src={len(report['missing_src'])})"
        )
        for item in report["synced"]:
            print(f"  SYNCED [{item['surface']}] ({item['reason']}): {item['dst']}")
        for item in report["drifted"]:
            print(f"  DRIFT  [{item['surface']}] ({item['reason']}): {item['dst']}")
        for path in report["missing_src"]:
            print(f"  MISSING_SRC: {path}", file=sys.stderr)

    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
