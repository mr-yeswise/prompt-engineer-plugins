"""Offline unit tests for prompt_enhancer (pinned spec + public host LLM, no network).

Every model call is injected (`llm=` / a patched `plugin.run_enhancement`), so this suite never
opens a socket and needs no credentials.
"""

import json
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import prompt_enhancer as plugin

SPEC_DIR = Path(plugin.__file__).resolve().parent / "spec"
EXTERNAL_CONFIG = {
    "auxiliary": {
        "prompt_enhancement": {
            "provider": "groq",
            "model": "qwen/qwen3.8-27b",
            "base_url": "https://api.groq.com/openai/v1",
        }
    }
}


def fake_llm(text="Done."):
    """A `call_llm` stand-in that records its kwargs and echoes the route it was given."""

    calls = []

    def caller(**kwargs):
        calls.append(kwargs)
        route = kwargs.get("route_info")
        if route is not None:
            route["provider"] = kwargs.get("provider") or "auto"
            route["model"] = kwargs.get("model") or "default"
        return {"choices": [{"message": {"content": text}}]}

    caller.calls = calls
    return caller


class SpecTests(unittest.TestCase):
    def test_modes_and_limits_come_from_the_pinned_contract(self):
        spec = plugin.SPEC
        self.assertIsNotNone(spec)
        self.assertEqual(spec.version, "1.0.0")
        self.assertEqual(set(spec.modes), {"fix", "enhance"})
        self.assertEqual(spec.modes["fix"].temperature, 0.1)
        self.assertEqual(spec.modes["enhance"].temperature, 0.25)
        self.assertEqual(spec.modes["fix"].max_tokens, 4000)
        self.assertEqual(spec.modes["enhance"].max_tokens, 4000)
        self.assertEqual(spec.modes["fix"].prompt_file, "grammar.md")
        self.assertEqual(spec.modes["enhance"].prompt_file, "enhance.md")
        self.assertEqual(
            [step["op"] for step in spec.output_cleanup],
            ["strip_regex", "strip_outer_fence", "strip_text_tags", "trim"],
        )
        self.assertEqual(spec.drift["fix_similarity_threshold"], 0.45)
        self.assertEqual(spec.drift["fix_below_threshold_action"], "refuse")
        self.assertEqual(spec.drift["missing_ref_action"], "warn")

    def test_prompt_text_is_the_file_on_disk_not_an_inline_string(self):
        for name, filename in (("fix", "grammar.md"), ("enhance", "enhance.md")):
            with self.subTest(mode=name):
                on_disk = (SPEC_DIR / filename).read_text(encoding="utf-8").strip()
                self.assertEqual(plugin.SPEC.modes[name].prompt, on_disk)
                messages = plugin.build_messages(name, "rough notes")
                self.assertEqual(messages[0], {"role": "system", "content": on_disk})

    def test_user_message_is_wrapped_as_the_contract_declares(self):
        self.assertEqual(plugin.SPEC.user_prefix, "<text>")
        self.assertEqual(plugin.SPEC.user_suffix, "</text>")
        messages = plugin.build_messages("fix_grammar", "Hallo Welt")
        self.assertEqual(messages[1], {"role": "user", "content": "<text>Hallo Welt</text>"})

    def test_modes_are_distinct_and_pass_text_through_verbatim(self):
        samples = [
            "Bitte ändere `src/Core/LlmEnhancerClient.cs`; keep FooBar unchanged.",
            "Fix the bug in C:\\\\work\\\\app.py; keep parse_payload() and HTTP 429.",
            "أصلح الملف `src/main.py` ولا تغيّر الدالة parse_user_id().",
        ]
        for text in samples:
            for mode in ("enhance_prompt", "fix_grammar"):
                with self.subTest(language=text[:12], mode=mode):
                    system, user = plugin.build_messages(mode, text)
                    self.assertEqual(user["content"], f"<text>{text}</text>")
                    self.assertIn("language", system["content"].lower())
                    self.assertIn("reference", system["content"].lower())
        enhance = plugin.build_messages("enhance_prompt", "rough notes")[0]["content"]
        grammar = plugin.build_messages("fix_grammar", "rough notes")[0]["content"]
        self.assertNotEqual(enhance, grammar)
        self.assertIn("prompt-engineering expert", enhance)
        self.assertIn("Fix grammar, spelling, punctuation", grammar)

    def test_rejects_unknown_mode_and_blank_input(self):
        with self.assertRaises(ValueError):
            plugin.build_messages("other", "text")
        with self.assertRaises(ValueError):
            plugin.build_messages("fix_grammar", "  ")

    def test_spec_version_mismatch_fails_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            copy = Path(tmp) / "spec"
            shutil.copytree(SPEC_DIR, copy)
            contract = json.loads((copy / "contract.json").read_text(encoding="utf-8"))
            contract["spec_version"] = "2.0.0"
            (copy / "contract.json").write_text(json.dumps(contract), encoding="utf-8")
            with self.assertRaisesRegex(plugin.SpecError, "not supported"):
                plugin.load_spec(copy)

    def test_missing_prompt_file_fails_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            copy = Path(tmp) / "spec"
            shutil.copytree(SPEC_DIR, copy)
            (copy / "grammar.md").unlink()
            with self.assertRaisesRegex(plugin.SpecError, "incomplete"):
                plugin.load_spec(copy)

    def test_spec_payload_is_json_encodable_and_carries_the_prompts(self):
        payload = plugin.spec_payload()
        json.dumps(payload)
        self.assertEqual(payload["spec_version"], "1.0.0")
        self.assertEqual(payload["modes"]["enhance"]["temperature"], 0.25)
        self.assertEqual(payload["modes"]["fix"]["max_tokens"], 4000)
        self.assertTrue(payload["modes"]["fix"]["prompt"].startswith("Fix grammar"))


class ConfigTests(unittest.TestCase):
    def test_missing_config_fails_before_network(self):
        caller = fake_llm()
        with patch.dict("os.environ", {}, clear=True):
            with self.assertRaisesRegex(plugin.PromptEnhancerError, "not configured"):
                plugin.run_enhancement("Hallo", "fix_grammar", env={}, config={}, llm=caller)
        self.assertEqual(caller.calls, [])

    def test_ambient_provider_environment_is_not_a_fallback(self):
        env = {
            "OPENAI_BASE_URL": "https://openai.example/v1",
            "OPENAI_API_KEY": "openai-key",
            "GEMINI_BASE_URL": "https://gemini.example/v1",
            "GEMINI_API_KEY": "gemini-key",
            "PROMPT_ENHANCER_MODEL": "some-model",
        }
        with self.assertRaisesRegex(plugin.PromptEnhancerError, "not configured"):
            plugin.resolve_config(env=env, config={})
        endpoint = plugin.resolve_endpoint(env=env, config={})
        self.assertIsNone(endpoint.base_url)
        self.assertIsNone(endpoint.api_key)

    def test_plugin_env_beats_the_auxiliary_config(self):
        resolved = plugin.resolve_config(
            env={
                "PROMPT_ENHANCER_BASE_URL": "  https://plugin-env.example/v1/ ",
                "PROMPT_ENHANCER_API_KEY": " plugin-key ",
                "PROMPT_ENHANCER_MODEL": " plugin-model ",
                "PROMPT_ENHANCER_TIMEOUT": "12.5",
            },
            config=EXTERNAL_CONFIG,
        )
        self.assertEqual(
            resolved,
            plugin.LLMConfig(
                base_url="https://plugin-env.example/v1",
                model="plugin-model",
                api_key="plugin-key",
                timeout=12.5,
                provider="groq",
            ),
        )

    def test_auxiliary_prompt_enhancement_block_is_the_config_source(self):
        resolved = plugin.resolve_config(env={}, config=EXTERNAL_CONFIG)
        self.assertEqual(resolved.base_url, "https://api.groq.com/openai/v1")
        self.assertEqual(resolved.model, "qwen/qwen3.8-27b")
        self.assertEqual(resolved.provider, "groq")
        self.assertIsNone(resolved.api_key)  # the provider resolves its own credentials
        self.assertEqual(resolved.timeout, 30.0)

    def test_legacy_top_level_model_block_is_ignored(self):
        with self.assertRaisesRegex(plugin.PromptEnhancerError, "not configured"):
            plugin.resolve_config(
                env={},
                config={"model": {"base_url": "https://hermes.example/v1", "default": "hermes-model"}},
            )

    def test_invalid_url_fails_before_network(self):
        caller = fake_llm()
        for base_url in ("file:///etc/passwd", "https://user:password@router.example/v1", "not-a-url"):
            with self.subTest(base_url=base_url):
                with self.assertRaisesRegex(plugin.PromptEnhancerError, r"http\(s\) URL"):
                    plugin.run_enhancement(
                        "Hallo", "fix_grammar",
                        env={},
                        config={"auxiliary": {"prompt_enhancement": {
                            "base_url": base_url, "model": "m", "api_key": "k"}}},
                        llm=caller,
                    )
        self.assertEqual(caller.calls, [])

    def test_plain_http_is_allowed_only_for_loopback(self):
        with self.assertRaisesRegex(plugin.PromptEnhancerError, "loopback"):
            plugin.resolve_config(
                env={},
                config={"auxiliary": {"prompt_enhancement": {
                    "base_url": "http://router.example/v1", "model": "m"}}},
            )
        resolved = plugin.resolve_config(
            env={},
            config={"auxiliary": {"prompt_enhancement": {
                "base_url": "http://localhost:8000/v1/", "model": "m"}}},
        )
        self.assertEqual(resolved.base_url, "http://localhost:8000/v1")
        self.assertIsNone(resolved.api_key)

    def test_anonymous_endpoint_needs_its_own_key(self):
        with self.assertRaisesRegex(plugin.PromptEnhancerError, "API key"):
            plugin.resolve_config(
                env={},
                config={"auxiliary": {"prompt_enhancement": {
                    "base_url": "https://router.example/v1", "model": "m"}}},
            )
        resolved = plugin.resolve_config(
            env={},
            config={"auxiliary": {"prompt_enhancement": {
                "base_url": "https://router.example/v1", "model": "m", "api_key": "k"}}},
        )
        self.assertEqual(resolved.api_key, "k")

    def test_timeout_must_be_a_number_in_range(self):
        for value in ("not-a-number", "1", "61", "0"):
            with self.subTest(timeout=value):
                with self.assertRaisesRegex(plugin.PromptEnhancerError, "must be a number"):
                    plugin.resolve_config(
                        env={"PROMPT_ENHANCER_TIMEOUT": value},
                        config=EXTERNAL_CONFIG,
                    )


class CleanupTests(unittest.TestCase):
    def test_output_cleanup_follows_the_contract_order(self):
        self.assertEqual(
            plugin.clean_completion("<think>plan</think>\n<text>Corrected text</text>\n"),
            "Corrected text",
        )
        self.assertEqual(
            plugin.clean_completion("```markdown\nRefined prompt\n```"),
            "Refined prompt",
        )
        self.assertEqual(plugin.clean_completion("  plain  "), "plain")

    def test_empty_completion_is_an_error(self):
        for payload in ("   ", "<text></text>", "<think>only reasoning</think>"):
            with self.subTest(payload=payload):
                with self.assertRaisesRegex(plugin.PromptEnhancerError, "empty completion"):
                    plugin.clean_completion(payload)

    def test_overlong_draft_is_refused_before_any_call(self):
        caller = fake_llm()
        with self.assertRaisesRegex(plugin.PromptEnhancerError, "too long"):
            plugin.run_enhancement("x" * 8001, "enhance", env={}, config=EXTERNAL_CONFIG, llm=caller)
        self.assertEqual(caller.calls, [])


class DriftTests(unittest.TestCase):
    def test_preserved_tokens_covers_every_reference_kind(self):
        text = "see @src/app.py, $skill-name, /review, #42, https://a.b/c and `x=1`"
        tokens = plugin.preserved_tokens(text)
        for expected in ("@src/app.py", "$skill-name", "/review", "#42", "https://a.b/c", "`x=1`"):
            self.assertIn(expected, tokens)

    def test_dropped_reference_warns_but_keeps_the_text(self):
        result = plugin.check_drift(
            "please @src/app.py fix the bug",
            "Please fix the bug in the code.",
            "enhance",
        )
        self.assertIn("@src/app.py", result.missing)
        self.assertTrue(result.warnings)
        self.assertIn("@src/app.py", result.warnings[0])

    def test_fix_below_the_similarity_floor_is_refused(self):
        with self.assertRaisesRegex(plugin.PromptEnhancerError, "refused the result"):
            plugin.check_drift(
                "helo wrld this is a draft with some words",
                "A completely rewritten prompt that keeps almost nothing of the original.",
                "fix",
            )

    def test_fix_above_the_floor_is_accepted(self):
        result = plugin.check_drift("helo wrld", "hello world", "fix_grammar")
        self.assertGreater(result.similarity, 0.45)
        self.assertEqual(result.warnings, ())

    def test_refused_result_never_reaches_the_caller(self):
        caller = fake_llm("A totally different prompt with no resemblance to the draft at all.")
        with self.assertRaisesRegex(plugin.PromptEnhancerError, "refused"):
            plugin.run_enhancement(
                "helo wrld pls fix", "fix_grammar", env={}, config=EXTERNAL_CONFIG, llm=caller
            )


class RouteTests(unittest.TestCase):
    def setUp(self):
        plugin.clear_routes()
        self.addCleanup(plugin.clear_routes)

    def test_set_route_echoes_and_stores_per_session(self):
        response = plugin.set_route(
            {"provider": "groq", "model": "qwen/qwen3.8-27b"}, session_id="s-1"
        )
        self.assertTrue(response["ok"])
        self.assertEqual(response["echo"], {"provider": "groq", "model": "qwen/qwen3.8-27b"})
        self.assertEqual(response["spec_version"], "1.0.0")
        self.assertEqual(response["scope"], "process")
        self.assertEqual(plugin.get_route("s-1")["model"], "qwen/qwen3.8-27b")
        self.assertIsNone(plugin.get_route("s-2"))

    def test_process_wide_route_is_the_fallback(self):
        plugin.set_route({"provider": "groq", "model": "openai/gpt-oss-120b"})
        self.assertEqual(plugin.get_route()["model"], "openai/gpt-oss-120b")
        self.assertEqual(plugin.get_route("unknown-session")["provider"], "groq")

    def test_router_prefixed_models_are_accepted(self):
        plugin.set_route({"provider": "groq", "model": "groq/qwen/qwen3.8-27b"})
        self.assertEqual(plugin.get_route()["model"], "groq/qwen/qwen3.8-27b")

    def test_invalid_routes_are_rejected(self):
        cases = [
            ({"provider": "groq", "model": "llama-3.3-70b-versatile"}, "fixed model list"),
            ({"provider": "groq"}, "model"),
            ({"model": "qwen/qwen3.8-27b"}, "provider"),
            ({"provider": "not a provider", "model": "qwen/qwen3.8-27b"}, "single token"),
            ({"provider": "groq", "model": "qwen/qwen3.8-27b", "api_key": "sk-secret"}, "credentials"),
            (
                {"provider": "groq", "model": "qwen/qwen3.8-27b", "base_url": "http://remote.example/v1"},
                "loopback",
            ),
            (
                {"provider": "groq", "model": "qwen/qwen3.8-27b", "base_url": "https://u:p@x.example/v1"},
                r"http\(s\) URL",
            ),
        ]
        for params, message in cases:
            with self.subTest(params=params):
                with self.assertRaisesRegex((ValueError, plugin.PromptEnhancerError), message):
                    plugin.validate_route(params)

    def test_selected_route_wins_over_the_configured_endpoint(self):
        caller = fake_llm()
        result = plugin.run_enhancement(
            "rough draft text",
            "enhance_prompt",
            route={"provider": "groq", "model": "qwen/qwen3.8-27b"},
            env={},
            config=EXTERNAL_CONFIG,
            llm=caller,
        )
        kwargs = caller.calls[0]
        self.assertEqual(kwargs["provider"], "groq")
        self.assertEqual(kwargs["model"], "qwen/qwen3.8-27b")
        self.assertEqual(result.provider, "groq")
        self.assertEqual(result.model, "qwen/qwen3.8-27b")

    def test_selected_first_class_provider_keeps_its_own_transport(self):
        caller = fake_llm()
        plugin.run_enhancement(
            "rough draft text",
            "enhance_prompt",
            route={"provider": "openai", "model": "openai/gpt-oss-20b"},
            env={},
            config=EXTERNAL_CONFIG,
            llm=caller,
        )
        kwargs = caller.calls[0]
        self.assertEqual(kwargs["provider"], "openai")
        self.assertNotIn("base_url", kwargs)
        self.assertNotIn("api_key", kwargs)

    def test_custom_route_uses_the_configured_byo_endpoint(self):
        caller = fake_llm()
        config = {"auxiliary": {"prompt_enhancement": {
            "provider": "custom",
            "base_url": "http://127.0.0.1:1234/v1",
            "api_key": "local-key",
            "model": "local-model",
        }}}
        plugin.run_enhancement(
            "rough draft text",
            "enhance_prompt",
            route={"provider": "custom", "model": "qwen/qwen3.8-27b"},
            env={},
            config=config,
            llm=caller,
        )
        kwargs = caller.calls[0]
        self.assertEqual(kwargs["provider"], "custom")
        self.assertEqual(kwargs["base_url"], "http://127.0.0.1:1234/v1")
        self.assertEqual(kwargs["api_key"], "local-key")

    def test_no_selection_falls_back_to_auxiliary_prompt_enhancement(self):
        caller = fake_llm()
        result = plugin.run_enhancement(
            "rough draft text", "enhance_prompt", env={}, config=EXTERNAL_CONFIG, llm=caller
        )
        kwargs = caller.calls[0]
        self.assertEqual(kwargs["provider"], "groq")
        self.assertEqual(kwargs["model"], "qwen/qwen3.8-27b")
        self.assertEqual(kwargs["base_url"], "https://api.groq.com/openai/v1")
        self.assertEqual(result.spec_version, "1.0.0")


class CompleteTests(unittest.TestCase):
    def test_call_uses_the_spec_temperature_and_max_tokens(self):
        caller = fake_llm()
        plugin.run_enhancement("rough", "enhance_prompt", env={}, config=EXTERNAL_CONFIG, llm=caller)
        self.assertEqual(caller.calls[0]["temperature"], 0.25)
        self.assertEqual(caller.calls[0]["max_tokens"], 4000)
        self.assertEqual(caller.calls[0]["task"], "prompt_enhancement")
        self.assertEqual(caller.calls[0]["timeout"], 30.0)
        self.assertEqual(caller.calls[0]["messages"][0]["role"], "system")

    def test_completion_echoes_the_route_the_host_reports(self):
        def caller(**kwargs):
            kwargs["route_info"].update({"provider": "groq", "model": "qwen/qwen3.8-27b"})
            return {"choices": [{"message": {"content": "ok"}}]}

        completion = plugin._complete(
            [{"role": "user", "content": "x"}], provider="groq", model="qwen/qwen3.8-27b", llm=caller
        )
        self.assertEqual((completion.provider, completion.model), ("groq", "qwen/qwen3.8-27b"))
        self.assertEqual(completion.text, "ok")

    def test_http_errors_are_normalized_without_the_response_body(self):
        class Boom(Exception):
            status_code = 502

        def caller(**kwargs):
            raise Boom("HTTP 502 private provider detail while using credential-that-must-not-appear")

        with self.assertRaisesRegex(plugin.PromptEnhancerError, "HTTP 502") as exc_info:
            plugin._complete(
                [{"role": "user", "content": "x"}],
                api_key="credential-that-must-not-appear",
                llm=caller,
            )
        message = str(exc_info.exception)
        self.assertNotIn("credential-that-must-not-appear", message)
        self.assertNotIn("private provider", message)

    def test_timeouts_are_normalized(self):
        def caller(**kwargs):
            raise TimeoutError("socket timed out")

        with self.assertRaisesRegex(plugin.PromptEnhancerError, "timed out"):
            plugin._complete([{"role": "user", "content": "x"}], llm=caller)

    def test_other_failures_do_not_leak_the_exception_text(self):
        def caller(**kwargs):
            raise RuntimeError("provider said: credential-that-must-not-appear")

        with self.assertRaisesRegex(plugin.PromptEnhancerError, "RuntimeError") as exc_info:
            plugin._complete(
                [{"role": "user", "content": "x"}],
                api_key="credential-that-must-not-appear",
                llm=caller,
            )
        self.assertNotIn("credential-that-must-not-appear", str(exc_info.exception))


class RegistrationTests(unittest.TestCase):
    class Context:
        def __init__(self):
            self.tools = {}
            self.aux_tasks = []
            self.rpcs = {}

        def register_tool(self, **kwargs):
            self.tools[kwargs["name"]] = kwargs

        def register_auxiliary_task(self, key, **kwargs):
            self.aux_tasks.append((key, kwargs))

        def register_rpc(self, name, handler):
            self.rpcs[name] = handler

    def test_register_wires_tool_aux_task_and_rpc_bridge(self):
        ctx = self.Context()
        plugin.register(ctx)
        self.assertEqual(set(ctx.tools), {"prompt_enhance"})
        self.assertEqual(ctx.tools["prompt_enhance"]["toolset"], "prompt_enhancer")
        self.assertEqual(ctx.tools["prompt_enhance"]["schema"], plugin.TOOL_SCHEMA)
        self.assertEqual([key for key, _ in ctx.aux_tasks], ["prompt_enhancement"])
        aux = ctx.aux_tasks[0][1]
        self.assertEqual(aux["display_name"], "Prompt Enhancement")
        self.assertEqual(aux["defaults"], {"timeout": 60})  # no route: fails closed until configured
        self.assertEqual(set(ctx.rpcs), {"spec", "set_route", "enhance_route"})
        self.assertIs(ctx.rpcs["set_route"], plugin.rpc_set_route)
        self.assertIs(ctx.rpcs["enhance_route"], plugin.rpc_enhance_route)

    def test_register_survives_a_host_without_the_optional_registrars(self):
        class Minimal:
            def __init__(self):
                self.tools = {}

            def register_tool(self, **kwargs):
                self.tools[kwargs["name"]] = kwargs

        ctx = Minimal()
        plugin.register(ctx)  # must not raise on an older host
        self.assertIn("prompt_enhance", ctx.tools)

    def test_tool_handler_returns_text_or_a_safe_error(self):
        handler = plugin._handle_prompt_enhance
        with patch.object(plugin, "enhance", return_value="corrected output") as enhance:
            self.assertEqual(handler({"mode": "fix_grammar", "text": "rough"}), "corrected output")
            enhance.assert_called_once_with("rough", "fix_grammar")
        with patch.object(plugin, "enhance", side_effect=plugin.PromptEnhancerError("not configured")):
            self.assertEqual(
                handler({"mode": "enhance_prompt", "text": "rough"}),
                "Prompt Enhancer error: not configured",
            )


class RpcTests(unittest.TestCase):
    def setUp(self):
        plugin.clear_routes()
        self.addCleanup(plugin.clear_routes)

    def test_spec_rpc_returns_the_pinned_prompts(self):
        payload = plugin.rpc_spec({}, session_id=None)
        self.assertEqual(payload["spec_version"], "1.0.0")
        self.assertIn("Fix grammar", payload["modes"]["fix"]["prompt"])
        self.assertEqual(payload["user_wrapper"], {"prefix": "<text>", "suffix": "</text>"})

    def test_set_route_rpc_stores_the_selection(self):
        response = plugin.rpc_set_route({"provider": "groq", "model": "allam-2-7b"}, session_id="s-9")
        self.assertEqual(response["echo"], {"provider": "groq", "model": "allam-2-7b"})
        self.assertEqual(plugin.get_route("s-9")["model"], "allam-2-7b")

    def test_enhance_route_rpc_uses_the_remembered_route_and_echoes_it(self):
        plugin.rpc_set_route({"provider": "groq", "model": "qwen/qwen3.8-27b"}, session_id="s-1")
        caller = fake_llm("Enhanced prompt.")
        real = plugin.run_enhancement

        def run(text, mode, route=None, **kwargs):
            return real(text, mode, route=route, env={}, config=EXTERNAL_CONFIG, llm=caller)

        with patch.object(plugin, "run_enhancement", side_effect=run):
            response = plugin.rpc_enhance_route(
                {"input": "rough draft text", "mode": "enhance"}, session_id="s-1"
            )
        self.assertEqual(response["text"], "Enhanced prompt.")
        self.assertEqual(response["echo"], {"provider": "groq", "model": "qwen/qwen3.8-27b"})
        self.assertEqual(response["mode"], "enhance")
        self.assertEqual(response["spec_version"], "1.0.0")
        json.dumps(response)


if __name__ == "__main__":
    unittest.main()
