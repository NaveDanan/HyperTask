import {Window} from 'happy-dom';
import {expect,it,vi} from 'vitest';
import {HYPER_APP_KIT,HYPER_APP_ICONS_KIT,HYPER_APP_FIELD_TYPES} from '../HyperAppKitManifest';
import {HYPER_APP_KIT_RUNTIME} from './generated/HyperAppKitRuntime';
import {HYPER_APP_KIT_ICON_DATA} from './generated/HyperAppKitIcons';
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
function setup(language:'he'|'en-US'){
  const page=new Window({url:'https://hyperkit.invalid',settings:{enableJavaScriptEvaluation:true}});
  (page as any).structuredClone=structuredClone;
  const values:Record<string,unknown>={},set=vi.fn(async(key:string,value:unknown)=>{values[key]=structuredClone(value);});
  const api={storage:{get:async(key:string)=>values[key]??null,set},context:async()=>({writable:false}),files:{pick:async()=>[],read:async()=>null},ui:{confirm:async()=>true},on:()=>()=>{}};
  const namespace=page.eval(HYPER_APP_KIT_RUNTIME+'\nHyperAppKit;');
  const kit=namespace.initialize(api,{kit:2,spec:{language},storage:{version:1,keys:{expenses:{kind:'collection',fields:{note:{type:'text',label:language==='he'?'תיאור':'Note',required:true},amount:{type:'currency',label:language==='he'?'סכום':'Amount',required:true},date:{type:'date',label:language==='he'?'תאריך':'Date'}}}}}});
  return {page,kit,values,set};
}
it('registers the exact manifest vocabulary from the injected IIFE and supplies all icon/field entries',async()=>{
  const {page}=setup('en-US');
  for(const item of HYPER_APP_KIT)expect(page.customElements.get(item.tag),item.tag).toBeDefined();
  for(const name of HYPER_APP_ICONS_KIT)expect(HYPER_APP_KIT_ICON_DATA[name as keyof typeof HYPER_APP_KIT_ICON_DATA]).toBeDefined();
  for(const field of Object.values(HYPER_APP_FIELD_TYPES))for(const property of ['control','cell','validate','synthesize'])expect(field).toHaveProperty(property);
  await page.happyDOM.close();
});
it('filters declared date ranges and clears a no-results filter using the same collection control',async()=>{
  const {page,values}=setup('he');
  try{
    values.expenses=[{id:'old',note:'Earlier',amount:12,date:'2026-11-01'},{id:'recent',note:'Recent',amount:18,date:'2026-12-21'}];
    const collection=page.document.createElement('hyper-collection') as any;collection.setAttribute('collection','expenses');collection.setAttribute('filters','date');page.document.body.append(collection);await tick();
    const from=collection.querySelector('[data-hyper-filter=date-from]');from.value='01/12/2026';from.dispatchEvent(new page.Event('input',{bubbles:true}));expect(collection.querySelectorAll('[data-hyper-record]')).toHaveLength(1);expect(collection.textContent).toContain('Recent');
    from.value='01/01/2027';from.dispatchEvent(new page.Event('input',{bubbles:true}));expect(collection.querySelectorAll('[data-hyper-record]')).toHaveLength(0);collection.querySelector('hyper-empty button').click();expect(collection.querySelectorAll('[data-hyper-record]')).toHaveLength(2);
  }finally{await page.happyDOM.close();}
});
it.each(['he','en-US'] as const)('renders localized inline validation and round-trips collection add/edit/delete/undo (%s)',async language=>{
  const {page,kit,values}=setup(language);
  try{
    const form=page.document.createElement('hyper-form') as any;form.fields=[{name:'amount',label:language==='he'?'סכום':'Amount',type:'currency',required:true}];form.value={amount:0};page.document.body.append(form);const submit=vi.fn();form.addEventListener('hyper-submit',submit);
    form.querySelector('[type=submit]').click();expect(submit).not.toHaveBeenCalled();expect(form.querySelector('[role=alert]').textContent).toContain(language==='he'?'לפחות':'at least');
    expect(form.querySelector('[name=amount]').getAttribute('aria-invalid')).toBe('true');form.remove();
    const dates=page.document.createElement('hyper-form') as any;dates.fields=[{name:'finished',label:'Date',type:'date',required:true}];dates.value={finished:'2026-12-21'};page.document.body.append(dates);expect(dates.querySelector('[name=finished]').value).toBe(language==='he'?'21/12/2026':'12/21/2026');
    const dateSubmit=vi.fn();dates.addEventListener('hyper-submit',dateSubmit);dates.querySelector('[type=submit]').click();expect(dateSubmit.mock.calls[0][0].detail.value.finished).toBe('2026-12-21');expect(dateSubmit.mock.calls[0][0].composed).toBe(true);dates.remove();
    const collection=page.document.createElement('hyper-collection') as any;collection.setAttribute('collection','expenses');page.document.body.append(collection);await tick();
    collection.querySelector('[data-hyper-action=add]').click();await tick();
    const note=collection.querySelector('[name=note]'),amount=collection.querySelector('[name=amount]');note.value='Lunch';amount.value='12';collection.querySelector('[type=submit]').click();await tick();await tick();
    expect((values.expenses as any[])[0]).toMatchObject({note:'Lunch',amount:12});
    collection.querySelector('[data-hyper-action=edit]').click();await tick();collection.querySelector('[name=amount]').value='15';collection.querySelector('[type=submit]').click();await tick();await tick();expect((values.expenses as any[])[0].amount).toBe(15);
    collection.querySelector('[data-hyper-action=delete]').click();await tick();await tick();expect(values.expenses).toEqual([]);
    (page.document.querySelector('.hyper-kit-toast button') as any).click();await tick();await tick();expect((values.expenses as any[])[0].note).toBe('Lunch');
    expect(kit.ui.isNextKey({key:language==='he'?'ArrowLeft':'ArrowRight'})).toBe(true);
  }finally{await page.happyDOM.close();}
});
