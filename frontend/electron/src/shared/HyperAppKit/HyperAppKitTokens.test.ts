import {expect,it} from 'vitest';
import {HYPER_APP_COLORS,HYPER_APP_LOOKS} from '../HyperAppKitManifest';
import {hyperAppContrast,hyperAppKitTokens} from './HyperAppKitTokens';
import {HYPER_APP_KIT_STRINGS} from './HyperAppKitStrings';
it('meets text, accent, border and data contrast floors across every look, mode and color',()=>{
  for(const mode of ['light','dark'] as const)for(const look of HYPER_APP_LOOKS)for(const color of HYPER_APP_COLORS){
    const {values:v}=hyperAppKitTokens({},mode,look,color);
    expect(hyperAppContrast(v['--hyper-text'],v['--hyper-surface'])).toBeGreaterThanOrEqual(7);
    for(const surface of ['surface','surface-2','surface-sunken'])expect(hyperAppContrast(v['--hyper-text-muted'],v['--hyper-'+surface])).toBeGreaterThanOrEqual(4.5);
    expect(hyperAppContrast(v['--hyper-accent-text'],v['--hyper-accent'])).toBeGreaterThanOrEqual(4.5);
    expect(hyperAppContrast(v['--hyper-accent'],v['--hyper-bg'])).toBeGreaterThanOrEqual(4.5);
    expect(hyperAppContrast(v['--hyper-text-subtle'],v['--hyper-surface-sunken'])).toBeGreaterThanOrEqual(4.5);
    for(const surface of ['surface','surface-2','surface-sunken','bg'])expect(hyperAppContrast(v['--hyper-border-strong'],v['--hyper-'+surface])).toBeGreaterThanOrEqual(3);
    for(const state of ['success','warning','danger','info'])expect(hyperAppContrast(v['--hyper-'+state],v['--hyper-surface'])).toBeGreaterThanOrEqual(4.5);
    for(let i=1;i<=6;i++)expect(hyperAppContrast(v['--hyper-series-'+i],v['--hyper-surface'])).toBeGreaterThanOrEqual(3);
    expect(Object.values(v).every(value=>/^#[\da-f]{6}$/.test(value))).toBe(true);
  }
});
it('falls back on failed host pairs and keeps the Hebrew/English string keys equal',()=>{
  const result=hyperAppKitTokens({'--hyper-text':'#ffffff','--hyper-surface':'#ffffff'});
  expect(result.fallbacks).toContain('text/surface');
  expect(Object.keys(HYPER_APP_KIT_STRINGS.he)).toEqual(Object.keys(HYPER_APP_KIT_STRINGS['en-US']));
});
