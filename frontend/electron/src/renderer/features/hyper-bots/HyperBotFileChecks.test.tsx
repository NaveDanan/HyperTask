// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { HyperBotsFileCheck } from '@shared/HyperBots';
import { withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { HyperBotFileChecks } from './HyperBotFileChecks';

const faulty: HyperBotsFileCheck[] = [{ name: 'מכתב.docx', digest: 'd1', designSource: 'English-letter.docx', more: 2, faults: [
  { code: 'design_missing', value: 'pictures', text: '1 → 0' },
  { code: 'untranslated', block: 'b4', text: 'Kind regards,' },
  { code: 'split_number', block: 'b9', text: '2026' },
] }];
const notEdited: HyperBotsFileCheck[] = [{ name: 'English-letter.docx', digest: 'd0', more: 0, faults: [{ code: 'not_edited' }] }];
const kept: HyperBotsFileCheck[] = [{ name: 'English-letter-he.docx', digest: 'd2', designSource: 'English-letter.docx', more: 0, faults: [] }];

async function render(checks: HyperBotsFileCheck[]) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<HyperBotFileChecks checks={checks} />));
  const text = container.textContent ?? '';
  act(() => root.unmount());
  container.remove();
  return text;
}

it('says in the owner\'s language what HyperTask found in a handed-over Word file (W-design)', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const english = await render(faulty);
  expect(english).toContain('HyperTask checked the Word files of this answer and found problems.');
  expect(english).toContain('It is missing the pictures (such as a logo) that the original, English-letter.docx, has.');
  expect(english).toContain('Not translated yet, line b4: “Kind regards,”.');
  expect(english).toContain('A problem on line b9: “2026”.');
  expect(english).toContain('2 more problems.');
  // No changed copy was saved: nothing is attached marked, so the introduction says that instead.
  const none = await render(notEdited);
  expect(none).toContain('HyperTask checked this answer: no changed copy of the attached Word file was saved.');
  expect(none).toContain('No changed copy of this attached file was made');
  expect(none).not.toContain('attached marked');
  // A file that could not be checked keeps its notice beside another file's faults.
  const unchecked: HyperBotsFileCheck = { name: 'report.docx', digest: 'd3', more: 0, faults: [], unchecked: true };
  expect(await render([...faulty, unchecked])).toContain('HyperTask could not check report.docx. Check it before you use it.');
  expect(await render(kept)).toContain('HyperTask compared English-letter-he.docx with the original, English-letter.docx');
  // A new document whose review could not run still says it is new (from the PR review).
  const newUnchecked: HyperBotsFileCheck = { name: 'מכתב.docx', digest: 'd4', more: 0, faults: [], unchecked: true, newFrom: 'English-letter.docx' };
  const both = await render([newUnchecked]);
  expect(both).toContain('HyperTask could not check מכתב.docx.');
  expect(both).toContain('מכתב.docx is a new document. English-letter.docx itself was not changed');
  await withHyperTestLocale('he', async () => {
    const hebrew = await render(faulty);
    expect(hebrew).toContain('HyperTask בדק את קובצי ה-Word של התשובה הזו ומצא בעיות.');
    expect(hebrew).toContain('חסרים בו התמונות (כמו לוגו) שיש במקור, English-letter.docx.');
    expect(hebrew).toContain('עדיין לא תורגם, שורה b4: „Kind regards,”.');
    const none = await render(notEdited);
    expect(none).toContain('HyperTask בדק את התשובה הזו: לא נשמר עותק מעודכן של קובץ ה-Word המצורף.');
    expect(none).toContain('לא נשמר עותק מעודכן של הקובץ המצורף');
    expect(none).not.toContain('מצורף ומסומן');
  });
});
