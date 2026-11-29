# Development and Maintenance

Guidelines for extending `prompt-enhancer-suite`, enforcing security invariants, keeping cross-IDE copies aligned, and publishing updates.

---

## 1. Source-of-Truth Rule & Bundle Synchronization

Always edit files inside the master repository (`.`), **never** exclusively inside deployed IDE folders (`%LOCALAPPDATA%\hermes\...`, `~/.claude/local-mods/`, `~/.gemini/config/plugins/`, `~/.codex/`).

After editing any surface:

```powershell
# Deploy updated files to Hermes, Claude Code, Antigravity, and Codex
python tools/sync_bundle.py --sync

# Confirm 100% SHA-256 parity across all targets
python tools/sync_bundle.py --check
```

- **Hermes Desktop note:** `desktop-plugins/prompt-enhancer/plugin.js` hot-reloads in Electron on save; Python changes in `%LOCALAPPDATA%\hermes\plugins\prompt_enhancer\` require restarting Hermes Desktop.
- **Claude Code Desktop note:** After bumping `version` in `claude-code-plugin/.claude-plugin/plugin.json` and syncing `~/.claude/local-mods/prompt-enhancer`, run:
  ```bash
  claude plugin update prompt-enhancer@local-mods
  ```
  Do **not** uninstall/reinstall unless necessary, as uninstalling may drop saved `userConfig` keys.

---

## 2. Security Checklist (Mandatory on Every Change)

1. **HTTPS Everywhere for Remote Endpoints:**
   Plain `http://` is strictly restricted to loopback hosts (`localhost`, `127.0.0.1`, `[::1]`, `::1`).
   - Enforced in `claude-code-plugin/hooks/providers.ts` (`checkBaseUrl`)
   - Enforced in `antigravity-plugin/scripts/enhance.py` & `codex-plugin/scripts/enhance.py` (`validate_base_url`)
2. **Never Store Secrets in Shared State or Tracked Files:**
   - Never put API keys in `$.state` in Claude Code (other plugins can inspect `$.state`). Hold typed keys in module variables (`pendingKey`) until `claude plugin configure --values-stdin` writes secure storage.
   - Never write API keys to `plugin.json`, `plugin.yaml`, `package-manifest.json`, logs, tests, or `hermes/config.yaml` presets (`parseHermesProviders` explicitly ignores `api_key:` lines and never opens `.env`).
3. **Always Scrub Secrets Before Printing or Returning Errors:**
   - Python: `_scrub(text, secret)` (`[key]`); `PromptEnhancerError` in Hermes never attaches raw response bodies.
   - TypeScript/ESM: `redact(text, secret)` (`[key]`) and `safeLogError()` (`[redacted]`).

---

## 3. Common Extension Recipes

### Adding a New Model or Provider

- **Hermes Desktop (`hermes-plugin/desktop/plugin.js`):**
  1. Add the exact model ID string to `ALLOWED_PROMPT_MODELS`.
  2. Providers come automatically from the live gateway `model.options` catalog via `filterPromptProviders()`.
  3. Add unit test cases to `tests/desktop-plugin.test.cjs`.
- **Claude Code (`claude-code-plugin/`):**
  1. Add the provider option to `userConfig.provider.options` and add its `<id>Model`, `<id>BaseUrl` (if editable), and `<id>ApiKey` (`"sensitive": true`) fields in `.claude-plugin/plugin.json`.
  2. Add the provider entry to `ProviderId`, `PROVIDER_IDS`, `PROVIDERS`, `Config`, and `readConfig` in `hooks/providers.ts`. Because `providers.ts` stays TypeScript-stripping-compatible (no `enum` or constructor parameter properties), `cli/setup.mjs` inherits the new provider automatically.
  3. Add coverage in `tests/setup.test.tsx` / `cli/setup.test.mjs`.
- **Antigravity & Codex CLI:**
  Pass `--base-url <url> --model <id>` or set `PROMPT_ENHANCER_BASE_URL` / `PROMPT_ENHANCER_MODEL` / `PROMPT_ENHANCER_API_KEY`.

### Modifying Rewrite Prompts

Prompts are data, not code: they live in the pinned spec (`prompts/`, copied to `<adapter>/spec/`).

- **Hermes:** edit nothing in code — `enhance.md` / `grammar.md` / `contract.json` in `hermes-plugin/spec/` drive it (system prompt, per-mode temperature/max_tokens, `preserve_tokens`, `output_cleanup`, `drift_check`). `CHIP_CONSTRAINT` stays a JS constant in `hermes-plugin/desktop/plugin.js` because it guards composer chips, not model behaviour.
- **Upstream-first workflow:** prompts originate in the separate `mr-yeswise/grammar-fixer` repository. Change them there, then `python tools/spec_pin.py pin --upstream <path-to-a-grammar-fixer-checkout> --ref <sha>` to refresh `prompts/` + every `<adapter>/spec/` and `PINNED.json`; `python tools/spec_pin.py check` (CI: `.github/workflows/spec-drift.yml`) proves no copy drifted. Never hand-edit one adapter's `spec/`.
- **Other surfaces** still hold their prompts in code:
  - `claude-code-plugin/hooks/register.tsx`
  - `antigravity-plugin/scripts/enhance.py`
  - `antigravity-plugin/sidecars/enhancer-pane/server.mjs`
  - `codex-plugin/scripts/enhance.py`

---

## 4. Hermes Adapter: No Core Patch to Protect

The Hermes adapter needs **no patch to a Hermes checkout**, so `hermes update` cannot break it and there is nothing to re-apply afterwards. The whole contract is public API:

- `register_tool` for `prompt_enhance`;
- `register_auxiliary_task('prompt_enhancement')` for the `auxiliary.prompt_enhancement` route block (no route defaults — the task fails closed until the user configures one);
- `register_rpc` for `spec`, `set_route`, `enhance_route` (`plugin.prompt_enhancer.<name>`);
- `agent.auxiliary_client.call_llm`, whose public `route_info` out-parameter carries back the provider/model that actually served the call, so the desktop's echo check is real.

Endpoints are bring-your-own: `PROMPT_ENHANCER_*` env, then `auxiliary.prompt_enhancement` in `config.yaml`. No default endpoint, no `OPENAI_*`/`GEMINI_*` fallback, no vendor endpoint baked in.

What to actually guard on a change:

1. `python tools/spec_pin.py check` — the pinned spec (`spec/contract.json` + prompts) matches `prompts/PINNED.json` and every other adapter's copy.
2. `uvx pytest tests hermes-plugin/test_prompt_enhancer.py -q` and `node --test tests/desktop-plugin.test.cjs`.
3. Restart Hermes Desktop after changing the Python half (it does not hot-reload); `desktop-plugins/prompt-enhancer/plugin.js` does.

If an upstream Hermes release changes a public signature, adapt `prompt_enhancer.py`; never fork the host.

---

## 5. Versioning & Release Checklist

1. Choose semantic version (`MAJOR.MINOR.PATCH`).
2. Bump version in:
   - `package-manifest.json`
   - `claude-code-plugin/.claude-plugin/plugin.json`
   - `antigravity-plugin/plugin.json`
   - `codex-plugin/.codex-plugin/plugin.json`
   - `hermes-plugin/plugin.yaml` (if Hermes surface changed)
3. Update [`Changelog.md`](Changelog.md), [`README.md`](../README.md), and [`CODEBASE.md`](../CODEBASE.md) as needed.
4. Run all verification commands in [`Testing-and-Verification.md`](Testing-and-Verification.md).
5. Run `python tools/sync_bundle.py --sync` followed by `python tools/sync_bundle.py --check`.
6. Scan the directory (`rg` / `git diff`) to confirm zero credentials, `.env` values, or personal tokens were staged.
