// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { HyperRendererDirectionProvider } from '@/i18n/HyperRendererLocale';
import { missingHyperTranslationKeys, withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { Dialog, DialogContent, DialogTitle } from './dialog';
import { InputGroup, InputGroupAddon, InputGroupInput } from './input-group';
import { Sheet, SheetContent, SheetTitle } from './sheet';
import { Toaster } from './sonner';

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  toast.dismiss();
  vi.unstubAllGlobals();
});

describe('workspace surfaces in Hebrew', () => {
  it('labels the close buttons and uses inline slots for input addons and sheets', async () => {
    await withHyperTestLocale('he', async () => {
      act(() => root.render(
        <HyperRendererDirectionProvider>
          <InputGroup>
            <InputGroupAddon align="inline-start">א</InputGroupAddon>
            <InputGroupInput aria-label="חיפוש" />
            <InputGroupAddon align="inline-end">ב</InputGroupAddon>
          </InputGroup>
          <Dialog defaultOpen>
            <DialogContent><DialogTitle>הגדרות</DialogTitle></DialogContent>
          </Dialog>
          <Sheet defaultOpen>
            <SheetContent side="right"><SheetTitle>פרטים</SheetTitle></SheetContent>
          </Sheet>
        </HyperRendererDirectionProvider>,
      ));
      expect(missingHyperTranslationKeys(['button.close', 'hyperWorkspace.common.closeToast'])).toEqual([]);
      expect(document.documentElement.dir).toBe('rtl');
      expect(document.querySelector('[data-slot="dialog-close"]')?.textContent).toContain('סגירה');
      const sheet = document.querySelector<HTMLElement>('[data-slot="sheet-content"]');
      expect(sheet?.dataset.side).toBe('right');
      expect(sheet?.className).toContain('data-[side=right]:end-0');
      expect(sheet?.className).toContain('translate-x-[calc(2.5rem*var(--hyper-inline-sign))]');
      expect(sheet?.querySelector('[data-slot="sheet-close"]')?.textContent).toContain('סגירה');
      expect(container.querySelector('[data-align="inline-start"]')?.className).toContain('ps-2');
      expect(container.querySelector('[data-align="inline-end"]')?.className).toContain('pe-2');
    });
  });

  it('uses the inline end for corner toasts and localizes their accessibility labels', async () => {
    await withHyperTestLocale('he', async () => {
      act(() => root.render(<Toaster closeButton position="bottom-right" theme="light" />));
      act(() => { toast('המשימה נשמרה'); });
      await vi.waitFor(() => {
        expect(container.querySelector('[data-sonner-toaster]')?.getAttribute('dir')).toBe('rtl');
        expect(container.querySelector('[data-sonner-toaster]')?.getAttribute('data-x-position')).toBe('left');
        expect(container.querySelector('[aria-label^="התראות"]')).toBeTruthy();
        expect(container.querySelector('[data-close-button]')?.getAttribute('aria-label')).toBe('סגירת ההתראה');
      });
    });
  });
});
