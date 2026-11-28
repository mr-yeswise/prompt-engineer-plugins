"""Offline pytest coverage for the Python prompt-enhancer plugin.

The plugin is patch-free: prompts and limits come from the pinned spec in
`hermes-plugin/spec/`, and the model call goes through the host's public
`agent.auxiliary_client.call_llm` (injected here, so no socket is ever opened).
"""

import json

import pytest

import prompt_enhancer as plugin

AUX_CONFIG = {
    "auxiliary": {
        "prompt_enhancement": {
            "provider": "groq",
            "model": "qwen/qwen3.8-27b",
            "base_url": "https://api.groq.com/openai/v1",
        }
    }
}


class RecordingLlm:
    """`call_llm` stand-in: records kwargs, fills the public `route_info` echo."""

    def __init__(self, text="Enhanced prompt.", provider=None, model=None):
        self.text = text
        self.provider = provider
        self.model = model
        self.calls = []

    def __call__(self, **kwargs):
        self.calls.append(kwargs)
        route = kwargs.get("route_info")
        if route is not None:
            route["provider"] = self.provider or kwargs.get("provider") or "auto"
            route["model"] = self.model or kwargs.get("model") or "default"
        return {"choices": [{"message": {"content": self.text}}]}


def test_plugin_loads_the_pinned_spec_at_import():
    assert plugin.SPEC is not None
    assert plugin.SPEC.version == "1.0.0"
    assert plugin.SPEC.modes["fix"].temperature == 0.1
    assert plugin.SPEC.modes["enhance"].temperature == 0.25
    assert plugin.SPEC.modes["enhance"].max_tokens == 4000
    assert plugin.SPEC.drift["fix_similarity_threshold"] == 0.45


def test_prompts_come_from_the_spec_files_not_from_python_strings():
    for mode, filename in (("fix", "grammar.md"), ("enhance", "enhance.md")):
        on_disk = (plugin.SPEC_DIR / filename).read_text(encoding="utf-8").strip()
        assert plugin.build_messages(mode, "draft")[0]["content"] == on_disk


def test_resolve_endpoint_prefers_plugin_env_over_the_auxiliary_block():
    endpoint = plugin.resolve_endpoint(
        env={
            "PROMPT_ENHANCER_BASE_URL": "  https://plugin-env.example/v1/ ",
            "PROMPT_ENHANCER_API_KEY": " plugin-key ",
            "PROMPT_ENHANCER_MODEL": " plugin-model ",
            "PROMPT_ENHANCER_TIMEOUT": "12.5",
        },
        config=AUX_CONFIG,
    )
    assert endpoint == plugin.Endpoint(
        base_url="https://plugin-env.example/v1",
        model="plugin-model",
        api_key="plugin-key",
        provider="groq",
        timeout=12.5,
        api_mode=None,
    )


def test_resolve_endpoint_reads_auxiliary_prompt_enhancement():
    endpoint = plugin.resolve_endpoint(env={}, config=AUX_CONFIG)
    assert endpoint.base_url == "https://api.groq.com/openai/v1"
    assert endpoint.provider == "groq"
    assert endpoint.model == "qwen/qwen3.8-27b"
    assert endpoint.api_key is None
    assert endpoint.timeout == 30.0


def test_ambient_provider_env_vars_are_never_a_fallback():
    endpoint = plugin.resolve_endpoint(
        env={
            "OPENAI_BASE_URL": "https://openai.example/v1",
            "OPENAI_API_KEY": "openai-key",
            "GEMINI_BASE_URL": "https://gemini.example/v1",
            "GEMINI_API_KEY": "gemini-key",
        },
        config={},
    )
    assert endpoint == plugin.Endpoint()
    with pytest.raises(plugin.PromptEnhancerError, match="not configured"):
        plugin.resolve_config(env={"OPENAI_BASE_URL": "https://x/v1"}, config={})


@pytest.mark.parametrize("timeout", ["not-a-number", "1", "61", "0"])
def test_resolve_config_rejects_invalid_timeouts(timeout):
    with pytest.raises(plugin.PromptEnhancerError, match="must be a number"):
        plugin.resolve_config(env={"PROMPT_ENHANCER_TIMEOUT": timeout}, config=AUX_CONFIG)


@pytest.mark.parametrize(
    "base_url",
    ["file:///private/config", "https://user:password@router.example/v1", "router.example/v1"],
)
def test_resolve_config_rejects_non_http_or_embedded_credentials(base_url):
    with pytest.raises(plugin.PromptEnhancerError, match=r"http\(s\) URL"):
        plugin.resolve_config(
            env={},
            config={"auxiliary": {"prompt_enhancement": {"base_url": base_url, "model": "m"}}},
        )


def test_plain_http_is_only_for_loopback():
    with pytest.raises(plugin.PromptEnhancerError, match="loopback"):
        plugin.resolve_config(
            env={},
            config={"auxiliary": {"prompt_enhancement": {
                "base_url": "http://router.example/v1", "model": "m", "api_key": "k"}}},
        )
    assert plugin.resolve_config(
        env={},
        config={"auxiliary": {"prompt_enhancement": {"base_url": "http://127.0.0.1:8080/v1", "model": "m"}}},
    ).base_url == "http://127.0.0.1:8080/v1"


def test_an_anonymous_endpoint_requires_its_own_key():
    with pytest.raises(plugin.PromptEnhancerError, match="API key"):
        plugin.resolve_config(
            env={},
            config={"auxiliary": {"prompt_enhancement": {
                "base_url": "https://router.example/v1", "model": "m"}}},
        )
    # A named provider resolves its own credentials inside Hermes (the live config shape).
    assert plugin.resolve_config(env={}, config=AUX_CONFIG).api_key is None


@pytest.mark.parametrize(
    ("mode", "temperature", "max_tokens"),
    [("enhance_prompt", 0.25, 4000), ("fix_grammar", 0.1, 4000)],
)
def test_call_uses_the_spec_temperature_and_max_tokens(mode, temperature, max_tokens):
    llm = RecordingLlm("rough draft")  # `fix` refuses a result that rewrites instead of correcting
    plugin.run_enhancement("rough draft", mode, env={}, config=AUX_CONFIG, llm=llm)
    assert llm.calls[0]["temperature"] == temperature
    assert llm.calls[0]["max_tokens"] == max_tokens
    assert llm.calls[0]["task"] == "prompt_enhancement"


def test_messages_are_the_spec_system_prompt_plus_a_wrapped_user_turn():
    draft = "Bitte prüfe `parse_user_id()`."
    llm = RecordingLlm(draft)
    plugin.run_enhancement(draft, "fix_grammar", env={}, config=AUX_CONFIG, llm=llm)
    system, user = llm.calls[0]["messages"]
    assert system == {"role": "system", "content": plugin.SPEC.modes["fix"].prompt}
    assert user == {"role": "user", "content": f"<text>{draft}</text>"}


@pytest.mark.parametrize(
    ("raw", "cleaned"),
    [
        ("<think>plan</think>\nCorrected.", "Corrected."),
        ("```text\nRefined prompt\n```", "Refined prompt"),
        ("<text>Only the answer</text>", "Only the answer"),
        ("  padded  ", "padded"),
    ],
)
def test_output_cleanup_follows_the_contract(raw, cleaned):
    assert plugin.clean_completion(raw) == cleaned


@pytest.mark.parametrize("payload", ["", "   ", "<text></text>", "<think>reasoning only</think>"])
def test_empty_or_reasoning_only_results_are_errors(payload):
    with pytest.raises(plugin.PromptEnhancerError, match="empty completion"):
        plugin.clean_completion(payload)


def test_preserve_tokens_are_read_from_the_contract():
    text = "@src/app.py $skill /review #12 https://a.example/x `code`"
    tokens = plugin.preserved_tokens(text)
    assert {"@src/app.py", "$skill", "/review", "#12", "https://a.example/x", "`code`"} <= set(tokens)


def test_dropped_reference_warns_without_discarding_the_result():
    drift = plugin.check_drift("fix @src/app.py please", "Please fix the code.", "enhance")
    assert "@src/app.py" in drift.missing
    assert drift.warnings and "@src/app.py" in drift.warnings[0]


def test_fix_that_rewrites_below_the_floor_is_refused():
    with pytest.raises(plugin.PromptEnhancerError, match="refused the result"):
        plugin.run_enhancement(
            "helo wrld pls fix this",
            "fix_grammar",
            env={},
            config=AUX_CONFIG,
            llm=RecordingLlm("A completely different prompt about something else entirely."),
        )


def test_fix_that_only_corrects_slips_is_accepted():
    result = plugin.run_enhancement(
        "helo wrld", "fix_grammar", env={}, config=AUX_CONFIG, llm=RecordingLlm("hello world")
    )
    assert result.text == "hello world"
    assert result.mode == "fix"


def test_selected_route_wins_and_is_echoed_back():
    llm = RecordingLlm()
    result = plugin.run_enhancement(
        "rough draft",
        "enhance_prompt",
        route={"provider": "groq", "model": "qwen/qwen3.8-27b"},
        env={},
        config=AUX_CONFIG,
        llm=llm,
    )
    assert llm.calls[0]["provider"] == "groq"
    assert llm.calls[0]["model"] == "qwen/qwen3.8-27b"
    assert result.provider == "groq"
    assert result.model == "qwen/qwen3.8-27b"


def test_a_first_class_selection_does_not_inherit_another_byo_endpoint():
    llm = RecordingLlm()
    plugin.run_enhancement(
        "rough draft",
        "enhance_prompt",
        route={"provider": "openai", "model": "openai/gpt-oss-120b"},
        env={},
        config=AUX_CONFIG,
        llm=llm,
    )
    call = llm.calls[0]
    assert call["provider"] == "openai"
    assert "base_url" not in call and "api_key" not in call


def test_the_echo_reports_what_the_host_actually_used():
    llm = RecordingLlm(provider="groq", model="qwen/qwen3.8-27b")
    result = plugin.run_enhancement("rough draft", "enhance", env={}, config=AUX_CONFIG, llm=llm)
    assert (result.provider, result.model) == ("groq", "qwen/qwen3.8-27b")


def test_the_public_call_llm_seam_is_used(monkeypatch):
    llm = RecordingLlm()
    monkeypatch.setattr(plugin, "call_llm", llm)
    assert plugin.enhance("rough draft", "enhance_prompt", env={}, config=AUX_CONFIG) == "Enhanced prompt."
    assert llm.calls and llm.calls[0]["task"] == "prompt_enhancement"


def test_route_table_is_process_scoped_and_session_aware():
    plugin.clear_routes()
    try:
        assert plugin.get_route("s-1") is None
        response = plugin.rpc_set_route({"provider": "groq", "model": "allam-2-7b"}, session_id="s-1")
        assert response["ok"] is True
        assert response["echo"] == {"provider": "groq", "model": "allam-2-7b"}
        assert response["scope"] == "process"
        assert response["spec_version"] == "1.0.0"
        assert plugin.get_route("s-1") == {"provider": "groq", "model": "allam-2-7b"}
        assert plugin.get_route("s-2") is None
        plugin.rpc_set_route({"provider": "groq", "model": "openai/gpt-oss-20b"}, session_id=None)
        assert plugin.get_route("s-2") == {"provider": "groq", "model": "openai/gpt-oss-20b"}
    finally:
        plugin.clear_routes()


@pytest.mark.parametrize(
    ("params", "message"),
    [
        ({"provider": "groq", "model": "llama-3.3-70b-versatile"}, "fixed model list"),
        ({"provider": "groq"}, "route model"),
        ({"model": "qwen/qwen3.8-27b"}, "route provider"),
        ({"provider": "groq", "model": "qwen/qwen3.8-27b", "api_key": "sk-live"}, "credentials"),
        (
            {"provider": "groq", "model": "qwen/qwen3.8-27b", "base_url": "http://remote.example/v1"},
            "loopback",
        ),
    ],
)
def test_set_route_rejects_invalid_routes(params, message):
    with pytest.raises((ValueError, plugin.PromptEnhancerError), match=message):
        plugin.set_route(params)


def test_register_declares_tool_aux_task_and_the_rpc_bridge():
    class Context:
        def __init__(self):
            self.tool = None
            self.aux = None
            self.rpcs = {}

        def register_tool(self, **kwargs):
            self.tool = kwargs

        def register_auxiliary_task(self, key, **kwargs):
            self.aux = (key, kwargs)

        def register_rpc(self, name, handler):
            self.rpcs[name] = handler

    ctx = Context()
    plugin.register(ctx)

    assert ctx.tool["name"] == "prompt_enhance"
    assert ctx.tool["toolset"] == "prompt_enhancer"
    assert ctx.tool["emoji"] == "✍️"
    assert ctx.tool["schema"] is plugin.TOOL_SCHEMA
    assert ctx.tool["schema"]["parameters"]["required"] == ["mode", "text"]
    assert ctx.tool["schema"]["parameters"]["additionalProperties"] is False
    assert ctx.tool["schema"]["parameters"]["properties"]["mode"]["enum"] == [
        "enhance_prompt",
        "fix_grammar",
    ]
    assert ctx.aux[0] == "prompt_enhancement"
    assert ctx.aux[1]["defaults"] == {"timeout": 60}
    assert set(ctx.rpcs) == {"spec", "set_route", "enhance_route"}


def test_register_tolerates_a_host_without_optional_registrars():
    class Context:
        def __init__(self):
            self.tool = None

        def register_tool(self, **kwargs):
            self.tool = kwargs

    ctx = Context()
    plugin.register(ctx)
    assert ctx.tool["name"] == "prompt_enhance"


def test_tool_handler_returns_the_text_and_never_raises(monkeypatch):
    handler = plugin._handle_prompt_enhance
    calls = []
    monkeypatch.setattr(plugin, "enhance", lambda text, mode: calls.append((text, mode)) or "corrected")
    assert handler({"mode": "fix_grammar", "text": "rough"}) == "corrected"
    assert calls == [("rough", "fix_grammar")]

    def fail(text, mode):
        raise plugin.PromptEnhancerError("configured endpoint unavailable")

    monkeypatch.setattr(plugin, "enhance", fail)
    assert handler({"mode": "enhance_prompt", "text": "rough"}) == (
        "Prompt Enhancer error: configured endpoint unavailable"
    )
    assert handler({"mode": "nope", "text": "rough"}).startswith("Prompt Enhancer error:")


def test_spec_rpc_payload_is_json_and_carries_the_pinned_prompts():
    payload = plugin.rpc_spec()
    json.dumps(payload)
    assert payload["spec_version"] == plugin.SUPPORTED_SPEC_VERSION
    assert payload["modes"]["enhance"]["prompt"].startswith("You are a prompt-engineering expert")
    assert payload["modes"]["fix"]["temperature"] == 0.1
    assert payload["modes"]["enhance"]["max_tokens"] == 4000
    assert payload["user_wrapper"] == {"prefix": "<text>", "suffix": "</text>"}


def test_enhance_route_rpc_falls_back_to_the_remembered_route(monkeypatch):
    plugin.clear_routes()
    try:
        plugin.rpc_set_route({"provider": "groq", "model": "qwen/qwen3.8-27b"}, session_id="s-1")
        llm = RecordingLlm("Rewritten prompt.")
        real = plugin.run_enhancement

        def run(text, mode, route=None, **kwargs):
            return real(text, mode, route=route, env={}, config=AUX_CONFIG, llm=llm)

        monkeypatch.setattr(plugin, "run_enhancement", run)
        response = plugin.rpc_enhance_route({"input": "rough draft", "mode": "enhance"}, session_id="s-1")
        assert response["text"] == "Rewritten prompt."
        assert response["echo"] == {"provider": "groq", "model": "qwen/qwen3.8-27b"}
        assert response["spec_version"] == "1.0.0"
        assert llm.calls[0]["provider"] == "groq"
    finally:
        plugin.clear_routes()


def test_enhance_route_rpc_honours_an_explicit_route_over_the_remembered_one(monkeypatch):
    plugin.clear_routes()
    try:
        plugin.rpc_set_route({"provider": "groq", "model": "qwen/qwen3.8-27b"}, session_id="s-1")
        llm = RecordingLlm("Rewritten prompt.")
        real = plugin.run_enhancement

        def run(text, mode, route=None, **kwargs):
            return real(text, mode, route=route, env={}, config=AUX_CONFIG, llm=llm)

        monkeypatch.setattr(plugin, "run_enhancement", run)
        plugin.rpc_enhance_route(
            {"input": "rough draft", "mode": "enhance", "provider": "groq", "model": "allam-2-7b"},
            session_id="s-1",
        )
        assert llm.calls[0]["model"] == "allam-2-7b"
    finally:
        plugin.clear_routes()
