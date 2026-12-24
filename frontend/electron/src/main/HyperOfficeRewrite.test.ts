import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { HyperArtifactBridge } from './HyperArtifactBridge';
import { hyperFitOfficeComposition } from './HyperOfficeComposition';
import { hyperOfficeChangeSummary, hyperOfficeReplaceSummary, hyperOfficeRewriteSelection, hyperOfficeProtectedPrefix, hyperOfficeTechnicalTerms, hyperOfficeWritingBrief, hyperOfficeManagedArguments, hyperOfficeCandidateValue, hyperOfficeSourceVocabulary, hyperOfficeVocabularyTokens, hyperOfficeFrequentVocabulary, hyperOfficeRestorePrefix, hyperRewriteOffice, HyperOfficeModelError, type HyperOfficeBlock } from './HyperOfficeRewrite';
const blocks: HyperOfficeBlock[] = [
  {id:'word/document.xml#0:aaa',part:'word/document.xml',index:0,text:'Shared title',characters:12,body:true},
  {id:'word/document.xml#1:bbb',part:'word/document.xml',index:1,text:'A paragraph about Shared title.',characters:31,body:true},
  {id:'word/header1.xml#0:ccc',part:'word/header1.xml',index:0,text:'Shared title',characters:12,body:false},
];
describe('Office composition with a selected template', () => {
  const draft = JSON.stringify({ title: 'Revenue', blocks: [{ text: 'Sales were $9,132.00' }] });
  const signal = new AbortController().signal;
  const edits = [{ id: blocks[1].id, text: 'Sales were $9,132.00' }];
  it.each([
    { title: 'Revenue', blocks: [
      { type: 'table', header: ['Amount'], rows: [[9132]], header_fill: '#1F2937', header_color: '#123456', widths_in: [4] },
      { type: 'code', language: 'python3', text: 'sales' },
    ] },
    { title: 'Revenue', slides: [
      { layout: 'table', title: 'Revenue', background: '#0F172A',
        table: { header: ['Amount'], rows: [[9132]], header_color: '#123456', header_fill: '#1F2937' } },
      { layout: 'chart', chart: { categories: ['Revenue'], series: [{ name: 'Sales', values: [9132] }], number_format: '$#,##0.00' } },
    ] },
  ])('ignores style metadata and accepts formatted numeric cells for $title', async spec => {
    const complete = vi.fn().mockResolvedValueOnce({ edits }).mockResolvedValueOnce({ complete: true, issues: [] });
    const render = vi.fn().mockResolvedValue({ ok: true, issues: [] });
    await hyperFitOfficeComposition('Prepare my report', JSON.stringify(spec), blocks, [], complete, render, signal);
    expect(render).toHaveBeenCalledOnce();
    expect(complete).toHaveBeenCalledTimes(2);
  });
  it('rejects changed numeric cells, dates used as amounts, and dropped digits in visible hex codes', async () => {
    for (const [cell, text] of [[9132, '$9,123.00'], [2026, '2026-03-07'], ['ID #123456', 'No identifier']]) {
      const render = vi.fn();
      await expect(hyperFitOfficeComposition('Prepare my report', JSON.stringify({ rows: [[cell]] }), blocks, [],
        async () => ({ edits: [{ id: blocks[1].id, text }] }), render, signal)).rejects.toThrow('No file was saved');
      expect(render).not.toHaveBeenCalled();
    }
  });
  it('recovers malformed composition responses without retrying transport errors', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hyper-composition-'));
    try {
      const bridge = new HyperArtifactBridge();
      vi.spyOn(bridge, 'runArtifactCli').mockImplementation(async <T extends Record<string, unknown>>(args: readonly string[]) => {
        const data: Record<string, unknown> = args[1] === 'blocks'
          ? { source_sha256: 'source', render_backends: ['test'], blocks }
          : { ok: true, issues: [] };
        return { ok: true as const, data: data as T, stdout: '', stderr: '', exitCode: 0 };
      });
      const complete = vi.fn().mockResolvedValueOnce('Invalid response').mockResolvedValueOnce(JSON.stringify({ edits }))
        .mockResolvedValueOnce('{"complete":true,"issues":[]}').mockRejectedValueOnce(Error('Transport unavailable'));
      const run = () => hyperRewriteOffice({ bridge, source: 'original.docx', output: path.join(directory, 'copy.docx'),
        directory, format: 'docx', signal, context: { composition: draft, request: 'Prepare my report', model: 'test', complete } });
      await expect(run()).resolves.toMatchObject({ ok: true, model_calls: 3, changed_blocks: 1, unchanged_blocks: 2,
        changes: [{ id: blocks[1].id, before: 'A paragraph about Shared title.', after: 'Sales were $9,132.00' }] });
      await expect(run()).rejects.toThrow('Transport unavailable');
      expect(complete).toHaveBeenCalledTimes(4);
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });
  it('repairs missing facts, rejected content and overflow before accepting a rendered copy', async () => {
    const complete = vi.fn().mockResolvedValueOnce({ edits: [{ id: blocks[1].id, text: 'Sales were $9,132' }] })
      .mockResolvedValueOnce({ edits }).mockResolvedValueOnce({ complete: false, issues: ['Stale title'] })
      .mockResolvedValueOnce({ edits }).mockResolvedValueOnce({ complete: true, issues: [] })
      .mockResolvedValueOnce({ edits }).mockResolvedValueOnce({ complete: true, issues: [] });
    const render = vi.fn().mockResolvedValueOnce({ ok: false, issues: [{ type: 'text_fit' }] }).mockResolvedValueOnce({ ok: true, issues: [] });
    const result = await hyperFitOfficeComposition('Prepare my report', draft, blocks, [], complete, render, signal);
    expect(result).toMatchObject({ layout_corrections: 1, rejected_reviews: 1, validation: { ok: true } });
    expect(complete.mock.calls[1][1].feedback.missing).toEqual(['$9,132.00']);
    expect(render).toHaveBeenCalledTimes(2);
  });
  it('refuses to publish when the worker loses a composed amount, a required phrase, or targets the header', async () => {
    for (const change of [{ id: blocks[1].id, text: 'No amount' }, ...edits, { id: blocks[2].id, text: 'Team $9,132.00' }]) {
      const render = vi.fn();
      await expect(hyperFitOfficeComposition('Make a report', draft, blocks, ['Team'], async () => ({ edits: [change] }), render, signal))
        .rejects.toThrow('No file was saved');
      expect(render).not.toHaveBeenCalled();
    }
  });
});

describe('authoritative Office rewrite selections',()=>{
  it('uses exact paragraph targets and keeps headers and substring references outside the selection',()=>{
    const result=hyperOfficeRewriteSelection('Rewrite these paragraphs: '+JSON.stringify({'word/document.xml':['Shared title']}),blocks);
    expect(result.targets.map(b=>b.id)).toEqual([blocks[0].id]);
    expect(result.literal.size).toBe(0);
  });
  it('retains user-provided Hebrew and literal JSON keys without model transcription',()=>{
    const b={...blocks[0],text:'תת-כותרת'};
    const text='שלב ביצוע';
    const result=hyperOfficeRewriteSelection('Apply: '+JSON.stringify({'word/document.xml':{'תת-כותרת':text}}),[b]);
    expect(result.literal.get(b.id)).toBe(text);
  });
  it('applies a requested phrase to its source block without discarding its surrounding content',()=>{
    const result=hyperOfficeRewriteSelection('Apply: '+JSON.stringify({'word/document.xml':{'paragraph':'review'}}),blocks);
    expect(result.literal.get(blocks[1].id)).toBe('A review about Shared title.');
  });
  it('refuses a target absent from the source instead of silently publishing a partial document',()=>{
    expect(()=>hyperOfficeRewriteSelection(JSON.stringify({'word/document.xml':['Missing passage']}),blocks)).toThrow('absent');
  });
  it('indexes exact quoted titles for literal references',()=>{
    const result=hyperOfficeRewriteSelection('Set title to "Rafael CPD holder acceptance review". Rewrite: '+JSON.stringify({'word/document.xml':['Shared title']}),blocks);
    expect(result.quotes).toEqual([{id:'q0',text:'Rafael CPD holder acceptance review'}]);
  });
});


it('protects component labels without freezing a complete sentence or a bare technical value',()=>{
 expect(hyperOfficeProtectedPrefix('Handle – attaches to the chip cover for transport.')).toBe('Handle – ');
 expect(hyperOfficeProtectedPrefix('Tousimis catalog number should be engraved for identification – 8768-S.')).toBe('');
 expect(hyperOfficeProtectedPrefix('Identifier – 8768-S.')).toBe('');
});
it('binds a requested document title only to its title block, never every target paragraph',()=>{
 const selection=hyperOfficeRewriteSelection('Set the document title to "Acceptance review". Rewrite: '+JSON.stringify({'word/document.xml':['Shared title','A paragraph about Shared title.']}),blocks);
 expect([...selection.literal]).toEqual([[blocks[0].id,'Acceptance review']]);
});


it.each(['valid','non-json','invalid-break','invalid-script'])('preserves prose targets and source contracts with a %s reviewer',async review=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'hyper-rewrite-test-'));
 try {
  const bridge=new HyperArtifactBridge();
  const sourceBlocks=[{...blocks[0],id:'b1'},{...blocks[1],id:'b2'}];
  const plans:Array<{edits:Array<{id:string;text:string}>}>=[];
  vi.spyOn(bridge,'runArtifactCli').mockImplementation(async <T extends Record<string,unknown>>(args:readonly string[])=>{
   let data:Record<string,unknown>={ok:true};
   if(args[1]==='blocks')data={ok:true,source_sha256:'source',render_backends:['test'],blocks:sourceBlocks};
   if(args[1]==='apply-blocks')plans.push(JSON.parse(fs.readFileSync(args[args.indexOf('--plan')+1],'utf8')));
   if(args[1]==='check-layout')data={ok:true,issues:[]};
   return {ok:true as const,data:data as T,stdout:'',stderr:'',exitCode:0};
  });
  const complete=vi.fn().mockResolvedValueOnce(JSON.stringify({targets:['b1','b2'],literals:[{id:'b1',quote:'q0'},{id:'b2',quote:'q0'}]}))
   .mockResolvedValueOnce(JSON.stringify({targets:['b1','b2'],literals:[{id:'b1',quote:'q0'},{id:'b2',quote:'q0'}]}))
   .mockResolvedValueOnce(JSON.stringify({b2:['Each inspection records evidence.','Review evidence for acceptance.','Record inspection observations.']}))
   .mockResolvedValueOnce(review==='valid' ? JSON.stringify({b2:['Each inspection records evidence.','Review evidence for acceptance.','Record inspection observations.']}) : review==='non-json' ? 'Please provide the file.' : JSON.stringify({b2:[review==='invalid-script'?'معلومات جديدة لا تتبع اللغة المطلوبة':'New paragraph\nwith a forbidden break.']}));
  const result=await hyperRewriteOffice({bridge,source:'original.docx',output:path.join(directory,'result.docx'),directory,format:'docx',signal:new AbortController().signal,
   context:{request:'Set the document title to "Acceptance review". Rewrite the following paragraph to discuss inspection.',model:'test',complete}});
  expect(plans.at(-1)?.edits).toEqual([{id:'b1',text:'Acceptance review'},{id:'b2',text:'Review evidence for acceptance.'}]);
  expect(result).toMatchObject({changed_blocks:2,unchanged_blocks:0,summary:expect.stringMatching(/^Changed 2 of 2 text blocks\./)});
  expect(complete).toHaveBeenCalledTimes(4);
 } finally {fs.rmSync(directory,{recursive:true,force:true});}
});


it('protects Latin machine names and subscript chemical formulae inside Hebrew prose',()=>{
 expect(hyperOfficeTechnicalTerms('מכונת ה-DRIE לפי Top-Down משתמשת ב-He, N₂, SF₆, C₄F₈ ו-O₂.')).toEqual(['DRIE','Top-Down','He','N₂','SF₆','C₄F₈','O₂']);
});


it('gives the prose worker writing requirements without already handled file operations',()=>{
 expect(hyperOfficeWritingBrief('Create generated.docx from reference.docx in the bot folder. Rewrite the text as an acceptance review. Keep numbers and materials.')).toBe('Rewrite the text as an acceptance review. Keep numbers and materials.');
});


it('routes malformed Office replacement maps through managed rewriting while retaining source and destination',()=>{
 const args={format:'pptx',action:'replace',inputName:'reference.pptx',outputName:'generated.pptx',destination:'project',projectId:'project',replacements:'model-transcribed malformed JSON',parts:['ppt/slides/slide1.xml']};
 expect(hyperOfficeManagedArguments(args,'Rewrite the original presentation and retain its layout.')).toEqual({format:'pptx',action:'rewrite',inputName:'reference.pptx',outputName:'generated.pptx',destination:'project',projectId:'project'});
 expect(hyperOfficeManagedArguments(args,'Perform an unchecked low-level replacement.')).toBe(args);
 const metadata={...args,metadata:{author:'Requested author'}};
 expect(hyperOfficeManagedArguments(metadata,'Change the author.')).toBe(metadata);
 const pdf={...args,format:'pdf'};
 expect(hyperOfficeManagedArguments(pdf,'Change a PDF field.')).toBe(pdf);
 for (const replacements of [{},['PHONE NUMBER','04-5550123'],{'PHONE NUMBER':4}]) expect(hyperOfficeManagedArguments({...args,replacements},'Rewrite it.')).toMatchObject({action:'rewrite'});
});


it('keeps an exact replacement map as written: a rewrite would drop its values',()=>{
 const args={format:'docx',action:'replace',inputName:'letter.docx',outputName:'copy.docx',destination:'bot',replacements:{'PHONE NUMBER':'04-5550123','16, 20XX':'24 בדצמבר 2026'}};
 expect(hyperOfficeManagedArguments(args,'Rewrite the letter in Hebrew and keep its layout.')).toBe(args);
 expect(hyperOfficeManagedArguments({...args,format:'pptx'},'Rewrite the slides.')).toMatchObject({action:'replace',replacements:args.replacements});
});

it('reports which blocks a rewrite changed and how many kept their text',()=>{
 const source=[{id:'b1',part:'word/document.xml',index:0,text:'PHONE NUMBER',characters:12,body:true},{id:'b2',part:'word/document.xml',index:1,text:'Dear NAME,',characters:10,body:true},
  {id:'b3',part:'word/document.xml',index:2,text:'',characters:0,body:true},{id:'b4',part:'word/footer1.xml',index:0,text:'PHONE NUMBER',characters:12,body:false}];
 const summary=hyperOfficeChangeSummary(source,[{id:'b1',text:'NUMBER PHONE'},{id:'b2',text:'Dear NAME,'},{id:'b4',text:'NUMBER PHONE'}]);
 expect(summary).toEqual({summary:'Changed 2 of 3 text blocks. The other 1 keep their original text exactly. Describe only these changes to the owner.',changed_blocks:2,unchanged_blocks:1,
  changes:[{id:'b1',before:'PHONE NUMBER',after:'NUMBER PHONE'},{id:'b4',before:'PHONE NUMBER',after:'NUMBER PHONE'}]});
 expect(hyperOfficeReplaceSummary({'PHONE NUMBER':'04-5550123','Dear NAME,':'Dear Dana,'},{'PHONE NUMBER':2,'Dear NAME,':1})).toEqual({
  summary:'Replaced 2 requested texts exactly as given (3 places in the file). All other text is unchanged. Describe only these changes to the owner.',
  changes:[{before:'PHONE NUMBER',after:'04-5550123',count:2},{before:'Dear NAME,',after:'Dear Dana,',count:1}]});
 expect(hyperOfficeReplaceSummary({'16, 20XX':'16, 20XX','NAME':'Dana'},{'16, 20XX':1,'NAME':1})).toEqual({
  summary:'Replaced 1 requested text exactly as given (1 place in the file). 1 requested replacement was identical to the current text and changed nothing. All other text is unchanged. Describe only these changes to the owner.',
  changes:[{before:'NAME',after:'Dana',count:1}]});
});

it('recovers model JSON wrappers by exact block IDs without assigning another block prose',()=>{
 expect(hyperOfficeCandidateValue({blocks:[{id:'b1',selection:'Accepted draft'},{id:'b2',alternatives:['Different draft']}]},'b1')).toEqual(['Accepted draft']);
 expect(hyperOfficeCandidateValue({blocks:[{id:'b2',text:'Wrong block'}]},'b1')).toBeUndefined();
 expect(hyperOfficeCandidateValue({blocks:{b1:['One','Two']}},'b1')).toEqual(['One','Two']);
});


it('takes protected Hebrew technical terms only from the actual source',()=>{
 expect(hyperOfficeSourceVocabulary(['איכול','פרוסות','מסכה','מונח מומצא'],'בדיקת איכול בפרוסות בעלות מסכה')).toEqual(['איכול','פרוסות','מסכה']);
});


it('automatically retries prose that loses technical Hebrew source terms before applying any document edits',async()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'hyper-vocabulary-test-'));
 try {
  const bridge=new HyperArtifactBridge();
  const source='לפני סקירת התהליך יש לבצע בדיקת עובי בכל פרוסות הבדיקה ולבחון את שלמות המסכה לצורך תיעוד האיכות.';
  const wrong='תחילה נבצע בחינת פלטות תחת הקוד ונרשום את כל הממצאים הקשורים לבקרת התהליך.';
  const corrected='נאסוף מדידות עובי בכל פרוסות הבדיקה ונבחן את המסכה כדי לתעד ממצאים עקיבים לקראת סקירת האיכות.';
  const plans:Array<{edits:Array<{id:string;text:string}>}>=[];
  vi.spyOn(bridge,'runArtifactCli').mockImplementation(async <T extends Record<string,unknown>>(args:readonly string[])=>{
   let data:Record<string,unknown>={ok:true};
   if(args[1]==='blocks')data={ok:true,source_sha256:'source',render_backends:['test'],blocks:[{id:'b1',part:'word/document.xml',index:0,text:source,characters:source.length,body:true}]};
   if(args[1]==='apply-blocks')plans.push(JSON.parse(fs.readFileSync(args[args.indexOf('--plan')+1],'utf8')));
   if(args[1]==='check-layout')data={ok:true,issues:[]};
   return {ok:true as const,data:data as T,stdout:'',stderr:'',exitCode:0};
  });
  const complete=vi.fn().mockResolvedValueOnce(JSON.stringify({b1:['פרוסות','מסכה','עובי']}))
   .mockResolvedValueOnce(JSON.stringify({b1:[wrong]})).mockResolvedValueOnce(JSON.stringify({b1:[wrong]}))
   .mockResolvedValueOnce(JSON.stringify({b1:[corrected]})).mockResolvedValueOnce(JSON.stringify({b1:[corrected]}));
  await hyperRewriteOffice({bridge,source:'original.docx',output:path.join(directory,'result.docx'),directory,format:'docx',signal:new AbortController().signal,
   context:{request:'כתוב מחדש בעברית לצורך בקרת איכות: '+JSON.stringify({'word/document.xml':[source]}),model:'old-model',complete}});
  expect(plans).toHaveLength(1);
  expect(plans[0].edits).toEqual([{id:'b1',text:corrected}]);
  expect(complete).toHaveBeenCalledTimes(5);
  expect(complete.mock.calls[3][1]).toContain('פרוסות');
 } finally {fs.rmSync(directory,{recursive:true,force:true});}
});


it('filters non-Hebrew glossary entries before applying the term limit',()=>{
 expect(hyperOfficeSourceVocabulary(['RIE','FAB','790','Plasma','Therm','איכול יבש','פרוסות','מסכה'],'איכול יבש בפרוסות בעלות מסכה')).toEqual(['איכול יבש','פרוסות','מסכה']);
});


it('assigns exact IDs to Hebrew source vocabulary rather than having the model transcribe terms',()=>{
 expect(hyperOfficeVocabularyTokens('קצב האיכול בפרוסות SNST ובדיקת מסכה')).toEqual([{id:'v1',text:'קצב'},{id:'v2',text:'האיכול'},{id:'v3',text:'בפרוסות'},{id:'v4',text:'ובדיקת'},{id:'v5',text:'מסכה'}]);
});


it('retains repeated source terminology even when a small model omits it from a glossary',()=>{
 const corpus=['בדיקת פרוסות לפני איכול','מדידת עובי בפרוסות לפני סקירה','ניטור הפרוסות לפני עיבוד'].map((text,index)=>({id:'b'+index,part:'word/document.xml',index,text,characters:text.length,body:true}));
 expect(hyperOfficeFrequentVocabulary(corpus)).toContain('פרוסות');
 expect(hyperOfficeFrequentVocabulary(corpus)).not.toContain('לפני');
});


it('restores fixed labels once when a small model repeats them with different punctuation or spacing',()=>{
 expect(hyperOfficeRestorePrefix('Chip Holder - record inspection evidence.','Chip holder – ')).toBe('Chip holder – record inspection evidence.');
 expect(hyperOfficeRestorePrefix('זמני כל מחזור Dep/Boost/Main) - בדיקת תהליך.','זמני כל מחזורDep/Boost/Main)) - ')).toBe('זמני כל מחזורDep/Boost/Main)) - בדיקת תהליך.');
 expect(hyperOfficeRestorePrefix("Handle's inspection record.",'Handle – ')).toBe("Handle – Handle's inspection record.");
});


it('bounds concurrent independent draft batches and joins them before applying the source contract',async()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'hyper-batch-test-'));
 try {
  const bridge=new HyperArtifactBridge();
  const sourceBlocks=['Alpha','Beta','Gamma','Delta','Epsilon','Zeta','Eta','Theta','Iota','Kappa'].map((name,index)=>{
   const text=name+' inspection evidence records component acceptance and manufacturing observations.';
   return {id:'b'+(index+1),part:'word/document.xml',index,text,characters:text.length,body:true};
  });
  let active=0,maximum=0,applied=0;
  vi.spyOn(bridge,'runArtifactCli').mockImplementation(async <T extends Record<string,unknown>>(args:readonly string[])=>{
   let data:Record<string,unknown>={ok:true};
   if(args[1]==='blocks')data={ok:true,source_sha256:'source',render_backends:['test'],blocks:sourceBlocks};
   if(args[1]==='apply-blocks'){expect(active).toBe(0);applied++;}
   if(args[1]==='check-layout')data={ok:true,issues:[]};
   return {ok:true as const,data:data as T,stdout:'',stderr:'',exitCode:0};
  });
  const complete=vi.fn(async(_system:string,user:string)=>{
   active++;maximum=Math.max(maximum,active);
   await new Promise(resolve=>setTimeout(resolve,5));
   active--;
   const request=JSON.parse(user) as {blocks:Array<{id:string}>};
   return JSON.stringify(Object.fromEntries(request.blocks.map(block=>[block.id,['Each component review records traceable inspection evidence and a clear acceptance decision.']])));
  });
  await hyperRewriteOffice({bridge,source:'original.docx',output:path.join(directory,'result.docx'),directory,format:'docx',signal:new AbortController().signal,
   context:{request:'Rewrite: '+JSON.stringify({'word/document.xml':sourceBlocks.map(b=>b.text)}),model:'old-model',complete}});
  expect(maximum).toBe(3);expect(applied).toBe(1);expect(complete).toHaveBeenCalledTimes(6);
 } finally {fs.rmSync(directory,{recursive:true,force:true});}
});

// H2 in docs/HYPER_BOT_FAILURES.md: a copy that only another program could render is never published or reworded.
it('stops at once when the copy renders only in another program than the original',async()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'hyper-render-test-'));
 try {
  const bridge=new HyperArtifactBridge();
  const text='Inspection evidence records component acceptance and manufacturing observations.';
  const sourceBlocks=[{id:'b1',part:'ppt/slides/slide1.xml',index:0,text,characters:text.length,body:true}];
  let checks=0;
  vi.spyOn(bridge,'runArtifactCli').mockImplementation(async <T extends Record<string,unknown>>(args:readonly string[])=>{
   let data:Record<string,unknown>={ok:true};
   if(args[1]==='blocks')data={ok:true,source_sha256:'source',render_backends:['test'],blocks:sourceBlocks};
   if(args[1]==='check-layout'){checks++;data={ok:false,issues:[{type:'render',error:'The original rendered with microsoft-office but the copy only with libreoffice.'}]};}
   return {ok:true as const,data:data as T,stdout:'',stderr:'',exitCode:0};
  });
  const complete=vi.fn(async(_system:string,user:string)=>{
   const request=JSON.parse(user) as {blocks:Array<{id:string}>};
   return JSON.stringify(Object.fromEntries(request.blocks.map(block=>[block.id,['Each component review records traceable inspection evidence and a clear acceptance decision.']])));
  });
  await expect(hyperRewriteOffice({bridge,source:'original.pptx',output:path.join(directory,'result.pptx'),directory,format:'pptx',signal:new AbortController().signal,
   context:{request:'Rewrite: '+JSON.stringify({'ppt/slides/slide1.xml':[text]}),model:'old-model',complete}})).rejects.toThrow(/could not be opened like the original/);
  expect(checks).toBe(1);
 } finally {fs.rmSync(directory,{recursive:true,force:true});}
});
// Replays the slow free model failures in docs/HYPER_BOT_FAILURES.md: a model call that fails is not a writing correction.
describe('a model call that fails during a managed rewrite',()=>{
 const unreachable='The model endpoint did not finish its answer within 300 seconds.';
 const replies=[
  JSON.stringify({targets:['b1','b2'],literals:[{id:'b1',quote:'q0'}]}),
  JSON.stringify({targets:['b1','b2'],literals:[{id:'b1',quote:'q0'}]}),
  JSON.stringify({b2:['Each inspection records evidence.','Review evidence for acceptance.','Record inspection observations.']}),
  JSON.stringify({b2:['Each inspection records evidence.','Review evidence for acceptance.','Record inspection observations.']}),
 ];
 const run=async(sourceBlocks:HyperOfficeBlock[],request:string,complete:(system:string,user:string,signal:AbortSignal)=>Promise<string>)=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'hyper-rewrite-model-'));
  const applied:string[]=[];
  try {
   const bridge=new HyperArtifactBridge();
   vi.spyOn(bridge,'runArtifactCli').mockImplementation(async <T extends Record<string,unknown>>(args:readonly string[])=>{
    let data:Record<string,unknown>={ok:true};
    if(args[1]==='blocks')data={ok:true,source_sha256:'source',render_backends:['test'],blocks:sourceBlocks};
    if(args[1]==='apply-blocks')applied.push(args[1]);
    if(args[1]==='check-layout')data={ok:true,issues:[]};
    return {ok:true as const,data:data as T,stdout:'',stderr:'',exitCode:0};
   });
   const error=await hyperRewriteOffice({bridge,source:'original.docx',output:path.join(directory,'result.docx'),directory,format:'docx',signal:new AbortController().signal,
    context:{request,model:'test',complete}}).then(()=>null,e=>e);
   return {error,applied};
  } finally {fs.rmSync(directory,{recursive:true,force:true});}
 };
 it.each([['plan',1],['plan audit',2],['draft',3],['draft review',4]] as const)('stops at the first failure in the %s call and reports it as it was',async(_stage,failing)=>{
  const complete=vi.fn();
  replies.slice(0,failing-1).forEach(reply=>complete.mockResolvedValueOnce(reply));
  complete.mockRejectedValueOnce(new Error(unreachable));
  replies.slice(failing).forEach(reply=>complete.mockResolvedValueOnce(reply));
  const {error,applied}=await run([{...blocks[0],id:'b1'},{...blocks[1],id:'b2'}],'Set the document title to "Acceptance review". Rewrite the following paragraph to discuss inspection.',complete);
  expect(error).toBeInstanceOf(HyperOfficeModelError);
  expect(error.message).toBe(unreachable);
  expect(complete).toHaveBeenCalledTimes(failing);
  expect(applied).toEqual([]);
 });
 it('stops at the first failure while choosing Hebrew source terms',async()=>{
  const source='לפני סקירת התהליך יש לבצע בדיקת עובי בכל פרוסות הבדיקה ולבחון את שלמות המסכה לצורך תיעוד האיכות.';
  const complete=vi.fn<(system:string,user:string,signal:AbortSignal)=>Promise<string>>().mockRejectedValueOnce(new Error(unreachable));
  const {error}=await run([{id:'b1',part:'word/document.xml',index:0,text:source,characters:source.length,body:true}],'Rewrite: '+JSON.stringify({'word/document.xml':[source]}),complete);
  expect(error).toBeInstanceOf(HyperOfficeModelError);
  expect(complete).toHaveBeenCalledOnce();
 });
 it('reports a model failure in one parallel batch, never a writing failure from a batch beside it, and stops that batch too',async()=>{
  const texts=['Inspection records are kept for every shipment.','Each supplier sends a monthly quality summary.','Returned parts are checked within two days.','Audit findings are shared with the plant manager.','Training plans are reviewed every quarter.'];
  const sourceBlocks=texts.map((text,i)=>({id:'b'+(i+1),part:'word/document.xml',index:i,text,characters:text.length,body:true}));
  let cancelled=0;
  const complete=vi.fn<(system:string,user:string,signal:AbortSignal)=>Promise<string>>(async(_system,user,signal)=>{
   const ids=(JSON.parse(user) as {blocks:Array<{id:string}>}).blocks.map(b=>b.id);
   if(ids.includes('b5'))throw new Error(unreachable);
   await new Promise((resolve,reject)=>{
    const timer=setTimeout(resolve,1000);
    signal.addEventListener('abort',()=>{clearTimeout(timer);cancelled++;reject(signal.reason);},{once:true});
   });
   return JSON.stringify(Object.fromEntries(ids.map(id=>[id,['Too short.']])));
  });
  const {error,applied}=await run(sourceBlocks,'Rewrite: '+JSON.stringify({'word/document.xml':texts}),complete);
  expect(error).toBeInstanceOf(HyperOfficeModelError);
  expect(error.message).toBe(unreachable);
  // The call the other batch had started is cancelled, and it asks nothing more.
  expect(cancelled).toBe(1);
  expect(complete).toHaveBeenCalledTimes(2);
  expect(applied).toEqual([]);
 });
 it('still stops at once when the owner stops the run',async()=>{
  const stop=new AbortController();
  const complete=vi.fn().mockImplementation(async()=>{stop.abort();throw new Error('The operation was aborted');});
  const bridge=new HyperArtifactBridge();
  vi.spyOn(bridge,'runArtifactCli').mockResolvedValue({ok:true as const,data:{ok:true,source_sha256:'source',render_backends:['test'],blocks:[{...blocks[1],id:'b2'}]},stdout:'',stderr:'',exitCode:0});
  const error=await hyperRewriteOffice({bridge,source:'original.docx',output:'unused.docx',directory:os.tmpdir(),format:'docx',signal:stop.signal,
   context:{request:'Rewrite the paragraph.',model:'test',complete}}).then(()=>null,e=>e);
  expect(error).not.toBeInstanceOf(HyperOfficeModelError);
  expect(stop.signal.aborted).toBe(true);
  expect(complete).toHaveBeenCalledOnce();
 });
});
