"""Offline checks, plus opt-in isolation and live tests against an operator bundle."""
import io
import json
import os
from pathlib import Path, PurePosixPath
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import HyperHermesWorker as worker


BUNDLE = os.environ.get("HYPER_HERMES_TEST_BUNDLE")
KEY_FILE = os.environ.get("HYPER_HERMES_TEST_KEY_FILE")
TEXT = "Reply with only the word READY"
ENTRY = {"id": worker.MODEL, "canonical_id": worker.CANONICAL, "limit": {"context": 1048576}}
MESSAGES = [{"role": "system", "content": "Hermes"}, {"role": "user", "content": TEXT}]
RESPONSE = {"model": worker.MODEL,
            "choices": [{"message": {"role": "assistant", "content": "READY"}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 111, "completion_tokens": 2}}


class WorkerTests(unittest.TestCase):
    def setUp(self):
        self.remote = worker.Endpoint()

    def test_no_model_override_or_attached_data(self):
        for body in ({"model": worker.LOCAL, "text": TEXT}, {"model": worker.MODEL, "text": " "},
                     {"model": worker.MODEL, "text": TEXT, "history": []},
                     {"model": worker.MODEL, "text": "a" * 4001}):
            with patch.object(self.remote, "request") as api, self.assertRaises(worker.Failure):
                worker.run(PurePosixPath("/bundle"), body, self.remote)
            api.assert_not_called()

    def test_context_floor_and_identity(self):
        for entries in ([], [ENTRY, ENTRY], [{**ENTRY, "limit": {}}], [{**ENTRY, "canonical_id": "other"}],
                        [{**ENTRY, "limit": {"context": 119999}}], [{**ENTRY, "max_model_len": 8192}]):
            with patch.object(self.remote, "request", return_value={"data": entries}), self.assertRaises(worker.Failure):
                self.remote.capacity()
        with patch.object(self.remote, "request", return_value={"data": [ENTRY]}):
            self.assertEqual(self.remote.capacity(), 1048576)

    def test_key_stays_on_qualified_loopback(self):
        with tempfile.TemporaryDirectory() as tmp:
            key = Path(tmp) / "key"
            key.write_text("fixture-only")
            local = worker.Endpoint(key)
        with patch("http.client.HTTPConnection") as http, patch("http.client.HTTPSConnection") as https:
            response = http.return_value.getresponse.return_value
            response.status = 200
            response.read.return_value = json.dumps({"data": [{"id": worker.LOCAL}]}).encode()
            self.assertEqual(local.capacity(), 120000)
            http.assert_called_once_with("127.0.0.1", 8317, timeout=65)
            self.assertEqual(http.return_value.request.call_args.args[-1]["Authorization"], "Bearer fixture-only")
            self.assertNotIn("Authorization", self.remote.headers)
            response.read.return_value = json.dumps({"data": [{"id": worker.LOCAL, "context_length": 32000}]}).encode()
            with self.assertRaises(worker.Failure):
                local.capacity()
            https.assert_not_called()

    def test_quota_and_redirects_stop_without_fallback(self):
        for status, expected in [(429, {"error": "rate_limit", "retryAfterSeconds": 15}), (302, {"error": "unavailable"})]:
            with patch("http.client.HTTPSConnection") as https:
                response = https.return_value.getresponse.return_value
                response.status = status
                response.getheader.return_value = "15"
                with self.assertRaises(worker.Failure) as error:
                    self.remote.capacity()
                self.assertEqual(error.exception.payload, expected)
                https.return_value.request.assert_called_once()
                response.read.assert_not_called()

    def test_guard_provider_request_and_reply(self):
        request = {"model": worker.MODEL, "messages": MESSAGES}
        for bad in ({"tools": ["any"]}, {"messages": [*MESSAGES, MESSAGES[1]]}, {"model": "other"},
                    {"messages": [MESSAGES[0], {"role": "user", "content": "changed"}]}):
            with patch.object(self.remote, "request") as api, self.assertRaises(worker.Failure):
                worker.complete(self.remote, {**request, **bad}, TEXT)
            api.assert_not_called()
        for bad in ({"model": "other"}, {"choices": [{**RESPONSE["choices"][0], "finish_reason": "length"}]},
                    {"usage": {"prompt_tokens": -1, "completion_tokens": 10}}):
            with patch.object(self.remote, "request", return_value={**RESPONSE, **bad}), self.assertRaises(worker.Failure):
                worker.complete(self.remote, request, TEXT)

    def test_cli_deadline_covers_stalled_discovery(self):
        code = """
import sys, time
sys.path.insert(0, sys.argv.pop())
import HyperHermesWorker as worker
worker.DEADLINE = 0.2
worker.Endpoint.capacity = lambda self: time.sleep(30)
sys.exit(worker.main())
"""
        proc = subprocess.run([sys.executable, "-I", "-B", "-c", code, "--bundle", "/bundle",
                               str(Path(__file__).resolve().parent)],
                              input=json.dumps({"text": TEXT, "model": worker.MODEL}).encode(),
                              stdout=subprocess.PIPE, timeout=5)
        self.assertEqual(proc.returncode, 1)
        self.assertEqual(json.loads(proc.stdout), {"error": "timeout"})

    def test_bounded_frames(self):
        for body in (b"", b"{}", b" " * (2 * worker.LIMIT) + b"\n"):
            with self.assertRaises(worker.Failure):
                worker.read_frame(io.BytesIO(body))

    @unittest.skipUnless(BUNDLE and sys.platform == "linux", "requires a Linux trial bundle")
    def test_isolated_filesystem_and_network(self):
        args = worker.invocation(PurePosixPath(BUNDLE))
        probe = """
import os, pathlib, socket
assert not os.getenv('PROBE_SECRET')
assert not pathlib.Path('/mnt').exists()
assert not pathlib.Path('/etc/passwd').exists()
assert [n for _,n in socket.if_nameindex()]==['lo']
assert not pathlib.Path('marker').exists()
pathlib.Path('marker').touch()
assert os.statvfs('/runtime').f_flag & os.ST_RDONLY
"""
        for _ in range(2):
            subprocess.run([*args[:-1], "-c", probe], check=True, timeout=15, env={"PROBE_SECRET": "dummy"})

    @unittest.skipUnless(BUNDLE, "requires a trial bundle")
    def test_real_hermes_guest(self):
        text = " " + TEXT + "\n"
        with patch.object(self.remote, "request", side_effect=[{"data": [ENTRY]}, RESPONSE]) as api:
            result = worker.run(PurePosixPath(BUNDLE), {"model": worker.MODEL, "text": text}, self.remote)
        self.assertEqual(result["text"], "READY")
        self.assertEqual(api.call_count, 2)
        payload = api.call_args.args[2]
        self.assertEqual(payload["messages"][1], {"role": "user", "content": text})
        self.assertNotIn("tools", payload)

    @unittest.skipUnless(BUNDLE and KEY_FILE, "requires explicit live loopback test configuration")
    def test_qualified_loopback(self):
        endpoint = worker.Endpoint(Path(KEY_FILE))
        result = worker.run(PurePosixPath(BUNDLE), {"model": worker.LOCAL, "text": TEXT}, endpoint)
        self.assertIn("READY", result["text"])
        self.assertGreater(result["inputTokens"], 0)


if __name__ == "__main__":
    unittest.main()
