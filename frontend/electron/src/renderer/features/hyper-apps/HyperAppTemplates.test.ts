import { expect, it } from 'vitest';
import { HYPER_APP_LIMIT, parseHyperApp } from '@shared/HyperAppProgram';
import en from '@/i18n/areas/HyperApps.en-US.json';
import he from '@/i18n/areas/HyperApps.he.json';
import { hyperTemplates, hyperTemplateSource } from './HyperAppTemplates';
import { hyperReviseAppData } from './HyperAppShelf';

for (const catalog of [en, he]) {
  const translate = (key: string) => {
    const text = catalog.hyperApps[key.slice('hyperApps.'.length) as keyof typeof en.hyperApps];
    expect(typeof text, key).toBe('string');
    return text as string;
  };
  it.each(hyperTemplates)('parses and preserves $id widget state on revision', template => {
    const source = hyperTemplateSource(template, translate);
    expect(source.length).toBeLessThan(HYPER_APP_LIMIT);
    const app = parseHyperApp(source);
    expect(app.name).toBe(catalog.hyperApps[template.id]);
    const data = Object.fromEntries(app.widgets.filter(widget => !['HyperList', 'HyperLog'].includes(widget.name))
      .map(widget => [widget.name.slice(5).toLowerCase() + ':' + widget.id, { saved: true }]));
    expect(hyperReviseAppData(data, app, parseHyperApp(source.replace(app.name, 'New')))).toEqual(data);
    const id = app.widgets[0]!.id;
    expect(hyperReviseAppData(data, app, parseHyperApp(source.replace('[' + id + ',', '[replacement,').replace('\n' + id + ' =', '\nreplacement =')))).toBeUndefined();
  });
}
