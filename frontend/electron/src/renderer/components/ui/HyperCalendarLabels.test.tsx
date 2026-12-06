// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Labels } from 'react-day-picker';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '@/i18n';
import { Calendar } from './calendar';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const selected = new Date(2024, 2, 5);

async function renderCalendar(props: { today?: Date; labels?: Partial<Labels> } = {}) {
  const element = document.createElement('div');
  document.body.append(element);
  const root = createRoot(element);
  await act(async () => root.render(<Calendar mode="single" selected={selected} defaultMonth={selected} {...props} />));
  const labels = () => [...element.querySelectorAll('[aria-label]')].map((node) => node.getAttribute('aria-label') ?? '');
  return { element, root, labels };
}

afterEach(async () => {
  document.body.innerHTML = '';
  await setLocale('en-US');
});

describe('Calendar accessible labels', () => {
  it('keeps DayPicker\'s English wording', async () => {
    const { root, labels } = await renderCalendar();
    expect(labels()).toEqual(expect.arrayContaining(['Go to the Previous Month', 'Go to the Next Month']));
    expect(labels().some((label) => label.endsWith(', selected'))).toBe(true);
    await act(async () => root.unmount());
  });

  it('announces navigation, today and the selected day in Hebrew, and follows a switch while open', async () => {
    await setLocale('he');
    const { root, labels } = await renderCalendar({ today: selected });
    expect(labels()).toEqual(expect.arrayContaining(['מעבר לחודש הקודם', 'מעבר לחודש הבא']));
    expect(labels().some((label) => label.startsWith('היום, ') && label.endsWith(', נבחר'))).toBe(true);
    expect(labels().join(' ')).not.toMatch(/Go to|Today|selected/);
    await act(async () => { await setLocale('en-US'); });
    expect(labels()).toEqual(expect.arrayContaining(['Go to the Next Month']));
    await act(async () => root.unmount());
  });

  it('keeps a caller\'s own labels', async () => {
    await setLocale('he');
    const { root, labels } = await renderCalendar({ labels: { labelNext: () => 'Custom next' } });
    expect(labels()).toEqual(expect.arrayContaining(['Custom next', 'מעבר לחודש הקודם']));
    await act(async () => root.unmount());
  });
});
