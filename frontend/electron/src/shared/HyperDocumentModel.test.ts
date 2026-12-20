// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { describe, expect, it } from 'vitest';
import {
  BlockActionTypePB,
  BlockPBSchema,
  DocumentDataPBSchema,
} from './protobuf/hyper-document/entities_pb';
import { ViewLayoutPB, ViewPBSchema } from './protobuf/hyper-folder/view_pb';
import {
  HYPER_DOCUMENT_EXTRA_MARKDOWN_VIEW_KEY,
  HYPER_DOCUMENT_EXTRA_MODE_KEY,
  HYPER_DOCUMENT_MIRROR_MAX,
  HYPER_DOCUMENT_STATE_BLOCK_TYPE,
  HYPER_DOCUMENT_TEMPLATES,
  buildHyperDocumentInitialData,
  buildHyperDocumentWritePlan,
  findHyperDocumentStateBlock,
  hyperDocumentBlocksToMarkdown,
  hyperDocumentDefaultPayload,
  hyperDocumentFingerprint,
  hyperDocumentMirrorText,
  hyperDocumentModeContent,
  hyperDocumentPayloadsEqual,
  hyperDocumentPlainText,
  hyperDocumentSetModeContent,
  hyperDocumentStateBlockId,
  hyperDocumentViewExtra,
  hyperHtmlToMarkdown,
  hyperMarkdownToHtml,
  hyperMergeDocumentViewExtra,
  hyperSanitizeHtmlForPreview,
  readHyperDocument,
  readHyperDocumentFromData,
} from './HyperDocumentModel';

describe('HyperDocumentModel', () => {
  it('builds default payloads, mode content helpers, and starter templates cleanly', () => {
    const empty = hyperDocumentDefaultPayload();
    expect(empty).toEqual({
      version: 1,
      mode: 'markdown',
      markdownView: 'plain',
      markdown: '',
      html: '',
      openui: '',
    });

    const withHtml = hyperDocumentSetModeContent(empty, 'html', '<h1>Hello</h1>');
    expect(withHtml.mode).toBe('html');
    expect(hyperDocumentModeContent(withHtml)).toBe('<h1>Hello</h1>');
    expect(hyperDocumentModeContent(withHtml, 'markdown')).toBe('');

    const withOpenUi = hyperDocumentSetModeContent(withHtml, 'interactive', 'root = Root([Heading("Hi", 1)])');
    expect(withOpenUi.mode).toBe('interactive');
    expect(withOpenUi.html).toBe('<h1>Hello</h1>');
    expect(hyperDocumentModeContent(withOpenUi)).toContain('Root(');

    expect(HYPER_DOCUMENT_TEMPLATES.length).toBeGreaterThanOrEqual(4);
    expect(HYPER_DOCUMENT_TEMPLATES.some((t) => t.mode === 'interactive')).toBe(true);
    expect(HYPER_DOCUMENT_TEMPLATES.some((t) => t.mode === 'html')).toBe(true);
    expect(HYPER_DOCUMENT_TEMPLATES.some((t) => t.mode === 'richtext')).toBe(true);
  });

  it('converts Markdown <-> HTML cleanly including headings, inline marks, task lists, code blocks, and tables', () => {
    const md = [
      '# Release Plan',
      '',
      'Ship **bold**, *italic*, ~~old~~, `code`, and [docs](https://example.com).',
      '',
      '- [x] Write model',
      '- [ ] Wire UI',
      '',
      '1. First',
      '2. Second',
      '',
      '> Important quote',
      '',
      '```ts',
      'const x = 1 < 2;',
      '```',
      '',
      '| Task | Owner |',
      '| --- | --- |',
      '| Docs | Nave |',
      '',
      '---',
    ].join('\n');

    const html = hyperMarkdownToHtml(md);
    expect(html).toContain('<h1>Release Plan</h1>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<em>italic</em>');
    expect(html).toContain('<s>old</s>');
    expect(html).toContain('<code>code</code>');
    expect(html).toContain('<a href="https://example.com">docs</a>');
    expect(html).toContain('data-type="taskList"');
    expect(html).toContain('data-checked="true"');
    expect(html).toContain('data-checked="false"');
    expect(html).toContain('<code class="language-ts">const x = 1 &lt; 2;</code>');
    expect(html).toContain('<table><thead><tr><th>Task</th><th>Owner</th></tr></thead>');

    const roundTripped = hyperHtmlToMarkdown(html);
    expect(roundTripped).toContain('# Release Plan');
    expect(roundTripped).toContain('**bold**');
    expect(roundTripped).toContain('*italic*');
    expect(roundTripped).toContain('~~old~~');
    expect(roundTripped).toContain('`code`');
    expect(roundTripped).toContain('[docs](https://example.com)');
    expect(roundTripped).toContain('- [x] Write model');
    expect(roundTripped).toContain('- [ ] Wire UI');
    expect(roundTripped).toContain('1. First');
    expect(roundTripped).toContain('> Important quote');
    expect(roundTripped).toContain('```ts\nconst x = 1 < 2;\n```');
    expect(roundTripped).toContain('| Task | Owner |');
    expect(roundTripped).toContain('---');
  });

  it('blocks javascript: links in Markdown and sanitizes scripts/handlers for HTML preview', () => {
    const mdHtml = hyperMarkdownToHtml(['[click](', 'javascript', ':', 'alert(1))'].join(''));
    expect(mdHtml).not.toContain('javascript:');
    expect(mdHtml).toContain('click');

    const dirty =
      ['<div ', 'onclick', '="alert(1)"><style>.a{color:red}</style>', '<', 'script', '>evil()</script><a href="', 'javascript', ':', 'alert(2)">bad</a>', '<', 'iframe', ' src="https://evil"></iframe><p>Safe</p></div>'].join('');
    const clean = hyperSanitizeHtmlForPreview(dirty);
    expect(clean).not.toMatch(/<script/i);
    expect(clean).not.toMatch(/onclick/i);
    expect(clean).not.toMatch(/javascript:/i);
    expect(clean).not.toMatch(/<iframe/i);
    expect(clean).toContain('<style>.a{color:red}</style>');
    expect(clean).toContain('<p>Safe</p>');
  });

  it('extracts searchable plain text for markdown, html, and interactive openui modes', () => {
    expect(
      hyperDocumentPlainText(
        hyperDocumentDefaultPayload('markdown', { markdown: '# Title\n\nHello **world**!' }),
      ),
    ).toBe('Title\n\nHello world!');

    expect(
      hyperDocumentPlainText(
        hyperDocumentDefaultPayload('html', {
          html: '<style>body{color:#000}</style><h1>Status</h1><p>All green &amp; ready</p>',
        }),
      ),
    ).toBe('Status\nAll green & ready');

    expect(
      hyperDocumentPlainText(
        hyperDocumentDefaultPayload('interactive', {
          openui: 'root = Root([Heading("Q4 Dashboard", 1), Metric("Velocity", "42 pts")])',
        }),
      ),
    ).toContain('Q4 Dashboard');
  });

  it('reads and merges ViewPB.extra without clobbering existing fields', () => {
    const view = create(ViewPBSchema, {
      id: 'v1',
      name: 'Doc',
      layout: ViewLayoutPB.Document,
      oneOfExtra: { case: 'extra', value: JSON.stringify({ is_pinned: true, custom: 'keep' }) },
    });
    expect(hyperDocumentViewExtra(view)).toEqual({});

    const merged = hyperMergeDocumentViewExtra(view, { mode: 'interactive', markdownView: 'split' });
    const parsed = JSON.parse(merged) as Record<string, unknown>;
    expect(parsed.is_pinned).toBe(true);
    expect(parsed.custom).toBe('keep');
    expect(parsed[HYPER_DOCUMENT_EXTRA_MODE_KEY]).toBe('interactive');
    expect(parsed[HYPER_DOCUMENT_EXTRA_MARKDOWN_VIEW_KEY]).toBe('split');

    const updatedView = create(ViewPBSchema, {
      id: 'v1',
      name: 'Doc',
      layout: ViewLayoutPB.Document,
      oneOfExtra: { case: 'extra', value: merged },
    });
    expect(hyperDocumentViewExtra(updatedView)).toEqual({ mode: 'interactive', markdownView: 'split' });
  });

  it('migrates legacy CRDT DocumentDataPB blocks to Markdown automatically', () => {
    const legacy = create(DocumentDataPBSchema, {
      pageId: 'p1',
      blocks: {
        p1: { id: 'p1', ty: 'page', data: '{}', parentId: '', childrenId: 'c_root' },
        b1: {
          id: 'b1',
          ty: 'heading',
          data: JSON.stringify({ level: 2 }),
          parentId: 'p1',
          childrenId: 'c1',
          oneOfExternalId: { case: 'externalId', value: 't1' },
          oneOfExternalType: { case: 'externalType', value: 'text' },
        },
        b2: {
          id: 'b2',
          ty: 'todo_list',
          data: JSON.stringify({ checked: true }),
          parentId: 'p1',
          childrenId: 'c2',
          oneOfExternalId: { case: 'externalId', value: 't2' },
          oneOfExternalType: { case: 'externalType', value: 'text' },
        },
        b3: {
          id: 'b3',
          ty: 'paragraph',
          data: '{}',
          parentId: 'p1',
          childrenId: 'c3',
          oneOfExternalId: { case: 'externalId', value: 't3' },
          oneOfExternalType: { case: 'externalType', value: 'text' },
        },
      },
      meta: {
        childrenMap: { c_root: { children: ['b1', 'b2', 'b3'] } },
        textMap: {
          t1: JSON.stringify([{ insert: 'Legacy Heading' }]),
          t2: JSON.stringify([{ insert: 'Finished item' }]),
          t3: JSON.stringify([{ insert: 'Hello ' }, { insert: 'bold', attributes: { bold: true } }]),
        },
      },
    });

    expect(hyperDocumentBlocksToMarkdown(legacy)).toBe('## Legacy Heading\n\n- [x] Finished item\n\nHello **bold**');
    const payload = readHyperDocumentFromData(legacy);
    expect(payload.mode).toBe('markdown');
    expect(payload.markdown).toBe('## Legacy Heading\n\n- [x] Finished item\n\nHello **bold**');
  });

  it('round-trips DocumentDataPB protobuf bytes via buildHyperDocumentInitialData & readHyperDocumentFromData', () => {
    const payload = hyperDocumentDefaultPayload('interactive', {
      markdownView: 'split',
      markdown: '# Notes',
      html: '<p>Hi</p>',
      openui: 'root = Root([Heading("Live", 1)])',
    });

    const doc = buildHyperDocumentInitialData(payload);
    const decoded = fromBinary(DocumentDataPBSchema, toBinary(DocumentDataPBSchema, doc));

    const stateBlock = findHyperDocumentStateBlock(decoded);
    expect(stateBlock?.ty).toBe(HYPER_DOCUMENT_STATE_BLOCK_TYPE);

    const restored = readHyperDocumentFromData(decoded);
    expect(hyperDocumentPayloadsEqual(restored, payload)).toBe(true);
    const textValues = Object.values(decoded.meta?.textMap ?? {});
    expect(textValues.some((v) => v.includes('Live'))).toBe(true);
  });

  it('produces minimal CRDT write plans (Insert for legacy doc, Update for existing doc, no-op when unchanged)', () => {
    let seq = 0;
    const genId = (prefix: string) => `${prefix}_${++seq}`;

    // 1. Existing HyperDocument with unchanged payload -> no-op
    const initialPayload = hyperDocumentDefaultPayload('markdown', { markdown: '# Hello\n\nWorld' });
    const initialDoc = buildHyperDocumentInitialData(initialPayload, genId);
    const noopPlan = buildHyperDocumentWritePlan(initialDoc, initialPayload, genId);
    expect(noopPlan.hasChanges).toBe(false);
    expect(noopPlan.actions).toHaveLength(0);
    expect(noopPlan.textsToCreate).toHaveLength(0);

    // 2. Updating content emits Update on existing state block + replaces mirror paragraph
    const nextPayload = hyperDocumentDefaultPayload('html', {
      markdown: '# Hello\n\nWorld',
      html: '<h1>Updated</h1>',
    });
    const updatePlan = buildHyperDocumentWritePlan(initialDoc, nextPayload, genId);
    expect(updatePlan.hasChanges).toBe(true);
    // Actions a stale writer would fail on (replacing the mirror) come before the state update.
    expect(updatePlan.actions.map((a) => a.action)).toEqual([BlockActionTypePB.Delete, BlockActionTypePB.Insert, BlockActionTypePB.Update]);
    expect(updatePlan.textsToCreate).toHaveLength(1);
    expect(updatePlan.textsToCreate[0]?.delta).toContain('Updated');

    // 3. Updating a legacy document without a state block inserts hyper_document_state
    const legacyDoc = create(DocumentDataPBSchema, {
      pageId: 'page_legacy',
      blocks: {
        page_legacy: { id: 'page_legacy', ty: 'page', data: '{}', parentId: '', childrenId: 'c_legacy' },
        p_old: {
          id: 'p_old',
          ty: 'paragraph',
          data: '{}',
          parentId: 'page_legacy',
          childrenId: 'c_old',
          oneOfExternalId: { case: 'externalId', value: 't_old' },
          oneOfExternalType: { case: 'externalType', value: 'text' },
        },
      },
      meta: {
        childrenMap: { c_legacy: { children: ['p_old'] } },
        textMap: { t_old: JSON.stringify([{ insert: 'Old text' }]) },
      },
    });
    const migratePlan = buildHyperDocumentWritePlan(legacyDoc, initialPayload, genId);
    expect(migratePlan.hasChanges).toBe(true);
    expect(migratePlan.actions[0]?.action).toBe(BlockActionTypePB.Insert);
    expect(migratePlan.actions[0]?.payload?.oneOfBlock.value?.ty).toBe(HYPER_DOCUMENT_STATE_BLOCK_TYPE);
    // Every writer inserts the same canonical id, so a second insert from the same snapshot fails instead of duplicating.
    expect(migratePlan.actions[0]?.payload?.oneOfBlock.value?.id).toBe(hyperDocumentStateBlockId('page_legacy'));
    expect(buildHyperDocumentWritePlan(legacyDoc, initialPayload, genId).stateBlockId).toBe(migratePlan.stateBlockId);
  });

  it('keeps blocks it cannot represent and never deletes them on save', () => {
    const doc = legacyDoc([
      textBlock('intro', 'paragraph', 'Intro'),
      { id: 'video', ty: 'video', data: JSON.stringify({ url: 'https://example.com/v.mp4' }) },
      textBlock('mention', 'paragraph', '$', { mention: { type: 'page', page_id: 'x' } }),
      textBlock('outro', 'bulleted_list', 'Outro'),
    ]);
    const read = readHyperDocument(doc);
    expect(read.legacy).toBe(true);
    expect(read.payload.markdown).toBe('Intro\n\n- Outro');
    expect(read.importedBlockIds).toEqual(['intro', 'outro']);
    expect(read.preservedBlocks.map((block) => block.id)).toEqual(['video', 'mention']);

    const plan = buildHyperDocumentWritePlan(doc, { ...read.payload, markdown: 'Rewritten' });
    const deleted = plan.actions.filter((a) => a.action === BlockActionTypePB.Delete).map((a) => a.payload?.oneOfBlock.value?.id);
    expect(deleted).toEqual(['intro', 'outro']);
  });

  it('merges text another editor wrote into the mirror paragraph, and blocks it added', () => {
    const payload = hyperDocumentDefaultPayload('markdown', { markdown: '# Plan\n\n- [ ] Ship' });
    const doc = buildHyperDocumentInitialData(payload);
    expect(readHyperDocument(doc).importedMirrorEdit).toBe(false);
    const mirror = Object.values(doc.blocks).find((block) => block.ty === 'paragraph')!;
    const textId = mirror.oneOfExternalId.value as string;
    doc.meta!.textMap[textId] = JSON.stringify([{ insert: '# Plan\n\n- [ ] Ship\n- [ ] Celebrate' }]);
    // A standard editor also added a paragraph after the mirror.
    doc.blocks.extra = create(BlockPBSchema, { id: 'extra', ty: 'paragraph', data: '{}', parentId: doc.pageId, childrenId: 'extra_c', oneOfExternalId: { case: 'externalId', value: 'extra_t' } });
    doc.meta!.textMap.extra_t = JSON.stringify([{ insert: 'Added elsewhere' }]);
    doc.meta!.childrenMap[doc.blocks[doc.pageId]!.childrenId]!.children.push('extra');

    const read = readHyperDocument(doc);
    expect(read.importedMirrorEdit).toBe(true);
    expect(read.payload.markdown).toBe('# Plan\n\n- [ ] Ship\n- [ ] Celebrate\n\nAdded elsewhere');
    expect(read.fingerprint).not.toBe(hyperDocumentFingerprint(payload));
    // Saving keeps the merged text and replaces the added block with it.
    const plan = buildHyperDocumentWritePlan(doc, read.payload);
    expect(plan.textsToCreate[0]!.delta).toContain('Celebrate');
    expect(plan.actions.filter((a) => a.action === BlockActionTypePB.Delete).map((a) => a.payload?.oneOfBlock.value?.id)).toContain('extra');

    // An edit to an HTML page's mirror cannot be turned back into HTML: it opens as Markdown and the HTML stays.
    const html = buildHyperDocumentInitialData(hyperDocumentDefaultPayload('html', { html: '<h1>Home</h1>' }));
    const htmlMirror = Object.values(html.blocks).find((block) => block.ty === 'paragraph')!;
    html.meta!.textMap[htmlMirror.oneOfExternalId.value as string] = JSON.stringify([{ insert: '# Home edited' }]);
    expect(readHyperDocument(html).payload).toMatchObject({ mode: 'markdown', markdown: '# Home edited', html: '<h1>Home</h1>' });
  });

  it('reads duplicate state blocks deterministically and removes the extra ones on the next save', () => {
    const doc = buildHyperDocumentInitialData(hyperDocumentDefaultPayload('markdown', { markdown: 'Canonical' }));
    const page = doc.blocks[doc.pageId]!;
    doc.blocks.hdoc_dupe = create(BlockPBSchema, { id: 'hdoc_dupe', ty: HYPER_DOCUMENT_STATE_BLOCK_TYPE, data: JSON.stringify(hyperDocumentDefaultPayload('markdown', { markdown: 'Duplicate' })), parentId: doc.pageId, childrenId: 'dupe_c' });
    doc.meta!.childrenMap[page.childrenId]!.children.unshift('hdoc_dupe');
    // The canonical id wins regardless of order, every time.
    expect(readHyperDocumentFromData(doc).markdown).toBe('Canonical');
    const reordered = fromBinary(DocumentDataPBSchema, toBinary(DocumentDataPBSchema, doc));
    expect(readHyperDocumentFromData(reordered).markdown).toBe('Canonical');
    const plan = buildHyperDocumentWritePlan(doc, hyperDocumentDefaultPayload('markdown', { markdown: 'Next' }));
    expect(plan.actions.at(-1)).toMatchObject({ action: BlockActionTypePB.Delete });
    expect(plan.actions.at(-1)?.payload?.oneOfBlock.value?.id).toBe('hdoc_dupe');
  });

  it('refuses to overwrite state written by a newer HyperDocument version', () => {
    const doc = buildHyperDocumentInitialData(hyperDocumentDefaultPayload('markdown', { markdown: 'v1' }));
    const state = findHyperDocumentStateBlock(doc)!;
    state.data = JSON.stringify({ version: 2, mode: 'markdown', markdown: 'v2 content', blocks: [] });
    expect(readHyperDocument(doc).unsupported).toBe(true);
    expect(() => buildHyperDocumentWritePlan(doc, hyperDocumentDefaultPayload('markdown'))).toThrow('newer version');
  });

  it('keeps the page structure in the mirror text other clients and native export read', () => {
    const markdown = '# Title\n\n- one\n- two\n\nSee [docs](https://example.com).';
    expect(hyperDocumentMirrorText(hyperDocumentDefaultPayload('markdown', { markdown }))).toBe(markdown);
    const html = hyperDocumentMirrorText(hyperDocumentDefaultPayload('html', {
      html: '<style>h1{color:red}</style><h1>Status</h1><ul><li>Green</li></ul><p>Read <a href="https://example.com">more</a></p>',
    }));
    expect(html).toBe('# Status\n\n- Green\n\nRead [more](https://example.com)');
    expect(hyperDocumentMirrorText(hyperDocumentDefaultPayload('markdown', { markdown: 'x'.repeat(20_000) }))).toHaveLength(HYPER_DOCUMENT_MIRROR_MAX);
  });
});

function textBlock(id: string, ty: string, text: string, attributes?: Record<string, unknown>) {
  return { id, ty, data: '{}', text, attributes };
}

function legacyDoc(blocks: Array<{ id: string; ty: string; data: string; text?: string; attributes?: Record<string, unknown> }>) {
  const textMap: Record<string, string> = {};
  const childrenMap: Record<string, { children: string[] }> = { c_root: { children: blocks.map((block) => block.id) } };
  const map: Record<string, object> = { p1: { id: 'p1', ty: 'page', data: '{}', parentId: '', childrenId: 'c_root' } };
  for (const block of blocks) {
    childrenMap[`${block.id}_c`] = { children: [] };
    map[block.id] = {
      id: block.id, ty: block.ty, data: block.data, parentId: 'p1', childrenId: `${block.id}_c`,
      ...(block.text !== undefined ? { oneOfExternalId: { case: 'externalId', value: `${block.id}_t` }, oneOfExternalType: { case: 'externalType', value: 'text' } } : {}),
    };
    if (block.text !== undefined) textMap[`${block.id}_t`] = JSON.stringify([{ insert: block.text, ...(block.attributes ? { attributes: block.attributes } : {}) }]);
  }
  return create(DocumentDataPBSchema, { pageId: 'p1', blocks: map, meta: { childrenMap, textMap } });
}
