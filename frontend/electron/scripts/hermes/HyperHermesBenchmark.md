# HyperTask Hermes concurrency benchmark

Use Linux or WSL and the trusted worker's Python 3.12 interpreter. Prepare the worker and bundle separately. From this directory, substitute their absolute paths below. The benchmark runs the supplied script as your user and **makes live requests** through it. Use only the approved keyless OpenCode worker for `nemotron-3.5-super-vl-free`.

```sh
python3.12 -I -B HyperHermesBenchmark.py \
  --worker /opt/hermes/HyperHermesWorker.py --bundle /opt/hermes/bundle \
  --levels 1,2 --timeout 180
```

The defaults spend up to three requests. Choose strictly increasing levels from 1 through 8. For example, `--levels 1,2,4` spends up to seven. Each level starts a fresh process per agent with a distinct, deterministic code to echo. The timeout is per worker in seconds (1–600). The benchmark passes only a system path and locale in the environment.

Stdout contains one JSON object per completed level. Compare `requestsPerSecond` only across successful levels. It divides verified requests by batch wall time, including process startup. Median end-to-end latency, median worker inference time, minimum context window and token totals cover verified answers only. The window is worker-reported capacity (at least 120,000 tokens). These tiny probes measure one burst per level and do not test long prompts or sustained load.

Any failure makes that level's throughput null. Incorrect answers and timeouts allow the next requested level. All other failures, including quota or capacity errors, stop the run after the batch. A reported `retryAfterSeconds` always stops the run. Respect the largest reported delay before a later run. There are no retries or fallbacks. Exit codes are 0 for success, 1 for any failed batch, 2 for invalid arguments and 130 for interruption.

For offline tests with temporary mock workers, run `python3.12 -I -B HyperHermesBenchmark.test.py`.
