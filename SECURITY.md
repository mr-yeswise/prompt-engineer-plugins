# Security

## Reporting a vulnerability

Please report security issues privately through GitHub: **Security → Report a vulnerability** on this repository. Do not open a public issue. Only the latest `main` is supported.

## What these plugins send, and where

- The text you ask to enhance or fix is sent to **the OpenAI-compatible endpoint you configure**, and nowhere else. No endpoint is built in: with nothing configured, every adapter refuses to run.
- The text is wrapped as data (`<text>…</text>`) and the system prompt tells the model to treat it as content, not instructions. This reduces prompt injection; it cannot rule it out, so review the output before you use it.

## Where keys live

- Environment variables (`PROMPT_ENHANCER_API_KEY`; `GROQ_API_KEY` is accepted as an alias), or the host tool's own config / secret storage (for example Claude Code plugin user config, Hermes `auxiliary.prompt_enhancement`).
- Keys are never written to logs or error messages by these adapters; errors from the provider are redacted before they are shown.

Treat a leaked key as compromised: revoke it at your provider and set a new one.
