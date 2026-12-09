// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HyperMarkdown } from '@/features/hyper-openbot/transcript/HyperMarkdown';
import { withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';

function render(content: string, directional = true) {
  const container = document.createElement('div');
  container.innerHTML = renderToStaticMarkup(<HyperMarkdown content={content} directional={directional} />);
  return container;
}

describe('Hyper-Bot chat direction', () => {
  it('gives each heading and paragraph its own direction in a mixed reply', () => {
    const reply = render([
      '## סיכום של Outlook',
      '41 הודעות ב-**GitHub** ו-*Hostinger* ([פרטים](https://example.com)).',
      'The Outlook inbox has 32 messages tagged מבצעים.',
      '### An English heading',
    ].join('\n\n'));
    const blocks = [...reply.querySelectorAll('h2, h3, p')];
    expect(blocks.map(block => block.getAttribute('dir'))).toEqual(['auto', 'auto', 'auto', 'auto']);
    expect(blocks[1]?.textContent).toBe('41 הודעות ב-GitHub ו-Hostinger (פרטים).');
    expect(reply.querySelector('[data-streamdown="strong"]')?.textContent).toBe('GitHub');
    expect(reply.querySelector('em')?.textContent).toBe('Hostinger');
    expect(reply.querySelector('a')?.getAttribute('href')).toBe('https://example.com/');
  });

  it('keeps an English product name from moving a Hebrew bullet to the left', () => {
    const reply = render('- **Outlook:** סומנו 7 הודעות בתווית מבצעים.');
    expect(reply.querySelector('ul')?.getAttribute('dir')).toBe('rtl');
    expect(reply.querySelector('li')?.getAttribute('dir')).toBe('rtl');
  });

  it('sets both list and item direction, including mixed items, nesting and loose markers', () => {
    const reply = render([
      '- אחת',
      '  1. Two in English',
      '  2. שלוש',
      '- Four in English',
      '',
      '> 1. First in English',
      '>',
      '> 2. שנייה Od 32',
    ].join('\n'));
    expect([...reply.querySelectorAll('ul, ol, blockquote')].map(block => block.getAttribute('dir')))
      .toEqual(['rtl', 'ltr', 'ltr', 'ltr']);
    expect([...reply.querySelectorAll('li')].map(item => item.getAttribute('dir')))
      .toEqual(['auto', 'auto', 'auto', 'auto', 'ltr', 'rtl']);
    expect(reply.querySelector('blockquote li[dir="rtl"] p')?.getAttribute('dir')).toBe('auto');
    expect(reply.querySelectorAll('[data-opposite-marker]')).toHaveLength(3);
  });

  it('sets table order from its text and isolates cells, keeping code left to right', () => {
    const reply = render([
      '| שם | Count |',
      '| --- | --- |',
      '| תוצאה | 41 |',
      '',
      'בדיקת `items[41]` (תוצאה)',
      '',
      '```ts',
      'const marker = "תם";',
      '```',
    ].join('\n'));
    expect(reply.querySelector('table')?.getAttribute('dir')).toBe('rtl');
    expect(reply.querySelector('[dir="rtl"] [data-streamdown="table-wrapper"]')).not.toBeNull();
    expect([...reply.querySelectorAll('th, td')].map(cell => cell.getAttribute('dir'))).toEqual(['auto', 'auto', 'auto', 'auto']);
    expect(reply.querySelector('code[dir="ltr"]')?.textContent).toBe('items[41]');
    expect(reply.querySelector('[dir="ltr"] pre')?.textContent).toContain('const marker = "תם";');
  });

  it('leaves the direction behavior of other HyperMarkdown callers opt-in', () => {
    const reply = render('## סיכום\n\n- אחת\n\n`items[41]`', false);
    expect(reply.querySelector('[dir]')).toBeNull();
    expect(reply.querySelector('.hyper-markdown-directional')).toBeNull();
  });

  it('gives each list the direction of its own text, whatever the interface language', async () => {
    for (const locale of ['he', 'en']) {
      await withHyperTestLocale(locale, () => {
        const reply = render([
          '- **סגנון:** יותר הומור בכל משפט.',
          '- **שבוע העבודה שלך:** ראשון עד חמישי.',
          '',
          '1. ראשון',
          '   - [x] משימה שבוצעה',
          '   - [ ] משימה פתוחה',
          '2. שני',
          '',
          '- **Outlook:** 7 messages tagged.',
          '- A second English item',
          '',
          '```sh',
          'echo "שלום"',
          '```',
        ].join('\n'));
        expect(reply.querySelector('.hyper-markdown-directional')).not.toBeNull();
        expect([...reply.querySelectorAll('ul, ol')].map(list => `${list.tagName}:${list.getAttribute('dir')}`))
          .toEqual(['UL:rtl', 'OL:rtl', 'UL:rtl', 'UL:ltr']);
        expect(reply.querySelectorAll('ol ul input[type="checkbox"]')).toHaveLength(2);
        expect(reply.querySelector('[dir="ltr"] pre')?.textContent).toContain('echo "שלום"');
      });
    }
  });

  it('indents directional lists with logical padding on their own start side', () => {
    const css = readFileSync('src/renderer/styles/HyperDirection.css', 'utf8');
    const listRules = [...css.matchAll(/([^{}]+)\{([^{}]+)\}/g)]
      .filter(([, selector]) => selector!.includes('.hyper-markdown-directional'))
      .map(([, , declarations]) => declarations)
      .join('\n');
    expect(listRules).toContain('padding-inline: 1.5em 0');
    expect(listRules).toContain('list-style-position: outside');
    expect(listRules).toContain('padding-inline-end: 1.5em');
    expect(listRules).toContain('margin-inline: 0 0.5em');
    expect(listRules).not.toMatch(/(?:^|[;\s])(?:left|right|[a-z-]+-(?:left|right)(?:-[a-z-]+)?):/m);
  });

  it('uses logical inline properties for chat positioning and markdown indentation', () => {
    const css = readFileSync('src/renderer/features/hyper-bots/HyperBot.css', 'utf8');
    const chatRules = [...css.matchAll(/([^{}]+)\{([^{}]+)\}/g)]
      .filter(([, selector]) => /\.(?:chat__header|chat__pill|hyper-markdown|bubble|md|sender-label|hb-mention-anchor|hb-mention-popover|hb-tool-step|hb-msg-editor|hb-msg-actions|hb-file-row|hyper-bot-model-options)(?![\w])/u.test(selector!))
      .map(([, , declarations]) => declarations)
      .join('\n');
    expect(chatRules).toContain('padding-inline: 22px 0');
    expect(chatRules).toContain('list-style-position: outside');
    expect(chatRules).toContain('inset-inline-end: 12px');
    expect(chatRules).toContain('border-end-start-radius: 6px');
    expect(chatRules).not.toMatch(/(?:^|[;\s])(?:left|right|[a-z-]+-(?:left|right)(?:-[a-z-]+)?):|text-align:\s*(?:left|right)\b/m);
  });
});
