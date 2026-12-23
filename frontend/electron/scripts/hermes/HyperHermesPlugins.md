# HyperTask Hermes extension trials

The baseline has zero optional extensions. Stage **one plugin per new account and role root** on an isolated worker, using synthetic data. Nothing here starts Hermes chat, a gateway, a model, or an extension. Never aim this at a personal installation. Use a dedicated OS identity, a trusted private parent directory, and an expendable **separate** editable checkout and venv of [Hermes v1.0.8](https://github.com/NousResearch/hermes-agent/tree/a6a705983d77be85fa50121eb5f7768f4f6c321d) per trial. Hermes can reconcile the checkout's Python environment even on a disabled install.

Use Python 3.12 or newer. From this directory in PowerShell, adjust the worker paths for your host and run

```powershell
$py = 'D:\worker\hermes-agent\.venv\Scripts\python.exe'
$git = 'C:\Program Files\Git\cmd\git.exe'
$root = 'D:\worker\trials\account-a-trace-1'
& $py -I -B ./HyperHermesPlugins.py list
& $py -I -B ./HyperHermesPlugins.py stage hermes_otel --root $root --git $git --prepare-pm
& $py -I -B ./HyperHermesPlugins.py verify hermes_otel --root $root
& $py -I -B ./HyperHermesPlugins.test.py
```

Only `stage` needs the runtime and network. Use a worker without an administrator-managed Hermes layer (`/etc/hermes` on POSIX or `HERMES_MANAGED_DIR`) for staging and activation. The required `--prepare-pm` flag authorizes downloads of Hermes's own pinned Python, uv and package manager dependencies into the trial root. Every fresh root needs them. In v1.0.8 even `hermes pm status` provisions and launches that interpreter. Staging runs it before the plugin install and stops on failure. Plugin dependencies and activation remain separate approvals.

The CLI checks the source from `hermes plugins search NAME --json`, runs `hermes plugins install NAME --ref FULL_SHA --no-deps --no-enable` and checks `hermes plugins list --user --json`. A catalog entry resolves to `repo#subdir` for a nested plugin. This retains Hermes's scanner and removal policy. The lock wins over newer catalog commits. If Hermes refuses a pin, review the cause and use a fresh root. Never force or bypass a removal. Require exit code zero.

`verify` is an offline check of the **pre-activation** stage, including its receipt, settings, source, full revision, detached HEAD where present, and every plugin file. A matching source hash and `disabled` status do not prove the plugin can load or register. Recheck the catalog before any trial because offline verification cannot detect new withdrawals.

For lock updates, review upstream code, license, manifest name/version, dependencies and permissions. Hash the pinned plugin directory by sorted POSIX relative path, feeding SHA-256 each UTF-8 path, NUL and raw SHA-256 of its bytes. Exclude the root `.git` and generated `.hermes-catalog.json`. No link entries. The lock covers plugin sources only.

## Operator-only activation

Start with an empty worker environment. Set `HOME` and `USERPROFILE` to the new root, `HERMES_HOME` to the returned `home` (a named profile), private app-data and temp paths under the root, and only trusted executable directories on `PATH`. Keep `HERMES_DISABLE_LAZY_INSTALLS=1` and `HERMES_ENABLE_PROJECT_PLUGINS=0`. Do not clone profiles, import logins, forward host sockets or inherit exporter variables. Prebuild and approve an exact dependency set separately. Block network and host access except approved destinations. Keep HyperTask approvals independent of plugin controls.

After review, apply the role settings below **before** any session. Where allowed, enable just the staged ID with `hermes plugins enable ID --no-allow-tool-override` under that worker environment. Check `hermes plugins list --user --json` again. Stop on unexpected dependency, tool, permission or identity changes. Use the dedicated runtime's `hermes` executable throughout.

| Profile / plugin ID | Trial recipe |
| --- | --- |
| Router · `advanced-delegation` | Merge the fragment below into profile `config.yaml`. Use `model_map` only. Keep profile routes and unqualified fallbacks off. |
| Desktop · `cua-spaces` | Preinstall Cua. Set `plugins.entries.cua-spaces.settings` to `{"space":"approved-local-id","on":"local","desktop":false}` and `terminal.backend` to `cua`. Substitute a verified existing local Linux Space ID. `on` only governs creation. Verify its identity before input and reject cloud or host fallback. |
| Sandbox · `openshell` | Preprovision the approved OpenShell runtime on Windows 11 or Linux. Run `hermes sandbox check`, then `hermes sandbox on` and `hermes sandbox status`. Verify host listener denial separately, especially on Windows. Never move keys. End with `hermes sandbox off`. |
| Recall · `hermes-lcm-x` | Set `context.engine` to `lcm-x`. Keep staged embedding, reranking and sender capture switches off. Use `lcm_doctor` and prove deletion of local history and large outputs. Redaction cannot guarantee secrecy. |
| Observer · `hermes_otel` | Keep `content_capture: "off"` in `hermes_otel.yaml` with no backends, commands, targets, errors or logs. The local store defaults to on even with no backends. Inspect any local records for leakage. For an exporter-free trial, also set `local_store: false` before registration and expect no capture hooks. |
| Office · `office-desk` | Before registration, explicitly approve and preinstall the Python dependencies in `plugin.yaml`, including `paper-docx`, `paper-pptx` and `paper-xlsx`. Set `plugins.entries.office-desk.settings.folders` to a list of absolute scratch folders. Mount copies only. Enforce read boundaries outside the plugin. Test backup and revert. |
| Conversion · `tabella` | Leave the portable plugin disabled. Its `mcp.json` also advertises HTTP. Register only a manual `mcp_servers.tabella` with `command` set to a dedicated Python, `args` containing the absolute staged `mcp_server.py` and `env.DOCS_VENV_PYTHON` pointing to an existing prebuilt interpreter to avoid bootstrap. Use the MCP tool `doc_create_document` for creation. Isolate Pandoc, TeX and OCR. |
| Team · `crew` | Limit this trial to `/crew-status`. Selecting a lineup can launch `install.py` in the background and clone credentials. Defer team runs until separately provisioning and verifying every role with inheritance off and approving proof commands in a disposable sandbox. |
| Guard · `airlock` | Keep the default in-process enforce policy. Check `hermes airlock status` and `hermes airlock demo`, then test synthetic untrusted input and delegation with a human approver. |
| Workflow · `hermes-workflows` | On native Windows, `stage` and `verify` work while disabled and return an `activation_warning`. Version 2.7.0 imports `fcntl` unconditionally at load time. Windows lacks this module. Stage a fresh trial on an isolated Linux worker for activation. Begin with `workflow {"action":"list"}`. Require operator gates only, no machine commands. Before disable, call `workflow {"action":"stop","run_id":"<id>"}` per run and verify detached runners and the cron watchdog have stopped. |

## Model admission and rollback

Require independently verified **≥120,000 tokens** on the parent, every delegate, fallback and auxiliary model. Reject unknown capacity or a smaller endpoint limit. The following example uses placeholder IDs. The command validates supplied capacities and prints JSON for `delegation.backends.model_map` and `model_overrides`, with the first route as default. It cannot measure a server or enforce admission outside this fragment.

```powershell
& $py -I -B ./HyperHermesPlugins.py routes --route fast custom:lab model-a 120000 --route deep custom:lab model-b 256000
```

Stop work, revoke grants, stop any worker services, revert backend selections, then run `hermes plugins disable ID` and `hermes plugins remove ID`. Verify absence, remove manual MCP settings and retire the disposable environment under the account's retention policy. Route new work back to the clean baseline.
