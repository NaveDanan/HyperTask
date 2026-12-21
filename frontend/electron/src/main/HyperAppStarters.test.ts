import {expect,it} from 'vitest';
import {hyperParseAppCode} from '@shared/HyperAppCode';
import {HYPER_APP_KIT,HYPER_APP_KIT_HELPERS} from '@shared/HyperAppKitManifest';
import {hyperAppLint} from './HyperAppLint';
import {HYPER_APP_READING_COPY,hyperAppReadingShelf,hyperAppKitGallery} from '@shared/HyperAppStarters/HyperAppStarters';
it('keeps bilingual starters valid, empty by default and within the code budget',()=>{
  expect(Object.keys(HYPER_APP_READING_COPY.he)).toEqual(Object.keys(HYPER_APP_READING_COPY['en-US']));
  for(const locale of ['he','en-US'] as const)for(const create of [hyperAppReadingShelf,hyperAppKitGallery]){
    const app=create(locale);expect(hyperParseAppCode(JSON.stringify(app)).version).toBe(2);expect(hyperAppLint(app)).toEqual([]);
    expect(Buffer.byteLength(JSON.stringify(app))).toBeLessThan(14*1024);
  }
});
it('uses only manifest elements, attributes and helpers in the golden example',()=>{
  const app=hyperAppReadingShelf('en-US'),html=app.files['index.html'];
  for(const match of html.matchAll(/<(hyper-[\w-]+)\b([^>]*)>/g)){
    const entry=HYPER_APP_KIT.find(item=>item.tag===match[1]);expect(entry,match[1]).toBeDefined();
    for(const attr of match[2].matchAll(/([\w-]+)\s*=/g))if(!['id','class','data-spec','data-spec-state'].includes(attr[1]))expect(entry!.attrs,match[1]+'.'+attr[1]).toHaveProperty(attr[1]);
  }
  for(const match of app.files['app.js'].matchAll(/hyper\.([\w]+\.[\w]+)/g))expect(HYPER_APP_KIT_HELPERS).toContain(match[1]);
});
