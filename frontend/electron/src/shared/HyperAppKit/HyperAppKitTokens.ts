import { HYPER_APP_COLORS, type HYPER_APP_LOOKS } from '../HyperAppKitManifest';
export type HyperAppKitMode = 'light'|'dark';
export type HyperAppKitLook = typeof HYPER_APP_LOOKS[number];
export type HyperAppKitColor = typeof HYPER_APP_COLORS[number];
export const HYPER_APP_KIT_PALETTES = {
  light: { bg:'#f7f7f8',surface:'#ffffff','surface-2':'#f1f2f4','surface-sunken':'#eef0f3',text:'#1b1d22','text-muted':'#5b6170','text-subtle':'#626877',border:'#e2e4e9','border-strong':'#808691',success:'#15803d',warning:'#b45309',danger:'#c62828',info:'#1d4ed8','accent-text':'#ffffff' },
  dark: { bg:'#141518',surface:'#1c1d21','surface-2':'#232429','surface-sunken':'#18191c',text:'#ecedf0','text-muted':'#a3a7b2','text-subtle':'#8b909c',border:'#2f3137','border-strong':'#70747d',success:'#4ade80',warning:'#fbbf24',danger:'#f87171',info:'#60a5fa','accent-text':'#0f1115' },
} as const;
const accents={light:['#1464be','#057a68','#b62757','#5c42bf','#ba500d','#304259'],dark:['#55beff','#38d8ad','#ff8290','#ad97ff','#ffbf42','#84a3c1']} as const;
const rgb=(hex:string)=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
export function hyperAppContrast(a:string,b:string) {
  const luminance=(hex:string)=>rgb(hex).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
  const x=luminance(a),y=luminance(b);return(Math.max(x,y)+.05)/(Math.min(x,y)+.05);
}
const mix=(a:string,b:string,amount:number)=>'#'+rgb(a).map((v,i)=>Math.round(v*(1-amount)+rgb(b)[i]*amount).toString(16).padStart(2,'0')).join('');
/** Host snapshots contain resolved colors only. Failing contrast pairs fall back
 * together, so one host role cannot silently make another role unreadable. */
export function hyperAppKitTokens(host:Record<string,string>={},mode:HyperAppKitMode='light',look:HyperAppKitLook='calm',color:HyperAppKitColor='ocean') {
  const base:Record<string,string>={...HYPER_APP_KIT_PALETTES[mode]}, index=Math.max(0,HYPER_APP_COLORS.indexOf(color));
  base.accent=accents[mode][index];
  base.bg=look==='paper'?(mode==='light'?'#f8f7f4':'#19181a'):look==='photo'?(mode==='light'?'#f5f5f4':'#0e0f11'):mix(base.bg,base.accent,look==='vivid'?.06:.03);
  // A tinted canvas can reduce the original ink's contrast (notably amber).
  // Keep the hue and strengthen the default before accepting host overrides.
  for(let step=0;step<8&&hyperAppContrast(base.accent,base.bg)<4.6;step++)base.accent=mix(base.accent,mode==='light'?'#000000':'#ffffff',.03);
  for(let i=0;i<6;i++)base['series-'+(i+1)]=accents[mode][(index+i)%6];
  base['series-1']=base.accent;
  const values:Record<string,string>=Object.fromEntries(Object.entries(base).map(([k,v])=>['--hyper-'+k,v]));
  const defaults={...values},fallbacks:string[]=[];
  for(const [key,value] of Object.entries(host))if(Object.hasOwn(values,key)&&/^#[\da-f]{6}$/i.test(value))values[key]=value.toLowerCase();
  const rules:[string,string,number][]=[['text','surface',7],['text-muted','surface',4.5],['text-muted','surface-2',4.5],['text-muted','surface-sunken',4.5],['text-subtle','surface-sunken',4.5],['accent','bg',4.5],['accent-text','accent',4.5],...['surface','surface-2','surface-sunken','bg'].map(s=>['border-strong',s,3] as [string,string,number]),...['success','warning','danger','info'].map(s=>[s,'surface',4.5] as [string,string,number]),...Array.from({length:6},(_,i)=>['series-'+(i+1),'surface',3] as [string,string,number])];
  for(let pass=0;pass<3;pass++)for(const [ink,paper,floor] of rules) {
    const a='--hyper-'+ink,b='--hyper-'+paper;
    if(hyperAppContrast(values[a],values[b])<floor){values[a]=defaults[a];values[b]=defaults[b];fallbacks.push(ink+'/'+paper);}
  }
  return {values,fallbacks:[...new Set(fallbacks)]};
}
export function hyperAppKitTokenCss(mode:HyperAppKitMode,look:HyperAppKitLook,color:HyperAppKitColor,host?:Record<string,string>) {
  return ':root{'+Object.entries(hyperAppKitTokens(host,mode,look,color).values).map(([k,v])=>k+':'+v).join(';')+'}';
}
