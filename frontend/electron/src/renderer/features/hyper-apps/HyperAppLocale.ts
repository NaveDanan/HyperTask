import { createContext, useContext } from 'react';
import type { HyperAppProgram } from '@shared/HyperAppProgram';
import { Translator } from '@/i18n/translator';
import en from '@/i18n/areas/HyperApps.en-US.json';
import he from '@/i18n/areas/HyperApps.he.json';

export type HyperAppLocale = 'en-US' | 'he';
export const HyperAppLanguage = createContext<HyperAppLocale>('en-US');

export function hyperDetectAppLanguage(text: string, fallback: string): HyperAppLocale {
  const hebrew = text.match(/\p{Script=Hebrew}/gu)?.length ?? 0;
  const english = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
  if (!hebrew && !english) return fallback.startsWith('he') ? 'he' : 'en-US';
  // Hebrew labels often include longer Latin product names and acronyms.
  return hebrew && hebrew * 2 >= english ? 'he' : 'en-US';
}

function translations(locale: HyperAppLocale) {
  const translator = new Translator(locale === 'he' ? he : en, en, locale);
  return { tr: translator.tr.bind(translator), plural: translator.plural.bind(translator), locale };
}
const catalogs = { he: translations('he'), 'en-US': translations('en-US') };
export const hyperAppCatalog = (locale: HyperAppLocale) => catalogs[locale];
export const useAppTr = () => hyperAppCatalog(useContext(HyperAppLanguage));

// Translate only captions from the shipped vocabulary. Never rewrite user data, field IDs or a formula.
const localize = (from: typeof en.hyperApps, to: typeof he.hyperApps) => new Map(
  Object.entries(from).flatMap(([key, label]) => {
    const other = to[key as keyof typeof to];
    return typeof label === 'string' && typeof other === 'string' ? [[label, other] as const] : [];
  }),
);
const dictionaries = { he: localize(en.hyperApps, he.hyperApps), 'en-US': localize(he.hyperApps, en.hyperApps) };
export function hyperAppCaptions(program: HyperAppProgram, locale: HyperAppLocale): HyperAppProgram {
  const dictionary = dictionaries[locale];
  const translate = (label: string) => dictionary.get(label) ?? label;
  const props = { ...program.props };
  const widgets = program.widgets.map(widget => {
    const value = props[widget.id]!;
    const title = translate(value.title);
    props[widget.id] = {
      ...value, title,
      ...('addLabel' in value && { addLabel: translate(value.addLabel) }),
      ...('placeholder' in value && { placeholder: translate(value.placeholder) }),
      ...('unit' in value && { unit: translate(value.unit) }),
      ...('inputs' in value && { inputs: value.inputs.map(translate) }),
      ...('topics' in value && { topics: value.topics.map(translate) }),
    };
    // Report widgets use display labels, while the original log keys stay in props for matching saved rows.
    return { ...widget, title,
      ...(widget.topics && { topics: widget.topics.map(translate) }),
      ...(widget.items && { items: widget.items.map(translate) }),
      ...(widget.fields && { fields: widget.fields.map(field => {
        const split = field.lastIndexOf(':');
        return translate(field.slice(0, split)) + field.slice(split);
      }) }),
    };
  });
  return { ...program, name: translate(program.name), subtitle: translate(program.subtitle), widgets, props };
}
export const hyperAppLabel = (label: string, locale: HyperAppLocale) => dictionaries[locale].get(label) ?? label;
