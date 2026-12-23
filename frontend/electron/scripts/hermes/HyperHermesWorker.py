"""Host for one isolated HyperTask Hermes turn. See HyperHermesWorker.md."""
import argparse
import http.client
import json
import os
from pathlib import Path, PurePosixPath
import subprocess
import sys
import threading
import time


MODEL = "nemotron-3.5-super-vl-free"
CANONICAL = "nvidia/nemotron-3.5-super-vl-120b-a12b"
LOCAL = "gpt-4.1-2025-04-14"
LIMIT = 65_536
DEADLINE = 145


class Failure(Exception):
    def __init__(self, code, retry=None):
        self.payload = {"error": code}
        if retry and retry.isascii() and retry.isdigit() and len(retry) <= 9:
            self.payload["retryAfterSeconds"] = int(retry)


class Endpoint:
    """Two explicit operator choices. The prompt never selects a URL or credential."""
    def __init__(self, key_file=None):
        self.model = MODEL
        self.headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if key_file is not None:
            if not key_file.is_absolute() or not key_file.is_file():
                raise Failure("invalid")
            with key_file.open(encoding="utf-8") as stream:
                key = stream.read(4097)
            if len(key) > 4096:
                raise Failure("invalid")
            key = key.strip()
            if not key or not key.isascii() or not key.isprintable() or " " in key:
                raise Failure("invalid")
            self.headers["Authorization"] = "Bearer " + key
            self.model = LOCAL

    def request(self, method, path, data=None):
        # No redirects, ambient proxies, retries or fallback routes.
        if self.model == LOCAL:
            conn = http.client.HTTPConnection("127.0.0.1", 8317, timeout=65)
            prefix = "/v1/"
        else:
            conn = http.client.HTTPSConnection("opencode.ai", timeout=65)
            prefix = "/inference/openai/v1/"
        try:
            conn.request(method, prefix + path, None if data is None else json.dumps(data), self.headers)
            response = conn.getresponse()
            if response.status == 429:
                raise Failure("rate_limit", response.getheader("Retry-After"))
            if response.status != 200:
                raise Failure("unavailable")
            raw = response.read(2_000_001)
            if len(raw) > 2_000_000:
                raise Failure("protocol")
            return json.loads(raw.decode("utf-8"))
        except (OSError, http.client.HTTPException) as error:
            raise Failure("unavailable") from error
        finally:
            conn.close()

    def capacity(self):
        matches = [m for m in self.request("GET", "models")["data"] if m.get("id") == self.model]
        if len(matches) != 1:
            raise Failure("context")
        entry = matches[0]
        if self.model == MODEL and entry.get("canonical_id") != CANONICAL:
            raise Failure("context")
        # The qualified loopback deployment advertises only its exact snapshot ID.
        # Its 120k floor must be measured before opt-in. Never override a smaller advertised cap.
        limits = [entry[k] for k in ("max_model_len", "context_length", "context_window") if k in entry]
        if "context" in entry.get("limit", {}):
            limits.append(entry["limit"]["context"])
        if self.model == LOCAL:
            limits.append(120_000)
        if not limits or any(type(n) is not int or n < 120_000 for n in limits):
            raise Failure("context")
        return min(limits)


def read_frame(stream):
    raw = stream.readline(2 * LIMIT + 1)
    if not raw or len(raw) > 2 * LIMIT or not raw.endswith(b"\n"):
        raise Failure("sandbox")
    return json.loads(raw.decode("utf-8"))


def send(stream, value):
    stream.write(json.dumps(value).encode() + b"\n")
    stream.flush()


def invocation(bundle):
    if not bundle.is_absolute() or ".." in bundle.parts:
        raise Failure("sandbox")
    launcher = []
    if sys.platform == "win32":
        launcher = [str(Path(os.environ["SystemRoot"]) / "System32" / "wsl.exe"),
                    "--distribution", "Ubuntu", "--cd", "/", "--exec"]
    # No host home, checkout, socket, network interface, writable share or inherited login.
    return launcher + [
        str(bundle / "bwrap"), "--unshare-all", "--die-with-parent", "--new-session",
        "--cap-drop", "ALL", "--clearenv", "--setenv", "PATH", "/runtime/python/bin",
        "--setenv", "HOME", "/home/worker", "--setenv", "HERMES_HOME", "/home/worker/.hermes",
        "--setenv", "HERMES_ENABLE_PROJECT_PLUGINS", "0", "--setenv", "HERMES_DISABLE_LAZY_INSTALLS", "1",
        "--ro-bind", "/usr/lib", "/usr/lib", "--ro-bind", "/usr/lib64", "/usr/lib64",
        "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
        "--proc", "/proc", "--dev", "/dev",
        "--size", "64000000", "--tmpfs", "/tmp", "--size", "64000000", "--tmpfs", "/home",
        "--dir", "/home/worker", "--chdir", "/home/worker",
        "--ro-bind", str(bundle / "runtime"), "/runtime", "--ro-bind", str(bundle / "agent.py"), "/agent.py",
        "--ro-bind", str(bundle / "commit"), "/commit",
        "/runtime/python/bin/python3.14", "-I", "-B", "/agent.py",
    ]


def complete(endpoint, payload, text):
    # Accept only Hermes' ephemeral system prompt and the exact current owner message.
    # Strip all request extensions. Never execute or send tools or conversation history.
    messages = payload["messages"]
    if (payload.get("model") != endpoint.model or payload.get("tools") or len(messages) != 2
            or messages[0].get("role") != "system" or not isinstance(messages[0].get("content"), str)
            or messages[1] != {"role": "user", "content": text.strip()}):
        raise Failure("protocol")
    # Hermes trims the prompt. Send the original host text, preserving intentional whitespace.
    started = time.monotonic()
    result = endpoint.request("POST", "chat/completions", {
        "model": endpoint.model, "messages": [{"role": "system", "content": messages[0]["content"]},
                                               {"role": "user", "content": text}],
        "max_tokens": 1536, "stream": False,
    })
    elapsed = round(1000 * (time.monotonic() - started))
    choice, = result["choices"]
    message = choice["message"]
    answer = message["content"]
    usage = result["usage"]
    counts = [usage["prompt_tokens"], usage["completion_tokens"]]
    accepted = (MODEL, CANONICAL) if endpoint.model == MODEL else (LOCAL,)
    if (result["model"] not in accepted or choice.get("finish_reason") != "stop"
            or message.get("role") != "assistant" or message.get("tool_calls") or message.get("function_call")
            or not isinstance(answer, str) or not answer.strip() or len(answer) > 8000 or "\x00" in answer
            or any(type(n) is not int or n < 0 for n in counts)):
        raise Failure("protocol")
    answer.encode("utf-8")
    # Keep diagnostics, reasoning and provider metadata out of the guest and the UI.
    return {"id": "chatcmpl-hyper", "model": endpoint.model, "object": "chat.completion",
            "created": int(time.time()), "choices": [{"index": 0, "finish_reason": "stop",
            "message": {"role": "assistant", "content": answer}}]}, {
        "inferenceMs": elapsed, "inputTokens": counts[0], "outputTokens": counts[1]}


def run(bundle, request, endpoint):
    if (not isinstance(request, dict) or request.keys() != {"text", "model"} or request["model"] != endpoint.model
            or not isinstance(request["text"], str) or not request["text"].strip()
            or len(request["text"]) > 4000 or "\x00" in request["text"]):
        raise Failure("invalid")
    text = request["text"]
    text.encode("utf-8")
    command = invocation(bundle)
    window = endpoint.capacity()
    env = {"SystemRoot": os.environ["SystemRoot"]} if sys.platform == "win32" else {}
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, env=env, cwd=env.get("SystemRoot", "/"),
                          creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0) as child:
        try:
            send(child.stdin, {"model": endpoint.model, "contextWindow": window, "text": text})
            completion, stats = complete(endpoint, read_frame(child.stdout), text)
            send(child.stdin, completion)
            final = read_frame(child.stdout)
            answer = completion["choices"][0]["message"]["content"].strip()
            if (final["answer"].strip() != answer or child.stdout.read(1) or child.wait() != 0):
                raise Failure("protocol")
            return {"model": endpoint.model, "contextWindow": window, "text": answer, **stats}
        finally:
            if child.poll() is None:
                child.kill()


def timeout():
    # A stalled socket or pipe may never return to Python. End this one-shot host on both
    # platforms. The sandbox has die-with-parent and receives EOF on its private pipes.
    try:
        os.write(1, b'{"error":"timeout"}\n')
    finally:
        os._exit(1)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=PurePosixPath, required=True)
    parser.add_argument("--loopback-key-file", type=Path)
    args = parser.parse_args()
    watchdog = threading.Timer(DEADLINE, timeout)
    watchdog.start()
    try:
        raw = sys.stdin.buffer.read(LIMIT + 1)
        if len(raw) > LIMIT:
            raise Failure("invalid")
        try:
            request = json.loads(raw.decode("utf-8"))
        except ValueError:
            raise Failure("invalid")
        result = run(args.bundle, request, Endpoint(args.loopback_key_file))
    except Failure as error:
        result = error.payload
    except OSError:
        result = {"error": "sandbox"}
    except (AttributeError, ValueError, KeyError, IndexError, TypeError, RecursionError):
        result = {"error": "protocol"}
    finally:
        watchdog.cancel()
        watchdog.join()
    print(json.dumps(result))
    return int("error" in result)


if __name__ == "__main__":
    sys.exit(main())
