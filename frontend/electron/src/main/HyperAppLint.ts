import { parse } from 'parse5';
import type { HyperAppCode } from '@shared/HyperAppCode';
export interface HyperAppLintFinding { tier:'A'|'B'; code:string; where:string; detail:string; fix:string }
/** Deliberately narrow blocking rules. Stylistic guesses belong in warnings. */
export function hyperAppLint(app: HyperAppCode): HyperAppLintFinding[] {
  const findings: HyperAppLintFinding[] = [];
  const add = (code:string,file:string,line:number,detail:string,fix:string,tier:'A'|'B'='A') => findings.push({tier,code,where:`${file}:${line}`,detail,fix});
  for (const [file, text] of Object.entries(app.files)) {
    const lineAt = (index:number) => text.slice(0,index).split('\n').length;
    if (file.endsWith('.js')) {
      const stripped=text.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, token=>token.replace(/[^\n]/g,' '));
      for(const m of stripped.matchAll(/(?<![\w.])(?:(?:window|globalThis|self)\s*\.\s*)?(fetch|XMLHttpRequest|WebSocket|EventSource|localStorage|sessionStorage|indexedDB|eval)\b|\bwindow\s*\.\s*open\s*\(|\bdocument\s*\.\s*write\s*\(|\bnew\s+Function\s*\(/g)) add('banned-api',file,lineAt(m.index),m[0],'Use local code and hyper.storage, hyper.files or hyper.project.');
      for(const m of stripped.matchAll(/(?<![\w.])(?:(?:window|globalThis|self)\s*\.\s*)?(alert|confirm|prompt)\s*\(/g)) add('native-dialog',file,lineAt(m.index),m[1],`Use await hyper.ui.${m[1]==='prompt'?'prompt':'confirm'}(...) or hyper.ui.toast(...).`);
    }
    if(file.endsWith('.html')) {
      const visit=(node:any)=>{
        for(const attr of node.attrs||[]) {
          const line=node.sourceCodeLocation?.attrs?.[attr.name]?.startLine||1;
          if(/^on[a-z]+$/.test(attr.name))add('banned-api',file,line,attr.name,'Use addEventListener in a local JavaScript file.');
          if(['src','href'].includes(attr.name)&&/^(?:https?:)?\/\//i.test(attr.value))add('external-url',file,line,attr.value,'Use local resources or hyper.files.read.');
        }
        (node.childNodes||[]).forEach(visit);
      };
      visit(parse(text,{sourceCodeLocationInfo:true}));
    }
    if(file.endsWith('.css')) {
      const stripped=text.replace(/\/\*[\s\S]*?\*\//g,token=>token.replace(/[^\n]/g,' '));
      for(const m of stripped.matchAll(/@import\b|url\(\s*['"]?(?:https?:)?\/\//gi))add('external-url',file,lineAt(m.index),m[0],'Use the host kit and local stylesheets.');
    }
  }
  return findings;
}
