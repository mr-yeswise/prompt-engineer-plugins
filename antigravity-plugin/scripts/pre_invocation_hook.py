#!/usr/bin/env python3
"""Antigravity PreInvocation hook: one-shot grammar fix on first user turn.

Reads the Antigravity PreInvocation JSON payload from stdin. When `invocationNum == 1`
(the start of a new user turn, never intermediate tool-loop iterations), it sends the
user's draft to `enhance.enhance(..., mode="grammar")` and, if meaningful grammar edits
were made, injects a `systemMessage` plus a rendered `metadata.user_markdown` callout.

The endpoint and model come from the environment (`PROMPT_ENHANCER_BASE_URL` /
`PROMPT_ENHANCER_MODEL`); there is no built-in default. When they are not configured
the hook is a silent no-op (part of the fail-open guarantee below).

Fail-open guarantee:
    Any empty input, slash command, internal system wrapper, missing endpoint or model
    configuration, missing API key, timeout, or whitespace-equivalent no-op returns
    `{}` so the main agent turn never blocks.
"""

from __future__ import annotations

import json
import os
import pathlib
import sys
from typing import Any

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from enhance import MAX_DRAFT, enhance


def _configured_endpoint_model() -> tuple[str | None, str | None]:
    """Return (base_url, model) from the environment; None when not configured (no default)."""
    base_url = os.environ.get("PROMPT_ENHANCER_BASE_URL", "").strip() or None
    model = os.environ.get("PROMPT_ENHANCER_MODEL", "").strip() or None
    return base_url, model


def _emit(obj: dict[str, Any]) -> int:
    """Write a JSON response object to stdout (UTF-8 safe on Windows) and exit cleanly."""
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    print(json.dumps(obj, ensure_ascii=False))
    return 0


def main() -> int:
    """Process one PreInvocation event from stdin and optionally inject a grammar fix."""
    try:
        raw = sys.stdin.read()
        payload = json.loads(raw) if raw.strip() else {}
    except Exception:
        return _emit({})

    # Run only once at the start of a user turn, never on subsequent tool-loop steps.
    if payload.get("invocationNum") != 1:
        return _emit({})

    draft = str(payload.get("lastUserInput") or "")
    stripped = draft.strip()
    if not stripped or len(stripped) > MAX_DRAFT:
        return _emit({})

    # Skip internal harness directives and slash commands that are not prose prompts.
    if stripped.startswith(("[plan review", "<SYSTEM_MESSAGE>", "/")):
        return _emit({})

    # Bring your own endpoint: skip (fail open) unless base URL and model are configured.
    base_url, model = _configured_endpoint_model()
    if not base_url or not model:
        return _emit({})

    try:
        res = enhance(draft, mode="grammar", model=model, base_url=base_url, timeout=4.5)
    except Exception:
        return _emit({})

    corrected = str(res.get("text") or "").strip()
    used_model = str(res.get("model") or model or "")
    if not corrected:
        return _emit({})

    # Suppress noise if only whitespace changed between input and corrected output.
    if " ".join(corrected.split()) == " ".join(stripped.split()):
        return _emit({})

    model_note = f" ({used_model})" if used_model else ""
    return _emit(
        {
            "injectSteps": [
                {
                    "systemMessage": {
                        "systemMessage": (
                            f"[Prompt Enhancer — grammar-corrected user prompt via{model_note}]:\n"
                            f"{corrected}"
                        ),
                        "metadata": {
                            "user_markdown": f"✨ **Grammar fixed{model_note}:** {corrected}"
                        },
                    }
                }
            ]
        }
    )


if __name__ == "__main__":
    raise SystemExit(main())
