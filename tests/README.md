# Prompt Enhancer tests

These offline tests cover the Python Hermes plugin and the desktop ESM plugin. Run the commands from the repository root (`.`).

## Python suite

```bash
uvx pytest tests hermes-plugin/test_prompt_enhancer.py -q
```

`tests/conftest.py` puts `hermes-plugin/` on `sys.path`, so both files import the same `prompt_enhancer` module. The plugin is stdlib-only, so any pytest works; `uvx pytest` needs no venv.

Coverage includes the pinned spec (`spec/contract.json` + `grammar.md`/`enhance.md`: modes, temperatures 0.1/0.25, `max_tokens`, `preserve_tokens`, `output_cleanup`, `drift_check`, `spec_version`), endpoint resolution (`PROMPT_ENHANCER_*` → `auxiliary.prompt_enhancement`, no `OPENAI_*`/`GEMINI_*` fallback), URL/loopback/key validation, the single enhance path (`run_enhancement`), the process-scoped route table, the `set_route`/`enhance_route`/`spec` RPC handlers, and the tool registration.

Every model call is injected (`llm=` / a patched `plugin.call_llm`): no test opens a socket, reads a credential, or needs a live endpoint.

## Desktop JavaScript suite

```bash
node --check hermes-plugin/desktop/plugin.js
node --test tests/desktop-plugin.test.cjs
```

The syntax check is a separate gate for the ESM source. The `node:test` suite evaluates the real source in a `vm` context with stubs for the imported SDK/React bindings (`tests/helpers/load_plugin.cjs`), and a stub gateway that answers `plugin.prompt_enhancer.spec`, `set_route`, `enhance_route` and `llm.oneshot`.

It covers the fixed model list, catalog normalization, the absence of hard-coded prompt text, `llm.oneshot` + `task` when no route is picked (spec prompt/temperature/max_tokens, `<text>` user wrapper, chip constraint), `enhance_route` when a route is picked (including the echo check that makes a substituted route an error), `set_route` on route selection, `spec_version` mismatch, and an unavailable backend.

## Deliberate limits

No test makes a live LLM, Hermes gateway, or model-catalog request. The desktop suite does not mount React components in Electron or exercise live catalog/UI behavior. The separate WPF app under `system-wide-app/` is out of scope.
