"""Offline contract tests. No Hermes install, shell, network or credentials required."""

import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch


CLI = Path(__file__).with_name("HyperHermesPlugins.py")
spec = importlib.util.spec_from_file_location("plugins", CLI)
plugins = importlib.util.module_from_spec(spec)
spec.loader.exec_module(plugins)


class PluginTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name).resolve() / "fresh"
        self.home = self.root / ".hermes/profiles/hyper-router"
        self.name = "advanced-delegation"
        self.pin = plugins.PINS[self.name].copy()
        self.folder = self.home / "plugins" / self.name
        self.metadata = self.folder.parent / ".install-metadata.json"
        self.git = self.root.parent / "git"
        self.git.touch()

    def test_locked_inventory(self):
        self.assertEqual(set(plugins.PINS), {
            "advanced-delegation", "cua-spaces", "openshell", "hermes-lcm-x", "hermes_otel",
            "office-desk", "tabella", "crew", "airlock", "hermes-workflows",
        })
        self.assertEqual(len({p["role"] for p in plugins.PINS.values()}), 10)
        for pin in plugins.PINS.values():
            self.assertRegex(pin["sha"], "^[0-9a-f]{40}$")
            self.assertRegex(pin["treeSha256"], "^[0-9a-f]{64}$")
        self.assertEqual({k: p["subdir"] for k, p in plugins.PINS.items() if p["subdir"]}, {
            "advanced-delegation": "advanced-delegation", "openshell": "openshell",
            "hermes-lcm-x": "plugin", "hermes_otel": "hermes_otel", "airlock": "airlock",
        })

    def test_routes(self):
        fast = ["fast", "custom:private", "Approved-A", "120000"]
        deep = ["deep", "custom:private", "approved-b", "256000"]
        config = plugins.routes([fast, deep])
        routes = config["delegation"]["backends"]["model_map"]
        self.assertEqual(routes["default"], "fast")
        self.assertEqual(routes["options"][0]["model"], "Approved-A")
        self.assertEqual([option["fallback_providers"] for option in routes["options"]], [[], []])
        self.assertEqual(config["model_overrides"]["custom:private"]["approved-a"]["context_window"], 120000)
        for invalid in [fast, deep[:3] + ["119999"], deep[:3] + ["unknown"], ["deep", "auto", "b", "128000"]]:
            with self.assertRaises(ValueError):
                plugins.routes([fast, invalid])

    def test_privacy_defaults(self):
        otel = json.loads(plugins.settings("hermes_otel")["hermes_otel.yaml"])
        self.assertEqual(otel["content_capture"], "off")
        self.assertFalse(otel["capture_tool_command"] or otel["capture_error_message"] or otel["backends"])
        self.assertIn("LCM_EMBEDDINGS_ENABLED=false", plugins.settings("hermes-lcm-x")[".env"])

    def test_catalog_source_and_subdir_are_mandatory(self):
        entry = dict(self.pin, name=self.name, needs_newer_hermes=None)
        for results in [[], [dict(entry, repo="https://invalid.example")], [dict(entry, subdir="")],
                        [dict(entry, needs_newer_hermes="unsupported")]]:
            with self.assertRaises(ValueError):
                plugins.check_catalog(self.name, self.pin, results)

    def test_wrong_runtime_or_checkout_env_is_rejected_before_launch(self):
        module = Mock(origin=str(self.root.parent / "hermes_cli/__init__.py"))
        with (patch.object(plugins.importlib.util, "find_spec", return_value=module),
              patch.object(plugins.sys, "prefix", "worker-venv"), patch.object(plugins.sys, "flags", isolated=True)):
            with self.assertRaisesRegex(ValueError, "v1.0.8 commit"):
                plugins.check_runtime(self.git, Mock(return_value="a" * 40))
            with self.assertRaisesRegex(ValueError, "clean Hermes checkout"):
                plugins.check_runtime(self.git, Mock(side_effect=[plugins.HERMES_COMMIT, "?? extra.py"]))
            (self.root.parent / ".env").touch()
            with self.assertRaisesRegex(ValueError, "checkout .env"):
                plugins.check_runtime(self.git, Mock())

    def test_managed_environment_is_rejected(self):
        with patch.dict(os.environ, HERMES_MANAGED_DIR="managed"), self.assertRaisesRegex(ValueError, "managed"):
            self.install()
        self.assertFalse(self.root.exists())

    def test_pm_requires_explicit_consent(self):
        args = [str(CLI), "stage", self.name, "--git", str(self.git), "--root", str(self.root)]
        with (patch.object(plugins.sys, "argv", args), patch.object(plugins.sys, "stderr", Mock()),
              self.assertRaises(SystemExit) as error):
            plugins.main()
        self.assertEqual(error.exception.code, 2)
        self.assertFalse(self.root.exists())

    def test_windows_workflow_activation_warning(self):
        self.root.mkdir()
        for platform, name in [("win32", "hermes-workflows"), ("linux", "hermes-workflows"), ("win32", self.name)]:
            (self.root / "staged.json").write_text(json.dumps(plugins.PINS[name]))
            for action in ("stage", "verify"):
                args = [str(CLI), action, name, "--root", str(self.root)]
                if action == "stage":
                    args.extend(["--git", str(self.git), "--prepare-pm"])
                with (self.subTest(platform=platform, name=name, action=action),
                      patch.object(plugins.sys, "platform", platform), patch.object(plugins.sys, "argv", args),
                      patch.object(plugins, "stage"), patch.object(plugins, "verify_files"),
                      patch.object(plugins.sys, "stdout", io.StringIO()) as output):
                    plugins.main()
                    result = json.loads(output.getvalue())
                    self.assertEqual(result["status"], "disabled")
                    if platform == "win32" and name == "hermes-workflows":
                        self.assertIn("fcntl", result["activation_warning"])
                        self.assertIn("isolated Linux worker", result["activation_warning"])
                    else:
                        self.assertNotIn("activation_warning", result)

    def install(self, **status):
        # Model a sparse catalog install with no .git. A newer catalog SHA must never win.
        pm_prepared = False

        def run(args, *, cwd, env, stdin, **kwargs):
            nonlocal pm_prepared
            self.assertEqual(cwd, self.root)
            self.assertEqual(env["HERMES_HOME"], str(self.home))
            self.assertEqual(env["HERMES_RUNTIME_DIR"], str(self.root / ".hermes/tools"))
            self.assertEqual(env["HOME"], str(self.root))
            self.assertEqual(env["HERMES_DISABLE_LAZY_INSTALLS"], "1")
            self.assertEqual(env["HERMES_ENABLE_PROJECT_PLUGINS"], "0")
            self.assertTrue({"GITHUB_TOKEN", "OTEL_EXPORTER_OTLP_ENDPOINT", "HERMES_PROFILE"}.isdisjoint(env))
            self.assertEqual(stdin, subprocess.DEVNULL)
            self.assertNotIn("shell", kwargs)
            config = json.loads((self.home / "config.yaml").read_text())
            self.assertEqual(config["_config_version"], 60)
            self.assertFalse(config["security"]["allow_lazy_installs"])
            self.assertFalse(config["auth"]["adopt_external_logins"])
            self.assertEqual(config["plugins"]["disabled"], [self.name])
            self.assertFalse(config["plugins"]["enabled"] or config["plugins"]["auto_apply"])
            if args[-2:] == ("pm", "status"):
                pm_prepared = True
                return subprocess.CompletedProcess(args, 0, b"")
            command = args[args.index("plugins") + 1:]
            if command == ("search", self.name, "--json"):
                output = {"results": [dict(self.pin, name=self.name, needs_newer_hermes=None, sha="a" * 40)]}
            elif command == ("list", "--user", "--json"):
                output = [{"name": self.name, "status": "disabled", "version": self.pin["version"],
                           "removed": None, **status}]
            else:
                self.assertTrue(pm_prepared)
                self.assertEqual(command, ("install", self.name, "--ref", self.pin["sha"], "--no-deps", "--no-enable"))
                self.folder.mkdir(parents=True)
                (self.folder / "plugin.yaml").write_bytes(b"fixture")
                self.pin["treeSha256"] = hashlib.sha256(b"plugin.yaml\0" + hashlib.sha256(b"fixture").digest()).hexdigest()
                self.metadata.write_text(json.dumps({self.name: {
                    "source": self.pin["repo"] + "#advanced-delegation", "pinned": True,
                    "revision": self.pin["sha"],
                }}))
                output = None
            return subprocess.CompletedProcess(args, 0, json.dumps(output).encode())

        with (patch.dict(os.environ, GITHUB_TOKEN="dummy", OTEL_EXPORTER_OTLP_ENDPOINT="dummy", HERMES_PROFILE="owner"),
              patch.object(plugins, "check_runtime"), patch.object(subprocess, "run", side_effect=run)):
            plugins.stage(self.root, self.home, self.git, self.name, self.pin)

    def test_stage_verify_and_detect_drift(self):
        self.install()
        plugins.verify_files(self.home, self.name, self.pin)
        with self.assertRaises(FileExistsError):
            self.install()
        for path in [self.home / ".op.env", self.root / ".hermes/auth.json"]:
            path.touch()
            with self.assertRaises(ValueError):
                plugins.verify_files(self.home, self.name, self.pin)
            path.unlink()
        for path, change in [
            (self.metadata, self.metadata.read_text().replace(self.pin["sha"], "0" * 40)),
            (self.metadata, self.metadata.read_text().replace("#advanced-delegation", "")),
            (self.folder / "plugin.yaml", "modified"),
            (self.home / "config.yaml", "{}"),
        ]:
            original = path.read_bytes()
            path.write_text(change)
            with self.assertRaises(ValueError):
                plugins.verify_files(self.home, self.name, self.pin)
            path.write_bytes(original)
        (self.folder / "new.py").touch()
        with self.assertRaises(ValueError):
            plugins.verify_files(self.home, self.name, self.pin)

    def test_failed_list_check_never_produces_a_receipt(self):
        for status in [{"status": "enabled"}, {"version": "1.3.1"}, {"removed": "withdrawn"}]:
            with self.subTest(status=status):
                self.root = self.root.parent / next(iter(status))
                self.home = self.root / ".hermes/profiles/hyper-router"
                self.folder = self.home / "plugins" / self.name
                self.metadata = self.folder.parent / ".install-metadata.json"
                with self.assertRaises(ValueError):
                    self.install(**status)
                self.assertFalse((self.root / "staged.json").exists())


if __name__ == "__main__":
    unittest.main()
