import type { HyperAppInfo, HyperWidget } from '@shared/HyperAppProgram';

export const hyperTemplates = [
  { id: 'meeting', icon: 'meeting', color: 'ocean' },
  { id: 'document', icon: 'doc', color: 'iris' },
  { id: 'writing', icon: 'pen', color: 'mint' },
  { id: 'priority', icon: 'grid', color: 'amber' },
  { id: 'weekly', icon: 'flag', color: 'berry' },
  { id: 'kickoff', icon: 'users', color: 'slate' },
] as const satisfies readonly (Pick<HyperAppInfo, 'icon' | 'color'> & { id: string })[];

export function hyperTemplateSource(template: typeof hyperTemplates[number], tr: (key: string) => string) {
  const t = (key: string) => tr('hyperApps.' + key);
  const { id, icon, color } = template;
  const lines = new Map<string, string>();
  function widget(key: string, name: HyperWidget, ...args: unknown[]) {
    lines.set(key, key + ' = ' + name + '(' + JSON.stringify([t(key), ...args]).slice(1, -1) + ')');
  }
  const checklist = (key: string, count: number) =>
    widget(key, 'HyperList', Array.from({ length: count }, (_, i) => t(key + i)), false);
  const actions = () => widget('actions', 'HyperActions');
  const risks = () => widget('risks', 'HyperRisks');
  const brief = (kind: string) => widget('brief', 'HyperBrief', kind);
  switch (id) {
    case 'meeting':
      widget('agenda', 'HyperAgenda', ['goals', 'decisions', 'nextSteps'].map(t));
      widget('decisions', 'HyperLog', [t('decision') + ':text', t('owner') + ':text', t('area') + ':category', t('date') + ':date'], t('addDecision'), '');
      actions();
      brief('minutes');
      break;
    case 'document':
      widget('review', 'HyperReview');
      checklist('publish', 6);
      actions();
      brief('review');
      break;
    case 'writing':
      widget('draft', 'HyperWriting');
      widget('sprint', 'HyperTimer', 25);
      checklist('sendList', 4);
      break;
    case 'priority':
      widget('matrix', 'HyperMatrix');
      widget('focusBlock', 'HyperTimer', 25);
      widget('parking', 'HyperNote', t('parkingHint'));
      break;
    case 'weekly':
      widget('streams', 'HyperStatus');
      risks();
      actions();
      brief('status');
      break;
    case 'kickoff':
      widget('raci', 'HyperRaci');
      checklist('kickList', 5);
      risks();
      brief('plan');
  }
  return 'root = HyperApp(' + JSON.stringify([t(id), icon, color, t(id + 'Hint')]).slice(1, -1)
    + ',[' + [...lines.keys()].join(',') + '])\n' + [...lines.values()].join('\n');
}
