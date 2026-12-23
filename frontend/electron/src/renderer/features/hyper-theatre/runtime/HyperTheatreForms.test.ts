// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { hyperAppClient } from '@shared/HyperAppKit';

/**
 * Forms with the bridge as HyperTheatreDocument starts it (no form handling of its own), then the
 * runtime: the app's own handlers decide. (Separate file: the bridge defines `window.hyper` for good.)
 */
type Factory = (require: (path: string) => any, module: { exports: any }) => void;
const win = window as unknown as Record<string, any> & { __hyperBoot(boot: unknown): void; __hyperDefine(path: string, factory: Factory): void; __hyperMount(): Promise<void> };
const settle = async (rounds = 4) => { for (let i = 0; i < rounds; i++) await new Promise(resolve => setTimeout(resolve, 5)); };

it('lets an app cancel a submit click and never submits through a disabled button', async () => {
  await import('./index');
  // The bridge's summary for the host reads `document.images`, which happy-dom does not list.
  Object.defineProperty(document, 'images', { value: [], configurable: true });
  hyperAppClient(crypto.randomUUID(), 'file://', undefined, false);
  win.__hyperBoot({ meta: { name: 'Forms', subtitle: '', world: 'paper' }, channel: 'forms', hostOrigin: 'file://', locale: 'en-US', keys: [], icons: {} });

  const submitted = vi.fn();
  win.__hyperDefine('App.tsx', (require, module) => {
    const { jsx } = require('react/jsx-runtime');
    const React = require('react');
    module.exports = { __esModule: true, default: function App() {
      const [ready, setReady] = React.useState(true);
      win.setReady = setReady;
      return jsx('form', {
        onSubmit: (event: Event) => { event.preventDefault(); submitted(); },
        children: [
          jsx('input', { id: 'name', defaultValue: 'x' }),
          jsx('button', { id: 'save', type: 'submit', disabled: !ready, children: 'Save' }),
          jsx('button', { id: 'check', type: 'submit', onClick: (event: Event) => event.preventDefault(), children: 'Check first' }),
        ],
      });
    } };
  });
  await win.__hyperMount();
  await settle();

  (document.getElementById('check') as HTMLButtonElement).click();
  await settle();
  expect(submitted).not.toHaveBeenCalled();

  (document.getElementById('save') as HTMLButtonElement).click();
  await settle();
  expect(submitted).toHaveBeenCalledTimes(1);

  win.setReady(false);
  await settle();
  document.getElementById('name')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await settle();
  expect(submitted).toHaveBeenCalledTimes(1);
});
