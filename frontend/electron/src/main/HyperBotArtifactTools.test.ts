import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { HyperArtifactBridge } from './HyperArtifactBridge';
import { HYPER_BOT_ARTIFACT_TOOL_NAMES, hyperBotArtifactTools } from './HyperBotArtifactTools';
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
});
