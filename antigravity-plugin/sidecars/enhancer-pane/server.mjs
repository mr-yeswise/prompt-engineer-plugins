/**
 * Antigravity Sidecar Web Server for Prompt Enhancer (`enhancer-pane`).
 *
 * Serves an auxiliary-pane HTML/JS workbench on `127.0.0.1:$ANTIGRAVITY_SIDECAR_WEB_PORT`
 * allowing users to draft prompts, run one-shot `enhance` or `grammar` rewrites via your
 * configured OpenAI-compatible endpoint (bring your own endpoint and model; no defaults)
 * with zero main-agent Gemini quota consumption, revert to the original
 * draft, copy to clipboard, or push directly to the active conversation via `agentapi`.
 *
 * System prompts and per-mode temperature/max_tokens are loaded from the pinned
 * spec/ directory (spec/contract.json + spec/grammar.md + spec/enhance.md).
 *
 * Endpoints:
 *   GET  / or /ui.html  -> Serves the responsive light/dark auxiliary pane UI.
 *   GET  /preload.js    -> Proxies the host's sidecar_sdk preload bridge when available.
 *   GET  /api/status    -> Reports endpoint/model/key readiness (booleans + host only).
 *   POST /api/enhance   -> Invokes the configured chat/completions endpoint (`mode`: 'grammar' | 'enhance').
 *   POST /api/send      -> Sends the rewritten prompt to an Antigravity conversation ID.
 */

import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, URL } from "node:url";

const HOST = "127.0.0.1";
const PORT = Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || 8789);
const TOKEN = (
  process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN ||
  process.env.ANTIGRAVITY_SIDECAR_AUTH_TOKEN ||
  process.env.ANTIGRAVITY_SIDECAR_WEB_TOKEN ||
  ""
).trim();
const DEFAULT_CONV_ID = (process.env.ANTIGRAVITY_CONVERSATION_ID || "").trim();
// Bring your own endpoint: no default model, no default URL. Configured via
// PROMPT_ENHANCER_BASE_URL / PROMPT_ENHANCER_MODEL (auth: PROMPT_ENHANCER_API_KEY
// or GROQ_API_KEY). Prompts and per-mode params come from the pinned spec/ dir.
const SPEC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "spec");
const SPEC_MODE = { grammar: "fix", enhance: "enhance" };
const HERMES_ENV_PATH = join(homedir(), "AppData", "Local", "hermes", ".env");
const MAX_DRAFT = 8000;
const MAX_BODY_BYTES = 1024 * 1024;
const CONV_ID_RE = /^[a-zA-Z0-9_-]{8,}$/;

let SPEC_CACHE = undefined;

function getSpec() {
  if (SPEC_CACHE === undefined) {
    try {
      SPEC_CACHE = JSON.parse(readFileSync(join(SPEC_DIR, "contract.json"), "utf-8"));
    } catch {
      SPEC_CACHE = null;
    }
  }
  return SPEC_CACHE;
}

function modeSpec(spec, mode) {
  const name = SPEC_MODE[mode];
  if (!name || !spec) return null;
  return (spec.modes || []).find((m) => m && m.name === name) || null;
}

function specPrompt(spec, mode) {
  const entry = modeSpec(spec, mode);
  if (!entry || !entry.prompt_file) return null;
  try {
    return readFileSync(join(SPEC_DIR, entry.prompt_file), "utf-8").replace(/\s+$/, "");
  } catch {
    return null;
  }
}

function configuredEndpoint() {
  return {
    base: (process.env.PROMPT_ENHANCER_BASE_URL || "").trim(),
    model: (process.env.PROMPT_ENHANCER_MODEL || "").trim(),
  };
}

function isLocalUrl(url) {
  try {
    const host = (new URL(url).hostname || "").toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

function loadApiKey() {
  for (const name of ["PROMPT_ENHANCER_API_KEY", "GROQ_API_KEY"]) {
    const envKey = (process.env[name] || "").trim();
    if (envKey) return envKey;
  }
  if (!existsSync(HERMES_ENV_PATH)) return "";
  try {
    const lines = readFileSync(HERMES_ENV_PATH, "utf-8").split(/\r?\n/);
    for (const name of ["PROMPT_ENHANCER_API_KEY", "GROQ_API_KEY"]) {
      const prefix = name + "=";
      for (const line of lines) {
        const stripped = line.trim();
        if (!stripped.startsWith(prefix)) continue;
        let val = stripped.slice(prefix.length).trim();
        if (
          val.length >= 2 &&
          val[0] === val[val.length - 1] &&
          (val[0] === '"' || val[0] === "'")
        ) {
          val = val.slice(1, -1);
        }
        if (val.trim()) return val.trim();
      }
    }
  } catch {
    return "";
  }
  return "";
}

function scrub(text, secret) {
  return secret ? String(text ?? "").split(secret).join("[key]") : String(text ?? "");
}

function cleanOutput(text) {
  let cleaned = String(text ?? "").replace(/think[\s\S]*?<\/think>/gi, "").trim();
  cleaned = cleaned.replace(/^<text>\s*([\s\S]*?)\s*<\/text>\s*$/, "$1").trim();
  const m = /^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/.exec(cleaned);
  if (m) cleaned = m[1].trim();
  return cleaned;
}

function readPreloadJs() {
  const candidates = [
    process.env.ANTIGRAVITY_APP_DATA_DIR
      ? join(process.env.ANTIGRAVITY_APP_DATA_DIR, "lib", "node_modules", "sidecar_sdk", "preload.js")
      : "",
    join(homedir(), ".gemini", "antigravity", "lib", "node_modules", "sidecar_sdk", "preload.js"),
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (existsSync(p)) return readFileSync(p, "utf-8");
    } catch {
      // ignore
    }
  }
  return "// Preload bridge stub\n";
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf-8").trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function jsonResponse(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data));
}

function isAuthorized(req, url) {
  if (!TOKEN) return true;
  const headerTok = String(req.headers["x-sidecar-token"] || "").trim();
  const queryTok = String(url.searchParams.get("token") || "").trim();
  return headerTok === TOKEN || queryTok === TOKEN;
}

async function callEnhancer(draft, mode = "grammar", modelOverride = "") {
  const text = String(draft ?? "").trim();
  if (!text) return { status: 400, error: "Draft is empty." };
  if (text.length > MAX_DRAFT) {
    return { status: 400, error: `Draft exceeds ${MAX_DRAFT} characters.` };
  }
  const spec = getSpec();
  const { base: baseEnv, model: modelEnv } = configuredEndpoint();
  const model = String(modelOverride || modelEnv || "").trim();
  if (!baseEnv) {
    return {
      status: 500,
      error:
        "No endpoint configured (bring your own endpoint; there is no default). " +
        "Set PROMPT_ENHANCER_BASE_URL to an OpenAI-compatible base URL " +
        "(e.g. https://api.example.com/v1) in the environment.",
    };
  }
  if (!model) {
    return {
      status: 500,
      error:
        "No model configured (bring your own model; there is no default). " +
        "Set PROMPT_ENHANCER_MODEL to your model id in the environment.",
    };
  }
  if (!spec) {
    return {
      status: 500,
      error: `Pinned spec not found at ${SPEC_DIR} (spec/contract.json).`,
    };
  }
  const entry = modeSpec(spec, mode);
  if (!entry) return { status: 500, error: `Unknown mode: ${String(mode)}` };
  const systemPrompt = specPrompt(spec, mode);
  if (!systemPrompt) {
    return { status: 500, error: `Spec prompt file missing: ${entry.prompt_file}` };
  }
  const timeoutMs = Number(spec.recommended?.timeout_s ?? 30) * 1000;
  const chatUrl = String(spec.request?.endpoint || "{base_url}/chat/completions")
    .replace("{base_url}", baseEnv.replace(/\/+$/, ""));
  const apiKey = loadApiKey();
  if (!apiKey && !isLocalUrl(chatUrl)) {
    return {
      status: 500,
      error:
        "No API key found. Set PROMPT_ENHANCER_API_KEY (or GROQ_API_KEY) in the " +
        "environment or in %LOCALAPPDATA%\\hermes\\.env.",
    };
  }
  const t0 = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = { "Content-Type": "application/json" };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const resp = await fetch(chatUrl, {
      method: "POST",
      headers: {
        ...headers,
        "User-Agent": "antigravity-prompt-enhancer/0.4.0",
      },
      body: JSON.stringify({
        model,
        temperature: entry.temperature ?? 0.2,
        max_tokens: entry.max_tokens ?? 4000,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: `<text>${text}</text>` },
        ],
      }),
      signal: controller.signal,
    });
    const raw = await resp.text();
    if (!resp.ok) {
      let msg = raw;
      try {
        msg = JSON.parse(raw)?.error?.message || msg;
      } catch {
        // non-json error body
      }
      return {
        status: resp.status,
        error: `Provider HTTP ${resp.status}: ${scrub(msg, apiKey).replace(/\s+/g, " ").slice(0, 200)}`,
      };
    }
    const body = JSON.parse(raw);
    const content = body?.choices?.[0]?.message?.content || "";
    const cleaned = cleanOutput(content);
    if (!cleaned) return { status: 502, error: "Provider returned empty output." };
    return {
      status: 200,
      ok: true,
      text: cleaned,
      model: String(body?.model || model),
      elapsedMs: Date.now() - t0,
    };
  } catch (err) {
    return {
      status: 502,
      error: scrub(`Provider request failed: ${err?.message || err}`, apiKey),
    };
  } finally {
    clearTimeout(timer);
  }
}

function sendToConversation(conversationId, message) {
  return new Promise((resolve) => {
    const conv = String(conversationId || DEFAULT_CONV_ID || "").trim();
    if (!conv || !CONV_ID_RE.test(conv)) {
      resolve({ status: 400, error: "Missing or invalid conversationId. Use Copy to paste into chat." });
      return;
    }
    const msg = String(message || "").trim();
    if (!msg) {
      resolve({ status: 400, error: "Message is empty." });
      return;
    }
    const customExe = (process.env.ANTIGRAVITY_AGENTAPI_EXE || "").trim();
    const exe = customExe || "agentapi";
    const isAgentApi = !customExe || basename(customExe).toLowerCase().startsWith("agentapi");
    const args = [...(isAgentApi ? [] : ["agentapi"]), "send-message", conv, msg];
    execFile(exe, args, { encoding: "utf-8", timeout: 15000 }, (err, stdout, stderr) => {
      if (err) {
        resolve({
          status: 502,
          error: `send-message failed (${err.message}). Use Copy instead. ${stderr ? stderr.trim() : ""}`.trim(),
        });
        return;
      }
      resolve({ status: 200, ok: true, output: (stdout || "").trim() });
    });
  });
}

const UI_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Prompt Enhancer</title>
  <script src="/preload.js"></script>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #0f1117;
      --card: #171b24;
      --border: #2a3140;
      --fg: #e6edf3;
      --muted: #93a1b5;
      --primary: #4f8cff;
      --primary-fg: #ffffff;
      --secondary: #222938;
      --ok: #2ea043;
      --err: #f85149;
    }
    @media (prefers-color-scheme: light) {
      :root {
        --bg: #f6f8fa;
        --card: #ffffff;
        --border: #d0d7de;
        --fg: #1f2328;
        --muted: #656d76;
        --primary: #0969da;
        --primary-fg: #ffffff;
        --secondary: #eaeef2;
        --ok: #1a7f37;
        --err: #cf222e;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 14px;
      font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
      font-size: 13px;
      background: var(--bg);
      color: var(--fg);
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-height: 100vh;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .title {
      font-weight: 600;
      font-size: 14px;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .badge {
      font-size: 11px;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--secondary);
      border: 1px solid var(--border);
      color: var(--muted);
    }
    .badge.ok { color: var(--ok); border-color: var(--ok); }
    .badge.err { color: var(--err); border-color: var(--err); }
    textarea {
      width: 100%;
      min-height: 180px;
      flex: 1;
      resize: vertical;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--card);
      color: var(--fg);
      font-family: inherit;
      font-size: 13px;
      line-height: 1.45;
      outline: none;
    }
    textarea:focus { border-color: var(--primary); }
    .row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }
    button {
      font: inherit;
      font-weight: 500;
      padding: 7px 12px;
      border-radius: 7px;
      border: 1px solid var(--border);
      background: var(--secondary);
      color: var(--fg);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    button.primary {
      background: var(--primary);
      color: var(--primary-fg);
      border-color: var(--primary);
    }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    .status {
      font-size: 12px;
      color: var(--muted);
      min-height: 18px;
    }
    .status.err { color: var(--err); }
    .status.ok { color: var(--ok); }
    .orig-box {
      display: none;
      padding: 8px 10px;
      border-radius: 7px;
      border: 1px dashed var(--border);
      background: var(--card);
      font-size: 12px;
      color: var(--muted);
      white-space: pre-wrap;
      word-break: break-word;
    }
    .orig-box.visible { display: block; }
    .hint { font-size: 11px; color: var(--muted); }
  </style>
</head>
<body>
  <div class="header">
    <div class="title">✨ Prompt Enhancer</div>
    <span id="keyBadge" class="badge">Checking Groq…</span>
  </div>

  <textarea id="draft" placeholder="Type or paste your draft prompt here...&#10;&#10;Shortcuts: Ctrl+Enter = Enhance | Alt+G = Fix Grammar"></textarea>

  <div class="row">
    <button id="btnEnhance" class="primary" type="button">✨ Enhance</button>
    <button id="btnGrammar" type="button">Fix Grammar</button>
    <button id="btnRevert" type="button" disabled>↶ Revert</button>
    <button id="btnCopy" type="button">Copy</button>
    <button id="btnSend" type="button">Send to Chat</button>
    <button id="btnClear" type="button">Clear</button>
  </div>

  <div id="status" class="status"></div>
  <div id="origBox" class="orig-box"></div>
  <div class="hint">Uses your configured OpenAI-compatible endpoint (bring your own endpoint and model) — zero Gemini quota consumed.</div>

  <script>
    const params = new URLSearchParams(window.location.search);
    const token = params.get("token") || "";
    const convIdFromQuery = params.get("conversationId") || "";
    const draftEl = document.getElementById("draft");
    const statusEl = document.getElementById("status");
    const keyBadge = document.getElementById("keyBadge");
    const origBox = document.getElementById("origBox");
    const btnEnhance = document.getElementById("btnEnhance");
    const btnGrammar = document.getElementById("btnGrammar");
    const btnRevert = document.getElementById("btnRevert");
    const btnCopy = document.getElementById("btnCopy");
    const btnSend = document.getElementById("btnSend");
    const btnClear = document.getElementById("btnClear");

    let undoText = null;
    let activeConvId = convIdFromQuery;
    let busy = false;

    function apiUrl(path) {
      if (!token) return path;
      return path + (path.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(token);
    }

    function headers() {
      const h = { "Content-Type": "application/json" };
      if (token) h["X-Sidecar-Token"] = token;
      return h;
    }

    function setBusy(v) {
      busy = v;
      btnEnhance.disabled = v;
      btnGrammar.disabled = v;
      btnSend.disabled = v;
    }

    function setStatus(msg, kind = "") {
      statusEl.textContent = msg;
      statusEl.className = "status" + (kind ? " " + kind : "");
    }

    function setUndo(prev) {
      undoText = prev;
      btnRevert.disabled = prev === null;
      if (prev !== null) {
        origBox.textContent = "Original draft (saved for Revert):\\n" + prev;
        origBox.classList.add("visible");
      } else {
        origBox.textContent = "";
        origBox.classList.remove("visible");
      }
    }

    async function loadStatus() {
      try {
        const r = await fetch(apiUrl("/api/status"), { cache: "no-store" });
        const d = await r.json();
        if (!activeConvId && d.conversationId) activeConvId = d.conversationId;
        if (d.baseSet && d.modelSet) {
          keyBadge.textContent = (d.model || "custom") + " • " + (d.keySet ? "Key set" : "No key");
          keyBadge.className = "badge " + (d.keySet ? "ok" : "err");
        } else {
          keyBadge.textContent = "Endpoint/model not configured (set PROMPT_ENHANCER_BASE_URL + PROMPT_ENHANCER_MODEL)";
          keyBadge.className = "badge err";
        }
        if (!activeConvId) {
          btnSend.title = "Open inside an active conversation to send directly, or use Copy.";
        }
      } catch (e) {
        keyBadge.textContent = "Sidecar offline";
        keyBadge.className = "badge err";
      }
    }

    async function runRewrite(mode) {
      if (busy) return;
      const text = draftEl.value;
      if (!text.trim()) {
        setStatus("Enter some text first.", "err");
        return;
      }
      setBusy(true);
      setStatus(mode === "enhance" ? "Enhancing…" : "Fixing grammar…");
      try {
        const r = await fetch(apiUrl("/api/enhance"), {
          method: "POST",
          headers: headers(),
          body: JSON.stringify({ text, mode }),
        });
        const d = await r.json();
        if (!r.ok || !d.ok) {
          setStatus(d.error || "Request failed.", "err");
          return;
        }
        setUndo(text);
        draftEl.value = d.text;
        setStatus("Done (" + d.model + ", " + d.elapsedMs + " ms)", "ok");
      } catch (e) {
        setStatus("Network error: " + e.message, "err");
      } finally {
        setBusy(false);
      }
    }

    btnEnhance.addEventListener("click", () => runRewrite("enhance"));
    btnGrammar.addEventListener("click", () => runRewrite("grammar"));

    btnRevert.addEventListener("click", () => {
      if (undoText === null) return;
      draftEl.value = undoText;
      setUndo(null);
      setStatus("Reverted to original draft.");
    });

    btnCopy.addEventListener("click", async () => {
      const text = draftEl.value;
      if (!text.trim()) return;
      try {
        await navigator.clipboard.writeText(text);
        setStatus("Copied to clipboard.", "ok");
      } catch {
        draftEl.select();
        document.execCommand("copy");
        setStatus("Copied to clipboard.", "ok");
      }
    });

    btnSend.addEventListener("click", async () => {
      const message = draftEl.value.trim();
      if (!message) return;
      setBusy(true);
      setStatus("Sending to conversation…");
      try {
        const r = await fetch(apiUrl("/api/send"), {
          method: "POST",
          headers: headers(),
          body: JSON.stringify({ conversationId: activeConvId, message }),
        });
        const d = await r.json();
        if (!r.ok || !d.ok) {
          setStatus(d.error || "Could not send directly — click Copy and paste into chat.", "err");
          return;
        }
        setStatus("Sent to chat!", "ok");
      } catch (e) {
        setStatus("Send error: " + e.message, "err");
      } finally {
        setBusy(false);
      }
    });

    btnClear.addEventListener("click", () => {
      draftEl.value = "";
      setUndo(null);
      setStatus("");
      draftEl.focus();
    });

    draftEl.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        runRewrite("enhance");
      } else if (e.altKey && (e.key === "g" || e.key === "G")) {
        e.preventDefault();
        runRewrite("grammar");
      }
    });

    loadStatus();
  </script>
</body>
</html>
`;

const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Sidecar-Token");

  const method = (req.method || "GET").toUpperCase();
  if (method === "OPTIONS") {
    res.writeHead(204).end();
    return;
  }

  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
  const path = url.pathname || "/";

  if (method === "GET" && (path === "/" || path === "/ui.html")) {
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(UI_HTML);
    return;
  }

  if (method === "GET" && path === "/preload.js") {
    res.writeHead(200, {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(readPreloadJs());
    return;
  }

  if (method === "GET" && path === "/api/status") {
    const key = loadApiKey();
    const { base, model } = configuredEndpoint();
    jsonResponse(res, 200, {
      ok: true,
      provider: base ? "Custom" : "",
      model,
      baseSet: Boolean(base),
      modelSet: Boolean(model),
      keySet: Boolean(key),
      conversationId: url.searchParams.get("conversationId") || DEFAULT_CONV_ID || null,
    });
    return;
  }

  if (method === "POST" && !isAuthorized(req, url)) {
    jsonResponse(res, 401, { ok: false, error: "Unauthorized" });
    return;
  }

  if (method === "POST" && path === "/api/enhance") {
    try {
      const body = await readJsonBody(req);
      const result = await callEnhancer(body?.text, body?.mode, body?.model);
      jsonResponse(res, result.status, result);
    } catch (err) {
      jsonResponse(res, 400, { ok: false, error: err?.message || "Bad request" });
    }
    return;
  }

  if (method === "POST" && path === "/api/send") {
    try {
      const body = await readJsonBody(req);
      const result = await sendToConversation(body?.conversationId, body?.message);
      jsonResponse(res, result.status, result);
    } catch (err) {
      jsonResponse(res, 400, { ok: false, error: err?.message || "Bad request" });
    }
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Not Found");
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    server.close(() => process.exit(0));
    server.closeAllConnections?.();
    setTimeout(() => process.exit(0), 500).unref();
  });
}

server.listen(PORT, HOST, () => {
  console.error(`Prompt Enhancer sidecar listening on http://${HOST}:${PORT}`);
});
