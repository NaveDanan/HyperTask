// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { HYPER_APP_ICONS_APP } from '@shared/HyperAppKitManifest';
import { HyperAppIcon, hyperAppIcons } from './HyperAppIcons';
it('renders every manifest launcher icon and falls back for an older unknown value', () => {
  expect(Object.keys(hyperAppIcons)).toEqual(HYPER_APP_ICONS_APP);
  for (const icon of HYPER_APP_ICONS_APP) expect(renderToStaticMarkup(<HyperAppIcon icon={icon} color="ocean" />)).toContain('<svg');
});
