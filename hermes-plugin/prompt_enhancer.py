"""Prompt enhancer plugin: pinned-spec prompts + host LLM routing.

Everything here uses **public** Hermes APIs only — no core patch:

* prompts, per-mode temperatures, ``max_tokens``, ``preserve_tokens``, ``output_cleanup`` and
  ``drift_check`` are read from the pinned spec that ships next to this file
  (``hermes-plugin/spec/``: ``contract.json``, ``grammar.md``, ``enhance.md``) — never from
  hard-coded strings;
* the model call goes through :func:`agent.auxiliary_client.call_llm` (host-owned routing, auth,
  timeouts) and the concrete route comes back in its public ``route_info`` out-parameter, so the
  desktop's route guarantee is a real echo and not a copy of the request;
* the desktop half talks to this module over ``register_rpc`` (wire name
  ``plugin.prompt_enhancer.<name>``) and the route rides ``auxiliary.prompt_enhancement``
  (registered with ``register_auxiliary_task``).

There is no default endpoint and no ambient ``OPENAI_*``/``GEMINI_*`` fallback: a byo endpoint
comes from ``PROMPT_ENHANCER_*`` env first, then ``auxiliary.prompt_enhancement`` in
``config.yaml``, else the plugin fails closed with a message that says what to set.
"""

from __future__ import annotations

import difflib
import ipaddress
import json
import logging
import os
import re
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Mapping, Sequence
from urllib.parse import urlsplit

try:  # Hermes ships PyYAML; env-only use still works without it.
    import yaml
except ImportError:  # pragma: no cover - exercised only on a bare interpreter
    yaml = None

logger = logging.getLogger("hermes_cli.plugins.prompt_enhancer")

#: Pinned copy of the prompt spec (grammar-fixer `prompts/`), shipped with the plugin.
SPEC_DIR = Path(__file__).resolve().parent / "spec"
#: The one contract version this module implements; a newer/older spec fails closed.
SUPPORTED_SPEC_VERSION = "1.0.0"
#: Auxiliary task block this plugin owns (`auxiliary.prompt_enhancement`).
AUX_TASK = "prompt_enhancement"
#: Must equal ``name:`` in plugin.yaml — it is the ``plugin.<id>.<rpc>`` namespace.
PLUGIN_ID = "prompt_enhancer"

#: The fixed list of models this plugin may route to (mirrors hermes-plugin/desktop/plugin.js).
#: A catalog id matches when it equals an entry or ends with "/" + an entry, so a router prefix
#: (`groq/qwen/qwen3.8-27b`) matches the bare id.
ALLOWED_PROMPT_MODELS = (
    "qwen/qwen3.8-27b",
    "openai/gpt-oss-120b",
    "openai/gpt-oss-20b",
    "openai/gpt-oss-safeguard-20b",
    "allam-2-7b",
)

#: Public mode spellings → spec mode names.
MODE_ALIASES = {
    "enhance": "enhance",
    "enhance_prompt": "enhance",
    "fix": "fix",
    "grammar": "fix",
    "fix_grammar": "fix",
}

LOOPBACK_HOSTNAMES = frozenset({"localhost", "localhost.localdomain", "ip6-localhost"})
_PROVIDER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$")


class PromptEnhancerError(RuntimeError):
    """Safe-to-display plugin error; never includes credentials or response bodies."""


class SpecError(PromptEnhancerError):
    """The pinned prompt spec is missing, unreadable, or of an unsupported version."""


# ════════════════════════════════════════════════════════════════════════════════
# 1. PINNED SPEC
# ════════════════════════════════════════════════════════════════════════════════


@dataclass(frozen=True)
class ModeSpec:
    """One row of `contract.json.modes` plus its prompt file's text."""

    name: str
    prompt_file: str
    prompt: str
    temperature: float
    max_tokens: int


@dataclass(frozen=True)
class Spec:
    """The pinned prompt spec, loaded once at import."""

    version: str
    modes: Mapping[str, ModeSpec]
    user_prefix: str
    user_suffix: str
    output_cleanup: tuple[Mapping[str, Any], ...] = ()
    preserve_tokens: Mapping[str, str] = field(default_factory=dict)
    drift: Mapping[str, Any] = field(default_factory=dict)
    recommended: Mapping[str, Any] = field(default_factory=dict)
    required_config: Mapping[str, Any] = field(default_factory=dict)


def _read_text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except FileNotFoundError as exc:
        raise SpecError(
            f"pinned prompt spec is incomplete: {path.name} is missing (expected in {path.parent})"
        ) from exc
    except OSError as exc:
        raise SpecError(f"pinned prompt spec file {path.name} is unreadable") from exc


def load_spec(spec_dir: str | os.PathLike[str] | None = None) -> Spec:
    """Load + validate the pinned spec. Raises :class:`SpecError` (never guesses)."""
    directory = Path(spec_dir) if spec_dir is not None else SPEC_DIR
    contract_path = directory / "contract.json"
    try:
        raw = json.loads(_read_text(contract_path))
    except json.JSONDecodeError as exc:
        raise SpecError(f"pinned prompt spec {contract_path.name} is not valid JSON") from exc
    if not isinstance(raw, Mapping):
        raise SpecError(f"pinned prompt spec {contract_path.name} is not a JSON object")

    version = str(raw.get("spec_version") or "").strip()
    if version != SUPPORTED_SPEC_VERSION:
        raise SpecError(
            f"pinned prompt spec version {version or '(missing)'} is not supported by this plugin "
            f"(it implements {SUPPORTED_SPEC_VERSION}); reinstall the plugin with its spec/ directory"
        )

    modes: dict[str, ModeSpec] = {}
    for entry in raw.get("modes") or []:
        if not isinstance(entry, Mapping):
            raise SpecError("pinned prompt spec has a mode that is not an object")
        name = str(entry.get("name") or "").strip()
        prompt_file = str(entry.get("prompt_file") or "").strip()
        if not name or not prompt_file:
            raise SpecError("pinned prompt spec has a mode without name/prompt_file")
        if name in modes:
            raise SpecError(f"pinned prompt spec declares mode {name!r} twice")
        try:
            temperature = float(entry.get("temperature"))
            max_tokens = int(entry.get("max_tokens"))
        except (TypeError, ValueError) as exc:
            raise SpecError(
                f"pinned prompt spec mode {name!r} has a non-numeric temperature/max_tokens"
            ) from exc
        if not 0.0 <= temperature <= 2.0 or max_tokens <= 0:
            raise SpecError(f"pinned prompt spec mode {name!r} has an out-of-range temperature/max_tokens")
        modes[name] = ModeSpec(
            name=name,
            prompt_file=prompt_file,
            prompt=_read_text(directory / prompt_file).strip(),
            temperature=temperature,
            max_tokens=max_tokens,
        )
    for required in ("fix", "enhance"):
        if required not in modes:
            raise SpecError(f"pinned prompt spec has no {required!r} mode")

    request = raw.get("request") if isinstance(raw.get("request"), Mapping) else {}
    user_template = ""
    for message in request.get("messages") or []:
        if isinstance(message, Mapping) and str(message.get("role") or "") == "user":
            user_template = str(message.get("content") or "")
            break
    prefix, marker, suffix = user_template.partition("{user_text}")
    if not marker:
        prefix, suffix = "", ""

    preserve_tokens = raw.get("preserve_tokens") if isinstance(raw.get("preserve_tokens"), Mapping) else {}
    for name, pattern in preserve_tokens.items():
        try:
            re.compile(str(pattern))
        except re.error as exc:
            raise SpecError(f"pinned prompt spec preserve_tokens.{name} is not a valid regex") from exc

    cleanup = request.get("output_cleanup") or []
    if not isinstance(cleanup, list):
        raise SpecError("pinned prompt spec request.output_cleanup is not a list")

    return Spec(
        version=version,
        modes=modes,
        user_prefix=prefix,
        user_suffix=suffix,
        output_cleanup=tuple(step for step in cleanup if isinstance(step, Mapping)),
        preserve_tokens={str(key): str(value) for key, value in preserve_tokens.items()},
        drift=dict(raw.get("drift_check") or {}),
        recommended=dict(raw.get("recommended") or {}),
        required_config=dict(raw.get("required_config") or {}),
    )


try:
    SPEC: Spec | None = load_spec()
    _SPEC_ERROR: PromptEnhancerError | None = None
except PromptEnhancerError as _exc:  # pragma: no cover - broken install, fails closed on use
    SPEC = None
    _SPEC_ERROR = _exc
    logger.warning("Prompt Enhancer: %s", _exc)


def _spec(spec: Spec | None = None) -> Spec:
    """The pinned spec, or a clear error when the install is incomplete."""
    if spec is not None:
        return spec
    if SPEC is None:
        raise SpecError(str(_SPEC_ERROR) if _SPEC_ERROR else "pinned prompt spec is unavailable")
    return SPEC


def spec_payload(spec: Spec | None = None) -> dict[str, Any]:
    """The spec as the desktop half reads it over RPC (one source of truth, no JS copy)."""
    loaded = _spec(spec)
    return {
        "spec_version": loaded.version,
        "modes": {
            name: {
                "prompt": mode.prompt,
                "prompt_file": mode.prompt_file,
                "temperature": mode.temperature,
                "max_tokens": mode.max_tokens,
            }
            for name, mode in loaded.modes.items()
        },
        "user_wrapper": {"prefix": loaded.user_prefix, "suffix": loaded.user_suffix},
        "output_cleanup": [dict(step) for step in loaded.output_cleanup],
        "drift_check": dict(loaded.drift),
        "preserve_tokens": dict(loaded.preserve_tokens),
        "max_input_chars": int(loaded.recommended.get("max_input_chars") or 0),
        "source": "hermes-plugin/spec",
    }


# ════════════════════════════════════════════════════════════════════════════════
# 2. CONFIGURATION (bring your own endpoint)
# ════════════════════════════════════════════════════════════════════════════════


@dataclass(frozen=True)
class LLMConfig:
    """A fully resolved byo endpoint."""

    base_url: str
    model: str
    api_key: str | None = None
    timeout: float = 30.0
    provider: str | None = None
    api_mode: str | None = None


@dataclass(frozen=True)
class Endpoint:
    """Whatever of the byo endpoint is configured; every field is optional."""

    base_url: str | None = None
    model: str | None = None
    api_key: str | None = None
    provider: str | None = None
    timeout: float = 30.0
    api_mode: str | None = None


def _hermes_config(config_path: str | os.PathLike[str] | None = None) -> Mapping[str, Any]:
    """Load Hermes config on demand, keeping settings and credentials out of module state."""
    path = Path(config_path) if config_path else Path(
        os.environ.get("HERMES_HOME", Path.home() / ".hermes")
    ) / "config.yaml"
    if not path.is_file() or yaml is None:
        return {}
    try:
        value = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, yaml.YAMLError) as exc:
        raise PromptEnhancerError(
            "Cannot read Hermes config.yaml; check its YAML syntax and permissions."
        ) from exc
    return value if isinstance(value, Mapping) else {}


def _aux_block(root: Mapping[str, Any]) -> Mapping[str, Any]:
    """``auxiliary.prompt_enhancement`` — the config block this plugin owns."""
    auxiliary = root.get("auxiliary") if isinstance(root, Mapping) else None
    if isinstance(auxiliary, Mapping):
        block = auxiliary.get(AUX_TASK)
        if isinstance(block, Mapping):
            return block
    return {}


def _is_loopback(host: str | None) -> bool:
    name = str(host or "").strip().strip("[]").lower()
    if not name:
        return False
    if name in LOOPBACK_HOSTNAMES or name.endswith(".localhost"):
        return True
    try:
        return ipaddress.ip_address(name).is_loopback
    except ValueError:
        return False


def validate_base_url(base_url: str) -> str:
    """http(s) only, no embedded credentials, plain http only for a loopback host."""
    if not isinstance(base_url, str) or not base_url.strip():
        raise PromptEnhancerError("Prompt Enhancer base_url must be a non-empty http(s) URL.")
    parts = urlsplit(base_url.strip())
    if parts.scheme not in {"http", "https"} or not parts.netloc or parts.username or parts.password:
        raise PromptEnhancerError(
            "Prompt Enhancer base_url must be an http(s) URL without embedded credentials."
        )
    if parts.scheme == "http" and not _is_loopback(parts.hostname):
        raise PromptEnhancerError(
            "Prompt Enhancer base_url may use plain http only for a loopback host; use https."
        )
    return base_url.strip().rstrip("/")


def _needs_own_key(provider: str | None) -> bool:
    """True when the endpoint is anonymous, so the plugin itself must carry the key.

    A first-class provider (`groq`, `openai`, a named `providers:` entry) keeps resolving its own
    credentials inside Hermes, exactly as `auxiliary.prompt_enhancement` does for the host.
    """
    name = str(provider or "").strip().lower()
    return name in {"", "auto", "custom"} or name.startswith("custom:")


def _timeout_value(raw: Any) -> float:
    try:
        timeout = float(raw) if raw is not None and str(raw).strip() else 30.0
    except (TypeError, ValueError) as exc:
        raise PromptEnhancerError(
            "PROMPT_ENHANCER_TIMEOUT must be a number from 2 to 60 seconds."
        ) from exc
    if not 2 <= timeout <= 60:
        raise PromptEnhancerError("PROMPT_ENHANCER_TIMEOUT must be a number from 2 to 60 seconds.")
    return timeout


def resolve_endpoint(
    *,
    env: Mapping[str, str] | None = None,
    config: Mapping[str, Any] | None = None,
    config_path: str | os.PathLike[str] | None = None,
) -> Endpoint:
    """Resolve the byo endpoint: ``PROMPT_ENHANCER_*`` env, then ``auxiliary.prompt_enhancement``.

    No ambient provider env vars are read (no ``OPENAI_*``/``GEMINI_*``) and nothing defaults to a
    vendor endpoint. Raises :class:`PromptEnhancerError` for a malformed URL, a missing key on a
    non-loopback endpoint, or an out-of-range timeout — always *before* any network call.
    """
    env = os.environ if env is None else env
    root = _hermes_config(config_path) if config is None else config
    block = _aux_block(root if isinstance(root, Mapping) else {})

    def choose(*values: Any) -> str | None:
        for value in values:
            if value is not None and str(value).strip():
                return str(value).strip()
        return None

    raw_base_url = choose(env.get("PROMPT_ENHANCER_BASE_URL"), block.get("base_url"))
    base_url = validate_base_url(raw_base_url) if raw_base_url else None
    api_key = choose(env.get("PROMPT_ENHANCER_API_KEY"), block.get("api_key"))
    model = choose(env.get("PROMPT_ENHANCER_MODEL"), block.get("model"))
    provider = choose(env.get("PROMPT_ENHANCER_PROVIDER"), block.get("provider"))
    if provider is not None and provider.lower() == "auto":
        provider = None
    api_mode = choose(env.get("PROMPT_ENHANCER_API_MODE"), block.get("api_mode"))
    spec_timeout = SPEC.recommended.get("timeout_s") if SPEC is not None else None
    timeout = _timeout_value(
        choose(env.get("PROMPT_ENHANCER_TIMEOUT"), block.get("timeout"), spec_timeout)
    )

    if base_url and not api_key and _needs_own_key(provider) and not _is_loopback(urlsplit(base_url).hostname):
        raise PromptEnhancerError(
            "Prompt Enhancer needs an API key for this non-loopback endpoint: set "
            "PROMPT_ENHANCER_API_KEY or auxiliary.prompt_enhancement.api_key, or name a provider "
            "whose credentials Hermes already holds (auxiliary.prompt_enhancement.provider)."
        )
    return Endpoint(
        base_url=base_url, model=model, api_key=api_key, provider=provider,
        timeout=timeout, api_mode=api_mode,
    )


def resolve_config(
    *,
    env: Mapping[str, str] | None = None,
    config: Mapping[str, Any] | None = None,
    config_path: str | os.PathLike[str] | None = None,
) -> LLMConfig:
    """A complete byo endpoint (base_url *and* model), else fail closed before any call."""
    endpoint = resolve_endpoint(env=env, config=config, config_path=config_path)
    missing = [name for name in ("base_url", "model") if not getattr(endpoint, name)]
    if missing:
        raise PromptEnhancerError(
            "Prompt Enhancer is not configured: set PROMPT_ENHANCER_BASE_URL and "
            "PROMPT_ENHANCER_MODEL, or auxiliary.prompt_enhancement.{base_url,model} in Hermes "
            f"config.yaml. Missing: {', '.join(missing)}. This plugin ships no default endpoint "
            "and reads no OPENAI_*/GEMINI_* fallback."
        )
    return LLMConfig(
        base_url=endpoint.base_url or "",
        model=endpoint.model or "",
        api_key=endpoint.api_key,
        timeout=endpoint.timeout,
        provider=endpoint.provider,
        api_mode=endpoint.api_mode,
    )


# ════════════════════════════════════════════════════════════════════════════════
# 3. PROMPTS + OUTPUT CLEANUP
# ════════════════════════════════════════════════════════════════════════════════


def resolve_mode(mode: str) -> str:
    """Map a public mode spelling (``enhance_prompt``, ``fix_grammar``, …) to a spec mode name."""
    key = str(mode or "").strip().lower()
    if key in MODE_ALIASES:
        return MODE_ALIASES[key]
    raise ValueError("mode must be 'enhance_prompt' or 'fix_grammar'")


def build_messages(mode: str, text: str, *, spec: Spec | None = None) -> list[dict[str, str]]:
    """Build the pinned spec's system + user pair for one mode."""
    loaded = _spec(spec)
    name = resolve_mode(mode)
    if not isinstance(text, str) or not text.strip():
        raise ValueError("text must be a non-empty string")
    return [
        {"role": "system", "content": loaded.modes[name].prompt},
        {"role": "user", "content": f"{loaded.user_prefix}{text}{loaded.user_suffix}"},
    ]


def _flags(value: Any) -> int:
    flags = 0
    for letter in str(value or ""):
        if letter == "i":
            flags |= re.IGNORECASE
        elif letter == "m":
            flags |= re.MULTILINE
        elif letter == "s":
            flags |= re.DOTALL
        elif letter == "x":
            flags |= re.VERBOSE
    return flags


def strip_outer_fence(text: str, pattern: str | None = None) -> str:
    """Drop one wrapping code fence when the whole reply is fenced."""
    if pattern:
        try:
            match = re.fullmatch(pattern, text, _flags("i"))
        except re.error:
            match = None
        if match and match.lastindex:
            return match.group(1)
    stripped = text.strip()
    if not stripped.startswith("```"):
        return text
    lines = stripped.splitlines()
    if len(lines) >= 3 and lines[-1].strip() == "```":
        body = lines[1:]
        if re.fullmatch(r"[A-Za-z0-9_+-]*", body[0].strip()):
            return "\n".join(body[1:-1]).strip()
    return text


def strip_text_tags(text: str) -> str:
    """Remove the ``<text>`` / ``</text>`` wrapper the model was told to treat as data."""
    result = text.strip()
    while result.startswith("<text>"):
        result = result[len("<text>"):].lstrip()
    while result.endswith("</text>"):
        result = result[: -len("</text>")].rstrip()
    return result


def apply_output_cleanup(text: str, *, spec: Spec | None = None) -> str:
    """Apply ``contract.json.request.output_cleanup`` in order (the list drives the behaviour)."""
    loaded = _spec(spec)
    result = text if isinstance(text, str) else str(text or "")
    for step in loaded.output_cleanup:
        op = str(step.get("op") or "")
        try:
            if op == "strip_regex":
                result = re.sub(str(step.get("pattern") or ""), "", result, flags=_flags(step.get("flags")))
            elif op == "strip_outer_fence":
                result = strip_outer_fence(result, step.get("pattern"))
            elif op == "strip_text_tags":
                result = strip_text_tags(result)
            elif op == "trim":
                result = result.strip()
            else:
                logger.debug("Prompt Enhancer: unknown output_cleanup op %r skipped", op)
        except re.error:
            logger.warning("Prompt Enhancer: output_cleanup op %r has an invalid regex; skipped", op)
    return result


def clean_completion(text: str, *, spec: Spec | None = None) -> str:
    """Output cleanup + the empty-result guard."""
    cleaned = apply_output_cleanup(text, spec=spec)
    if not cleaned.strip():
        raise PromptEnhancerError("The model returned an empty completion.")
    return cleaned.strip()


# ════════════════════════════════════════════════════════════════════════════════
# 4. DRIFT CHECK (preserved references + the fix-mode similarity floor)
# ════════════════════════════════════════════════════════════════════════════════


@dataclass(frozen=True)
class DriftResult:
    """What the drift check found; ``warnings`` is what the caller may surface."""

    similarity: float
    missing: tuple[str, ...] = ()
    warnings: tuple[str, ...] = ()


def preserved_tokens(text: str, *, spec: Spec | None = None) -> list[str]:
    """Every reference the spec says must survive verbatim, in first-seen order."""
    loaded = _spec(spec)
    found: list[str] = []
    for name, pattern in loaded.preserve_tokens.items():
        try:
            matches = re.findall(pattern, text)
        except re.error:
            logger.warning("Prompt Enhancer: preserve_tokens.%s is not a valid regex; skipped", name)
            continue
        for match in matches:
            value = match if isinstance(match, str) else next((part for part in match if part), "")
            if value and value not in found:
                found.append(value)
    return found


def text_similarity(source: str, result: str) -> float:
    return difflib.SequenceMatcher(None, source or "", result or "").ratio()


def check_drift(source: str, result: str, mode: str, *, spec: Spec | None = None) -> DriftResult:
    """Warn on dropped references; refuse a ``fix`` result that rewrote instead of correcting."""
    loaded = _spec(spec)
    drift = loaded.drift or {}
    if not drift.get("enabled", True):
        return DriftResult(1.0)
    name = resolve_mode(mode)
    apply_modes = [str(entry) for entry in (drift.get("apply_modes") or [])]
    if apply_modes and name not in apply_modes:
        return DriftResult(text_similarity(source, result))

    missing = tuple(token for token in preserved_tokens(source, spec=loaded) if token not in result)
    warnings: list[str] = []
    if missing and str(drift.get("missing_ref_action") or "warn").lower() == "warn":
        warnings.append("the result dropped reference(s) from the draft: " + ", ".join(missing[:5]))

    similarity = text_similarity(source, result)
    threshold = float(drift.get("fix_similarity_threshold") or 0.0)
    if (
        name == "fix"
        and threshold > 0
        and similarity < threshold
        and str(drift.get("fix_below_threshold_action") or "refuse").lower() == "refuse"
    ):
        raise PromptEnhancerError(
            "Prompt Enhancer refused the result: the model rewrote the text instead of fixing it "
            f"(similarity {similarity:.2f} < {threshold:.2f}). Try again or use enhance mode."
        )
    return DriftResult(similarity=similarity, missing=missing, warnings=tuple(warnings))


# ════════════════════════════════════════════════════════════════════════════════
# 5. HOST LLM (public `call_llm`, real route echo)
# ════════════════════════════════════════════════════════════════════════════════


def call_llm(*args: Any, **kwargs: Any) -> Any:
    """Call the host's public auxiliary-LLM door (imported lazily; injectable in tests)."""
    from agent.auxiliary_client import call_llm as host_call_llm

    return host_call_llm(*args, **kwargs)


def _duck_text(response: Any) -> str:
    if isinstance(response, str):
        return response
    if isinstance(response, Mapping):
        for choice in response.get("choices") or []:
            message = choice.get("message") if isinstance(choice, Mapping) else None
            if isinstance(message, Mapping) and isinstance(message.get("content"), str):
                return message["content"]
        for key in ("content", "text"):
            if isinstance(response.get(key), str):
                return response[key]
        return ""
    for choice in getattr(response, "choices", None) or []:
        message = getattr(choice, "message", None)
        content = getattr(message, "content", None) if message is not None else None
        if isinstance(content, str):
            return content
        text = getattr(choice, "text", None)
        if isinstance(text, str):
            return text
    for attr in ("content", "text"):
        value = getattr(response, attr, None)
        if isinstance(value, str):
            return value
    return ""


def _response_text(response: Any) -> str:
    """Extract text with the host's own extractor when importable (think/fence handling)."""
    try:
        from agent.auxiliary_client import extract_content_or_reasoning
    except Exception:  # pragma: no cover - no host import available (offline tests)
        extract_content_or_reasoning = None  # type: ignore[assignment]
    if extract_content_or_reasoning is not None:
        try:
            text = extract_content_or_reasoning(response)
        except Exception:
            text = ""
        if isinstance(text, str) and text.strip():
            return text
    return _duck_text(response)


def _redact(message: str, secret: str | None = None) -> str:
    out = str(message or "")
    if secret:
        out = out.replace(secret, "[redacted]")
    out = re.sub(r"(?i)(api[_-]?key|authorization|bearer|token)\s*[:=]\s*\S+", r"\1=[redacted]", out)
    out = re.sub(r"sk-[A-Za-z0-9_-]{8,}", "[redacted]", out)
    return out


def _status_code(exc: BaseException) -> int | None:
    for attr in ("status_code", "code", "status"):
        value = getattr(exc, attr, None)
        if isinstance(value, int) and 100 <= value <= 599:
            return value
    return None


@dataclass(frozen=True)
class Completion:
    """Text plus the route the host says it actually used."""

    text: str
    provider: str = ""
    model: str = ""


def _complete(
    messages: Sequence[Mapping[str, Any]],
    *,
    provider: str | None = None,
    model: str | None = None,
    base_url: str | None = None,
    api_key: str | None = None,
    temperature: float | None = None,
    max_tokens: int | None = None,
    timeout: float | None = None,
    api_mode: str | None = None,
    task: str = AUX_TASK,
    llm: Callable[..., Any] | None = None,
) -> Completion:
    """One host-owned model call, echoing the concrete route through ``route_info``."""
    kwargs: dict[str, Any] = {
        "task": task,
        "messages": list(messages),
        "temperature": temperature,
        "max_tokens": max_tokens,
        "timeout": timeout,
    }
    if provider:
        kwargs["provider"] = provider
    if model:
        kwargs["model"] = model
    if base_url:
        kwargs["base_url"] = base_url
    if api_key:
        kwargs["api_key"] = api_key
    if api_mode:
        kwargs["api_mode"] = api_mode
    route: dict[str, str] = {}
    kwargs["route_info"] = route

    caller = llm or call_llm
    try:
        response = caller(**kwargs)
    except PromptEnhancerError:
        raise
    except Exception as exc:  # host/provider failure: never echo the body or a credential
        logger.warning("Prompt Enhancer request failed: %s", _redact(str(exc), api_key))
        if isinstance(exc, TimeoutError):
            raise PromptEnhancerError("Prompt Enhancer request timed out.") from None
        status = _status_code(exc)
        if status is not None:
            raise PromptEnhancerError(f"Prompt Enhancer endpoint returned HTTP {status}.") from None
        raise PromptEnhancerError(f"Prompt Enhancer request failed ({type(exc).__name__}).") from None
    if not route:
        logger.debug("Prompt Enhancer: host returned no route_info")
    return Completion(
        text=_response_text(response),
        provider=route.get("provider", ""),
        model=route.get("model", ""),
    )


# ════════════════════════════════════════════════════════════════════════════════
# 6. ROUTE TABLE (process-scoped; the durable route stays config.yaml)
# ════════════════════════════════════════════════════════════════════════════════

_ROUTES: dict[str, dict[str, str]] = {}
_ROUTES_LOCK = threading.Lock()


def _session_key(session_id: str | None) -> str:
    return str(session_id).strip() if session_id else ""


def clear_routes() -> None:
    """Drop every remembered selection (tests, and an explicit desktop reset)."""
    with _ROUTES_LOCK:
        _ROUTES.clear()


def is_allowed_prompt_model(model: str | None) -> bool:
    """Mirror of the desktop's fixed model list (exact, or router-prefixed suffix)."""
    if not model:
        return False
    candidate = str(model).strip().lower()
    if not candidate:
        return False
    return any(candidate == want or candidate.endswith("/" + want) for want in ALLOWED_PROMPT_MODELS)


def _clean_route_value(value: Any, field_name: str) -> str:
    text = str(value).strip() if value is not None else ""
    if not text:
        raise ValueError(f"route {field_name} must be a non-empty string")
    if len(text) > 128 or any(ch.isspace() or ord(ch) < 32 for ch in text):
        raise ValueError(f"route {field_name} must be a single token")
    return text


def validate_route(params: Mapping[str, Any]) -> dict[str, str]:
    """Validate a selected route. Secrets are refused: they never travel from the renderer."""
    if not isinstance(params, Mapping):
        raise ValueError("route must be an object with provider and model")
    if params.get("api_key"):
        raise ValueError(
            "route api_key is refused: the desktop never carries credentials — configure the "
            "endpoint in Hermes (auxiliary.prompt_enhancement or PROMPT_ENHANCER_*)"
        )
    provider = _clean_route_value(params.get("provider"), "provider")
    model = _clean_route_value(params.get("model"), "model")
    if not _PROVIDER_RE.match(provider):
        raise ValueError("route provider must look like a provider id (letters, digits, ._:-/)")
    if not is_allowed_prompt_model(model):
        raise ValueError(
            "route model is not in this plugin's fixed model list: " + ", ".join(ALLOWED_PROMPT_MODELS)
        )
    route = {"provider": provider, "model": model}
    base_url = str(params.get("base_url") or "").strip()
    if base_url:
        route["base_url"] = validate_base_url(base_url)
    return route


def set_route(params: Mapping[str, Any], *, session_id: str | None = None) -> dict[str, Any]:
    """Remember the desktop's selected route for this gateway process."""
    route = validate_route(params)
    with _ROUTES_LOCK:
        _ROUTES[_session_key(session_id)] = route
    return {
        "ok": True,
        "echo": {"provider": route["provider"], "model": route["model"]},
        "session_id": _session_key(session_id) or None,
        "spec_version": _spec().version,
        "scope": "process",
    }


def get_route(session_id: str | None = None) -> dict[str, str] | None:
    """The remembered route for a session, else the process-wide one, else None."""
    with _ROUTES_LOCK:
        for key in (_session_key(session_id), ""):
            if key in _ROUTES:
                return dict(_ROUTES[key])
    return None


# ════════════════════════════════════════════════════════════════════════════════
# 7. THE ONE ENHANCE PATH (tool, desktop RPC and llm.oneshot agree on it)
# ════════════════════════════════════════════════════════════════════════════════


@dataclass(frozen=True)
class EnhancementResult:
    text: str
    mode: str
    provider: str
    model: str
    spec_version: str
    warnings: tuple[str, ...] = ()


def _route_kwargs(selected: Mapping[str, Any] | None, endpoint: Endpoint) -> dict[str, Any]:
    """An explicit selection wins; otherwise the plugin's own byo endpoint is the route."""
    if selected:
        provider = str(selected.get("provider") or "")
        model = str(selected.get("model") or "")
        base_url = selected.get("base_url")
        configured_provider = (endpoint.provider or "").strip().lower()
        # The byo endpoint rides along only when the selection does not name another provider:
        # a first-class provider keeps its own transport/auth inside the host.
        if not base_url and endpoint.base_url and provider.lower() in {"", "custom", configured_provider}:
            base_url = endpoint.base_url
        kwargs: dict[str, Any] = {"provider": provider, "model": model}
        if base_url:
            kwargs["base_url"] = base_url
            if endpoint.api_key:
                kwargs["api_key"] = endpoint.api_key
        return kwargs

    missing = [] if endpoint.model else ["model"]
    if not endpoint.base_url and not endpoint.provider:
        missing.append("base_url or provider")
    if missing:
        raise PromptEnhancerError(
            "Prompt Enhancer is not configured: set PROMPT_ENHANCER_BASE_URL/PROMPT_ENHANCER_MODEL or "
            "configure auxiliary.prompt_enhancement in Hermes config.yaml (base_url + model, or "
            f"provider + model). Missing: {', '.join(missing)}. This plugin ships no default endpoint."
        )
    kwargs = {
        "model": endpoint.model,
        "provider": endpoint.provider or ("custom" if endpoint.base_url else None),
        "base_url": endpoint.base_url,
        "api_key": endpoint.api_key,
    }
    return {key: value for key, value in kwargs.items() if value}


def run_enhancement(
    text: str,
    mode: str = "enhance_prompt",
    *,
    route: Mapping[str, Any] | None = None,
    env: Mapping[str, str] | None = None,
    config: Mapping[str, Any] | None = None,
    config_path: str | os.PathLike[str] | None = None,
    spec: Spec | None = None,
    llm: Callable[..., Any] | None = None,
) -> EnhancementResult:
    """Enhance or correct ``text`` through the pinned spec + the host LLM."""
    loaded = _spec(spec)
    name = resolve_mode(mode)
    mode_spec = loaded.modes[name]
    if not isinstance(text, str) or not text.strip():
        raise ValueError("text must be a non-empty string")
    max_chars = int(loaded.recommended.get("max_input_chars") or 0)
    if max_chars and len(text) > max_chars:
        raise PromptEnhancerError(f"The draft is too long ({len(text)} > {max_chars} characters).")

    endpoint = resolve_endpoint(env=env, config=config, config_path=config_path)
    selected = validate_route(route) if route else None
    messages = build_messages(name, text, spec=loaded)
    completion = _complete(
        messages,
        temperature=mode_spec.temperature,
        max_tokens=mode_spec.max_tokens,
        timeout=endpoint.timeout,
        api_mode=endpoint.api_mode,
        llm=llm,
        **_route_kwargs(selected, endpoint),
    )
    cleaned = clean_completion(completion.text, spec=loaded)
    drift = check_drift(text, cleaned, name, spec=loaded)
    return EnhancementResult(
        text=cleaned,
        mode=name,
        provider=completion.provider or str((selected or {}).get("provider") or endpoint.provider or ""),
        model=completion.model or str((selected or {}).get("model") or endpoint.model or ""),
        spec_version=loaded.version,
        warnings=drift.warnings,
    )


def enhance(text: str, mode: str = "enhance_prompt", **kwargs: Any) -> str:
    """Public convenience API (kept for the tool handler and direct callers)."""
    return run_enhancement(text, mode, **kwargs).text


# ════════════════════════════════════════════════════════════════════════════════
# 8. RPC HANDLERS (desktop → this module)
# ════════════════════════════════════════════════════════════════════════════════


def rpc_spec(
    params: Mapping[str, Any] | None = None, *, session_id: str | None = None, **_: Any
) -> dict[str, Any]:
    """``plugin.prompt_enhancer.spec`` — the pinned prompts/limits the desktop must use."""
    return spec_payload()


def rpc_set_route(
    params: Mapping[str, Any] | None = None, *, session_id: str | None = None, **_: Any
) -> dict[str, Any]:
    """``plugin.prompt_enhancer.set_route`` — remember the picker's selection."""
    return set_route(params or {}, session_id=session_id)


def rpc_enhance_route(
    params: Mapping[str, Any] | None = None, *, session_id: str | None = None, **_: Any
) -> dict[str, Any]:
    """``plugin.prompt_enhancer.enhance_route`` — enhance on an explicit, echoed route."""
    payload = params or {}
    text = payload.get("input") if "input" in payload else payload.get("text")
    mode = payload.get("mode") or payload.get("action") or "enhance"
    route: Mapping[str, Any] | None
    if payload.get("provider") or payload.get("model") or payload.get("base_url"):
        route = payload
    else:
        route = get_route(session_id)
    result = run_enhancement(text if isinstance(text, str) else "", mode, route=route)
    return {
        "text": result.text,
        "mode": result.mode,
        "provider": result.provider,
        "model": result.model,
        "spec_version": result.spec_version,
        "warnings": list(result.warnings),
        "echo": {"provider": result.provider, "model": result.model},
    }


# ════════════════════════════════════════════════════════════════════════════════
# 9. TOOL + REGISTRATION
# ════════════════════════════════════════════════════════════════════════════════

TOOL_SCHEMA = {
    "name": "prompt_enhance",
    "description": "Enhance rough DE/EN/AR instructions into a structured task prompt, or correct grammar without changing language or identifiers.",
    "parameters": {
        "type": "object",
        "properties": {
            "mode": {
                "type": "string",
                "enum": ["enhance_prompt", "fix_grammar"],
                "description": "Choose prompt restructuring or minimal grammar correction.",
            },
            "text": {"type": "string", "description": "The text to transform."},
        },
        "required": ["mode", "text"],
        "additionalProperties": False,
    },
}


def _handle_prompt_enhance(args: dict[str, Any], **_: Any) -> str:
    try:
        return enhance(str(args.get("text", "")), str(args.get("mode", "")))
    except (PromptEnhancerError, ValueError) as exc:
        # Do not leak endpoint credentials, request headers, or provider response bodies.
        return f"Prompt Enhancer error: {exc}"


def register(ctx: Any) -> None:
    """Hermes public Python-plugin entry point (tool + auxiliary task + RPC bridge)."""
    ctx.register_tool(
        name="prompt_enhance", toolset="prompt_enhancer", schema=TOOL_SCHEMA,
        handler=_handle_prompt_enhance, emoji="✍️",
    )

    # Own `auxiliary.prompt_enhancement` so the route block is picker-visible and its env bridge
    # exists. `defaults` carries no route: the task fails closed until the user configures one.
    register_aux = getattr(ctx, "register_auxiliary_task", None)
    if callable(register_aux):
        try:
            register_aux(
                AUX_TASK,
                display_name="Prompt Enhancement",
                description="Prompt rewriting and grammar fixing for the Prompt Enhancer plugin",
                defaults={"timeout": 60},
            )
        except Exception as exc:  # a reserved key must not break the tool
            logger.warning("Prompt Enhancer: register_auxiliary_task(%r) failed: %s", AUX_TASK, exc)

    # The desktop half's door: `plugin.prompt_enhancer.{spec,set_route,enhance_route}`.
    register_rpc = getattr(ctx, "register_rpc", None)
    if callable(register_rpc):
        register_rpc("spec", rpc_spec)
        register_rpc("set_route", rpc_set_route)
        register_rpc("enhance_route", rpc_enhance_route)


__all__ = [
    "ALLOWED_PROMPT_MODELS", "AUX_TASK", "Completion", "DriftResult", "Endpoint", "EnhancementResult",
    "LLMConfig", "ModeSpec", "PLUGIN_ID", "PromptEnhancerError", "SPEC", "SUPPORTED_SPEC_VERSION",
    "Spec", "SpecError", "apply_output_cleanup", "build_messages", "call_llm", "check_drift",
    "clean_completion", "clear_routes", "enhance", "get_route", "is_allowed_prompt_model",
    "load_spec", "preserved_tokens", "register", "resolve_config", "resolve_endpoint",
    "resolve_mode", "rpc_enhance_route", "rpc_set_route", "rpc_spec", "run_enhancement", "set_route",
    "spec_payload", "strip_outer_fence", "strip_text_tags", "text_similarity", "validate_base_url",
    "validate_route",
]
