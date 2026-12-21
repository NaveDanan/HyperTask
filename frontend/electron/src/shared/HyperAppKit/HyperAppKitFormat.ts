export interface HyperAppKitLocale {language:'he'|'en-US';dir:'rtl'|'ltr';currency:string;weekStart:'sunday'|'monday'}
export function hyperAppKitFormat(locale:HyperAppKitLocale) {
  const lang=locale.language==='he'?'he-IL':'en-US';
  const date=(value:unknown,options:Intl.DateTimeFormatOptions={dateStyle:'medium'})=>{const parsed=new Date(String(value));return Number.isNaN(+parsed)?'':new Intl.DateTimeFormat(lang,options).format(parsed);};
  return {
    number:(value:number,options:Intl.NumberFormatOptions={})=>new Intl.NumberFormat(lang,options).format(value),
    currency:(value:number)=>new Intl.NumberFormat(lang,{style:'currency',currency:locale.currency,minimumFractionDigits:2,maximumFractionDigits:2}).format(value),
    percent:(value:number)=>new Intl.NumberFormat(lang,{style:'percent',maximumFractionDigits:1}).format(value/100),date,
    dateRange:(from:string,to:string)=>new Intl.DateTimeFormat(lang,{dateStyle:'medium'}).formatRange(new Date(from),new Date(to)),
    relative:(value:number,unit:Intl.RelativeTimeFormatUnit='day')=>new Intl.RelativeTimeFormat(lang,{numeric:'auto'}).format(value,unit),
    duration:(seconds:number)=>Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0'),
    bytes:(value:number)=>{const unit=value>=1024**3?'GB':value>=1024**2?'MB':value>=1024?'KB':'B',scale=unit==='GB'?1024**3:unit==='MB'?1024**2:unit==='KB'?1024:1;return new Intl.NumberFormat(lang,{maximumFractionDigits:1}).format(value/scale)+' '+unit;},
    groupByMonth:(items:Record<string,any>[],dateField:string,options:{value?:string;label?:string}={})=>{
      const grouped=new Map<string,number>();for(const item of items){const key=String(item[dateField]||'').slice(0,7);if(/^\d{4}-\d{2}$/.test(key))grouped.set(key,(grouped.get(key)||0)+(options.value?Number(item[options.value])||0:1));}
      const keys=[...grouped.keys()].sort();return{labels:keys.map(key=>date(key+'-15',{month:'short',year:'numeric'})),series:[{name:options.label||(locale.language==='he'?(options.value?'סך הכול':'רשומות'):(options.value?'Total':'Entries')),values:keys.map(key=>grouped.get(key)!) }],axis:'time'};
    },
  };
}
