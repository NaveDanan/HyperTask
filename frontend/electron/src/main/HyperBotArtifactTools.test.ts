import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HyperArtifactBridge } from './HyperArtifactBridge';
import { HYPER_BOT_ARTIFACT_TOOL_NAMES, hyperBotArtifactTools } from './HyperBotArtifactTools';
import { hyperBotGenerateFile } from './HyperBotGenerateFiles';
import { HyperBotWorkspace } from './HyperBotWorkspace';

const dirs: string[] = [];
const signal = new AbortController().signal;

function fixtureRoot(): string {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hypertask-artifact-tools-test-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('hyperBotArtifactTools schemas & security invariants', () => {
  it('registers all 4 artifact tools with JSON Schema patterns free of nested character classes', () => {
    const workspace = new HyperBotWorkspace(fixtureRoot());
    const bridge = new HyperArtifactBridge();
    const tools = hyperBotArtifactTools(workspace, bridge);
    expect(tools.map(t => t.name)).toEqual([...HYPER_BOT_ARTIFACT_TOOL_NAMES]);

    const patterns: string[] = [];
    const collect = (value: unknown) => {
      if (!value || typeof value !== 'object') return;
      for (const [key, entry] of Object.entries(value)) {
        if (key === 'pattern' && typeof entry === 'string') patterns.push(entry);
        else collect(entry);
      }
    };
    for (const tool of tools) collect(tool.parameters);
    for (const pattern of patterns) {
      expect(pattern).not.toMatch(/\[\^?(?:\\.|[^\]\\])*(?<!\\)\[/);
    }
  });

  it('rejects unsafe Excel formulas, host image paths, macro extensions, and unknown projectIds before invoking Python', async () => {
    const workspace = new HyperBotWorkspace(fixtureRoot());
    const missingBridge = new HyperArtifactBridge({ runtimeDir: path.join(os.tmpdir(), 'never-called'), existsSync: () => false });
    const projectId = randomUUID();
    const tools = hyperBotArtifactTools(workspace, missingBridge, async id => id === projectId ? { id, name: 'Alpha' } : null);
    const createTool = tools.find(t => t.name === 'bot_artifact_create')!;
    const editTool = tools.find(t => t.name === 'bot_artifact_edit')!;

    // Unsafe Excel formula blocked before bridge call
    await expect(createTool.run(
      {
        name: 'bad.xlsx',
        format: 'xlsx',
        spec: {
          title: 'Bad',
          sheets: [{ name: 'S1', columns: [{ header: 'A' }], rows: [[{ formula: '=WEBSERVICE("https://evil")' }]] }],
        },
      },
      signal,
      null,
      { botId: 'scout', delivery: null },
    )).rejects.toThrow(/not permitted/i);

    // Host image path blocked before bridge call
    await expect(createTool.run(
      {
        name: 'bad.pdf',
        format: 'pdf',
        spec: {
          title: 'Bad',
          blocks: [{ type: 'image', path: 'C:/Windows/win.ini' }],
        },
      },
      signal,
      null,
      { botId: 'scout', delivery: null },
    )).rejects.toThrow(/invalid|safe file name/i);

    // Unknown projectId blocked cleanly
    await expect(createTool.run(
      {
        name: 'ok.pdf',
        format: 'pdf',
        projectId: randomUUID(),
        spec: { title: 'Test', blocks: [{ type: 'paragraph', text: 'Hi' }] },
      },
      signal,
      null,
      { botId: 'scout', delivery: null },
    )).rejects.toThrow(/not found|inaccessible/i);

    // Unavailable runtime fails with a clear structured refusal (never throws uncaught)
    await expect(createTool.run(
      {
        name: 'ok.pdf',
        format: 'pdf',
        spec: { title: 'Test', blocks: [{ type: 'paragraph', text: 'Hi' }] },
      },
      signal,
      null,
      { botId: 'scout', delivery: null },
    )).rejects.toThrow(/not installed/i);

    // Edit rejects invalid format/action combinations on parse()
    expect(() => editTool.parse({ format: 'pdf', action: 'xlsx_ops', inputName: 'a.pdf', operations: [{}] })).toThrow();
  });
});

/** A runtime that records each call with the replacements file it was given, and copies --input to --out. */
function recordingBridge(result: () => Record<string, unknown>) {
  const calls: { cli: string[]; replacements?: unknown }[] = [];
  const runArtifactCli = vi.fn(async (cli: string[]) => {
    const at = cli.indexOf('--replacements-json');
    calls.push({ cli, ...(at >= 0 && { replacements: JSON.parse(fs.readFileSync(cli[at + 1]!, 'utf8')) }) });
    if (cli.includes('--out')) fs.copyFileSync(cli[cli.indexOf('--input') + 1]!, cli[cli.indexOf('--out') + 1]!);
    return { ok: true as const, data: result(), stdout: '', stderr: '', exitCode: 0 };
  });
  return { bridge: { runArtifactCli } as unknown as HyperArtifactBridge, runArtifactCli, calls };
}

async function officeFixture(result: () => Record<string, unknown> = () => ({ ok: true, replacements: 1 })) {
  const workspace = new HyperBotWorkspace(fixtureRoot());
  const scope = { kind: 'bot', botId: 'scout' } as const;
  workspace.createInScope(scope, 'memo.docx', (await hyperBotGenerateFile({ name: 'memo.docx', format: 'docx', blocks: [{ type: 'paragraph', text: 'Total: x=1' }] })).bytes, 'docx');
  workspace.createInScope(scope, 'deck.pptx', (await hyperBotGenerateFile({ name: 'deck.pptx', format: 'pptx', slides: [{ title: 'Rate a=b' }] })).bytes, 'pptx');
  const fake = recordingBridge(result);
  const edit = hyperBotArtifactTools(workspace, fake.bridge).find(tool => tool.name === 'bot_artifact_edit')!;
  const run = async (input: Record<string, unknown>) => {
    const args = edit.parse({ destination: 'bot', ...input });
    const binding = await edit.bind!(args, signal, 'scout', { uploads: [] });
    return { binding, result: await edit.run(args, signal, binding.fingerprint, { botId: 'scout', delivery: null }) as { file: { name: string }; warnings: string[] } };
  };
  return { workspace, scope, edit, run, ...fake };
}

describe('bot_artifact_edit replace keeps the original and changes only the requested text', () => {
  it('sends docx and pptx replacements to Python as one JSON object, so old text containing "=" stays exact', async () => {
    const { run, calls } = await officeFixture();
    const replacements = { 'x=1': 'x=2', '--force': '-', 'a=b=c': '' };
    const docx = await run({ format: 'docx', action: 'replace', inputName: 'memo.docx', outputName: 'memo-v2.docx', replacements, metadata: { title: '-Draft' } });
    await run({ format: 'pptx', action: 'replace', inputName: 'deck.pptx', outputName: 'deck-v2.pptx', replacements, notes: [{ slide: 1, text: 'k=v' }] });
    expect(calls.map(call => call.cli.slice(0, 2))).toEqual([['docx', 'edit'], ['docx', 'review'], ['docx', 'pages'], ['pptx', 'edit']]);
    for (const call of calls.filter(call => call.cli[1] === 'edit')) {
      expect(call.replacements).toEqual(replacements);
      expect(call.cli).not.toContain('--replace');
      expect(call.cli.some(arg => arg.includes('x=1'))).toBe(false);
    }
    // A metadata value starting with "-" stays one option value; a notes value splits at the slide number only.
    expect(calls[0]!.cli).toContain('--title=-Draft');
    expect(calls[3]!.cli).toEqual(expect.arrayContaining(['--notes', '1=k=v']));
    // The owner approves the exact text changes.
    expect(docx.binding.card).toContainEqual({ label: 'Replace (3)', value: '"x=1" → "x=2"\n"--force" → "-"\n"a=b=c" → ""', long: true });
    expect(docx.result.file.name).toBe('memo-v2.docx');
    expect(docx.result.warnings).toEqual([]);
  });

  it('warns that longer text can reflow, and passes no replacements file when only notes change', async () => {
    const { run, calls } = await officeFixture();
    const longer = await run({ format: 'pptx', action: 'replace', inputName: 'deck.pptx', outputName: 'deck-v2.pptx', replacements: { 'a=b': 'a much longer rate label' } });
    expect(longer.result.warnings).toEqual([expect.stringMatching(/^1 replacement is longer than the original text: lines can wrap/)]);
    await run({ format: 'pptx', action: 'replace', inputName: 'deck.pptx', outputName: 'deck-v3.pptx', notes: [{ slide: 1, text: 'Speaker' }] });
    expect(calls[1]!.cli).not.toContain('--replacements-json');
  });

  it('still saves a Word edit whose review crashes, marked "not checked"; other formats are not reviewed', async () => {
    const { run, runArtifactCli, workspace, scope } = await officeFixture();
    const fallback = runArtifactCli.getMockImplementation()!;
    runArtifactCli.mockImplementation(async (cli: string[], ...rest: unknown[]) => cli[1] === 'review'
      ? { ok: false, code: 'unexpected_error', error: 'KeyError: b9' } as never
      : fallback(cli, ...(rest as [])));
    const docx = await run({ format: 'docx', action: 'replace', inputName: 'memo.docx', outputName: 'memo-v2.docx', replacements: { 'x=1': 'x=2' } });
    expect(workspace.listScope(scope).map(file => file.name)).toContain('memo-v2.docx');
    expect((docx.result as unknown as { review: unknown }).review).toMatchObject({
      status: 'not_checked', reason: 'The review failed: KeyError: b9', checks: { file: 'not_checked' },
      sha256: createHash('sha256').update(workspace.readInScope(scope, 'memo-v2.docx')).digest('hex'),
    });
    const review = runArtifactCli.mock.calls.find(([cli]) => cli[1] === 'review')![0];
    expect(review).toEqual(['docx', 'review', '--input', expect.stringMatching(/out-memo-v2\.docx$/), '--source', expect.stringMatching(/in-0-memo\.docx$/), '--mode', 'fill']);
    const pptx = await run({ format: 'pptx', action: 'replace', inputName: 'deck.pptx', outputName: 'deck-v2.pptx', replacements: { 'a=b': 'a=c' } });
    expect(pptx.result).not.toHaveProperty('review');
    expect(runArtifactCli.mock.calls.filter(([cli]) => cli[1] === 'review')).toHaveLength(1);
  });

  it('looks at the pages of a saved Word edit against its original, and the file stays saved whatever they show', async () => {
    const { run, runArtifactCli, workspace, scope } = await officeFixture();
    const fallback = runArtifactCli.getMockImplementation()!;
    let savedFirst = false;
    runArtifactCli.mockImplementation(async (cli: string[], ...rest: unknown[]) => {
      if (cli[1] !== 'pages') return fallback(cli, ...(rest as []));
      savedFirst = workspace.listScope(scope).some(file => file.name === 'memo-v2.docx');
      return { ok: true, data: { ok: true, version: 1, checked: true, renderer: 'libreoffice', counts: { fault: 1, unsure: 0 },
        findings: [{ level: 'fault', code: 'page_border_lost', page: null, message: 'The page border of the original is gone.', value: 'border' }] } } as never;
    });
    const docx = await run({ format: 'docx', action: 'replace', inputName: 'memo.docx', outputName: 'memo-v2.docx', replacements: { 'x=1': 'x=2' } });
    expect(savedFirst).toBe(true);
    const pages = runArtifactCli.mock.calls.find(([cli]) => cli[1] === 'pages')![0];
    expect(pages).toEqual(['docx', 'pages', '--input', expect.stringMatching(/out-memo-v2\.docx$/), '--source', expect.stringMatching(/in-0-memo\.docx$/), '--timeout', '90']);
    expect((docx.result as unknown as { review: unknown }).review).toMatchObject({
      checks: { pages: 'needs_review' }, pages: { looked: true, renderer: 'libreoffice' },
      findings: [expect.objectContaining({ level: 'fault', code: 'page_border_lost' })],
    });
  });

  it('saves nothing when the runtime did not find a requested text', async () => {
    let result: Record<string, unknown> = { ok: true, replacements: 2, replacement_counts: { 'x=1': 2 } };
    const { run, workspace, scope } = await officeFixture(() => result);
    const input = { format: 'docx', action: 'replace', inputName: 'memo.docx', outputName: 'memo-v2.docx', replacements: { 'x=1': 'x=2', Missing: 'Found' } };
    await expect(run(input)).rejects.toThrow(/Not found in the original, so nothing was saved: "Missing"\./);
    // An older runtime reports only a total.
    result = { ok: true, replacements: 0 };
    await expect(run(input)).rejects.toThrow(/Not found in the original.*"x=1", "Missing"/);
    expect(workspace.listScope(scope).map(file => file.name).sort()).toEqual(['deck.pptx', 'memo.docx']);
  });

  it('accepts templateId only for docx and pptx replace, never with a file input', () => {
    const edit = hyperBotArtifactTools(new HyperBotWorkspace(fixtureRoot()), new HyperArtifactBridge()).find(tool => tool.name === 'bot_artifact_edit')!;
    const base = { destination: 'bot', templateId: 'artifact-template-brand-report', replacements: { Old: 'New' } };
    expect(edit.parse({ ...base, format: 'docx', action: 'replace' })).toMatchObject({ templateId: 'artifact-template-brand-report' });
    expect(edit.parse({ ...base, format: 'pptx', action: 'replace' })).toMatchObject({ format: 'pptx' });
    expect(() => edit.parse({ ...base, format: 'docx', action: 'replace', inputName: 'memo.docx' })).toThrow(/not both/);
    expect(() => edit.parse({ ...base, format: 'docx', action: 'merge', inputNames: ['a.docx', 'b.docx'] })).toThrow(/templateId is only for action ..rewrite.. or ..replace.. on docx or pptx/);
    expect(() => edit.parse({ ...base, format: 'docx', action: 'accept_changes' })).toThrow(/templateId is only for action ..rewrite.. or ..replace.. on docx or pptx/);
    expect(() => edit.parse({ ...base, format: 'xlsx', action: 'recalc' })).toThrow(/templateId is only for action ..rewrite.. or ..replace.. on docx or pptx/);
    expect(() => edit.parse({ ...base, templateId: '../../etc', format: 'docx', action: 'replace' })).toThrow();
    // Without a source, the error names both ways to give one.
    expect(() => edit.parse({ destination: 'bot', format: 'docx', action: 'replace', replacements: { Old: 'New' } })).toThrow(/requires inputName \(or templateId for a saved template\)/);
  });
});

describe('bot_artifact_edit sets identical lines by position (N7)', () => {
  // A made-up letter with one placeholder line for the sender's phone and one for the recipient's.
  const lines = ['SENDER NAME', 'PHONE NUMBER', 'RECIPIENT NAME', 'PHONE NUMBER'];
  /** A runtime that numbers the lines like `blocks`, records each call with the files it was given, and copies --input to --out. */
  function lineBridge(counts: Record<string, number> = {}) {
    const calls: { cli: string[]; plan?: { source_sha256: string; edits: Array<{ id: string; text: string }> }; replacements?: unknown }[] = [];
    const file = (cli: string[], flag: string) => cli.includes(flag) ? JSON.parse(fs.readFileSync(cli[cli.indexOf(flag) + 1]!, 'utf8')) : undefined;
    const runArtifactCli = vi.fn(async (cli: string[]) => {
      const call = { cli, plan: file(cli, '--plan'), replacements: file(cli, '--replacements-json') };
      calls.push(call);
      if (cli.includes('--out')) fs.copyFileSync(cli[cli.indexOf('--input') + 1]!, cli[cli.indexOf('--out') + 1]!);
      const data = cli[1] === 'blocks'
        ? { ok: true, source_sha256: 'sha-of-source', render_backends: [], blocks: lines.map((text, index) => ({ id: `b${index + 1}`, part: 'word/document.xml', index, text, characters: text.length, body: true })) }
        : cli[1] === 'apply-blocks'
          ? { ok: true, changed_blocks: call.plan!.edits.map((edit: { id: string }) => edit.id) }
          : cli[1] === 'extract'
            ? { ok: true, text: `===== word/document.xml =====\n${lines.join('\n')}`, characters: 1 }
            : { ok: true, replacements: Object.values(counts).reduce((a, b) => a + b, 0), replacement_counts: counts };
      return { ok: true as const, data, stdout: '', stderr: '', exitCode: 0 };
    });
    return { bridge: { runArtifactCli } as unknown as HyperArtifactBridge, calls };
  }
  async function fixture(counts?: Record<string, number>) {
    const workspace = new HyperBotWorkspace(fixtureRoot());
    const scope = { kind: 'bot', botId: 'scout' } as const;
    workspace.createInScope(scope, 'letter.docx', (await hyperBotGenerateFile({ name: 'letter.docx', format: 'docx', blocks: lines.map(text => ({ type: 'paragraph' as const, text })) })).bytes, 'docx');
    const fake = lineBridge(counts);
    const [edit, inspect] = ['bot_artifact_edit', 'bot_artifact_inspect'].map(name => hyperBotArtifactTools(workspace, fake.bridge).find(tool => tool.name === name)!);
    const run = async (input: Record<string, unknown>) => {
      const args = edit!.parse({ format: 'docx', action: 'replace', inputName: 'letter.docx', outputName: 'letter-v2.docx', destination: 'bot', ...input });
      const binding = await edit!.bind!(args, signal, 'scout', { uploads: [] });
      return { binding, result: await edit!.run(args, signal, binding.fingerprint, { botId: 'scout', delivery: null }) as { file: { name: string }; changed: Record<string, unknown>; warnings: string[] } };
    };
    return { workspace, scope, edit: edit!, inspect: inspect!, run, ...fake };
  }
  const phones = [{ id: 'b2', text: '04-5550123' }, { id: 'b4', text: '03-5550145' }];

  it('gives two identical lines two different values in one call, from the ids the runtime numbered', async () => {
    const { run, calls } = await fixture();
    const { binding, result } = await run({ edits: phones });
    expect(calls.map(call => call.cli.slice(0, 2))).toEqual([['docx', 'blocks'], ['docx', 'apply-blocks'], ['docx', 'review'], ['docx', 'pages']]);
    // The plan names the source the ids were read from, so a changed source is refused instead of edited at the wrong line.
    expect(calls[1]!.plan).toEqual({ source_sha256: 'sha-of-source', edits: phones });
    expect(path.basename(calls[1]!.cli[calls[1]!.cli.indexOf('--out') + 1]!)).toBe('out-letter-v2.docx');
    expect(binding.card).toContainEqual({ label: 'Set lines (2)', value: 'Line b2 → "04-5550123"\nLine b4 → "03-5550145"', long: true });
    expect(result.file.name).toBe('letter-v2.docx');
    expect(result.changed).toEqual({
      summary: 'Set 2 lines by id exactly as given. All other text is unchanged. Describe only these changes to the owner.',
      lines: [{ id: 'b2', before: 'PHONE NUMBER', after: '04-5550123' }, { id: 'b4', before: 'PHONE NUMBER', after: '03-5550145' }],
    });
  });

  it('applies replacements for the other text after the line edits, in the same call', async () => {
    const { run, calls } = await fixture({ 'SENDER NAME': 1 });
    const { result } = await run({ edits: phones, replacements: { 'SENDER NAME': 'Noa Levin' }, metadata: { title: 'Letter to Omer' } });
    expect(calls.map(call => call.cli.slice(0, 2))).toEqual([['docx', 'blocks'], ['docx', 'apply-blocks'], ['docx', 'edit'], ['docx', 'review'], ['docx', 'pages']]);
    const between = calls[1]!.cli[calls[1]!.cli.indexOf('--out') + 1]!;
    expect(calls[2]!.cli[calls[2]!.cli.indexOf('--input') + 1]).toBe(between);
    // The read-back compares with the owner's file, so the lines set by id are read too.
    const original = calls[1]!.cli[calls[1]!.cli.indexOf('--input') + 1]!;
    expect(calls[3]!.cli[calls[3]!.cli.indexOf('--source') + 1]).toBe(original);
    expect(original).not.toBe(between);
    expect(calls[2]!.replacements).toEqual({ 'SENDER NAME': 'Noa Levin' });
    // The document title it also set is named, so the reply does not leave it out.
    expect(result.changed.summary).toMatch(/^Set 2 lines by id exactly as given\. Set document properties: title\. Replaced 1 requested text exactly as given \(1 place in the file\)\./);
    expect(result.changed).toMatchObject({ lines: [{ id: 'b2' }, { id: 'b4' }], changes: [{ before: 'SENDER NAME', after: 'Noa Levin', count: 1 }] });
  });

  it('saves nothing for a line id the file does not have', async () => {
    const { run, calls, workspace, scope } = await fixture();
    await expect(run({ edits: [{ id: 'b9', text: '04-5550123' }] })).rejects.toThrow(/The original has no line b9 \(its lines are b1 to b4\), so nothing was saved\./);
    expect(calls.map(call => call.cli[1])).toEqual(['blocks']);
    expect(workspace.listScope(scope).map(file => file.name)).toEqual(['letter.docx']);
  });

  it('saves nothing for a line outside the named parts', async () => {
    const { run, calls, workspace, scope } = await fixture({ 'SENDER NAME': 1 });
    await expect(run({ edits: phones, replacements: { 'SENDER NAME': 'Noa Levin' }, parts: ['word/header1.xml'] }))
      .rejects.toThrow(/Line b2 is in word\/document\.xml; Line b4 is in word\/document\.xml, outside the parts of this edit, so nothing was saved\./);
    expect(calls.map(call => call.cli[1])).toEqual(['blocks']);
    expect(workspace.listScope(scope).map(file => file.name)).toEqual(['letter.docx']);
  });

  it('lists the ids of the lines one replacement key changed, so each can get its own value', async () => {
    const { run, calls } = await fixture({ 'PHONE NUMBER': 2, 'SENDER NAME': 1 });
    const { result } = await run({ replacements: { 'PHONE NUMBER': '04-5550123', 'SENDER NAME': 'Noa Levin' } });
    expect(calls.map(call => call.cli[1])).toEqual(['edit', 'blocks', 'review', 'pages']);
    expect(result.changed).toMatchObject({
      sameTextOnSeveralLines: [{ text: 'PHONE NUMBER', ids: ['b2', 'b4'] }],
      note: expect.stringContaining('edits: [{id, text}]'),
    });
    // A key found once needs no ids, and the runtime is not asked for them.
    const once = await fixture({ 'SENDER NAME': 1 });
    expect((await once.run({ replacements: { 'SENDER NAME': 'Noa Levin' } })).result.changed).not.toHaveProperty('sameTextOnSeveralLines');
    expect(once.calls.map(call => call.cli[1])).toEqual(['edit', 'review', 'pages']);
  });

  it('shows the ids of repeated lines in an extract', async () => {
    const { inspect, calls } = await fixture();
    const read = await inspect.run(inspect.parse({ name: 'letter.docx', action: 'extract' }), signal, null, { botId: 'scout', delivery: null }) as { result: Record<string, unknown> };
    expect(read.result).toMatchObject({ repeatedLines: [{ text: 'PHONE NUMBER', ids: ['b2', 'b4'] }], repeatedLinesNote: expect.stringContaining('edits: [{id, text}]') });
    expect(calls.map(call => call.cli[1])).toEqual(['extract', 'blocks']);
  });

  it('refuses line edits that cannot be applied as given, before anything runs', () => {
    const edit = hyperBotArtifactTools(new HyperBotWorkspace(fixtureRoot()), new HyperArtifactBridge()).find(tool => tool.name === 'bot_artifact_edit')!;
    const base = { format: 'docx', action: 'replace', inputName: 'letter.docx', outputName: 'letter-v2.docx', destination: 'bot' };
    expect(edit.parse({ ...base, edits: phones })).toMatchObject({ edits: phones });
    // An empty list, as models often send for an unused field, counts as no line edits.
    expect(edit.parse({ ...base, edits: [], replacements: { 'SENDER NAME': 'Noa Levin' } })).toMatchObject({ edits: [] });
    expect(() => edit.parse({ ...base, edits: [] })).toThrow(/docx replace requires replacements, edits or metadata/);
    expect(edit.parse({ ...base, format: 'pptx', inputName: 'deck.pptx', outputName: 'deck-v2.pptx', edits: phones })).toMatchObject({ edits: phones });
    expect(() => edit.parse({ ...base, action: 'rewrite', edits: phones })).toThrow(/edits sets lines by id with action ..replace.. on docx or pptx only/);
    expect(() => edit.parse({ format: 'xlsx', action: 'recalc', inputName: 'a.xlsx', destination: 'bot', edits: phones })).toThrow(/edits sets lines by id/);
    expect(() => edit.parse({ ...base, edits: [phones[0], { id: 'b2', text: 'again' }] })).toThrow(/Each line id may appear once in edits: b2\./);
    expect(() => edit.parse({ ...base, edits: [{ id: 'b2', text: '04-5550123\n03-5550145' }] })).toThrow(/one nonblank line, without line breaks or tabs/);
    expect(() => edit.parse({ ...base, edits: [{ id: 'b2', text: '   ' }] })).toThrow(/one nonblank line/);
    expect(() => edit.parse({ ...base, edits: [{ id: 'line 2', text: 'x' }] })).toThrow();
    expect(() => edit.parse({ ...base, edits: [{ id: 'b2', text: 'Call PHONE NUMBER' }], replacements: { 'PHONE NUMBER': '04-5550123' } }))
      .toThrow(/contains the replacement key ..PHONE NUMBER../);
  });
});

describe('bot_artifact_inspect extract for Word and PowerPoint', () => {
  const extracted = (text: string) => () => ({ ok: true, input: path.join(os.tmpdir(), 'elsewhere', 'memo.docx'), text, characters: text.length });

  it('returns every editable Word and PowerPoint text in bounded parts, without PDF page fields', async () => {
    let text = '===== word/document.xml =====\nTotal: x=1\n\n===== word/footer1.xml =====\nPage footer';
    const { workspace, bridge, calls } = await officeFixture(() => extracted(text)());
    const inspect = hyperBotArtifactTools(workspace, bridge).find(tool => tool.name === 'bot_artifact_inspect')!;
    const run = (args: Record<string, unknown>) => inspect.run(inspect.parse(args), signal, null, { botId: 'scout', delivery: null }) as Promise<{ name: string; result: Record<string, unknown> }>;
    for (const name of ['memo.docx', 'deck.pptx']) {
      const read = await run({ name, action: 'extract' });
      expect(read).toMatchObject({ name, result: { text, textLength: text.length, offset: 0, nextOffset: null, characters: text.length } });
      expect(read.result).not.toHaveProperty('pageCount');
      expect(read.result).not.toHaveProperty('pages');
    }
    // Each Word or PowerPoint extract also reads the numbered lines (every line's id), by the command line edits use.
    expect(calls.map(call => call.cli.slice(0, 2))).toEqual([['docx', 'extract'], ['docx', 'blocks'], ['pptx', 'extract'], ['pptx', 'blocks']]);
    expect(calls.every(call => !call.cli.includes('--pages') && !call.cli.includes('--out'))).toBe(true);

    // A long extract is read in parts; the next call repeats the same name (Word has no pages to narrow).
    text = Array.from({ length: 120 }, (_, line) => `Line ${line}: exact text`).join('\n');
    const first = await run({ name: 'memo.docx', action: 'extract', maxChars: 1_000 });
    expect(first.result.truncated).toMatch(/again with action "extract", the same name, and offset: \d+ for the rest\.$/);
    const rest = await run({ name: 'memo.docx', action: 'extract', offset: first.result.nextOffset });
    expect(`${first.result.text}${rest.result.text}`).toBe(text);
  });

  it('refuses pages for Word or PowerPoint, other file types, and a call without exactly one source', async () => {
    const { workspace, bridge, scope, runArtifactCli } = await officeFixture(extracted('text'));
    workspace.createInScope(scope, 'notes.csv', Buffer.from('a,b\n1,2\n'), 'text');
    const inspect = hyperBotArtifactTools(workspace, bridge).find(tool => tool.name === 'bot_artifact_inspect')!;
    const run = (args: Record<string, unknown>) => inspect.run(inspect.parse(args), signal, null, { botId: 'scout', delivery: null });
    await expect(run({ name: 'memo.docx', action: 'extract', pages: '1' })).rejects.toThrow(/pages applies to a PDF extract only/);
    await expect(run({ name: 'notes.csv', action: 'extract' })).rejects.toThrow(/extract requires a \.pdf, \.docx, or \.pptx file/);
    expect(runArtifactCli).not.toHaveBeenCalled();
    expect(() => inspect.parse({ action: 'extract' })).toThrow(/exactly one/);
    expect(() => inspect.parse({ name: 'memo.docx', templateId: 'artifact-template-brand-report' })).toThrow(/exactly one/);
    expect(() => inspect.parse({ templateId: 'artifact-template-brand-report', projectId: randomUUID() })).toThrow(/remove projectId/);
  });
});

describe('hyperBotArtifactTools live end-to-end with vendored artifact-runtime', () => {
  it('fetches strict schemas via bot_artifact_schema', async () => {
    const workspace = new HyperBotWorkspace(fixtureRoot());
    const bridge = new HyperArtifactBridge();
    const tools = hyperBotArtifactTools(workspace, bridge);
    const schemaTool = tools.find(t => t.name === 'bot_artifact_schema')!;

    const res = await schemaTool.run({ kind: 'pdf' }, signal, null, { botId: 'scout', delivery: null }) as {
      kind: string;
      schema: Record<string, unknown>;
    };
    expect(res.kind).toBe('pdf');
    expect(res.schema).toMatchObject({ type: 'object', properties: { title: expect.any(Object), blocks: expect.any(Object) } });
  });

  it('creates, inspects, edits, and verifies PDF, DOCX, PPTX, and XLSX artifacts across bot and project scopes', async () => {
    const root = fixtureRoot();
    const workspace = new HyperBotWorkspace(root);
    const bridge = new HyperArtifactBridge();
    const projectId = randomUUID();
    const resolveProject = async (id: string) =>
      id === projectId ? { id, name: 'Q3 Operations' } : null;

    const tools = hyperBotArtifactTools(workspace, bridge, resolveProject);
    const createTool = tools.find(t => t.name === 'bot_artifact_create')!;
    const editTool = tools.find(t => t.name === 'bot_artifact_edit')!;
    const inspectTool = tools.find(t => t.name === 'bot_artifact_inspect')!;

    // 1. Create a PDF inside a dedicated project folder with render + verify in one call.
    const pdfCreated = await createTool.run(
      {
        name: 'brief.pdf',
        format: 'pdf',
        projectId,
        render: true,
        verify: true,
        spec: {
          title: 'Q3 Operations Brief',
          cover: false,
          blocks: [
            { type: 'heading', level: 1, text: 'Q3 Operations Brief' },
            { type: 'paragraph', text: 'All stations met the 18:00 readiness target.' },
            { type: 'table', header: ['Site', 'Rate'], rows: [['North', '94%'], ['South', '96%']] },
            { type: 'page_break' },
            { type: 'heading', level: 1, text: 'Next Steps' },
            { type: 'bullets', items: ['Expand evening coverage', 'Audit exceptions weekly'] },
          ],
        },
      },
      signal,
      null,
      { botId: 'scout', delivery: null },
    ) as { file: { name: string; projectId?: string; projectName?: string; modifiedAt?: string }; render?: { ok: boolean; pageCount: number }; verification?: { ok: boolean } };

    expect(pdfCreated.file).toMatchObject({
      name: 'brief.pdf',
      projectId,
      projectName: 'Q3 Operations',
      modifiedAt: expect.any(String),
    });
    expect(pdfCreated.render).toMatchObject({ ok: true, pageCount: 2 });
    expect(pdfCreated.verification).toMatchObject({ ok: true });
    expect(workspace.list('scout')).toEqual([]);
    expect(workspace.listScope({ kind: 'project', projectId }).map(f => f.name)).toEqual(['brief.pdf']);

    // 2. Inspect and rotate + split the project PDF via bot_artifact_edit (with bind card).
    const pdfInspect = await inspectTool.run(
      { name: 'brief.pdf', action: 'inspect', projectId },
      signal,
      null,
      { botId: 'scout', delivery: null },
    ) as { result: { page_count?: number; pages?: unknown } };
    expect(pdfInspect.result).toBeTruthy();

    const rotateBinding = await editTool.bind!(
      { format: 'pdf', action: 'rotate', inputName: 'brief.pdf', outputName: 'brief-rot.pdf', degrees: 90, pages: '1', projectId },
      signal,
      'scout',
    );
    expect(rotateBinding.destination).toBe('Project folder · Q3 Operations');
    expect(rotateBinding.card).toEqual(expect.arrayContaining([
      { label: 'Action', value: 'PDF · rotate' },
      { label: 'Output', value: 'files/brief-rot.pdf' },
    ]));

    const rotated = await editTool.run(
      { format: 'pdf', action: 'rotate', inputName: 'brief.pdf', outputName: 'brief-rot.pdf', degrees: 90, pages: '1', projectId },
      signal,
      rotateBinding.fingerprint,
      { botId: 'scout', delivery: null },
    ) as { file: { name: string; projectId?: string } };
    expect(rotated.file).toMatchObject({ name: 'brief-rot.pdf', projectId });

    const split = await editTool.run(
      { format: 'pdf', action: 'split', inputName: 'brief.pdf', pages: '1,2', projectId },
      signal,
      null,
      { botId: 'scout', delivery: null },
    ) as { files: { name: string; projectId?: string }[] };
    expect(split.files).toHaveLength(2);
    expect(split.files.every(f => f.projectId === projectId)).toBe(true);

    // 3. Create DOCX + edit via replace in bot scope (verify: false to keep test fast without spinning Word COM).
    const docxCreated = await createTool.run(
      {
        name: 'memo.docx',
        format: 'docx',
        verify: false,
        spec: {
          title: 'Receiving hours',
          blocks: [
            { type: 'heading', level: 1, text: 'Receiving hours' },
            { type: 'paragraph', text: 'Deliveries open at 8 a.m. on Monday.' },
          ],
        },
      },
      signal,
      null,
      { botId: 'scout', delivery: null },
    ) as { file: { name: string; projectId?: string } };
    expect(docxCreated.file.name).toBe('memo.docx');
    expect(docxCreated.file.projectId).toBeUndefined();

    const docxEdited = await editTool.run(
      {
        format: 'docx',
        action: 'replace',
        inputName: 'memo.docx',
        outputName: 'memo-revised.docx',
        replacements: { '8 a.m.': '9 a.m.' },
      },
      signal,
      null,
      { botId: 'scout', delivery: null },
    ) as { file: { name: string }; result: { replacements: number } };
    expect(docxEdited.file.name).toBe('memo-revised.docx');
    expect(docxEdited.result.replacements).toBe(1);
    const extractedDocx = await workspace.extract({ botId: 'scout', name: 'memo-revised.docx' }, signal);
    expect(extractedDocx.text).toContain('9 a.m.');

    // 4. Create PPTX with native chart + add slide via bot_artifact_edit.
    const pptxCreated = await createTool.run(
      {
        name: 'readout.pptx',
        format: 'pptx',
        verify: false,
        spec: {
          title: 'Pilot readout',
          slides: [
            { layout: 'title', title: 'Pilot readout', subtitle: 'Q3 results' },
            {
              layout: 'chart',
              title: 'Wait times dropped',
              chart: {
                type: 'line',
                categories: ['W1', 'W2', 'W3'],
                series: [{ name: 'Minutes', values: [12, 9, 6] }],
              },
            },
          ],
        },
      },
      signal,
      null,
      { botId: 'scout', delivery: null },
    ) as { file: { name: string } };
    expect(pptxCreated.file.name).toBe('readout.pptx');

    const pptxExpanded = await editTool.run(
      {
        format: 'pptx',
        action: 'add_slides',
        inputName: 'readout.pptx',
        outputName: 'readout-v2.pptx',
        slides: [{ layout: 'bullets', title: 'Next steps', bullets: [{ text: 'Roll out Monday' }] }],
      },
      signal,
      null,
      { botId: 'scout', delivery: null },
    ) as { file: { name: string }; result: { slides: number } };
    expect(pptxExpanded.file.name).toBe('readout-v2.pptx');
    expect(pptxExpanded.result.slides).toBe(3);

    // 5. Create XLSX with cross-sheet formulas + edit via xlsx_ops + export to_csv + csv_summarize.
    const xlsxCreated = await createTool.run(
      {
        name: 'tracker.xlsx',
        format: 'xlsx',
        verify: false,
        spec: {
          title: 'Pilot tracker',
          sheets: [
            {
              name: 'Inputs',
              columns: [{ header: 'Week', width: 14 }, { header: 'Orders', width: 12 }],
              rows: [['W1', 100], ['W2', 140]],
            },
            {
              name: 'Summary',
              columns: [{ header: 'Metric', width: 18 }, { header: 'Value', width: 14 }],
              rows: [['Total Orders', { formula: '=SUM(Inputs!B2:B3)' }]],
            },
          ],
        },
      },
      signal,
      null,
      { botId: 'scout', delivery: null },
    ) as { file: { name: string } };
    expect(xlsxCreated.file.name).toBe('tracker.xlsx');

    const xlsxEdited = await editTool.run(
      {
        format: 'xlsx',
        action: 'xlsx_ops',
        inputName: 'tracker.xlsx',
        outputName: 'tracker-v2.xlsx',
        operations: [
          { action: 'append', sheet: 'Inputs', rows: [['W3', 160]] },
          { action: 'set', sheet: 'Summary', cell: 'B2', formula: '=SUM(Inputs!B2:B4)' },
        ],
      },
      signal,
      null,
      { botId: 'scout', delivery: null },
    ) as { file: { name: string }; result: { rows_appended: number; cells_set: number } };
    expect(xlsxEdited.file.name).toBe('tracker-v2.xlsx');
    expect(xlsxEdited.result).toMatchObject({ rows_appended: 1, cells_set: 1 });

    const csvOut = await editTool.run(
      { format: 'xlsx', action: 'to_csv', inputName: 'tracker-v2.xlsx', sheet: 'Inputs', outputName: 'inputs.csv' },
      signal,
      null,
      { botId: 'scout', delivery: null },
    ) as { file: { name: string } };
    expect(csvOut.file.name).toBe('inputs.csv');

    const csvProfile = await inspectTool.run(
      { name: 'inputs.csv', action: 'csv_summarize', rows: 10 },
      signal,
      null,
      { botId: 'scout', delivery: null },
    ) as { result: { row_count: number; column_count: number } };
    expect(csvProfile.result).toMatchObject({ row_count: 3, column_count: 2 });
  });

  it('extracts exact Word and PowerPoint text and changes only the requested text, including old text containing "="', async () => {
    const workspace = new HyperBotWorkspace(fixtureRoot());
    const tools = hyperBotArtifactTools(workspace, new HyperArtifactBridge());
    const [create, edit, inspect] = ['bot_artifact_create', 'bot_artifact_edit', 'bot_artifact_inspect'].map(name => tools.find(tool => tool.name === name)!);
    const options = { botId: 'scout', delivery: null };
    await create!.run({ name: 'rates.docx', format: 'docx', verify: false, destination: 'bot', spec: { title: 'Rates', blocks: [
      { type: 'heading', level: 1, text: 'Rates' },
      { type: 'paragraph', text: 'Rate x=1 applies from Monday.' },
      { type: 'paragraph', text: 'Keep this line.' },
    ] } }, signal, null, options);
    await create!.run({ name: 'rates.pptx', format: 'pptx', verify: false, destination: 'bot', spec: { title: 'Rates', slides: [
      { layout: 'title', title: 'Rate x=1', subtitle: 'Keep this subtitle' },
    ] } }, signal, null, options);
    const extract = async (name: string) => ((await inspect!.run({ name, action: 'extract' }, signal, null, options)) as { result: { text: string } }).result.text;

    for (const format of ['docx', 'pptx'] as const) {
      const before = await extract(`rates.${format}`);
      expect(before).toContain('x=1');
      expect(before).toContain(format === 'docx' ? 'Keep this line.' : 'Keep this subtitle');
      const edited = await edit!.run({ format, action: 'replace', inputName: `rates.${format}`, outputName: `rates-v2.${format}`, replacements: { 'x=1': 'x=2' }, destination: 'bot' },
        signal, null, options) as { result: { replacement_counts: Record<string, number>; fidelity: { mode: string } } };
      expect(edited.result.replacement_counts['x=1']).toBeGreaterThan(0);
      expect(edited.result.fidelity).toMatchObject({ mode: 'preserve-package' });
      // Every other editable text stays exactly as it was.
      expect(await extract(`rates-v2.${format}`)).toBe(before.replaceAll('x=1', 'x=2'));
      // Text the file does not hold is refused and nothing is saved.
      await expect(edit!.run({ format, action: 'replace', inputName: `rates.${format}`, outputName: `rates-v3.${format}`, replacements: { 'x=1': 'x=2', 'x=9': 'x=0' }, destination: 'bot' },
        signal, null, options)).rejects.toThrow();
      expect(workspace.list('scout').map(file => file.name)).not.toContain(`rates-v3.${format}`);
    }
  });

  it('gives identical Word and PowerPoint lines different texts by the ids an extract shows (N7)', async () => {
    const workspace = new HyperBotWorkspace(fixtureRoot());
    const tools = hyperBotArtifactTools(workspace, new HyperArtifactBridge());
    const [create, edit, inspect] = ['bot_artifact_create', 'bot_artifact_edit', 'bot_artifact_inspect'].map(name => tools.find(tool => tool.name === name)!);
    const options = { botId: 'scout', delivery: null };
    await create!.run({ name: 'card.docx', format: 'docx', verify: false, destination: 'bot', spec: { title: 'Card', blocks: [
      { type: 'paragraph', text: 'SENDER NAME' }, { type: 'paragraph', text: 'PHONE NUMBER' },
      { type: 'paragraph', text: 'RECIPIENT NAME' }, { type: 'paragraph', text: 'PHONE NUMBER' },
    ] } }, signal, null, options);
    await create!.run({ name: 'card.pptx', format: 'pptx', verify: false, destination: 'bot', spec: { title: 'Card', slides: [
      { layout: 'title', title: 'PHONE NUMBER', subtitle: 'PHONE NUMBER' },
    ] } }, signal, null, options);
    const extract = async (name: string) => ((await inspect!.run({ name, action: 'extract' }, signal, null, options)) as { result: { text: string; repeatedLines?: Array<{ text: string; ids: string[] }> } }).result;

    for (const format of ['docx', 'pptx'] as const) {
      const before = await extract(`card.${format}`);
      const ids = before.repeatedLines?.find(line => line.text === 'PHONE NUMBER')?.ids ?? [];
      expect(ids).toHaveLength(2);
      const first = before.text.indexOf('PHONE NUMBER');
      const edited = await edit!.run({ format, action: 'replace', inputName: `card.${format}`, outputName: `card-v2.${format}`, destination: 'bot',
        edits: [{ id: ids[0], text: '04-5550123' }, { id: ids[1], text: '03-5550145' }] }, signal, null, options) as { changed: { lines: unknown[] } };
      expect(edited.changed.lines).toEqual([{ id: ids[0], before: 'PHONE NUMBER', after: '04-5550123' }, { id: ids[1], before: 'PHONE NUMBER', after: '03-5550145' }]);
      // The first copy got the first value and the second the second; every other text is unchanged.
      const after = (await extract(`card-v2.${format}`)).text;
      expect(after).toBe(`${before.text.slice(0, first)}04-5550123${before.text.slice(first + 12).replace('PHONE NUMBER', '03-5550145')}`);

      // One key for both copies changes both, and the result names their ids.
      const both = await edit!.run({ format, action: 'replace', inputName: `card.${format}`, outputName: `card-v3.${format}`, destination: 'bot',
        replacements: { 'PHONE NUMBER': '04-5550123' } }, signal, null, options) as { changed: Record<string, unknown> };
      expect(both.changed.sameTextOnSeveralLines).toEqual([{ text: 'PHONE NUMBER', ids }]);
    }
  });

  it('reads every Word edit before saving it and returns the review receipt with the file (real runtime)', async () => {
    const workspace = new HyperBotWorkspace(fixtureRoot());
    const tools = hyperBotArtifactTools(workspace, new HyperArtifactBridge());
    const [create, edit] = ['bot_artifact_create', 'bot_artifact_edit'].map(name => tools.find(tool => tool.name === name)!);
    const options = { botId: 'scout', delivery: null };
    await create!.run({ name: 'letter.docx', format: 'docx', verify: false, destination: 'bot', spec: { title: 'Letter', blocks: [
      { type: 'paragraph', text: 'Town, 16, 20XX' },
      { type: 'paragraph', text: 'Dear RECIPIENT NAME,' },
      { type: 'paragraph', text: 'Phone: 04-0000000' },
    ] } }, signal, null, options);
    type Edited = { file: { name: string; digest?: string }; review: { status: string; sha256: string; checks: Record<string, string>; findings: { level: string; code: string; value?: string }[]; pages?: { looked: boolean } } };
    const replace = async (outputName: string, replacements: Record<string, string>) => await edit!.run(
      { format: 'docx', action: 'replace', inputName: 'letter.docx', outputName, replacements, destination: 'bot' }, signal, null, options) as Edited;

    // A blank the fill left is saved, marked for the owner's review: it filled the date, so the name is a line it missed.
    const partial = await replace('letter-partial.docx', { 'Town, 16, 20XX': 'Town, 16 March 2026' });
    expect(partial.review).toMatchObject({ status: 'needs_review', checks: { request: 'not_checked', file: 'needs_review' } });
    // Its pages are looked at when Word or LibreOffice is here; a text fill never changes what they show.
    expect(partial.review.checks.pages).toBe(partial.review.pages?.looked ? 'checked' : 'not_checked');
    expect(partial.review.findings).toEqual([expect.objectContaining({ level: 'fault', code: 'placeholder', value: 'RECIPIENT NAME' })]);
    expect(workspace.list('scout').map(file => file.name)).toContain('letter-partial.docx');
    // The receipt is for the bytes that were saved.
    const saved = workspace.readInScope({ kind: 'bot', botId: 'scout' }, 'letter-partial.docx');
    expect(partial.review.sha256).toBe(createHash('sha256').update(saved).digest('hex'));

    // A complete fill, Hebrew included, reads cleanly: the writer's direction passes the review.
    const full = await replace('letter-full.docx', { 'Town, 16, 20XX': 'תל אביב, 16 במרץ 2026', 'Dear RECIPIENT NAME,': 'שלום נועה לוי,', '04-0000000': '04-5551234' });
    expect(full.review).toMatchObject({ status: 'checked', findings: [] });

    // An edit that only rearranges text is reviewed too, without asking about blanks.
    const accepted = await edit!.run({ format: 'docx', action: 'accept_changes', inputName: 'letter.docx', destination: 'bot' }, signal, null, options) as Edited;
    expect(accepted.review).toMatchObject({ status: 'checked', findings: [] });
  });
});

it('retains and validates a literal __proto__ replacement key through parsing and JSON transport', async () => {
  const { edit, run, calls } = await officeFixture();
  const replacements = JSON.parse('{"__proto__":"renamed","x=1":"x=2"}');
  const args = { format: 'docx', action: 'replace', inputName: 'memo.docx', replacements };
  const parsed = edit.parse({ destination: 'bot', ...args }) as { replacements: Record<string, string> };
  expect(Object.keys(parsed.replacements)).toEqual(['__proto__', 'x=1']);
  expect(Object.prototype.hasOwnProperty.call(parsed.replacements, '__proto__')).toBe(true);
  expect(Object.getPrototypeOf(parsed.replacements)).toBe(Object.prototype);
  await run(args);
  expect(calls[0]!.replacements).toEqual(replacements);
  for (const value of [12, 'x'.repeat(4001)]) {
    expect(() => edit.parse({ destination: 'bot', ...args, replacements: { ...replacements, ['__proto__']: value } })).toThrow();
  }
});

it('accepts the redundant storageScope emitted by GPT-4o when it agrees with the explicit write destination', async () => {
  const { edit } = await officeFixture();
  const base = { destination: 'bot', format: 'docx', action: 'replace', inputName: 'memo.docx',
    outputName: 'memo-v2.docx', replacements: { 'x=1': 'x=2' } };
  const canonical = edit.parse(base);
  const compatible = edit.parse({ ...base, storageScope: 'bot' });
  const a = await edit.bind!(canonical, signal, 'scout', { uploads: [] });
  const b = await edit.bind!(compatible, signal, 'scout', { uploads: [] });
  expect(b.destination).toBe(a.destination);
  expect(b.fingerprint).toBe(a.fingerprint);
  expect(() => edit.parse({ ...base, storageScope: 'project' })).toThrow(/storageScope must match destination/);
  expect(() => edit.parse({ ...base, destination: 'project', projectId: randomUUID(), storageScope: 'bot' })).toThrow(/storageScope must match destination/);
});

it('accepts a complete source paragraph for a substantive rewrite without truncating its exact text', async () => {
  const { edit } = await officeFixture();
  const oldText = 'This is a full reference paragraph with styled text. '.repeat(30);
  const args = { destination: 'bot', format: 'docx', action: 'replace', inputName: 'memo.docx', replacements: { [oldText]: 'A substantially rewritten paragraph.' } };
  const parsed = edit.parse(args) as { replacements: Record<string, string> };
  expect(Object.keys(parsed.replacements)).toEqual([oldText]);
  expect(() => edit.parse({ ...args, replacements: { ['x'.repeat(4001)]: 'new' } })).toThrow();
});

it('binds part-limited text rewrites to the selected document parts and passes them to Python', async () => {
  const { edit, run, calls } = await officeFixture();
  const base = { destination: 'bot', format: 'docx', action: 'replace', inputName: 'memo.docx', replacements: { 'x=1': 'Revised acceptance check' } };
  const args = edit.parse({ ...base, parts: ['word/document.xml'] });
  const binding = await edit.bind!(args, signal, 'scout', { uploads: [] });
  const other = await edit.bind!(edit.parse({ ...base, parts: ['word/header1.xml'] }), signal, 'scout', { uploads: [] });
  expect(binding.fingerprint).not.toBe(other.fingerprint);
  expect(binding.card).toContainEqual({ label: 'Text parts', value: 'word/document.xml' });
  await run({ ...base, parts: ['word/document.xml'] });
  expect(calls[0]!.cli).toEqual(expect.arrayContaining(['--part', 'word/document.xml']));
  expect(() => edit.parse({ ...base, parts: ['ppt/slides/slide1.xml'] })).toThrow();
  expect(() => edit.parse({ ...base, parts: ['word/../document.xml'] })).toThrow();
});

describe('render results (ledger N13)', () => {
  it('does not report a passing verifier render as ok:false when its render entry carries no ok', async () => {
    const workspace = new HyperBotWorkspace(fixtureRoot());
    const docx = (await hyperBotGenerateFile({ name: 'letter.docx', format: 'docx', blocks: [{ type: 'paragraph', text: 'Dear Dana,' }] })).bytes;
    const runArtifactCli = vi.fn(async (cli: string[]) => {
      if (cli[1] === 'create') {
        fs.writeFileSync(cli[cli.indexOf('--out') + 1]!, docx);
        return { ok: true as const, data: { ok: true, warnings: [{ name: 'unused_field', field: 'subtitle', detail: 'The subtitle is shown only on a cover page.' }] }, stdout: '', stderr: '', exitCode: 0 };
      }
      // The verifier as it was: a render entry with backend and page count, and no ok of its own.
      return { ok: true as const, data: { ok: true, checks: [], warnings: [], errors: [], render: { backend: 'microsoft-office', page_count: 1 } }, stdout: '', stderr: '', exitCode: 0 };
    });
    const createTool = hyperBotArtifactTools(workspace, { runArtifactCli } as unknown as HyperArtifactBridge).find(t => t.name === 'bot_artifact_create')!;

    const created = await createTool.run(
      { name: 'letter.docx', format: 'docx', destination: 'bot', spec: { title: 'Letter', subtitle: 'Visit', blocks: [{ type: 'paragraph', text: 'Dear Dana,' }] } },
      signal,
      null,
      { botId: 'scout', delivery: null },
    ) as { verification: { ok: boolean; render: Record<string, unknown> }; warnings: string[] };

    expect(created.verification.ok).toBe(true);
    expect(created.verification.render).toEqual({ backend: 'microsoft-office', pageCount: 1 });
    expect(created.verification.render.ok).not.toBe(false);
    // A spec field the builder left out reaches the model.
    expect(created.warnings.join('\n')).toMatch(/subtitle/);
  });
});
