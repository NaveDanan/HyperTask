import { expect, it } from 'vitest';
import { HYPER_THEATRE_MANIFEST, HYPER_THEATRE_MANIFEST_NAMES } from './HyperTheatreManifest';

it('lists exactly the hyper exports of section 8.2, each once with its signature', () => {
  expect(HYPER_THEATRE_MANIFEST.map(entry => entry.name)).toEqual([
    'Stage', 'Hero', 'Tabs', 'Card', 'Stack', 'Row', 'Grid', 'Opening',
    'Button', 'Input', 'Textarea', 'Select', 'Segmented', 'Switch', 'Checkbox', 'Slider', 'Dialog',
    'Stat', 'Badge', 'Progress', 'Ring', 'CountUp', 'Empty', 'Icon', 'Reveal', 'Chart', 'Canvas',
    'useCollection', 'useStored', 'useAttachments', 'useProjectTasks', 'useNow', 'toast', 'confirmAction', 'celebrate', 'play', 'saveFile', 'removeBackground', 'can',
    'format', 'today', 'locale', 'cn', 'motion', 'AnimatePresence',
  ]);
  expect(HYPER_THEATRE_MANIFEST_NAMES.size).toBe(HYPER_THEATRE_MANIFEST.length);
  for (const entry of HYPER_THEATRE_MANIFEST) expect(entry.signature.startsWith(entry.name), entry.name).toBe(true);
});
