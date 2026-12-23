import { expect, it } from 'vitest';
import { hyperAppServedMethods } from '../HyperAppCapabilities/HyperAppCapabilityIndex';
import { HYPER_THEATRE_CORE_MANIFEST, HYPER_THEATRE_MANIFEST, HYPER_THEATRE_MANIFEST_NAMES } from './HyperTheatreManifest';

it('lists exactly the runtime exports of section 8.2 in the core manifest', () => {
  expect(HYPER_THEATRE_CORE_MANIFEST.map(entry => entry.name)).toEqual([
    'Stage', 'Hero', 'Tabs', 'Card', 'Stack', 'Row', 'Grid', 'Opening',
    'Button', 'Input', 'Textarea', 'Select', 'Segmented', 'Switch', 'Checkbox', 'Slider', 'Dialog',
    'Stat', 'Badge', 'Progress', 'Ring', 'CountUp', 'Empty', 'Icon', 'Reveal', 'Chart', 'Canvas',
    'useCollection', 'useStored', 'useAttachments', 'useProjectTasks', 'useNow', 'toast', 'confirmAction', 'celebrate', 'play', 'can',
    'format', 'today', 'locale', 'cn', 'motion', 'AnimatePresence',
  ]);
});

it('adds the capability exports after the core list, each name once with its signature', () => {
  expect(HYPER_THEATRE_MANIFEST.slice(0, HYPER_THEATRE_CORE_MANIFEST.length)).toEqual(HYPER_THEATRE_CORE_MANIFEST);
  expect(HYPER_THEATRE_MANIFEST.map(entry => entry.name)).toEqual(expect.arrayContaining(['saveFile', 'removeBackground']));
  expect(HYPER_THEATRE_MANIFEST_NAMES.size).toBe(HYPER_THEATRE_MANIFEST.length);
  for (const entry of HYPER_THEATRE_MANIFEST) expect(entry.signature.startsWith(entry.name), entry.name).toBe(true);
  // removeBackground is exported but waits for the vision capability before the model hears of it.
  expect(HYPER_THEATRE_MANIFEST.find(entry => entry.name === 'removeBackground')?.hidden).toBe(!hyperAppServedMethods().includes('vision.cutout'));
});
