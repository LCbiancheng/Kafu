const {readSource,sourcePath}=require('./paths.cjs');
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const T=1800000000000;
for(const folder of ['check','review']){
 const scope=vm.createContext({Date:{now:()=>T+10050,parse:Date.parse}});const source=readSource(folder,'take.js');const start=source.indexOf('// BEGIN QUEUE SELECTION'),end=source.indexOf('// END QUEUE SELECTION');assert(start>=0&&end>start);vm.runInContext(source.slice(start,end)+'\nglobalThis.GrabAssistantQueueSelection=QueueSelection;',scope);
 const Selection=scope.GrabAssistantQueueSelection;
 const snapshot=(items,at=T+10050)=>({items,receivedAt:at,requestedAt:at-50});
 const item=(id,fields={})=>({id,ticketNo:id,assignedAdminId:null,...fields});
 function fresh(){const drops=[],notes=[];const q=new Selection({note:(phase,v)=>notes.push({phase,...v}),onDrop:c=>drops.push(c.number)});q.update(snapshot([],T+50));return{q,drops,notes};}
 for(const fields of [{createdAt:T-3600000,waitSeconds:1},{createdAt:T-3600000},{},{createdAt:Math.floor(T/1000)}]){
  const {q}=fresh();q.update(snapshot([item('A',fields)]));assert.equal(q.pending.number,'A');assert.equal(q.candidates.size,1);
 }
 let {q}=fresh();q.update(snapshot([item('A',{enqueuedAt:T+10000}),item('B',{enqueuedAt:T+10000})]));assert.equal(q.pending.number,'A');assert.equal(q.candidates.size,2);q.attempted(q.pending);assert.equal(q.target(T+10100).number,'B');q.attempted(q.pending);assert.equal(q.target(T+10200),null);q.update(snapshot([item('A'),item('B')],T+10300));assert.equal(q.pending,null);
 ({q}=fresh());q.update(snapshot([{id:'A',assignedAdminId:null}]));assert.equal(q.seen.has('A'),false);q.update(snapshot([item('A')],T+10100));assert.equal(q.pending.number,'A');
 q=new Selection();q.update(snapshot([item('OLD')]));q.update(snapshot([item('OLD')],T+10100));assert.equal(q.pending,null);
 ({q}=fresh());q.update(snapshot([item('ASSIGNED',{assignedAdminId:10})]));assert.equal(q.pending,null);
 ({q}=fresh());q.update(snapshot([item('OLD',{enqueuedAt:T-180000})]));assert.equal(q.pending,null);
 ({q}=fresh());q.update(snapshot([item('A'),item('B',{enqueuedAt:T+9990})]));assert.equal(q.candidates.size,2);assert(q.pending);
 ({q}=fresh());q.update(snapshot([item('A')]));q.update(snapshot([],T+10100));assert.equal(q.pending,null);assert.equal(q.candidates.size,1);q.update(snapshot([item('A')],T+10200));assert.equal(q.pending.number,'A');
 ({q}=fresh());q.update(snapshot([item('A')]));q.pending.waitingOnDialog=true;q.pending.deadline=Infinity;assert.equal(q.target(T+50000).number,'A');assert.equal(q.target(T+140051),null);
 ({q}=fresh());q.update(snapshot([item('A')]));assert.equal(q.target(T+18100),null);
 ({q}=fresh());q.update(snapshot([item('A'),{id:'B',ticketNo:'A',assignedAdminId:null}]));assert.equal(q.pending,null);q.update(snapshot([item('A')],T+10100));assert.equal(q.pending.number,'A');
 ({q}=fresh());q.update(snapshot([item('A'),{id:'A',ticketNo:'OTHER',assignedAdminId:null}]));assert.equal(q.pending,null);
 const {q:held,drops}=fresh();held.update(snapshot([item('A')]));held.pending.reserved=true;held.clear('切换队列');assert.equal(held.candidates.size,0);assert.deepEqual(drops,['A']);
 console.log(folder,'PASS 新入队旧创建时间、缺失时间、秒级时间、同批多单、编号补全、启动基线、分配状态、过期、临时快照消失、重复编号、顺序推进及释放');
}
