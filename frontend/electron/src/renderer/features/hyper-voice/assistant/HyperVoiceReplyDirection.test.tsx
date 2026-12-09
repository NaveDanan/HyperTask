// @vitest-environment happy-dom
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { withHyperTestLocale } from '@/i18n/HyperLocaleTestHelpers';
import { HyperVoiceThread } from './HyperVoiceConversation';
import { HyperVoiceHud, type HyperVoiceHudProps } from './HyperVoiceHud';

const hebrewReply = [
  'עודכן ונשמר בקבצים שאליהם מפנים האינדקסים של **SOUL.md** ו־**MEMORY.md** — עכשיו גם לזיכרון יש סדר יום:',
  '',
  '- **סגנון:** יותר הומור ובדיחה בכל משפט — מוניטין למנהל מחלקת הפאנצ׳ים.',
  '- **שבוע העבודה שלך:** ראשון עד חמישי — שישי ושבת לא נכנסו לרשימת הנוכחות.',
].join('\n');

const englishReply = [
  'Saved to the files that **SOUL.md** and **MEMORY.md** point to:',
  '',
  '1. **Style:** more humor in every sentence.',
  '2. **Your work week:** Sunday to Thursday.',
].join('\n');

const noop = vi.fn();
// The finished card reads only these; the rest of the props drive the listening and confirming steps.
const doneHud = (reply: string): HyperVoiceHudProps => {
  const props: Partial<HyperVoiceHudProps> = {
    phase: 'done',
    errorMessage: null,
    missingLocalModel: false,
    plan: null,
    missingTools: [],
    peopleSlots: [],
    decidingIds: [],
    execution: {
      ownerText: 'What did you save?',
      roomId: 'dm-scout',
      runId: 'r1',
      messageId: 'm1',
      botId: 'scout',
      botName: 'Scout',
      dispatchedText: '@scout What did you save?',
      runStatus: 'done',
      pendingApprovals: [],
      decidedApprovals: [],
      botSettings: null,
      reply: { text: reply, botId: 'scout' },
      error: null,
    },
    conversation: null,
    onOpenInHyperBot: noop,
    onReRecord: noop,
    onCancel: noop,
  };
  return props as HyperVoiceHudProps;
};

function render(node: ReactElement) {
  const container = document.createElement('div');
  container.innerHTML = renderToStaticMarkup(node);
  return container;
}

const listDirections = (container: HTMLElement) => [...container.querySelectorAll('ul, ol')].map(list => list.getAttribute('dir'));

describe('voice reply list direction', () => {
  it('puts the markers of a Hebrew answer on the right and of an English answer on the left, in either interface language', async () => {
    for (const locale of ['he', 'en']) {
      await withHyperTestLocale(locale, () => {
        const hebrew = render(<HyperVoiceHud {...doneHud(hebrewReply)} />);
        expect(hebrew.querySelector('.hyper-markdown-directional')).not.toBeNull();
        expect(listDirections(hebrew)).toEqual(['rtl']);
        expect(hebrew.querySelector('[data-opposite-marker]')).toBeNull();
        // Plaintext items would read their direction from the leading bold label rather than from the list.
        expect(hebrew.innerHTML).not.toContain('unicode-bidi:plaintext');

        const english = render(<HyperVoiceHud {...doneHud(englishReply)} />);
        expect(listDirections(english)).toEqual(['ltr']);
      });
    }
  });

  it('gives the earlier answers of the conversation the same list direction', async () => {
    await withHyperTestLocale('he', () => {
      const thread = render(<HyperVoiceThread botName="Scout" exchanges={[
        { id: 'm1', ownerText: 'מה שמרת?', reply: hebrewReply, failed: false },
        { id: 'm2', ownerText: 'And in English?', reply: englishReply, failed: false },
      ]} />);
      // The thread's own list of exchanges carries no dir; only the answers' lists do.
      expect(listDirections(thread).filter(Boolean)).toEqual(['rtl', 'ltr']);
      expect(thread.querySelectorAll('.hyper-markdown-directional')).toHaveLength(2);
    });
  });
});
