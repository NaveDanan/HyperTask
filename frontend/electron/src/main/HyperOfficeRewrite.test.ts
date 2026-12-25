import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { HyperArtifactBridge } from './HyperArtifactBridge';
import { hyperFitOfficeComposition } from './HyperOfficeComposition';
import { hyperOfficeChangeSummary, hyperOfficeReplaceSummary, hyperOfficeRewriteSelection, hyperOfficeProtectedPrefix, hyperOfficeTechnicalTerms, hyperOfficeWritingBrief, hyperOfficeManagedArguments, hyperOfficeCandidateValue, hyperOfficeSourceVocabulary, hyperOfficeVocabularyTokens, hyperOfficeFrequentVocabulary, hyperOfficeRestorePrefix, hyperRewriteOffice, HyperOfficeModelError, hyperOfficeDraftErrors, hyperOfficePlaceholders, type HyperOfficeBlock } from './HyperOfficeRewrite';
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
  // N2: the request holds every owner message of the task, so a target list from an earlier message is followed by later ones.
  it('reads a target list from an earlier owner message and keeps the later messages as the request',()=>{
    const plan='Use this list:\n```json\n'+JSON.stringify({'word/document.xml':{'paragraph':'review'}})+'\n```';
    const fenced=hyperOfficeRewriteSelection(plan,blocks);
    expect(fenced.prefix).toBe('Use this list:\n```json\n');
    const result=hyperOfficeRewriteSelection(plan+'\n\nKeep "Shared title" as it is. Go ahead.',blocks);
    expect(result.structured).toBe(true);
    expect(result.literal.get(blocks[1].id)).toBe('A review about Shared title.');
    expect(result.prefix).toBe('Use this list:\n```json\n\n\nKeep "Shared title" as it is. Go ahead.');
    expect(result.quotes).toEqual([{id:'q0',text:'Shared title'}]);
  });
  it('uses the newest target list when a later message corrects an earlier one, and keeps neither list as prose',()=>{
    const wrong=JSON.stringify({'word/document.xml':['Missing passage']}), right=JSON.stringify({'word/document.xml':{'paragraph':'review'}});
    const result=hyperOfficeRewriteSelection(`Use ${wrong}\n\nSorry, use ${right}\n\nGo ahead.`,blocks);
    expect(result.literal.get(blocks[1].id)).toBe('A review about Shared title.');
    expect(result.prefix).toBe('Use \n\nSorry, use \n\nGo ahead.');
  });
  it('does not let an instruction written before a target list undo the values the list gives',()=>{
    const plan=JSON.stringify({'word/document.xml':{'Shared title':'Final title'}});
    const result=hyperOfficeRewriteSelection(`Replace "Shared title" with "First title" and set the title to "First title"\n\nUse ${plan}`,blocks);
    expect(result.literal.get(blocks[0].id)).toBe('Final title');
    expect(result.requiredQuotes).toEqual([]);
    // An earlier pair on other text of the same line still applies, next to the list's value.
    const other=JSON.stringify({'word/document.xml':{'about Shared title':'about the report'}});
    const both=hyperOfficeRewriteSelection(`Replace "paragraph" with "review"\n\nUse ${other}`,blocks);
    expect(both.literal.get(blocks[1].id)).toBe('A review about the report.');
  });
  it('still requires what an earlier message asked about other text than the list sets',()=>{
    const list=JSON.stringify({'word/document.xml':{'Shared title':'Final title'}});
    const priced=hyperOfficeRewriteSelection(`המחיר יהיה "200"\n\nUse ${list}`,blocks);
    expect(priced.requiredQuotes).toEqual(['q0']);
    // The same form naming the text the list sets is superseded by it.
    const replaced=hyperOfficeRewriteSelection(`החלף "Shared title" ב-"First title"\n\nUse ${list}`,blocks);
    expect(replaced.literal.get(blocks[0].id)).toBe('Final title');
    expect(replaced.requiredQuotes).toEqual([]);
  });
  it('lets an instruction written after a target list correct it, also when the list opens the request',()=>{
    const plan=JSON.stringify({'word/document.xml':{'Shared title':'Listed title'}});
    for (const request of [`Replace "Shared title" with "First title"\n\nUse ${plan}\n\nNo, replace "Shared title" with "Newest title"`,
      `${plan}\n\nNo, replace "Shared title" with "Newest title"`]) {
      expect(hyperOfficeRewriteSelection(request,blocks).literal.get(blocks[0].id)).toBe('Newest title');
    }
  });
  it('keeps a later message\'s code fence when the target list had none',()=>{
    const result=hyperOfficeRewriteSelection('Use '+JSON.stringify({'word/document.xml':['Shared title']})+'\n```\nnote\n```',blocks);
    expect(result.prefix).toBe('Use \n```\nnote\n```');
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

// Replays K3 and N3 in docs/HYPER_BOT_FAILURES.md: placeholder rules refused the owner's own names, dates and numbers.
describe('a rewrite that fills placeholders with the owner\'s values',()=>{
 const letter=['RECIPIENT FIRST AND LAST NAME','Town, 16, 20XX','PHONE NUMBER','PHONE NUMBER','The PVC pipe is rated to 250 kPa at the inlet.'];
 const sourceBlocks=letter.map((text,i)=>({id:'b'+(i+1),part:'word/document.xml',index:i,text,characters:text.length,body:true}));
 const run=async(request:string,complete:(system:string,user:string,signal:AbortSignal)=>Promise<string>,source:HyperOfficeBlock[]=sourceBlocks)=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'hyper-rewrite-values-'));
  const plans:Array<{edits:Array<{id:string;text:string}>}>=[];
  try {
   const bridge=new HyperArtifactBridge();
   vi.spyOn(bridge,'runArtifactCli').mockImplementation(async <T extends Record<string,unknown>>(args:readonly string[])=>{
    let data:Record<string,unknown>={ok:true};
    if(args[1]==='blocks')data={ok:true,source_sha256:'source',render_backends:['test'],blocks:source};
    if(args[1]==='apply-blocks')plans.push(JSON.parse(fs.readFileSync(args[args.indexOf('--plan')+1],'utf8')));
    if(args[1]==='check-layout')data={ok:true,issues:[]};
    return {ok:true as const,data:data as T,stdout:'',stderr:'',exitCode:0};
   });
   const error=await hyperRewriteOffice({bridge,source:'original.docx',output:path.join(directory,'result.docx'),directory,format:'docx',signal:new AbortController().signal,
    context:{request,model:'test',complete}}).then(()=>null,e=>e);
   return {error,plans};
  } finally {fs.rmSync(directory,{recursive:true,force:true});}
 };
 const request='Make the letter for Erin Watts, dated December 24, 2026. Her phone is 617-555-0115 and mine at the bottom is 512-555-0111.';
 it('takes values the planner copied letter for letter from the request, two identical placeholders included, with no drafting call',async()=>{
  const plan=JSON.stringify({targets:['b1','b2','b3','b4'],literals:[{id:'b1',value:'Erin Watts'},{id:'b2',value:'December 24, 2026'},{id:'b3',value:'617-555-0115'},{id:'b4',value:'512-555-0111'}]});
  const complete=vi.fn<(system:string,user:string,signal:AbortSignal)=>Promise<string>>().mockResolvedValueOnce(plan).mockResolvedValueOnce(plan);
  const {error,plans}=await run(request,complete);
  expect(error).toBeNull();
  expect(plans.at(-1)?.edits).toEqual([{id:'b1',text:'Erin Watts'},{id:'b2',text:'Town, December 24, 2026'},{id:'b3',text:'617-555-0115'},{id:'b4',text:'512-555-0111'}]);
  expect(complete).toHaveBeenCalledTimes(2);
 });
 it('ignores a planner value the owner never wrote and fills that blank with one id-to-value call, never the writer',async()=>{
  const plan=JSON.stringify({targets:['b1'],literals:[{id:'b1',value:'Erin Walsh'}]});
  const complete=vi.fn<(system:string,user:string,signal:AbortSignal)=>Promise<string>>().mockResolvedValueOnce(plan).mockResolvedValueOnce(plan)
   .mockResolvedValue(JSON.stringify({b1:['Erin Watts']}));
  const {error,plans}=await run(request,complete);
  expect(error).toBeNull();
  expect(plans.at(-1)?.edits[0]).toEqual({id:'b1',text:'Erin Watts'});
  expect(complete.mock.calls[2][0]).toContain('Fill the blanks');
  expect(JSON.parse(complete.mock.calls[2][1]).lines.map((line:{id:string})=>line.id)).toEqual(['b1','b2','b3','b4']);
 });
 it('fills a name and a whole date line from the owner\'s words, and names a reordered or missing value in one correction',async()=>{
  const plan=JSON.stringify({targets:['b1','b2','b3'],literals:[]});
  const complete=vi.fn<(system:string,user:string,signal:AbortSignal)=>Promise<string>>().mockResolvedValueOnce(plan).mockResolvedValueOnce(plan)
   .mockResolvedValueOnce(JSON.stringify({b1:['Erin Watts'],b2:['December 24, 2026'],b3:['NUMBER PHONE'],b4:null}))
   .mockResolvedValueOnce(JSON.stringify({b3:['617-555-0115'],b4:['512-555-0111']}));
  const {error,plans}=await run(request,complete);
  expect(error).toBeNull();
  expect(plans.at(-1)?.edits).toEqual([{id:'b1',text:'Erin Watts'},{id:'b2',text:'Town, December 24, 2026'},{id:'b3',text:'617-555-0115'},{id:'b4',text:'512-555-0111'}]);
  const correction=JSON.parse(complete.mock.calls[3][1]).correction;
  expect(correction.map((line:{id:string})=>line.id)).toEqual(['b3','b4']);
  expect(JSON.stringify(correction)).toContain('NUMBER PHONE');
  expect(complete).toHaveBeenCalledTimes(4);
 });
 it('still requires real technical terms when the owner gave nothing to replace them',async()=>{
  const plan=JSON.stringify({targets:['b5'],literals:[]});
  const loose='This pipe is rated for pressure at its inlet side.';
  const kept='This PVC pipe handles 250 kPa at its inlet side.';
  const complete=vi.fn<(system:string,user:string,signal:AbortSignal)=>Promise<string>>().mockResolvedValueOnce(plan).mockResolvedValueOnce(plan)
   .mockResolvedValueOnce(JSON.stringify({b5:[loose]})).mockResolvedValueOnce(JSON.stringify({b5:[loose]}))
   .mockResolvedValue(JSON.stringify({b5:[kept]}));
  const {error,plans}=await run('Rewrite the pipe paragraph more plainly. The letter is for Erin Watts.',complete);
  expect(error).toBeNull();
  expect(plans.at(-1)?.edits).toEqual([{id:'b5',text:kept}]);
  const feedback=JSON.stringify(JSON.parse(complete.mock.calls[4][1]).feedback);
  expect(feedback).toContain('PVC');expect(feedback).toContain('250');
 });
 it('lets an owner number replace a source number while the material name stays required',()=>{
  const block=sourceBlocks[4];
  const ask='Change the rating to 300 kPa.';
  expect(hyperOfficeDraftErrors(block,'This PVC pipe now handles 300 kPa at its inlet.',ask)).toEqual([]);
  expect(hyperOfficeDraftErrors(block,'This pipe now handles 300 kPa at its inlet side.',ask).join(' ')).toContain('PVC');
  expect(hyperOfficeDraftErrors(block,'This pipe now handles 300 kPa at its inlet side.',ask).join(' ')).not.toContain('250');
 });
 it('binds a Hebrew quoted pair written with ב and no hyphen, and names a quoted text the plan left out',async()=>{
  const hebrew=['לכבוד דנה כהן','שלום רב, אנו מודים על ביקורך במפעל שלנו בחודש שעבר.'].map((text,i)=>({id:'h'+(i+1),part:'word/document.xml',index:i,text,characters:text.length,body:true}));
  const wrong=JSON.stringify({targets:['h2'],literals:[]});
  const right=JSON.stringify({targets:['h1'],literals:[]});
  const complete=vi.fn<(system:string,user:string,signal:AbortSignal)=>Promise<string>>().mockResolvedValueOnce(wrong).mockResolvedValueOnce(wrong)
   .mockResolvedValueOnce(right).mockResolvedValueOnce(right);
  const {error,plans}=await run('החלף בכל המופעים את "דנה כהן" ב"רות לוי". אל תשנה שום טקסט אחר.',complete,hebrew);
  expect(error).toBeNull();
  expect(plans.at(-1)?.edits).toEqual([{id:'h1',text:'לכבוד רות לוי'}]);
  expect(complete).toHaveBeenCalledTimes(4);
  expect(JSON.parse(complete.mock.calls[2][1]).correction).toContain('דנה כהן');
 });
 it('compares whole numbers and keeps identifiers and formulas apart from plain numbers',()=>{
  const pipe=sourceBlocks[4];
  // "paragraph 3" is not a new number for a draft that invents 350.
  expect(hyperOfficeDraftErrors(pipe,'This PVC pipe handles 350 kPa at its inlet.','Rewrite paragraph 3 more plainly.').join(' ')).toContain('250');
  expect(hyperOfficeDraftErrors(pipe,'This PVC pipe now handles 25 kPa at its inlet.','Change the rating from 250 to 25 kPa.')).toEqual([]);
  const coded={...pipe,text:'Valve A12 vents N₂ at 250 kPa during the purge cycle.'};
  const errors=hyperOfficeDraftErrors(coded,'The valve vents gas at 300 kPa during each purge cycle.','Change the pressure to 300 kPa.').join(' ');
  expect(errors).toContain('A12');expect(errors).toContain('N₂');expect(errors).not.toContain('250');
 });
 it('has no length range for underlined or Hebrew bracketed blanks, and finds a name after an opening verb',()=>{
  const block=(text:string)=>({...sourceBlocks[0],text,characters:text.length});
  expect(hyperOfficeDraftErrors(block('By ______________'),'By Jo','Sign it as Jo.')).toEqual([]);
  expect(hyperOfficeDraftErrors(block('[שם הנמען המלא]'),'דן','המכתב לדן.')).toEqual([]);
  expect(hyperOfficeDraftErrors(block('Dear valued customer and long-time partner,'),'Erin Watts','Use Erin Watts as recipient.')).toEqual([]);
 });
 it('takes a planner value only whole, and only for a short line unless it names the text it replaces',async()=>{
  const plan=JSON.stringify({targets:['b3','b5'],literals:[{id:'b3',value:'617-555'},{id:'b5',value:'300 kPa'}]});
  const complete=vi.fn<(system:string,user:string,signal:AbortSignal)=>Promise<string>>().mockResolvedValueOnce(plan).mockResolvedValueOnce(plan)
   .mockResolvedValue(JSON.stringify({b3:['617-555-0115'],b5:['This PVC pipe now handles 300 kPa at its inlet.']}));
  const {error,plans}=await run('Her phone is 617-555-0115. Change the pipe rating to 300 kPa.',complete);
  expect(error).toBeNull();
  expect(plans.at(-1)?.edits).toEqual([{id:'b3',text:'617-555-0115'},{id:'b5',text:'This PVC pipe now handles 300 kPa at its inlet.'}]);
  const replaced=JSON.stringify({targets:['b5'],literals:[{id:'b5',value:'300',sourceQuote:'250'}]});
  const second=vi.fn<(system:string,user:string,signal:AbortSignal)=>Promise<string>>().mockResolvedValueOnce(replaced).mockResolvedValueOnce(replaced);
  expect((await run('Change the pipe rating to 300 kPa.',second)).plans.at(-1)?.edits).toEqual([{id:'b5',text:'The PVC pipe is rated to 300 kPa at the inlet.'}]);
 });
 it('keeps two different values for identical lines and applies two quoted pairs in one paragraph together',async()=>{
  const plan=JSON.stringify({targets:['b3','b4'],literals:[{id:'b3',quote:'q1'},{id:'b4',quote:'q3'}]});
  const complete=vi.fn<(system:string,user:string,signal:AbortSignal)=>Promise<string>>().mockResolvedValueOnce(plan).mockResolvedValueOnce(plan);
  const {plans}=await run('Replace "PHONE NUMBER" with "617-555-0115" at the top and "PHONE NUMBER" with "512-555-0111" at the bottom.',complete);
  expect(plans.at(-1)?.edits).toEqual([{id:'b3',text:'617-555-0115'},{id:'b4',text:'512-555-0111'}]);
  const hebrew=[{id:'h1',part:'word/document.xml',index:0,text:'לכבוד דנה כהן, תל אביב',characters:22,body:true}];
  const both=JSON.stringify({targets:['h1'],literals:[]});
  const second=vi.fn<(system:string,user:string,signal:AbortSignal)=>Promise<string>>().mockResolvedValueOnce(both).mockResolvedValueOnce(both);
  expect((await run('החלף את "דנה כהן" ב"רות לוי" ואת "תל אביב" ב"חיפה".',second,hebrew)).plans.at(-1)?.edits).toEqual([{id:'h1',text:'לכבוד רות לוי, חיפה'}]);
 });
 it('fills a line whose planner value was refused instead of copying its twin, and frees the day of a blank date',async()=>{
  const plan=JSON.stringify({targets:['b2','b3','b4'],literals:[{id:'b3',value:'617-555-0115'},{id:'b4',value:'512-555-9999'}]});
  const complete=vi.fn<(system:string,user:string,signal:AbortSignal)=>Promise<string>>().mockResolvedValueOnce(plan).mockResolvedValueOnce(plan)
   .mockResolvedValue(JSON.stringify({b1:['Erin Watts'],b2:['December 24, 2026'],b4:['512-555-0111']}));
  const {error,plans}=await run(request,complete);
  expect(error).toBeNull();
  expect(plans.at(-1)?.edits).toEqual([{id:'b1',text:'Erin Watts'},{id:'b2',text:'Town, December 24, 2026'},{id:'b3',text:'617-555-0115'},{id:'b4',text:'512-555-0111'}]);
  // The sample day is part of the blank date, so the owner's date replaces it; the rest of the line stays.
  const lines=JSON.parse(complete.mock.calls[2][1]).lines;
  expect(lines.find((line:{id:string})=>line.id==='b2').blanks).toEqual(['16, 20XX']);
  expect(complete).toHaveBeenCalledTimes(3);
 });
 it('names a quoted text the plan left out even when it selected nothing',async()=>{
  const hebrew=['לכבוד דנה כהן','שלום רב.'].map((text,i)=>({id:'h'+(i+1),part:'word/document.xml',index:i,text,characters:text.length,body:true}));
  const none=JSON.stringify({targets:[],literals:[]});
  const complete=vi.fn<(system:string,user:string,signal:AbortSignal)=>Promise<string>>().mockResolvedValue(none);
  const {error}=await run('החלף את "דנה כהן" ב"רות לוי".',complete,hebrew);
  expect(error.message).toContain('דנה כהן');
 });
 it('lets a quoted pair change only the paragraph the plan chose when the owner scoped it',async()=>{
  const twice=['We thank Acme Ltd for the visit.','Regards, Acme Ltd'].map((text,i)=>({id:'a'+(i+1),part:'word/document.xml',index:i,text,characters:text.length,body:true}));
  const plan=JSON.stringify({targets:['a1'],literals:[]});
  const complete=vi.fn<(system:string,user:string,signal:AbortSignal)=>Promise<string>>().mockResolvedValueOnce(plan).mockResolvedValueOnce(plan);
  const {error,plans}=await run('In the opening paragraph only, replace "Acme Ltd" with "Beta Ltd". Leave the signature as it is.',complete,twice);
  expect(error).toBeNull();
  expect(plans.at(-1)?.edits).toEqual([{id:'a1',text:'We thank Beta Ltd for the visit.'}]);
  expect(complete).toHaveBeenCalledTimes(2);
 });
 it('drops no more source numbers or codes than the owner gave, and keeps a long paragraph from shrinking to a stub',()=>{
  const text='Test the PVC line at 250 kPa for 24 hours at 20 °C, then log the result in form QA-7.';
  const block={...sourceBlocks[4],text,characters:text.length};
  const ask='Change the test pressure to 300 kPa.';
  const lost=hyperOfficeDraftErrors(block,'Test the PVC line at 300 kPa, then log the outcome in form QA-7.',ask).join(' ');
  expect(lost).toContain('24');expect(lost).toContain('20');
  expect(hyperOfficeDraftErrors(block,'Run the PVC line test at 300 kPa for 24 hours at 20 °C, then record it in form QA-7.',ask)).toEqual([]);
  expect(hyperOfficeDraftErrors(block,'PVC 300 24 20 QA-7',ask).join(' ')).toContain('Required range');
  const coded={...block,text:'Valve A12 vents N₂ at 250 kPa during the purge, per ISO 9001 records.'};
  expect(hyperOfficeDraftErrors(coded,'Erin Watts (CEO) approves venting at 250 kPa during the purge, per ISO 9001 records.','Ask Erin Watts (CEO) to approve the purge note.').join(' ')).toContain('A12');
 });
 it('reads a bare Hebrew ב as "in" unless the sentence asks to replace',async()=>{
  const deadline=[{id:'d1',part:'word/document.xml',index:0,text:'סעיף 3 הוא תאריך היעד',characters:21,body:true}];
  const plan=JSON.stringify({targets:['d1'],literals:[]});
  const complete=vi.fn<(system:string,user:string,signal:AbortSignal)=>Promise<string>>().mockResolvedValueOnce(plan).mockResolvedValueOnce(plan)
   .mockResolvedValue(JSON.stringify({d1:['סעיף 3: תאריך היעד הוא 15 ביוני']}));
  const {plans}=await run('עדכן את "תאריך היעד" ב"סעיף 3" כך שיהיה 15 ביוני.',complete,deadline);
  expect(plans.at(-1)?.edits).toEqual([{id:'d1',text:'סעיף 3: תאריך היעד הוא 15 ביוני'}]);
  expect(complete).toHaveBeenCalledTimes(4);
 });
 it('refuses a planner value cut out of a longer name, and adds a named value to a paragraph a quoted pair changed',async()=>{
  const cut=JSON.stringify({targets:['b1'],literals:[{id:'b1',value:'Erin'}]});
  const first=vi.fn<(system:string,user:string,signal:AbortSignal)=>Promise<string>>().mockResolvedValueOnce(cut).mockResolvedValueOnce(cut)
   .mockResolvedValue(JSON.stringify({b1:['Erin Watts']}));
  expect((await run('Make the letter for Erin Watts.',first)).plans.at(-1)?.edits).toEqual([{id:'b1',text:'Erin Watts'}]);
  const contact=[{id:'c1',part:'word/document.xml',index:0,text:'Call PHONE NUMBER or write to EMAIL ADDRESS today.',characters:50,body:true}];
  const plan=JSON.stringify({targets:['c1'],literals:[{id:'c1',value:'617-555-0115',sourceQuote:'PHONE NUMBER'}]});
  const second=vi.fn<(system:string,user:string,signal:AbortSignal)=>Promise<string>>().mockResolvedValueOnce(plan).mockResolvedValueOnce(plan);
  expect((await run('Replace "EMAIL ADDRESS" with "erin@example.com". Her phone is 617-555-0115.',second,contact)).plans.at(-1)?.edits)
   .toEqual([{id:'c1',text:'Call 617-555-0115 or write to erin@example.com today.'}]);
 });
});

it('finds placeholders without treating real capital terms, units or citations as blanks',()=>{
 expect(hyperOfficePlaceholders('SENDER’S FIRST AND LAST NAME')).toEqual(['SENDER’S FIRST AND LAST NAME']);
 expect(hyperOfficePlaceholders('CITY, STATE AND ZIP CODE')).toEqual(['CITY','STATE AND ZIP CODE']);
 expect(hyperOfficePlaceholders('16 בספטמבר 20XX')).toEqual(['20XX']);
 expect(hyperOfficePlaceholders('Signed by [Your name] on ____')).toEqual(['[Your name]','____']);
 expect(hyperOfficePlaceholders('The PVC pipe from Exxon is 250 [mm] long, see [1] and <b>.')).toEqual([]);
});
it('does not treat a capital heading with one field word as a blank',()=>{
 expect(hyperOfficePlaceholders('Write the result in the DATE column before the next shift.')).toEqual([]);
 expect(hyperOfficePlaceholders('Dear NAME,')).toEqual(['NAME']);
 expect(hyperOfficePlaceholders('PVC CELL SAFETY REQUIREMENTS')).toEqual([]);
 expect(hyperOfficePlaceholders('STREET ADDRESS | CITY NAME, STATE NAME ZIP CODE')).toEqual(['STREET ADDRESS','CITY NAME','STATE NAME ZIP CODE']);
});

// Replays the template letter of s4-en-reuse (2026-12-24) with a made-up letter: a mixed-case signature blank was left,
// "Dear" became "Dearest" through the prose writer, and the "|" between two blanks was lost.
describe('a template fill writes only the blanks',()=>{
 const letter=['Dear CLIENT NAME,','Thank you for choosing our garden service this spring.','Kind regards,','Owner’s Name','OWNER’S FIRST AND LAST NAME','STREET ADDRESS | CITY NAME','PHONE NUMBER'];
 const source=letter.map((text,i)=>({id:'g'+(i+1),part:'word/document.xml',index:i,text,characters:text.length,body:true}));
 type Complete=(system:string,user:string,signal:AbortSignal,options?:{plan?:boolean})=>Promise<string>;
 const run=async(request:string,complete:Complete,composition?:string,blocks=source)=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'hyper-rewrite-fill-'));
  const plans:Array<{edits:Array<{id:string;text:string}>}>=[];
  try {
   const bridge=new HyperArtifactBridge();
   vi.spyOn(bridge,'runArtifactCli').mockImplementation(async <T extends Record<string,unknown>>(args:readonly string[])=>{
    let data:Record<string,unknown>={ok:true};
    if(args[1]==='blocks')data={ok:true,source_sha256:'source',render_backends:['test'],blocks};
    if(args[1]==='apply-blocks')plans.push(JSON.parse(fs.readFileSync(args[args.indexOf('--plan')+1],'utf8')));
    if(args[1]==='check-layout')data={ok:true,issues:[]};
    return {ok:true as const,data:data as T,stdout:'',stderr:'',exitCode:0};
   });
   const result=await hyperRewriteOffice({bridge,source:'original.docx',output:path.join(directory,'result.docx'),directory,format:'docx',signal:new AbortController().signal,
    context:{request,model:'test',complete,composition}}).catch(error=>({error}));
   return {result:result as Record<string,unknown>,edits:plans.at(-1)?.edits};
  } finally {fs.rmSync(directory,{recursive:true,force:true});}
 };
 const request='Make the garden letter for Mia Stone, 9 Oak Row, Leeds, phone 555-0101, signed by Noa Levin, 4 Elm Street, York, phone 555-0199.';
 /** A scripted model: the planner, the id-to-value call and a writer that would turn the greeting into "Dearest". */
 const model=(plan:unknown,fills:unknown[])=>{
  const asked:string[]=[];
  const complete=vi.fn<Complete>(async(system)=>{
   if(system.includes('Fill the blanks')){asked.push('fill');return JSON.stringify(fills.shift() ?? {});}
   if(system.startsWith('Plan ALL')||system.startsWith('Audit')){asked.push('plan');return JSON.stringify(plan);}
   asked.push('write');return JSON.stringify({g1:['Dearest Mia Stone,'],g2:['Thanks for picking our garden team this spring.']});
  });
  return {complete,asked};
 };
 it('names the blank the planner left out, frames the greeting, keeps the separator and never drafts a blank line',async()=>{
  const {complete,asked}=model({targets:['g1','g5','g6','g7'],literals:[{id:'g1',value:'Mia Stone'},{id:'g5',value:'Noa Levin'},{id:'g6',value:'4 Elm Street, York'}]},
   [{g4:['Noa Levin'],g6:['4 Elm Street, York'],g7:['555-0199']},{g6:['4 Elm Street','York']}]);
  const {result,edits}=await run(request,complete);
  expect(result.error).toBeUndefined();
  expect(edits).toEqual([{id:'g1',text:'Dear Mia Stone,'},{id:'g4',text:'Noa Levin'},{id:'g5',text:'Noa Levin'},{id:'g6',text:'4 Elm Street | York'},{id:'g7',text:'555-0199'}]);
  expect(asked).toEqual(['plan','plan','fill','fill']);
  // The id-to-value call names every blank line without a value, the one the planner left out included.
  expect(JSON.parse(complete.mock.calls[2][1]).lines.map((line:{id:string})=>line.id)).toEqual(['g4','g6','g7']);
  expect(JSON.stringify(JSON.parse(complete.mock.calls[3][1]).correction)).toContain('one value per blank');
 });
 it('sends a greeting the planner chose without a value to the id-to-value call, not to the writer that offers "Dearest"',async()=>{
  const {complete,asked}=model({targets:['g1'],literals:[]},[{g1:['Mia Stone'],g4:['Noa Levin'],g5:['Noa Levin'],g6:['4 Elm Street','York'],g7:['555-0199']}]);
  const {edits}=await run(request,complete);
  expect(edits?.[0]).toEqual({id:'g1',text:'Dear Mia Stone,'});
  expect(asked).not.toContain('write');
 });
 it('still drafts a paragraph the owner asked to reword, while the blanks are filled',async()=>{
  const {complete,asked}=model({targets:['g1','g2'],literals:[]},[{g1:['Mia Stone'],g4:['Noa Levin'],g5:['Noa Levin'],g6:['4 Elm Street','York'],g7:['555-0199']}]);
  const {edits}=await run(request+' Reword the thank-you line.',complete);
  expect(edits?.slice(0,2)).toEqual([{id:'g1',text:'Dear Mia Stone,'},{id:'g2',text:'Thanks for picking our garden team this spring.'}]);
  expect(asked.filter(kind=>kind==='write').length).toBeGreaterThan(0);
 });
 it('fills a fill-only request with one id-to-value call and no planner or writer, as a planning call',async()=>{
  const {complete,asked}=model({targets:[],literals:[]},[{g1:['Mia Stone'],g4:['Noa Levin'],g5:['Noa Levin'],g6:['4 Elm Street','York'],g7:['555-0199']}]);
  const {result,edits}=await run(request+' Just fill in the names, addresses and phones and keep everything else as it is.',complete);
  expect(asked).toEqual(['fill']);
  expect(complete.mock.calls[0][3]).toEqual({plan:true});
  expect(edits).toEqual([{id:'g1',text:'Dear Mia Stone,'},{id:'g4',text:'Noa Levin'},{id:'g5',text:'Noa Levin'},{id:'g6',text:'4 Elm Street | York'},{id:'g7',text:'555-0199'}]);
  expect(result).toMatchObject({model_calls:1,changed_blocks:5});
 });
 it('leaves a blank it found no value for as it was and says so, after one correction naming it',async()=>{
  const {complete,asked}=model({targets:[],literals:[]},[{g1:['Mia Stone'],g4:['Noa Levin'],g5:['Noa Levin'],g6:['4 Elm Street','York'],g7:['555-0123']},{g7:null}]);
  const {result,edits}=await run(request+' Only fill the blanks.',complete);
  expect(asked).toEqual(['fill','fill']);
  expect(JSON.parse(complete.mock.calls[1][1]).correction[0]).toMatchObject({id:'g7',text:'PHONE NUMBER'});
  expect(edits?.map(edit=>edit.id)).toEqual(['g1','g4','g5','g6']);
  expect(result.unfilled_blanks).toEqual([{id:'g7',text:'PHONE NUMBER'}]);
  expect(String(result.summary)).toContain('g7 "PHONE NUMBER"');
 });
 it('sends a planned value that drops the greeting or fills only one of two blanks to the id-to-value call',async()=>{
  const {complete,asked}=model({targets:['g1','g6'],literals:[{id:'g1',value:'Mia Stone',sourceQuote:'Dear CLIENT NAME,'},{id:'g6',value:'4 Elm Street',sourceQuote:'STREET ADDRESS'}]},
   [{g1:['Mia Stone'],g4:['Noa Levin'],g5:['Noa Levin'],g6:['4 Elm Street','York'],g7:['555-0199']}]);
  const {edits}=await run(request,complete);
  expect(JSON.parse(complete.mock.calls[2][1]).lines.map((line:{id:string})=>line.id)).toEqual(['g1','g4','g5','g6','g7']);
  expect(edits).toEqual([{id:'g1',text:'Dear Mia Stone,'},{id:'g4',text:'Noa Levin'},{id:'g5',text:'Noa Levin'},{id:'g6',text:'4 Elm Street | York'},{id:'g7',text:'555-0199'}]);
  expect(asked).toEqual(['plan','plan','fill']);
 });
 it('fills a fill-only request with the template the owner picked after a creation proposal, without composing',async()=>{
  const {complete,asked}=model({targets:[],literals:[]},[{g1:['Mia Stone'],g4:['Noa Levin'],g5:['Noa Levin'],g6:['4 Elm Street','York'],g7:['555-0199']}]);
  const {edits}=await run(request+' Just fill in the names and keep everything else as it is.',complete,JSON.stringify({title:'Letter',blocks:[{text:'A new letter'}]}));
  expect(asked).toEqual(['fill']);
  expect(edits?.[0]).toEqual({id:'g1',text:'Dear Mia Stone,'});
 });
 it('names instruction text a composed letter left in its body, without asking again',async()=>{
  const sample='This is where the body of your letter goes: select the text and start typing.';
  const withSample=source.map(b=>b.id==='g2'?{...b,text:sample,characters:sample.length}:b);
  let fits=0;
  const complete=vi.fn<Complete>(async(system)=>{
   if(system.includes('Fit the complete draft')){fits++;return JSON.stringify({edits:[{id:'g1',text:'Dear Mia Stone,'},{id:'g4',text:'Noa Levin'}]});}
   return JSON.stringify({complete:true,issues:[]});
  });
  const {result}=await run('Make the garden letter for Mia Stone, signed by Noa Levin. Thank her for her order this spring.',complete,JSON.stringify({title:'Letter',blocks:[{text:'A thank-you letter'}]}),withSample);
  expect(fits).toBe(1);
  expect(result.sample_text_left).toEqual([{id:'g2',text:sample}]);
  expect(String(result.summary)).toContain('instruction text in g2');
 });
 it('accepts a composed sentence the owner quoted, even when it reads like instruction text',async()=>{
  const sample='This is where your letter goes: select the text and start typing.';
  const withSample=source.map(b=>b.id==='g2'?{...b,text:sample,characters:sample.length}:b);
  const own='Select the text and start typing to practice your new skills.';
  let fits=0;
  const complete=vi.fn<Complete>(async(system)=>{
   if(system.includes('Fit the complete draft')){fits++;return JSON.stringify({edits:[{id:'g1',text:'Dear Mia Stone,'},{id:'g2',text:own}]});}
   return JSON.stringify({complete:true,issues:[]});
  });
  const {result}=await run(`Make the garden letter for Mia Stone and invite her to a class. Include this exact sentence: "${own}"`,complete,JSON.stringify({title:'Letter',blocks:[{text:'An invitation'}]}),withSample);
  expect(fits).toBe(1);
  expect(result.sample_text_left).toBeUndefined();
 });
 it('makes no fill call for an address the owner only mentions when changing other text',async()=>{
  const {complete,asked}=model({targets:['g2'],literals:[]},[]);
  await run('For the garden letter to 9 Oak Row, Leeds, reword the thank-you line.',complete);
  expect(asked).not.toContain('fill');
 });
 it('does not count the owner\'s own quoted wording as sample text in a composed letter',async()=>{
  const fits:unknown[]=[];
  const edits=[{id:'g1',text:'Dear Mia Stone,'},{id:'g4',text:'Noa Levin'},{id:'g5',text:'Noa Levin'},{id:'g6',text:'4 Elm Street | York'},{id:'g7',text:'555-0199'}];
  const complete=vi.fn<Complete>(async(system,user)=>{
   if(system.includes('Fit the complete draft')){fits.push(JSON.parse(user));return JSON.stringify({edits});}
   return JSON.stringify({complete:true,issues:[]});
  });
  const {result}=await run('Make the garden letter for Mia Stone, signed by Noa Levin, 4 Elm Street, York, phone 555-0199. Thank her, and write the first paragraph exactly as "Thank you for choosing our garden service this spring."',complete,JSON.stringify({title:'Letter',blocks:[{text:'A thank-you letter'}]}));
  expect(fits).toHaveLength(1);
  expect(result.sample_text_left).toBeUndefined();
 });
 it('fills the blanks of a template letter when the planner chose only its instruction text',async()=>{
  const sample='This is where your letter goes: select the text and start typing.';
  const withSample=source.map(b=>b.id==='g2'?{...b,text:sample,characters:sample.length}:b);
  const {complete,asked}=model({targets:['g2'],literals:[]},[{g1:['Mia Stone'],g4:['Noa Levin'],g5:['Noa Levin'],g6:['4 Elm Street','York'],g7:['555-0199']}]);
  const {edits}=await run(request+' Thank her for her order this spring.',complete,undefined,withSample);
  expect(asked).toContain('fill');
  expect(edits?.find(edit=>edit.id==='g7')).toEqual({id:'g7',text:'555-0199'});
  expect(edits?.find(edit=>edit.id==='g1')).toEqual({id:'g1',text:'Dear Mia Stone,'});
 });
 it('keeps a blank the owner\'s quoted pair filled and asks only for the blank left on that line',async()=>{
  const {complete,asked}=model({targets:[],literals:[]},[{g1:['Mia Stone'],g4:['Noa Levin'],g5:['Noa Levin'],g6:['York'],g7:['555-0199']}]);
  const {edits}=await run(request+' Just fill "STREET ADDRESS" with "4 Elm Street" and keep everything else as it is.',complete);
  expect(asked).toEqual(['fill']);
  expect(JSON.parse(complete.mock.calls[0][1]).lines.find((line:{id:string})=>line.id==='g6')).toEqual({id:'g6',text:'4 Elm Street | CITY NAME',blanks:['CITY NAME'],afterClosing:true});
  expect(edits?.find(edit=>edit.id==='g6')).toEqual({id:'g6',text:'4 Elm Street | York'});
 });
 it('refuses a value that repeats the blank\'s own words, and a planned value that only replaces part of a blank',async()=>{
  const echo=model({targets:[],literals:[]},[{g1:['Mia Stone'],g4:['Owner’s Name'],g5:['Noa Levin'],g6:['4 Elm Street','York'],g7:['555-0199']},{g4:['Noa Levin']}]);
  const named='Make the garden letter for Mia Stone, 9 Oak Row, Leeds, phone 555-0101. Put Noa Levin, 4 Elm Street, York, phone 555-0199 where it says Owner’s Name. Just fill in the blanks.';
  const first=await run(named,echo.complete);
  expect(echo.asked).toEqual(['fill','fill']);
  expect(first.edits?.find(edit=>edit.id==='g4')).toEqual({id:'g4',text:'Noa Levin'});
  const part=model({targets:['g4'],literals:[{id:'g4',value:'Noa Levin',sourceQuote:'Name'}]},[{g1:['Mia Stone'],g4:['Noa Levin'],g5:['Noa Levin'],g6:['4 Elm Street','York'],g7:['555-0199']}]);
  const second=await run(request,part.complete);
  expect(JSON.parse(part.complete.mock.calls[2][1]).lines.map((line:{id:string})=>line.id)).toContain('g4');
  expect(second.edits?.find(edit=>edit.id==='g4')).toEqual({id:'g4',text:'Noa Levin'});
 });
 it.each(['Do not translate anything.','Don’t translate anything.','Fill it without translating the text.','אל תתרגמו כלום.','No translation needed.'])('keeps blank protection when the owner says not to translate: %s',async(negated)=>{
  const {complete,asked}=model({targets:[],literals:[]},[{g1:['Mia Stone'],g4:['Noa Levin'],g5:['Noa Levin'],g6:['4 Elm Street','York'],g7:['555-0199']}]);
  const {edits}=await run(request+' Fill only the blanks. '+negated,complete);
  expect(asked).toEqual(['fill']);
  expect(edits?.[0]).toEqual({id:'g1',text:'Dear Mia Stone,'});
 });
 it('runs planning calls as planning calls and writing calls without that mark',async()=>{
  const {complete}=model({targets:['g1','g2'],literals:[]},[{g1:['Mia Stone'],g4:['Noa Levin'],g5:['Noa Levin'],g6:['4 Elm Street','York'],g7:['555-0199']}]);
  await run(request+' Reword the thank-you line.',complete);
  for (const [system,,,options] of complete.mock.calls) expect(Boolean(options?.plan)).toBe(system.startsWith('Plan ALL')||system.startsWith('Audit')||system.includes('Fill the blanks'));
 });
});

describe('a template fill tells the id-to-value call which block each blank line is in (s4-en-reuse, sender address)',()=>{
 // Recorded 2026-12-25: the sender's address line under the closing was filled with the recipient's address. The
 // sender's street and ZIP were nowhere in the file, and the tool still reported success.
 const letter=['RECIPIENT FIRST AND LAST NAME','STREET ADDRESS','CITY, STATE AND ZIP CODE','PHONE NUMBER','Dear RECIPIENT NAME,',
  'We are glad to start this partnership with you.','Sincerely,','Sender’s Name','COMPANY NAME','STREET ADDRESS | CITY NAME, STATE NAME ZIP CODE','PHONE NUMBER'];
 const source=letter.map((text,i)=>({id:'s'+(i+1),part:'word/document.xml',index:i,text,characters:text.length,body:true}));
 type Complete=(system:string,user:string,signal:AbortSignal,options?:{plan?:boolean})=>Promise<string>;
 const request='Use my partnership template for Ada Moss, 41 Birch Road, Salem, OR 97301, phone 503-555-0142. Sign as Ben Hale of Brightside Co, 8 Cedar Lane, Reno, NV 89501, phone 775-555-0177. Just fill in the details and keep everything else as it is.';
 const right={s1:['Ada Moss'],s2:['41 Birch Road'],s3:['Salem','OR 97301'],s4:['503-555-0142'],s5:['Ada Moss'],s8:['Ben Hale'],s9:['Brightside Co'],s11:['775-555-0177']};
 const run=async(ask:string,answers:unknown[])=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'hyper-rewrite-owner-'));
  const blocks=typeof answers[0]==='object'&&answers[0]!==null&&'blocks' in (answers[0] as object)?(answers.shift() as {blocks:typeof source}).blocks:source;
  const plans:Array<{edits:Array<{id:string;text:string}>}>=[];
  const complete=vi.fn<Complete>(async()=>JSON.stringify(answers.shift() ?? {}));
  try {
   const bridge=new HyperArtifactBridge();
   vi.spyOn(bridge,'runArtifactCli').mockImplementation(async <T extends Record<string,unknown>>(args:readonly string[])=>{
    let data:Record<string,unknown>={ok:true};
    if(args[1]==='blocks')data={ok:true,source_sha256:'source',render_backends:['test'],blocks};
    if(args[1]==='apply-blocks')plans.push(JSON.parse(fs.readFileSync(args[args.indexOf('--plan')+1],'utf8')));
    if(args[1]==='check-layout')data={ok:true,issues:[]};
    return {ok:true as const,data:data as T,stdout:'',stderr:'',exitCode:0};
   });
   const result=await hyperRewriteOffice({bridge,source:'original.docx',output:path.join(directory,'result.docx'),directory,format:'docx',signal:new AbortController().signal,
    context:{request:ask,model:'test',complete}}).catch(error=>({error}));
   const edits=plans.at(-1)?.edits ?? [];
   return {result:result as Record<string,unknown>,line:(id:string)=>edits.find(edit=>edit.id===id)?.text,complete};
  } finally {fs.rmSync(directory,{recursive:true,force:true});}
 };
 it('marks only the blank lines after the closing as the sender\'s, and says nothing about the lines at the top',async()=>{
  const {line,complete}=await run(request,[{...right,s10:['8 Cedar Lane','Reno','NV 89501']}]);
  const lines=JSON.parse(complete.mock.calls[0][1]).lines as Array<{id:string;afterClosing?:boolean;group?:number}>;
  expect(lines.filter(l=>l.afterClosing).map(l=>l.id)).toEqual(['s8','s9','s10','s11']);
  expect(lines.some(l=>'group' in l||'follows' in l)).toBe(false);
  expect(complete.mock.calls[0][0]).toContain('A line marked afterClosing is in the sender\'s block: it takes the sender\'s address and phone, never the recipient\'s.');
  expect(complete.mock.calls[0][0]).not.toContain('The block at the top is the recipient');
  expect(complete).toHaveBeenCalledTimes(1);
  expect(line('s10')).toBe('8 Cedar Lane | Reno, NV 89501');
 });
 it('leaves the sender\'s header above the recipient unmarked, and marks only after the last closing of a repeated letter',async()=>{
  // The ordinary layout: the sender's header, the date and the recipient stand together at the top with no empty block between them.
  const header=['Sender’s Name','STREET ADDRESS','PHONE NUMBER','DATE','RECIPIENT FIRST AND LAST NAME','STREET ADDRESS','Dear RECIPIENT NAME,','We are glad to start this partnership with you.','Sincerely,','Sender’s Name'];
  const twice=[...header,...header].map((text,i)=>({id:'h'+(i+1),part:'word/document.xml',index:i,text,characters:text.length,body:true}));
  const {complete}=await run(request,[{blocks:twice},{}]);
  const lines=JSON.parse(complete.mock.calls[0][1]).lines as Array<{id:string;afterClosing?:boolean}>;
  expect(lines.filter(l=>l.afterClosing).map(l=>l.id)).toEqual(['h20']);
 });
});

describe('a template letter carries the message the owner asked for (s4-he-reuse)',()=>{
 // Recorded 2026-12-25: a saved letter that repeats on three pages kept its sample body ("this is where you write the
 // letter body", fonts, colours) under a correct name, address and date; the one paragraph chosen was paraphrased.
 const S1='This is where the body of your letter goes. To change any detail, select the text and start typing.';
 const S2='Tip: want to change the fonts? On the HOME tab, pick font pair 2 from the Fonts menu.';
 const S3='To change the fonts or colors back to the original ones, click here to reset the theme.';
 const copy=['Ada Moss','41 Birch Road','Dear Ada Moss,',S1,S2,S3,'Warm regards,','Ben Hale'];
 const source=[...copy,...copy].map((text,i)=>({id:'t'+(i+1),part:'word/document.xml',index:i,text,characters:text.length,body:true}));
 const message:Record<string,string>={
  t2:'Thank you so much for coming to our spring dinner.',
  t3:'Thank you so much for joining our spring dinner.',
  t4:'Thank you for visiting our studio last week; it was a real pleasure to show you around and talk.',
  t5:'We would love to see you again, so please come back next month for our open studio day.',
  t6:'Just reply to this letter and we will save a place for you and anyone you would like to bring.'};
 const paraphrase='This is where your letter body goes. To change a detail, select the text and type it in.';
 type Complete=(system:string,user:string,signal:AbortSignal,options?:{plan?:boolean})=>Promise<string>;
 const run=async(request:string,plan:unknown,stubborn:boolean|'exact',blocks=source,cut:{draft?:string;review?:string;layout?:Array<Record<string,unknown>>}={})=>{
  let checks=0;
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'hyper-rewrite-body-'));
  const plans:Array<{edits:Array<{id:string;text:string}>}>=[];
  const written:Array<Record<string,unknown>>=[];
  let drafts=0,t4Drafts=0;
  const complete=vi.fn<Complete>(async(system,user)=>{
   if(system.startsWith('Plan ALL')||system.startsWith('Audit'))return JSON.stringify(plan);
   if(system.includes('Fill the blanks'))return '{}';
   const ids=(JSON.parse(user).blocks as Array<{id:string}>).map(block=>block.id);
   if(system.includes('Write fresh text')){drafts++;if(ids.includes('t4'))t4Drafts++;written.push(JSON.parse(user));}
   // A cut-off answer: the runtime marks it, after its own second try.
   if((system.includes('Write fresh text')&&ids.includes(cut.draft!))||(system.includes('Review Office')&&ids.includes(cut.review!)))
    throw new HyperOfficeModelError('The model\'s answer was cut off before it was complete.',{cutOff:true});
   // The first draft of t4, and every draft of a stubborn model, says the first sample paragraph again in other words.
   const text=(id:string)=>id==='t4'&&stubborn==='exact'?S1:id==='t4'&&(t4Drafts===1||stubborn)?paraphrase:message[id] ?? 'Unused.';
   return JSON.stringify(Object.fromEntries(ids.map(id=>[id,[text(id),text(id),text(id)]])));
  });
  try {
   const bridge=new HyperArtifactBridge();
   vi.spyOn(bridge,'runArtifactCli').mockImplementation(async <T extends Record<string,unknown>>(args:readonly string[])=>{
    let data:Record<string,unknown>={ok:true};
    if(args[1]==='blocks')data={ok:true,source_sha256:'source',render_backends:['test'],blocks};
    if(args[1]==='apply-blocks')plans.push(JSON.parse(fs.readFileSync(args[args.indexOf('--plan')+1],'utf8')));
    // The scripted layout check reports cut.layout on its first run only.
    if(args[1]==='check-layout'){const issues=checks++===0?cut.layout ?? []:[];data={ok:!issues.length,issues};}
    return {ok:true as const,data:data as T,stdout:'',stderr:'',exitCode:0};
   });
   const result=await hyperRewriteOffice({bridge,source:'original.docx',output:path.join(directory,'result.docx'),directory,format:'docx',signal:new AbortController().signal,
    context:{request,model:'test',complete}}).catch(error=>({error}));
   const edits=plans.at(-1)?.edits ?? [];
   return {result:result as Record<string,unknown>,line:(id:string)=>edits.find(edit=>edit.id===id)?.text,written,drafts:()=>drafts,complete,
    firstRound:()=>written.slice(0,3).flatMap(call=>call.blocks as Array<{id:string;letterBody?:string;letterBodyPart?:string}>)};
  } finally {fs.rmSync(directory,{recursive:true,force:true});}
 };
 const request='Use my saved letter template for a new letter to Ada Moss, 41 Birch Road. Thank her for visiting our studio and invite her back next month. Keep the sender, letterhead and design.';
 it('replaces every sample paragraph on every copy with the message, and drafts a paraphrased one once more',async()=>{
  const {result,line,written,firstRound}=await run(request,{targets:['t4'],literals:[]},false);
  expect(result.error).toBeUndefined();
  for(const [id,twin] of [['t4','t12'],['t5','t13'],['t6','t14']]) { expect(line(id)).toBe(message[id]); expect(line(twin)).toBe(message[id]); }
  // The writer is told these paragraphs are the letter body that carries the owner's message.
  expect(firstRound().map(block=>[block.id,Boolean(block.letterBody)])).toEqual([['t4',true],['t5',true],['t6',true]]);
  // The sample's label, capital words and numbers are not kept: the paragraph is the owner's message now.
  expect(firstRound().find(block=>block.id==='t5')).toMatchObject({fixedPrefix:'',technicalMarkers:[],requiredVocabulary:[]});
  expect(JSON.stringify(written.at(-1))).toContain('stillInstructionText');
  expect(result.sample_text_left).toBeUndefined();
 });
 it('names a paragraph that still says the sample after that one more draft',async()=>{
  const {result,line}=await run(request,{targets:['t4'],literals:[]},true);
  expect(line('t4')).toBe(paraphrase);
  expect(result.sample_text_left).toEqual([{id:'t4',text:paraphrase},{id:'t12',text:paraphrase}]);
  expect(String(result.summary)).toContain('still holds the template\'s instruction text in t4, t12');
 });
 it('names a paragraph the writer keeps returning unchanged, instead of failing the run',async()=>{
  const {result,line}=await run(request,{targets:['t4'],literals:[]},'exact');
  expect(result.error).toBeUndefined();
  expect(line('t5')).toBe(message.t5);
  expect(result.sample_text_left).toEqual([{id:'t4',text:S1},{id:'t12',text:S1}]);
 });
 it('fills a standing sentence with a field in it, never rewrites it with the message',async()=>{
  const withField=['Ada Moss','41 Birch Road','Dear Ada Moss,','We look forward to working with [Company Name] again next year.',S1,S3,'Warm regards,','Ben Hale']
   .map((text,i)=>({id:'t'+(i+1),part:'word/document.xml',index:i,text,characters:text.length,body:true}));
  const {result,firstRound}=await run('Use my saved letter template for a new letter to Ada Moss. Thank her for visiting and invite her back next month.',{targets:['t5'],literals:[]},false,withField);
  expect(result.error).toBeUndefined();
  expect(firstRound().map(block=>block.id)).toEqual(['t5','t6']);
  expect((result.unfilled_blanks as Array<{id:string}>).map(blank=>blank.id)).toEqual(['t4']);
 });
 it('still names sample text the owner quoted only to point at the paragraph to replace',async()=>{
  const {result}=await run(request+' Replace the paragraph starting "This is where the body" with a message thanking her for visiting.',{targets:['t4'],literals:[]},'exact');
  expect(result.error).toBeUndefined();
  expect(result.sample_text_left).toEqual([{id:'t4',text:S1},{id:'t12',text:S1}]);
 });
 it('keeps the owner\'s exact wording for a body paragraph, even when it shares words with the sample',async()=>{
  const own='This is where the body of our thank-you letter goes: thank you for visiting, and do come back.';
  const {result,line}=await run(request+` Write the first paragraph exactly as "${own}"`,{targets:['t4','t5','t6'],literals:[{id:'t4',quote:'q0'}]},false);
  expect(result.error).toBeUndefined();
  expect(line('t4')).toBe(own);
  expect(line('t12')).toBe(own);
  expect(result.sample_text_left).toBeUndefined();
 });
 it('keeps the body when the owner asks for the blanks only, even with a message word in the request',async()=>{
  const {result,line}=await run('Use my saved letter template for Mia Stone and invite her to the fair. Just fill in the name and keep everything else as it is.',{targets:['t1','t9'],literals:[{id:'t1',value:'Mia Stone'},{id:'t9',value:'Mia Stone'}]},false);
  expect(result.error).toBeUndefined();
  expect(line('t1')).toBe('Mia Stone');
  expect(line('t4')).toBeUndefined();
  expect(result.sample_text_left).toBeUndefined();
 });
 it('never replaces the standing text of a finished letter when the owner adds one thing',async()=>{
  const finished=['Ada Moss','41 Birch Road','Dear Ada Moss,','We are glad to confirm our partnership for the coming year.','Our team will visit your office in March to plan the launch.','Warm regards,','Ben Hale']
   .map((text,i)=>({id:'t'+(i+1),part:'word/document.xml',index:i,text,characters:text.length,body:true}));
  const {result,line,written}=await run('Use my saved letter for Ada Moss. Add a line thanking her for the order.',{targets:['t4'],literals:[]},false,finished);
  expect(result.error).toBeUndefined();
  expect((written[0].blocks as Array<{id:string;letterBody?:string}>).map(block=>[block.id,Boolean(block.letterBody)])).toEqual([['t4',false]]);
  expect(line('t5')).toBeUndefined();
  expect(result.sample_text_left).toBeUndefined();
 });
 const letter=(texts:string[])=>texts.map((text,i)=>({id:'t'+(i+1),part:'word/document.xml',index:i,text,characters:text.length,body:true}));
 const thank='Use my saved letter for Ada Moss and thank her for coming to the spring dinner.';
 // Recorded 2026-12-25: a free model spent its whole answer reasoning over all four letter paragraphs at once and was
 // cut off, so the Hebrew template produced no file at all.
 it('drafts and reviews each letter-body paragraph in its own call, told which part it is',async()=>{
  const {result,written,complete}=await run(request,{targets:['t4'],literals:[]},false);
  expect(result.error).toBeUndefined();
  expect(written.slice(0,3).map(call=>(call.blocks as Array<{id:string;letterBodyPart?:string}>).map(block=>[block.id,block.letterBodyPart]))).toEqual([[['t4','1 of 3']],[['t5','2 of 3']],[['t6','3 of 3']]]);
  const writing=complete.mock.calls.filter(([system])=>system.includes('Write fresh text')||system.includes('Review Office'));
  expect(writing.length).toBeGreaterThan(0);
  // Today's request otherwise: reasoning off changes how a model writes and plans.
  for(const call of writing) expect(call[3]).toEqual({keepOnCutOff:true});
 });
 it('keeps the sample of a paragraph whose draft was cut off and names it, instead of throwing the rewrite away',async()=>{
  const {result,line,written}=await run(request,{targets:['t4'],literals:[]},false,source,{draft:'t5',review:'t6'});
  expect(result.error).toBeUndefined();
  expect(line('t4')).toBe(message.t4);
  // A cut-off review leaves the draft to the checks.
  expect(line('t6')).toBe(message.t6);
  expect(line('t5')).toBe(S2);
  expect(result.sample_text_left).toEqual([{id:'t5',text:S2},{id:'t13',text:S2}]);
  // The cut-off paragraph is not drafted again.
  expect(written.filter(call=>(call.blocks as Array<{id:string}>).some(block=>block.id==='t5'))).toHaveLength(1);
 });
 it('accepts a letter paragraph that takes fewer lines than its sample, and still fits one that takes more',async()=>{
  const fit=(id:string,source_lines:number,generated_lines:number)=>({type:'text_fit',id,source_lines,generated_lines,characters:90,suggested_characters:200});
  const shorter=await run(request,{targets:['t4'],literals:[]},false,source,{layout:[fit('t5',3,1),fit('t13',3,1)]});
  expect(shorter.result.error).toBeUndefined();
  expect(shorter.result.layout_corrections).toBe(0);
  expect(shorter.line('t5')).toBe(message.t5);
  // The closing and sender lines below a shorter paragraph move up: that is not a fault either.
  const moved={type:'unchanged_text_position',page:1,source_only:12,generated_only:12,nearby_blocks:['t7']};
  const closing=await run(request,{targets:['t4'],literals:[]},false,source,{layout:[fit('t5',3,1),moved]});
  expect(closing.result.error).toBeUndefined();
  expect(closing.result.layout_corrections).toBe(0);
  const longer=await run(request,{targets:['t4'],literals:[]},false,source,{layout:[fit('t5',1,3)]});
  expect(longer.result.error).toBeUndefined();
  expect(longer.result.layout_corrections).toBe(1);
  // Standing text that got shorter is still fitted.
  const finished=letter(['Ada Moss','Dear Ada Moss,','We are glad you will join our spring dinner.','Warm regards,','Ben Hale']);
  const standing=await run(thank,{targets:['t3'],literals:[]},false,finished,{layout:[fit('t3',3,1)]});
  expect(standing.result.layout_corrections).toBe(1);
 });
 it('accepts a short message for a long sample paragraph',()=>{
  const sample=`${S2} ${S2} ${S2}`;
  const short='We would love to see you again next month.';
  expect(hyperOfficeDraftErrors({id:'t5',part:'word/document.xml',index:4,text:sample,characters:sample.length,body:true,letterBody:true},short)).toEqual([]);
  expect(hyperOfficeDraftErrors({id:'t5',part:'word/document.xml',index:4,text:sample,characters:sample.length,body:true},short).join(' ')).toContain('Required range');
 });
 it('still ends the rewrite on a cut-off of any other call',async()=>{
  const finished=letter(['Ada Moss','Dear Ada Moss,','We are glad you will join our spring dinner.','Warm regards,','Ben Hale']);
  const {result}=await run(thank,{targets:['t3'],literals:[]},false,finished,{draft:'t3'});
  expect(String((result.error as Error)?.message)).toContain('cut off');
 });
 it('never takes Word\'s "click here" prompts in a finished letter for instruction text',async()=>{
  const finished=letter(['Ada Moss','Dear Ada Moss,','We are glad you will join our spring dinner.','To reply, click here to open the booking form or call 555-0142.',
   'Number of guests: Click or tap here to enter text.','Warm regards,','Ben Hale']);
  const {result,line}=await run(thank,{targets:['t3'],literals:[]},false,finished);
  expect(result.error).toBeUndefined();
  expect(line('t4')).toBeUndefined();
  expect(line('t5')).toBeUndefined();
  expect(String(result.summary)).not.toContain('instruction text');
 });
 it('keeps a standing paragraph about fonts when the body holds no editing instruction',async()=>{
  const finished=letter(['Ada Moss','Dear Ada Moss,','We are glad you will join our spring dinner.','To change the fonts of your menu cards, our designer will send three samples.','Warm regards,','Ben Hale']);
  const {result,line}=await run(thank,{targets:['t3'],literals:[]},false,finished);
  expect(result.error).toBeUndefined();
  expect(line('t4')).toBeUndefined();
  expect(String(result.summary)).not.toContain('instruction text');
 });
 it('takes nothing as instruction text in a translation',async()=>{
  const {result,written}=await run('Translate this letter into Hebrew and invite her back next month.',{targets:['t4'],literals:[]},false);
  expect(result.error).toBeUndefined();
  expect((written[0].blocks as Array<{id:string;letterBody?:string}>).map(block=>[block.id,Boolean(block.letterBody)])).toEqual([['t4',false]]);
 });
 it('fills no blank line the planner never chose when it chose only standing text',async()=>{
  const slip=letter(['Dear Ada Moss,','We are glad you came to the spring dinner.',S1,'Warm regards,','Ben Hale','Please return this reply slip to us by the third of May.','Name: [Guest Name]']);
  const {result,line,complete}=await run(thank,{targets:['t2'],literals:[]},false,slip);
  expect(result.error).toBeUndefined();
  expect(complete.mock.calls.some(([system])=>system.includes('Fill the blanks'))).toBe(false);
  expect(result.unfilled_blanks).toBeUndefined();
  expect(line('t7')).toBeUndefined();
 });
 it('keeps the message of a sentence that names the file',()=>{
  expect(hyperOfficeWritingBrief('Use Letter.docx to thank her for coming. Keep the layout.')).toBe('Use the document to thank her for coming. Keep the layout.');
  expect(hyperOfficeWritingBrief('Save it as Letter.docx. Make it warmer.')).toBe('Make it warmer.');
 });
 it('leaves standing body text alone when the owner reuses it ("about the same partnership")',async()=>{
  const {result,line}=await run('Use my saved letter template for a new letter about the same partnership to Mia Stone.',{targets:['t1','t9'],literals:[{id:'t1',value:'Mia Stone'},{id:'t9',value:'Mia Stone'}]},false);
  expect(result.error).toBeUndefined();
  expect(line('t1')).toBe('Mia Stone');
  expect(line('t4')).toBeUndefined();
  expect(result.sample_text_left).toBeUndefined();
 });
});
