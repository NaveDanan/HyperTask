import {HyperAppKitElement as Base,hyperAppKitEl as el} from './HyperAppKitDom';
export function hyperAppKitCore(env:any):Record<string,CustomElementConstructor>{
  class HyperShell extends Base {
    connectedCallback(){const start=()=>{if(!this.isConnected||this.dataset.ready)return;this.dataset.ready='true';this.render();};if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start,{once:true});else queueMicrotask(start);}
    render(){
      const views=[...this.querySelectorAll<HTMLElement>(':scope>hyper-view')];
      const header=el('header',undefined,'hyper-shell-header'),heading=el('div'),title=el('h1',this.getAttribute('heading')||''),icon=this.getAttribute('icon');
      if(icon)header.append(env.ui.icon(icon));heading.append(title);if(this.getAttribute('subtitle'))heading.append(el('p',this.getAttribute('subtitle'),'hyper-muted'));header.append(heading);
      const actions=this.querySelector('[slot=actions]');if(actions)header.append(actions);
      const nav=el('nav',undefined,'hyper-shell-nav');nav.setAttribute('aria-label',this.getAttribute('heading')||env.strings.options);
      const activate=(name:string,persist=false)=>{
        views.forEach(view=>view.hidden=view.getAttribute('name')!==name);
        [...nav.children].forEach(button=>button.setAttribute('aria-current',button.getAttribute('data-view')===name?'page':'false'));
        window.scrollTo({top:0});
        this.emit('hyper-navigate',{name});if(persist&&env.writable)void env.store.value('_view').set(name).catch(console.warn);
      };
      for(const view of views){const name=view.getAttribute('name')||'',button=el('button');button.type='button';button.dataset.view=name;const icon=view.getAttribute('icon');if(icon)button.append(env.ui.icon(icon));button.append(el('span',view.getAttribute('label')||name));button.onclick=()=>activate(name,true);nav.append(button);}
      this.prepend(header);if(this.getAttribute('nav')!=='none'&&views.length>1)header.after(nav);
      if(views[0]){activate(views[0].getAttribute('name')||'');void env.ready.then(()=>{if(env.writable)return env.store.value('_view').get().then((name:string)=>{if(views.some(view=>view.getAttribute('name')===name))activate(name);});});}
    }
  }
  class HyperEmpty extends Base {
    static observedAttributes=['heading','body','kind','action-label'];
    render(){const kind=this.getAttribute('kind')||'first-use';this.classList.add('hyper-empty-state');
      const icon=env.ui.icon(this.getAttribute('icon')||(kind==='error'?'triangle-alert':'folder'));
      const heading=el('h3',this.getAttribute('heading')||env.strings[kind==='no-results'?'noResults':kind==='error'?'error':kind==='unavailable'?'unavailable':'firstUse']);
      const body=el('p',this.getAttribute('body')||env.strings[kind==='no-results'?'noResultsBody':'firstUseBody']);
      this.replaceChildren(icon,heading,body);const action=this.getAttribute('action-label');if(action){const button=el('button',action,'hyper-btn');button.type='button';button.dataset.variant='primary';button.onclick=()=>this.emit('hyper-action');this.append(button);}
    }
  }
  class HyperSearch extends Base {
    private timer?:ReturnType<typeof setTimeout>;
    render(){const label=el('label',this.getAttribute('label')||env.strings.search),row=el('span',undefined,'hyper-cluster'),input=el('input'),clear=el('button');input.type='search';input.value=this.value||'';input.placeholder=this.getAttribute('placeholder')||'';clear.type='button';clear.setAttribute('aria-label',env.strings.clearSearch);clear.append(env.ui.icon('x'));clear.hidden=!input.value;
      input.oninput=()=>{this.values.value=input.value;clear.hidden=!input.value;clearTimeout(this.timer);this.timer=setTimeout(()=>this.emit('hyper-search',{q:input.value}),150);};clear.onclick=()=>{input.value='';this.values.value='';clear.hidden=true;this.emit('hyper-search',{q:''});input.focus();};row.append(input,clear);label.append(row);this.replaceChildren(label);}
    disconnectedCallback(){clearTimeout(this.timer);}
  }
  class HyperSegmented extends Base {
    static observedAttributes=['value'];
    render(){const row=el('div',undefined,'hyper-segmented');row.setAttribute('role','group');row.setAttribute('aria-label',this.getAttribute('label')||env.strings.options);
      const options=(this.options||[]).slice(0,6),current=this.getAttribute('value')??this.value??options[0]?.value;
      options.forEach((option:any,index:number)=>{const button=el('button',option.label);button.type='button';button.setAttribute('aria-pressed',String(option.value===current));button.onclick=()=>{this.values.value=option.value;this.setAttribute('value',option.value);this.emit('change',{value:option.value});};button.onkeydown=event=>{if(['ArrowLeft','ArrowRight'].includes(event.key)){event.preventDefault();const next=(index+(env.ui.isNextKey(event)?1:-1)+options.length)%options.length;(row.children[next] as HTMLButtonElement).click();(row.children[next] as HTMLElement).focus();}};row.append(button);});this.replaceChildren(row);}
  }
  class HyperStats extends Base {render(){const row=el('div',undefined,'hyper-stat-row');for(const item of (this.items||[]).slice(0,4)){const stat=el('div'),value=el('strong',env.format[item.format||'number']?.(Number(item.value))??String(item.value)),label=el('span',item.label,'hyper-muted');value.dataset.hyperValue=String(item.value);if(item.tone)stat.dataset.tone=item.tone;stat.append(value,label);if(item.delta!==undefined)stat.append(el('small',env.format.percent(item.delta)));row.append(stat);}this.replaceChildren(row);}}
  class HyperProgress extends Base {static observedAttributes=['value','max','label','variant'];render(){
    const value=Number(this.getAttribute('value')||0),max=Number(this.getAttribute('max')||100),ratio=max?Math.max(0,Math.min(100,value/max*100)):0,label=el('span',this.getAttribute('label')||env.format.percent(ratio));
    if(this.getAttribute('variant')==='ring'){
      const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');svg.setAttribute('viewBox','0 0 100 100');svg.setAttribute('width','96');svg.setAttribute('height','96');svg.setAttribute('role','progressbar');svg.setAttribute('aria-label',this.getAttribute('label')||env.strings.details);svg.setAttribute('aria-valuemin','0');svg.setAttribute('aria-valuemax',String(max));svg.setAttribute('aria-valuenow',String(value));
      for(const foreground of [false,true]){const circle=document.createElementNS(ns,'circle');for(const [key,v] of Object.entries({cx:50,cy:50,r:40,fill:'none',stroke:foreground?'var(--hyper-accent)':'var(--hyper-surface-2)','stroke-width':8,pathLength:100,transform:'rotate(-90 50 50)'}))circle.setAttribute(key,String(v));if(foreground)circle.setAttribute('stroke-dasharray',`${ratio} ${100-ratio}`);svg.append(circle);}
      const number=document.createElementNS(ns,'text');number.setAttribute('x','50');number.setAttribute('y','55');number.setAttribute('text-anchor','middle');number.setAttribute('fill','var(--hyper-text)');number.setAttribute('font-size','18');number.textContent=env.format.percent(ratio);svg.append(number);this.replaceChildren(svg,label);return;
    }
    const progress=el('progress');progress.max=max;progress.value=value;progress.setAttribute('aria-label',this.getAttribute('label')||env.strings.details);this.replaceChildren(label,progress);
  }}
  class HyperSkeleton extends Base {render(){this.setAttribute('role','status');this.setAttribute('aria-label',env.strings.loading);const rows=Math.min(12,Math.max(1,Number(this.getAttribute('rows')||3)));this.replaceChildren(...Array.from({length:rows},()=>el('div',undefined,'hyper-skeleton-line')));}}
  class HyperFileDrop extends Base {render(){const button=el('button',undefined,'hyper-btn');button.type='button';button.append(env.ui.icon('plus'),el('span',this.getAttribute('label')||env.strings.files));button.onclick=async()=>{try{const files=await env.files.pick();this.emit('hyper-files',{files});}catch(error){env.ui.toast(String(error),{tone:'danger'});}};this.replaceChildren(button);}}
  class HyperIcon extends Base {static observedAttributes=['name','size'];render(){const icon=env.ui.icon(this.getAttribute('name')||'grid');icon.setAttribute('width',this.getAttribute('size')||'20');icon.setAttribute('height',this.getAttribute('size')||'20');this.replaceChildren(icon);}}
  class HyperSimple extends Base {}
  return {'hyper-app-shell':HyperShell,'hyper-view':HyperSimple,'hyper-toolbar':class extends HyperSimple{},'hyper-card':class extends HyperSimple{},'hyper-badge':class extends HyperSimple{},'hyper-empty':HyperEmpty,'hyper-search':HyperSearch,'hyper-segmented':HyperSegmented,'hyper-stat-row':HyperStats,'hyper-progress':HyperProgress,'hyper-skeleton':HyperSkeleton,'hyper-file-drop':HyperFileDrop,'hyper-icon':HyperIcon};
}
