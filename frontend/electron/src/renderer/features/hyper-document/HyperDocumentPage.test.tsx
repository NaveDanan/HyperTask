// Copyright (c) HyperTask by NaveDanan. All rights reserved.
import { create } from '@bufbuild/protobuf';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { HYPER_DOCUMENT_TEMPLATES, hyperDocumentDefaultPayload, type HyperDocumentPayload } from '@shared/HyperDocumentModel';
import { ViewLayoutPB, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { HyperProjectViews } from '@/features/hyper-home/HyperProjectPage';
import { SharedSectionType, ShareAccessLevel, type PageAccessLevelState } from '@/features/view-header/page-access-level-store';
import { HyperDocumentPage, HyperDocumentWorkspace, hyperDocumentAccess } from './HyperDocumentPage';

const sharedSection = vi.hoisted(() => ({ on: false }));
vi.mock('@/startup/kv', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/startup/kv')>();
  return { ...actual, KeyValueStorage: { ...actual.KeyValueStorage, getJson: () => ({ sharedSection: sharedSection.on }) } };
});
import type { HyperDocumentSessionSnapshot } from './HyperDocumentService';

const ready = (payload: HyperDocumentPayload, patch: Partial<HyperDocumentSessionSnapshot> = {}): HyperDocumentSessionSnapshot => ({
  status: 'ready', payload, dirty: false, error: null, revision: 1, ...patch,
});

const render = (snapshot: HyperDocumentSessionSnapshot, props: { readOnly?: boolean; readOnlyLabel?: string } = {}) => renderToStaticMarkup(
  <HyperDocumentWorkspace snapshot={snapshot} onChange={vi.fn()} onRetry={vi.fn()} projectId="proj-1" projectName="Apollo" onAskBot={vi.fn()} {...props} />,
);

describe('HyperDocumentPage', () => {
  it('shows the page type switcher with every mode', () => {
    const html = render(ready(hyperDocumentDefaultPayload('markdown', { markdown: '# Plan' })));
    expect(html).toContain('aria-label="Page type"');
    for (const label of ['Markdown', 'Rich Text', 'HTML', 'Interactive']) expect(html).toContain(`>${label}</span>`);
    expect(html).toContain('data-hyper-document-page="markdown"');
  });

  it('renders Markdown in plain and preview views', () => {
    const plain = render(ready(hyperDocumentDefaultPayload('markdown', { markdown: '# Plan', markdownView: 'plain' })));
    expect(plain).toContain('aria-label="Markdown source editor"');
    expect(plain).not.toContain('data-testid="hyper-doc-markdown-preview"');

    const preview = render(ready(hyperDocumentDefaultPayload('markdown', { markdown: '# Plan', markdownView: 'rendered' })));
    expect(preview).toContain('data-testid="hyper-doc-markdown-preview"');
    expect(preview).toContain('Plan');
  });

  it('renders the Rich Text, HTML and interactive editors', () => {
    const rich = render(ready(hyperDocumentDefaultPayload('richtext', { markdown: '# Notes' })));
    expect(rich).toContain('data-hyper-document-page="richtext"');
    expect(rich).toContain('aria-label="Rich text formatting"');

    const html = render(ready(hyperDocumentDefaultPayload('html', { html: '<h1>Home</h1>' })));
    expect(html).toContain('data-testid="hyper-doc-html-preview"');
    expect(html).toContain('sandbox=""');

    const dashboard = HYPER_DOCUMENT_TEMPLATES.find(template => template.id === 'project-dashboard')!;
    const interactive = render(ready(dashboard.payload));
    expect(interactive).toContain('data-hyper-document-interactive');
    expect(interactive).toContain('Valid OpenUI');
    expect(interactive).toContain('data-hyper-openui="document"');
    expect(interactive).toContain('Project Dashboard');
  });

  it('offers templates only on an empty, editable page', () => {
    const empty = render(ready(hyperDocumentDefaultPayload('markdown')));
    expect(empty).toContain('aria-label="Start from a template"');
    expect(empty).toContain('Project Homepage');
    expect(empty).toContain('Interactive Dashboard');

    expect(render(ready(hyperDocumentDefaultPayload('markdown', { markdown: 'x' })))).not.toContain('Start from a template');
    expect(render(ready(hyperDocumentDefaultPayload('markdown')), { readOnly: true })).not.toContain('Start from a template');
  });

  it('shows locking, save progress and errors', () => {
    const payload = hyperDocumentDefaultPayload('markdown', { markdown: 'Body' });
    expect(render(ready(payload), { readOnly: true })).toContain('Locked');
    expect(render(ready(payload, { dirty: true }))).toContain('Saving…');
    expect(render(ready(payload, { status: 'saved' }))).toContain('Saved');
    const failed = render(ready(payload, { status: 'error', error: 'Disk full', dirty: true }));
    expect(failed).toContain('Disk full');
    expect(failed).toContain('Retry');

    expect(render(ready(payload, { status: 'loading', revision: 0 }))).toContain('data-hyper-document-page="loading"');
    const openFailed = render(ready(payload, { status: 'error', error: 'Could not open document.', revision: 0 }));
    expect(openFailed).toContain('data-hyper-document-page="error"');
    expect(openFailed).toContain('Try again');
  });

  it('keeps the draft and offers both versions when the page changed elsewhere', () => {
    const draft = hyperDocumentDefaultPayload('markdown', { markdown: '# My draft' });
    const html = render(ready(draft, {
      status: 'conflict', dirty: true,
      conflict: { payload: hyperDocumentDefaultPayload('markdown', { markdown: '# Bot version' }), fingerprint: 'f' },
    }));
    expect(html).toContain('data-testid="hyper-doc-conflict"');
    expect(html).toContain('Keep my version');
    expect(html).toContain('Load the other version');
    expect(html).toContain('Not saved');
    expect(html).toContain('# My draft');
    expect(html).not.toContain('Saved<');
  });

  it('shows what was imported or kept from other editors, and opens newer-version pages read-only', () => {
    const payload = hyperDocumentDefaultPayload('markdown', { markdown: 'Body' });
    expect(render(ready(payload, { notice: '1 block from another editor (video) is kept.' }))).toContain('data-testid="hyper-doc-notice"');
    const newer = render(ready(payload, { unsupported: true }));
    expect(newer).toContain('>Read-only<');
    expect(newer).toContain('Read-only Markdown view');
  });

  it('gives a read-only share recipient a read-only editor', () => {
    const view = create(ViewPBSchema, { id: 'doc-1', name: 'Notes', parentViewId: 'proj-1', layout: ViewLayoutPB.Document });
    const shared: PageAccessLevelState = { view, isLocked: false, lockCounter: 0, isLoadingLockStatus: false, accessLevel: ShareAccessLevel.readOnly, sectionType: SharedSectionType.shared };
    sharedSection.on = true;
    try {
      expect(hyperDocumentAccess(view, shared)).toEqual({ readOnly: true, locked: false });
      expect(hyperDocumentAccess(view, { ...shared, accessLevel: ShareAccessLevel.readAndWrite })).toEqual({ readOnly: false, locked: false });
      expect(hyperDocumentAccess(view, { ...shared, accessLevel: ShareAccessLevel.fullAccess, isLocked: true })).toEqual({ readOnly: true, locked: true });
      // Outside a view scope, or while access loads, the view's lock bit applies.
      const lockedView = create(ViewPBSchema, { ...view, oneOfIsLocked: { case: 'isLocked', value: true } });
      expect(hyperDocumentAccess(lockedView, null)).toEqual({ readOnly: true, locked: true });
      expect(hyperDocumentAccess(view, null)).toEqual({ readOnly: false, locked: false });
      expect(hyperDocumentAccess(lockedView, { ...shared, accessLevel: ShareAccessLevel.fullAccess, isLoadingLockStatus: true }).readOnly).toBe(true);
    } finally {
      sharedSection.on = false;
    }
    const html = render(ready(hyperDocumentDefaultPayload('markdown', { markdown: 'Shared' })), { readOnly: true, readOnlyLabel: 'View only' });
    expect(html).toContain('View only');
    expect(html).toContain('Read-only Markdown view');
  });

  it('starts in the loading state before the document opens', () => {
    const view = create(ViewPBSchema, { id: 'doc-1', name: 'Notes', parentViewId: 'proj-1', layout: ViewLayoutPB.Document });
    expect(renderToStaticMarkup(<HyperDocumentPage view={view} />)).toContain('data-hyper-document-page="loading"');
  });

  it('lists a project\'s task, timeline and calendar views above its page', () => {
    const board = create(ViewPBSchema, { id: 'b', name: 'Tasks', parentViewId: 'proj-1', layout: ViewLayoutPB.Board });
    const calendar = create(ViewPBSchema, { id: 'c', name: 'Meetings', parentViewId: 'proj-1', layout: ViewLayoutPB.Calendar });
    const html = renderToStaticMarkup(<HyperProjectViews views={[calendar, board]} />);
    expect(html).toContain('aria-label="Project views"');
    expect(html.indexOf('Tasks')).toBeLessThan(html.indexOf('Meetings'));
    expect(renderToStaticMarkup(<HyperProjectViews views={[]} />)).toBe('');
  });
});
