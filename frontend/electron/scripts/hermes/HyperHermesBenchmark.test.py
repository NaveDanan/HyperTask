"""Offline end-to-end checks with a temporary worker and bundle."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


CLI = Path(__file__).with_name("HyperHermesBenchmark.py")
MODEL = "nemotron-3.5-super-vl-free"
LOCAL = "gpt-4.1-2025-04-14"
WINDOWS = sys.platform == "win32"
WORKER = """
import json, os, subprocess, sys, time
from pathlib import Path

assert sys.flags.isolated and sys.dont_write_bytecode
assert "OPENCODE_API_KEY" not in os.environ and "HYPER_HERMES_TEST_KEY_FILE" not in os.environ
bundle = Path(__file__).parent / "test bundle"
if sys.platform == "win32":
    assert os.environ["SystemRoot"] and set(os.environ) == {"SYSTEMROOT"}
    assert sys.argv[1:3] == ["--bundle", "/opt/test bundle"]
else:
    assert sys.argv[1:3] == ["--bundle", str(bundle)]
model = "nemotron-3.5-super-vl-free"
if sys.argv[3:]:
    assert sys.argv[3:] == ["--loopback-key-file", str(bundle.parent / "private key")]
    model = "gpt-4.1-2025-04-14"
request = json.loads(sys.stdin.buffer.read().decode("utf-8"))
assert request.keys() == {"model", "text"} and request["model"] == model
answer = request["text"].split()[-1]
assert request["text"] == f"Reply with only this exact code: {answer}"
with (bundle / "calls").open("a") as calls:
    print(os.getpid(), request["text"], file=calls)
print("private stderr", file=sys.stderr)
response = dict(model=request["model"], contextWindow=1048576, text=answer,
                inferenceMs=1234, inputTokens=30, outputTokens=20)
"""


class BenchmarkTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.worker = Path(scratch.name) / "HyperHermesWorker.py"
        self.bundle = self.worker.parent / "test bundle"
        self.bundle.mkdir()
        self.calls = self.bundle / "calls"
        self.key = self.worker.parent / "private key"
        self.key.write_text("private fixture")

    def benchmark(self, body, *args, status=0, loopback=WINDOWS):
        self.worker.write_text(WORKER + body, encoding="utf-8")
        env = {"OPENCODE_API_KEY": "private key", "HYPER_HERMES_TEST_KEY_FILE": "private path"}
        if WINDOWS:
            env["SystemRoot"] = os.environ["SystemRoot"]
        route = ["--loopback-key-file", str(self.key)] if loopback else []
        result = subprocess.run(
            [sys.executable, "-I", "-B", str(CLI), "--worker", str(self.worker),
             "--bundle", "/opt/test bundle" if WINDOWS else str(self.bundle), *route, *args],
            capture_output=True, text=True, timeout=10, env=env,
        )
        self.assertEqual(result.returncode, status, result)
        self.assertNotIn("private", result.stdout + result.stderr)
        if status == 2:
            self.assertFalse(self.calls.exists())
            self.assertEqual(result.stdout, "")
            return
        self.assertEqual(result.stderr, "")
        for call in self.calls.read_text().splitlines():
            self.assertNotIn(call.split()[-1], result.stdout)
        return [json.loads(line) for line in result.stdout.splitlines()]

    def test_default_levels_overlap_and_use_fresh_workers(self):
        first, second = self.benchmark("""
if answer.startswith("HT-02-"):
    # A sequential runner cannot finish the first of these two calls.
    while len((bundle / "calls").read_text().splitlines()) < 3:
        time.sleep(0.01)
response["contextWindow"] = 120000
print(json.dumps(response))
""", "--timeout", "3")
        calls = self.calls.read_text().splitlines()
        self.assertEqual(len(calls), 3)
        self.assertEqual(len({line.split()[0] for line in calls}), 3)
        self.assertEqual({line.split()[-1] for line in calls}, {"HT-01-01", "HT-02-01", "HT-02-02"})
        for count, row in enumerate([first, second], 1):
            self.assertEqual(row["model"], LOCAL if WINDOWS else MODEL)
            self.assertEqual(row["level"], count)
            self.assertEqual(row["succeeded"], count)
            self.assertEqual(row["failures"], {})
            self.assertEqual(row["minContextWindow"], 120000)
            self.assertEqual(row["medianInferenceMs"], 1234)
            self.assertEqual((row["inputTokens"], row["outputTokens"]), (30 * count, 20 * count))
            self.assertGreater(row["medianLatencyMs"], 0)
            self.assertGreaterEqual(row["wallMs"], row["medianLatencyMs"])
            self.assertAlmostEqual(row["requestsPerSecond"] * row["wallMs"] / 1000, count, places=2)

    def test_loopback_only_counts_the_qualified_snapshot_and_window(self):
        row, = self.benchmark("""
response["contextWindow"] = 120000
if answer.endswith("-01"):
    response["model"] = "nemotron-3.5-super-vl-free"
if answer.endswith("-02"):
    response["contextWindow"] -= 1
print(json.dumps(response))
""", "--levels", "3,4", loopback=True, status=1)
        self.assertEqual(len(self.calls.read_text().splitlines()), 3)
        self.assertEqual(row["model"], LOCAL)
        self.assertEqual(row["succeeded"], 1)
        self.assertEqual(row["failures"], {"model": 1, "context": 1})
        self.assertEqual(row["minContextWindow"], 120000)
        self.assertEqual((row["inputTokens"], row["outputTokens"]), (30, 20))
        self.assertIsNone(row["requestsPerSecond"])

    def test_partial_quota_failure_never_counts_as_speedup_or_retries(self):
        row, = self.benchmark("""
if answer.endswith("-01"):
    print(json.dumps({"error": "rate_limit", "retryAfterSeconds": 123}))
    sys.exit(1)
print(json.dumps(response))
""", "--levels", "2,4", status=1)
        self.assertEqual(len(self.calls.read_text().splitlines()), 2)
        self.assertEqual(row["succeeded"], 1)
        self.assertEqual(row["failures"], {"rate_limit": 1})
        self.assertEqual(row["retryAfterSeconds"], 123)
        self.assertIsNone(row["requestsPerSecond"])

    def test_failed_samples_preserve_exit_status_and_allow_next_level(self):
        for failure, body in [("incorrect", 'response["text"] = "private answer"'),
                              ("timeout", "time.sleep(30)")]:
            with self.subTest(failure=failure):
                self.calls.unlink(missing_ok=True)
                first, second = self.benchmark(f"""
if answer == "HT-01-01":
    {body}
print(json.dumps(response))
""", "--timeout", "1", status=1)
                self.assertEqual(first["failures"], {failure: 1})
                self.assertIsNone(first["requestsPerSecond"])
                self.assertEqual(second["succeeded"], 2)
                self.assertGreater(second["requestsPerSecond"], 0)
                self.assertEqual(len(self.calls.read_text().splitlines()), 3)

    def test_rejects_wrong_route_capacity_and_protocol(self):
        for change, failure in [
            ('response.update(model="private model")', "model"),
            ("response.update(contextWindow=119999)", "context"),
            ("response.update(contextWindow=True)", "protocol"),
            ('response.pop("inputTokens")', "protocol"),
            ("response.update(outputTokens=-1)", "protocol"),
            ('response.update(debug="private debug")', "protocol"),
            ('print("private garbage")', "protocol"),
            ('print(json.dumps({"error": "private error"})); sys.exit(1)', "protocol"),
            ('print(json.dumps({"error": "timeout", "retryAfterSeconds": True})); sys.exit(1)', "protocol"),
            ('response = {"error": "rate_limit"}', "protocol"),
            ('print(json.dumps(response)[:-1] + \', "inputTokens": 1}\'); sys.exit(0)', "protocol"),
            ('print(json.dumps(response)); sys.exit(1)', "protocol"),
            ('print(json.dumps({"error": "unavailable"})); sys.exit(1)', "unavailable"),
            ('print(json.dumps({"error": "timeout", "retryAfterSeconds": 1})); sys.exit(1)', "timeout"),
        ]:
            with self.subTest(change=change):
                self.calls.unlink(missing_ok=True)
                row, = self.benchmark(change + "\nprint(json.dumps(response))", status=1)
                self.assertEqual(len(self.calls.read_text().splitlines()), 1)
                self.assertEqual(row["failures"], {failure: 1})
                self.assertEqual(row["succeeded"], 0)
                self.assertIsNone(row["requestsPerSecond"])
                self.assertIsNone(row["medianLatencyMs"])

    def test_timeout_stops_worker_and_its_children(self):
        row, = self.benchmark("""
child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
(bundle / "child").write_text(str(child.pid))
time.sleep(30)
""", "--levels", "1", "--timeout", "1", status=1)
        self.assertEqual(row["failures"], {"timeout": 1})
        child = (self.bundle / "child").read_text()
        if WINDOWS:
            import _winapi
            for pid in (self.calls.read_text().split()[0], child):
                try:
                    handle = _winapi.OpenProcess(_winapi.SYNCHRONIZE, False, int(pid))
                except OSError as error:
                    self.assertEqual(error.winerror, 87)  # PID no longer exists.
                else:
                    try:
                        self.assertEqual(_winapi.WaitForSingleObject(handle, 1000), _winapi.WAIT_OBJECT_0)
                    finally:
                        _winapi.CloseHandle(handle)
            return
        with self.assertRaises(ProcessLookupError):
            os.kill(int(self.calls.read_text().split()[0]), 0)
        # An orphan can remain a zombie until PID 1 reaps it.
        try:
            self.assertEqual(Path(f"/proc/{child}/stat").read_text().split()[2], "Z")
        except FileNotFoundError:
            pass

    def test_timeout_when_detached_descendant_holds_stdout(self):
        row, = self.benchmark("""
# A detached writer exits on broken pipe when the benchmark closes its reader.
writer = "import os,time\\nwhile True: os.write(1,b'x'); time.sleep(.05)"
subprocess.Popen([sys.executable, "-c", writer], start_new_session=True, stdout=sys.stdout)
""", "--levels", "1", "--timeout", "1", status=1)
        self.assertEqual(row["failures"], {"timeout": 1})

    def test_invalid_arguments_never_invoke_worker(self):
        bad_levels = [("--levels", levels) for levels in ("", "0", "1,1", "2,1", "9", "1,,2")]
        for args in bad_levels + [
            ("--timeout", "0"), ("--worker", self.worker.name), ("--bundle", self.bundle.name),
            ("--worker", str(self.bundle)), ("--bundle", str(self.worker)),
            ("--bundle", "/opt/../bundle"), ("--loopback-key-file", self.key.name),
            ("--loopback-key-file", str(self.bundle)), ("--loopback-key-file", str(self.bundle / "missing")),
            ("--loopback-key-file", str(self.bundle / ("private" * 40))),  # stat can raise ENAMETOOLONG.
            ("--model", LOCAL), ("--text", "hello"), ("--url", "http://example.invalid"),
        ]:
            with self.subTest(args=args):
                self.benchmark("", *args, status=2)
        if WINDOWS:
            self.benchmark("", loopback=False, status=2)


if __name__ == "__main__":
    unittest.main()
