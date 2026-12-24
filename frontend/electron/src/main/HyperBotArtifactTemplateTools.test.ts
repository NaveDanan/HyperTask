import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HyperArtifactBridge, hyperArtifactTemplateCreateArgs, type HyperArtifactTemplateCreateInput } from './HyperArtifactBridge';
import { HyperBotArtifactTemplates, HYPER_BOT_ARTIFACT_TEMPLATE_EXTENSIONS, HYPER_BOT_ARTIFACT_TEMPLATE_FORMATS, HYPER_BOT_ARTIFACT_TEMPLATE_LIMITS, hyperBotArtifactTemplateIdFor } from './HyperBotArtifactTemplates';
import { hyperBotArtifactTemplateTools } from './HyperBotArtifactTemplateTools';
import { hyperBotArtifactTools } from './HyperBotArtifactTools';
import { hyperBotGenerateFile } from './HyperBotGenerateFiles';
import { HyperBotWorkspace } from './HyperBotWorkspace';
import { hyperBotFileTools } from './HyperBotFileTools';
import { HyperBotsTools } from './HyperBotsConnectors';
import type { HyperBotsEngine } from './HyperBotsEngine';
import { HYPER_BOTS_MAX_RESULT, HyperBotsRuntime, HyperBotsToolError, hyperBotsStoredResult } from './HyperBotsRuntime';
import { HyperBotsStore } from './HyperBotsStore';
import { hyperBotNamedTemplate, hyperBotTemplateOffers } from './HyperBotTemplateChat';

const dirs: string[] = [];
const signal = new AbortController().signal;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'hypertask-artifact-templates-test-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const docx = async (text = 'Brand') => (await hyperBotGenerateFile({ name: 'brand.docx', format: 'docx', blocks: [{ type: 'heading', text }] })).bytes;
const pptx = async (title = 'Q=2 review') => (await hyperBotGenerateFile({ name: 'deck.pptx', format: 'pptx', slides: [{ title }] })).bytes;
const editTool = (...args: Parameters<typeof hyperBotArtifactTools>) => hyperBotArtifactTools(...args).find(item => item.name === 'bot_artifact_edit')!;

/** Writes what the template-creator writes for a reference: one artifact-template-<slug> folder with five files. */
function writePackage(input: HyperArtifactTemplateCreateInput, tamper?: (folder: string) => void) {
  const ext = path.extname(input.reference).slice(1);
  const kinds: Record<string, string> = { docx: 'document', pptx: 'presentation', xlsx: 'spreadsheet', pdf: 'pdf' };
  const folder = path.join(input.outDir, hyperBotArtifactTemplateIdFor(input.name));
  fs.mkdirSync(path.join(folder, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(folder, 'agents'));
  fs.writeFileSync(path.join(folder, 'SKILL.md'), `---\nname: ${path.basename(folder)}\n---\n`);
  fs.writeFileSync(path.join(folder, 'agents', 'openai.yaml'), 'interface: {}\n');
  fs.copyFileSync(input.reference, path.join(folder, 'assets', `reference.${ext}`));
  fs.writeFileSync(path.join(folder, 'assets', 'preview.png'), PNG);
  fs.writeFileSync(path.join(folder, 'artifact-template.json'), JSON.stringify({
    schema_version: 1, name: input.name, description: input.description, kind: kinds[ext], extension: `.${ext}`,
    reference: `assets/reference.${ext}`, preview: 'assets/preview.png', theme: { fonts: ['Aptos'] }, warnings: [],
  }));
  tamper?.(folder);
  return folder;
}

function fakeBridge(tamper?: (folder: string) => void) {
  const seen: { input: HyperArtifactTemplateCreateInput; cwd: string; referenceExisted: boolean }[] = [];
  const createTemplate = vi.fn(async (input: HyperArtifactTemplateCreateInput, opts: { cwd: string }) => {
    seen.push({ input, cwd: opts.cwd, referenceExisted: fs.existsSync(input.reference) });
    writePackage(input, tamper);
    return { ok: true as const, data: {} };
  });
  const runArtifactCli = vi.fn(async (args: string[]) => {
    if (args[1] === 'verify') return { ok: true as const, data: {} };
    // bot_artifact_create: copy the --template file to --out so the produced file is a valid document.
    const template = args[args.indexOf('--template') + 1]!;
    fs.copyFileSync(template, args[args.indexOf('--out') + 1]!);
    return { ok: true as const, data: {} };
  });
  return { bridge: { createTemplate, runArtifactCli } as unknown as HyperArtifactBridge, createTemplate, runArtifactCli, seen };
}

async function fixture(tamper?: (folder: string) => void) {
  const root = tempDir();
  const workspace = new HyperBotWorkspace(path.join(root, 'account'));
  const templates = new HyperBotArtifactTemplates(path.join(root, 'account'));
  const projectId = randomUUID();
  const project = { name: 'Alpha' };
  const resolveProject = async (id: string) => id === projectId ? { id, name: project.name } : null;
  const fake = fakeBridge(tamper);
  const [list, createTool] = hyperBotArtifactTemplateTools(workspace, fake.bridge, templates, resolveProject);
  const bytes = await docx();
  workspace.createInScope({ kind: 'bot', botId: 'scout' }, 'brand.docx', bytes, 'docx');
  const create = async (input: Record<string, unknown>, botId = 'scout') => {
    const args = createTool!.parse(input);
    const binding = await createTool!.bind!(args, signal, botId, { uploads: [] });
    return { binding, run: () => createTool!.run(args, signal, binding.fingerprint, { botId, delivery: null }) };
  };
  return { root, workspace, templates, projectId, project, resolveProject, list: list!, createTool: createTool!, create, bytes, ...fake };
}

const input = { name: 'brand.docx', templateName: 'Brand Report', description: 'Formal reports in the company style.' };

describe('Artifact Runtime template-creator arguments', () => {
  it('builds one argv entry per option, never --force, and strips control characters from names', () => {
    const args = hyperArtifactTemplateCreateArgs({ reference: '/stage/reference.docx', outDir: '/stage/out', name: 'Brand\nReport\u0007', description: '--force\r\nInjected' });
    expect(args).toEqual(['template', 'create', '--reference=/stage/reference.docx', '--out=/stage/out', '--name=Brand Report', '--description=--force Injected', '--json']);
    expect(args).not.toContain('--force');
  });

  it('runs the CLI in the staging folder with the template timeout', async () => {
    const bridge = new HyperArtifactBridge({ runtimeDir: path.join(os.tmpdir(), 'never-called'), existsSync: () => false });
    const run = vi.spyOn(bridge, 'runArtifactCli').mockResolvedValue({ ok: true, data: {}, stdout: '', stderr: '', exitCode: 0 });
    const controller = new AbortController();
    await bridge.createTemplate({ reference: 'r.pptx', outDir: 'out', name: 'Deck', description: 'Decks' }, { cwd: '/stage', signal: controller.signal });
    expect(run).toHaveBeenCalledWith(['template', 'create', '--reference=r.pptx', '--out=out', '--name=Deck', '--description=Decks', '--json'],
      { cwd: '/stage', signal: controller.signal, timeoutMs: 180_000 });
  });
});

describe('bot_artifact_template_create', () => {
  it('lists the template, reference and destination on the approval card', async () => {
    const { create } = await fixture();
    const { binding } = await create(input);
    expect(binding.destination).toBe('Saved file templates (this account)');
    expect(binding.newFilesOnly).toBeUndefined();
    expect(binding.card).toContainEqual({ label: 'Template', value: 'Brand Report (artifact-template-brand-report)' });
    expect(binding.card!.find(row => row.label === 'Reference')!.value).toContain('brand.docx');
  });

  it('packages a staged copy of the reference and publishes it under <account>/artifact-templates', async () => {
    const { create, templates, seen, root, bytes } = await fixture();
    const result = await (await create(input)).run() as { template: { templateId: string; formats: string[] }; next: string };
    expect(result.template).toMatchObject({ templateId: 'artifact-template-brand-report', formats: ['docx', 'pdf'] });
    expect(result.next).toContain('templateId "artifact-template-brand-report"');
    // The CLI saw only staged copies inside its own temporary folder, which is removed afterwards.
    const [call] = seen;
    expect(call!.referenceExisted).toBe(true);
    expect(path.dirname(call!.input.reference)).toBe(call!.cwd);
    expect(path.dirname(call!.input.outDir)).toBe(call!.cwd);
    expect(call!.cwd.startsWith(path.join(root, 'account'))).toBe(false);
    expect(fs.existsSync(call!.cwd)).toBe(false);
    const folder = path.join(root, 'account', 'artifact-templates', 'artifact-template-brand-report');
    expect(fs.readFileSync(path.join(folder, 'assets', 'reference.docx')).equals(bytes)).toBe(true);
    expect(templates.list().map(item => item.templateId)).toEqual(['artifact-template-brand-report']);
    expect(fs.readdirSync(path.dirname(folder))).toEqual(['artifact-template-brand-report']);
  });

  it('reads only the bot folder, the named project folder or this chat\'s attachments', async () => {
    const { create, workspace, projectId, createTemplate, bytes } = await fixture();
    for (const name of ['../brand.docx', 'C:/Windows/win.ini.docx', '/etc/brand.docx', 'sub/brand.docx']) {
      await expect(create({ ...input, name })).rejects.toThrow();
    }
    // Another bot's file is not visible.
    workspace.createInScope({ kind: 'bot', botId: 'other' }, 'secret.docx', bytes, 'docx');
    await expect(create({ ...input, name: 'secret.docx' })).rejects.toThrow(/was not found/);
    // A project file needs that project's ID, and an unknown project is refused.
    workspace.createInScope({ kind: 'project', projectId }, 'deck.docx', bytes, 'docx');
    await expect(create({ ...input, name: 'deck.docx' })).rejects.toThrow(/was not found/);
    await expect(create({ ...input, name: 'deck.docx', projectId: randomUUID() })).rejects.toThrow();
    const fromProject = await (await create({ ...input, name: 'deck.docx', projectId, templateName: 'Project Deck' })).run();
    expect(fromProject).toMatchObject({ projectId, projectName: 'Alpha', template: { templateId: 'artifact-template-project-deck' } });
    expect(createTemplate).toHaveBeenCalledTimes(1);
  });

  it('refuses unsupported types, duplicate names and files changed after approval before running Python', async () => {
    const { create, workspace, createTemplate } = await fixture();
    workspace.createInScope({ kind: 'bot', botId: 'scout' }, 'notes.txt', Buffer.from('text'), 'text');
    await expect(create({ ...input, name: 'notes.txt' })).rejects.toThrow(/\.pptx, \.docx, \.xlsx or \.pdf/);
    await expect(create({ ...input, templateName: '???' })).rejects.toThrow(/letter or digit/);
    await expect(create({ ...input, templateName: 'Two\nLines' })).rejects.toThrow();

    const approved = await create(input);
    fs.writeFileSync(workspace.scopeFilePath({ kind: 'bot', botId: 'scout' }, 'brand.docx'), await docx('Changed'));
    await expect(approved.run()).rejects.toThrow(/changed after this call was approved/);
    expect(createTemplate).not.toHaveBeenCalled();

    await (await create(input)).run();
    await expect(create({ ...input, templateName: 'brand report!' })).rejects.toThrow(/already exists/);
  });

  it('refuses a document whose contents do not match its type', async () => {
    const { create, workspace, createTemplate } = await fixture();
    const fake = Buffer.from('not a word file');
    // Placed directly in the folder, as a user could.
    fs.writeFileSync(workspace.scopeFilePath({ kind: 'bot', botId: 'scout' }, 'fake.docx'), fake);
    await expect((await create({ ...input, name: 'fake.docx' })).run()).rejects.toThrow(/fake\.docx/);
    expect(createTemplate).not.toHaveBeenCalled();
  });

  it.each([
    ['an extra file', (folder: string) => fs.writeFileSync(path.join(folder, 'assets', 'extra.js'), 'x'), /unexpected files/],
    ['a modified reference', (folder: string) => fs.appendFileSync(path.join(folder, 'assets', 'reference.docx'), 'x'), /differs from the source/],
    ['a non-PNG preview', (folder: string) => fs.writeFileSync(path.join(folder, 'assets', 'preview.png'), 'GIF89a'), /not a PNG/],
    ['a manifest pointing elsewhere', (folder: string) => {
      const file = path.join(folder, 'artifact-template.json');
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), reference: '../../secret.docx' }));
    }, /unexpected reference/],
    ['a second template folder', (folder: string) => fs.mkdirSync(path.join(path.dirname(folder), 'artifact-template-other')), /one template folder/],
  ])('does not publish a package with %s', async (_label, tamper, message) => {
    const { create, root, templates } = await fixture(tamper);
    await expect((await create(input)).run()).rejects.toThrow(message);
    expect(templates.list()).toEqual([]);
    const store = path.join(root, 'account', 'artifact-templates');
    expect(fs.existsSync(store) ? fs.readdirSync(store) : []).toEqual([]);
  });

  it('refuses a new template when the account holds the maximum', async () => {
    const { create, templates, createTemplate } = await fixture();
    vi.spyOn(templates, 'list').mockReturnValue(Array.from({ length: HYPER_BOT_ARTIFACT_TEMPLATE_LIMITS.templates }, (_, index) => ({ templateId: `artifact-template-t${index}`, referenceBytes: 1, previewBytes: 1 }) as unknown as ReturnType<typeof templates.list>[number]));
    await expect((await create(input)).run()).rejects.toThrow(/up to 40 saved templates/);
    expect(createTemplate).not.toHaveBeenCalled();
  });
});

describe('bot_artifact_template_list', () => {
  it('lists, filters and reads saved templates and skips damaged folders', async () => {
    const { create, list, root } = await fixture();
    expect(await list.run({}, signal, null)).toMatchObject({ templates: [], count: 0, note: expect.stringContaining('No saved templates') });
    await (await create(input)).run();
    fs.mkdirSync(path.join(root, 'account', 'artifact-templates', 'artifact-template-broken'));
    const listed = await list.run({}, signal, null) as { templates: Record<string, unknown>[] };
    expect(listed).toMatchObject({ count: 1, offset: 0, templates: [{ templateId: 'artifact-template-brand-report', kind: 'document', formats: ['docx', 'pdf'] }] });
    expect(listed).not.toHaveProperty('nextOffset');
    expect(listed.templates[0]).not.toHaveProperty('theme');
    expect(await list.run({ templateId: 'artifact-template-brand-report' }, signal, null)).toMatchObject({ templates: [{ theme: { fonts: ['Aptos'] } }] });
    expect(await list.run({ query: 'company STYLE' }, signal, null)).toMatchObject({ count: 1 });
    expect(await list.run({ query: 'invoice' }, signal, null)).toMatchObject({ count: 0, note: 'No saved template matches.' });
    expect(await list.run({ templateId: 'artifact-template-brand-report' }, signal, null)).toMatchObject({ count: 1, templates: [{ name: 'Brand Report' }] });
    await expect(list.run({ templateId: 'artifact-template-missing' }, signal, null)).rejects.toThrow(/No saved template/);
    expect(() => list.parse({ templateId: '../../etc' })).toThrow();
  });

  it('pages 40 templates with 500-character descriptions so every templateId reaches the bot uncut', async () => {
    const { list, templates } = await fixture();
    const saved = Array.from({ length: HYPER_BOT_ARTIFACT_TEMPLATE_LIMITS.templates }, (_, index) => ({
      templateId: `artifact-template-${'t'.repeat(40)}-${index}`, name: `Template ${index} ${'N'.repeat(180)}`, description: `${index}: ${'d'.repeat(500)}`,
      kind: 'presentation', extension: 'pptx', formats: ['pptx', 'pdf'], theme: { notes: 'x'.repeat(3_900) },
      warnings: Array.from({ length: 5 }, () => 'w'.repeat(600)), referenceBytes: 1, previewBytes: 1,
    })) as ReturnType<typeof templates.list>;
    vi.spyOn(templates, 'list').mockReturnValue(saved);
    const seen: string[] = [];
    let offset: number | undefined = 0;
    for (let page = 0; offset !== undefined && page < 10; page++) {
      const result = await list.run(list.parse({ offset }), signal, null) as { templates: { templateId: string; description: string }[]; count: number; nextOffset?: number };
      const stored = hyperBotsStoredResult('bot_artifact_template_list', result);
      expect(stored.length).toBeLessThanOrEqual(HYPER_BOTS_MAX_RESULT);
      expect(stored).not.toContain('resultTruncated');
      expect(result.count).toBe(saved.length);
      for (const item of result.templates) expect(item.description.length).toBeLessThanOrEqual(160);
      seen.push(...result.templates.map(item => item.templateId));
      offset = result.nextOffset;
    }
    expect(seen).toEqual(saved.map(item => item.templateId));
    // The full description, theme and warnings of one template are read by its templateId.
    vi.spyOn(templates, 'get').mockReturnValue(saved[7]!);
    expect(await list.run({ templateId: saved[7]!.templateId }, signal, null)).toMatchObject({ templates: [{ description: saved[7]!.description }] });
  });
});

describe('saved templates with the real artifact runtime', () => {
  it.each(HYPER_BOT_ARTIFACT_TEMPLATE_EXTENSIONS)('generates new content from a saved .%s without changing its reference', async extension => {
    const root = tempDir();
    const workspace = new HyperBotWorkspace(root);
    const templates = new HyperBotArtifactTemplates(root);
    const bridge = new HyperArtifactBridge();
    const tools = [...hyperBotArtifactTools(workspace, bridge, undefined, templates),
      ...hyperBotArtifactTemplateTools(workspace, bridge, templates)];
    const run = async (name: string, input: Record<string, unknown>) => {
      const tool = tools.find(item => item.name === name)!;
      const args = tool.parse(input);
      const binding = await tool.bind!(args, signal, 'scout', { uploads: [] });
      return tool.run(args, signal, binding.fingerprint, { botId: 'scout', delivery: null });
    };
    const scope = { kind: 'bot', botId: 'scout' } as const;
    const spec = (format: string, text: string) => {
      const title = 'Quarterly review';
      if (format === 'xlsx') return { title, sheets: [{ name: 'Summary', columns: [{ header: 'Region' }], rows: [[text]] }] };
      if (format === 'pptx') return { title, slides: [{ layout: 'title', title: text, subtitle: title }] };
      return { title, cover: false, blocks: [{ type: 'heading', level: 1, text: title }, { type: 'paragraph', text }] };
    };
    const name = `reference.${extension}`;
    await run('bot_artifact_create', { name, format: extension, destination: 'bot', verify: false, spec: spec(extension, 'Northwind') });
    const original = workspace.readInScope(scope, name);
    const saved = await run('bot_artifact_template_create', { name, templateName: 'Quarterly', description: 'Regional report' }) as { template: { templateId: string } };
    const { templateId } = saved.template;
    for (const format of HYPER_BOT_ARTIFACT_TEMPLATE_FORMATS[extension]) {
      const output = `new-report.${format}`;
      await run('bot_artifact_create', { name: output, format, templateId, destination: 'bot', verify: true, spec: spec(format, 'Southport') });
      const { text } = await workspace.extract({ botId: scope.botId, name: output }, signal);
      expect(text).toContain('Southport');
      expect(text).not.toContain('Northwind');
    }
    if (extension === 'docx' || extension === 'pptx') {
      const outputName = `edited.${extension}`;
      await run('bot_artifact_edit', { action: 'replace', format: extension, templateId, destination: 'bot', outputName, replacements: { Northwind: 'Eastfield' } });
      const { text } = await workspace.extract({ botId: scope.botId, name: outputName }, signal);
      expect(text).toContain('Eastfield');
      expect(text).toContain('Quarterly review');
      expect(text).not.toContain('Northwind');
    }
    expect(templates.reference(templateId).bytes.equals(original)).toBe(true);
    expect(workspace.readInScope(scope, name).equals(original)).toBe(true);
  });
});

describe('bot_artifact_create with templateId', () => {
  it('stages the saved reference as --template and binds it into the approval', async () => {
    const { create, workspace, templates, bridge, runArtifactCli } = await fixture();
    await (await create(input)).run();
    const tool = hyperBotArtifactTools(workspace, bridge, undefined, templates).find(item => item.name === 'bot_artifact_create')!;
    const args = tool.parse({ name: 'report.docx', format: 'docx', spec: { title: 'Report' }, templateId: 'artifact-template-brand-report', verify: false, destination: 'bot' });
    const binding = await tool.bind!(args, signal, 'scout', { uploads: [] });
    expect(binding.card).toContainEqual({ label: 'Template', value: 'Saved template · Brand Report (artifact-template-brand-report)' });
    await tool.run(args, signal, binding.fingerprint, { botId: 'scout', delivery: null });
    const cli = runArtifactCli.mock.calls[0]![0];
    const templatePath = cli[cli.indexOf('--template') + 1]!;
    expect(path.basename(templatePath)).toBe('saved-template.docx');
    expect(workspace.readInScope({ kind: 'bot', botId: 'scout' }, 'report.docx').equals(templates.reference('artifact-template-brand-report').bytes)).toBe(true);
  });

  it('refuses unknown templates, a wrong format and templateName together with templateId', async () => {
    const { create, workspace, templates, bridge, runArtifactCli } = await fixture();
    await (await create(input)).run();
    const tool = hyperBotArtifactTools(workspace, bridge, undefined, templates).find(item => item.name === 'bot_artifact_create')!;
    const base = { spec: { title: 'Report' }, destination: 'bot' };
    await expect(tool.bind!(tool.parse({ ...base, name: 'a.docx', format: 'docx', templateId: 'artifact-template-nope' }), signal, 'scout', { uploads: [] })).rejects.toThrow(/No saved template/);
    await expect(tool.bind!(tool.parse({ ...base, name: 'a.pptx', format: 'pptx', templateId: 'artifact-template-brand-report' }), signal, 'scout', { uploads: [] })).rejects.toThrow(/\.docx template/);
    expect(() => tool.parse({ ...base, name: 'a.docx', format: 'docx', templateId: 'artifact-template-brand-report', templateName: 'brand.docx' })).toThrow(/not both/);
    const without = hyperBotArtifactTools(workspace, bridge).find(item => item.name === 'bot_artifact_create')!;
    await expect(without.bind!(without.parse({ ...base, name: 'a.docx', format: 'docx', templateId: 'artifact-template-brand-report' }), signal, 'scout', { uploads: [] })).rejects.toThrow(/unavailable/);
    expect(runArtifactCli).not.toHaveBeenCalled();
  });
});

describe('bot_artifact_edit with templateId', () => {
  /** bot_artifact_edit's runtime: records the staged input and the replacements file, and copies the input to --out. */
  const copyEdits = (runArtifactCli: ReturnType<typeof fakeBridge>['runArtifactCli']) => {
    const seen: { cli: string[]; input: Buffer; replacements: unknown }[] = [];
    runArtifactCli.mockImplementation(async (cli: string[]) => {
      const staged = cli[cli.indexOf('--input') + 1]!;
      seen.push({ cli, input: fs.readFileSync(staged), replacements: JSON.parse(fs.readFileSync(cli[cli.indexOf('--replacements-json') + 1]!, 'utf8')) });
      fs.copyFileSync(staged, cli[cli.indexOf('--out') + 1]!);
      return { ok: true as const, data: { replacements: 1 } };
    });
    return seen;
  };

  it.each([
    ['docx', 'artifact-template-brand-report', 'Brand Report'],
    ['pptx', 'artifact-template-brand-deck', 'Brand Deck'],
  ] as const)('copies the saved .%s reference with only the approved text changes into the approved project folder', async (format, templateId, name) => {
    const { create, workspace, templates, bridge, runArtifactCli, projectId, resolveProject } = await fixture();
    workspace.createInScope({ kind: 'bot', botId: 'scout' }, 'deck.pptx', await pptx(), 'pptx');
    await (await create(input)).run();
    await (await create({ name: 'deck.pptx', templateName: 'Brand Deck', description: 'Decks in the company style.' })).run();
    const reference = templates.reference(templateId).bytes;
    const seen = copyEdits(runArtifactCli);
    const tool = editTool(workspace, bridge, resolveProject, templates);
    const args = tool.parse({ format, action: 'replace', templateId, outputName: `q3.${format}`, replacements: { 'Q=2': 'Q=3' }, destination: 'project', projectId });

    const binding = await tool.bind!(args, signal, 'scout', { uploads: [] });
    expect(binding).toMatchObject({ destination: 'Project folder · Alpha', projectWrite: true, newFilesOnly: true });
    expect(binding.card).toEqual([
      { label: 'Action', value: `${format.toUpperCase()} · replace` },
      { label: 'Input', value: `Saved template · ${name} (${templateId})` },
      { label: 'Output', value: `files/q3.${format}` },
      { label: 'Replace (1)', value: '"Q=2" → "Q=3"', long: true },
    ]);
    const result = await tool.run(args, signal, binding.fingerprint, { botId: 'scout', delivery: null });
    expect(result).toMatchObject({ file: { name: `q3.${format}`, projectId }, savedTemplate: { templateId, name } });

    // Python edits a staged copy of exactly the saved reference (never the store itself), with the exact replacements.
    const [call] = seen;
    const staged = call!.cli[call!.cli.indexOf('--input') + 1]!;
    expect(path.basename(staged)).toBe(`in-0-saved-template.${format}`);
    expect(staged.startsWith(templates.root)).toBe(false);
    expect(call!.input.equals(reference)).toBe(true);
    expect(call!.replacements).toEqual({ 'Q=2': 'Q=3' });
    expect(workspace.readInScope({ kind: 'project', projectId }, `q3.${format}`).equals(reference)).toBe(true);
    // The saved template itself never changes, and nothing is written to the bot folder.
    expect(templates.reference(templateId).bytes.equals(reference)).toBe(true);
    expect(workspace.list('scout').map(file => file.name).sort()).toEqual(['brand.docx', 'deck.pptx']);
  });

  it('refuses a saved template of another type, an unknown one, and sessions without saved templates before running Python', async () => {
    const { create, workspace, templates, bridge, runArtifactCli } = await fixture();
    await (await create(input)).run();
    const tool = editTool(workspace, bridge, undefined, templates);
    const base = { action: 'replace', replacements: { Brand: 'Acme' }, destination: 'bot' };
    const approve = (target: typeof tool, args: Record<string, unknown>) => target.bind!(target.parse({ ...base, ...args }), signal, 'scout', { uploads: [] });
    await expect(approve(tool, { format: 'pptx', templateId: 'artifact-template-brand-report' })).rejects.toThrow(/is a \.docx template; bot_artifact_edit can copy it only with format "docx"/);
    await expect(tool.run(tool.parse({ ...base, format: 'pptx', templateId: 'artifact-template-brand-report' }), signal, null, { botId: 'scout', delivery: null })).rejects.toThrow(/\.docx template/);
    await expect(approve(tool, { format: 'docx', templateId: 'artifact-template-nope' })).rejects.toThrow(/No saved template/);
    await expect(approve(editTool(workspace, bridge), { format: 'docx', templateId: 'artifact-template-brand-report' })).rejects.toThrow(/unavailable/);
    expect(runArtifactCli).not.toHaveBeenCalled();
  });

  it('refuses when the saved template changes after approval or while its copy is edited', async () => {
    const { create, workspace, templates, bridge, runArtifactCli, root } = await fixture();
    await (await create(input)).run();
    copyEdits(runArtifactCli);
    const tool = editTool(workspace, bridge, undefined, templates);
    const args = tool.parse({ format: 'docx', action: 'replace', templateId: 'artifact-template-brand-report', outputName: 'out.docx', replacements: { Brand: 'Acme' }, destination: 'bot' });
    const approve = () => tool.bind!(args, signal, 'scout', { uploads: [] });
    const run = (fingerprint: string) => tool.run(args, signal, fingerprint, { botId: 'scout', delivery: null });
    const folder = path.join(root, 'account', 'artifact-templates', 'artifact-template-brand-report');
    const reference = path.join(folder, 'assets', 'reference.docx');
    const manifest = path.join(folder, 'artifact-template.json');
    const rename = (name: string) => fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, 'utf8')), name }));
    const original = fs.readFileSync(reference);

    // Other contents after approval.
    const first = await approve();
    fs.writeFileSync(reference, await docx('Other brand'));
    await expect(run(first.fingerprint)).rejects.toThrow(/changed after this call was approved/);
    fs.writeFileSync(reference, original);

    // Another display name after approval.
    const second = await approve();
    rename('Other Brand');
    await expect(run(second.fingerprint)).rejects.toThrow(/changed after this call was approved/);
    rename('Brand Report');
    expect(runArtifactCli).not.toHaveBeenCalled();

    // Changed while the copy was being edited: refused just before the file is saved.
    const third = await approve();
    runArtifactCli.mockImplementationOnce(async (cli: string[]) => {
      fs.copyFileSync(cli[cli.indexOf('--input') + 1]!, cli[cli.indexOf('--out') + 1]!);
      fs.writeFileSync(reference, await docx('Changed during the edit'));
      return { ok: true as const, data: { replacements: 1 } };
    });
    await expect(run(third.fingerprint)).rejects.toThrow(/The saved template "Brand Report" changed after this call was approved, so nothing was saved/);
    expect(workspace.list('scout').map(file => file.name)).toEqual(['brand.docx']);
  });
});

describe('bot_artifact_inspect with templateId', () => {
  it('reads a saved .docx or .pptx reference read-only, such as its exact text for a later replace', async () => {
    const { create, workspace, templates, bridge, runArtifactCli } = await fixture();
    workspace.createInScope({ kind: 'bot', botId: 'scout' }, 'book.xlsx', (await hyperBotGenerateFile({ name: 'book.xlsx', format: 'xlsx', sheets: [{ name: 'S', rows: [['a']] }] })).bytes, 'xlsx');
    await (await create(input)).run();
    await (await create({ name: 'book.xlsx', templateName: 'Brand Book', description: 'Workbooks in the company style.' })).run();
    const staged: Buffer[] = [];
    const text = '===== word/document.xml =====\nBrand';
    runArtifactCli.mockImplementation(async (cli: string[]) => {
      const file = cli[cli.indexOf('--input') + 1]!;
      staged.push(fs.readFileSync(file));
      return { ok: true as const, data: { ok: true, input: file, text, characters: text.length } };
    });
    const tool = hyperBotArtifactTools(workspace, bridge, undefined, templates).find(item => item.name === 'bot_artifact_inspect')!;
    const args = tool.parse({ templateId: 'artifact-template-brand-report', action: 'extract' });
    expect(await tool.bind!(args, signal, 'scout', { uploads: [] })).toMatchObject({ destination: 'Saved file templates (this account)' });
    const read = await tool.run(args, signal, null, { botId: 'scout', delivery: null });
    expect(read).toEqual({
      templateId: 'artifact-template-brand-report', templateName: 'Brand Report', action: 'extract',
      result: { ok: true, input: 'saved-template.docx', characters: text.length, text, textLength: text.length, offset: 0, nextOffset: null },
    });
    expect(runArtifactCli.mock.calls[0]![0].slice(0, 2)).toEqual(['docx', 'extract']);
    const reference = templates.reference('artifact-template-brand-report').bytes;
    expect(staged[0]!.equals(reference)).toBe(true);

    // Other saved types, unknown ids and sessions without saved templates are refused before Python runs.
    await expect(tool.run(tool.parse({ templateId: 'artifact-template-brand-book' }), signal, null, { botId: 'scout', delivery: null })).rejects.toThrow(/reads saved \.docx and \.pptx templates only/);
    await expect(tool.run(tool.parse({ templateId: 'artifact-template-nope' }), signal, null, { botId: 'scout', delivery: null })).rejects.toThrow(/No saved template/);
    const without = hyperBotArtifactTools(workspace, bridge).find(item => item.name === 'bot_artifact_inspect')!;
    await expect(without.run(without.parse({ templateId: 'artifact-template-brand-report' }), signal, null, { botId: 'scout', delivery: null })).rejects.toThrow(/unavailable/);
    // Only the extract (its text, then its numbered lines) ran the Artifact Runtime.
    expect(runArtifactCli.mock.calls.map(call => call[0].slice(0, 2))).toEqual([['docx', 'extract'], ['docx', 'blocks']]);
    expect(templates.reference('artifact-template-brand-report').bytes.equals(reference)).toBe(true);
  });
});

describe('bot_artifact_template_create approval', () => {
  /** A runtime whose bot proposes one template save in the first turn. */
  async function propose(policy: { level?: 'supervised' | 'full'; allow?: boolean; afterRead?: boolean } = {}) {
    const { root, workspace, templates, bridge, createTemplate } = await fixture();
    const tools = [...hyperBotArtifactTemplateTools(workspace, bridge, templates), ...hyperBotFileTools(workspace)];
    const complete = vi.fn<HyperBotsEngine['complete']>();
    if (policy.afterRead) complete.mockResolvedValueOnce({
      message: { role: 'assistant', content: null, tool_calls: [{ id: 'read', type: 'function', function: { name: 'bot_list_files', arguments: '{}' } }] }, finishReason: 'tool_calls',
    });
    complete.mockResolvedValueOnce({ message: { role: 'assistant', content: null, tool_calls: [{ id: 'save', type: 'function', function: { name: 'bot_artifact_template_create', arguments: JSON.stringify(input) } }] }, finishReason: 'tool_calls' })
      .mockResolvedValue({ message: { role: 'assistant', content: 'Done.' }, finishReason: 'stop' });
    const runtime = new HyperBotsRuntime({ store: new HyperBotsStore(path.join(root, 'state.json')), workspace, engine: { complete }, tools: new HyperBotsTools(tools), defaultModel: async () => 'model' });
    const settings = runtime.settings();
    runtime.saveSettings({ ...settings, ...(policy.level && { permissionLevel: policy.level }), bots: settings.bots.map(bot => bot.id !== 'scout' ? bot : {
      ...bot, tools: [...new Set([...bot.tools, 'bot_artifact_template_list', 'bot_artifact_template_create'] as const)],
      ...(policy.allow && { toolPolicies: { bot_artifact_template_create: 'allow' as const } }),
    }) });
    expect(runtime.settings().bots.find(bot => bot.id === 'scout')!.tools).toContain('bot_artifact_template_create');
    await runtime.post({ roomId: 'dm-scout', text: 'Save brand.docx as a template.', clientMessageId: randomUUID() });
    await runtime.idle();
    const approval = runtime.snapshot('dm-scout').approvals.find(row => row.tool === 'bot_artifact_template_create')!;
    return { runtime, approval, createTemplate, templates };
  }

  it('waits for the owner under the default file-tool policy and at the Full permission level', async () => {
    for (const level of [undefined, 'full'] as const) {
      const { runtime, approval, createTemplate, templates } = await propose({ level });
      expect(approval).toMatchObject({ status: 'pending', decidedBy: null });
      expect(createTemplate).not.toHaveBeenCalled();
      expect(templates.list()).toEqual([]);
      await runtime.stop();
    }
  });

  it('asks before saving an account-wide template after a file read even with saved Allow', async () => {
    const { runtime, approval, createTemplate, templates } = await propose({ level: 'full', allow: true, afterRead: true });
    expect(runtime.snapshot('dm-scout').approvals).toContainEqual(expect.objectContaining({ tool: 'bot_list_files', status: 'done' }));
    expect(approval).toMatchObject({ status: 'pending', decidedBy: null });
    expect(approval.turnId).toBeUndefined();
    expect(createTemplate).not.toHaveBeenCalled();
    expect(templates.list()).toEqual([]);
    runtime.decide(approval.id, true);
    await runtime.idle();
    expect(createTemplate).toHaveBeenCalledTimes(1);
    await runtime.stop();
  });

  it('runs without a card only when the owner explicitly allowed the tool', async () => {
    const { runtime, approval, createTemplate } = await propose({ allow: true });
    expect(approval).toMatchObject({ status: 'done', decidedBy: 'policy' });
    expect(createTemplate).toHaveBeenCalledTimes(1);
    await runtime.stop();
  });
});

describe('Hyper-Bot template chat', () => {
  const roomId = 'dm-scout';
  const plain = { name: 'Report.docx', format: 'docx', spec: { title: 'Report' }, verify: false, destination: 'bot' };
  const copy = { ...plain, templateName: 'brand.docx' };
  const call = (name: string, args: unknown) => ({ message: { role: 'assistant' as const, content: null,
    tool_calls: [{ id: randomUUID(), type: 'function' as const, function: { name, arguments: JSON.stringify(args) } }] }, finishReason: 'tool_calls' });
  async function chat() {
    const f = await fixture();
    const complete = vi.fn<HyperBotsEngine['complete']>().mockResolvedValue({ message: { role: 'assistant', content: 'Done.' }, finishReason: 'stop' });
    const tools = new HyperBotsTools([...hyperBotArtifactTools(f.workspace, f.bridge, f.resolveProject, f.templates), f.list, f.createTool, ...hyperBotFileTools(f.workspace)]);
    const start = () => {
      const store = new HyperBotsStore(path.join(f.root, 'chat.json'));
      const runtime = new HyperBotsRuntime({ store, workspace: f.workspace, artifactTemplates: f.templates, engine: { complete }, tools,
        resolveProject: f.resolveProject, defaultModel: async () => 'model' });
      const settings = runtime.settings();
      runtime.saveSettings({ ...settings, bots: settings.bots.map(bot => bot.id !== 'scout' ? bot : {
        ...bot, tools: [f.list.name, f.createTool.name, 'bot_artifact_create', 'bot_artifact_edit', 'bot_create_file'],
        toolPolicies: { bot_artifact_edit: 'ask' as const },
      }) });
      runtime.start();
      return runtime;
    };
    const runtime = start();
    const post = async (args: unknown, tool = 'bot_artifact_create') => {
      complete.mockResolvedValueOnce(call(tool, args));
      await runtime.post({ roomId, clientMessageId: randomUUID(), text: 'Make a file', templateChat: true });
      await runtime.idle();
      return runtime.snapshot(roomId, 30);
    };
    return { ...f, runtime, start, post, tools, complete };
  }

  it('offers a verified output once, survives restart, requires separate approval, and remembers only the template identifier', async () => {
    const f = await chat();
    const reply = (await f.post(copy)).messages.at(-1)!;
    expect(reply.templateOffers).toMatchObject([{ file: { name: 'Report.docx', type: 'docx' } }]);
    expect(f.templates.list()).toEqual([]);
    await f.runtime.stop();
    const runtime = f.start();
    const answer = { messageId: reply.id, offerId: reply.templateOffers![0]!.id, templateName: 'Team Report' };
    runtime.answerTemplate(answer);
    expect(() => runtime.answerTemplate(answer)).toThrow(/no longer/);
    await runtime.idle();
    const pending = runtime.snapshot(roomId, 30).approvals.find(row => row.status === 'pending')!;
    expect(pending).toMatchObject({ tool: 'bot_artifact_template_create', args: { name: 'Report.docx', templateName: 'Team Report' } });
    expect(f.createTemplate).not.toHaveBeenCalled();
    runtime.decide(pending.id, true);
    await runtime.idle();
    expect(f.templates.reference('artifact-template-team-report').bytes.equals(f.bytes)).toBe(true);
    expect(runtime.notes('scout').files.find(file => file.path === 'memory/templates.md')?.content).toContain('DOCX · artifact-template-team-report');
    expect(runtime.snapshot(roomId).messages).toHaveLength(2);
    expect(f.complete).toHaveBeenCalledTimes(2);
    await runtime.stop();
  });

  it('does not change memory when it is off and keeps a duplicate name available for correction', async () => {
    const f = await chat();
    const profile = f.runtime.personalization('scout');
    f.runtime.savePersonalization({ botId: 'scout', revision: profile.revision, change: { type: 'mode', mode: 'off' } });
    await (await f.create(input)).run();
    const reply = (await f.post(copy)).messages.at(-1)!;
    const answer = { messageId: reply.id, offerId: reply.templateOffers![0]!.id };
    expect(() => f.runtime.answerTemplate({ ...answer, templateName: 'Brand Report' })).toThrow(/another template name/);
    f.runtime.answerTemplate({ ...answer, templateName: 'מכירות' });
    await f.runtime.idle();
    const pending = f.runtime.snapshot(roomId).approvals.find(row => row.status === 'pending')!;
    f.runtime.decide(pending.id, true);
    await f.runtime.idle();
    expect(f.templates.list()).toContainEqual(expect.objectContaining({ name: 'מכירות', templateId: 'artifact-template-u-12084e7c30dd30d5' }));
    expect(hyperBotArtifactTemplateIdFor('תכנית 2026')).not.toBe(hyperBotArtifactTemplateIdFor('תבנית 2026'));
    expect(f.runtime.notes('scout').files.some(file => file.path === 'memory/templates.md')).toBe(false);
    await f.runtime.stop();
  });

  it('dismisses without a write, and rejects an edited output before asking for approval', async () => {
    const f = await chat();
    const reply = (await f.post(copy)).messages.at(-1)!;
    f.runtime.answerTemplate({ messageId: reply.id, offerId: reply.templateOffers![0]!.id, templateName: null });
    expect(f.runtime.snapshot(roomId).messages.at(-1)?.templateOffers?.[0]?.dismissed).toBe(true);
    const next = (await f.post({ ...copy, name: 'Next.docx' })).messages.at(-1)!;
    fs.writeFileSync(f.workspace.filePath('scout', 'Next.docx'), await docx('changed'));
    f.runtime.answerTemplate({ messageId: next.id, offerId: next.templateOffers![0]!.id, templateName: 'New report' });
    await f.runtime.idle();
    expect(f.runtime.snapshot(roomId).runs.at(-1)?.status).toBe('failed');
    expect(f.runtime.snapshot(roomId).approvals.some(row => row.tool === f.createTool.name)).toBe(false);
    expect(f.createTemplate).not.toHaveBeenCalled();
    await f.runtime.stop();
  });

  it('waits on compatible account templates, restores the picker and binds an exact rewrite to the same project', async () => {
    const f = await chat();
    await (await f.create(input)).run();
    f.workspace.createInScope({ kind: 'bot', botId: 'scout' }, 'deck.pptx', await pptx(), 'pptx');
    await (await f.create({ ...input, templateName: 'Slides', name: 'deck.pptx' })).run();
    const snapshot = await f.post({ ...plain, destination: 'project', projectId: f.projectId });
    const run = snapshot.runs[0]!;
    expect(run.status).toBe('waiting_approval');
    expect(snapshot.approvals).toEqual([]);
    expect(run.templatePicker?.options.map(row => row.name)).toEqual(['Brand Report']);
    expect(f.runArtifactCli).not.toHaveBeenCalled();
    await f.runtime.stop();
    const runtime = f.start();
    await runtime.idle();
    const choice = { runId: run.id, pickerId: run.templatePicker!.id, templateId: 'artifact-template-brand-report' };
    expect(() => runtime.chooseTemplate({ ...choice, templateId: 'artifact-template-slides' })).toThrow(/unavailable/);
    runtime.chooseTemplate(choice);
    expect(() => runtime.chooseTemplate(choice)).toThrow(/no longer/);
    await runtime.idle();
    const approval = runtime.snapshot(roomId, 30).approvals[0]!;
    expect(approval).toMatchObject({ tool: 'bot_artifact_edit', status: 'pending', args: {
      format: 'docx', action: 'rewrite', templateId: choice.templateId, outputName: plain.name, destination: 'project', projectId: f.projectId,
    } });
    expect(approval.args).not.toHaveProperty('spec');
    runtime.decide(approval.id, false);
    await runtime.idle();
    expect(f.runArtifactCli).not.toHaveBeenCalled();
    await runtime.stop();
  });

  it('retains the original composed report through template selection, approval and restart', async () => {
    const f = await chat();
    await (await f.create(input)).run();
    const spec = { title: 'Q3', blocks: [{ type: 'paragraph', text: 'Sales were $9,132.00.' }] };
    const run = (await f.post({ ...plain, spec })).runs[0]!;
    f.runtime.chooseTemplate({ runId: run.id, pickerId: run.templatePicker!.id, templateId: 'artifact-template-brand-report' });
    await f.runtime.idle();
    const approval = f.runtime.snapshot(roomId).approvals.find(a => a.status === 'pending')!;
    expect(approval.args).not.toHaveProperty('spec');
    expect(f.runtime.snapshot(roomId).runs[0]).not.toHaveProperty('templateDrafts');
    await f.runtime.stop();
    const edit = vi.spyOn(f.tools.get('bot_artifact_edit')!, 'run').mockResolvedValueOnce({ ok: true });
    const resumed = f.start();
    await resumed.idle();
    resumed.decide(approval.id, true);
    await resumed.idle();
    expect(edit).toHaveBeenCalledOnce();
    const context = edit.mock.calls[0]![3]?.officeRewrite!;
    expect(context.request).toBe('Make a file');
    expect(JSON.parse(context.composition!)).toEqual(spec);
    await resumed.stop();
  });

  it('keeps the same draft when the model retries the transformed call after failed validation', async () => {
    const f = await chat();
    await (await f.create(input)).run();
    const spec = { title: 'Revenue', blocks: [{ type: 'paragraph', text: 'Sales were $9,132.00.' }] };
    const run = (await f.post({ ...plain, spec })).runs[0]!;
    f.runtime.chooseTemplate({ runId: run.id, pickerId: run.templatePicker!.id, templateId: 'artifact-template-brand-report' });
    await f.runtime.idle();
    const approval = f.runtime.snapshot(roomId).approvals.find(a => a.status === 'pending')!;
    const edit = vi.spyOn(f.tools.get('bot_artifact_edit')!, 'run')
      .mockRejectedValueOnce(new HyperBotsToolError('refused', 'Layout failed'))
      .mockResolvedValueOnce({ ok: true });
    f.complete.mockResolvedValueOnce(call('bot_artifact_edit', approval.args));
    f.runtime.decide(approval.id, true);
    await f.runtime.idle();
    const second = f.runtime.snapshot(roomId).approvals.find(a => a.status === 'pending')!;
    f.runtime.decide(second.id, true);
    await f.runtime.idle();
    expect(edit.mock.calls.map(c => c[3]?.officeRewrite?.composition)).toEqual([JSON.stringify(spec), JSON.stringify(spec)]);
    expect(fs.readFileSync(path.join(f.root, 'chat.json'), 'utf8')).not.toContain('$9,132.00');
    await f.runtime.stop();
  });

  it.each([['xlsx', 'xlsx_ops'], ['pdf', 'fill']] as const)('offers a template after a successful %s reference copy', (type, action) => {
    const file = { type, name: 'copy.' + type, digest: 'a'.repeat(64), size: 100, botId: 'scout' };
    const approval = { tool: 'bot_artifact_edit', args: { inputName: 'source.' + type, action }, id: randomUUID(),
      status: 'done', botId: 'scout', result: JSON.stringify({ file }) } as Parameters<typeof hyperBotTemplateOffers>[0][number];
    expect(hyperBotTemplateOffers([approval], [file], [])).toEqual([{ id: approval.id, file }]);
    expect(hyperBotTemplateOffers([approval], [], [])).toEqual([]);
  });

  it('uses the original typed request for a managed Office copy and offers to save only validated, attached results', async () => {
    const f = await chat();
    const edit = f.tools.get('bot_artifact_edit')!;
    const run = vi.spyOn(edit, 'run').mockImplementationOnce(async (_args, _signal, _fingerprint, options) => {
      options!.beforeFileWrite!();
      const file = f.workspace.createInScope({ kind: 'bot', botId: 'scout' }, 'Validated.docx', f.bytes, 'docx', { botId: 'scout' });
      return { file };
    });
    const args = { format: 'docx', action: 'rewrite', inputName: 'brand.docx', outputName: 'Validated.docx', destination: 'bot' };
    const waiting = await f.post(args, 'bot_artifact_edit');
    expect(waiting.messages.some(row => row.templateOffers)).toBe(false);
    f.runtime.decide(waiting.approvals[0]!.id, true);
    await f.runtime.idle();
    expect(run.mock.calls[0]![3]?.officeRewrite?.request).toBe('Make a file');
    expect(f.runtime.snapshot(roomId).messages.at(-1)?.templateOffers?.[0]?.file.name).toBe('Validated.docx');
    await f.runtime.stop();
  });

  it('uses a compatible Excel template with basic file generation and preserves literal cells separately from formulas', async () => {
    const f = await chat();
    const sheets = [{ name: 'Summary', rows: [['Code', 'Total'], ['=ABC', { value: '=SUM(B3:B4)', formula: true }]] }];
    const source = { format: 'xlsx' as const, name: 'Sales.xlsx', sheets };
    const { bytes } = await hyperBotGenerateFile(source);
    f.workspace.createInScope({ kind: 'bot', botId: 'scout' }, source.name, bytes, 'xlsx');
    await (await f.create({ ...input, templateName: 'Sales', name: source.name })).run();
    const run = (await f.post({ ...source, name: 'Accounts.xlsx', destination: 'bot' }, 'bot_create_file')).runs[0]!;
    expect(run.templatePicker?.options.map(row => row.name)).toEqual(['Sales']);
    f.runtime.chooseTemplate({ runId: run.id, pickerId: run.templatePicker!.id, templateId: 'artifact-template-sales' });
    await f.runtime.idle();
    expect(f.runtime.snapshot(roomId).approvals[0]?.error).toBeNull();
    expect(f.runtime.snapshot(roomId).approvals[0]).toMatchObject({ status: 'done', tool: 'bot_artifact_create', args: {
      templateId: 'artifact-template-sales', spec: { sheets: [{ name: 'Summary', rows: [[{ value: '=ABC' }, { formula: 'SUM(B3:B4)' }]] }] },
    } });
    expect(f.runtime.snapshot(roomId).messages.at(-1)?.templateOffers).toBeUndefined();
    await f.runtime.stop();
  });

  it('creates an independent plain presentation after choosing a Word template in the same request', async () => {
    const f = await chat();
    await (await f.create(input)).run();
    const deck = await pptx();
    f.workspace.createInScope({ kind: 'bot', botId: 'scout' }, 'deck.pptx', deck, 'pptx');
    await (await f.create({ ...input, templateName: 'Slides', name: 'deck.pptx' })).run();
    const edit = vi.spyOn(f.tools.get('bot_artifact_edit')!, 'run').mockResolvedValueOnce({ ok: true });
    const run = (await f.post(plain)).runs[0]!;
    f.runtime.chooseTemplate({ runId: run.id, pickerId: run.templatePicker!.id, templateId: 'artifact-template-brand-report' });
    await f.runtime.idle();
    const approval = f.runtime.snapshot(roomId).approvals.find(a => a.status === 'pending')!;
    f.complete.mockResolvedValueOnce(call('bot_artifact_create', { ...plain, name: 'Q3.pptx', format: 'pptx' }));
    f.runtime.decide(approval.id, true);
    await f.runtime.idle();
    const picker = f.runtime.snapshot(roomId).runs[0]!.templatePicker!;
    expect(picker.format).toBe('pptx');
    f.runArtifactCli.mockImplementationOnce(async args => {
      fs.writeFileSync(args[args.indexOf('--out') + 1]!, deck);
      return { ok: true as const, data: {} };
    });
    f.runtime.chooseTemplate({ runId: run.id, pickerId: picker.id, templateId: null });
    await f.runtime.idle();
    const result = f.runtime.snapshot(roomId);
    expect(edit).toHaveBeenCalledOnce();
    expect(result.approvals.find(a => a.tool === 'bot_artifact_create')).toMatchObject({ status: 'done' });
    expect(result.messages.at(-1)?.attachments?.[0]?.name).toBe('Q3.pptx');
    expect(f.runArtifactCli.mock.calls[0]![0]).not.toContain('--template');
    await f.runtime.stop();
  });

  // Replays of HYPER_BOT_FAILURES.md N1 and N25 with made-up letters and template names.
  const ask = async (f: Awaited<ReturnType<typeof chat>>, text: string, tool: string, args: unknown, uploads?: { name: string; data: Uint8Array<ArrayBuffer> }[]) => {
    f.complete.mockResolvedValueOnce(call(tool, args));
    await f.runtime.post({ roomId, clientMessageId: randomUUID(), text, templateChat: true, uploads });
    await f.runtime.idle();
    return f.runtime.snapshot(roomId, 30);
  };
  const decideAll = async (f: Awaited<ReturnType<typeof chat>>) => {
    for (const row of f.runtime.snapshot(roomId, 30).approvals.filter(a => a.status === 'pending')) f.runtime.decide(row.id, true);
    await f.runtime.idle();
  };
  const composed = { name: 'Letter-he.docx', format: 'docx', blocks: [{ type: 'paragraph', text: 'Made-up letter text.' }], destination: 'bot' };

  it('keeps a create call after a failed rewrite of the attached file, even with a template chosen earlier (N1)', async () => {
    const f = await chat();
    await (await f.create(input)).run();
    const edit = vi.spyOn(f.tools.get('bot_artifact_edit')!, 'run').mockRejectedValue(new HyperBotsToolError('refused', 'Layout failed'));
    // The owner chose the saved Word template for a new file earlier in the request. (A request to translate the
    // attached letter now never reaches a picker: a new document for it is refused first, see HyperBotReplay W-design.)
    const first = (await ask(f, 'Write a new letter based on the attached one', 'bot_create_file', composed, [{ name: 'Sample-letter.docx', data: new Uint8Array(await docx('Sample')) }])).runs[0]!;
    f.runtime.chooseTemplate({ runId: first.id, pickerId: first.templatePicker!.id, templateId: 'artifact-template-brand-report' });
    await f.runtime.idle();
    f.complete.mockResolvedValueOnce(call('bot_artifact_edit', { format: 'docx', action: 'rewrite', inputName: 'Sample-letter.docx', outputName: 'Letter-he.docx', destination: 'bot' }));
    await decideAll(f);
    // The rewrite of the attachment failed; the model now composes the file itself.
    const create = call('bot_create_file', { ...composed, name: 'Letter-he2.docx' });
    f.complete.mockResolvedValueOnce(create);
    await decideAll(f);
    await decideAll(f);
    const snapshot = f.runtime.snapshot(roomId, 30);
    expect(snapshot.runs[0]!.templatePicker).toBeUndefined();
    expect(edit.mock.calls.map(c => (c[0] as { inputName?: string; templateId?: string }).inputName ?? (c[0] as { templateId?: string }).templateId))
      .toEqual(['artifact-template-brand-report', 'Sample-letter.docx']);
    // The model's own call stays in its transcript and is answered for itself, not as a rewrite of the template.
    const last = snapshot.approvals.find(a => a.toolCallId === create.message.tool_calls[0]!.id)!;
    expect(last).toMatchObject({ tool: 'bot_create_file', status: 'failed' });
    expect(last.error).toMatch(/cannot bypass a failed or pending managed rewrite/);
    await f.runtime.stop();
  });

  it('does not stop to ask when the request names the saved template the call uses (N25)', async () => {
    const f = await chat();
    await (await f.create(input)).run();
    await (await f.create({ ...input, templateName: 'Zephyr Letter', description: 'Letters.' })).run();
    const rewrite = { format: 'docx', action: 'rewrite', templateId: 'artifact-template-zephyr-letter', outputName: 'Dana.docx', destination: 'bot' };
    const named = await ask(f, 'Use my saved Zephyr Letter template for a letter to Dana', 'bot_artifact_edit', rewrite);
    expect(named.runs[0]!.templatePicker).toBeUndefined();
    expect(named.approvals[0]).toMatchObject({ tool: 'bot_artifact_edit', status: 'pending', args: rewrite });
    // A new Word file that names the template becomes the same layout-keeping rewrite a pick from the card would make.
    const spec = { title: 'Dana', blocks: [{ type: 'paragraph', text: 'Made-up letter text.' }] };
    const created = await ask(f, 'Write Dana a letter with my Zephyr Letter template', 'bot_artifact_create',
      { ...plain, name: 'Dana2.docx', spec, templateId: 'artifact-template-zephyr-letter' });
    expect(created.runs.at(-1)!.templatePicker).toBeUndefined();
    expect(created.approvals.find(a => a.runId === created.runs.at(-1)!.id)).toMatchObject({ tool: 'bot_artifact_edit', status: 'pending',
      args: { format: 'docx', action: 'rewrite', outputName: 'Dana2.docx', templateId: 'artifact-template-zephyr-letter' } });
    await f.runtime.stop();
  });

  it('finds the one saved template a request names (N25)', () => {
    const items = [{ name: 'Letter' }, { name: 'Zephyr Letter' }, { name: 'Brand_Report' }, { name: 'מכתב רשמי' }];
    expect(hyperBotNamedTemplate('Use my saved Zephyr Letter template', items)?.name).toBe('Zephyr Letter');
    expect(hyperBotNamedTemplate('Use the zephyr-letter template.', items)?.name).toBe('Zephyr Letter');
    expect(hyperBotNamedTemplate('Use the brand report', items)?.name).toBe('Brand_Report');
    expect(hyperBotNamedTemplate('השתמש בתבנית "מכתב רשמי" שלי', items)?.name).toBe('מכתב רשמי');
    expect(hyperBotNamedTemplate('Write a newsletter', items)).toBeUndefined();
    expect(hyperBotNamedTemplate('Use Zephyr Letter or Brand Report', items)).toBeUndefined();
    expect(hyperBotNamedTemplate('Use Letter, not Zephyr Letter', items)).toBeUndefined();
    const sales = [{ name: 'Sales Report' }, { name: 'Q4 Sales – Report' }];
    expect(hyperBotNamedTemplate('Use the Q4 Sales – Report template', sales)?.name).toBe('Q4 Sales – Report');
  });

  it('lists the named saved template first when the call names none, and still asks when the request names no template (N25)', async () => {
    const f = await chat();
    await (await f.create(input)).run();
    await (await f.create({ ...input, templateName: 'Zephyr Letter', description: 'Letters.' })).run();
    const plainPicker = (await ask(f, 'Write a letter to Dana', 'bot_create_file', composed)).runs[0]!.templatePicker!;
    expect(plainPicker.options.map(row => row.name)).toEqual(['Brand Report', 'Zephyr Letter']);
    const runs = (await ask(f, 'Write a letter to Dana with the zephyr letter template', 'bot_create_file', composed)).runs;
    expect(runs.at(-1)!.templatePicker!.options.map(row => row.name)).toEqual(['Zephyr Letter', 'Brand Report']);
    await f.runtime.stop();
  });

  it('continues without a template even when the model proposed one, and never offers a plain file for saving', async () => {
    const f = await chat();
    await (await f.create(input)).run();
    const run = (await f.post({ ...plain, templateId: 'artifact-template-brand-report' })).runs[0]!;
    f.runArtifactCli.mockImplementationOnce(async args => {
      fs.writeFileSync(args[args.indexOf('--out') + 1]!, f.bytes);
      return { ok: true as const, data: {} };
    });
    f.runtime.chooseTemplate({ runId: run.id, pickerId: run.templatePicker!.id, templateId: null });
    await f.runtime.idle();
    const snapshot = f.runtime.snapshot(roomId);
    expect(snapshot.runs[0]?.status).toBe('done');
    expect(snapshot.messages.at(-1)?.attachments?.[0]?.name).toBe(plain.name);
    expect(snapshot.messages.at(-1)?.templateOffers).toBeUndefined();
    expect(f.runArtifactCli.mock.calls[0]![0]).not.toContain('--template');
    await f.runtime.stop();
  });
});

describe('template approvals bind the names the owner saw', () => {
  it('refuses a template save from a project renamed after approval, before or during the run', async () => {
    const { create, workspace, projectId, project, bytes, templates, createTemplate } = await fixture();
    workspace.createInScope({ kind: 'project', projectId }, 'deck.docx', bytes, 'docx');
    const args = { ...input, name: 'deck.docx', projectId };
    const approved = await create(args);
    expect(approved.binding.card!.find(row => row.label === 'Reference')!.value).toContain('Alpha');
    project.name = 'Renamed';
    await expect(approved.run()).rejects.toThrow(/changed after this call was approved/);
    expect(createTemplate).not.toHaveBeenCalled();

    // Renamed while the template was being packaged: refused just before publishing.
    project.name = 'Alpha';
    const second = await create(args);
    createTemplate.mockImplementationOnce(async (request: HyperArtifactTemplateCreateInput) => { writePackage(request); project.name = 'Renamed again'; return { ok: true as const, data: {} }; });
    await expect(second.run()).rejects.toThrow(/renamed after this call was approved/);
    expect(templates.list()).toEqual([]);
  });

  it('refuses bot_artifact_create when the destination project or saved template was renamed after approval', async () => {
    const { create, workspace, templates, bridge, projectId, project, resolveProject, root, runArtifactCli } = await fixture();
    await (await create(input)).run();
    const tool = hyperBotArtifactTools(workspace, bridge, resolveProject, templates).find(item => item.name === 'bot_artifact_create')!;
    const args = tool.parse({ name: 'report.docx', format: 'docx', spec: { title: 'Report' }, templateId: 'artifact-template-brand-report', verify: false, destination: 'project', projectId });
    const approve = () => tool.bind!(args, signal, 'scout', { uploads: [] });
    const run = (fingerprint: string) => tool.run(args, signal, fingerprint, { botId: 'scout', delivery: null });

    const first = await approve();
    project.name = 'Renamed';
    await expect(run(first.fingerprint)).rejects.toThrow(/changed after this call was approved/);
    project.name = 'Alpha';

    // The saved template's display name changes after approval.
    const second = await approve();
    const manifest = path.join(root, 'account', 'artifact-templates', 'artifact-template-brand-report', 'artifact-template.json');
    fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, 'utf8')), name: 'Other Brand' }));
    await expect(run(second.fingerprint)).rejects.toThrow(/changed after this call was approved/);
    expect(workspace.listScope({ kind: 'project', projectId })).toEqual([]);

    // Renamed during generation: refused just before the file is saved.
    fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, 'utf8')), name: 'Brand Report' }));
    const third = await approve();
    runArtifactCli.mockImplementationOnce(async (cli: string[]) => {
      fs.copyFileSync(cli[cli.indexOf('--template') + 1]!, cli[cli.indexOf('--out') + 1]!);
      project.name = 'Renamed during generation';
      return { ok: true as const, data: {} };
    });
    await expect(run(third.fingerprint)).rejects.toThrow(/renamed after this call was approved/);
    expect(workspace.listScope({ kind: 'project', projectId })).toEqual([]);
  });
});
