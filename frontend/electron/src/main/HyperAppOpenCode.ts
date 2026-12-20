import { hyperOpenCodeId as model, type HyperEffort } from '@shared/HyperModels';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { runPowerShell } from './powershell';

const unavailable = 'Install the OpenCode CLI to build Hyper-Apps.';
const timedOut = 'OpenCode timed out. Please try again.';
const failed = 'OpenCode could not complete this build. Check your connection and try again.';

function openCodeBinary() {
  // npm's Windows shim needs a shell. Launch its native binary directly instead.
  if (process.platform === 'win32' && process.env.APPDATA) {
    const npm = path.join(process.env.APPDATA, 'npm/node_modules/@opencode/cli/bin/opencode.exe');
    if (existsSync(npm)) return npm;
  }
  return process.platform === 'win32' ? 'opencode.exe' : 'opencode';
}

function configured(options: { id: string; currentValue: string }[], effort: HyperEffort) {
  const value = (id: string) => options.find(o => o.id === id)?.currentValue;
  return value('mode') === 'hyperapp' && value('model') === model && value('effort') === effort;
}

/** Machine policy can load plugins before ACP starts (even during "debug config"). Never
 * override those settings or launch the CLI when their absence cannot be established. */
async function unmanagedOpenCode(): Promise<boolean> {
  if (process.platform === 'win32') {
    const result = await runPowerShell({
      timeoutMs: 8000,
      script: String.raw`
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetPathRoot([Environment]::SystemDirectory)
foreach ($dir in @((Join-Path $root 'ProgramData'), [Environment]::GetFolderPath('CommonApplicationData'), $env:ProgramData)) {
  if ($dir -and (Test-Path -LiteralPath (Join-Path $dir 'opencode'))) { exit 1 }
}
$base = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine', 'Registry64')
$key = $base.OpenSubKey('SOFTWARE\Policies\opencode')
if ($key -and ($key.GetValueNames() -contains 'Config')) { exit 1 }
Write-Output 'clear'`,
    });
    return result.exitCode === 0 && result.stdout.trim() === 'clear';
  }
  const sources = process.platform === 'darwin' ? [
    '/Library/Application Support/opencode',
    '/Library/Managed Preferences/ai.opencode.managed.plist',
    path.join('/Library/Managed Preferences', userInfo().username, 'ai.opencode.managed.plist'),
  ] : ['/etc/opencode'];
  for (const source of sources) {
    try { await lstat(source); return false; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false; }
  }
  return true;
}

/** The agent's tool policy does not cover plugins. Keep both OpenCode's profile and its service
 * discovery in the fresh scratch space. Do not scan ancestor projects, even when TEMP is in one. */
function hyperAppEnvironment(home: string): NodeJS.ProcessEnv {
  const system = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(WINDIR|SystemRoot|Path|LANG)$/i.test(key)));
  // OpenCode Free expects a tool-capable agent. Even a scratch config read asks this client, which refuses.
  const permission = { '*': 'deny', read: { '*': 'deny', 'opencode.json': 'ask' } };
  return {
    ...system,
    HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'roaming'), LOCALAPPDATA: path.join(home, 'local'),
    TEMP: home, TMP: home, TMPDIR: home,
    XDG_CONFIG_HOME: path.join(home, 'config'), XDG_CACHE_HOME: path.join(home, 'cache'),
    XDG_DATA_HOME: path.join(home, 'data'), XDG_STATE_HOME: path.join(home, 'state'),
    XDG_RUNTIME_DIR: path.join(home, 'run'),
    OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_DISABLE_CLAUDE_CODE: '1',
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      model, small_model: model, share: 'disabled', snapshot: false, permission, default_agent: 'hyperapp',
      agent: { hyperapp: { mode: 'primary', description: 'Generate OpenUI directly. Do not use tools.', permission } },
    }),
  };
}

/** A fresh OpenCode ACP session for each generation. No user prompt on the command line, no project access. */
export async function streamHyperAppOpenCode(prompt: string, onDelta: (text: string) => void, signal: AbortSignal, effort: HyperEffort = 'xhigh'): Promise<void> {
  const incompatible = `OpenCode could not select Nemotron 3.5 Super VL Free with ${effort === 'xhigh' ? 'Extra High' : effort} effort. Update OpenCode and try again.`;
  signal.throwIfAborted();
  if (!await unmanagedOpenCode().catch(() => false)) {
    throw new Error('Hyper-Apps cannot verify an isolated OpenCode setup. Ask your administrator to check machine-wide OpenCode settings.');
  }
  const cwd = await mkdtemp(path.join(tmpdir(), 'hypertask-app-'));
  try {
    signal.throwIfAborted();
    const env = hyperAppEnvironment(cwd);
    const child = spawn(openCodeBinary(), ['acp'], { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    await new Promise<void>((resolve, reject) => {
      let sessionId = '', expected = '', length = 0, closing = false;
      let error: Error | undefined;
      const send = (message: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
      const request = (id: string, method: string, params: object) => {
        expected = id;
        send({ id, method, params });
      };
      const abort = () => finish(signal.reason?.name === 'TimeoutError' ? timedOut : 'Build cancelled.');
      let timer = setTimeout(() => finish(timedOut), 180_000);

      function finish(problem?: string) {
        if (closing) return;
        closing = true;
        if (problem) error = new Error(problem);
        signal.removeEventListener('abort', abort);
        clearTimeout(timer);
        timer = setTimeout(() => child.kill('SIGKILL'), 1500);
        if (sessionId && child.stdin.writable) {
          if (problem) send({ method: 'session/cancel', params: { sessionId } });
          request('delete', 'session/delete', { sessionId });
        } else child.stdin.end();
      }

      child.on('error', () => finish(unavailable));
      child.stdin.on('error', () => finish(failed));
      child.on('close', () => {
        signal.removeEventListener('abort', abort);
        clearTimeout(timer);
        if (closing && !error) resolve();
        else reject(error ?? new Error(failed));
      });
      const lines = createInterface({ input: child.stdout });
      lines.on('error', () => finish(failed));
      lines.on('line', line => {
        try {
          const msg = JSON.parse(line);
          if (msg.method && msg.id != null) {
            if (msg.method === 'session/request_permission') send({ id: msg.id, result: { outcome: { outcome: 'cancelled' } } });
            return finish('Hyper-Apps cannot access OpenCode tools. Describe an app that runs locally.');
          }
          if (closing) {
            if (msg.id === expected) child.stdin.end();
            return;
          }
          if (msg.method === 'session/update' && expected === 'build' && msg.params.sessionId === sessionId) {
            const update = msg.params.update;
            if (update.sessionUpdate === 'config_option_update' && !configured(update.configOptions, effort)) return finish(incompatible);
            if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
              const text = update.content.text;
              if (typeof text !== 'string' || (length += text.length) > 64_000) return finish('Try building a smaller app.');
              try { onDelta(text); } catch (cause) { finish(cause instanceof Error ? cause.message : failed); }
            }
            return;
          }
          if (msg.id !== expected) return;
          if (msg.error?.data?.status === 429) return finish('OpenCode Free usage limit reached. Please try again later.');
          if (!msg.result) return finish(expected === 'build' ? failed : incompatible);
          switch (expected) {
            case 'init': return request('new', 'session/new', { cwd, mcpServers: [] });
            case 'new':
              sessionId = msg.result.sessionId;
              if (typeof sessionId !== 'string' || !sessionId) return finish(incompatible);
              return request('model', 'session/set_config_option', { sessionId, configId: 'model', value: model });
            case 'model': return request('effort', 'session/set_config_option', { sessionId, configId: 'effort', value: effort });
            case 'effort':
              if (!configured(msg.result.configOptions, effort)) return finish(incompatible);
              return request('build', 'session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] });
            case 'build': return finish(msg.result.stopReason === 'end_turn' && length ? undefined : failed);
          }
        } catch {
          finish(failed);
        }
      });
      signal.addEventListener('abort', abort, { once: true });
      request('init', 'initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'HyperTask', version: '1' } });
    });
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }).catch(() => {});
  }
}
