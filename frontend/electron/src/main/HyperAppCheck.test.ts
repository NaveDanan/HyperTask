import { expect, it, vi } from 'vitest';
vi.mock('electron', () => ({ BrowserWindow: vi.fn(), session: {} }));
import { hyperAppAttachmentType } from '@shared/HyperAppFileTypes';
import { HyperAppCheckInput, hyperAppCheckVariants, hyperAppUploadAssets } from './HyperAppCheck';
it('checks the real pane, both themes, narrow width and first use with bounded dimensions', () => {
  const variants = hyperAppCheckVariants({ width: 688, height: 780 });
  expect(variants.map(v=>[v.id,v.width,v.theme,v.empty])).toEqual([
    ['pane-light',688,'light',false],['pane-dark',688,'dark',false],['narrow-light',390,'light',false],['pane-empty',688,'light',true],
  ]);
  expect(hyperAppCheckVariants({width:100,height:0})[0].width).toBe(360);
});
it('bounds ephemeral fixtures and validates exactly one smoke action per step', () => {
  expect(HyperAppCheckInput.parse({ fixtures:{ expenses:[{amount:12}] },steps:[{click:'#add'},{fill:'[name=amount]',value:'15'},{expectBridge:'storage.set'}] }).steps).toHaveLength(3);
  expect(HyperAppCheckInput.safeParse({fixtures:{large:'a'.repeat(256*1024)}}).success).toBe(false);
  expect(HyperAppCheckInput.safeParse({steps:[{click:'#add',expectText:'Added'}]}).success).toBe(false);
  expect(HyperAppCheckInput.parse({}).mode).toBe('interact');
  expect(HyperAppCheckInput.safeParse({steps:Array.from({length:13},()=>({click:'#add'}))}).success).toBe(false);
  expect(HyperAppCheckInput.safeParse({steps:Array.from({length:12},()=>({click:'#add'}))}).success).toBe(true);
});
it('uses the library ids for sent attachments rather than manufacturing check-only ids', () => {
  const id=crypto.randomUUID();
  expect(hyperAppUploadAssets([{name:'trip.jpg',data:new Uint8Array([1,2,3])}], [{id,name:'trip.jpg',type:'image/jpeg',size:3}])[0].id).toBe(id);
});
it('gives rehearsal uploads the type a browser would, as the running app sees them', () => {
  const data=new Uint8Array([1]);
  const types=hyperAppUploadAssets(['a.CSV','b.xlsx','c.docx','d.pdf','e.txt','f.png','g.constructor','h'].map(name=>({name,data}))).map(asset=>asset.type);
  expect(types).toEqual(['text/csv','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/pdf','text/plain','image/png','text/plain','text/plain']);
  // As live: SVG and XML are never given a type a frame would render.
  expect(hyperAppUploadAssets([{name:'logo.svg',data},{name:'a.xml',data}]).map(asset=>asset.type)).toEqual(['text/plain','text/plain']);
  expect(hyperAppUploadAssets([{name:'a.csv',data}])[0]!.dataUrl.startsWith('data:text/csv;base64,')).toBe(true);
  // The same table as live attachments.
  expect(types).toEqual(['a.CSV','b.xlsx','c.docx','d.pdf','e.txt','f.png','g.constructor','h'].map(name=>hyperAppAttachmentType(name)));
});
