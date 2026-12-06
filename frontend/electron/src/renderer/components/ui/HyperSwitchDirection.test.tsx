import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Switch as SettingsSwitch } from '@/features/settings/appearance/HyperSettingsControls';
import { Switch as VoiceSwitch } from '@/features/hyper-voice/ui/switch';
import { Switch } from './switch';

describe('switch thumb RTL motion', () => {
  it.each([Switch, SettingsSwitch, VoiceSwitch])('uses the shared thumb rule when checked and unchecked', (Component) => {
    for (const checked of [true, false]) {
      const markup = renderToStaticMarkup(<Component checked={checked} />);
      expect(markup).toContain('hyper-switch-thumb');
      expect(markup).toContain('--hyper-switch-travel');
      expect(markup).toContain(checked ? 'data-checked' : 'data-unchecked');
    }
  });

  it('uses the inline-direction sign for checked and mixed travel and animates translate', () => {
    const css = readFileSync(new URL('../../styles/HyperDirection.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\[dir='rtl'\]\s*\{\s*--hyper-inline-sign: -1/);
    expect(css).toContain('translate: calc(var(--hyper-switch-travel) * var(--hyper-inline-sign))');
    expect(css).toContain('translate: calc(var(--hyper-switch-travel) * var(--hyper-inline-sign) / 2)');
    expect(css).toContain('transition: translate 150ms');
  });
});
