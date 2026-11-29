# Contributing

Thanks for helping. This repo holds four adapters (Hermes, Claude Code, Antigravity, Codex) that share one prompt spec.

## Ground rules

- **The prompt spec is pinned, not edited here.** `prompts/` and every `*/spec/` folder are byte-for-byte copies of the spec that lives in [mr-yeswise/grammar-fixer](https://github.com/mr-yeswise/grammar-fixer) (`prompts/`). Change the spec there first, then re-pin:
  ```
  python tools/spec_pin.py pin --upstream <path-to-grammar-fixer-checkout> --ref <commit>
  ```
  `pin` also regenerates `claude-code-plugin/tests/spec-fixtures.ts`. CI (`spec-drift`) runs `python tools/spec_pin.py check` and fails on any drift.
- **Bring your own endpoint.** No adapter may ship a default endpoint, model or vendor. Vendors appear only as named presets or examples, and a missing setting must fail closed with a message naming the key to set.
- **Hermes adapter: public plugin APIs only.** No patches to Hermes core.

## Before you open a PR

Run what applies to the adapters you touched:

```
uvx pytest tests hermes-plugin/test_prompt_enhancer.py -q
node --check hermes-plugin/desktop/plugin.js
node --test tests/desktop-plugin.test.cjs
python tools/spec_pin.py check
```

For the Claude Code plugin, run its suite from `claude-code-plugin/` with `claude plugin test .` and `node --test cli/setup.test.mjs`.

## Pull requests

- One topic per PR, with a short description of what changed and how you verified it (paste the test summary lines).
- Update the README or wiki page your change affects, and add an entry to `wiki/Changelog.md`.
- Never commit keys, `.env` files or personal paths.
