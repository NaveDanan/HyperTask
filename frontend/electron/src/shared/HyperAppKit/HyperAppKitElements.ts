import {HYPER_APP_KIT,HYPER_APP_DIRECTIONAL_ICONS} from '../HyperAppKitManifest';
import {hyperAppKitStrings,HYPER_APP_KIT_RANGE_STRINGS} from './HyperAppKitStrings';
import {hyperAppKitStore} from './HyperAppKitStore';
import {hyperAppKitFormat} from './HyperAppKitFormat';
import {hyperAppKitCore} from './HyperAppKitCore';
import {hyperAppKitForms} from './HyperAppKitForms';
import {hyperAppKitData} from './HyperAppKitData';
import {hyperAppKitGallery} from './HyperAppKitGallery';
import {hyperAppKitTokenCss} from './HyperAppKitTokens';
import {HYPER_APP_KIT_ICON_DATA} from './generated/HyperAppKitIcons';
import {hyperAppKitEl as el} from './HyperAppKitDom';
function freeze(value:any):any{if(value&&typeof value==='object'&&!Object.isFrozen(value)){Object.freeze(value);Object.values(value).forEach(freeze);}return value;}
/** Called by the host before any model-authored code or markup executes. */
export function initialize(api:any,manifest:any){
  const language=manifest.spec?.language==='he'?'he':'en-US',locale={language,dir:language==='he'?'rtl':'ltr',currency:manifest.spec?.locale?.currency||(language==='he'?'ILS':'USD'),weekStart:manifest.spec?.locale?.weekStart||(language==='he'?'sunday':'monday')} as const;
  const env:any={...api,manifest:freeze(manifest),locale,strings:{...hyperAppKitStrings(language),...HYPER_APP_KIT_RANGE_STRINGS[language]},writable:false};
  env.store=hyperAppKitStore(api.storage,manifest.storage);env.format=hyperAppKitFormat(locale);
  const icon=(name:string)=>{const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('width','20');svg.setAttribute('height','20');svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.8');svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');svg.setAttribute('aria-hidden','true');svg.setAttribute('focusable','false');if((HYPER_APP_DIRECTIONAL_ICONS as readonly string[]).includes(name))svg.dataset.directional='true';
    const data=HYPER_APP_KIT_ICON_DATA[name as keyof typeof HYPER_APP_KIT_ICON_DATA]||HYPER_APP_KIT_ICON_DATA.grid;
    for(const [tag,attrs] of data){const node=document.createElementNS(ns,tag);Object.entries(attrs).forEach(([key,value])=>node.setAttribute(key,String(value)));svg.append(node);}return svg;
  };
  const toast=(message:string,options:any={})=>{const box=el('div',undefined,'hyper-kit-toast');box.setAttribute('role','status');box.dataset.tone=options.tone||'neutral';box.append(el('span',message));let timer:ReturnType<typeof setTimeout>;if(options.action){const button=el('button',options.action.label,'hyper-btn');button.type='button';button.onclick=async()=>{clearTimeout(timer);try{await options.action.onClick();box.remove();}catch(error){box.replaceChildren(el('span',String(error)));}};box.append(button);}document.body.append(box);timer=setTimeout(()=>box.remove(),options.action?8000:4000);};
  env.ui={...api.ui,icon,toast,isNextKey:(event:KeyboardEvent)=>event.key===(locale.dir==='rtl'?'ArrowLeft':'ArrowRight'),isPrevKey:(event:KeyboardEvent)=>event.key===(locale.dir==='rtl'?'ArrowRight':'ArrowLeft')};
  env.ready=api.context().then((context:any)=>{env.writable=context.writable!==false;return context;}).catch(()=>({writable:false}));
  api.on('theme',(theme:any)=>{const style=document.getElementById('hyper-tokens');if(style)style.textContent=hyperAppKitTokenCss(theme.mode,manifest.spec?.look||'calm',theme.color||manifest.spec?.color||'ocean',theme.tokens);});
  const registry={...hyperAppKitCore(env),...hyperAppKitForms(env),...hyperAppKitData(env),...hyperAppKitGallery(env)};
  for(const entry of HYPER_APP_KIT){const constructor=registry[entry.tag];if(!constructor)throw Error('Missing kit element: '+entry.tag);if(!customElements.get(entry.tag))customElements.define(entry.tag,constructor);}
  return {...api,kit:2,manifest:env.manifest,locale,store:env.store,format:env.format,ui:env.ui};
}
