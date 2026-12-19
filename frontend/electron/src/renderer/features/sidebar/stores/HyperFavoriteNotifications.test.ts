import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { HyperErrorSchema } from '@shared/protobuf/hyper-error/errors_pb';
import { FolderNotification } from '@shared/protobuf/hyper-folder/notification_pb';
import { RepeatedViewPBSchema, ViewPBSchema, type ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import { SubscribeObjectSchema } from '@shared/protobuf/hyper-notification/subject_pb';
import { ViewBackendService } from '@/features/view/view-service';
import { flush } from '../test/mocks';
import { createViewBloc, type ViewBloc } from './view-bloc';

vi.mock('@bufbuild/protobuf', async (importOriginal) => {
  const proto = await importOriginal<typeof import('@bufbuild/protobuf')>();
  return { ...proto, fromBinary: vi.fn(proto.fromBinary) };
});
vi.mock('@/startup/kv', async () => (await import('../test/mocks')).kvMock());

let dispatch: (bytes: Uint8Array) => void;
const rows: ViewBloc[] = [];

beforeAll(() => {
  vi.stubGlobal('window', { hypertask: { core: { onNotification: (handle: typeof dispatch) => { dispatch = handle; } } } });
});
afterAll(() => vi.unstubAllGlobals());

function mount(id: string) {
  const row = createViewBloc(create(ViewPBSchema, { id }), { shouldLoadChildViews: false });
  rows.push(row);
  row.initial();
  return row;
}

function notify(ty: FolderNotification, items: ViewPB[]) {
  const payload = toBinary(RepeatedViewPBSchema, create(RepeatedViewPBSchema, { items }));
  dispatch(toBinary(SubscribeObjectSchema, create(SubscribeObjectSchema, {
    source: 'Workspace', id: 'favorite', ty, oneOfPayload: { case: 'payload', value: payload },
  })));
}

afterEach(() => {
  rows.splice(0).forEach((row) => row.dispose());
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it('decodes each favorite change once and refreshes only rows matching a top-level item', async () => {
  const project = mount('project');
  const copy = mount('project');
  const other = mount('other');
  mount('child');
  const child = create(ViewPBSchema, { id: 'child' });
  const first = create(ViewPBSchema, { id: 'project', isFavorite: true, childViews: [child] });
  const refreshed = create(ViewPBSchema, { id: 'other', name: 'refetched' });
  const getView = vi.spyOn(ViewBackendService, 'getView').mockImplementation(async (id) =>
    id === 'other' ? { ok: true, value: refreshed } : { ok: false, error: create(HyperErrorSchema) },
  );
  const decodes = () => vi.mocked(fromBinary).mock.calls.filter(([schema]) => schema === RepeatedViewPBSchema).length;

  notify(FolderNotification.DidFavoriteView, [first, project.view, other.view]);
  await flush();
  expect(decodes()).toBe(1);
  expect(getView.mock.calls).toEqual([['project'], ['project'], ['other']]);
  expect(project.store.getState().view).toEqual(first);
  expect(copy.store.getState().view).toEqual(first);
  expect(copy.store.getState().view.childViews[0]).not.toBe(project.store.getState().view.childViews[0]);
  expect(other.store.getState().view).toBe(refreshed);

  copy.dispose();
  getView.mockClear();
  notify(FolderNotification.DidUnfavoriteView, [project.view]);
  await flush();
  expect(decodes()).toBe(2);
  expect(getView.mock.calls).toEqual([['project']]);
  expect(project.store.getState().view.isFavorite).toBe(false);
  expect(copy.store.getState().view.isFavorite).toBe(true);
});

it('ignores late refreshes after disposal or reinitialization and resubscribes only once', async () => {
  const row = mount('project');
  const updated = create(ViewPBSchema, { id: row.view.id, isFavorite: true });
  const getView = vi.spyOn(ViewBackendService, 'getView').mockResolvedValue({ ok: true, value: updated });

  notify(FolderNotification.DidFavoriteView, [updated]);
  row.initial();
  await flush();
  expect(row.store.getState().view).toBe(row.view);

  notify(FolderNotification.DidFavoriteView, [updated]);
  row.dispose();
  notify(FolderNotification.DidFavoriteView, [updated]);
  await flush();
  expect(row.store.getState().view).toBe(row.view);
  expect(getView).toHaveBeenCalledTimes(2);
});
