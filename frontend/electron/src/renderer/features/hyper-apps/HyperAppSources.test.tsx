// @vitest-environment happy-dom
import { create } from '@bufbuild/protobuf';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { ViewLayoutPB, ViewPBSchema } from '@shared/protobuf/hyper-folder/view_pb';
import { HyperAppSources, hyperProjectPages } from './HyperAppSources';

const api = vi.hoisted(() => ({ allViews: vi.fn(), views: { getView: vi.fn() }, data: vi.fn() }));
vi.mock('@/features/hyper-database/HyperDatabaseBackend', () => ({ hyperDatabaseBackend: api }));
vi.mock('@/backend/events/hyper-document', () => ({ DocumentEventGetDocumentData: api.data }));
vi.mock('@shared/HyperDocumentModel', () => ({
  readHyperDocument: (text: string) => ({ payload: text }),
  hyperDocumentPlainText: (text: string) => text,
}));

function index() {
  const view = (id: string, parentViewId: string, layout = ViewLayoutPB.Document) =>
    create(ViewPBSchema, { id, name: id, parentViewId, layout });
  const space = create(ViewPBSchema, { id: 'space', parentViewId: 'workspace', oneOfExtra: { case: 'extra', value: '{"is_space":true}' } });
  const items = [space, view('Project', 'space'), view('Summary', 'Project'), view('Page', 'Summary'),
    view('Task board', 'Project', ViewLayoutPB.Board), view('Other', 'space'), view('Private', 'Other')];
  const fresh = new Map(items.map(item => [item.id, item]));
  api.allViews.mockResolvedValue({ ok: true, value: { items } });
  api.views.getView.mockImplementation(async (id: string) => ({ ok: fresh.has(id), value: fresh.get(id) }));
  api.data.mockImplementation(async ({ documentId }: { documentId: string }) => ({ ok: true, value: 'Body of ' + documentId }));
  return fresh;
}

afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });

it('checks the whole document path and excludes inaccessible, moved and locked ancestors', async () => {
  const fresh = index();
  const summary = fresh.get('Summary')!;
  const pages = async () => (await hyperProjectPages('Project', new AbortController().signal)).map(page => page.id);
  expect(await pages()).toEqual(['Project', 'Summary', 'Page']);
  expect(api.views.getView).not.toHaveBeenCalledWith('Private');
  fresh.set('Summary', create(ViewPBSchema, { ...summary, parentViewId: 'Other' }));
  expect(await pages()).toEqual(['Project']);
  fresh.set('Summary', create(ViewPBSchema, { ...summary, oneOfIsLocked: { case: 'isLocked', value: true } }));
  expect(await pages()).toEqual(['Project']);
  fresh.delete('space');
  expect(await pages()).toEqual([]);
});

it('never publishes knowledge text if access is revoked during the read', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const fresh = index();
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<HyperAppSources knowledge project={{ id: 'Project', name: 'Project' }}
      preview={text => <pre>{text}</pre>} />));
    expect(container.textContent).toContain('Body of Page');
    expect(api.data).not.toHaveBeenCalledWith({ documentId: 'Private' });
    api.data.mockImplementationOnce(async () => {
      fresh.delete('Summary');
      return { ok: true, value: 'New sensitive text' };
    });
    const page = [...container.querySelectorAll('button')].find(item => item.textContent.includes('Body of Page'));
    await act(async () => page!.click());
    expect(container.querySelector('[role=alert]')).not.toBeNull();
    expect(container.textContent).not.toContain('New sensitive text');
    expect(container.textContent).not.toContain('Body of Page');
    expect(container.querySelector('pre')).toBeNull();
  } finally { act(() => root.unmount()); }
});
