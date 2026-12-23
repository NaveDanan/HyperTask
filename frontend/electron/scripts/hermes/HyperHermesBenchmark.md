# HyperTask Hermes concurrency benchmark

Prepare the [trusted worker and bundle](HyperHermesWorker.md) first. The benchmark runs the supplied script as your user with the same Python interpreter and **makes live requests**. From this directory, substitute the absolute paths for your deployment.

On Linux or WSL, omitting the key file selects keyless OpenCode `nemotron-3.5-super-vl-free`.

```sh
python3.12 -I -B HyperHermesBenchmark.py \
  --worker /opt/hermes/HyperHermesWorker.py --bundle /opt/hermes/bundle \
  --levels 1,2 --timeout 180
```

For the [qualified loopback deployment](HyperHermesWorker.md#routes-and-validation), add `--loopback-key-file` to select only `gpt-4.1-2025-04-14`. Run on the proxy host. On Linux, use the command above with `--loopback-key-file /secure/hermes.key`. On Windows, use native Python 3.12 or newer with an absolute Windows worker and key file. The worker launches Ubuntu WSL, so the bundle path stays in Linux form. Native Windows requires the key file.

```powershell
python3.12 -I -B HyperHermesBenchmark.py `
  --worker 'C:\hermes\HyperHermesWorker.py' --bundle /opt/hermes/bundle `
  --loopback-key-file 'C:\secure\hermes.key' --levels 1,2 --timeout 180
```

Only the worker reads the key. Keep it in a private file outside the checkout and bundle. The file path is visible in process arguments. The worker environment contains only `SystemRoot` on Windows or a system path and locale on Linux.

The defaults spend up to three requests. Choose strictly increasing levels from 1 through 8. For example, `--levels 1,2,4` spends up to seven. Each level starts a fresh process per agent with a distinct, deterministic code to echo. The timeout is per worker in seconds (1–600).

Stdout contains one JSON object per completed level. Compare `requestsPerSecond` only across successful levels. It divides verified requests by batch wall time, including process startup. Median end-to-end latency, median worker inference time, minimum context window and token totals cover verified answers only. The window is worker-reported capacity (at least 120,000 tokens). These tiny probes measure one burst per level and do not test long prompts or sustained load.

Any failure makes that level's throughput null. Incorrect answers and timeouts allow the next requested level. All other failures, including quota or capacity errors, stop the run after the batch. A reported `retryAfterSeconds` always stops the run. Respect the largest reported delay before a later run. There are no retries or fallbacks. Exit codes are 0 for success, 1 for any failed batch, 2 for invalid arguments and 130 for interruption.

For offline tests with temporary mock workers, run `python3.12 -I -B HyperHermesBenchmark.test.py`.
