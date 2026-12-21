import { parse } from 'parse5';
import type { HyperAppCode } from '@shared/HyperAppCode';
import {hyperAppKitManifest} from '@shared/HyperAppKitManifest';
export interface HyperAppLintFinding { tier:'A'|'B'; code:string; where:string; detail:string; fix:string }
/** Deliberately narrow blocking rules. Stylistic guesses belong in warnings. */
export function hyperAppLint(app: HyperAppCode): HyperAppLintFinding[] {
  const findings: HyperAppLintFinding[] = [];
  const add = (code:string,file:string,line:number,detail:string,fix:string,tier:'A'|'B'='A') => findings.push({tier,code,where:`${file}:${line}`,detail,fix});
  const kit2=!!hyperAppKitManifest(app.files['app.json'],app.version===2);
  const namedColors=new Set(('aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen').split(' '));
  const scanStyle=(css:string,file:string,offset=0)=>{
    if(!kit2)return;
    const stripped=css.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g,value=>value.replace(/[^\n]/g,' '));
    for(const declaration of stripped.matchAll(/([\w-]+)\s*:\s*([^;{}]+)/g)){
      const property=declaration[1].toLowerCase(),value=declaration[2],line=offset+stripped.slice(0,declaration.index).split('\n').length;
      const colors=value.replace(/url\([^)]*\)/g,'');
      if(/#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\s*\(/i.test(colors)||[...colors.matchAll(/(?<![\w-])([a-z]+)(?![\w-])/gi)].some(match=>namedColors.has(match[1].toLowerCase())))add('raw-color',file,line,property+': '+value.trim(),'Use the matching --hyper-* color token.');
      if(property==='font-family'||property==='font'&&!/^(?:inherit|unset)\s*$/.test(value.trim()))add('raw-font',file,line,property,'Keep the kit font and type scale.');
      if(/^(?:left|right|margin-left|margin-right|padding-left|padding-right|border-left(?:-.+)?|border-right(?:-.+)?)$/.test(property)||['text-align','float','clear'].includes(property)&&/\b(?:left|right)\b/.test(value))add('physical-css',file,line,property+': '+value.trim(),'Use logical start/end properties and alignment.');
      if(['font-size','border-radius','box-shadow','font-weight'].includes(property)&&!value.includes('var(--hyper-')&&!/^(?:inherit|none|0)\s*$/.test(value.trim()))add(property==='box-shadow'?'raw-shadow':property==='border-radius'?'raw-radius':property==='font-weight'?'raw-weight':'raw-size',file,line,property+': '+value.trim(),'Use the kit token for this role.','B');
    }
  };
  for (const [file, text] of Object.entries(app.files)) {
    const lineAt = (index:number) => text.slice(0,index).split('\n').length;
    if (file.endsWith('.js')) {
      const stripped=text.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, token=>token.replace(/[^\n]/g,' '));
      for(const m of stripped.matchAll(/(?<![\w.])(?:(?:window|globalThis|self)\s*\.\s*)?(fetch|XMLHttpRequest|WebSocket|EventSource|localStorage|sessionStorage|indexedDB|eval)\b|\bwindow\s*\.\s*open\s*\(|\bdocument\s*\.\s*write\s*\(|\bnew\s+Function\s*\(/g)) add('banned-api',file,lineAt(m.index),m[0],'Use local code and hyper.storage, hyper.files or hyper.project.');
      for(const m of stripped.matchAll(/(?<![\w.])(?:(?:window|globalThis|self)\s*\.\s*)?(alert|confirm|prompt)\s*\(/g)) add('native-dialog',file,lineAt(m.index),m[1],`Use await hyper.ui.${m[1]==='prompt'?'prompt':'confirm'}(...) or hyper.ui.toast(...).`);
      if(kit2)for(const m of stripped.matchAll(/\.style\.(?:color|background(?:Color)?|border(?:Color)?|fill|stroke)\s*=|\.style\.(?:setProperty|cssText)\b/g))add('raw-color',file,lineAt(m.index),m[0],'Use kit components or token-based CSS classes.');
    }
    if(file.endsWith('.html')) {
      const visit=(node:any)=>{
        for(const attr of node.attrs||[]) {
          const line=node.sourceCodeLocation?.attrs?.[attr.name]?.startLine||1;
          if(/^on[a-z]+$/.test(attr.name))add('banned-api',file,line,attr.name,'Use addEventListener in a local JavaScript file.');
          if(['src','href'].includes(attr.name)&&/^(?:https?:)?\/\//i.test(attr.value))add('external-url',file,line,attr.value,'Use local resources or hyper.files.read.');
          if(attr.name==='style')scanStyle(attr.value,file,line-1);
        }
        (node.childNodes||[]).forEach(visit);
      };
      visit(parse(text,{sourceCodeLocationInfo:true}));
    }
    if(file.endsWith('.css')) {
      const stripped=text.replace(/\/\*[\s\S]*?\*\//g,token=>token.replace(/[^\n]/g,' '));
      for(const m of stripped.matchAll(/@import\b|url\(\s*['"]?(?:https?:)?\/\//gi))add('external-url',file,lineAt(m.index),m[0],'Use the host kit and local stylesheets.');
      scanStyle(text,file);
    }
  }
  return findings;
}
