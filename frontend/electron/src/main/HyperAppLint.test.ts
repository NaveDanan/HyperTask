import { expect, it } from 'vitest';
import type { HyperAppCode } from '@shared/HyperAppCode';
import { hyperAppLint } from './HyperAppLint';
const app=(files:Record<string,string>)=>({format:'hyper-app-code',version:1,name:'Notes',subtitle:'',icon:'grid',color:'ocean',files}) as HyperAppCode;
it('flags actual blocked APIs while allowing strings, comments and supported kit dialogs',()=>{
  expect(hyperAppLint(app({'app.js':"// fetch is unavailable\nconst label='localStorage'; hyper.ui.confirm({heading:label});"}))).toEqual([]);
  expect(hyperAppLint(app({'app.js':'fetch("data.json"); confirm("Delete?")'})).map(f=>f.code)).toEqual(['banned-api','native-dialog']);
});
it('finds external resources and inline event attributes in parsed markup',()=>{
  const findings=hyperAppLint(app({'index.html':'<img src="https://example.invalid/photo.jpg"><button onclick="save()">Save</button>'}));
  expect(findings.map(f=>f.code)).toEqual(['external-url','banned-api']);
});
it('enforces token styling for kit2 while retaining legacy styling compatibility',()=>{
  const legacy=app({'index.html':'<main>Reading</main>','styles.css':'main { color: rebeccapurple; margin-left: 12px; font-family: Arial; }'});
  expect(hyperAppLint(legacy)).toEqual([]);
  const modern={...legacy,files:{...legacy.files,'app.json':JSON.stringify({kit:2,spec:{language:'he'},storage:{keys:{}}})}};
  expect(hyperAppLint(modern).map(f=>f.code)).toEqual(['raw-color','physical-css','raw-font']);
  expect(hyperAppLint({...modern,files:{...modern.files,'styles.css':'main {color:var(--hyper-text); margin-inline-start:var(--hyper-space-3)}'}})).toEqual([]);
});
