# HyperTask weekly report pilot

This opt-in command runs a synthetic snapshot through Hermes Kanban and the existing HyperTask PowerPoint tools. It does not change the default bot, contact HyperCloud or open a personal profile. Never point the pilot at an existing Hermes home. Keep the entire run directory private. It includes the input, local agent history, receipts and draft.

## Prepare an isolated Windows worker

Use a disposable standard-user VM, with no personal accounts, shared drives, shared clipboard or host credentials. After setup, allow access only to the local inference service. Profile paths and tool selection limit accidental access. The VM provides OS isolation. Keep optional plugins and computer control out of this baseline.

From a checkout with the Electron dependencies installed, use Node 26, Git, uv and a fresh source install of [Hermes v1.0.8](https://github.com/NousResearch/hermes-agent/releases/tag/v1.0.8). Keep the upstream source and its [license](https://github.com/NousResearch/hermes-agent/blob/v1.0.8/LICENSE) intact. We do not distribute Hermes or its credentials.

```powershell
Set-Location frontend/electron
$env:HYPER_HERMES_SOURCE = Join-Path (Get-Location) '.cache/worker/hermes-agent'
git -c core.longpaths=true clone --depth 1 --branch v1.0.8 --single-branch https://github.com/NousResearch/hermes-agent.git $env:HYPER_HERMES_SOURCE
if ((git -C $env:HYPER_HERMES_SOURCE rev-parse HEAD) -ne 'a6a705983d77be85fa50121eb5f7768f4f6c321d') { throw 'Unexpected Hermes commit' }
uv sync --directory $env:HYPER_HERMES_SOURCE --frozen --no-dev --python 3.14
```

The runtime checks the source commit and rejects tracked changes. Treat the installation, Python environment, operating system PATH and local inference service as trusted. The pilot doesn't attest third-party binaries.

## Exercise the workflow

In the same shell, select the actual ID of an approved tool-calling model. The local OpenAI-compatible server must advertise its usable window in `GET /v1/models` as `max_model_len`. Require at least **120,000 tokens per concurrent slot**. Missing or smaller limits stop gateway startup. The three roles share this route, with up to two concurrent collectors and four running cards total. Give each run a new private directory.

```powershell
$cli = 'scripts/hermes/HyperHermesPilot.mjs'
$job = Join-Path (Get-Location) '.cache/worker/week-1'
@{
  revision = 'week-1'
  language = 'en'
  route = @{ model = 'replace-with-served-id'; port = 8000; contextWindow = 120000 }
  projects = @(1..100 | ForEach-Object {
    @{ id = 'P-{0:D3}' -f $_; name = "Project $_"; summary = "Update $_ approved" }
  })
} | ConvertTo-Json -Depth 5 | Set-Content -Encoding utf8 -LiteralPath "$job.json"
node $cli submit $job "$job.json"
node $cli gateway $job
```

Use PowerShell 7 for UTF-8 JSON. One hundred projects produce ten collector cards, one verifier and one writer. The gateway runs in the foreground. In a second shell with the same source path and working directory, run `node scripts/hermes/HyperHermesPilot.mjs collect .cache/worker/week-1`. While work is outstanding, it reports card status. Once complete, it validates the handoffs, generates and reopens the deck, checks the board again and publishes only `weekly-report.pptx` in the run directory. Stop the foreground gateway with Ctrl+C when finished. No external delivery occurs.

- Repeat `submit` with the identical snapshot after interrupted admission. A different input needs a new directory. Restart the foreground gateway for a resumed board. Never run two dispatchers on the same home.
- Use `cancel` in place of `collect` to retire a pending job. Stop the foreground gateway as well. Cancellation is durable even if archiving fails. Retry `cancel` to reconcile it. Never repurpose that directory.
- A conflicting file, changed profile, invalid handoff or changed attempt stops collection. Preserve the failed run for inspection. Use fresh state to test another revision.
- The job directory is the submission identity. Run one host command at a time alongside the gateway. A busy journal means another command owns the run. The CLI is for trusted operators and synthetic inputs only.

## Verify without inference

From `frontend/electron`, set `$env:HYPER_HERMES_TEST_SOURCE = $env:HYPER_HERMES_SOURCE` and run `npm test -- src/main/HyperHermesPilot.test.ts src/main/HyperHermesPilot.integration.test.ts`. The integration test uses the real pinned board with synthetic summaries and a temporary home. It never starts a gateway or contacts a model.
