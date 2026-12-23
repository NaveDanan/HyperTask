# HyperTask isolated Hermes text worker

This opt-in worker runs one text-only turn with upstream [Hermes Agent v1.0.8](https://github.com/NousResearch/hermes-agent/tree/a6a705983d77be85fa50121eb5f7768f4f6c321d). It is separate from the Kanban report pilot. No project access, conversation history, external plugins, files, tools, desktop control or delivery. Use synthetic text only.

## Prepare on Ubuntu 24.04 x86-64

Use a dedicated standard user, including on WSL2 Ubuntu. Require working unprivileged user namespaces, Bubblewrap 0.9 or later, Git, GNU tar, Python 3.12 and uv. Use a trusted local Linux filesystem. A Windows-mounted deployment path adds significant startup overhead. Keep the scripts, bundle and parent directories under operator control. The worker trusts those files and the operating system. It does not attest a hostile installation.

From `frontend/electron/scripts/hermes`, in a clean build environment with download access, run

```bash
umask 077
git clone --depth 1 --single-branch --branch v1.0.8 https://github.com/NousResearch/hermes-agent.git "$HOME/hermes-source"
bash HyperHermesPrepare.sh "$HOME/hermes-source" "$HOME/hyper-worker"
export HYPER_HERMES_TEST_BUNDLE="$HOME/hyper-worker"
python3 -I -B HyperHermesWorker.test.py -v
```

The installer copies the local Bubblewrap executable and the agent entry point, exports the pinned Git tree including its license, installs CPython 3.14.7 and verifies wheel hashes from the upstream lock. Use a fresh directory for every build, including agent script changes. The final commit stamp identifies a completed build. Keep the prior bundle for rollback. Repoint new turns only after verification.

Each Linux guest has its own namespaces, a read-only runtime, private temporary files and home, and loopback networking only. The trusted host broker admits exactly one model request. It sends the generated Hermes system prompt and the current text, with no prior messages or tools. No API key or personal home is mounted in the guest. The host sees both prompt and answer. Bubblewrap shares the host kernel. Use a separate VM for untrusted code. The desktop enforces its own 150-second deadline. Test resource limits on the worker before scaling concurrent jobs.

## Routes and validation

The default route is [OpenCode Nemotron 3.5 Super VL Free](https://opencode.ai/docs/console/models/). The host checks its exact identity and advertised context of at least 120,000 tokens before dispatch. Free trial inputs may be logged to improve services. Never submit personal or confidential data.

```bash
printf '%s' '{"model":"nemotron-3.5-super-vl-free","text":"Reply with only READY"}' |
  python3 -I -B HyperHermesWorker.py --bundle "$HOME/hyper-worker"
```

The optional loopback deployment is separate. Its host runs on the machine serving `http://127.0.0.1:8317/v1` and uses only `gpt-4.1-2025-04-14`. A local proxy can still forward prompts to an external provider. Only use an operator-controlled proxy. Store its bearer key in a private file outside the repository, runtime and any mounted library paths. Supply the absolute key file path with `--loopback-key-file`. On Windows run the host with native Python 3.12 or newer, an absolute Windows key path and the same absolute **Linux** bundle path. The host launches the isolated agent via WSL2 Ubuntu.

Before enabling loopback, qualify the exact proxy and snapshot with a synthetic prompt exceeding 120,000 input tokens. Confirm the returned model, reported input count and markers at both ends. Repeat after any route or limit change. This proxy can omit capacity metadata, so the worker relies on that deployment qualification, caps its declared window at 120,000, and rejects smaller advertised limits. For a short **live** test set both `HYPER_HERMES_TEST_BUNDLE` and `HYPER_HERMES_TEST_KEY_FILE` in the host environment and rerun the tests above. The test sends a synthetic prompt. No live call runs with the key path unset.

The [concurrency benchmark](HyperHermesBenchmark.md) supports both routes. Pass the same `--loopback-key-file` to benchmark the qualified snapshot. Its short probes cannot establish the 120,000-token qualification.

The CLI reads one UTF-8 JSON object from stdin through EOF, with only `model` and `text` (1–4,000 characters). It returns one JSON line with the response, model, window, inference milliseconds and token counts, or a short error code with exit status 1. A quota error can include `retryAfterSeconds`. Wait at least that long. No automatic retry, provider switch or paid upgrade occurs.
