"""Measure concurrent, single-request Hermes workers on a qualified route."""

import argparse
import asyncio
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, suppress
import json
import os
from pathlib import Path, PurePosixPath
import signal
from statistics import median
import subprocess
import sys
from time import perf_counter


MODEL = "nemotron-3.5-super-vl-free"
LOCAL = "gpt-4.1-2025-04-14"
WINDOWS = sys.platform == "win32"
ERRORS = {"rate_limit", "unavailable", "invalid", "timeout", "context", "sandbox", "protocol"}
METRICS = {"contextWindow", "inferenceMs", "inputTokens", "outputTokens"}


def unique_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("Duplicate field")
    return fields


def validate(status, output, expected, model):
    invalid = {"error": "protocol"}
    try:
        data = json.loads(output.decode("utf-8"), object_pairs_hook=unique_fields)
    except (ValueError, RecursionError):
        return invalid
    if not isinstance(data, dict):
        return invalid
    if status == 1:
        delay = data.get("retryAfterSeconds", 0)
        if (data.keys() <= {"error", "retryAfterSeconds"} and isinstance(data.get("error"), str)
                and data["error"] in ERRORS and type(delay) is int and delay >= 0):
            return data
        return invalid
    if (status != 0 or data.keys() != METRICS | {"model", "text"}
            or not isinstance(data["text"], str)
            or any(type(data[key]) is not int or data[key] < 0 for key in METRICS)):
        return invalid
    if data["model"] != model:
        return {"error": "model"}
    if data["contextWindow"] < 120_000:
        return {"error": "context"}
    if data["text"].strip() != expected:
        return {"error": "incorrect"}
    return {key: data[key] for key in METRICS}


@contextmanager
def worker_tree(worker):
    if not WINDOWS:
        try:
            yield
        except BaseException:
            with suppress(ProcessLookupError):
                os.killpg(worker.pid, signal.SIGKILL)
            raise
        return

    # The trusted host waits for stdin before spawning WSL. Group it first so
    # even a child holding stdout after the host exits cannot stall pipe cleanup.
    import ctypes
    from ctypes.wintypes import HANDLE

    kernel = ctypes.WinDLL("kernel32")
    kernel.CreateJobObjectW.restype = HANDLE
    job = HANDLE(kernel.CreateJobObjectW(None, None))
    try:
        if not job or not kernel.AssignProcessToJobObject(job, HANDLE(worker._handle)):
            worker.kill()
            raise OSError("Cannot group worker")
        yield
    finally:
        if job:
            kernel.TerminateJobObject(job, 1)
            kernel.CloseHandle(job)


async def agent(args, level, index):
    expected = f"HT-{level:02}-{index:02}"
    request = {"model": args.model, "text": f"Reply with only this exact code: {expected}"}
    command = [sys.executable, "-I", "-B", str(args.worker), "--bundle", str(args.bundle)]
    if args.loopback_key_file is not None:
        command.extend(["--loopback-key-file", str(args.loopback_key_file)])
    start = perf_counter()
    try:
        with subprocess.Popen(
            command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            start_new_session=not WINDOWS, creationflags=subprocess.CREATE_NO_WINDOW if WINDOWS else 0,
            env={"SystemRoot": os.environ["SystemRoot"]} if WINDOWS else {"PATH": os.defpath, "LANG": "C.UTF-8"},
        ) as worker, worker_tree(worker):
            output, _ = await asyncio.to_thread(
                worker.communicate, json.dumps(request).encode("utf-8"), timeout=args.timeout,
            )
    except subprocess.TimeoutExpired:
        return {"error": "timeout"}
    except OSError:
        return {"error": "launch"}
    latency = (perf_counter() - start) * 1000
    result = validate(worker.returncode, output, expected, args.model)
    return {**result, "latencyMs": latency}


async def run(args):
    # Even a single-core worker needs one concurrent stdin/stdout exchange per agent.
    asyncio.get_running_loop().set_default_executor(ThreadPoolExecutor(max_workers=max(args.levels)))
    status = 0
    for level in args.levels:
        start = perf_counter()
        results = await asyncio.gather(*(agent(args, level, i) for i in range(1, level + 1)))
        elapsed = perf_counter() - start
        good = [r for r in results if "error" not in r]
        failures = Counter(r["error"] for r in results if "error" in r)
        report = {
            "model": args.model, "level": level, "wallMs": round(elapsed * 1000, 3),
            "succeeded": len(good), "failures": failures,
            "requestsPerSecond": None if failures else round(level / elapsed, 6),
            "minContextWindow": min((r["contextWindow"] for r in good), default=None),
            "medianLatencyMs": round(median(r["latencyMs"] for r in good), 3) if good else None,
            "medianInferenceMs": median(r["inferenceMs"] for r in good) if good else None,
            "inputTokens": sum(r["inputTokens"] for r in good),
            "outputTokens": sum(r["outputTokens"] for r in good),
        }
        delays = [r["retryAfterSeconds"] for r in results if "retryAfterSeconds" in r]
        if delays:
            report["retryAfterSeconds"] = max(delays)
        print(json.dumps(report), flush=True)
        if failures:
            status = 1
            if delays or failures.keys() - {"incorrect", "timeout"}:
                break
    return status


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--worker", type=Path, required=True, help="absolute path to HyperHermesWorker.py")
    parser.add_argument("--bundle", type=PurePosixPath, required=True, help="absolute Linux bundle directory")
    parser.add_argument("--loopback-key-file", type=Path, help=f"absolute native key file for loopback {LOCAL}")
    parser.add_argument("--levels", default="1,2", help="increasing concurrency levels, 1 to 8 (default: 1,2)")
    parser.add_argument("--timeout", type=int, default=180, help="seconds per worker (default: 180)")
    args = parser.parse_args()
    if WINDOWS:
        if args.loopback_key_file is None or not os.environ.get("SystemRoot"):
            parser.error("native Windows requires --loopback-key-file and SystemRoot")
    elif sys.platform != "linux":
        parser.error("use Linux, WSL or native Windows")
    if not args.worker.is_absolute() or not args.worker.is_file():
        parser.error("--worker must be an absolute file path")
    if (not args.bundle.is_absolute() or ".." in args.bundle.parts
            or (not WINDOWS and not Path(args.bundle).is_dir())):
        parser.error("--bundle must be an absolute Linux directory path")
    key = args.loopback_key_file
    if key is not None and (not key.is_absolute() or not os.path.isfile(key)):
        parser.error("--loopback-key-file must be an absolute file path")
    args.model = LOCAL if key is not None else MODEL
    if not 1 <= args.timeout <= 600:
        parser.error("--timeout must be between 1 and 600 seconds")
    try:
        args.levels = [int(value) for value in args.levels.split(",")]
    except ValueError:
        parser.error("--levels must be comma-separated integers")
    if args.levels != sorted(set(args.levels)) or not 1 <= args.levels[0] <= args.levels[-1] <= 8:
        parser.error("--levels must be strictly increasing between 1 and 8")
    try:
        return asyncio.run(run(args))
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(main())
