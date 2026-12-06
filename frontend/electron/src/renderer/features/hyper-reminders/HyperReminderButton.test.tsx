// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { tr } from '@/i18n';
import { withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { hyperReminderKindName, hyperReminderShownTitle } from '@shared/HyperReminders';
import { HyperReminderButton } from './HyperReminderButton';
import { useHyperReminderStore } from './HyperReminderStore';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
afterEach(() => { document.body.innerHTML = ''; useHyperReminderStore.setState({ workspaceId: null, draft: null, reminders: [] }); });

it('saves an untitled row under the stable fallback name and shows the name in the current language', async () => {
  await withHyperTestLocale('he', async () => {
    useHyperReminderStore.setState({ workspaceId: '00000000-0000-4000-8000-000000000001', failed: false, reminders: [] });
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(<HyperReminderButton reminder={{ kind: 'task', title: '  ', target: { viewId: 'view', itemId: 'row' } }} />));
    await act(async () => host.querySelector('button')!.click());
    const draft = useHyperReminderStore.getState().draft!;
    // The saved title is language-neutral, not the Hebrew label of the moment.
    expect(draft.title).toBe('Task');
    expect(hyperReminderShownTitle(draft, kind => tr('reminders.kind.' + kind))).toBe('משימה');
    // A reminder an earlier build saved with the Hebrew fallback reads naturally in English too.
    expect(hyperReminderShownTitle({ kind: 'event', title: 'אירוע' }, kind => hyperReminderKindName(kind, 'en-US'))).toBe('Event');
    act(() => root.unmount());
  });
  expect(hyperReminderShownTitle({ kind: 'task', title: 'Task' }, kind => tr('reminders.kind.' + kind))).toBe('Task');
  // Real titles and typed messages are shown as saved.
  expect(hyperReminderShownTitle({ kind: 'task', title: 'Ship it' }, kind => hyperReminderKindName(kind, 'he'))).toBe('Ship it');
  expect(hyperReminderShownTitle({ kind: 'message', title: 'Message' }, kind => hyperReminderKindName(kind, 'he'))).toBe('Message');
  expect(['task', 'event', 'message'].map(kind => hyperReminderKindName(kind as 'task', 'he')))
    .toEqual(await withHyperTestLocale('he', () => ['task', 'event', 'message'].map(kind => tr('reminders.kind.' + kind))));
});
