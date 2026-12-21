/** Host-owned vocabulary. Runtime, prompts, checks and launcher consume this table. */
export const HYPER_APP_ICON_COMPONENTS = {
  sun: 'Sun', moon: 'Moon', pulse: 'Activity', book: 'BookOpen', leaf: 'Leaf', bolt: 'Zap',
  chart: 'ChartNoAxesCombined', wallet: 'Wallet', check: 'CircleCheckBig', clock: 'Clock3', coffee: 'Coffee',
  target: 'Target', plane: 'Plane', music: 'Music', heart: 'Heart', box: 'Box', doc: 'FileCheck2', users: 'Users',
  grid: 'Grid2X2', flag: 'Flag', pen: 'PenLine', meeting: 'Presentation', images: 'Images', receipt: 'Receipt',
  kanban: 'Kanban', calendar: 'CalendarDays', list: 'List', home: 'House', 'map-pin': 'MapPin', star: 'Star', tag: 'Tag', briefcase: 'Briefcase',
} as const;
export const HYPER_APP_ICONS_APP = Object.keys(HYPER_APP_ICON_COMPONENTS) as [keyof typeof HYPER_APP_ICON_COMPONENTS, ...(keyof typeof HYPER_APP_ICON_COMPONENTS)[]];
export const HYPER_APP_COLORS = ['ocean', 'mint', 'berry', 'iris', 'amber', 'slate'] as const;
export const HYPER_APP_LOOKS = ['calm', 'vivid', 'photo', 'paper'] as const;
export const HYPER_APP_TONES = ['neutral', 'accent', 'success', 'warning', 'danger', 'info'] as const;
export const HYPER_APP_RTL_TIME_AXIS = 'ltr' as const;
export const HYPER_APP_KIT_VERSION = 2;
export const HYPER_APP_ICONS_KIT = [...new Set([...HYPER_APP_ICONS_APP,
  'plus','pencil','trash','search','filter','x','chevron-left','chevron-right','arrow-left','arrow-right','image','folder','file','file-text','chart-bar','chart-pie','user','bell','settings','download','upload','share','copy','external-link','refresh','undo','redo','more-horizontal','eye','eye-off','lock','circle-check','triangle-alert','info','link',
])] as const;
export const HYPER_APP_DIRECTIONAL_ICONS = ['chevron-left','chevron-right','arrow-left','arrow-right','undo','redo','external-link'] as const;
export interface HyperAppField { name?:string; type:string; label?:string; required?:boolean; min?:number; max?:number; options?:string[]; help?:string }
const empty=(value:unknown)=>value===null||value===undefined||typeof value==='string'&&!value.trim()||Array.isArray(value)&&value.length===0;
const validate=(type:string,value:unknown,field:HyperAppField):string|undefined=>{
  if(empty(value))return field.required?'required':undefined;
  if(['number','currency','percent'].includes(type)){
    const n=Number(value);if(!Number.isFinite(n))return'invalidNumber';
    if(n<(field.min??(type==='currency'&&field.required ? .01 : -Infinity)))return'minimum';
    if(n>(field.max??Infinity))return'maximum';
  }
  if(type==='date') { const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value)); if(!m||new Date(Date.UTC(+m[1],+m[2]-1,+m[3])).toISOString().slice(0,10)!==value)return'invalidDate'; }
  if(type==='datetime'&&Number.isNaN(Date.parse(String(value))))return'invalidDate';
  if(type==='select'&&field.options&&!field.options.includes(String(value)))return'invalidOption';
  if(type==='multiselect'&&(!Array.isArray(value)||field.options&&value.some(v=>!field.options!.includes(v))))return'invalidOption';
  return undefined;
};
const field=(type:string,control:string,filter:'text'|'range'|'options'|'none',sample:unknown)=>({control,cell:type,filter,sort:type==='number'||type==='currency'||type==='percent'?'numeric':'text',validate:(value:unknown,definition:HyperAppField)=>validate(type,value,definition),synthesize:(definition:HyperAppField)=>type==='select'?definition.options?.[0]??'':structuredClone(sample)});
export const HYPER_APP_FIELD_TYPES = {
  text:field('text','input','text','Example'),longtext:field('longtext','textarea','text','A longer note'),
  number:field('number','number','range',12),currency:field('currency','number','range',42.5),percent:field('percent','number','range',50),
  date:field('date','date','range','2026-12-21'),datetime:field('datetime','datetime','range','2026-12-21T12:00'),
  select:field('select','select','options',''),multiselect:field('multiselect','checkbox-group','options',[]),boolean:field('boolean','checkbox','options',false),file:field('file','file-picker','none',''),
} as const;
export const HYPER_APP_FIELD_TYPE_NAMES = Object.keys(HYPER_APP_FIELD_TYPES) as (keyof typeof HYPER_APP_FIELD_TYPES)[];
export const HYPER_APP_KIT_CLASSES = ['hyper-stack','hyper-cluster','hyper-grid','hyper-split','hyper-section','hyper-btn','hyper-field','hyper-dialog'] as const;
export const HYPER_APP_KIT_HELPERS = ['store.collection','store.value','ui.toast','ui.confirm','ui.prompt','ui.icon','ui.dialog','ui.bars','ui.isNextKey','ui.isPrevKey','format.number','format.currency','format.percent','format.date','format.dateRange','format.relative','format.duration','format.bytes','format.groupByMonth','files.list','files.read','files.pick','project.tasks','project.files','project.read','on'] as const;
const element=(tag:string,shadow:boolean,description:string,attrs:Record<string,string>,props:Record<string,string>={},events:Record<string,string>={})=>({tag,shadow,description,attrs,props,events,since:'M1'});
export const HYPER_APP_KIT = [
  element('hyper-app-shell',false,'One app frame with navigation and responsive views.',{heading:'text≤40',subtitle:'text≤90',icon:'kit icon',nav:'tabs|sidebar|none'},{},{'hyper-navigate':'{name}'}),
  element('hyper-view',false,'One named screen inside the shell.',{name:'id',label:'text≤24',icon:'kit icon'}),
  element('hyper-toolbar',false,'Wrapping toolbar with start and end actions.',{}),
  element('hyper-search',false,'Visible label, search field and clear action.',{label:'text',placeholder:'text'},{value:'string'},{'hyper-search':'{q}'}),
  element('hyper-segmented',false,'Keyboard-accessible segmented choices.',{label:'text',value:'id'},{options:'{value,label,icon?}[2..6]'},{change:'{value}'}),
  element('hyper-card',false,'An item surface, never nested cards.',{variant:'plain|raised|inset'}),
  element('hyper-stat-row',false,'One to four figures computed from saved records.',{'data-hyper-source':'storage key'},{items:'{label,value:number,format,delta?,tone?}[1..4]'}),
  element('hyper-badge',false,'Short status label with a semantic tone.',{tone:'tone'}),
  element('hyper-progress',false,'Labelled progress bar or ring.',{value:'number',max:'number',label:'text',variant:'bar|ring'}),
  element('hyper-empty',false,'First use, no results, error or unavailable state with an action.',{kind:'first-use|no-results|error|unavailable',icon:'kit icon',heading:'text≤60',body:'text≤160','action-label':'text≤32'},{},{'hyper-action':'{}'}),
  element('hyper-skeleton',false,'Quiet loading placeholder.',{variant:'list|text',rows:'number≤12'}),
  element('hyper-list',true,'Selectable items and a designed empty state.',{selectable:'flag','empty-kind':'state','empty-heading':'text','empty-body':'text','empty-action':'text'},{items:'{id,title,meta?,badge?,icon?,thumbnail?}[≤1000]'},{'hyper-select':'{id}','hyper-item-action':'{id,action}','hyper-action':'{}'}),
  element('hyper-table',true,'Sortable rows, search and filters. Stacks on narrow widths.',{search:'flag','search-label':'text','empty-heading':'text','empty-body':'text','empty-action':'text'},{columns:'{key,label,type,sortable?,align?}[1..8]',rows:'record[≤1000]',filters:'{key,label,options}[≤3]'},{'hyper-sort':'{key,dir}','hyper-row-click':'{id}','hyper-row-action':'{id,action}'}),
  element('hyper-collection',false,'Complete add/edit/delete, search, filters, inline validation and undo from declared storage fields.',{collection:'key',face:'list|table',heading:'text','add-label':'text','search-label':'text','item-title':'field','item-meta':'fields','item-badge':'field',columns:'fields',filters:'fields',sort:'field:asc|desc',delete:'undo|confirm','empty-heading':'text','empty-body':'text','empty-action':'text','data-spec-state':'id','add-placement':'none'},{items:'readonly record[]',filter:'item=>boolean',decorate:'item=>{badge?,tone?}'},{'hyper-change':'{items}','hyper-open':'{id} (cancelable)'}),
  element('hyper-form',false,'Visible labels, localized dates and inline errors; submits valid values only.',{'submit-label':'text','cancel-label':'text'},{fields:'{name,label,type,required?,min?,max?,options?,help?}[1..12]',value:'record'},{'hyper-submit':'{value}','hyper-cancel':'{}'}),
  element('hyper-chart',true,'Accessible SVG chart with labels, legend, table fallback and empty state.',{kind:'bar|line|donut',label:'text',format:'number|currency|percent'},{data:'{labels[],series:[{name,values[],tone?}][1..6]}' }),
  element('hyper-gallery',true,'Photo grid with caption editing and an included keyboard lightbox.',{ratio:'1:1|4:3|3:2','group-by':'none|day|album'},{items:'{id,src?,alt,caption?,suggested?,group?}[]'},{'hyper-open':'{id}','hyper-caption':'{id,caption}'}),
  element('hyper-lightbox',true,'Full-size image dialog with focus return, RTL keys and captions.',{index:'number'},{items:'photo[]'},{'hyper-index':'{index}','hyper-close':'{}','hyper-caption':'{id,caption}'}),
  element('hyper-file-drop',false,'A host file picker opened by a user action.',{accept:'images|documents|any',label:'text'},{},{'hyper-files':'{files}'}),
  element('hyper-icon',false,'An icon from the host vocabulary.',{name:'kit icon',size:'16|20|24','data-directional':'flag'}),
] as const;
export const HYPER_APP_KIT_TAGS = HYPER_APP_KIT.map(item=>item.tag);
export function hyperAppKitReference(_language:'he'|'en-US'='en-US') {
  return HYPER_APP_KIT.map(item=>`${item.tag} ${Object.entries(item.attrs).map(([k,v])=>`[${k}=${v}]`).join(' ')} ${Object.entries(item.props).map(([k,v])=>`.${k}:${v}`).join(' ')} ${Object.entries(item.events).map(([k,v])=>`→ ${k}${v}`).join(' ')}. ${item.description}`).join('\n')+
    '\nField types: '+HYPER_APP_FIELD_TYPE_NAMES.join(', ')+'.\nLooks: '+HYPER_APP_LOOKS.join(', ')+'.\nKit icons: '+HYPER_APP_ICONS_KIT.join(', ')+'.\nHelpers: '+HYPER_APP_KIT_HELPERS.map(name=>'hyper.'+name).join(', ')+'.';
}
export function hyperAppKitManifest(source?:string,required=false):any|null {
  if(!source){if(required)throw Error('Kit 2 apps require app.json.');return null;}
  let manifest:any;try{manifest=JSON.parse(source);}catch{if(required)throw Error('app.json must contain valid JSON.');return null;}
  if(manifest?.kit!==2){if(required)throw Error('app.json must declare kit: 2.');return null;}
  if(!manifest.storage||!manifest.storage.keys||typeof manifest.storage.keys!=='object'||Array.isArray(manifest.storage.keys))throw Error('app.json requires storage.keys.');
  for(const [key,definition] of Object.entries(manifest.storage.keys) as [string,any][]){
    if(!/^[\w-]{1,120}$/.test(key)||['__proto__','constructor','prototype'].includes(key))throw Error('Invalid storage key: '+key);
    if(!['collection','value'].includes(definition?.kind))throw Error('Unknown storage kind: '+key);
    if(definition.kind==='collection')for(const [name,field] of Object.entries(definition.fields||{}) as [string,any][]){
      if(!/^[\w-]{1,80}$/.test(name)||!HYPER_APP_FIELD_TYPE_NAMES.includes(field.type))throw Error('Unknown field type: '+key+'.'+name);
    }
  }
  return manifest;
}
