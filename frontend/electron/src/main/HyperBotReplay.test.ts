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
import { afterEach, describe, expect, it } from 'vitest';
import { HYPER_BOTS_DEFAULT_SETTINGS } from '@shared/HyperBots';
import type { HyperAgentSample, HyperAgentSampleInput } from './HyperAgentModel';
import { HyperArtifactBridge } from './HyperArtifactBridge';
import { hyperBotArtifactTools } from './HyperBotArtifactTools';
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
