import { expect, it, vi } from 'vitest';
vi.mock('electron', () => ({ BrowserWindow: vi.fn(), session: {} }));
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
