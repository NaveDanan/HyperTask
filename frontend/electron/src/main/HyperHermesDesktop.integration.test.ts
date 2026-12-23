import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { HyperBotsTools } from './HyperBotsConnectors';
import { HyperBotsRuntime } from './HyperBotsRuntime';
import { HyperBotsStore } from './HyperBotsStore';
import { createHyperHermesDesktop } from './HyperHermesDesktop';

// Uses the real launcher and direct-chat runtime. The temporary script has no provider or network dependency.
it.runIf(process.env.HYPER_HERMES_TEST_LAUNCHER === '1').each(['opencode-free', 'loopback'])('answers a direct /hermes post through the %s launcher', async route => {
  const dir = await mkdtemp(join(tmpdir(), 'hyper hermes '));
  const script = join(dir, 'HyperHermesWorker.py');
  const loopback = route === 'loopback', model = loopback ? 'gpt-4.1-2025-04-14' : 'nemotron-3.5-super-vl-free';
  const keyFile = join(dir, 'nonexistent key file');
  const flags = loopback ? ['--loopback-key-file', keyFile] : [];
  try {
    await writeFile(script, `import json, os, sys
assert sys.flags.isolated and sys.flags.dont_write_bytecode
assert sys.argv[1:] == ['--bundle', '/opt/test bundle'] + ${JSON.stringify(flags)}
assert 'HYPER_HERMES_OWNER_KEY' not in os.environ
request = json.loads(sys.stdin.buffer.read().decode('utf-8'))
assert request == {'text': 'Count two stars ⭐⭐', 'model': '${model}'}
print(json.dumps(dict(model=request['model'], contextWindow=120000, text='Two ⭐', inferenceMs=1, inputTokens=5, outputTokens=2)))
`);
    const root = process.env.SystemRoot;
    const path = process.platform === 'win32' && !loopback ? execFileSync(join(root!, 'System32', 'wsl.exe'),
      ['--distribution', 'Ubuntu', '--exec', '/usr/bin/wslpath', '-a', script], { encoding: 'utf8', windowsHide: true }).trim() : script;
    const user = { key: 'a'.repeat(64), userId: '1' };
    const consent = vi.fn(async () => true);
    const pilot = createHyperHermesDesktop(async () => user, consent, { env: {
      SystemRoot: root, HYPER_HERMES_DESKTOP: '1', HYPER_HERMES_CONSENT: 'send-current-text-to-' + route,
      HYPER_HERMES_PYTHON: process.env.HYPER_HERMES_TEST_PYTHON, HYPER_HERMES_KEY_FILE: keyFile,
      HYPER_HERMES_OWNER_KEY: user.key, HYPER_HERMES_BOT_ID: 'scout', HYPER_HERMES_SCRIPT: path, HYPER_HERMES_BUNDLE: '/opt/test bundle',
    } });
    const store = new HyperBotsStore(null), complete = vi.fn(), defaultModel = vi.fn(async () => null);
    const runtime = new HyperBotsRuntime({ store, engine: { complete }, tools: new HyperBotsTools([]), defaultModel, ...pilot?.forOwner(user.key) });
    const roomId = 'dm-scout';
    store.addMessage({ roomId, clientMessageId: randomUUID(), author: { kind: 'user' }, text: 'Private history', model: null, runId: null, hop: 0 });
    await runtime.post({ roomId, clientMessageId: randomUUID(), text: '/hermes Count two stars ⭐⭐', templateChat: true });
    await runtime.idle();
    expect(consent).toHaveBeenCalledOnce();
    expect(store.listMessages(roomId).at(-1)).toMatchObject({ text: 'Two ⭐', author: { kind: 'bot', botId: 'scout' }, model });
    expect(defaultModel).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    await runtime.stop();
  } finally { await rm(dir, { recursive: true, force: true }); }
});
