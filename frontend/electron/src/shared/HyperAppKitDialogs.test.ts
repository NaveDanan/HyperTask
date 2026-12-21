// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { hyperAppClient } from './HyperAppKit';

it('closes dialog forms, supports in-frame confirmation and prompt, and restores focus', async () => {
  vi.useFakeTimers();
  hyperAppClient(crypto.randomUUID(), 'null');
  const api = (window as any).hyper;
  const opener = document.createElement('button'); opener.textContent = 'Delete album'; document.body.append(opener); opener.focus();
  const dialog = document.createElement('dialog'), form = document.createElement('form'), cancel = document.createElement('button');
  form.method = 'dialog'; cancel.type = 'submit'; cancel.value = 'cancel'; form.append(cancel); dialog.append(form); document.body.append(dialog);
  dialog.showModal(); cancel.click(); expect(dialog.open).toBe(false); expect(dialog.returnValue).toBe('cancel'); dialog.remove();
  const choice = api.ui.confirm({ heading: 'Delete album?', body: 'Photos will stay.', confirmLabel: 'Delete album', tone: 'danger' });
  const confirm = document.querySelector('dialog')!;
  expect(confirm.open).toBe(true); expect(confirm.textContent).toContain('Photos will stay.');
  (confirm.querySelector('button[value=confirm]') as HTMLButtonElement).click();
  expect(await choice).toBe(true); expect(document.activeElement).toBe(opener);
  const cancelled = api.ui.confirm({ heading: 'Delete album?' });
  document.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }));
  expect(await cancelled).toBe(false);
  document.documentElement.lang = 'he';
  const answer = api.ui.prompt({ heading: 'אלבום חדש', label: 'שם האלבום', value: 'צפון' });
  const prompt = document.querySelector('dialog')!;
  expect(prompt.querySelector('label')?.textContent).toContain('שם האלבום');
  expect(prompt.querySelector('input')?.value).toBe('צפון');
  (prompt.querySelector('button[value=confirm]') as HTMLButtonElement).click();
  expect(await answer).toBe('צפון');
  opener.remove(); vi.clearAllTimers(); vi.useRealTimers();
});
