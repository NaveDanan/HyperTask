import { app, protocol } from 'electron';
import { hyperAppChecker } from '../src/main/HyperAppCheck';
import type { HyperAppCode } from '../src/shared/HyperAppCode';
import { hyperAppReadingShelf } from '../src/shared/HyperAppStarters/HyperAppStarters';
app.on('window-all-closed',()=>{});
protocol.registerSchemesAsPrivileged([{scheme:'hyper-app',privileges:{standard:true,secure:true}}]);
const fixture=(html:string,js='',css=''):HyperAppCode=>({format:'hyper-app-code',version:1,name:'Check control',subtitle:'',icon:'grid',color:'ocean',files:{'index.html':html+'<script src="app.js"></script><link rel="stylesheet" href="styles.css">','app.js':js,'styles.css':css}});
const controls=[
  {name:'content',code:'',app:fixture('<main><h1>Reading shelf</h1><p>Add your first book.</p></main>')},
  {name:'blank',code:'empty-render',app:fixture('')},
  {name:'error',code:'runtime-error',app:fixture('<main>Notes</main>', 'throw Error("Control failure")')},
  {name:'native-dialog',code:'native-dialog',app:fixture('<main>Albums</main>','confirm("Delete album?")')},
  {name:'overflow',code:'overflow-x',app:fixture('<main>Inventory</main>','','main{width:1100px}')},
  {name:'dialog-close',code:'',app:fixture('<main id="state">Album details</main><dialog><form method="dialog"><button value="cancel">Cancel</button></form></dialog>','const d=document.querySelector("dialog");d.showModal();document.querySelector("button").click();if(d.open)throw Error("Dialog did not close");')},
  {name:'checkbox',code:'',app:fixture('<main><h1>Packing</h1><label><input type="checkbox">Water bottle</label></main>')},
  {name:'golden-reading-shelf',code:'',app:hyperAppReadingShelf('en-US'),input:{fixtures:{books:[{id:'b1',title:'Sea maps',author:'Dana',state:'Read',finished:'2026-11-02'}]},steps:[{click:'#books [data-hyper-action=add]'},{fill:'#books [name=title]',value:'Summer in the north'},{fill:'#books [name=state]',value:'Reading'},{click:'#books [type=submit]'},{expectText:'Summer in the north'},{expectBridge:'storage.set'}]}},
];
void app.whenReady().then(async()=>{
  let failed=0;
  for(const control of controls){
    try{
      const report=await hyperAppChecker('en-US')(control.app,AbortSignal.timeout(60000),'input' in control ? control.input : undefined);
      const ok=control.code?report.findings?.some(f=>f.code===control.code):!report.errors.length;
      if(!ok)failed++;
      console.log(JSON.stringify({control:control.name,ok,ms:report.ms?.total,findings:report.findings?.map(f=>({code:f.code,variant:f.variant,detail:f.detail}))}));
    }catch(error){failed++;console.error(control.name,String(error));}
  }
  app.exit(failed?1:0);
});
