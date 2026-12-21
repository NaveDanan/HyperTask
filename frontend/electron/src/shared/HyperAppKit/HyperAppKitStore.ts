import {HYPER_APP_FIELD_TYPES,type HyperAppField} from '../HyperAppKitManifest';
export interface HyperAppKitStorageDefinition {version?:number;keys?:Record<string,{kind:'collection'|'value';fields?:Record<string,HyperAppField>}>}
export interface HyperAppKitStoredItem {id:string;[key:string]:unknown}
export function hyperAppKitStore(storage:{get(key:string):Promise<any>;set(key:string,value:unknown):Promise<unknown>},schema:HyperAppKitStorageDefinition={}) {
  let queue=Promise.resolve<unknown>(undefined);
  const enqueue=<T>(task:()=>Promise<T>):Promise<T>=>{const next=queue.then(task);queue=next.catch(()=>{});return next;};
  const collections=new Map<string,Promise<any>>(),values=new Map<string,any>();
  const definition=(key:string,kind:'collection'|'value')=>{
    const result=schema.keys?.[key];
    if(!result&&key.startsWith('_'))return {kind};
    if(!result||result.kind!==kind){console.warn('HyperAppKit: undeclared storage key',key);throw Error('Storage key is not declared: '+key);}
    return result;
  };
  const validate=(key:string,item:HyperAppKitStoredItem)=>{
    const fields=definition(key,'collection').fields||{};
    for(const [name,field] of Object.entries(fields)) {
      const type=HYPER_APP_FIELD_TYPES[field.type as keyof typeof HYPER_APP_FIELD_TYPES];
      const error=type?.validate(item[name],field);
      if(!type||error){console.warn('HyperAppKit: invalid field',key,name,error);throw Error('Invalid field: '+name);}
    }
    for(const name of Object.keys(item))if(name!=='id'&&!Object.hasOwn(fields,name))throw Error('Undeclared field: '+name);
  };
  return {
    collection(key:string):Promise<{readonly items:HyperAppKitStoredItem[];add(value:Record<string,unknown>):Promise<HyperAppKitStoredItem>;update(id:string,patch:Record<string,unknown>):Promise<void>;remove(id:string):Promise<{undo():Promise<void>}>;subscribe(listener:()=>void):()=>boolean}> {
      definition(key,'collection');
      if(!collections.has(key))collections.set(key,(async()=>{
        const saved=await storage.get(key);let items:HyperAppKitStoredItem[]=Array.isArray(saved)?structuredClone(saved):[];
        const subscribers=new Set<()=>void>();
        const save=async(next:HyperAppKitStoredItem[])=>{next.forEach(item=>validate(key,item));await storage.set(key,next);items=structuredClone(next);subscribers.forEach(listener=>listener());};
        return {
          get items(){return structuredClone(items);},
          add:(value:Record<string,unknown>)=>enqueue(async()=>{const item={...structuredClone(value),id:crypto.randomUUID()};await save([...items,item]);return item;}),
          update:(id:string,patch:Record<string,unknown>)=>enqueue(async()=>{if(!items.some(item=>item.id===id))throw Error('Item is unavailable.');await save(items.map(item=>item.id===id?{...item,...structuredClone(patch),id}:item));}),
          remove:(id:string)=>enqueue(async()=>{const index=items.findIndex(item=>item.id===id);if(index<0)throw Error('Item is unavailable.');const item=structuredClone(items[index]);await save(items.filter(item=>item.id!==id));return{undo:()=>enqueue(async()=>{if(items.some(row=>row.id===id))return;const next=[...items];next.splice(Math.min(index,next.length),0,item);await save(next);})};}),
          subscribe:(listener:()=>void)=>{subscribers.add(listener);return()=>subscribers.delete(listener);},
        };
      })().catch(error=>{collections.delete(key);throw error;}));
      return collections.get(key)!;
    },
    value(key:string){
      definition(key,'value');
      if(!values.has(key)){
        const subscribers=new Set<(value:unknown)=>void>();
        values.set(key,{get:()=>storage.get(key),set:(value:unknown)=>enqueue(async()=>{await storage.set(key,value);subscribers.forEach(fn=>fn(structuredClone(value)));}),subscribe:(fn:(value:unknown)=>void)=>{subscribers.add(fn);return()=>subscribers.delete(fn);}});
      }
      return values.get(key);
    },
  };
}
