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
