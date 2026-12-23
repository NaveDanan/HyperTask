# HyperTask desktop Hermes trial

**Synthetic examples only.** Both routes can send the text after `/hermes` outside the desktop. Never send personal or confidential information, credentials, private work or real project data. Read the terms with the owner before enabling the pilot.

The trial is off by default. It covers one signed-in HyperTask account and one bot’s direct desktop chat. Keep the normal model and workflows in place. Do not switch production traffic to the pilot.

## Prepare the desktop

1. On Linux or in the Windows WSL distribution named `Ubuntu`, follow the [worker guide](../scripts/hermes/HyperHermesWorker.md) to prepare and verify the sandbox and bundle. Keep the reviewed `HyperHermesWorker.py` and its companion files together. Use deployment-controlled paths that bots and other users cannot change. HyperTask does not install the worker.
2. Choose a dedicated test bot. Copy its exact ID without `@` (1–32 lowercase letters, digits or hyphens). The binding follows the ID, so disable the pilot before deleting or reusing that bot.
3. Obtain the full account key locally from the trusted profile. [HyperBotsHub](../src/main/HyperBotsHub.ts) computes the lowercase SHA-256 hex digest of the UTF-8 bytes of `JSON.stringify([profile.userAuthType, profile.id.toString(), profile.email])`. Use the numeric auth type, decimal ID string and exact email as the native core returns them. The 32-character state directory name is only a prefix. Keep the profile and key local.
4. Quit HyperTask completely, including the tray. Set the following variables and choose one route below for the desktop main process. Start a fresh instance.

| Variable | Value |
| --- | --- |
| `HYPER_HERMES_DESKTOP` | `1` |
| `HYPER_HERMES_OWNER_KEY` | The full 64-character account key |
| `HYPER_HERMES_BOT_ID` | The selected bot ID |
| `HYPER_HERMES_BUNDLE` | Absolute Linux bundle directory on both platforms, for example `/opt/hyper-hermes/bundle` |

### OpenCode free trial

[OpenCode’s policy for Nemotron 3.5 Super VL Free](https://opencode.ai/docs/console/models/#privacy) limits this endpoint to trials. NVIDIA logs use for security and product improvement. After the owner accepts those terms, set `HYPER_HERMES_CONSENT=send-current-text-to-opencode-free` and `HYPER_HERMES_SCRIPT` to an absolute Linux path such as `/opt/hyper-hermes/HyperHermesWorker.py`. This selects `nemotron-3.5-super-vl-free`. No API key is required.

HyperTask runs `/usr/bin/python3 -I -B <script> --bundle <bundle>`. Windows uses the system `wsl.exe` with `--distribution Ubuntu --exec` and the same arguments. Use Linux paths such as `/mnt/...` even on Windows.

### Loopback proxy

Verify who controls the local proxy and where it forwards requests. The worker sends completions to `http://127.0.0.1:8317/v1/chat/completions` for `gpt-4.1-2025-04-14`. The proxy may forward the text to an external provider. Before opting in, verify that this deployment accepts at least 120,000 prompt tokens using synthetic data. The proxy may advertise only the model ID. After the owner agrees, set `HYPER_HERMES_CONSENT=send-current-text-to-loopback`.

- Set `HYPER_HERMES_SCRIPT` and `HYPER_HERMES_KEY_FILE` to absolute paths on the host where the proxy is listening. Use a private, access-controlled key file outside the workspace. Put only its path in the environment. The Python worker reads the file. Keep the key out of chat, arguments, logs and source control.
- On Windows, use native paths such as `C:\HyperTrial\HyperHermesWorker.py` and `C:\Private\proxy.key`. Set `HYPER_HERMES_PYTHON` to the trusted absolute path of `python.exe`. This interpreter runs the worker on Windows, where it can reach Windows loopback. The worker starts the sandbox in WSL. The bundle path remains a Linux path.
- On Linux, use absolute Linux paths. The interpreter is always `/usr/bin/python3`. Both hosts pass `-I -B <script> --bundle <bundle> --loopback-key-file <key-file>` directly to the interpreter.

## Try one turn

In the focused HyperTask window, open the designated bot’s direct chat. Type `/hermes Count two stars ⭐⭐`. The native confirmation names the selected route and defaults to **Cancel**. Choose **Send synthetic text** only for a request you just typed and intend to share. Cancelling stops external submission. The local chat can still record the request and a failed run.

The only request fields on stdin are the current text after the command (1–4,000 characters) and the selected route’s fixed model ID. The worker adds its own system prompt. HyperTask sends no account identifiers, history, bot instructions, attachments, desktop tools or credential values to the worker. Groups, scheduled jobs, shared runs and hand-offs cannot invoke the trial.

The desktop accepts up to 8,000 characters of reply text for the exact model and a reported context of at least 120,000 tokens. The 150-second deadline includes confirmation. Stopping the run, changing accounts or quitting cancels pending work and discards late replies. Stopping cannot recall data already transmitted. On failure, check the account, bot, paths, sandbox and trial availability. There is no automatic retry or fallback. To disable the pilot, quit fully, remove the variables and relaunch.

## Verify offline

From `frontend/electron`, run `npm test -- src/main/HyperHermesDesktop.test.ts`. With the companion runtime installed, set `HYPER_HERMES_TEST_LAUNCHER=1` for `npm test -- src/main/HyperHermesDesktop.integration.test.ts`. On Windows, also set `HYPER_HERMES_TEST_PYTHON` to the absolute path to a trusted native `python.exe`. These tests exercise both launchers using a temporary Python fixture. They need no provider, key file or deployment flags.
