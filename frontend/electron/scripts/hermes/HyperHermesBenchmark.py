"""Measure concurrent, single-request Hermes workers on keyless OpenCode."""

import argparse
import asyncio
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import suppress
import json
import os
from pathlib import Path
import signal
from statistics import median
import subprocess
import sys
from time import perf_counter


MODEL = "nemotron-3.5-super-vl-free"
ERRORS = {"rate_limit", "unavailable", "invalid", "timeout", "context", "sandbox", "protocol"}
METRICS = {"contextWindow", "inferenceMs", "inputTokens", "outputTokens"}


def unique_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("Duplicate field")
    return fields


def validate(status, output, expected):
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
    if data["model"] != MODEL:
        return {"error": "model"}
    if data["contextWindow"] < 120_000:
        return {"error": "context"}
    if data["text"].strip() != expected:
        return {"error": "incorrect"}
    return {key: data[key] for key in METRICS}


async def agent(args, level, index):
    expected = f"HT-{level:02}-{index:02}"
    request = {"model": MODEL, "text": f"Reply with only this exact code: {expected}"}
    start = perf_counter()
    try:
        with subprocess.Popen(
            [sys.executable, "-I", "-B", str(args.worker), "--bundle", str(args.bundle)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, start_new_session=True,
            env={"PATH": os.defpath, "LANG": "C.UTF-8"},
        ) as worker:
            try:
                output, _ = await asyncio.to_thread(
                    worker.communicate, json.dumps(request).encode("utf-8"), timeout=args.timeout,
                )
            except BaseException:
                # Close pipes on exit instead of waiting for EOF from detached descendants.
                with suppress(ProcessLookupError):
                    os.killpg(worker.pid, signal.SIGKILL)
                raise
    except subprocess.TimeoutExpired:
        return {"error": "timeout"}
    except OSError:
        return {"error": "launch"}
    latency = (perf_counter() - start) * 1000
    result = validate(worker.returncode, output, expected)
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
            "model": MODEL, "level": level, "wallMs": round(elapsed * 1000, 3),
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
    parser.add_argument("--bundle", type=Path, required=True, help="absolute prepared assets directory")
    parser.add_argument("--levels", default="1,2", help="increasing concurrency levels, 1 to 8 (default: 1,2)")
    parser.add_argument("--timeout", type=int, default=180, help="seconds per worker (default: 180)")
    args = parser.parse_args()
    if not sys.platform.startswith("linux"):
        parser.error("use Linux or WSL")
    if not args.worker.is_absolute() or not args.worker.is_file():
        parser.error("--worker must be an absolute file path")
    if not args.bundle.is_absolute() or not args.bundle.is_dir():
        parser.error("--bundle must be an absolute directory path")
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
