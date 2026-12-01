import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { HyperHubM3Fixture } from '@shared/HyperTaskHub.fixtures';
import { KeyValueStorage } from '@/startup/kv';
import { HyperHomeFocusBar } from './HyperHomeFocusBar';

describe('HyperHomeFocusBar', () => {
  it('renders summarized Do first title with original-text hover trigger when originated from triage and shows triage count', ({ onTestFinished }) => {
    const kvSpy = vi.spyOn(KeyValueStorage, 'get').mockReturnValue(null);
    onTestFinished(() => kvSpy.mockRestore());
    const firstRecommendedId = HyperHubM3Fixture.plan?.blocks[0]?.taskId;
    const rawHebrew = 'תוכל לתעדף אותם מבחינת החטיבה בבקשה?';
    const snapshot = {
      ...HyperHubM3Fixture,
      tasks: HyperHubM3Fixture.tasks.map(task =>
        task.id === firstRecommendedId
          ? {
              ...task,
              title: 'לתעדף אותם מבחינת החטיבה',
              reviewSpan: {
                evidenceId: task.sources[0].evidenceId,
                excerpt: rawHebrew,
                originalText: 'היי נווה,\n' + rawHebrew,
                subject: 'Re: חטיבה Q4',
                sender: 'dana@example.org',
                rule: 'Request addressed to you',
                confidence: 0.95,
                cohort: 'he' as const,
              },
            }
          : task,
      ),
    };
    const html = renderToStaticMarkup(<HyperHomeFocusBar snapshot={snapshot} />);
    expect(html).toContain('data-hyper-home-focus-bar');
    expect(html).toContain('לתעדף אותם מבחינת החטיבה');
    expect(html).not.toContain('תוכל לתעדף');
    expect(html).toContain('dir="auto"');
    expect(html).toContain('data-hyper-triage-origin-trigger');
    expect(html).toContain('to triage');
  });
});
