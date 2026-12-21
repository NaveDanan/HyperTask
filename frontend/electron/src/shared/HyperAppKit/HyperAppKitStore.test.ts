import {expect,it,vi} from 'vitest';
import {hyperAppKitStore} from './HyperAppKitStore';
it('serializes CRUD and undo against the declared schema without exposing mutable records',async()=>{
  const set=vi.fn(async()=>true),store=hyperAppKitStore({get:async()=>[],set},{keys:{expenses:{kind:'collection',fields:{note:{type:'text',required:true},amount:{type:'currency',required:true}}}}});
  const expenses=await store.collection('expenses');const changed=vi.fn();expenses.subscribe(changed);
  const [one,two]=await Promise.all([expenses.add({note:'Lunch',amount:12}),expenses.add({note:'Train',amount:8})]);
  expect(expenses.items).toHaveLength(2);expect(set).toHaveBeenCalledTimes(2);
  expenses.items.pop();expect(expenses.items).toHaveLength(2);
  await expenses.update(one.id,{amount:15});const deletion=await expenses.remove(two.id);expect(expenses.items).toHaveLength(1);await deletion.undo();expect(expenses.items).toHaveLength(2);
  expect(changed).toHaveBeenCalledTimes(5);
  await expect(expenses.add({note:'Invalid',amount:0})).rejects.toThrow('Invalid field');
});
