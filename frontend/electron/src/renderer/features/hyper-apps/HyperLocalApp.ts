import { parseHyperApp, type HyperAppProgram, type HyperWidget } from '@shared/HyperAppProgram';
import { hyperAppCatalog, type HyperAppLocale } from './HyperAppLocale';
import { hyperTemplates, hyperTemplateSource } from './HyperAppTemplates';

export const hyperWidgetTitles = {
  HyperLog: 'records', HyperFiles: 'files', HyperList: 'checklist', HyperNote: 'notes',
  HyperCalc: 'calculator', HyperCounter: 'counter', HyperTimer: 'timer', HyperAgenda: 'agenda',
  HyperActions: 'actions', HyperBrief: 'brief', HyperReview: 'review', HyperWriting: 'draft',
  HyperMatrix: 'matrix', HyperStatus: 'streams', HyperRisks: 'risks', HyperRaci: 'raci',
  HyperProject: 'projectTasks',
} satisfies Record<HyperWidget, string>;

export const hyperLocalWidgets = (Object.keys(hyperWidgetTitles) as HyperWidget[]).filter(name => name !== 'HyperProject');

export function hyperWidgetLine(id: string, name: HyperWidget, args: unknown[]) {
  return id + ' = ' + name + '(' + JSON.stringify(args).slice(1, -1) + ')';
}

// All local editing and model generation goes through the same bounded literal parser.
export function hyperComposeApp(header: Pick<HyperAppProgram, 'name' | 'icon' | 'color' | 'subtitle'>, lines: string[]) {
  const ids = lines.map(line => line.split(' ')[0]);
  return parseHyperApp('root = HyperApp(' + JSON.stringify([header.name, header.icon, header.color, header.subtitle]).slice(1, -1)
    + ',[' + ids.join(',') + '])\n' + lines.join('\n'));
}

export function hyperConnectApp(current: HyperAppProgram, linked: boolean, locale: HyperAppLocale) {
  const project = current.widgets.find(widget => widget.name === 'HyperProject');
  if (linked === !!project) return current;
  const lines = current.source.split('\n').slice(1);
  if (linked) {
    // A full design still gets its project tools through the native app shell.
    if (lines.length === 8) return current;
    const id = nextId(current, 'project');
    lines.push(hyperWidgetLine(id, 'HyperProject', [hyperAppCatalog(locale).tr('hyperApps.projectTasks'), 'all']));
  } else {
    for (const widget of current.widgets) {
      if (widget.name === 'HyperProject') lines.splice(lines.findIndex(line => line.startsWith(widget.id + ' =')), 1);
    }
    if (!lines.length) lines.push(hyperWidgetLine('files', 'HyperFiles', [hyperAppCatalog(locale).tr('hyperApps.files')]));
  }
  return hyperComposeApp(current, lines);
}

function nextId(current: HyperAppProgram, base: string) {
  let id = base;
  for (let i = 2; current.widgets.some(widget => widget.id === id); i++) id = base + i;
  return id;
}

function tracker(request: string, daily: boolean, locale: HyperAppLocale) {
  const unit = (key: string) => hyperAppCatalog(locale).tr('hyperApps.' + key + 'Unit');
  const hydration = /water|hydrat|שתיי?ה|מים/i.test(request);
  const walking = /\bsteps?\b|צעדים/i.test(request);
  const goal = /(?:goal(?: of)?|target|יעד(?: של)?)\s*(\d+)/i.exec(request)?.[1];
  const explicitStep = /(?:increments? of|step size|בכל פעם|בקפיצות של)\s*(\d+)/i.exec(request)?.[1];
  if (hydration) {
    const step = explicitStep ?? /(\d+)\s*(?:ml|מ[״"]?ל)?\s*(?:steps?|increments?|בכל פעם)/i.exec(request)?.[1];
    const amounts = request.replace(/(?:increments? of|step size|בכל פעם|בקפיצות של)\s*\d+\s*(?:ml|מ[״"]?ל)?|\d+\s*(?:ml|מ[״"]?ל)?\s*(?:steps?|increments?|בכל פעם)/gi, '');
    const ml = Number(/(\d+)\s*(?:ml|מ[״"]?ל)/i.exec(amounts)?.[1]);
    const litres = Number(/(\d+(?:\.\d+)?)\s*(?:l\b|lit(?:er|re)|ליטר)/i.exec(request)?.[1]);
    const glasses = Number(/(\d+)\s*(?:cups?|glasses|כוסות)/i.exec(request)?.[1]);
    if (glasses) return [glasses, Number(step) || 1, unit('cups'), true];
    return [litres * 1000 || Number(goal) || ml || 2000, Number(step) || 250, unit('water'), true];
  }
  if (walking) return [Number(/(\d+)\s*(?:steps|צעדים)/i.exec(request)?.[1] ?? goal) || 10000,
    Number(explicitStep) || 100, unit('steps'), true];
  return [Number(goal) || 10, Number(explicitStep) || 1, '', daily];
}

export function hyperAddWidget(current: HyperAppProgram | undefined, widget: HyperWidget, locale: HyperAppLocale,
  request = '', linked = false) {
  const t = (key: string) => hyperAppCatalog(locale).tr('hyperApps.' + key);
  const fields = (name: string, type: string) => t(name) + ':' + type;
  const title = t(hyperWidgetTitles[widget]);
  const daily = /daily|every day|יומי|כל יום/i.test(request);
  const extras: Partial<Record<HyperWidget, unknown[]>> = {
    HyperList: [[], daily],
    HyperNote: [t('noteHint')],
    HyperCounter: tracker(request, daily, locale),
    HyperTimer: [Math.min(1440, Number(/(\d+)\s*(?:-?min|דק)/i.exec(request)?.[1]) || 25)],
    HyperLog: [[fields('item', 'text'), fields('amount', 'number'), fields('group', 'category'), fields('date', 'date')], t('addRecord'), ''],
    HyperCalc: [[t('quantity'), t('price')], 'a*b', ''],
    HyperAgenda: [['goals', 'decisions', 'nextSteps'].map(t)],
    HyperBrief: ['plan'], HyperProject: ['all'],
  };
  const lines = current?.source.split('\n').slice(1) ?? [];
  const id = widget.slice(5).toLowerCase();
  const header = current ?? { name: title, icon: 'grid' as const, color: 'ocean' as const, subtitle: '' };
  if (widget === 'HyperFiles' && current?.widgets.some(item => item.name === widget)) return current;
  lines.push(hyperWidgetLine(current ? nextId(current, id) : id, widget, [title, ...extras[widget] ?? []]));
  const app = hyperComposeApp(header, lines);
  return linked ? hyperConnectApp(app, true, locale) : app;
}

const designs = [
  ['meeting', /\bmeeting|agenda|פגיש|ישיב|סדר יום/i],
  ['document', /document review|approvals|אישור מסמ|סקירת מסמ/i],
  ['writing', /writing|readability|draft|כתיבה|טיוטה/i],
  ['priority', /priorit|eisenhower|תעדוף|עדיפות/i],
  ['weekly', /weekly|שבועי/i],
  ['kickoff', /raci|kickoff|התנעה/i],
] as const;

const features: [HyperWidget, RegExp][] = [
  ['HyperFiles', /upload|attach|photo|picture|gallery|image|file|העלא|להעלות|קבצים|קובץ|תמונ|גלריה/i],
  ['HyperLog', /expense|budget|inventory|spending|\blog\b|track|מלאי|מעקב|הוצאות|תקציב|יומן/i],
  ['HyperTimer', /timer|countdown|pomodoro|focus|טיימר|ספירה לאחור|פומודורו/i],
  ['HyperCounter', /counter|count\b|habit|hydrat|water|\bsteps\b|מונה|הרגל|שתיי?ה|צעדים|(?:^|\s)מים(?:\s|$)/i],
  ['HyperCalc', /calculat|מחשבון|חישוב/i],
  ['HyperList', /checklist|routine|to.do|רשימ|שגרה/i],
  ['HyperActions', /tasks?|action item|משימ/i],
  ['HyperRisks', /risk|סיכו[ןנ]/i],
  ['HyperNote', /note|memo|פתק|הערות/i],
  ['HyperBrief', /word|report|דוח|דו״ח/i],
];

// A deterministic starter for disconnected machines. Do not invent data or pretend
// a free-form request was fulfilled by a model. The owner can edit each component.
export function hyperLocalApp(request: string, locale: HyperAppLocale, linked: boolean, previous?: HyperAppProgram) {
  let app = previous;
  const design = designs.find(([, pattern]) => pattern.test(request));
  if (!app && design) {
    const template = hyperTemplates.find(item => item.id === design[0])!;
    app = parseHyperApp(hyperTemplateSource(template, hyperAppCatalog(locale).tr));
  }
  for (const [widget, pattern] of features) {
    if (!pattern.test(request) || app?.widgets.some(item => item.name === widget)) continue;
    if (widget === 'HyperLog' && features.some(([name, pattern]) => name === 'HyperCounter' && pattern.test(request)) &&
      !/expense|budget|inventory|\blog\b|מלאי|הוצאות|תקציב|יומן/i.test(request)) continue;
    if ((app?.widgets.length ?? 0) >= (linked && !app?.widgets.some(item => item.name === 'HyperProject') ? 7 : 8)) break;
    app = hyperAddWidget(app, widget, locale, request);
  }
  if (!app) app = hyperAddWidget(undefined, linked ? 'HyperProject' : 'HyperLog', locale);
  const minutes = Number(/(\d+)\s*(?:-?min|דק)/i.exec(request)?.[1]);
  if (previous && minutes > 0 && minutes <= 1440 && app.widgets.filter(item => item.name === 'HyperTimer').length === 1) {
    const timer = app.widgets.find(item => item.name === 'HyperTimer')!;
    app = hyperComposeApp(app, app.source.split('\n').slice(1).map(line =>
      line.startsWith(timer.id + ' =') ? hyperWidgetLine(timer.id, timer.name, [timer.title, minutes]) : line));
  }
  if (!previous && !design) {
    const brief = request.replace(/^(?:build|create|make|design|צור|בנה|תבנה|תכין)\s+(?:me\s+|לי\s+)?(?:an?\s+)?/i, '')
      .replace(/^(?:app for|אפליקציה ל|יישום ל)\s*/i, '').trim().replace(/\s+/g, ' ');
    const title = brief.length > 36 ? brief.split(/\s+(?:with|and|for|כולל|עם|עבור)\s+/i)[0]! : brief;
    const split = title.length > 36 ? title.lastIndexOf(' ', 36) : title.length;
    const name = title.slice(0, split > 0 ? split : 36).trim().toWellFormed();
    app = hyperComposeApp({ ...app, name: name || app.name }, app.source.split('\n').slice(1));
  }
  return hyperConnectApp(app, linked, locale);
}
