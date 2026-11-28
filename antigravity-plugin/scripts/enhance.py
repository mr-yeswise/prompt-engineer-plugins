#!/usr/bin/env python3
"""One-shot prompt grammar fixer and enhancer for Antigravity.

Sends a single stateless POST /chat/completions request (no conversation history,
no tool schemas, zero Codex context consumption) to any OpenAI-compatible
endpoint you configure. There is NO default endpoint and NO default model: the
plugin fails closed with a clear error until you configure both.

System prompts, the user-message wrapper, and per-mode temperature /
max_tokens are loaded from this adapter's pinned spec/ directory
(spec/contract.json + spec/grammar.md + spec/enhance.md), never hard-coded.

Environment variables (highest to lowest precedence):
    - PROMPT_ENHANCER_BASE_URL  -> Base URL ending before /chat/completions
                                   (required; no default)
    - PROMPT_ENHANCER_MODEL     -> Chat-completions model id (required; no default)
    - PROMPT_ENHANCER_API_KEY   -> Bearer token for the enhancer endpoint
    - GROQ_API_KEY              -> Fallback Bearer token (process env, then
                                   %LOCALAPPDATA%\\hermes\\.env)

Security invariants:
    - Non-local base URLs must use HTTPS; plain HTTP is permitted only for
      localhost loopback hosts (`localhost`, `127.0.0.1`, `[::1]`).
    - API keys are loaded at call time and scrubbed from all error messages.
    - Empty drafts and drafts exceeding `MAX_DRAFT` characters are rejected early.
"""

from __future__ import annotations

import argparse
import json
import os
import pathlib
import re
import sys
import urllib.error
import urllib.request
from typing import Any
from urllib.parse import urlsplit

HERMES_ENV_PATH = pathlib.Path(
    os.environ.get("LOCALAPPDATA", str(pathlib.Path.home() / "AppData" / "Local"))
) / "hermes" / ".env"
MAX_DRAFT = 8000
LOCAL_HOSTS = {"localhost", "127.0.0.1", "[::1]", "::1"}
USER_AGENT = "antigravity-prompt-enhancer/0.4.0"

# Pinned spec for this adapter (contract.json + prompt files), one level up.
SPEC_DIR = pathlib.Path(__file__).resolve().parent.parent / "spec"

TEST_TEXT = "this are a short test of the prompt enhancer"

# CLI mode names mapped to spec/contract.json mode names.
SPEC_MODE = {"grammar": "fix", "enhance": "enhance"}

# Fallback reference-token pattern (backtick spans, URLs, @references) used when
# the spec/ dir is unavailable; normally built from spec preserve_tokens.
_FALLBACK_REF_RE = re.compile(
    r"(?:`[^`\r\n]+`|https?://[^\s<>()]+|@[A-Za-z0-9_.:/\\-]+)"
)


def _load_spec() -> dict[str, Any]:
    """Load the pinned spec contract (spec/contract.json)."""
    path = SPEC_DIR / "contract.json"
    if not path.is_file():
        raise ValueError(
            f"Spec contract not found at {path}. The pinned spec/ dir is missing or was moved."
        )
    return json.loads(path.read_text(encoding="utf-8"))


def _mode_spec(spec: dict[str, Any], mode: str) -> dict[str, Any]:
    """Return the spec mode entry {prompt_file, temperature, max_tokens} for a CLI mode."""
    spec_name = SPEC_MODE.get(mode)
    if spec_name is None:
        raise ValueError(f"Unknown mode: {mode!r}")
    for entry in spec.get("modes") or []:
        if isinstance(entry, dict) and entry.get("name") == spec_name:
            return entry
    raise ValueError(f"Spec contract has no mode named {spec_name!r}.")


def load_spec_prompt(spec: dict[str, Any], mode: str) -> str:
    """Read the pinned system prompt for a mode from spec/<prompt_file>."""
    entry = _mode_spec(spec, mode)
    prompt_file = str(entry.get("prompt_file") or "")
    if not prompt_file:
        raise ValueError(f"Spec contract mode {mode!r} has no prompt_file.")
    path = SPEC_DIR / prompt_file
    if not path.is_file():
        raise ValueError(
            f"Spec prompt not found at {path}. The pinned spec/ dir is missing or was moved."
        )
    return path.read_text(encoding="utf-8").rstrip()


def build_ref_regex(spec: dict[str, Any]) -> "re.Pattern[str]":
    """Compile the reference-token regex from spec preserve_tokens (fallback-safe)."""
    preserve = spec.get("preserve_tokens") or {}
    if not isinstance(preserve, dict) or not preserve:
        return _FALLBACK_REF_RE
    # Longest spans first so the alternation prefers them at a shared position.
    order = ["backtick_span", "url", "at_reference", "skill_reference", "slash_command", "hash_number"]
    patterns: list[str] = []
    for key in order:
        val = preserve.get(key)
        if isinstance(val, str) and val:
            patterns.append(val)
    for val in preserve.values():  # any extra keys not in the known order
        if isinstance(val, str) and val and val not in patterns:
            patterns.append(val)
    if not patterns:
        return _FALLBACK_REF_RE
    try:
        return re.compile("(?:" + "|".join(patterns) + ")")
    except re.error:
        return _FALLBACK_REF_RE


def _read_hermes_env_var(names: tuple[str, ...]) -> str:
    """Read the first matching non-empty variable from %LOCALAPPDATA%/hermes/.env."""
    if not HERMES_ENV_PATH.is_file():
        return ""
    try:
        lines = HERMES_ENV_PATH.read_text(encoding="utf-8", errors="ignore").splitlines()
    except OSError:
        return ""
    for wanted in names:
        prefix = f"{wanted}="
        for line in lines:
            stripped = line.strip()
            if not stripped.startswith(prefix):
                continue
            val = stripped.split("=", 1)[1].strip()
            if len(val) >= 2 and val[0] == val[-1] and val[0] in ('"', "'"):
                val = val[1:-1]
            if val.strip():
                return val.strip()
    return ""


def load_api_key() -> str:
    """Resolve API key from env (`PROMPT_ENHANCER_API_KEY` / `GROQ_API_KEY`) or Hermes `.env`."""
    for env_name in ("PROMPT_ENHANCER_API_KEY", "GROQ_API_KEY"):
        env_key = os.environ.get(env_name, "").strip()
        if env_key:
            return env_key
    return _read_hermes_env_var(("PROMPT_ENHANCER_API_KEY", "GROQ_API_KEY"))


def validate_base_url(base_url: str) -> str:
    """Normalize and validate an OpenAI-compatible base URL (HTTPS remote or HTTP loopback)."""
    raw = (base_url or "").strip().rstrip("/")
    if not raw:
        raise ValueError("Base URL is empty.")
    parts = urlsplit(raw)
    scheme = parts.scheme.lower()
    host = (parts.hostname or "").lower()
    if scheme not in {"http", "https"} or not parts.netloc or parts.username or parts.password:
        raise ValueError("Base URL must be an http(s) URL without embedded credentials.")
    if scheme == "http" and host not in LOCAL_HOSTS:
        raise ValueError(
            f"Plain http is only allowed for localhost; use https://{host} for remote endpoints."
        )
    return raw


def _is_local_url(url: str) -> bool:
    host = (urlsplit(url).hostname or "").lower()
    return host in LOCAL_HOSTS


def _scrub(text: str, secret: str) -> str:
    """Redact credentials before returning or logging any error string."""
    return text.replace(secret, "[key]") if secret else text


def _clean_output(text: str) -> str:
    """Strip chain-of-thought `think` tags, an echoed <text> wrapper, and outer code fences."""
    cleaned = re.sub(r"think[\s\S]*?end", "", text, flags=re.I).strip()
    cleaned = re.sub(r"^<text>\s*([\s\S]*?)\s*</text>\s*$", r"\1", cleaned).strip()
    m = re.match(r"^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```$", cleaned)
    if m:
        cleaned = m.group(1).strip()
    return cleaned


def extract_file_refs(text: str, ref_re: "re.Pattern[str]" = _FALLBACK_REF_RE) -> list[str]:
    """Return unique `@path`, URL, and inline backtick reference tokens in order of appearance."""
    seen: set[str] = set()
    refs: list[str] = []
    for match in ref_re.findall(text or ""):
        if match not in seen:
            seen.add(match)
            refs.append(match)
    return refs


def check_preserved_refs(
    original: str, rewritten: str, ref_re: "re.Pattern[str]" = _FALLBACK_REF_RE
) -> list[str]:
    """Return any reference tokens from `original` missing from `rewritten`."""
    return [ref for ref in extract_file_refs(original, ref_re) if ref not in rewritten]


def enhance(
    draft: str,
    *,
    mode: str = "grammar",
    model: str | None = None,
    base_url: str | None = None,
    timeout: float = 5.0,
) -> dict[str, Any]:
    """Run a single-shot OpenAI-compatible completion to fix grammar or enhance a prompt.

    Fails closed: without a configured base URL and model (argument or
    PROMPT_ENHANCER_BASE_URL / PROMPT_ENHANCER_MODEL) no request is made.
    """
    text = draft.strip()
    if not text:
        return {"error": "Draft is empty."}
    if len(text) > MAX_DRAFT:
        return {"error": f"Draft exceeds {MAX_DRAFT} characters."}

    try:
        spec = _load_spec()
        mode_entry = _mode_spec(spec, mode)
        system_prompt = load_spec_prompt(spec, mode)
        ref_re = build_ref_regex(spec)
    except ValueError as exc:
        return {"error": str(exc)}

    raw_base_url = base_url or os.environ.get("PROMPT_ENHANCER_BASE_URL", "")
    if not raw_base_url.strip():
        return {
            "error": (
                "No endpoint configured (bring your own endpoint; there is no default). "
                "Set PROMPT_ENHANCER_BASE_URL to an OpenAI-compatible base URL "
                "(e.g. https://api.example.com/v1) or pass --base-url."
            )
        }
    try:
        resolved_base = validate_base_url(raw_base_url)
    except ValueError as exc:
        return {"error": str(exc)}

    resolved_model = (model or os.environ.get("PROMPT_ENHANCER_MODEL", "")).strip()
    if not resolved_model:
        return {
            "error": (
                "No model configured (bring your own model; there is no default). "
                "Set PROMPT_ENHANCER_MODEL to your model id or pass --model."
            )
        }

    api_key = load_api_key()
    if not api_key and not _is_local_url(resolved_base):
        return {
            "error": (
                "No API key found. Set PROMPT_ENHANCER_API_KEY (or GROQ_API_KEY, "
                "or add it to %LOCALAPPDATA%\\hermes\\.env) — required unless the "
                "base URL is a loopback host."
            )
        }

    # Spec pins the user message inside <text>…</text> (see contract.json messages).
    user_content = f"<text>{text}</text>"
    endpoint = (
        resolved_base
        if resolved_base.lower().endswith("/chat/completions")
        else f"{resolved_base}/chat/completions"
    )
    payload = {
        "model": resolved_model,
        "temperature": float(mode_entry.get("temperature", 0.2)),
        "max_tokens": int(mode_entry.get("max_tokens", 1500)),
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_content},
        ],
    }

    headers = {
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
    }
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    req = urllib.request.Request(
        endpoint,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers=headers,
        method="POST",
    )

    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
        body = json.loads(raw)
    except urllib.error.HTTPError as exc:
        err_body = ""
        try:
            err_body = exc.read().decode("utf-8", errors="ignore")
        except Exception:
            pass
        msg = _scrub(err_body or str(exc), api_key).replace("\n", " ")[:200]
        return {"error": f"Provider HTTP {exc.code}: {msg}"}
    except Exception as exc:
        return {"error": _scrub(f"Provider request failed ({type(exc).__name__}): {exc}", api_key)}

    choices = body.get("choices") or []
    content = ""
    if choices and isinstance(choices[0], dict):
        content = str((choices[0].get("message") or {}).get("content") or "")
    cleaned = _clean_output(content)
    if not cleaned:
        return {"error": "Provider returned empty output."}

    result: dict[str, Any] = {
        "text": cleaned,
        "model": str(body.get("model") or resolved_model),
    }
    missing_refs = check_preserved_refs(text, cleaned, ref_re)
    if missing_refs:
        result["warnings"] = [f"Dropped reference token(s): {', '.join(missing_refs)}"]
    return result


def main() -> int:
    """CLI entrypoint for on-demand grammar correction, prompt enhancement, and self-test."""
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    parser = argparse.ArgumentParser(
        description="One-shot OpenAI-compatible prompt grammar fixer and enhancer "
        "(bring your own endpoint; no default endpoint or model)."
    )
    parser.add_argument("text", nargs="*", help="Draft prompt text (reads stdin if omitted).")
    parser.add_argument("--mode", choices=("grammar", "enhance"), default="grammar")
    parser.add_argument(
        "--model", default=None, help="Model id (or set PROMPT_ENHANCER_MODEL). No default."
    )
    parser.add_argument(
        "--base-url",
        default=None,
        help="OpenAI-compatible base URL (or set PROMPT_ENHANCER_BASE_URL). No default.",
    )
    parser.add_argument("--timeout", type=float, default=6.0)
    parser.add_argument("--json", action="store_true", help="Emit JSON output.")
    parser.add_argument("--test", action="store_true", help="Run a one-shot connection self-test.")
    args = parser.parse_args()

    if args.test:
        res = enhance(
            TEST_TEXT,
            mode="grammar",
            model=args.model,
            base_url=args.base_url,
            timeout=args.timeout,
        )
        if args.json:
            print(json.dumps(res, ensure_ascii=False))
        elif "error" in res:
            print(f"ERROR: {res['error']}", file=sys.stderr)
        else:
            print(f"OK ({res['model']}): {res['text']}")
        return 0 if "text" in res else 1

    draft = " ".join(args.text).strip() if args.text else sys.stdin.read().strip()
    res = enhance(
        draft,
        mode=args.mode,
        model=args.model,
        base_url=args.base_url,
        timeout=args.timeout,
    )
    if args.json:
        print(json.dumps(res, ensure_ascii=False))
    elif "error" in res:
        print(f"ERROR: {res['error']}", file=sys.stderr)
    else:
        print(res["text"])
    return 0 if "text" in res else 1


if __name__ == "__main__":
    raise SystemExit(main())
