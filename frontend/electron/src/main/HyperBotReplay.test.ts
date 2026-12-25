/**
 * Replays of Hyper-Bot failures seen with small models (docs/HYPER_BOT_FAILURES.md).
 *
 * Each case feeds tool calls shaped like the recorded ones through the real runtime argument handling and the real
 * tools, with made-up documents and no model or network: a scripted engine stands in for the model. Add a case here
 * for every fixed failure. Never copy owner documents or their text into this file.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HYPER_BOTS_DEFAULT_SETTINGS } from '@shared/HyperBots';
import type { HyperAgentSample, HyperAgentSampleInput } from './HyperAgentModel';
import { HyperArtifactBridge } from './HyperArtifactBridge';
import { hyperBotArtifactTemplateTools } from './HyperBotArtifactTemplateTools';
import { HyperBotArtifactTemplates } from './HyperBotArtifactTemplates';
import { hyperBotArtifactTools, hyperBotOfficeLines } from './HyperBotArtifactTools';
import { hyperBotFileTools } from './HyperBotFileTools';
import { hyperBotGenerateFile } from './HyperBotGenerateFiles';
import type { HyperBotsAssistantMessage, HyperBotsEngine } from './HyperBotsEngine';
import { HyperBotsRuntime, type HyperBotsToolRegistry } from './HyperBotsRuntime';
import { HyperBotsStore, type HyperBotsChatMessage } from './HyperBotsStore';
import { HyperBotWorkspace } from './HyperBotWorkspace';

type Turn = { name: string; args: unknown } | string;
type Replay = { store: HyperBotsStore; workspace: HyperBotWorkspace; toolResults: unknown[]; modelCalls: number; notices: string[] };

const BOT = 'scribe';
const scope = { kind: 'bot', botId: BOT } as const;
const signal = new AbortController().signal;
const roots: string[] = [];
const bridge = new HyperArtifactBridge();

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function workspaceRoot(): HyperBotWorkspace {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hyper-bot-replay-'));
  roots.push(root);
  return new HyperBotWorkspace(root);
}

/** A made-up Word letter. `split` breaks one placeholder over two runs, as Word often stores template text. */
async function letter(workspace: HyperBotWorkspace, name: string, paragraphs: string[], split?: [string, string]) {
  let { bytes } = await hyperBotGenerateFile({ name, format: 'docx', blocks: paragraphs.map(text => ({ type: 'paragraph' as const, text })) });
  if (split) {
    const zip = await JSZip.loadAsync(bytes);
    const xml = await zip.file('word/document.xml')!.async('string');
    const whole = `>${split[0]}${split[1]}</w:t>`;
    expect(xml.split(whole).length - 1, 'the placeholder is one run before splitting').toBeGreaterThan(0);
    zip.file('word/document.xml', xml.replace(whole, `>${split[0]}</w:t></w:r><w:r><w:t xml:space="preserve">${split[1]}</w:t>`));
    bytes = await zip.generateAsync({ type: 'nodebuffer' });
  }
  workspace.createInScope(scope, name, bytes, 'docx');
}

/** Paragraph text of a saved Word file, read by the real extract tool. */
async function paragraphs(workspace: HyperBotWorkspace, name: string): Promise<string[]> {
  const inspect = hyperBotArtifactTools(workspace, bridge).find(tool => tool.name === 'bot_artifact_inspect')!;
  const read = await inspect.run({ name, action: 'extract' }, signal, null, { botId: BOT, delivery: null }) as { result: { text: string } };
  return read.result.text.split('\n').filter(line => line && !line.startsWith('====='));
}

/**
 * Post the owner message and answer every model turn from the script, in order. `worker`, when given, answers the
 * managed rewrite's own model calls (no tools), with the sampling input it was sent.
 */
async function replay(workspace: HyperBotWorkspace, request: string, turns: Turn[], worker?: (input: HyperAgentSampleInput) => HyperAgentSample): Promise<Replay> {
  const store = new HyperBotsStore(null);
  const toolResults: unknown[] = [];
  // Host notices the model was sent, from the last model turn's messages.
  const notices: string[] = [];
  let modelCalls = 0;
  const engine: HyperBotsEngine = {
    async complete(input) {
      modelCalls++;
      // Rewrite workers call the model without tools; a scripted model never writes prose for them.
      if (!input.tools.length) throw new Error('This replay has no model for a managed rewrite.');
      const seen = input.messages.filter((message: HyperBotsChatMessage) => message.role === 'tool');
      toolResults.splice(0, toolResults.length, ...seen.map(message => JSON.parse((message as { content: string }).content)));
      notices.splice(0, notices.length, ...input.messages.flatMap((message: HyperBotsChatMessage) => message.role === 'user' && typeof message.content === 'string' && message.content.includes('<system-update>') ? [message.content] : []));
      const turn = turns[input.messages.filter((message: HyperBotsChatMessage) => message.role === 'assistant').length] ?? 'Done.';
      const message: HyperBotsAssistantMessage = typeof turn === 'string'
        ? { role: 'assistant', content: turn }
        : { role: 'assistant', content: null, tool_calls: [{ id: `call-${modelCalls}`, type: 'function', function: { name: turn.name, arguments: JSON.stringify(turn.args) } }] };
      return { message, finishReason: 'stop' };
    },
    ...(worker && { async sample(input: HyperAgentSampleInput, sampleSignal: AbortSignal): Promise<HyperAgentSample> {
      if (!input.tools.length) return worker(input);
      const { message } = await engine.complete({ model: input.model, messages: input.messages, tools: input.tools }, sampleSignal);
      return { message, finish: message.tool_calls?.length ? 'tool_calls' : 'stop', incomplete: [] };
    } }),
  };
  const tools = hyperBotArtifactTools(workspace, bridge);
  const registry: HyperBotsToolRegistry = {
    get: name => tools.find(tool => tool.name === name),
    specs: names => names.flatMap(name => tools.filter(tool => tool.name === name)
      .map(tool => ({ type: 'function' as const, function: { name: tool.name, description: tool.description, parameters: tool.parameters } }))),
  };
  const runtime = new HyperBotsRuntime({ store, engine, workspace, tools: registry, defaultModel: async () => 'small-free-model' });
  runtime.saveSettings({
    version: 1, projectToolsVersion: 1, projectDistributionVersion: 1, projectSharingVersion: 1, outlookRemovalVersion: 1,
    projectDocumentsVersion: 1, liveExcelVersion: 1, projectCreationVersion: 1, mailOrganizeVersion: 1,
    permissionLevel: 'full',
    bots: [{ id: BOT, name: 'Scribe', instructions: 'You edit Word files.', model: 'small-free-model', tools: ['bot_artifact_edit', 'bot_artifact_inspect'] }],
    rooms: [{ id: 'letters', name: 'Letters', botIds: [BOT] }],
    policy: { ...HYPER_BOTS_DEFAULT_SETTINGS.policy },
  });
  try {
    await runtime.post({ roomId: `dm-${BOT}`, text: request, clientMessageId: randomUUID() });
    await runtime.idle();
  } finally {
    await runtime.stop();
  }
  return { store, workspace, toolResults, modelCalls, notices };
}

const edit = (args: Record<string, unknown>) => ({ name: 'bot_artifact_edit', args: { format: 'docx', destination: 'bot', ...args } });
const untrusted = (result: unknown) => (result as { untrusted_data?: Record<string, unknown> }).untrusted_data ?? result as Record<string, unknown>;

describe('Hyper-Bot replay: exact replacement maps (F1)', () => {
  // Shaped like the recorded call: a full Hebrew wording for an English placeholder letter, one value used twice.
  const source = [
    'CLIENT FULL NAME',
    'OFFICE ADDRESS',
    'TELEPHONE LINE',
    'Dear CLIENT NAME,',
    'Thank you for meeting our team last week. We would like to send you the revised plan for the garden project.',
    'Kind regards,',
    'TELEPHONE LINE',
  ];
  const replacements = {
    'CLIENT FULL NAME': 'דנה לוי',
    'OFFICE ADDRESS': 'רחוב הדקל 7, חיפה',
    'TELEPHONE LINE': '04-5550199',
    'Dear CLIENT NAME,': 'דנה היקרה,',
    'Thank you for meeting our team last week. We would like to send you the revised plan for the garden project.': 'תודה שנפגשת עם הצוות שלנו בשבוע שעבר. נשמח לשלוח לך את התוכנית המעודכנת לפרויקט הגינה.',
    'Kind regards,': 'בברכה,',
  };

  it('saves the values the model asked for, exactly, and tells it what changed', async () => {
    const workspace = workspaceRoot();
    await letter(workspace, 'letter.docx', source, ['TELEPHONE', ' LINE']);
    const run = await replay(workspace, 'Please use 04-5550199 for both phone placeholders. Go ahead with the exact Hebrew text replacements and return Dana.docx.', [
      edit({ action: 'replace', inputName: 'letter.docx', outputName: 'Dana.docx', replacements }),
      'Dana.docx is ready.',
    ]);
    // The call stays an exact replace; it is not turned into a rewrite that drops the map.
    const approval = run.store.listApprovals().find(a => a.tool === 'bot_artifact_edit')!;
    expect(approval.status).toBe('done');
    expect(approval.args).toMatchObject({ action: 'replace', replacements });
    expect(await paragraphs(workspace, 'Dana.docx')).toEqual(source.map(text => replacements[text as keyof typeof replacements]));
    // The model reads which texts changed and how often, not just ok: true.
    const result = untrusted(run.toolResults.at(-1));
    expect(result.changed).toMatchObject({ summary: expect.stringMatching(/^Replaced 6 requested texts exactly as given \(7 places/) });
    expect((result.changed as { changes: unknown[] }).changes).toContainEqual({ before: 'TELEPHONE LINE', after: '04-5550199', count: 2 });
  });

  it('keeps a corrected date exactly as requested in a Hebrew letter', async () => {
    const workspace = workspaceRoot();
    const hebrew = ['חיפה, 16, 20XX', 'לכבוד נועה כהן', 'שלום רב,', 'מצורף המכתב המעודכן.'];
    await letter(workspace, 'מכתב.docx', hebrew);
    const run = await replay(workspace, 'שנה את התאריך ל־24 בדצמבר 2026 והחזר קובץ וורד.', [
      edit({ action: 'replace', inputName: 'מכתב.docx', outputName: 'מכתב מעודכן.docx', replacements: { '16, 20XX': '24 בדצמבר 2026' } }),
      'המכתב מוכן.',
    ]);
    expect(run.store.listApprovals().find(a => a.tool === 'bot_artifact_edit')?.status).toBe('done');
    expect(await paragraphs(workspace, 'מכתב מעודכן.docx')).toEqual(['חיפה, 24 בדצמבר 2026', ...hebrew.slice(1)]);
  });

  it('still tells the model what changed when a long translation result is shortened', async () => {
    const workspace = workspaceRoot();
    const long = Array.from({ length: 30 }, (_, at) => `Paragraph ${at + 1} describes the garden plan in detail. `.repeat(7).trim());
    await letter(workspace, 'plan.docx', long);
    const map = Object.fromEntries(long.map((text, at) => [text, `פסקה ${at + 1} מתארת את תוכנית הגינה בפירוט. `.repeat(8).trim()]));
    const run = await replay(workspace, 'Translate the whole plan to Hebrew with these exact paragraphs.', [
      edit({ action: 'replace', inputName: 'plan.docx', outputName: 'plan-he.docx', replacements: map }),
      'Done.',
    ]);
    expect(run.store.listApprovals().find(a => a.tool === 'bot_artifact_edit')?.status).toBe('done');
    expect(await paragraphs(workspace, 'plan-he.docx')).toEqual(long.map(text => map[text]));
    const result = untrusted(run.toolResults.at(-1));
    expect(result.truncated).toBeTruthy();
    expect((result.changed as { summary: string }).summary).toMatch(/^Replaced 30 requested texts exactly as given \(30 places/);
  });

  it('saves nothing and says why when a requested text is not in the file', async () => {
    const workspace = workspaceRoot();
    await letter(workspace, 'letter.docx', source);
    const run = await replay(workspace, 'Replace the name and the fax number.', [
      edit({ action: 'replace', inputName: 'letter.docx', outputName: 'Dana.docx', replacements: { 'CLIENT FULL NAME': 'דנה לוי', 'FAX NUMBER': '04-5550100' } }),
      'Done.',
    ]);
    expect(run.store.listApprovals().find(a => a.tool === 'bot_artifact_edit')?.status).toBe('failed');
    expect(workspace.list(BOT).map(file => file.name)).not.toContain('Dana.docx');
    expect(JSON.stringify(run.toolResults.at(-1))).toMatch(/not found.*FAX NUMBER.*Nothing was saved\./);
  });

  it('still sends a malformed map to the managed rewrite, which never saves unchecked text', async () => {
    const workspace = workspaceRoot();
    await letter(workspace, 'letter.docx', source);
    const run = await replay(workspace, 'Rewrite the letter for a new client and keep its layout.', [
      edit({ action: 'replace', inputName: 'letter.docx', outputName: 'Dana.docx', replacements: '{"CLIENT FULL NAME": "Dana"' }),
      'Done.',
    ]);
    expect(run.store.listApprovals().find(a => a.tool === 'bot_artifact_edit')?.args).toEqual({ format: 'docx', action: 'rewrite', inputName: 'letter.docx', outputName: 'Dana.docx', destination: 'bot' });
    expect(workspace.list(BOT).map(file => file.name)).not.toContain('Dana.docx');
  });
});

describe('Hyper-Bot replay: Stop during a managed rewrite (N29)', () => {
  // Recorded: the owner pressed Stop while the rewrite worker was still writing text; the call was kept as
  // "outcome unknown" although a managed rewrite saves only after validation, so nothing had been saved.
  it('records the stopped rewrite as failed with nothing saved, not as an unknown outcome', async () => {
    const workspace = workspaceRoot();
    await letter(workspace, 'letter.docx', ['CLIENT FULL NAME', 'Dear CLIENT NAME,', 'Thank you for your order.']);
    const store = new HyperBotsStore(null);
    let workerStarted!: () => void;
    const working = new Promise<void>(resolve => { workerStarted = resolve; });
    let assistantTurns = 0;
    const engine: HyperBotsEngine = {
      async complete(input, workerSignal) {
        if (!input.tools.length) {
          // The rewrite worker: a slow small model that is still writing when the owner presses Stop.
          workerStarted();
          await new Promise((_resolve, reject) => workerSignal?.addEventListener('abort', () => reject(new Error('This operation was aborted')), { once: true }));
          throw new Error('unreachable');
        }
        const message: HyperBotsAssistantMessage = assistantTurns++ === 0
          ? { role: 'assistant', content: null, tool_calls: [{ id: 'call-rewrite', type: 'function', function: { name: 'bot_artifact_edit', arguments: JSON.stringify(edit({ action: 'rewrite', inputName: 'letter.docx', outputName: 'Erin.docx' }).args) } }] }
          : { role: 'assistant', content: 'Stopped.' };
        return { message, finishReason: 'stop' };
      },
    };
    const tools = hyperBotArtifactTools(workspace, bridge);
    const runtime = new HyperBotsRuntime({ store, engine, workspace, defaultModel: async () => 'small-free-model', tools: {
      get: name => tools.find(tool => tool.name === name),
      specs: names => names.flatMap(name => tools.filter(tool => tool.name === name)
        .map(tool => ({ type: 'function' as const, function: { name: tool.name, description: tool.description, parameters: tool.parameters } }))),
    } });
    runtime.saveSettings({
      version: 1, projectToolsVersion: 1, projectDistributionVersion: 1, projectSharingVersion: 1, outlookRemovalVersion: 1,
      projectDocumentsVersion: 1, liveExcelVersion: 1, projectCreationVersion: 1, mailOrganizeVersion: 1,
      permissionLevel: 'full',
      bots: [{ id: BOT, name: 'Scribe', instructions: 'You edit Word files.', model: 'small-free-model', tools: ['bot_artifact_edit'] }],
      rooms: [{ id: 'letters', name: 'Letters', botIds: [BOT] }],
      policy: { ...HYPER_BOTS_DEFAULT_SETTINGS.policy },
    });
    try {
      const post = await runtime.post({ roomId: `dm-${BOT}`, text: 'Rewrite the letter for Erin Watts and keep its layout.', clientMessageId: randomUUID() });
      await working;
      await runtime.stopRun(post.runs[0]!.id);
      await runtime.idle();
    } finally {
      await runtime.stop();
    }
    const approval = store.listApprovals().find(a => a.tool === 'bot_artifact_edit')!;
    expect(approval).toMatchObject({ status: 'failed', error: 'Stopped before saving; no file was created.' });
    expect(workspace.list(BOT).map(file => file.name)).not.toContain('Erin.docx');
  }, 60_000);
});

const plan = (steps: Array<[string, 'pending' | 'in_progress' | 'completed']>) => ({ name: 'update_plan', args: { plan: steps.map(([step, status]) => ({ step, status })) } });
const botReplies = (run: Replay) => run.store.listMessages(`dm-${BOT}`).filter(message => message.author.kind === 'bot').map(message => message.text);

describe('Hyper-Bot replay: plan card and held answers (N8, N21)', () => {
  // Shaped like the recorded run: the model reports a blocker while a plan step is open, then marks the report done.
  it('delivers the report held back by the open plan instead of only "I have reported the blocker"', async () => {
    const workspace = workspaceRoot();
    await letter(workspace, 'letter.docx', ['CLIENT NAME', 'Dear CLIENT NAME,']);
    const report = 'I could not finish: the layout check rejected the new letter, so nothing was saved.';
    const run = await replay(workspace, 'Fill in the letter for Dana and return a Word file.', [
      plan([['Edit letter', 'completed'], ['Report blocker', 'in_progress']]),
      report,
      plan([['Edit letter', 'completed'], ['Report blocker', 'completed']]),
      'I have reported the blocker.',
    ]);
    expect(run.notices.some(text => text.includes('still has open steps') && text.includes('was not shown to the owner'))).toBe(true);
    expect(botReplies(run)).toEqual([report + '\n\nI have reported the blocker.']);
  });

  it('does not push a plan right after a step that failed', async () => {
    const workspace = workspaceRoot();
    await letter(workspace, 'letter.docx', ['CLIENT NAME', 'Dear CLIENT NAME,']);
    const inspect = (name: string) => ({ name: 'bot_artifact_inspect', args: { name, action: 'extract' } });
    const run = await replay(workspace, 'Read the letter twice and then the signed copy.', [
      inspect('letter.docx'),
      inspect('letter.docx'),
      inspect('signed.docx'),
      'The signed copy is not in the workspace.',
    ]);
    expect(JSON.stringify(run.toolResults.at(-1))).toMatch(/error/i);
    expect(run.notices.join('\n')).not.toContain('This task has several steps');
    expect(botReplies(run)).toEqual(['The signed copy is not in the workspace.']);
  });
});

describe('Hyper-Bot replay: two identical placeholder lines take different values (N7)', () => {
  // Shaped like the recorded letter: the sender's and the recipient's phone are both the same placeholder line, and the
  // owner gives two numbers. One replacement key cannot hold both, so the sender's line got the recipient's number.
  const source = [
    'SENDER FULL NAME',
    'PHONE NUMBER',
    'RECIPIENT FULL NAME',
    'PHONE NUMBER',
    'Dear RECIPIENT NAME,',
    'Thank you for visiting the orchard on Sunday. Our picking schedule for the season is attached.',
    'Kind regards,',
  ];
  const request = 'Fill in the letter: from Noa Levin, phone 04-5550123, to Omer Katz, phone 03-5550145. Return Omer.docx.';
  const names = { 'SENDER FULL NAME': 'Noa Levin', 'RECIPIENT FULL NAME': 'Omer Katz', 'Dear RECIPIENT NAME,': 'Dear Omer,' };

  it('sets each phone line to its own number in one call, by the ids the extract shows', async () => {
    const workspace = workspaceRoot();
    await letter(workspace, 'letter.docx', source, ['PHONE', ' NUMBER']);
    const run = await replay(workspace, request, [
      { name: 'bot_artifact_inspect', args: { name: 'letter.docx', action: 'extract' } },
      edit({ action: 'replace', inputName: 'letter.docx', outputName: 'Omer.docx', replacements: names,
        edits: [{ id: 'b2', text: '04-5550123' }, { id: 'b4', text: '03-5550145' }] }),
      'Omer.docx is ready.',
    ]);
    // The extract names both copies of the line, in file order, so the scripted ids are the ones a model would read.
    expect(untrusted(run.toolResults[0]).result).toMatchObject({ repeatedLines: [{ text: 'PHONE NUMBER', ids: ['b2', 'b4'] }] });
    const approval = run.store.listApprovals().find(a => a.tool === 'bot_artifact_edit')!;
    expect(approval.status).toBe('done');
    expect(await paragraphs(workspace, 'Omer.docx')).toEqual([
      'Noa Levin', '04-5550123', 'Omer Katz', '03-5550145', 'Dear Omer,', source[5], 'Kind regards,',
    ]);
    const result = untrusted(run.toolResults.at(-1));
    expect(result.changed).toMatchObject({
      summary: expect.stringMatching(/^Set 2 lines by id exactly as given\. Replaced 3 requested texts exactly as given/),
      lines: [{ id: 'b2', before: 'PHONE NUMBER', after: '04-5550123' }, { id: 'b4', before: 'PHONE NUMBER', after: '03-5550145' }],
    });
  });

  it('tells the model which lines one key changed, so the sender does not silently get the recipient\'s number', async () => {
    const workspace = workspaceRoot();
    await letter(workspace, 'letter.docx', source);
    const run = await replay(workspace, request, [
      edit({ action: 'replace', inputName: 'letter.docx', outputName: 'Omer.docx', replacements: { ...names, 'PHONE NUMBER': '03-5550145' } }),
      'Omer.docx is ready.',
    ]);
    expect(run.store.listApprovals().find(a => a.tool === 'bot_artifact_edit')?.status).toBe('done');
    expect(untrusted(run.toolResults.at(-1)).changed).toMatchObject({
      sameTextOnSeveralLines: [{ text: 'PHONE NUMBER', ids: ['b2', 'b4'] }],
      note: expect.stringContaining('edits: [{id, text}]'),
    });
  });

  it('saves nothing when a line id is not in the file', async () => {
    const workspace = workspaceRoot();
    await letter(workspace, 'letter.docx', source);
    const run = await replay(workspace, request, [
      edit({ action: 'replace', inputName: 'letter.docx', outputName: 'Omer.docx', edits: [{ id: 'b40', text: '04-5550123' }] }),
      'Done.',
    ]);
    expect(run.store.listApprovals().find(a => a.tool === 'bot_artifact_edit')?.status).toBe('failed');
    expect(workspace.list(BOT).map(file => file.name)).not.toContain('Omer.docx');
    expect(JSON.stringify(run.toolResults.at(-1))).toMatch(/no line b40 \(its lines are b1 to b7\), so nothing was saved/);
  });
});

describe('Hyper-Bot replay: identical lines inside Word text boxes (N7)', () => {
  // Word keeps every text box twice: the copy it shows (mc:Choice) and a hidden backup for older readers (mc:Fallback).
  // Both copies get line ids, so a model setting "the second PHONE NUMBER" could hit the sender's hidden backup and
  // leave the recipient's box unfilled while the result said two lines were set.
  const boxes = [['SENDER FULL NAME', 'PHONE NUMBER'], ['RECIPIENT FULL NAME', 'PHONE NUMBER']];
  const body = ['Dear RECIPIENT NAME,', 'Thank you for visiting the orchard on Sunday.'];
  const paragraphXml = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  const textBox = (lines: string[], at: number) => {
    const content = `<w:txbxContent>${lines.map(paragraphXml).join('')}</w:txbxContent>`;
    return '<w:p><w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">'
      + '<mc:Choice Requires="wps"><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0">'
      + `<wp:extent cx="2286000" cy="685800"/><wp:docPr id="${at + 10}" name="Text Box ${at + 1}"/>`
      + '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">'
      + '<wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2286000" cy="685800"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr>'
      + `<wps:txbx>${content}</wps:txbx><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice>`
      + `<mc:Fallback><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" style="width:180pt;height:54pt" type="#_x0000_t202"><v:textbox>${content}</v:textbox></v:shape></w:pict></mc:Fallback>`
      + '</mc:AlternateContent></w:r></w:p>';
  };
  /** A made-up letter whose sender and recipient blocks are text boxes. */
  async function boxLetter(workspace: HyperBotWorkspace) {
    const { bytes } = await hyperBotGenerateFile({ name: 'boxes.docx', format: 'docx', blocks: ['BOXES', ...body].map(text => ({ type: 'paragraph' as const, text })) });
    const zip = await JSZip.loadAsync(bytes);
    const xml = await zip.file('word/document.xml')!.async('string');
    const marker = /<w:p\b(?:(?!<w:p\b)[\s\S])*?>BOXES<\/w:t>[\s\S]*?<\/w:p>/;
    expect(xml).toMatch(marker);
    zip.file('word/document.xml', xml.replace(marker, boxes.map(textBox).join('')));
    workspace.createInScope(scope, 'boxes.docx', await zip.generateAsync({ type: 'nodebuffer' }), 'docx');
  }
  const request = 'Fill in the letter: from Noa Levin, phone 04-5550123, to Omer Katz, phone 03-5550145. Return Omer.docx.';

  it('lists only the copies Word shows and sets each hidden backup with its shown line', async () => {
    const workspace = workspaceRoot();
    await boxLetter(workspace);
    // Shown copies are b2 (sender) and b6 (recipient); b4 and b8 are their hidden backups.
    const run = await replay(workspace, request, [
      { name: 'bot_artifact_inspect', args: { name: 'boxes.docx', action: 'extract' } },
      edit({ action: 'replace', inputName: 'boxes.docx', outputName: 'Omer.docx',
        replacements: { 'SENDER FULL NAME': 'Noa Levin', 'RECIPIENT FULL NAME': 'Omer Katz', 'Dear RECIPIENT NAME,': 'Dear Omer,' },
        edits: [{ id: 'b2', text: '04-5550123' }, { id: 'b6', text: '03-5550145' }] }),
      'Omer.docx is ready.',
    ]);
    expect(untrusted(run.toolResults[0]).result).toMatchObject({ repeatedLines: [{ text: 'PHONE NUMBER', ids: ['b2', 'b6'] }] });
    expect(run.store.listApprovals().find(a => a.tool === 'bot_artifact_edit')?.status).toBe('done');
    // Each box shows its own number, and each hidden backup matches the box it belongs to.
    expect(await paragraphs(workspace, 'Omer.docx')).toEqual([
      'Noa Levin', '04-5550123', 'Noa Levin', '04-5550123',
      'Omer Katz', '03-5550145', 'Omer Katz', '03-5550145',
      'Dear Omer,', body[1],
    ]);
    // A key found in one box and its hidden backup changed one line the owner sees: no ids are listed for it.
    expect(untrusted(run.toolResults.at(-1)).changed).not.toHaveProperty('sameTextOnSeveralLines');
  });

  it('refuses a hidden backup id and names the shown line to use', async () => {
    const workspace = workspaceRoot();
    await boxLetter(workspace);
    const run = await replay(workspace, request, [
      edit({ action: 'replace', inputName: 'boxes.docx', outputName: 'Omer.docx', edits: [{ id: 'b2', text: '04-5550123' }, { id: 'b4', text: '03-5550145' }] }),
      'Done.',
    ]);
    expect(run.store.listApprovals().find(a => a.tool === 'bot_artifact_edit')?.status).toBe('failed');
    expect(workspace.list(BOT).map(file => file.name)).not.toContain('Omer.docx');
    expect(JSON.stringify(run.toolResults.at(-1))).toMatch(/b4 is the hidden backup copy of text-box line b2, so nothing was saved/);
  });
});

describe('Hyper-Bot replay: a template letter filled by a small model (s4-en-reuse)', () => {
  // Recorded 2026-12-24: the first rewrite call failed for an output name without ".docx", the next rewrite ran 8 minutes
  // and was cut off, and the exact edit that followed was refused because of those failed rewrites.
  const source = ['Dear CLIENT NAME,', 'Thank you for choosing our garden service this spring.', 'Kind regards,', 'Owner’s Name', 'PHONE NUMBER'];
  const approvals = (run: Replay) => run.store.listApprovals().filter(a => a.tool === 'bot_artifact_edit');

  it('adds the missing .docx to an output name before approval and saves on the first call', async () => {
    const workspace = workspaceRoot();
    await letter(workspace, 'garden.docx', source);
    const run = await replay(workspace, 'Make the garden letter for Mia Stone.', [
      edit({ action: 'replace', inputName: 'garden.docx', outputName: 'Letter for Mia Stone', replacements: { 'CLIENT NAME': 'Mia Stone' } }),
      'Done.',
    ]);
    expect(approvals(run)).toHaveLength(1);
    expect(approvals(run)[0]).toMatchObject({ status: 'done', args: { outputName: 'Letter for Mia Stone.docx' } });
    expect(await paragraphs(workspace, 'Letter for Mia Stone.docx')).toContain('Dear Mia Stone,');
  }, 60_000);

  it('does not count a call refused for its file name as a failed rewrite, so an exact edit still saves', async () => {
    const workspace = workspaceRoot();
    await letter(workspace, 'garden.docx', source);
    const run = await replay(workspace, 'Make the garden letter for Mia Stone, signed by Noa Levin, phone 555-0199.', [
      edit({ action: 'rewrite', inputName: 'garden.docx', outputName: 'Letter for Mia Stone.pdf' }),
      edit({ action: 'replace', inputName: 'garden.docx', outputName: 'Letter for Mia Stone.docx',
        replacements: { 'CLIENT NAME': 'Mia Stone', 'Owner’s Name': 'Noa Levin', 'PHONE NUMBER': '555-0199' } }),
      'Done.',
    ]);
    const [refused, saved] = approvals(run);
    expect(refused).toMatchObject({ status: 'failed' });
    expect(refused.error).toContain('.pdf');
    expect(saved).toMatchObject({ status: 'done' });
    expect(await paragraphs(workspace, 'Letter for Mia Stone.docx')).toEqual(['Dear Mia Stone,', source[1], 'Kind regards,', 'Noa Levin', '555-0199']);
  }, 60_000);

  it('marks a fill that left a mixed-case blank or changed the greeting word as faulty in the review', async () => {
    const workspace = workspaceRoot();
    await letter(workspace, 'garden.docx', source);
    const run = await replay(workspace, 'Make the garden letter for Mia Stone.', [
      edit({ action: 'replace', inputName: 'garden.docx', outputName: 'Mia.docx', replacements: { 'Dear CLIENT NAME,': 'Dearest Mia Stone,', 'PHONE NUMBER': '555-0101' } }),
      'Done.',
    ]);
    const result = untrusted(run.toolResults.at(-1)) as { review: { status: string; findings: Array<{ level: string; code: string; text: string }> } };
    expect(result.review.status).toBe('needs_review');
    expect(result.review.findings.map(f => [f.level, f.code, f.text])).toEqual([
      ['fault', 'frame_changed', 'Dearest Mia Stone,'],
      ['fault', 'placeholder', 'Owner’s Name'],
    ]);
  }, 60_000);

  it('asks for planning answers without reasoning and asks once more when an answer is cut off', async () => {
    const workspace = workspaceRoot();
    await letter(workspace, 'garden.docx', source);
    const asked: HyperAgentSampleInput[] = [];
    const answers: HyperAgentSample[] = [
      { message: { role: 'assistant', content: '{"g' }, finish: 'length', incomplete: [] },
      { message: { role: 'assistant', content: '{}' }, finish: 'stop', incomplete: [] },
      { message: { role: 'assistant', content: '{}' }, finish: 'stop', incomplete: [] },
    ];
    const run = await replay(workspace, 'Make the garden letter for Mia Stone. Just fill in the name and keep everything else as it is.', [
      edit({ action: 'rewrite', inputName: 'garden.docx', outputName: 'Mia.docx' }),
      'Done.',
    ], input => { asked.push(input); return answers.shift() ?? { message: { role: 'assistant', content: '{}' }, finish: 'stop', incomplete: [] }; });
    // The cut-off answer was asked again; the retry's answer was read, and the blanks it left were named once.
    expect(asked).toHaveLength(3);
    expect(asked.map(input => input.reasoning)).toEqual([false, false, false]);
    expect(JSON.parse(asked[2].messages[1].content as string).correction.length).toBeGreaterThan(0);
    const [rewrite] = approvals(run);
    expect(rewrite.status).toBe('failed');
    expect(rewrite.error).toContain('None of the blanks could be filled');
    expect(rewrite.error).not.toContain('cut off');
  }, 60_000);
});

describe('Hyper-Bot replay: an attached English letter asked for in Hebrew, keeping its design (W-design)', () => {
  // Recorded with a small free model: it read the attached letter's text, built a new plain document with
  // bot_create_file, and said the original design was kept. The logo, header, footer, table, frame and colours were gone.
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const recipient = ['RECIPIENT NAME', 'STREET ADDRESS', 'CITY AND POSTAL CODE'];
  const body = [
    'Dear RECIPIENT NAME,',
    'Thank you for visiting our garden design studio last week.',
    'We would be glad to prepare a planting plan for your courtyard.',
    'Kind regards,',
    'SENDER NAME',
    '03-5550100',
  ];
  const run = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  const logo = '<w:p><w:r><w:drawing><wp:inline><wp:extent cx="457200" cy="457200"/><wp:docPr id="1" name="Logo"/>'
    + '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
    + '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="1" name="logo.png"/><pic:cNvPicPr/></pic:nvPicPr>'
    + '<pic:blipFill><a:blip r:embed="rIdLogo"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="457200" cy="457200"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>'
    + '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
  const framed = (text: string) => `<w:p><w:pPr><w:pStyle w:val="LetterAddress"/><w:framePr w:w="4000" w:hSpace="180" w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:y="1"/></w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  const table = '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>'
    + '<w:tr><w:tc><w:p><w:r><w:t>Our reference</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Date</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';

  /** A made-up branded English letter: a logo, a header and footer, a framed address in its own style, a table and a page border. */
  async function brandedLetter(): Promise<Buffer> {
    const { bytes } = await hyperBotGenerateFile({ name: 'letter.docx', format: 'docx', blocks: body.map(text => ({ type: 'paragraph' as const, text })) });
    const zip = await JSZip.loadAsync(bytes);
    let xml = await zip.file('word/document.xml')!.async('string');
    xml = xml.replace('<w:body>', `<w:body>${logo}${recipient.map(framed).join('')}${table}`)
      .replace(/<w:sectPr>/, '<w:sectPr><w:headerReference w:type="default" r:id="rIdHead"/><w:footerReference w:type="default" r:id="rIdFoot"/>')
      .replace(/(<w:pgMar[^>]*\/>)/, '$1<w:pgBorders w:offsetFrom="page"><w:top w:val="single" w:sz="12" w:space="24" w:color="2E7D32"/></w:pgBorders>');
    zip.file('word/document.xml', xml);
    const styles = await zip.file('word/styles.xml')!.async('string');
    zip.file('word/styles.xml', styles.replace('</w:styles>', '<w:style w:type="paragraph" w:customStyle="1" w:styleId="LetterAddress"><w:name w:val="Letter Address"/><w:rPr><w:color w:val="2E7D32"/></w:rPr></w:style></w:styles>'));
    const rels = await zip.file('word/_rels/document.xml.rels')!.async('string');
    zip.file('word/_rels/document.xml.rels', rels.replace('</Relationships>',
      '<Relationship Id="rIdLogo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/logo.png"/>'
      + '<Relationship Id="rIdHead" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>'
      + '<Relationship Id="rIdFoot" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>'));
    const types = await zip.file('[Content_Types].xml')!.async('string');
    zip.file('[Content_Types].xml', types.replace('</Types>',
      '<Override ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml" PartName="/word/header1.xml"/>'
      + '<Override ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml" PartName="/word/footer1.xml"/></Types>'));
    zip.file('word/media/logo.png', PNG);
    zip.file('word/header1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr ${W}>${run('GreenLeaf Studio, garden design')}</w:hdr>`);
    zip.file('word/footer1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr ${W}>${run('12 Willow Lane, Springfield')}</w:ftr>`);
    return zip.generateAsync({ type: 'nodebuffer' });
  }

  /** What a scripted step sees: the tool results so far, and `stop`, which stops the run as the owner's Stop button does. */
  type Seen = { results: Record<string, unknown>[]; stop: () => void };
  type Step = Turn | ((seen: Seen) => Turn);
  /**
   * The owner attaches the letter (or `uploads`) and asks; every model turn comes from the script (a step may read
   * earlier tool results). `templates` turns on the chat's template offers, as the desktop app's Post does.
   */
  async function attached(request: string, steps: Step[], options: { attach?: boolean; uploads?: { name: string; data?: Buffer }[]; templates?: boolean;
    /** An earlier message that attaches the files (answered "Noted."); the request then attaches none. */ earlier?: string;
    /** The model's turns for the earlier message, instead of "Noted." (it may save a file). */ earlierSteps?: Step[];
    /** A second earlier message, attaching nothing (answered "Noted."). */ between?: string;
    /** The request attaches the files again, after the earlier message attached them. */ attachAgain?: boolean;
    /** Stop the run when HyperTask starts checking the lines of a saved file with this name. */ stopOnCheck?: string;
    /** Changes what a tool returns (a review finding the made-up file cannot produce), before HyperTask checks it. */
    tamper?: (tool: string, args: Record<string, unknown>, value: unknown) => unknown;
    /** HyperTask projects by id, each holding a copy of the made-up letter under `letter`. */
    projects?: { id: string; letter: string }[];
    /** How long checking a saved file's lines takes, in milliseconds (a long file in the desktop app). */
    slowCheck?: number;
    /** The refusal before approval lets every call through, so the check of saved files is tested on its own. */
    gateMisses?: boolean;
    /** The owner approves every card (a template save, a write to a project). */
    approve?: boolean } = {}) {
    const workspace = workspaceRoot();
    const templates = options.templates ? new HyperBotArtifactTemplates(fs.mkdtempSync(path.join(os.tmpdir(), 'hyper-bot-replay-templates-'))) : undefined;
    if (templates) roots.push(templates.root);
    const store = new HyperBotsStore(null);
    const seen: Seen = { results: [], stop: () => undefined };
    let phase: 'earlier' | 'request' = options.earlier ? 'earlier' : 'request';
    let offset: number | undefined;
    const engine: HyperBotsEngine = {
      async complete(input) {
        if (!input.tools.length) throw new Error('This replay has no model for a managed rewrite.');
        seen.results = input.messages.filter((message: HyperBotsChatMessage) => message.role === 'tool')
          .map(message => JSON.parse((message as { content: string }).content) as Record<string, unknown>);
        // Steps count the model's turns in this run: the history before its first call (an earlier answer) does not count.
        const turns = input.messages.filter((message: HyperBotsChatMessage) => message.role === 'assistant').length;
        if (phase === 'request') offset ??= turns;
        const step = phase === 'earlier' ? options.earlierSteps?.[turns] ?? 'Noted.' : steps[turns - offset!] ?? 'Done.';
        const turn = typeof step === 'function' ? step(seen) : step;
        const message: HyperBotsAssistantMessage = typeof turn === 'string'
          ? { role: 'assistant', content: turn }
          : { role: 'assistant', content: null, tool_calls: [{ id: `call-${randomUUID()}`, type: 'function', function: { name: turn.name, arguments: JSON.stringify(turn.args) } }] };
        return { message, finishReason: 'stop' };
      },
    };
    const tamper = options.tamper;
    const projects = options.projects ?? [];
    const resolveProject = async (id: string) => projects.some(project => project.id === id) ? { id, name: `Project ${id.slice(0, 4)}` } : null;
    for (const project of projects) workspace.createInScope({ kind: 'project', projectId: project.id }, project.letter, await brandedLetter(), 'docx');
    const tools = [...hyperBotFileTools(workspace), ...hyperBotArtifactTools(workspace, bridge, projects.length ? resolveProject : undefined), ...(templates ? hyperBotArtifactTemplateTools(workspace, bridge, templates) : [])]
      .map(tool => !tamper ? tool : { ...tool, run: async (...call: Parameters<typeof tool.run>) =>
        tamper(tool.name, call[0] as Record<string, unknown>, await (tool.run as (...a: typeof call) => Promise<unknown>)(...call)) });
    const registry: HyperBotsToolRegistry = {
      get: name => tools.find(tool => tool.name === name),
      specs: names => names.flatMap(name => tools.filter(tool => tool.name === name)
        .map(tool => ({ type: 'function' as const, function: { name: tool.name, description: tool.description, parameters: tool.parameters } }))),
    };
    const lines = hyperBotOfficeLines(workspace, bridge);
    const officeLines: typeof lines = async (file, lineSignal) => {
      if (options.stopOnCheck === file.name) seen.stop();
      if (options.slowCheck) await new Promise(resolve => setTimeout(resolve, options.slowCheck));
      return lines(file, lineSignal);
    };
    const runtime = new HyperBotsRuntime({ store, engine, workspace, tools: registry, officeLines, defaultModel: async () => 'small-free-model',
      ...(templates && { artifactTemplates: templates }), ...(projects.length && { resolveProject }) });
    runtime.saveSettings({
      version: 1, projectToolsVersion: 1, projectDistributionVersion: 1, projectSharingVersion: 1, outlookRemovalVersion: 1,
      projectDocumentsVersion: 1, liveExcelVersion: 1, projectCreationVersion: 1, mailOrganizeVersion: 1,
      permissionLevel: 'full',
      bots: [{ id: BOT, name: 'Scribe', instructions: 'You write letters.', model: 'small-free-model',
        tools: ['bot_read_file', 'bot_create_file', 'bot_artifact_create', 'bot_artifact_edit', 'bot_artifact_inspect', ...(templates ? ['bot_artifact_template_create'] : [])] }],
      rooms: [{ id: 'letters', name: 'Letters', botIds: [BOT] }],
      policy: { ...HYPER_BOTS_DEFAULT_SETTINGS.policy },
    });
    const gate = options.gateMisses ? vi.spyOn(runtime as unknown as { mustEditAttachedWord: () => undefined }, 'mustEditAttachedWord').mockReturnValue(undefined) : undefined;
    let stopping: Promise<void> | undefined;
    seen.stop = () => { stopping = runtime.stopRun(runtime.snapshot(`dm-${BOT}`).runs.at(-1)!.id); };
    try {
      const uploads = await Promise.all((options.uploads ?? [{ name: 'English-letter.docx' }])
        .map(async upload => ({ name: upload.name, data: new Uint8Array(upload.data ?? await brandedLetter()) })));
      if (options.earlier) {
        await runtime.post({ roomId: `dm-${BOT}`, text: options.earlier, clientMessageId: randomUUID(), uploads });
        await runtime.idle();
        if (options.between) {
          await runtime.post({ roomId: `dm-${BOT}`, text: options.between, clientMessageId: randomUUID() });
          await runtime.idle();
        }
        phase = 'request';
      }
      await runtime.post({ roomId: `dm-${BOT}`, text: request, clientMessageId: randomUUID(), ...(templates && { templateChat: true }),
        ...(options.attach !== false && (!options.earlier || options.attachAgain) && { uploads }) });
      await runtime.idle();
      // A write to a project (or a template save) waits for the owner's approval card: the owner approves each one.
      for (let card = store.listApprovals().find(approval => approval.status === 'pending'); (projects.length || options.approve) && card;
        card = store.listApprovals().find(approval => approval.status === 'pending')) {
        runtime.decide(card.id, true);
        await runtime.idle();
      }
      // A Stop finishes (and posts its message) after the run's work settles.
      await stopping;
      await runtime.idle();
    } finally {
      gate?.mockRestore();
      await runtime.stop();
    }
    const reply = store.listMessages(`dm-${BOT}`).filter(message => message.author.kind === 'bot').at(-1);
    return { workspace, store, seen, reply };
  }

  const request = 'Please turn the whole attached English Word letter into a Hebrew letter. Translate all the paragraphs, greeting and closing into natural Hebrew. Write to דנה לוי and sign as אורי כהן. Keep the design and use right-to-left paragraphs. Please give me the finished Word file.';
  const plainHebrew = { name: 'bot_create_file', args: { name: 'מכתב.docx', format: 'docx', destination: 'bot',
    blocks: [{ type: 'paragraph', text: 'דנה לוי' }, { type: 'paragraph', text: 'שלום דנה,' }, { type: 'paragraph', text: 'תודה שביקרת בסטודיו שלנו.' }] } };
  const falseClaim = 'The Hebrew Word letter is ready. Kept the original letter design and set right-to-left paragraphs.';
  /** The Hebrew for each line of the made-up letter, by its English text. */
  const hebrew: Record<string, string> = {
    'GreenLeaf Studio, garden design': 'גרינליף סטודיו, עיצוב גינות', '12 Willow Lane, Springfield': 'רחוב הערבה 12, ספרינגפילד',
    'RECIPIENT NAME': 'דנה לוי', 'STREET ADDRESS': 'רחוב הדקל 7', 'CITY AND POSTAL CODE': 'חיפה 3432100',
    'Our reference': 'הסימוכין שלנו', 'Date': 'תאריך', 'Dear RECIPIENT NAME,': 'שלום דנה,',
    'Thank you for visiting our garden design studio last week.': 'תודה שביקרת בשבוע שעבר בסטודיו לעיצוב גינות שלנו.',
    'We would be glad to prepare a planting plan for your courtyard.': 'נשמח להכין תוכנית שתילה לחצר שלך.',
    'Kind regards,': 'בברכה,', 'SENDER NAME': 'אורי כהן', '03-5550100': '03-5550100',
  };
  const lastRefusal = (seen: Seen) => seen.results.at(-1) as { nextCall: { arguments: Record<string, unknown> }; attachedLines: { untrusted_data: { id: string; text: string }[] } };
  /** The edit call the refusal named, with the Hebrew of every listed line (or only of `only`). */
  const translateByIds = (only?: (text: string) => boolean) => (seen: Seen): Turn => {
    const refusal = lastRefusal(seen);
    const lines = refusal.attachedLines.untrusted_data.filter(line => !only || only(line.text));
    return { name: 'bot_artifact_edit', args: { ...refusal.nextCall.arguments, edits: lines.map(line => ({ id: line.id, text: hebrew[line.text] ?? line.text })) } };
  };
  const xmlOf = async (workspace: HyperBotWorkspace, name: string, part = 'word/document.xml') =>
    (await JSZip.loadAsync(workspace.readInScope(scope, name))).file(part)!.async('string');

  it('refuses the new plain document before any approval, with every line id and the edit call; the false claim is not posted', async () => {
    const { workspace, store, seen, reply } = await attached(request, [
      { name: 'bot_read_file', args: { name: 'English-letter.docx' } }, plainHebrew, falseClaim,
    ]);
    // Nothing was proposed or created for the new document.
    expect(store.listApprovals().map(approval => approval.tool)).toEqual(['bot_read_file']);
    expect(workspace.list(BOT).map(file => file.name).filter(name => name.endsWith('.docx'))).toEqual(['English-letter.docx']);
    const refusal = lastRefusal(seen) as unknown as Record<string, unknown> & ReturnType<typeof lastRefusal>;
    expect(String(refusal.error)).toMatch(/^Nothing was created\. The owner asked to translate "English-letter\.docx" into Hebrew and keep its design\./);
    expect(refusal.nextCall.arguments).toMatchObject({ action: 'replace', format: 'docx', inputName: 'English-letter.docx', outputName: 'English-letter-he.docx', destination: 'bot' });
    // Every line has an id: the header, the footer, the framed address, the table cells, the signature and the phone line.
    const texts = refusal.attachedLines.untrusted_data.map(line => line.text);
    for (const text of Object.keys(hebrew)) expect(texts).toContain(text);
    expect((refusal.nextCall.arguments.edits as unknown[]).length).toBe(texts.length);
    // The reply is HyperTask's own: no file was changed, and the model's claim is kept apart as its unconfirmed draft.
    expect(reply?.text).toMatch(/^HyperTask checked this answer: no changed copy of the attached Word file was saved\./);
    expect(reply?.text).not.toMatch(/attached marked/);
    expect(reply?.text).not.toMatch(/Kept the original/);
    expect(reply?.botDraft).toBe(falseClaim);
    expect(reply?.fileChecks).toEqual([expect.objectContaining({ name: 'English-letter.docx', faults: [{ code: 'not_edited' }] })]);
    expect(reply?.templateOffers).toBeUndefined();
  }, 120_000);

  it('translates every line by id after the refusal: the design stays, Hebrew is right-to-left with he-IL, and the reply says what was checked', async () => {
    const { workspace, store, reply } = await attached(request, [plainHebrew, translateByIds(), 'Done: the Hebrew letter is attached.']);
    const saved = store.listApprovals().find(approval => approval.tool === 'bot_artifact_edit')!;
    expect(saved.status).toBe('done');
    const review = (JSON.parse(saved.result!) as { review: Record<string, unknown> }).review;
    expect(review).toMatchObject({ design: { source: 'English-letter.docx', lost: [] }, translation: { language: 'he', notDone: [] } });
    const xml = await xmlOf(workspace, 'English-letter-he.docx');
    expect(xml).toContain('r:embed="rIdLogo"');
    expect(xml).toContain('<w:tbl>');
    expect(xml).toContain('w:framePr');
    expect(xml).toContain('<w:pgBorders');
    expect(xml).toMatch(/<w:bidi\/>[\s\S]*תודה שביקרת/);
    expect(xml).toContain('w:bidi="he-IL"');
    expect(xml).not.toContain('Thank you for visiting');
    expect(await xmlOf(workspace, 'English-letter-he.docx', 'word/header1.xml')).toContain('גרינליף סטודיו');
    expect(await xmlOf(workspace, 'English-letter-he.docx', 'word/footer1.xml')).toContain('רחוב הערבה 12');
    // The model's own words stand, with HyperTask's note that the design was compared and kept.
    expect(reply?.text).toBe('Done: the Hebrew letter is attached.');
    expect(reply?.attachments?.map(file => file.name)).toEqual(['English-letter-he.docx']);
    expect(reply?.fileChecks).toEqual([expect.objectContaining({ name: 'English-letter-he.docx', faults: [], designSource: 'English-letter.docx', framedLeft: 3 })]);
  }, 120_000);

  it('lets a further new document through once the attached letter itself was edited, and says it is a new document', async () => {
    const summary = { name: 'bot_create_file', args: { name: 'summary.docx', format: 'docx', destination: 'bot', blocks: [{ type: 'paragraph', text: 'סיכום קצר' }] } };
    const { workspace, store, reply } = await attached(request, [plainHebrew, translateByIds(), summary, 'Both files are attached.']);
    expect(store.listApprovals().filter(approval => approval.status === 'done').map(approval => approval.tool)).toEqual(['bot_artifact_edit', 'bot_create_file']);
    expect(workspace.list(BOT).map(file => file.name)).toContain('summary.docx');
    expect(reply?.text).toBe('Both files are attached.');
    expect(reply?.fileChecks?.map(check => [check.name, check.faults.length, check.newFrom])).toEqual([
      ['English-letter-he.docx', 0, undefined], ['summary.docx', 0, 'English-letter.docx']]);
  }, 120_000);

  it('reports the lines still in English as not done, marks the file and offers no template', async () => {
    const english = new Set(['GreenLeaf Studio, garden design', '12 Willow Lane, Springfield', 'Kind regards,']);
    const { reply } = await attached(request, [plainHebrew, translateByIds(text => !english.has(text)), 'The whole letter is translated.'], { templates: true });
    const check = reply?.fileChecks?.[0];
    expect(check?.faults.filter(fault => fault.code === 'untranslated').map(fault => fault.text).sort()).toEqual([...english].sort());
    expect(reply?.text).toMatch(/^HyperTask checked the Word files of this answer and found problems/);
    expect(reply?.text).toContain('Not translated: line');
    expect(reply?.botDraft).toBe('The whole letter is translated.');
    expect(reply?.templateOffers).toBeUndefined();
  }, 120_000);

  it('hands over the corrected file, not the draft with faults, and offers only it as a template', async () => {
    const { reply, store } = await attached(request, [
      plainHebrew,
      translateByIds(text => text !== 'Kind regards,'),
      seen => {
        const refusal = seen.results.find(result => result.refused) as unknown as ReturnType<typeof lastRefusal>;
        const id = refusal.attachedLines.untrusted_data.find(line => line.text === 'Kind regards,')!.id;
        return { name: 'bot_artifact_edit', args: { action: 'replace', format: 'docx', inputName: 'English-letter-he.docx', outputName: 'final.docx', destination: 'bot', edits: [{ id, text: 'בברכה,' }] } };
      },
      'The Hebrew letter is ready.',
    ], { templates: true });
    expect(store.listApprovals().map(approval => [approval.tool, approval.status])).toEqual([['bot_artifact_edit', 'done'], ['bot_artifact_edit', 'done']]);
    expect(reply?.text).toBe('The Hebrew letter is ready.');
    expect(reply?.attachments?.map(file => file.name)).toEqual(['final.docx']);
    expect(reply?.fileChecks?.map(check => [check.name, check.faults.length])).toEqual([['final.docx', 0]]);
    expect(reply?.templateOffers?.map(offer => offer.file.name)).toEqual(['final.docx']);
  }, 120_000);

  it('keeps "no changed copy" when the reply only links the original attachment', async () => {
    const { store, reply } = await attached(request, [plainHebrew, 'The Hebrew letter is ready. :artifact{path="English-letter.docx"}']);
    expect(store.listApprovals()).toEqual([]);
    expect(reply?.artifacts?.map(file => file.name)).toEqual(['English-letter.docx']);
    expect(reply?.fileChecks).toEqual([expect.objectContaining({ name: 'English-letter.docx', faults: [{ code: 'not_edited' }] })]);
    expect(reply?.text).toMatch(/^HyperTask checked this answer: no changed copy/);
    expect(reply?.botDraft).toMatch(/The Hebrew letter is ready/);
  }, 120_000);

  it('reads "Do not create a new document" as a request to edit the attached letter', async () => {
    const { store, reply } = await attached('Translate the attached letter into Hebrew. Do not create a new document.', [plainHebrew, falseClaim]);
    expect(store.listApprovals()).toEqual([]);
    expect(reply?.fileChecks?.[0]?.faults).toEqual([{ code: 'not_edited' }]);
    expect(reply?.botDraft).toBe(falseClaim);
  }, 120_000);

  it('asks for each attached letter the request is about, one by one, before any new document', async () => {
    const uploads = [{ name: 'Letter-A.docx' }, { name: 'Letter-B.docx' }];
    const both = await attached('Translate both attached letters into Hebrew and keep their design.', [plainHebrew, translateByIds(), plainHebrew, falseClaim], { uploads });
    expect(both.seen.results.filter(result => result.refused).map(result => (result.attachedFile as { name: string }).name)).toEqual(['Letter-A.docx', 'Letter-B.docx']);
    expect(both.store.listApprovals().map(approval => [approval.tool, approval.status])).toEqual([['bot_artifact_edit', 'done']]);
    expect(both.reply?.fileChecks?.map(check => [check.name, check.faults.map(fault => fault.code)])).toEqual([['Letter-A-he.docx', []], ['Letter-B.docx', ['not_edited']]]);
    // A request naming one of them is about that one.
    const named = await attached('Translate Letter-B.docx into Hebrew and keep its design.', [plainHebrew, 'Stopped.'], { uploads });
    expect((named.seen.results.at(-1)!.attachedFile as { name: string }).name).toBe('Letter-B.docx');
  }, 120_000);

  it('does not count removing comments from the attached letter as translating it', async () => {
    const strip = { name: 'bot_artifact_edit', args: { format: 'docx', action: 'comments_strip', inputName: 'English-letter.docx', outputName: 'clean.docx', destination: 'bot' } };
    const { store, seen, reply } = await attached(request, [plainHebrew, strip, plainHebrew, falseClaim]);
    expect(store.listApprovals().map(approval => [approval.tool, approval.status])).toEqual([['bot_artifact_edit', 'done']]);
    expect(seen.results.filter(result => result.refused)).toHaveLength(2);
    // The cleaned copy is handed over untranslated, and says so; the attached file itself was not changed.
    expect(reply?.fileChecks?.map(check => [check.name, [...new Set(check.faults.map(fault => fault.code))]])).toEqual([['clean.docx', ['untranslated']], ['English-letter.docx', ['not_edited']]]);
  }, 120_000);

  it('keeps the attached letter protected in a follow-up that names it without attaching it again', async () => {
    const { store, seen, reply } = await attached('Please retry the translation of English-letter.docx into Hebrew and keep the design.', [plainHebrew, falseClaim],
      { earlier: 'Here is my letter.' });
    expect(store.listApprovals()).toEqual([]);
    expect(seen.results.filter(result => result.refused)).toHaveLength(1);
    expect(reply?.fileChecks?.[0]?.faults).toEqual([{ code: 'not_edited' }]);
  }, 120_000);

  it('does not count an edit that left every line as it was', async () => {
    const same = (seen: Seen): Turn => {
      const lines = (seen.results.at(-1)!.untrusted_data as { result: { lines: { id: string; text: string }[] } }).result.lines;
      const line = lines.find(row => row.text === 'Kind regards,')!;
      return { name: 'bot_artifact_edit', args: { format: 'docx', action: 'replace', inputName: 'English-letter.docx', outputName: 'same.docx', destination: 'bot', edits: [{ id: line.id, text: line.text }] } };
    };
    const { store, seen } = await attached('Update the address in the attached letter and keep the design.',
      [{ name: 'bot_artifact_inspect', args: { name: 'English-letter.docx', action: 'extract' } }, same, plainHebrew, 'Done.']);
    expect(store.listApprovals().filter(approval => approval.tool === 'bot_create_file')).toEqual([]);
    expect(seen.results.filter(result => result.refused)).toHaveLength(1);
    // A replacement whose new text is the old one changes nothing either.
    const identical = { name: 'bot_artifact_edit', args: { format: 'docx', action: 'replace', inputName: 'English-letter.docx', outputName: 'same.docx', destination: 'bot', replacements: { 'Kind regards,': 'Kind regards,' } } };
    const replaced = await attached('Update the address in the attached letter and keep the design.', [identical, plainHebrew, 'Done.']);
    expect(replaced.store.listApprovals().map(approval => [approval.tool, approval.status])).toEqual([['bot_artifact_edit', 'done']]);
    expect(replaced.seen.results.filter(result => result.refused)).toHaveLength(1);
  }, 120_000);

  it('checks a merge of the attached letter and a cleanup made straight from it', async () => {
    const extra = (await hyperBotGenerateFile({ name: 'add.docx', format: 'docx', blocks: [{ type: 'paragraph', text: 'מסמך נוסף' }] })).bytes;
    const merge = { name: 'bot_artifact_edit', args: { format: 'docx', action: 'merge', inputNames: ['add.docx', 'English-letter.docx'], outputName: 'merged.docx', destination: 'bot' } };
    const merged = await attached('Translate English-letter.docx into Hebrew and keep the design.', [merge, falseClaim],
      { uploads: [{ name: 'add.docx', data: Buffer.from(extra) }, { name: 'English-letter.docx' }] });
    expect(merged.reply?.fileChecks?.[0]).toMatchObject({ name: 'merged.docx', designSource: 'English-letter.docx' });
    expect(merged.reply?.fileChecks?.[0]?.faults.map(fault => fault.code)).toContain('untranslated');
    expect(merged.reply?.botDraft).toBe(falseClaim);
    const strip = { name: 'bot_artifact_edit', args: { format: 'docx', action: 'comments_strip', inputName: 'English-letter.docx', outputName: 'clean.docx', destination: 'bot' } };
    const cleaned = await attached(request, [strip, falseClaim]);
    expect(cleaned.reply?.fileChecks?.[0]?.faults.map(fault => fault.code)).toContain('untranslated');
    expect(cleaned.reply?.botDraft).toBe(falseClaim);
  }, 120_000);

  it('hands over a saved file with its check when the check outlasts the stop\'s two-second wait', async () => {
    const { store, reply } = await attached(request, [plainHebrew, translateByIds(text => text !== 'Kind regards,'), 'Done.'],
      { stopOnCheck: 'English-letter-he.docx', slowCheck: 3_000 });
    expect(store.listApprovals().find(approval => approval.tool === 'bot_artifact_edit')?.status).toBe('done');
    expect(reply?.runEnd).toMatchObject({ cause: 'stopped' });
    expect(reply?.fileChecks).toEqual([expect.objectContaining({ name: 'English-letter-he.docx', faults: [expect.objectContaining({ code: 'untranslated', text: 'Kind regards,' })] })]);
  }, 120_000);

  it('finishes the check of a saved file when the owner stops the run during it', async () => {
    const { reply } = await attached(request, [plainHebrew, translateByIds(text => text !== 'Kind regards,'), 'Done.'], { stopOnCheck: 'English-letter-he.docx' });
    expect(reply?.runEnd).toMatchObject({ cause: 'stopped' });
    expect(reply?.fileChecks).toEqual([expect.objectContaining({ name: 'English-letter-he.docx', faults: [expect.objectContaining({ code: 'untranslated', text: 'Kind regards,' })] })]);
  }, 120_000);

  it('offers no template at all, and shows none of the model\'s own components, in a reply with a faulty file', async () => {
    const summary = { name: 'bot_create_file', args: { name: 'summary.docx', format: 'docx', destination: 'bot', blocks: [{ type: 'paragraph', text: 'סיכום קצר' }] } };
    const panel = 'Both files are ready.\n```openui-lang\nroot = Root([card])\ncard = Card([], "Every line was translated")\n```';
    const faulty = await attached(request, [plainHebrew, translateByIds(text => text !== 'Kind regards,'), summary, panel], { templates: true });
    // A new summary beside a partial translation is refused: only the marked file is handed over.
    expect(faulty.reply?.attachments?.map(file => file.name)).toEqual(['English-letter-he.docx']);
    expect(faulty.reply?.templateOffers).toBeUndefined();
    expect(faulty.reply?.openui).toBeUndefined();
    // The same reply with a complete translation keeps both.
    const clean = await attached(request, [plainHebrew, translateByIds(), summary, panel], { templates: true });
    expect(clean.reply?.templateOffers?.length).toBeGreaterThan(0);
    expect(clean.reply?.openui).toContain('Root([card])');
  }, 120_000);

  it('says no file was saved when the owner stops after reading the letter, before any change', async () => {
    const { reply } = await attached(request, [{ name: 'bot_artifact_inspect', args: { name: 'English-letter.docx', action: 'extract' } }, seen => { seen.stop(); return 'Done.'; }]);
    expect(reply?.runEnd).toMatchObject({ cause: 'stopped' });
    expect(reply?.text).toMatch(/^You stopped this run before it finished\. No file was saved\./);
  }, 120_000);

  it('does not count setting only the title as changing the attached letter', async () => {
    const title = { name: 'bot_artifact_edit', args: { format: 'docx', action: 'replace', inputName: 'English-letter.docx', outputName: 'titled.docx', destination: 'bot', metadata: { title: 'Letter' } } };
    const { store, seen } = await attached('Translate English-letter.docx into Hebrew and keep the design.', [title, plainHebrew, 'Done.']);
    expect(store.listApprovals().map(approval => [approval.tool, approval.status])).toEqual([['bot_artifact_edit', 'done']]);
    expect(seen.results.filter(result => result.refused)).toHaveLength(1);
  }, 120_000);

  it('checks a cleanup of a draft like the draft itself, so removing comments hides no fault', async () => {
    const strip = { name: 'bot_artifact_edit', args: { format: 'docx', action: 'comments_strip', inputName: 'English-letter-he.docx', outputName: 'clean.docx', destination: 'bot' } };
    const { reply } = await attached(request, [plainHebrew, translateByIds(text => text !== 'Kind regards,'), strip, 'The whole letter is translated.']);
    expect(reply?.attachments?.map(file => file.name)).toEqual(['clean.docx']);
    expect(reply?.fileChecks).toEqual([expect.objectContaining({ name: 'clean.docx', designSource: 'English-letter.docx',
      faults: [expect.objectContaining({ code: 'untranslated', text: 'Kind regards,' })] })]);
    expect(reply?.botDraft).toBe('The whole letter is translated.');
  }, 120_000);

  it('keeps a draft fault (a blank left) on a cleanup of that draft, which changes no text', async () => {
    const strip = { name: 'bot_artifact_edit', args: { format: 'docx', action: 'comments_strip', inputName: 'English-letter-he.docx', outputName: 'clean.docx', destination: 'bot' } };
    const placeholder = { level: 'fault', code: 'placeholder', block: 'p1', part: 'word/document.xml', text: '[DATE]', message: 'Line p1 still holds the blank [DATE].' };
    const tamper = (tool: string, args: Record<string, unknown>, value: unknown) => {
      if (tool !== 'bot_artifact_edit' || args.outputName !== 'English-letter-he.docx') return value;
      const result = value as { review?: { version: number; findings: unknown[] } };
      return { ...result, review: { version: 1, sha256: '', ...result.review, findings: [...(result.review?.findings ?? []), placeholder] } };
    };
    const { reply } = await attached(request, [plainHebrew, translateByIds(), strip, 'The letter is clean.'], { tamper });
    expect(reply?.attachments?.map(file => file.name)).toEqual(['clean.docx']);
    expect(reply?.fileChecks).toEqual([expect.objectContaining({ name: 'clean.docx', faults: [expect.objectContaining({ code: 'placeholder', text: '[DATE]' })] })]);
    expect(reply?.botDraft).toBe('The letter is clean.');
  }, 120_000);

  it('keeps what the pages of a draft lost on a text edit of that draft, whose pages are compared with the draft', async () => {
    const fix = { name: 'bot_artifact_edit', args: { format: 'docx', action: 'replace', inputName: 'English-letter-he.docx', outputName: 'final.docx', destination: 'bot', replacements: { 'שלום דנה,': 'שלום דנה!' } } };
    const border = { level: 'fault', code: 'page_border_lost', block: '', part: 'pages', text: '', message: 'The page border of the original is gone.', value: 'border' };
    const tamper = (tool: string, args: Record<string, unknown>, value: unknown) => {
      if (tool !== 'bot_artifact_edit' || args.outputName !== 'English-letter-he.docx') return value;
      const result = value as { review?: { version: number; findings: unknown[] } };
      return { ...result, review: { version: 1, sha256: '', ...result.review, findings: [...(result.review?.findings ?? []), border] } };
    };
    const { reply } = await attached(request, [plainHebrew, translateByIds(), fix, 'The letter is ready.'], { tamper });
    expect(reply?.attachments?.map(file => file.name)).toEqual(['final.docx']);
    expect(reply?.fileChecks).toEqual([expect.objectContaining({ name: 'final.docx', faults: [expect.objectContaining({ code: 'page_border_lost' })] })]);
    expect(reply?.text).toContain('- Its pages lost the page border of the original.');
  }, 120_000);

  it('checks only the attached file asked to be translated for lines left in the source language', async () => {
    const uploads = [{ name: 'English-letter.docx' }, { name: 'report.docx' }];
    const ask = 'Translate English-letter.docx into Hebrew and keep the design; also fix the typo in report.docx, keeping report.docx in English.';
    const fixReport = (seen: Seen): Turn => {
      const lines = (seen.results.at(-1)!.untrusted_data as { result: { lines: { id: string; text: string }[] } }).result.lines;
      const line = lines.find(row => row.text.startsWith('Thank you'))!;
      return { name: 'bot_artifact_edit', args: { format: 'docx', action: 'replace', inputName: 'report.docx', outputName: 'report-fixed.docx', destination: 'bot',
        edits: [{ id: line.id, text: 'Thank you for visiting our garden design studio last week!' }] } };
    };
    const { store, reply } = await attached(ask, [plainHebrew, translateByIds(), { name: 'bot_artifact_inspect', args: { name: 'report.docx', action: 'extract' } }, fixReport, 'Both are done.'], { uploads });
    expect(reply?.fileChecks?.map(check => [check.name, check.faults.map(fault => fault.code)])).toEqual([['English-letter-he.docx', []], ['report-fixed.docx', []]]);
    expect(reply?.text).toBe('Both are done.');
    // The letter's translation was checked; the report's lines were not.
    const reviews = store.listApprovals().filter(approval => approval.tool === 'bot_artifact_edit')
      .map(approval => (JSON.parse(approval.result!) as { review: { translation?: unknown } }).review.translation);
    expect(reviews).toEqual([{ language: 'he', notDone: [], notDoneCount: 0 }, undefined]);
    // A managed rewrite of the file kept in English is not sent to the line edits: only the one to translate is.
    const rewrite = await attached('Translate English-letter.docx into Hebrew and keep the design; also rewrite report.docx in a warmer tone, keeping it in English.',
      [{ name: 'bot_artifact_edit', args: { format: 'docx', action: 'rewrite', inputName: 'report.docx', outputName: 'report-warm.docx', destination: 'bot' } }, 'Stopped.'], { uploads });
    expect(rewrite.store.listApprovals().map(approval => [approval.tool, approval.status])).toEqual([['bot_artifact_edit', 'failed']]);
    expect(String(rewrite.seen.results.at(-1)?.error)).toMatch(/no model for a managed rewrite/);
  }, 120_000);

  it('says no file was saved when the owner stops right after a refused new document', async () => {
    const { reply } = await attached(request, [plainHebrew, seen => { seen.stop(); return translateByIds()(seen); }]);
    expect(reply?.runEnd).toMatchObject({ cause: 'stopped' });
    expect(reply?.text).toMatch(/^You stopped this run before it finished. No file was saved./);
    expect(reply?.fileChecks).toEqual([expect.objectContaining({ name: 'English-letter.docx', faults: [{ code: 'not_edited' }] })]);
  }, 120_000);

  it('refuses a new document for a request that names the attached file instead of saying "attached"', async () => {
    const { store, seen } = await attached('Translate English-letter.docx into Hebrew and keep the design.', [plainHebrew, 'Stopped.']);
    expect(store.listApprovals()).toEqual([]);
    expect(String(seen.results.at(-1)?.error)).toMatch(/^Nothing was created\. The owner asked to translate "English-letter\.docx" into Hebrew/);
  }, 120_000);

  it('compares an edit of a plain draft with the attached original, so one more step hides nothing', async () => {
    const fix = { name: 'bot_artifact_edit', args: { format: 'docx', action: 'replace', inputName: 'מכתב.docx', outputName: 'final.docx', destination: 'bot', replacements: { 'שלום דנה,': 'שלום דנה!' } } };
    const { store, reply } = await attached('Make this letter Hebrew please.', [plainHebrew, fix, falseClaim], { templates: true, gateMisses: true });
    expect(store.listApprovals().map(approval => [approval.tool, approval.status])).toEqual([['bot_create_file', 'done'], ['bot_artifact_edit', 'done']]);
    // The faulty draft is not handed over; the final file is compared with the attached letter, not with the draft.
    expect(reply?.attachments?.map(file => file.name)).toEqual(['final.docx']);
    const check = reply?.fileChecks?.[0];
    expect(check).toMatchObject({ name: 'final.docx', designSource: 'English-letter.docx' });
    expect(check?.faults.map(fault => fault.value)).toEqual(expect.arrayContaining(['pictures', 'headers', 'footers', 'tables']));
    expect(reply?.botDraft).toBe(falseClaim);
    expect(reply?.templateOffers).toBeUndefined();
  }, 120_000);

  it('says what is wrong with a saved file when the run ends early, too', async () => {
    const rewrite = { name: 'bot_artifact_edit', args: { format: 'docx', action: 'rewrite', inputName: 'English-letter-he.docx', outputName: 'polished.docx', destination: 'bot' } };
    const { reply } = await attached(request, [plainHebrew, translateByIds(text => text !== 'Kind regards,'), rewrite, falseClaim]);
    expect(reply?.runEnd).toBeTruthy();
    expect(reply?.attachments?.map(file => file.name)).toEqual(['English-letter-he.docx']);
    expect(reply?.fileChecks).toEqual([expect.objectContaining({ name: 'English-letter-he.docx', faults: [expect.objectContaining({ code: 'untranslated', text: 'Kind regards,' })] })]);
    expect(reply?.text).toContain('Not translated: line');
    expect(reply?.text).not.toMatch(/Kept the original/);
  }, 120_000);

  it('does not let an earlier line edit hide a managed rewrite that failed after it', async () => {
    const ask = 'Rewrite the attached letter in a warmer tone and keep the design.';
    const { store, reply } = await attached(ask, [
      { name: 'bot_artifact_inspect', args: { name: 'English-letter.docx', action: 'extract' } },
      seen => {
        const lines = (seen.results.at(-1)!.untrusted_data as { result: { lines: { id: string; text: string }[] } }).result.lines;
        const line = lines.find(row => row.text.startsWith('Thank you'))!;
        return { name: 'bot_artifact_edit', args: { format: 'docx', action: 'replace', inputName: 'English-letter.docx', outputName: 'A.docx', destination: 'bot',
          edits: [{ id: line.id, text: 'It was a real pleasure to welcome you to our studio last week.' }] } };
      },
      { name: 'bot_artifact_edit', args: { format: 'docx', action: 'rewrite', inputName: 'English-letter.docx', outputName: 'B.docx', destination: 'bot' } },
      'Both versions are ready.',
    ]);
    expect(store.listApprovals().map(approval => [approval.tool, approval.status])).toEqual([
      ['bot_artifact_inspect', 'done'], ['bot_artifact_edit', 'done'], ['bot_artifact_edit', 'failed']]);
    expect(reply?.runEnd).toBeTruthy();
    expect(reply?.text).not.toBe('Both versions are ready.');
  }, 120_000);

  it('lists every line of a long file across extract parts, none lost when the result is stored', async () => {
    const texts = Array.from({ length: 300 }, (_, index) => `Line ${String(index + 1).padStart(3, '0')} of the made-up planting plan.`);
    const { bytes } = await hyperBotGenerateFile({ name: 'long.docx', format: 'docx', blocks: texts.map(text => ({ type: 'paragraph' as const, text })) });
    const read: string[] = [];
    const next = (seen: Seen): Turn => {
      const last = seen.results.at(-1)!;
      expect(JSON.stringify(last)).not.toMatch(/more characters cut|more items cut|resultTruncated/);
      const result = (last.untrusted_data as { result: { lines: { text: string }[]; nextLineOffset: number | null } }).result;
      read.push(...result.lines.map(line => line.text));
      return result.nextLineOffset === null ? 'Done.' : { name: 'bot_artifact_inspect', args: { name: 'long.docx', action: 'extract', lineOffset: result.nextLineOffset } };
    };
    await attached('What does the attached file say?', [{ name: 'bot_artifact_inspect', args: { name: 'long.docx', action: 'extract' } }, ...Array.from({ length: 8 }, () => next)],
      { uploads: [{ name: 'long.docx', data: Buffer.from(bytes) }] });
    expect(read).toEqual(texts);
  }, 120_000);

  it('still creates a new document when the owner clearly asks for a new, separate one', async () => {
    const { workspace, store, reply } = await attached('Write a new, separate Hebrew thank-you note for Dana; the attached letter is only background.',
      [plainHebrew, 'Here is the new note.']);
    expect(store.listApprovals().find(approval => approval.tool === 'bot_create_file')?.status).toBe('done');
    expect(workspace.list(BOT).map(file => file.name)).toContain('מכתב.docx');
    // The model's words stand; HyperTask only says under them that the attached letter's look is not in the new note.
    expect(reply?.text).toBe('Here is the new note.');
    expect(reply?.fileChecks).toEqual([expect.objectContaining({ name: 'מכתב.docx', faults: [], newFrom: 'English-letter.docx' })]);
  }, 120_000);

  it('marks a plain new document made for the attached letter when the refusal misses it', async () => {
    // The refusal is turned off: the call goes through, and the comparison of the saved file still catches it.
    const { reply } = await attached('Make this letter Hebrew please.', [plainHebrew, falseClaim], { gateMisses: true });
    const check = reply?.fileChecks?.[0];
    expect(check).toMatchObject({ name: 'מכתב.docx', designSource: 'English-letter.docx' });
    expect(check?.faults.map(fault => fault.value)).toEqual(expect.arrayContaining(['pictures', 'headers', 'footers', 'tables', 'frames', 'borders', 'styles']));
    expect(reply?.text).not.toMatch(/Kept the original/);
    expect(reply?.botDraft).toBe(falseClaim);
  }, 120_000);

  it('routes a managed rewrite that translates the attached letter to the line edits, saving nothing', async () => {
    const { workspace, store, seen } = await attached(request, [
      { name: 'bot_artifact_edit', args: { format: 'docx', action: 'rewrite', inputName: 'English-letter.docx', outputName: 'Hebrew.docx', destination: 'bot' } },
      'Stopped.',
    ]);
    expect(store.listApprovals()).toEqual([]);
    expect(workspace.list(BOT).map(file => file.name).filter(name => name.endsWith('.docx'))).toEqual(['English-letter.docx']);
    expect(String(seen.results.at(-1)?.error)).toMatch(/^Nothing was saved\. A managed rewrite cannot translate "English-letter\.docx" into Hebrew/);
  }, 120_000);

  it('does not let an unchanged line edit, or one recovered copy for two outputs, finish failed rewrites', async () => {
    const ask = 'Rewrite the attached letter in a warmer tone and keep the design.';
    const extract = { name: 'bot_artifact_inspect', args: { name: 'English-letter.docx', action: 'extract' } };
    const lineEdit = (text: (before: string) => string) => (seen: Seen): Turn => {
      const lines = (seen.results.at(-1)!.untrusted_data as { result: { lines: { id: string; text: string }[] } }).result.lines;
      const line = lines.find(row => row.text.startsWith('Thank you'))!;
      return { name: 'bot_artifact_edit', args: { format: 'docx', action: 'replace', inputName: 'English-letter.docx', outputName: 'Warm.docx', destination: 'bot',
        edits: [{ id: line.id, text: text(line.text) }] } };
    };
    const rewrite = (outputName: string) => ({ name: 'bot_artifact_edit', args: { format: 'docx', action: 'rewrite', inputName: 'English-letter.docx', outputName, destination: 'bot' } });
    const same = await attached(ask, [rewrite('Warm.docx'), extract, lineEdit(text => text), 'Warm.docx is ready.']);
    expect(same.store.listApprovals().map(approval => approval.status)).toEqual(['failed', 'done', 'done']);
    expect(same.reply?.text).not.toBe('Warm.docx is ready.');
    const two = await attached(ask, [rewrite('Warm.docx'), rewrite('Formal.docx'), extract, lineEdit(() => 'It was a real pleasure to welcome you.'), 'Both are ready.']);
    expect(two.store.listApprovals().map(approval => approval.status)).toEqual(['failed', 'failed', 'done', 'done']);
    expect(two.reply?.text).not.toBe('Both are ready.');
    // Two edits that both save Warm.docx: neither finishes the rewrite to Formal.docx, whichever failed first.
    const warmAgain = (text: string) => (seen: Seen): Turn => {
      const extracted = seen.results.find(result => (result.untrusted_data as { result?: { lines?: unknown } } | undefined)?.result?.lines);
      const line = (extracted!.untrusted_data as { result: { lines: { id: string; text: string }[] } }).result.lines.find(row => row.text.startsWith('Thank you'))!;
      return { name: 'bot_artifact_edit', args: { format: 'docx', action: 'replace', inputName: 'English-letter.docx', outputName: 'Warm.docx', destination: 'bot',
        edits: [{ id: line.id, text }] } };
    };
    const twice = await attached(ask, [rewrite('Formal.docx'), rewrite('Warm.docx'), extract,
      warmAgain('It was a real pleasure to welcome you.'), warmAgain('It was a true pleasure to welcome you.'), 'Both are ready.']);
    expect(twice.store.listApprovals().map(approval => approval.status)).toEqual(['failed', 'failed', 'done', 'done', 'done']);
    expect(twice.reply?.text).not.toBe('Both are ready.');
  }, 120_000);

  it('lets the edit HyperTask asks for in a follow-up save to a project, reading the letter attached earlier', async () => {
    const project = randomUUID();
    const toProject = { name: 'bot_create_file', args: { ...plainHebrew.args, destination: 'project', projectId: project } };
    const { workspace, store } = await attached('Please retry the translation of English-letter.docx into Hebrew and keep the design.',
      [toProject, translateByIds(), 'Done.'], { earlier: 'Here is my letter.', projects: [{ id: project, letter: 'other.docx' }] });
    expect(store.listApprovals().map(approval => [approval.tool, approval.status])).toEqual([['bot_artifact_edit', 'done']]);
    expect(workspace.listScope({ kind: 'project', projectId: project }).map(file => file.name).sort()).toEqual(['English-letter-he.docx', 'other.docx']);
  }, 120_000);

  it('lets a change-only follow-up edit the letter attached earlier into a project', async () => {
    // From the PR review: a change is not refused, and the letter attached earlier is still one the tools can read.
    const project = randomUUID();
    const shorten = { name: 'bot_artifact_edit', args: { format: 'docx', action: 'replace', inputName: 'English-letter.docx', outputName: 'Short.docx',
      destination: 'project', projectId: project, replacements: { 'last week': 'recently' } } };
    const { workspace, store } = await attached('Shorten the letter and save it to the project.', [shorten, 'Done.'],
      { earlier: 'Here is my letter.', projects: [{ id: project, letter: 'other.docx' }] });
    expect(store.listApprovals().map(approval => [approval.tool, approval.status])).toEqual([['bot_artifact_edit', 'done']]);
    expect(workspace.listScope({ kind: 'project', projectId: project }).map(file => file.name).sort()).toEqual(['Short.docx', 'other.docx']);
  }, 120_000);

  it('reports what a merge lost of each input, and does not hand over a faulty draft it merged', async () => {
    /** The made-up letter without its header or its footer part. */
    const without = async (part: 'header' | 'footer') => {
      const zip = await JSZip.loadAsync(await brandedLetter());
      const id = part === 'header' ? 'rIdHead' : 'rIdFoot';
      zip.remove(`word/${part}1.xml`);
      zip.file('word/document.xml', (await zip.file('word/document.xml')!.async('string')).replace(new RegExp(`<w:${part}Reference [^>]*r:id="${id}"/>`), ''));
      zip.file('word/_rels/document.xml.rels', (await zip.file('word/_rels/document.xml.rels')!.async('string')).replace(new RegExp(`<Relationship Id="${id}"[^>]*/>`), ''));
      zip.file('[Content_Types].xml', (await zip.file('[Content_Types].xml')!.async('string')).replace(new RegExp(`<Override [^>]*PartName="/word/${part}1.xml"/>`), ''));
      return zip.generateAsync({ type: 'nodebuffer' });
    };
    const plain = (await hyperBotGenerateFile({ name: 'cover.docx', format: 'docx', blocks: [{ type: 'paragraph', text: 'Cover page' }] })).bytes;
    const merge = { name: 'bot_artifact_edit', args: { format: 'docx', action: 'merge', inputNames: ['cover.docx', 'footer-letter.docx', 'header-letter.docx'], outputName: 'merged.docx', destination: 'bot' } };
    const merged = await attached('Merge the attached files into one and keep the design.', [merge, 'Merged.'],
      { uploads: [{ name: 'cover.docx', data: Buffer.from(plain) }, { name: 'footer-letter.docx', data: await without('header') }, { name: 'header-letter.docx', data: await without('footer') }] });
    expect(merged.reply?.fileChecks?.[0]?.faults.map(fault => fault.value)).toEqual(expect.arrayContaining(['headers', 'footers']));
    // A cleanup of the merged file is compared with every input of the merge, so what it lost of each stays reported.
    const cleanup = { name: 'bot_artifact_edit', args: { format: 'docx', action: 'comments_strip', inputName: 'merged.docx', outputName: 'clean.docx', destination: 'bot' } };
    const cleaned = await attached('Merge the attached files into one and keep the design.', [merge, cleanup, 'Merged and cleaned.'],
      { uploads: [{ name: 'cover.docx', data: Buffer.from(plain) }, { name: 'footer-letter.docx', data: await without('header') }, { name: 'header-letter.docx', data: await without('footer') }] });
    expect(cleaned.reply?.fileChecks?.map(check => check.name)).toEqual(['clean.docx']);
    expect(cleaned.reply?.fileChecks?.[0]?.faults.map(fault => fault.value)).toEqual(expect.arrayContaining(['headers', 'footers']));
    // A plain draft made for the attached letter, then merged into the answer: only the merged file is handed over.
    const draftMerge = { name: 'bot_artifact_edit', args: { format: 'docx', action: 'merge', inputNames: ['מכתב.docx', 'English-letter.docx'], outputName: 'merged.docx', destination: 'bot' } };
    const steps = await attached('Make this letter Hebrew please.', [plainHebrew, draftMerge, 'Merged.'], { gateMisses: true });
    expect(steps.reply?.attachments?.map(file => file.name)).toEqual(['merged.docx']);
  }, 120_000);

  it('does not let line edits of a same-named file in another project finish a failed rewrite', async () => {
    const [first, second] = [randomUUID(), randomUUID()];
    const ask = 'Rewrite letter.docx in a warmer tone and keep the design.';
    const lineEdit = (seen: Seen): Turn => {
      const lines = (seen.results.at(-1)!.untrusted_data as { result: { lines: { id: string; text: string }[] } }).result.lines;
      const line = lines.find(row => row.text.startsWith('Thank you'))!;
      return { name: 'bot_artifact_edit', args: { format: 'docx', action: 'replace', inputName: 'letter.docx', outputName: 'Warm.docx', destination: 'project', projectId: second,
        edits: [{ id: line.id, text: 'It was a real pleasure to welcome you to our studio last week.' }] } };
    };
    const { workspace, store, reply } = await attached(ask, [
      { name: 'bot_artifact_edit', args: { format: 'docx', action: 'rewrite', inputName: 'letter.docx', outputName: 'Warm.docx', destination: 'project', projectId: first } },
      { name: 'bot_artifact_inspect', args: { name: 'letter.docx', action: 'extract', projectId: second } },
      lineEdit,
      'Warm.docx is ready.',
    ], { attach: false, projects: [{ id: first, letter: 'letter.docx' }, { id: second, letter: 'letter.docx' }] });
    expect(store.listApprovals().map(approval => [approval.tool, approval.status])).toEqual([
      ['bot_artifact_edit', 'failed'], ['bot_artifact_inspect', 'done'], ['bot_artifact_edit', 'failed']]);
    expect(workspace.listScope({ kind: 'project', projectId: second }).map(file => file.name)).toEqual(['letter.docx']);
    expect(reply?.text).not.toBe('Warm.docx is ready.');
  }, 120_000);

  it('lets exact line edits finish the job after a managed rewrite failed', async () => {
    const ask = 'Rewrite the attached letter in a warmer tone and keep the design.';
    const { workspace, store, reply } = await attached(ask, [
      { name: 'bot_artifact_edit', args: { format: 'docx', action: 'rewrite', inputName: 'English-letter.docx', outputName: 'Warm.docx', destination: 'bot' } },
      { name: 'bot_artifact_inspect', args: { name: 'English-letter.docx', action: 'extract' } },
      seen => {
        const lines = (seen.results.at(-1)!.untrusted_data as { result: { lines: { id: string; text: string }[] } }).result.lines;
        const line = lines.find(row => row.text.startsWith('Thank you'))!;
        return { name: 'bot_artifact_edit', args: { format: 'docx', action: 'replace', inputName: 'English-letter.docx', outputName: 'Warm.docx', destination: 'bot',
          edits: [{ id: line.id, text: 'It was a real pleasure to welcome you to our studio last week.' }] } };
      },
      // The recovered copy can be edited further: the failed rewrite is finished.
      seen => {
        const extract = seen.results.find(result => (result.untrusted_data as { result?: { lines?: unknown } } | undefined)?.result?.lines);
        const lines = (extract!.untrusted_data as { result: { lines: { id: string; text: string }[] } }).result.lines;
        const line = lines.find(row => row.text.startsWith('We would be glad'))!;
        return { name: 'bot_artifact_edit', args: { format: 'docx', action: 'replace', inputName: 'Warm.docx', outputName: 'Warmer.docx', destination: 'bot',
          edits: [{ id: line.id, text: 'We would love to prepare a planting plan for your courtyard.' }] } };
      },
      'Warmer.docx is ready.',
    ]);
    expect(store.listApprovals().map(approval => [approval.tool, approval.status])).toEqual([
      ['bot_artifact_edit', 'failed'], ['bot_artifact_inspect', 'done'], ['bot_artifact_edit', 'done'], ['bot_artifact_edit', 'done']]);
    expect(await xmlOf(workspace, 'Warm.docx')).toContain('It was a real pleasure');
    expect(await xmlOf(workspace, 'Warmer.docx')).toContain('We would love to prepare');
    expect(reply).toMatchObject({ text: 'Warmer.docx is ready.' });
    expect(reply?.runEnd).toBeUndefined();
  }, 120_000);

  const result = { name: 'bot_create_file', args: { name: 'result.docx', format: 'docx', destination: 'bot', blocks: [{ type: 'paragraph', text: 'A short new document.' }] } };
  const refused = (seen: Seen) => (seen.results.find(row => row.refused) as { refused?: string; error?: string } | undefined);

  it('lets every request for a different document made from the attached letter create one, only noting it is new', async () => {
    // From the independent check (R1, A1, A2): summaries, replies, memos and lists about the letter are new documents.
    for (const ask of [
      'Write a cover note to send with the attached letter. Do not change the attached letter.',
      'Don\'t edit the attached file. Summarize it in a Word document.',
      'אל תשנה את הקובץ המצורף. כתוב לי סיכום שלו בקובץ וורד.',
      'Create a Word document with a table comparing the changes proposed in the attached letter.',
      'Write a Word memo to update my manager about the attached letter.',
      'Make a Word checklist of what we need to change before we sign the attached contract.',
      'Translate the main points of the attached letter into Hebrew in a short Word memo.',
      'Write a reply to the attached letter. Keep it in the same style.',
      'Please write a summary of the attached letter as a Word file.',
      'Use the attached letter only as reference and write me a summary document.',
      'Draft a reply to the attached letter as a Word file.',
      'סכם את המכתב המצורף בקובץ וורד',
      'Summarize the key points in the attached letter in a Word document.',
      'Make a Word document listing the dates mentioned in the attached letter.',
    ]) {
      const { store, seen, reply } = await attached(ask, [result, 'Here it is.']);
      expect({ ask, refused: refused(seen)?.refused, created: store.listApprovals().map(approval => [approval.tool, approval.status]) })
        .toEqual({ ask, refused: undefined, created: [['bot_create_file', 'done']] });
      expect({ ask, text: reply?.text, checks: reply?.fileChecks })
        .toEqual({ ask, text: 'Here it is.', checks: [expect.objectContaining({ name: 'result.docx', faults: [], newFrom: 'English-letter.docx' })] });
    }
  }, 240_000);

  it('refuses a new document for every plainly worded request to translate the attached letter or keep its design', async () => {
    // From the independent check (R3, A5): each asks for the attached letter itself, so a rebuild would lose its design.
    for (const ask of [
      'Make this letter Hebrew please.',
      'I need the attached Word letter in Hebrew.',
      'Can you make this letter Hebrew?',
      'אני צריך את המכתב הזה בעברית',
      'Make a copy of the attached Word file named Maya.docx. Use simple find and replace to change the name, preserving the text, logo, borders and formatting.',
      'I need this letter in Hebrew.',
      'Can you put this letter in Hebrew?',
      'I need the attached Word letter in Hebrew, including every heading and the signature.',
    ]) {
      const { store, seen } = await attached(ask, [plainHebrew, 'Done.']);
      expect({ ask, refused: refused(seen)?.refused, approvals: store.listApprovals().length })
        .toEqual({ ask, refused: 'attached_word_must_be_edited', approvals: 0 });
    }
  }, 240_000);

  it('lets a change alone go ahead, and says under the reply when the result is a new document without the letter\'s look', async () => {
    // A change is not refused (a misread one would block the owner); a plain rebuild with a false claim is still contradicted.
    for (const ask of [
      'Add a paragraph about pricing to this letter.',
      'הוסף פסקה על מחירים למכתב המצורף',
      'החלף במכתב המצורף את השם בנועה',
      'Make it shorter',
      'Shorten the letter',
      'Change the date to 24 December 2026',
      'Fill in the blanks with my details',
      'שנה את התאריך ל-24 בדצמבר',
      'תקצר את המכתב',
      'מלא את הפרטים',
      'Update the greeting in English-letter.docx so it says Dear Dana.',
    ]) {
      const { store, seen, reply } = await attached(ask, [plainHebrew, falseClaim]);
      expect({ ask, refused: refused(seen)?.refused, created: store.listApprovals().map(approval => approval.status) }).toEqual({ ask, refused: undefined, created: ['done'] });
      expect({ ask, text: reply?.text, checks: reply?.fileChecks })
        .toEqual({ ask, text: falseClaim, checks: [expect.objectContaining({ name: 'מכתב.docx', faults: [], newFrom: 'English-letter.docx' })] });
    }
  }, 240_000);

  it('notes a new document edited further as new, and never says it kept the draft\'s design', async () => {
    // From the review: the edit compares the final file with the plain draft, which would read "kept the design of מכתב.docx".
    const polish = { name: 'bot_artifact_edit', args: { format: 'docx', action: 'replace', inputName: 'מכתב.docx', outputName: 'מכתב-2.docx', destination: 'bot',
      replacements: { 'שלום דנה,': 'דנה היקרה,' } } };
    const { reply } = await attached('Add a paragraph about pricing to this letter.', [plainHebrew, polish, falseClaim]);
    const final = reply?.fileChecks?.find(check => check.name === 'מכתב-2.docx');
    expect(final).toMatchObject({ faults: [], newFrom: 'English-letter.docx' });
    expect(final?.designSource).toBeUndefined();
    expect(reply?.text).toBe(falseClaim);
  }, 240_000);

  it('refuses a rebuild after a bare go-ahead to an earlier request to translate the letter', async () => {
    const earlier = 'Here is my letter. Translate this letter into Hebrew and keep the design.';
    for (const ask of ['Go ahead.', 'Yes, please try again', 'כן, תמשיך']) {
      const { store, seen } = await attached(ask, [plainHebrew, falseClaim], { earlier });
      expect({ ask, refused: refused(seen)?.refused, approvals: store.listApprovals().length }).toEqual({ ask, refused: 'attached_word_must_be_edited', approvals: 0 });
    }
    // A go-ahead goes with the latest request, not an older one (from the review).
    const { store, seen, reply } = await attached('Go ahead.', [result, 'Here it is.'], { earlier, between: 'Write a resignation letter.' });
    expect({ refused: refused(seen)?.refused, created: store.listApprovals().map(approval => approval.status) }).toEqual({ refused: undefined, created: ['done'] });
    expect(reply?.fileChecks).toEqual(newLine('result.docx'));
  }, 240_000);

  it('refuses a rebuild in a follow-up that asks again without naming the file attached earlier', async () => {
    // From the independent check (A3): the follow-up attaches nothing and names the letter loosely, or not at all.
    for (const ask of [
      'You did not keep the design. Please do it again and keep the original design.',
      'Now translate that letter into Hebrew and keep the design.',
      'לא שמרת על העיצוב. תעשה את זה שוב ותשמור על העיצוב המקורי.',
      'Translate the English-letter into Hebrew and keep the design.',
    ]) {
      const { store, seen, reply } = await attached(ask, [plainHebrew, 'Done. I kept the original letter design.'], { earlier: 'Here is my letter.' });
      expect({ ask, refused: refused(seen)?.refused, approvals: store.listApprovals().length })
        .toEqual({ ask, refused: 'attached_word_must_be_edited', approvals: 0 });
      expect(reply?.fileChecks).toEqual([expect.objectContaining({ name: 'English-letter.docx', faults: [{ code: 'not_edited' }] })]);
    }
  }, 240_000);

  it('takes the letter called "the attached letter" as the one to translate when another attached file is named', async () => {
    // From the independent check (A4): the report is named only to keep it in English or to take wording from it.
    const uploads = [{ name: 'English-letter.docx' }, { name: 'report.docx' }];
    const typo = { name: 'bot_artifact_edit', args: { format: 'docx', action: 'replace', inputName: 'report.docx', outputName: 'report-fixed.docx', destination: 'bot',
      replacements: { 'Thank you for visiting': 'Thank you for visting' } } };
    const fixed = await attached('Translate the attached letter into Hebrew and keep the design. Also fix the typo in report.docx, keeping report.docx in English.',
      [plainHebrew, typo, 'Done.'], { uploads });
    expect(String(refused(fixed.seen)?.error)).toMatch(/The owner asked to translate "English-letter\.docx" into Hebrew/);
    const report = fixed.reply?.fileChecks?.find(check => check.name === 'report-fixed.docx');
    expect(report?.faults.filter(fault => fault.code === 'untranslated')).toEqual([]);
    expect(fixed.reply?.fileChecks).toContainEqual(expect.objectContaining({ name: 'English-letter.docx', faults: [{ code: 'not_edited' }] }));
    const source = await attached('Translate the attached letter into Hebrew and keep the design. Take the wording of the terms from report.docx.',
      [plainHebrew, 'Done.'], { uploads });
    expect(String(refused(source.seen)?.error)).toMatch(/The owner asked to translate "English-letter\.docx" into Hebrew/);
  }, 240_000);

  it('saves nothing when the edit HyperTask asked for still holds the placeholder texts of its call', async () => {
    // From the independent check (R4): a weak model sends nextCall exactly as given.
    const { store, seen, workspace } = await attached('Translate the attached letter into English and keep the design.',
      [plainHebrew, seen => ({ name: 'bot_artifact_edit', args: lastRefusal(seen).nextCall.arguments }), 'The English letter is ready.']);
    expect(seen.results.at(-1)).toMatchObject({ refused: 'edit_placeholder_text' });
    expect(String(seen.results.at(-1)?.error)).toMatch(/^Nothing was saved\./);
    expect(store.listApprovals()).toEqual([]);
    expect(workspace.list(BOT).map(file => file.name).filter(name => name.endsWith('.docx'))).toEqual(['English-letter.docx']);
  }, 120_000);

  it('keeps refusing a rebuild after a partial edit, and marks a rebuild that copies the letter after a full one', async () => {
    // From the independent check (A6): one translated line does not finish the job; a full edit does not excuse a rebuild.
    const partial = await attached(request, [plainHebrew, translateByIds(text => text === 'Kind regards,'), plainHebrew, 'Done.']);
    expect(partial.store.listApprovals().map(approval => [approval.tool, approval.status])).toEqual([['bot_artifact_edit', 'done']]);
    expect(refused(partial.seen)?.refused).toBe('attached_word_must_be_edited');
    expect(partial.seen.results.at(-1)).toMatchObject({ refused: 'attached_word_must_be_edited' });
    const full = await attached(request, [plainHebrew, translateByIds(), plainHebrew, 'Done. I kept the original letter design.']);
    expect(full.store.listApprovals().map(approval => [approval.tool, approval.status])).toEqual([['bot_artifact_edit', 'done'], ['bot_create_file', 'done']]);
    const rebuilt = full.reply?.fileChecks?.find(check => check.name === 'מכתב.docx');
    expect(rebuilt?.faults.map(fault => fault.value)).toEqual(expect.arrayContaining(['pictures', 'headers', 'footers']));
    expect(full.reply?.text).not.toMatch(/I kept the original/);
  }, 240_000);

  it('does not report a failure when the attached letter was saved as a template', async () => {
    // From the independent check (R5): a stray new document was refused, then the template was saved as asked.
    const save = { name: 'bot_artifact_template_create', args: { name: 'English-letter.docx', templateName: 'Garden Letter', description: 'A branded letter.' } };
    const { store, reply } = await attached('Save the attached letter as a template called Garden Letter and keep its exact design.',
      [plainHebrew, save, 'Saved as Garden Letter.'], { templates: true, approve: true });
    expect(store.listApprovals().map(approval => [approval.tool, approval.status])).toEqual([['bot_artifact_template_create', 'done']]);
    expect(reply?.text).toBe('Saved as Garden Letter.');
    expect(reply?.fileChecks).toBeUndefined();
  }, 120_000);

  it('says no changed copy was saved when the letter is rebuilt as a text file the owner did not ask for', async () => {
    // From the independent check (R9, A7): a plain .txt or .html rebuild with the design claim.
    for (const name of ['letter.txt', 'letter.html']) {
      const rebuild = { name: 'bot_create_file', args: { name, format: name.slice(name.lastIndexOf('.') + 1), destination: 'bot', text: 'שלום דנה,\nתודה שביקרת בסטודיו שלנו.' } };
      const { reply } = await attached(request, [rebuild, falseClaim]);
      expect(reply?.text).toMatch(/^HyperTask checked this answer: no changed copy of the attached Word file was saved\./);
      expect(reply?.fileChecks).toEqual([expect.objectContaining({ name: 'English-letter.docx', faults: [{ code: 'not_edited' }] })]);
    }
    // A text file the owner asked for is the answer.
    const asked = await attached('Translate the attached letter into Hebrew as a plain text file.',
      [{ name: 'bot_create_file', args: { name: 'letter.txt', format: 'txt', destination: 'bot', text: 'שלום דנה,' } }, 'Here is the text file.']);
    expect(asked.reply?.text).toBe('Here is the text file.');
    expect(asked.reply?.fileChecks).toBeUndefined();
  }, 240_000);

  it('does not count the blanks the owner said to leave as faults', async () => {
    // From the independent check (R7): only the greeting and the signature were asked for.
    const fill = { name: 'bot_artifact_edit', args: { format: 'docx', action: 'replace', inputName: 'English-letter.docx', outputName: 'Greeting.docx', destination: 'bot',
      replacements: { 'Dear RECIPIENT NAME,': 'Dear Dana,', 'SENDER NAME': 'Uri Cohen' } } };
    const { reply } = await attached('Change the greeting to Dear Dana and sign it as Uri Cohen. Leave the rest of the letter in English.', [fill, 'Greeting.docx is ready.']);
    expect(reply?.text).toBe('Greeting.docx is ready.');
    expect(reply?.fileChecks).toEqual([expect.objectContaining({ name: 'Greeting.docx', faults: [] })]);
  }, 120_000);

  it('accepts a translated address that leaves out the template\'s comma, and says the framed lines stayed left to right', async () => {
    // From the independent check (R2, R8): the owner's address has no comma, unlike "CITY, STATE AND ZIP CODE".
    const zip = await JSZip.loadAsync(await brandedLetter());
    zip.file('word/document.xml', (await zip.file('word/document.xml')!.async('string')).replace('CITY AND POSTAL CODE', 'CITY, STATE AND ZIP CODE'));
    const letter = await zip.generateAsync({ type: 'nodebuffer' });
    const words: Record<string, string> = { ...hebrew, 'CITY, STATE AND ZIP CODE': 'חיפה 3432100' };
    const translate = (seen: Seen): Turn => {
      const refusal = lastRefusal(seen);
      return { name: 'bot_artifact_edit', args: { ...refusal.nextCall.arguments,
        edits: refusal.attachedLines.untrusted_data.map(line => ({ id: line.id, text: words[line.text] ?? line.text })) } };
    };
    const { reply } = await attached(request, [plainHebrew, translate, 'Done: the Hebrew letter is attached.'],
      { uploads: [{ name: 'English-letter.docx', data: letter }] });
    expect(reply?.text).toBe('Done: the Hebrew letter is attached.');
    expect(reply?.fileChecks).toEqual([expect.objectContaining({ name: 'English-letter-he.docx', faults: [], framedLeft: 3 })]);
  }, 120_000);

  // PR 117 re-check: a misread request must not do harm either way. A rebuild is refused only for an unmistakable request;
  // any other new document gets HyperTask's own line under the reply when it lacks the attached file's look.
  const rebuild = (name: string) => ({ name: 'bot_create_file', args: { ...plainHebrew.args, name } });
  const newLine = (name: string) => [expect.objectContaining({ name, faults: [], newFrom: 'English-letter.docx' })];

  it('refuses a rebuild of a translation of the attached letter beside extra deliverables, things to keep and an output name', async () => {
    // From the re-check (R1, W2, R3, W3): an output noun or a file name beside the translation does not make it a new document.
    for (const ask of [
      `${request} And a short note on what you changed.`,
      `${request} Make sure the table stays, keep the design.`,
      'Turn the attached letter into Hebrew, including the table.',
      'תרגם את המכתב המצורף לעברית, שמור על העיצוב, וכתוב לי רשימה של מה ששינית',
      'Translate the attached letter into Hebrew and list the changes you made. Keep the design.',
      'Translate this letter into Hebrew and make sure the header, the table and the logo stay where they are.',
      'Please translate the attached letter into Hebrew. Keep the design. Send me the answer when you are done.',
      'Turn the attached letter into Hebrew and keep the table.',
      'Translate this letter into Hebrew, keep the design, and call it Yael.docx.',
      'Translate this letter into Hebrew, keep the design, and save it as Yael.docx.',
      'תרגם את המכתב לעברית ושמור אותו בשם yael.docx',
    ]) {
      const { store, seen, reply } = await attached(ask, [plainHebrew, falseClaim]);
      expect({ ask, refused: refused(seen)?.refused, approvals: store.listApprovals().length }).toEqual({ ask, refused: 'attached_word_must_be_edited', approvals: 0 });
      expect(reply?.text, ask).toMatch(/^HyperTask checked this answer: no changed copy of the attached Word file was saved\./);
    }
  }, 300_000);

  it('reads the current message first: an earlier chat question does not turn a translation into a new document', async () => {
    // From the re-check (W1): the letter was attached with a question answered in the chat.
    for (const [earlier, ask, again] of [
      ['What are the main points of this letter?', 'Now translate the attached letter into Hebrew and keep the design.', false],
      ['Summarize this letter for me here in the chat.', 'Translate the letter into Hebrew and keep the design.', false],
      ['What are the main points of this letter?', 'Now translate the attached letter into Hebrew and keep the design.', true],
      ['תסכם לי את המכתב כאן בצ׳אט', 'תרגם את המכתב לעברית ושמור על העיצוב.', false],
      // The current message keeps the design and names no other document; the earlier summary request does not count.
      ['Summarize this letter for me here in the chat.', 'Now I need it in Hebrew, and keep the design.', false],
    ] as const) {
      const { store, seen } = await attached(ask, [plainHebrew, falseClaim], { earlier, attachAgain: again });
      expect({ ask, refused: refused(seen)?.refused, approvals: store.listApprovals().length }).toEqual({ ask, refused: 'attached_word_must_be_edited', approvals: 0 });
    }
  }, 240_000);

  it('says under the reply that a rebuild after a complaint is a new document, whatever the complaint\'s words', async () => {
    // From the re-check (R2): the first turn saved a plain file; the complaint names no file and is not refused.
    for (const ask of ['you lost the design, try again', 'You did not keep the design, do it again.', 'לא שמרת על העיצוב']) {
      const { reply } = await attached(ask, [rebuild('מכתב-2.docx'), falseClaim],
        { earlier: 'Here is my letter. Write me a short Hebrew note for Dana in Word.', earlierSteps: [plainHebrew, 'Here it is.'] });
      expect({ ask, text: reply?.text, checks: reply?.fileChecks }).toEqual({ ask, text: falseClaim, checks: newLine('מכתב-2.docx') });
    }
  }, 240_000);

  it('lets an unrelated new document, an explanation and an analysis of the letter be made, only noting they are new', async () => {
    // From the re-check (W5, R5): a file attached earlier is not this request's subject; explaining the letter is a new document.
    for (const [ask, earlier] of [
      ['Write a letter to the bank asking for a loan. Please add my phone number at the bottom.', 'Here is my letter.'],
      // An earlier request that saved nothing does not become this one's (from the review).
      ['Write a letter to the bank asking for a loan.', 'Here is my letter. Translate this letter into Hebrew and keep the design.'],
      ['Write a resignation letter.', 'Here is my letter. Translate this letter into Hebrew and keep the design.'],
      ['Write a letter to the bank and save it as Loan.docx.', 'Here is my letter. Translate this letter into Hebrew and keep the design.'],
      ['כתוב מכתב לבנק בקשה להלוואה בקובץ וורד. תוסיף את מספר הטלפון שלי.', 'Here is my letter.'],
      // A translation of other text, in a chat where a letter was attached earlier: not about that letter.
      ['Translate my loan request below into Hebrew as a Word file: I would like to borrow 5000 for new garden tools.', 'Here is my letter.'],
      ['Explain the attached letter in Hebrew in a Word file.', undefined],
      ['כתוב הסבר על המכתב המצורף בעברית', undefined],
      ['Write a NDA for our new partner. Fill in the company name from the attached letter.', undefined],
    ] as const) {
      const { store, seen, reply } = await attached(ask, [result, 'Here it is.'], earlier ? { earlier } : {});
      expect({ ask, refused: refused(seen)?.refused, created: store.listApprovals().map(approval => approval.status) }).toEqual({ ask, refused: undefined, created: ['done'] });
      expect({ ask, text: reply?.text, checks: reply?.fileChecks }).toEqual({ ask, text: 'Here it is.', checks: newLine('result.docx') });
    }
  }, 240_000);

  it('does not report the lines the owner asked for in Hebrew, or the blanks they left, in a mixed-language copy', async () => {
    // Made-up versions of the two recorded mixed-language requests (R4): two lines in Hebrew, the rest left in English.
    const english = 'Please make a bilingual copy of this English Word letter called Greeting.docx. Use simple find and replace. '
      + 'Replace “RECIPIENT NAME” with “דנה לוי” and “Dear RECIPIENT NAME,” with “דנה היקרה,”. Leave the rest of the letter in English. Keep the design. '
      + 'Use Hebrew spelling and right-to-left direction on these two Hebrew lines. Please return the file.';
    const hebrew = 'בבקשה צור עותק דו־לשוני של הקובץ English-letter.docx. השתמש בחיפוש והחלפה פשוטים. החלף רק את "RECIPIENT NAME" ב"דנה לוי" '
      + 'ואת "Dear RECIPIENT NAME," ב"דנה היקרה,". שמור את שאר הטקסט באנגלית ואת העיצוב המקורי. החזר לי קובץ וורד בשם Greeting.docx.';
    const twoLines = (seen: Seen): Turn => {
      const lines = (seen.results.at(-1)!.untrusted_data as { result: { lines: { id: string; text: string }[] } }).result.lines;
      const id = (text: string) => lines.find(line => line.text === text)!.id;
      return { name: 'bot_artifact_edit', args: { format: 'docx', action: 'replace', inputName: 'English-letter.docx', outputName: 'Greeting.docx', destination: 'bot',
        edits: [{ id: id('RECIPIENT NAME'), text: 'דנה לוי' }, { id: id('Dear RECIPIENT NAME,'), text: 'דנה היקרה,' }] } };
    };
    for (const ask of [english, hebrew]) {
      const { reply } = await attached(ask, [{ name: 'bot_artifact_inspect', args: { name: 'English-letter.docx', action: 'extract' } }, twoLines, 'Greeting.docx is ready.']);
      expect({ ask, text: reply?.text, faults: reply?.fileChecks?.[0]?.faults }).toEqual({ ask, text: 'Greeting.docx is ready.', faults: [] });
    }
  }, 240_000);

  it('leaves a separator the owner wrote themselves to their eyes, and says which separator changed otherwise', async () => {
    // From the re-check (R6): the template's "|" between two blanks, and the owner's address typed with a comma.
    const zip = await JSZip.loadAsync(await brandedLetter());
    zip.file('word/document.xml', (await zip.file('word/document.xml')!.async('string')).replace('>SENDER NAME<', '>SENDER STREET | SENDER CITY<'));
    const letter = await zip.generateAsync({ type: 'nodebuffer' });
    const words: Record<string, string> = { ...hebrew, 'SENDER STREET | SENDER CITY': 'רחוב הפרחים 7, תל אביב 6123400' };
    const translate = (seen: Seen): Turn => {
      const refusal = lastRefusal(seen);
      return { name: 'bot_artifact_edit', args: { ...refusal.nextCall.arguments,
        edits: refusal.attachedLines.untrusted_data.map(line => ({ id: line.id, text: words[line.text] ?? line.text })) } };
    };
    const uploads = [{ name: 'English-letter.docx', data: letter }];
    const typed = await attached(`${request} Sign from רחוב הפרחים 7, תל אביב 6123400.`, [plainHebrew, translate, 'Done: the Hebrew letter is attached.'], { uploads });
    expect(typed.reply?.text).toBe('Done: the Hebrew letter is attached.');
    expect(typed.reply?.fileChecks).toEqual([expect.objectContaining({ name: 'English-letter-he.docx', faults: [] })]);
    const untyped = await attached(request, [plainHebrew, translate, 'Done: the Hebrew letter is attached.'], { uploads });
    expect(untyped.reply?.fileChecks?.[0]?.faults).toContainEqual(expect.objectContaining({ code: 'frame_changed', value: '|' }));
    expect(untyped.reply?.text).toContain('changed the original\'s fixed text "|"');
    // A lost word is no separator: "Dana Levi" typed by the owner does not hide that "Dear" is gone.
    const greeting = (seen: Seen): Turn => {
      const lines = (seen.results.at(-1)!.untrusted_data as { result: { lines: { id: string; text: string }[] } }).result.lines;
      return { name: 'bot_artifact_edit', args: { format: 'docx', action: 'replace', inputName: 'English-letter.docx', outputName: 'Dana.docx', destination: 'bot',
        edits: [{ id: lines.find(line => line.text === 'Dear RECIPIENT NAME,')!.id, text: 'Dana Levi' }] } };
    };
    const word = await attached('Fill in RECIPIENT NAME with Dana Levi in the attached letter.',
      [{ name: 'bot_artifact_inspect', args: { name: 'English-letter.docx', action: 'extract' } }, greeting, 'Done.']);
    expect(word.reply?.fileChecks?.[0]?.faults).toContainEqual(expect.objectContaining({ code: 'frame_changed', text: 'Dana Levi' }));
  }, 240_000);
});
