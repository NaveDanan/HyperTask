import {HyperAppKitElement as Base,hyperAppKitEl as el} from './HyperAppKitDom';
import {HYPER_APP_FIELD_TYPES,type HyperAppField} from '../HyperAppKitManifest';
export function hyperAppKitForms(env:any):Record<string,CustomElementConstructor>{
  const dateText=(value:string)=>{const match=/^(\d{4})-(\d{2})-(\d{2})/.exec(value);return match?env.locale.language==='he'?`${match[3]}/${match[2]}/${match[1]}`:`${match[2]}/${match[3]}/${match[1]}`:value;};
  const parseDate=(value:string)=>{if(/^\d{4}-\d{2}-\d{2}$/.test(value))return value;const parts=value.split('/');if(parts.length!==3)return value;const [a,b,y]=parts;return `${y}-${(env.locale.language==='he'?b:a).padStart(2,'0')}-${(env.locale.language==='he'?a:b).padStart(2,'0')}`;};
  function datePicker(input:HTMLInputElement,datetime:boolean){
    const wrapper=el('div',undefined,'hyper-date-control'),button=el('button',undefined,'hyper-btn'),picker=el('div',undefined,'hyper-date-picker');button.type='button';button.append(env.ui.icon('calendar'));button.setAttribute('aria-label',env.strings.dateHint);picker.hidden=true;picker.setAttribute('role','dialog');picker.setAttribute('aria-label',env.strings.dateHint);
    let page=new Date();
    const render=()=>{
      const heading=el('div',undefined,'hyper-cluster'),previous=el('button'),next=el('button');previous.type=next.type='button';previous.append(env.ui.icon('chevron-left'));next.append(env.ui.icon('chevron-right'));previous.setAttribute('aria-label',env.strings.previous);next.setAttribute('aria-label',env.strings.next);previous.onclick=()=>{page=new Date(page.getFullYear(),page.getMonth()-1,1);render();};next.onclick=()=>{page=new Date(page.getFullYear(),page.getMonth()+1,1);render();};heading.append(previous,el('strong',new Intl.DateTimeFormat(env.locale.language==='he'?'he-IL':'en-US',{month:'long',year:'numeric'}).format(page)),next);
      const grid=el('div',undefined,'hyper-date-grid'),start=env.locale.weekStart==='sunday'?0:1,offset=(new Date(page.getFullYear(),page.getMonth(),1).getDay()-start+7)%7;
      for(let i=0;i<7;i++)grid.append(el('small',new Intl.DateTimeFormat(env.locale.language==='he'?'he-IL':'en-US',{weekday:'narrow'}).format(new Date(2026,10,1+(start+i)%7))));
      for(let i=0;i<offset;i++)grid.append(el('span'));
      for(let day=1;day<=new Date(page.getFullYear(),page.getMonth()+1,0).getDate();day++){const pick=el('button',day);pick.type='button';pick.onclick=()=>{const canonical=`${page.getFullYear()}-${String(page.getMonth()+1).padStart(2,'0')}-${String(day).padStart(2,'0')}`;input.value=dateText(canonical)+(datetime?' 12:00':'');input.dispatchEvent(new Event('input',{bubbles:true}));picker.hidden=true;button.focus();};grid.append(pick);}
      picker.replaceChildren(heading,grid);
    };
    button.onclick=()=>{picker.hidden=!picker.hidden;if(!picker.hidden){render();const above=innerHeight-wrapper.getBoundingClientRect().bottom<320;picker.style.insetBlockStart=above?'auto':'calc(100% + 8px)';picker.style.insetBlockEnd=above?'calc(100% + 8px)':'auto';picker.querySelector<HTMLButtonElement>('.hyper-date-grid button')?.focus();}};
    wrapper.onkeydown=event=>{if(event.key==='Escape'&&!picker.hidden){event.preventDefault();event.stopPropagation();picker.hidden=true;button.focus();}};
    wrapper.append(input,button,picker);return wrapper;
  }
  class HyperForm extends Base {
    render(){
      const form=el('form',undefined,'hyper-form-fields');form.noValidate=true;
      const controls:{field:HyperAppField;name:string;input:HTMLElement;get:()=>unknown;error:HTMLElement}[]=[];
      for(const field of (this.fields||[]).slice(0,12)){
        const name=field.name;if(!name)continue;const value=this.value?.[name],block=el('div',undefined,'hyper-field'),label=el('label',field.label||name),error=el('span',undefined,'hyper-field-error'),id='hyper-field-'+crypto.randomUUID();error.id=id+'-error';error.setAttribute('role','alert');error.hidden=true;
        const input=field.type==='longtext'?el('textarea'):field.type==='select'?el('select'):el('input');input.id=id;input.setAttribute('name',name);input.setAttribute('aria-describedby',error.id);label.htmlFor=id;
        let control:HTMLElement=input,get:()=>unknown=()=>input.value;
        if(['number','currency','percent'].includes(field.type)){(input as HTMLInputElement).type='number';(input as HTMLInputElement).step='any';input.setAttribute('inputmode','decimal');input.value=value===undefined?'':String(value);get=()=>input.value===''?null:Number(input.value);}
        else if(field.type==='boolean'){(input as HTMLInputElement).type='checkbox';(input as HTMLInputElement).checked=!!value;get=()=>(input as HTMLInputElement).checked;}
        else if(field.type==='select'){const select=input as HTMLSelectElement;select.append(new Option(env.strings.options,''),...(field.options||[]).map((option:string)=>new Option(option,option)));select.value=value??'';}
        else if(field.type==='multiselect'){
          const group=el('div',undefined,'hyper-cluster');group.setAttribute('role','group');group.setAttribute('aria-labelledby',id+'-label');label.id=id+'-label';
          for(const option of field.options||[]){const choice=el('input'),choiceLabel=el('label',option);choice.type='checkbox';choice.name=name;choice.value=option;choice.checked=Array.isArray(value)&&value.includes(option);choiceLabel.append(choice);group.append(choiceLabel);}
          control=group;get=()=>[...group.querySelectorAll<HTMLInputElement>('input:checked')].map(choice=>choice.value);
        }else if(field.type==='file'){
          const pick=el('button',value?env.strings.files:env.strings.selectFile,'hyper-btn');pick.type='button';pick.id=id;let selected=value??'';pick.onclick=async()=>{try{const files=await env.files.pick();if(files[0]){selected=files[0].id;pick.textContent=files[0].name;}}catch(cause){env.ui.toast(String(cause),{tone:'danger'});}};control=pick;get=()=>selected;
        }else if(field.type==='date'||field.type==='datetime'){
          (input as HTMLInputElement).type='text';input.setAttribute('inputmode','numeric');input.setAttribute('placeholder',env.strings.dateHint+(field.type==='datetime'?' HH:mm':''));input.value=value?dateText(String(value))+(field.type==='datetime'?' '+String(value).slice(11,16):''):'';
          control=datePicker(input as HTMLInputElement,field.type==='datetime');get=()=>{if(!input.value.trim())return'';const [day,time]=input.value.trim().split(/\s+/);return parseDate(day)+(field.type==='datetime'?'T'+(time||'00:00'):'');};
        }else input.value=value===undefined?'':String(value);
        if(field.required)input.setAttribute('aria-required','true');
        block.append(label,control);if(field.help)block.append(el('small',field.help,'hyper-muted'));block.append(error);form.append(block);const focus=control.matches('input,select,textarea,button')?control:control.querySelector<HTMLElement>('input,select,textarea,button')||control;focus.setAttribute('aria-describedby',error.id);controls.push({field,name,input:focus,get,error});
      }
      const actions=el('div',undefined,'hyper-cluster hyper-form-actions'),cancel=el('button',this.getAttribute('cancel-label')||env.strings.cancel,'hyper-btn'),save=el('button',this.getAttribute('submit-label')||env.strings.save,'hyper-btn');cancel.type='button';save.type='submit';save.dataset.variant='primary';cancel.onclick=()=>this.emit('hyper-cancel');actions.append(cancel,save);form.append(actions);
      form.onsubmit=event=>{
        event.preventDefault();const result:Record<string,unknown>={};let first:HTMLElement|undefined;
        for(const control of controls){const value=control.get(),registry=HYPER_APP_FIELD_TYPES[control.field.type as keyof typeof HYPER_APP_FIELD_TYPES];const code=registry?.validate(value,control.field)||(!registry?'invalidOption':undefined);control.error.hidden=!code;
          if(code){control.error.textContent=String(env.strings[code]||env.strings.required).replace('{value}',String(code==='minimum'?control.field.min??.01:control.field.max));control.input.setAttribute('aria-invalid','true');first??=control.input;}else control.input.removeAttribute('aria-invalid');result[control.name]=value;}
        if(first){(first.matches('input,select,textarea,button')?first:first.querySelector<HTMLElement>('input,select,textarea,button'))?.focus();return;}
        this.emit('hyper-submit',{value:result});
      };
      this.replaceChildren(form);
    }
  }
  class HyperCollection extends Base {
    private collection:any;private off?:()=>void;private loading=false;private query='';private selected:Record<string,string>={};private ranges:Record<string,{from?:string;to?:string}>={};
    private predicate?: (item:any)=>boolean;private decorator?: (item:any)=>any;
    get filter(){return this.predicate;}set filter(value:((item:any)=>boolean)|undefined){this.predicate=value;if(this.isConnected)this.render();}
    get decorate(){return this.decorator;}set decorate(value:((item:any)=>any)|undefined){this.decorator=value;if(this.isConnected)this.render();}
    get items(){return this.collection?.items||[];}set items(_value:any[]){console.warn('HyperAppKit: collection.items is read-only');}
    disconnectedCallback(){this.off?.();this.off=undefined;}
    render(){
      const key=this.getAttribute('collection')||'',definition=env.manifest.storage?.keys?.[key];
      if(!this.collection){if(this.loading)return;this.loading=true;this.replaceChildren(el('hyper-skeleton'));void env.store.collection(key).then((collection:any)=>{this.collection=collection;this.off=collection.subscribe(()=>{this.render();this.emit('hyper-change',{items:this.items});});this.render();}).catch((error:any)=>{this.replaceChildren(el('p',String(error),'hyper-field-error'));});return;}
      const fields:HyperAppField[]=Object.entries(definition?.fields||{}).map(([name,field])=>({...field as HyperAppField,name}));
      const titleField=this.getAttribute('item-title')||fields[0]?.name||'id',columns=(this.getAttribute('columns')||fields.map(f=>f.name).join(',')).split(','),filters=(this.getAttribute('filters')||'').split(',').filter(Boolean);
      const heading=this.getAttribute('heading'),toolbar=el('div',undefined,'hyper-collection-toolbar'),content=el('div'),add=el('button',this.getAttribute('add-label')||env.strings.add,'hyper-btn');add.type='button';add.dataset.variant='primary';add.dataset.hyperAction='add';add.onclick=()=>open();
      const open=(item?:any)=>{
        if(item&&!this.emit('hyper-open',{id:item.id},true))return;
        const opener=document.activeElement as HTMLElement|null,dialog=el('dialog',undefined,'hyper-dialog'),heading=el('h2',item?env.strings.edit:this.getAttribute('add-label')||env.strings.add),form=document.createElement('hyper-form') as Base;
        dialog.append(heading,form);this.append(dialog);form.fields=fields;form.value=item||{};
        const close=()=>{if(dialog.open)dialog.close();dialog.remove();(opener?.isConnected?opener:this.querySelector<HTMLElement>('[data-hyper-action=add]'))?.focus();};
        dialog.addEventListener('cancel',event=>{event.preventDefault();close();});form.addEventListener('hyper-cancel',close);
        form.addEventListener('hyper-submit',async(event:any)=>{try{if(item)await this.collection.update(item.id,event.detail.value);else await this.collection.add(event.detail.value);close();}catch(error){env.ui.toast(String(error),{tone:'danger'});}});
        dialog.showModal();form.querySelector<HTMLElement>('input,select,textarea,button')?.focus();
      };
      const remove=async(item:any)=>{try{if(this.getAttribute('delete')==='confirm'&&!await env.ui.confirm({heading:env.strings.deleteHeading,body:env.strings.deleteBody,confirmLabel:env.strings.remove,tone:'danger'}))return;const deletion=await this.collection.remove(item.id);env.ui.toast(env.strings.deleted,{action:{label:env.strings.undo,onClick:deletion.undo}});}catch(error){env.ui.toast(String(error),{tone:'danger'});}};
      const renderItems=()=>{
        const all=this.items;let rows=all.filter((item:any)=>(!this.predicate||this.predicate(item))&&(!this.query||Object.values(item).some(value=>String(value).toLocaleLowerCase().includes(this.query.toLocaleLowerCase())))&&Object.entries(this.selected).every(([key,value])=>!value||String(item[key])===value)&&Object.entries(this.ranges).every(([name,range])=>{if(!range.from&&!range.to)return true;if(item[name]===undefined||item[name]===null||item[name]==='')return false;const field=fields.find(field=>field.name===name),numeric=['number','currency','percent'].includes(field?.type||''),value=numeric?Number(item[name]):String(item[name]).slice(0,10);return(!range.from||value>=(numeric?Number(range.from):range.from))&&(!range.to||value<=(numeric?Number(range.to):range.to));}));
        const [sort,direction]=(this.getAttribute('sort')||'').split(':');if(sort)rows.sort((a:any,b:any)=>String(a[sort]??'').localeCompare(String(b[sort]??''),env.locale.language,{numeric:true})*(direction==='desc'?-1:1));
        if(!rows.length){const empty=el('hyper-empty');empty.setAttribute('kind',all.length?'no-results':'first-use');empty.setAttribute('heading',all.length?env.strings.noResults:this.getAttribute('empty-heading')||env.strings.firstUse);empty.setAttribute('body',all.length?env.strings.noResultsBody:this.getAttribute('empty-body')||env.strings.firstUseBody);empty.setAttribute('action-label',all.length?env.strings.clear:this.getAttribute('empty-action')||this.getAttribute('add-label')||env.strings.add);if(!all.length&&this.getAttribute('data-spec-state'))empty.setAttribute('data-spec',this.getAttribute('data-spec-state')!);empty.addEventListener('hyper-action',()=>{if(!all.length)open();else{this.query='';this.selected={};this.ranges={};this.render();}});content.replaceChildren(empty);return;}
        if(this.getAttribute('face')==='list'){
          const list=el('ul',undefined,'hyper-item-list'),meta=(this.getAttribute('item-meta')||'').split(',').filter(Boolean),badgeField=this.getAttribute('item-badge');
          for(const item of rows){const row=el('li'),copy=el('div',undefined,'hyper-item-copy'),title=el('strong');title.append(el('bdi',item[titleField]??''));copy.append(title);for(const name of meta){if(item[name]!==undefined&&item[name]!==''){const field=fields.find(f=>f.name===name);copy.append(el('small',field?.type==='date'?env.format.date(item[name]):String(item[name])));}}const decoration=this.decorator?.(item);if(badgeField&&item[badgeField]||decoration?.badge){const badge=el('hyper-badge',decoration?.badge??item[badgeField!]);if(decoration?.tone)badge.setAttribute('tone',decoration.tone);copy.append(badge);}const actions=el('div',undefined,'hyper-item-actions'),edit=el('button',env.strings.edit,'hyper-btn'),del=el('button',env.strings.remove,'hyper-btn');edit.type=del.type='button';edit.dataset.variant=del.dataset.variant='quiet';edit.dataset.hyperAction='edit';del.dataset.hyperAction='delete';edit.setAttribute('aria-label',env.strings.edit+' '+item[titleField]);del.setAttribute('aria-label',env.strings.remove+' '+item[titleField]);edit.onclick=()=>open(item);del.onclick=()=>void remove(item);actions.append(edit,del);row.dataset.hyperRecord=item.id;row.append(copy,actions);list.append(row);}content.replaceChildren(list);content.dataset.hyperCollection=key;return;
        }
        const table=el('table',undefined,'hyper-data-table'),head=el('thead'),header=el('tr');for(const name of columns)header.append(el('th',fields.find(field=>field.name===name)?.label||name));header.append(el('th',env.strings.options));head.append(header);const body=el('tbody');
        for(const item of rows){const row=el('tr');row.dataset.hyperRecord=item.id;for(const name of columns){const field=fields.find(field=>field.name===name),cell=el('td');cell.dataset.label=field?.label||name;const value=item[name];cell.append(el('bdi',field?.type==='currency'?env.format.currency(Number(value||0)):field?.type==='date'&&value?env.format.date(value):Array.isArray(value)?value.join(', '):String(value??'')));row.append(cell);}const actions=el('td'),edit=el('button',env.strings.edit,'hyper-btn'),del=el('button',env.strings.remove,'hyper-btn');edit.type=del.type='button';edit.dataset.variant=del.dataset.variant='quiet';edit.dataset.hyperAction='edit';del.dataset.hyperAction='delete';edit.setAttribute('aria-label',env.strings.edit+' '+item[titleField]);del.setAttribute('aria-label',env.strings.remove+' '+item[titleField]);edit.onclick=()=>open(item);del.onclick=()=>void remove(item);actions.append(edit,del);row.append(actions);body.append(row);}
        table.append(head,body);content.replaceChildren(table);content.dataset.hyperCollection=key;
      };
      if(heading)toolbar.append(el('h2',heading));
      const searchLabel=el('label',this.getAttribute('search-label')||env.strings.search),search=el('input');search.type='search';search.value=this.query;search.oninput=()=>{this.query=search.value;renderItems();};searchLabel.append(search);toolbar.append(searchLabel);
      for(const name of filters){const field=fields.find(field=>field.name===name);if(!field)continue;
        const registry=HYPER_APP_FIELD_TYPES[field.type as keyof typeof HYPER_APP_FIELD_TYPES];
        if(registry?.filter==='range'){
          const numeric=['number','currency','percent'].includes(field.type);
          for(const edge of ['from','to'] as const){const label=el('label',(field.label||name)+' ('+env.strings[edge]+')'),input=el('input');input.dataset.hyperFilter=name+'-'+edge;input.type=numeric?'number':'text';if(numeric)input.step='any';else input.placeholder=env.strings.dateHint;input.value=numeric?this.ranges[name]?.[edge]||'':dateText(this.ranges[name]?.[edge]||'');input.oninput=()=>{const value=numeric?input.value:parseDate(input.value);if(value&&(numeric?!Number.isFinite(Number(value)):!!HYPER_APP_FIELD_TYPES.date.validate(value,{type:'date'}))){input.setAttribute('aria-invalid','true');return;}input.removeAttribute('aria-invalid');this.ranges[name]={...this.ranges[name],[edge]:value};renderItems();};label.append(numeric?input:datePicker(input,false));toolbar.append(label);}continue;
        }
        if(!field.options)continue;const label=el('label',field.label||name),select=el('select');select.append(new Option(env.strings.all,''),...field.options.map(option=>new Option(option,option)));select.value=this.selected[name]||'';select.onchange=()=>{this.selected[name]=select.value;renderItems();};label.append(select);toolbar.append(label);
      }
      if(this.getAttribute('add-placement')!=='none')toolbar.append(add);this.replaceChildren(toolbar,content);renderItems();
    }
  }
  return {'hyper-form':HyperForm,'hyper-collection':HyperCollection};
}
