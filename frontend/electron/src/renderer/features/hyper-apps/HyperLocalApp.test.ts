import { describe, expect, it } from 'vitest';
import { parseHyperApp } from '@shared/HyperAppProgram';
import { hyperAppCaptions, hyperAppCatalog, hyperDetectAppLanguage } from './HyperAppLocale';
import { hyperReviseAppData } from './HyperAppShelf';
import { hyperAddWidget, hyperConnectApp, hyperLocalApp, hyperLocalWidgets } from './HyperLocalApp';
import { hyperAttachFiles } from './useHyperAppFiles';

describe.each(['en-US', 'he'] as const)('offline app builder (%s)', locale => {
  it.each(hyperLocalWidgets)('builds a native %s component from scratch, even without a model', widget => {
    const app = hyperAddWidget(undefined, widget, locale);
    expect(parseHyperApp(app.source)).toEqual(app);
    expect(app.widgets[0]?.name).toBe(widget);
    expect(app.name).not.toContain('hyperApps.');
  });

  it('adds and detaches a project without overwriting existing components', () => {
    const app = hyperLocalApp('a meeting with notes and file uploads', locale, false);
    const linked = hyperConnectApp(app, true, locale);
    expect(linked.widgets.map(w => w.name)).toEqual([
      'HyperAgenda', 'HyperLog', 'HyperActions', 'HyperBrief', 'HyperFiles', 'HyperNote', 'HyperProject',
    ]);
    expect(hyperConnectApp(linked, false, locale)).toEqual(app);
    expect(hyperConnectApp(linked, true, locale)).toEqual(linked);
  });

  it('keeps validated ids, field keys and custom captions across a language switch', () => {
    const app = hyperLocalApp('meeting', locale, false);
    const change = locale === 'he' ? 'en-US' : 'he';
    const result = hyperAppCaptions(app, change);
    expect(result.source).toBe(app.source);
    expect(result.name).toBe(hyperAppCatalog(change).tr('hyperApps.meeting'));
    expect(result.widgets[0]?.topics?.[0]).toBe(hyperAppCatalog(change).tr('hyperApps.goals'));
    expect(result.widgets[1]?.fields?.[0]).toBe(hyperAppCatalog(change).tr('hyperApps.decision') + ':text');
    expect(result.props.decisions).toMatchObject({ fields: app.widgets[1]?.fields });
    expect(hyperAppCaptions({ ...app, name: 'Custom 174' }, change).name).toBe('Custom 174');
  });
});

it('detects mixed Hebrew/English labels, honors a fallback and recognizes Hebrew requests offline', () => {
  expect(hyperDetectAppLanguage('מערכת ניהול לקוחות CRM', 'en-US')).toBe('he');
  expect(hyperDetectAppLanguage('Daily journal', 'he')).toBe('en-US');
  expect(hyperDetectAppLanguage('1234', 'he')).toBe('he');
  const app = hyperLocalApp('בנה לי אפליקציה למעקב שתייה של 2.5 ליטר והעלאת תמונות', 'he', false);
  expect(app.widgets.map(item => item.name)).toEqual(['HyperFiles', 'HyperCounter']);
  expect(app.props.counter).toMatchObject({ goal: 2500, step: 250, daily: true, unit: 'מ״ל' });
  expect(hyperAppCaptions(app, 'en-US').props.counter).toMatchObject({ unit: 'ml' });
  expect(hyperLocalApp('Water goal 2 L in 200 ml steps', 'en-US', false).props.counter)
    .toMatchObject({ goal: 2000, step: 200, daily: true, unit: 'ml' });
  expect(hyperLocalApp('daily water tracker with 250 ml increments and a goal of 2000 ml', 'en-US', false).props.counter)
    .toMatchObject({ goal: 2000, step: 250, daily: true, unit: 'ml' });
  expect(hyperLocalApp('daily water tracker with 175 ml increments and a goal of 2300 ml', 'en-US', false).props.counter)
    .toMatchObject({ goal: 2300, step: 175, daily: true, unit: 'ml' });
});

it('supports additive revisions, timer duration changes and refuses to orphan populated notes', () => {
  const original = hyperLocalApp('A 30-minute focus timer and notes', 'en-US', false);
  expect(original.props.timer).toMatchObject({ minutes: 30 });
  const next = hyperLocalApp('Set timer to 45 minutes and add a checklist', 'en-US', false, original);
  expect(next.props.timer).toMatchObject({ minutes: 45 });
  expect(next.widgets.map(item => item.name)).toEqual(['HyperTimer', 'HyperNote', 'HyperList']);
  const data = { 'note:note': 'user text' };
  expect(hyperReviseAppData(data, original, next)).toEqual(data);
  expect(hyperReviseAppData(data, original, hyperLocalApp('timer', 'en-US', false))).toBeUndefined();
  expect(hyperReviseAppData({ 'note:note': '' }, original, hyperLocalApp('timer', 'en-US', false))).toEqual({});
});

it('keeps all eight components intact when linking a full app and rejects duplicate libraries', () => {
  let app = hyperAddWidget(undefined, 'HyperFiles', 'en-US');
  for (let i = 1; i < 8; i++) app = hyperAddWidget(app, 'HyperNote', 'en-US');
  expect(hyperConnectApp(app, true, 'en-US')).toEqual(app);
  expect(() => parseHyperApp(app.source.replace('HyperNote("Notes","Write a note…")', 'HyperFiles("Other")'))).toThrow('one HyperFiles');
});

it('snapshots bytes, restricts formats and rejects collisions or oversize batches before storing', async () => {
  const files = await hyperAttachFiles([], [new File(['bytes'], 'תמונה.JPG', { type: 'text/html' }), new File(['abc'], 'notes.txt')]);
  expect(files[0]?.blob.type).toBe('image/jpeg');
  expect(await files[1]?.blob.text()).toBe('abc');
  await expect(hyperAttachFiles(files, [new File(['x'], 'NOTES.TXT')])).rejects.toThrow('duplicateFile');
  for (const name of ['image.svg', 'script.exe', 'CON.txt', '../x.png', 'test.__proto__']) {
    await expect(hyperAttachFiles(files, [new File(['x'], name)])).rejects.toThrow('unsupportedFile');
  }
  await expect(hyperAttachFiles(files, [new File([], 'empty.txt')])).rejects.toThrow('unsupportedFile');
  await expect(hyperAttachFiles(files, Array(39).fill(new File(['x'], 'new.txt')))).rejects.toThrow('filesFull');
  expect(files).toHaveLength(2);
  const text = await hyperAttachFiles([], [new File(['plain text'], 'web.html')]);
  expect(text[0].blob.type).toBe('text/plain');
});
