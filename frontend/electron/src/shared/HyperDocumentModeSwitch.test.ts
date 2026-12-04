// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { create } from '@bufbuild/protobuf';
import { describe, expect, it } from 'vitest';
import {
  HYPER_DOCUMENT_MODES,
  HYPER_DOCUMENT_TEMPLATES,
  hyperDocumentDefaultPayload,
  hyperDocumentIsEmpty,
  hyperDocumentOpenUiFromMarkdown,
  hyperDocumentSwitchMode,
  readHyperDocumentFromData,
} from './HyperDocumentModel';
import { hyperOpenUiValidate } from './HyperOpenUiSpec';
import { DocumentDataPBSchema } from './protobuf/hyper-document/entities_pb';

const legacyDoc = (text: string) => create(DocumentDataPBSchema, {
  pageId: 'page',
  blocks: {
    page: { id: 'page', ty: 'page', data: '{}', parentId: '', childrenId: 'c_page' },
    ...(text ? { p: { id: 'p', ty: 'paragraph', data: '{}', parentId: 'page', childrenId: 'c_p', oneOfExternalId: { case: 'externalId', value: 't' }, oneOfExternalType: { case: 'externalType', value: 'text' } } } : {}),
  },
  meta: { childrenMap: { c_page: { children: text ? ['p'] : [] } }, textMap: text ? { t: JSON.stringify([{ insert: text }]) } : {} },
});

describe('HyperDocument mode switching', () => {
  it('keeps every mode\'s source when switching back and forth', () => {
    let payload = hyperDocumentDefaultPayload('markdown', { markdown: '# Plan\n\n- one' });
    payload = hyperDocumentSwitchMode(payload, 'html');
    expect(payload.mode).toBe('html');
    expect(payload.html).toContain('<h1>Plan</h1>');
    payload = { ...payload, html: '<h1>Custom</h1>' };
    payload = hyperDocumentSwitchMode(payload, 'markdown');
    // Markdown was not empty, so it is not overwritten by the HTML version.
    expect(payload.markdown).toBe('# Plan\n\n- one');
    payload = hyperDocumentSwitchMode(payload, 'html');
    expect(payload.html).toBe('<h1>Custom</h1>');
    payload = hyperDocumentSwitchMode(payload, 'richtext');
    expect(payload).toMatchObject({ mode: 'richtext', markdown: '# Plan\n\n- one', html: '<h1>Custom</h1>' });
  });

  it('seeds an empty Markdown page from HTML and an empty interactive page from Markdown', () => {
    const fromHtml = hyperDocumentSwitchMode(hyperDocumentDefaultPayload('html', { html: '<h2>Status</h2><p>On <strong>track</strong></p>' }), 'markdown');
    expect(fromHtml.markdown).toContain('## Status');
    expect(fromHtml.markdown).toContain('**track**');

    const interactive = hyperDocumentSwitchMode(hyperDocumentDefaultPayload('markdown', { markdown: 'Say "hi"\n\n## Next' }), 'interactive');
    expect(interactive.openui).toBe(hyperDocumentOpenUiFromMarkdown('Say "hi"\n\n## Next'));
    expect(hyperOpenUiValidate(interactive.openui, 'document')).toMatchObject({ valid: true, errors: [] });

    const empty = hyperDocumentSwitchMode(hyperDocumentDefaultPayload('markdown'), 'interactive');
    expect(empty.openui).toBe('');
    expect(hyperDocumentIsEmpty(empty)).toBe(true);
  });

  it('returns the same payload when the mode does not change', () => {
    for (const mode of HYPER_DOCUMENT_MODES) {
      const payload = hyperDocumentDefaultPayload(mode);
      expect(hyperDocumentSwitchMode(payload, mode)).toBe(payload);
    }
  });

  it('opens existing pages in the Markdown preview and new pages in the plain editor', () => {
    expect(readHyperDocumentFromData(legacyDoc('Initial project summary'))).toMatchObject({ mode: 'markdown', markdownView: 'rendered', markdown: 'Initial project summary' });
    expect(readHyperDocumentFromData(legacyDoc(''))).toMatchObject({ mode: 'markdown', markdownView: 'plain', markdown: '' });
    expect(readHyperDocumentFromData(legacyDoc('Text'), { markdownView: 'split' }).markdownView).toBe('split');
  });

  it('ships interactive templates that validate against the document OpenUI library', () => {
    for (const template of HYPER_DOCUMENT_TEMPLATES.filter(item => item.mode === 'interactive')) {
      expect(hyperOpenUiValidate(template.payload.openui, 'document'), template.id).toMatchObject({ valid: true, errors: [] });
    }
  });
});
