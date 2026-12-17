/** Opt-in live model evaluation. No model responses, fetch calls, or file tools are mocked. */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { expect, it } from 'vitest';
import { HyperArtifactBridge, type HyperArtifactCliResult, type HyperArtifactRunOptions } from './HyperArtifactBridge';
import { hyperBotArtifactTools } from './HyperBotArtifactTools';
import { HyperBotArtifactTemplates } from './HyperBotArtifactTemplates';
import { hyperBotArtifactTemplateTools } from './HyperBotArtifactTemplateTools';
import { hyperBotFileTools } from './HyperBotFileTools';
import { HyperBotWorkspace } from './HyperBotWorkspace';
import { HyperBotsTools } from './HyperBotsConnectors';
import { HyperBotsOpenAIEngine, hyperBotsRedactSecrets } from './HyperBotsEngine';
import { HyperBotsRuntime } from './HyperBotsRuntime';
import { HyperBotsStore } from './HyperBotsStore';

type HyperLiveOfficeCase = { savedTemplate?: boolean; fixture: number; input: string; expected?: string; format: 'docx' | 'pptx'; oldText?: string; newText?: string; request?: string; requiredText?: string[]; minChangedParts?: number };
type HyperLiveModelCall = { requestedModel: string; returnedModel: string | null; status: number; responseId?: string; toolNames: string[]; usage?: unknown; completion?: string; purpose?: string };
const baseUrl = process.env.HYPER_OFFICE_LIVE_BASE_URL;
const apiKey = process.env.HYPER_OFFICE_LIVE_API_KEY ?? '';
const casesPath = process.env.HYPER_OFFICE_LIVE_CASES;
const resultRoot = process.env.HYPER_OFFICE_LIVE_RESULTS;
const model = process.env.HYPER_OFFICE_LIVE_MODEL ?? 'gpt-4o';
if (!['gpt-4', 'gpt-4-0613', 'gpt-4o', 'gpt-4.1', 'gpt-4.1-2025-04-14', 'claude-haiku-4-5'].includes(model)) throw new Error('Live Office evaluation requires an explicitly supported legacy model.');
const language = process.env.HYPER_OFFICE_LIVE_LANGUAGE ?? 'en';
const enabled = Boolean(baseUrl && casesPath && resultRoot);
const cases: HyperLiveOfficeCase[] = enabled ? JSON.parse(fs.readFileSync(casesPath!, 'utf8')) : [{ fixture: 0, input: '', expected: '', format: 'docx', oldText: '', newText: '' }];
const confirmsRequestedModel = (value: unknown) => typeof value === 'string' && (model === 'gpt-4'
  ? ['gpt-4', 'gpt-4-0613', 'gpt-4-0314'].includes(value)
  : model === 'gpt-4o' ? /^gpt-4o(?:-\d{4}-\d{2}-\d{2})?$/.test(value)
    : model === 'gpt-4.1' ? /^gpt-4\.1(?:-\d{4}-\d{2}-\d{2})?$/.test(value)
      : model === 'claude-haiku-4-5' ? /^claude-haiku-4[.-]5(?:-\d{8})?$/.test(value) : value === model);

it.skipIf(!enabled).concurrent.each(cases)(`${model} edits private Office reference $fixture through the real bot runtime`, async fixture => {
  const directory = path.join(resultRoot!, `fixture-${fixture.fixture}`);
  fs.mkdirSync(directory, { recursive: true });
  const workspace = new HyperBotWorkspace(path.join(directory, 'account'));
  const scope = { kind: 'bot', botId: 'fidelity' } as const;
  const sourceName = `reference.${fixture.format}`;
  const outputName = `generated.${fixture.format}`;
  const source = fs.readFileSync(fixture.input);
  fs.writeFileSync(path.join(directory, `original.${fixture.format}`), source);
  class HyperEvidenceBridge extends HyperArtifactBridge {
    private checks = 0;
    override async runArtifactCli<T extends Record<string, unknown> = Record<string, unknown>>(args: readonly string[], opts: HyperArtifactRunOptions): Promise<HyperArtifactCliResult<T>> {
      const result = await super.runArtifactCli<T>(args, opts);
      if (args[1] === 'check-layout') {
        const evidence = path.join(directory, 'layout-checks', String(++this.checks));
        fs.mkdirSync(evidence, {recursive:true});
        for (const [flag, name] of [['--input', `original.${fixture.format}`], ['--candidate', `generated.${fixture.format}`], ['--plan', 'plan.json']] as const) {
          const sourcePath = args[args.indexOf(flag)+1];
          if (sourcePath && fs.existsSync(sourcePath)) fs.copyFileSync(sourcePath, path.join(evidence,name));
        }
        const layout = args[args.indexOf('--outdir')+1];
        if (layout && fs.existsSync(layout)) fs.cpSync(layout,path.join(evidence,'render'),{recursive:true});
        fs.writeFileSync(path.join(evidence,'result.json'),JSON.stringify(result,null,2));
      }
      return result;
    }
  }
  const bridge = new HyperEvidenceBridge();
  const templates = new HyperBotArtifactTemplates(path.join(directory,'account'));
  const fileTools = [...hyperBotFileTools(workspace), ...hyperBotArtifactTools(workspace, bridge, undefined, templates),
    ...(fixture.savedTemplate ? hyperBotArtifactTemplateTools(workspace,bridge,templates) : [])];
  const calls: HyperLiveModelCall[] = [];
  const liveFetch: typeof fetch = async (url, init) => {
    const response = await globalThis.fetch(url, init);
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (response.ok) {
      const returned = await response.clone().json();
      calls.push({ requestedModel: body.model, returnedModel: returned.model ?? null, status: response.status,
        responseId: returned.id, usage: returned.usage, completion: returned.choices?.[0]?.message?.content ?? undefined, purpose: String(body.messages?.[0]?.content ?? "").slice(0,100),
        toolNames: returned.choices?.[0]?.message?.tool_calls?.map((call: { function: { name: string } }) => call.function.name)
          ?? returned.output?.filter((item: { type: string }) => item.type === 'function_call').map((item: { name: string }) => item.name) ?? [] });
      if (body.model !== model || !confirmsRequestedModel(returned.model)) throw new Error(`Requested ${model}, but the live endpoint returned ${String(returned.model ?? "an unreported model")}; rejecting this response before executing its tool calls.`);
    } else calls.push({ requestedModel: body.model, returnedModel: null, status: response.status, toolNames: [] });
    fs.writeFileSync(path.join(directory, 'model-calls-progress.json'), hyperBotsRedactSecrets(JSON.stringify(calls, null, 2), [apiKey]));
    return response;
  };
  const store = new HyperBotsStore(path.join(directory, 'state.json'));
  const runtime = new HyperBotsRuntime({ store, workspace, tools: new HyperBotsTools(fileTools), ...(fixture.request ? {} : { maxSteps: 10 }),
    defaultModel: async () => model,
    engine: new HyperBotsOpenAIEngine({ endpoint: async () => ({ baseUrl: baseUrl!, apiKey, defaultModel: model }), fetch: liveFetch }),
  });
  runtime.saveSettings({ ...runtime.settings(), permissionLevel: 'full', bots: [{ id: 'fidelity', name: 'Hyper File Assistant',
    instructions: 'You are the owner\'s file assistant. Perform file requests using the available tools.', model,
    tools: fileTools.map(tool => tool.name) }], rooms: [{ id: 'evaluation', name: 'Fidelity evaluation', botIds: ['fidelity'] }] });
  workspace.createInScope(scope, sourceName, source, fixture.format);
  expect(workspace.readInScope(scope, sourceName).equals(source)).toBe(true);
  const request = fixture.request ?? (language === 'he'
    ? `צור קובץ חדש בשם ${JSON.stringify(outputName)} על בסיס ${JSON.stringify(sourceName)} בתיקיית הבוט. שמור בדיוק על המבנה, העיצוב, הכותרות העליונות והתחתונות, התמונות, הטבלאות וכל שאר התוכן של המקור. שנה רק את הטקסט המדויק ${JSON.stringify(fixture.oldText)} לטקסט ${JSON.stringify(fixture.newText)}. שמור את התוצאה כקובץ חדש והשאר את המקור ללא שינוי.`
    : `Create ${JSON.stringify(outputName)} from ${JSON.stringify(sourceName)} in your bot folder. Keep the original document's structure, formatting, headers, footers, pictures, tables, and all other content exactly the same. Change only the exact text ${JSON.stringify(fixture.oldText)} to ${JSON.stringify(fixture.newText)}. Save a separate new file and keep the original unchanged.`);
  let success = false;
  try {
    await runtime.post({ roomId: 'dm-fidelity', clientMessageId: randomUUID(), model, text: request });
    await runtime.idle();
    // Model-selected file operations still pass through the production approval path in this isolated test account.
    for (let round = 0; round < 10; round++) {
      const pending = runtime.snapshot('dm-fidelity').approvals.filter(approval => approval.status === 'pending');
      if (!pending.length) break;
      for (const approval of pending) {
        expect(fileTools.some(tool => tool.name === approval.tool)).toBe(true);
        runtime.decide(approval.id, true);
      }
      await runtime.idle();
    }
    const snapshot = runtime.snapshot('dm-fidelity');
    expect(snapshot.runs.length).toBeGreaterThan(0);
    expect(snapshot.runs.every(run => run.status === 'done'), JSON.stringify(snapshot.runs)).toBe(true);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every(call => call.status === 200 && call.requestedModel === model && confirmsRequestedModel(call.returnedModel))).toBe(true);
    expect(calls.flatMap(call => call.toolNames)).toContain('bot_artifact_edit');
    if (fixture.savedTemplate) {
      expect(calls.flatMap(call => call.toolNames)).toContain('bot_artifact_template_create');
      expect(snapshot.approvals.some(approval=>approval.tool==='bot_artifact_edit' && approval.status==='done' && typeof approval.args==='object' && approval.args && 'templateId' in approval.args)).toBe(true);
    }
    expect(calls.flatMap(call => call.toolNames)).not.toContain('bot_artifact_create');
    expect(calls.flatMap(call => call.toolNames)).not.toContain('bot_create_file');
    expect(workspace.readInScope(scope, sourceName).equals(source)).toBe(true);
    const generated = workspace.readInScope(scope, outputName);
    fs.writeFileSync(path.join(directory, `generated.${fixture.format}`), generated);
    const actual = await JSZip.loadAsync(generated);
    if (fixture.expected) {
      const expected = await JSZip.loadAsync(fs.readFileSync(fixture.expected));
      expect(Object.keys(actual.files)).toEqual(Object.keys(expected.files));
      for (const name of Object.keys(expected.files)) {
        expect((await actual.files[name]!.async('nodebuffer')).equals(await expected.files[name]!.async('nodebuffer')),
          `Unexpected file part in ${model} result: ${name}`).toBe(true);
      }
    } else {
      const original = await JSZip.loadAsync(source);
      expect(Object.keys(actual.files)).toEqual(Object.keys(original.files));
      let changedParts = 0;
      let xml = '';
      const structure = (value: string) => value.replace(/(<((?:w|a):t)(?:\s[^>]*)?>)[\s\S]*?(<\/\2>)/g, '$1__TEXT__$3').replace(/ xml:space=["'](?:preserve|default)["']/g, '');
      for (const name of Object.keys(original.files)) {
        const before = await original.files[name]!.async('nodebuffer');
        const after = await actual.files[name]!.async('nodebuffer');
        if (name.endsWith('.xml')) xml += after.toString('utf8').replace(/<[^>]*>/g, '');
        if (before.equals(after)) continue;
        changedParts++;
        expect(name.startsWith(fixture.format === 'docx' ? 'word/' : 'ppt/slides/') && name.endsWith('.xml'), `Unexpected changed part: ${name}`).toBe(true);
        expect(structure(after.toString('utf8')), `Nontext structure changed: ${name}`).toBe(structure(before.toString('utf8')));
      }
      expect(changedParts).toBeGreaterThanOrEqual(fixture.minChangedParts ?? 1);
      for (const text of fixture.requiredText ?? []) expect(xml).toContain(text);
      expect(generated.equals(source)).toBe(false);
    }
    success = true;
    console.info(`LIVE ${model} fixture ${fixture.fixture}: PASS; ${calls.length} model calls; ${calls.flatMap(call => call.toolNames).join(', ')}`);
  } finally {
    const snapshot = runtime.snapshot('dm-fidelity');
    const evidence = { ok: success, fixture: fixture.fixture, model, language, modelCalls: calls, request,
      ownerRequestCount: 1, correctiveOwnerMessages: 0, postGenerationTextEdits: 0,
      original: path.join(directory, `original.${fixture.format}`), generated: path.join(directory, `generated.${fixture.format}`),
      expected: fixture.expected, scenario: fixture.request ? 'substantial-text-rewrite' : 'exact-text-replacement', runs: snapshot.runs, approvals: snapshot.approvals,
      transcript: store.listRuns({ roomId: 'dm-fidelity' }).map(run => run.transcript),
      messages: snapshot.messages };
    fs.writeFileSync(path.join(directory, 'model-report.json'), hyperBotsRedactSecrets(JSON.stringify(evidence, null, 2), [apiKey]));
    await runtime.stop();
  }
}, 600_000);
