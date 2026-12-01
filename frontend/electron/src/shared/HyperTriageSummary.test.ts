import { describe, expect, it } from 'vitest';
import {
  hyperExtractOriginalMessageText,
  hyperNormalizeSummarizedTitle,
  hyperStripSubjectPrefixes,
  hyperSummarizeTriageTitle,
} from './HyperTriageSummary';

describe('HyperTriageSummary', () => {
  it('condenses raw Hebrew request sentences (including the division prioritization example) into concise actionable titles', () => {
    expect(hyperSummarizeTriageTitle({
      excerpt: 'תוכל לתעדף אותם מבחינת החטיבה בבקשה?',
      cohort: 'he',
      rule: 'Request addressed to you',
    })).toBe('לתעדף אותם מבחינת החטיבה');

    expect(hyperSummarizeTriageTitle({
      excerpt: 'היי נווה, תוכל בבקשה לתעדף את משימות החטיבה תודה רבה!',
      cohort: 'he',
      rule: 'Request addressed to you',
    })).toBe('לתעדף את משימות החטיבה');

    expect(hyperSummarizeTriageTitle({
      excerpt: 'היי נווה תוכל לבדוק את הדוח הרבעוני?',
      cohort: 'he',
      rule: 'Request addressed to you',
    })).toBe('לבדוק את הדוח הרבעוני');

    expect(hyperSummarizeTriageTitle({
      excerpt: 'יעל, נא לשלוח את קובץ ה-QA מחר.',
      aliases: ['Yael', 'יעל'],
      cohort: 'mixed',
      hasResolvedDate: true,
      rule: 'Request addressed to you',
    })).toBe('לשלוח את קובץ ה-QA');

    expect(hyperSummarizeTriageTitle({
      excerpt: 'אפשר שתשלח לי את המצגת המעודכנת בבקשה?',
      cohort: 'he',
      rule: 'Request addressed to you',
    })).toBe('לשלוח את המצגת המעודכנת');
  });

  it('normalizes Hebrew and English Sent promises into concise todo actions', () => {
    expect(hyperSummarizeTriageTitle({
      excerpt: 'אני אשלח לך את הסיכום מחר.',
      cohort: 'he',
      hasResolvedDate: true,
      rule: 'Promise in Sent',
    })).toBe('לשלוח לך את הסיכום');

    expect(hyperSummarizeTriageTitle({
      excerpt: 'אני אשלח לי את הדוח מחר.',
      cohort: 'he',
      hasResolvedDate: true,
      rule: 'Promise in Sent',
    })).toBe('לשלוח את הדוח');

    expect(hyperSummarizeTriageTitle({
      excerpt: "I'll send you the updated security report before Friday.",
      cohort: 'en',
      rule: 'Promise in Sent',
    })).toBe('Send you the updated security report before Friday');
  });

  it('strips greetings, polite wrappers, Re:/Fwd: prefixes, and trailing filler from English requests', () => {
    expect(hyperSummarizeTriageTitle({
      excerpt: 'Yael, please review ENG-317 tomorrow.',
      aliases: ['Yael', 'יעל'],
      cohort: 'en',
      hasResolvedDate: true,
      rule: 'Request addressed to you',
    })).toBe('Review ENG-317');

    expect(hyperSummarizeTriageTitle({
      excerpt: 'Re: Fwd: [External] Hi Nave, could you please send me the final slides when you get a chance? Thanks!',
      aliases: ['Nave'],
      cohort: 'en',
      rule: 'Request addressed to you',
    })).toBe('Send the final slides');

    expect(hyperSummarizeTriageTitle({
      excerpt: 'Hi Nave can you please review the deployment checklist?',
      cohort: 'en',
      rule: 'Request addressed to you',
    })).toBe('Review the deployment checklist');
  });

  it('formats unanswered direct questions cleanly in English and Hebrew', () => {
    expect(hyperSummarizeTriageTitle({
      excerpt: 'When is the release?',
      cohort: 'en',
      rule: 'Unanswered direct question',
    })).toBe('Answer: When is the release?');

    expect(hyperSummarizeTriageTitle({
      excerpt: 'מתי ההשקה?',
      cohort: 'he',
      rule: 'Unanswered direct question',
    })).toBe('לענות: מתי ההשקה?');
  });

  it('enriches vague pronoun-only actions using the cleaned subject', () => {
    expect(hyperSummarizeTriageTitle({
      excerpt: 'Please approve this.',
      subject: 'Re: Fwd: Q4 Hiring Plan',
      cohort: 'en',
      rule: 'Request addressed to you',
    })).toBe('Approve Q4 Hiring Plan');

    expect(hyperSummarizeTriageTitle({
      excerpt: 'נא לאשר את זה.',
      subject: 'השב: תקציב 2026',
      cohort: 'he',
      rule: 'Request addressed to you',
    })).toBe('לאשר: תקציב 2026');
  });

  it('truncates long run-on sentences at clause or word boundaries', () => {
    const summarized = hyperSummarizeTriageTitle({
      excerpt: 'Could you please review the quarterly infrastructure forecast, because we need to lock down the cloud reservations before the finance board meets next week?',
      maxLength: 60,
    });
    expect(summarized.length).toBeLessThanOrEqual(60);
    expect(summarized).toBe('Review the quarterly infrastructure forecast');
  });

  it('strips repeated subject prefixes and normalizes LLM output safely', () => {
    expect(hyperStripSubjectPrefixes('Re: Fwd: [External] השב: Launch readiness')).toBe('Launch readiness');
    expect(hyperNormalizeSummarizedTitle('"Task: Re: Finalize launch checklist.\n"')).toBe('Finalize launch checklist');
  });

  it('extracts original message text preserving leading UTF-16 prefix alignment', () => {
    const body = 'Line 1\r\nLine 2 with request';
    expect(hyperExtractOriginalMessageText(body)).toBe('Line 1\nLine 2 with request');
    const longBody = 'word '.repeat(600);
    const bounded = hyperExtractOriginalMessageText(longBody, 200);
    expect(bounded.endsWith('…')).toBe(true);
    expect(bounded.length).toBeLessThanOrEqual(201);
  });
});
