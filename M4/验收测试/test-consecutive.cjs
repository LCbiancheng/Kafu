const assert=require('node:assert/strict'),{fixture,T}=require('./fixture.cjs');
const item=(id,at=T)=>({id,ticketNo:id,assignedAdminId:null,enqueuedAt:at});
function storage(){const values=new Map();return{getItem:key=>values.get(key)||null,setItem:(key,value)=>values.set(key,value)};}
(async()=>{
 for(const folder of ['check','review']){
  for(const gap of [100,300,700,1000,2000,3000]){
   const f=fixture(folder);await f.ready();await f.advance(1000);const a=item('A',f.now());f.snapshot([a]);f.add('A');await f.event();await f.advance(600);await f.advance(gap);const b=item('B',f.now());f.snapshot([a,b]);f.add('B');await f.event();await f.advance(1200);assert(f.clicks.length>=1);const at=f.now();await f.completeQuiet();await f.advance(100);assert.deepEqual(f.clicks.map(x=>x.number),['A','B']);assert(f.clicks[1].at-at<=60);
  }
  let f=fixture(folder);await f.ready();await f.advance(1000);let a=item('A',f.now());f.snapshot([a]);f.add('A');await f.event();await f.advance(600);f.dialog(false);const b=item('B',f.now());f.add('B');await f.mutate();await f.advance(2600);const done=f.now(),q=f.requests.length;await f.completeQuiet();await f.advance(100);assert.equal(f.clicks.length,2);assert.equal(f.clicks[1].number,'B');assert(f.clicks[1].at-done<=60);assert.equal(f.requests.length,q,'resume should not send extra HTTP');assert.equal(f.notes.filter(x=>x.phase==='dom-event'&&x.ticketNo==='B').length,1);assert.equal(f.messages.filter(x=>x.action==='reserveTake'&&x.ticketNo==='B').length,1);
  f=fixture(folder);await f.ready();await f.advance(1000);a=item('A',f.now());f.snapshot([a]);f.add('A');await f.event();await f.advance(600);let two=item('B',f.now());f.snapshot([a,two]);f.add('B');await f.event();await f.advance(1200);await f.category('next');await f.advance(1200);await f.completeQuiet();await f.advance(200);assert.deepEqual(f.clicks.map(x=>x.number),['A','B']);
  f=fixture(folder);await f.ready();await f.advance(1000);a=item('A',f.now());f.snapshot([a]);f.add('A');await f.event();await f.advance(600);two=item('B',f.now());f.snapshot([a,two]);f.add('B');await f.event();await f.advance(600);f.snapshot([a]);await f.category('excludes-B');await f.advance(600);await f.completeQuiet();await f.advance(1500);assert.equal(f.clicks.filter(x=>x.number==='B').length,0,'do not bypass current filter with stale row');
  f=fixture(folder);await f.ready();await f.advance(1000);const inflight=item('INFLIGHT',f.now());f.snapshot([inflight]);f.add('INFLIGHT');f.reserve(true,200);await f.mutate();await f.advance(20);await f.category('during-reservation');await f.advance(1000);assert.equal(f.clicks.filter(x=>x.number==='INFLIGHT').length,1);assert(f.leases.has('INFLIGHT'),'old opening must settle before recovered reservation is acquired');
  const saved=storage(),leases=new Set();f=fixture(folder,folder,[],undefined,{sessionStorage:saved,leases});await f.ready();await f.advance(1000);a=item('A',f.now());f.snapshot([a]);f.add('A');await f.event();await f.advance(600);f.dialog(false);two=item('B',f.now());f.snapshot([a,two]);f.add('B');await f.event();
  // 轮询改为 1 秒：推进到 B 被选中并尝试预约（B 会先进入 row-wait）
  await f.advance(1000);
  for (let i = 0; i < 5 && !f.notes.some(x => x.ticketNo === 'B'); i++) await f.advance(1000);
  assert(f.notes.some(x => x.ticketNo === 'B'), 'B should be picked up as the next target');
  const reload=fixture(folder,folder,[{...a,assignedAdminId:8},two],undefined,{sessionStorage:saved,leases,startAt:T+6000,pageLoadAt:T+6000});reload.add('A');reload.add('B');await reload.ready();await reload.advance(100);assert.deepEqual(reload.clicks.map(x=>x.number),['B']);assert(reload.notes.some(x=>x.phase==='pending-restored'));assert.equal(reload.messages.filter(x=>x.action==='releaseTake'&&x.ticketNo==='B').length,1);
  const cold=fixture(folder,folder,[item('OLD',T-10000)]);cold.add('OLD');await cold.ready();await cold.advance(100);assert.equal(cold.clicks.length,0);
  const expired=fixture(folder,folder,[two],undefined,{sessionStorage:saved,startAt:T+130000,pageLoadAt:T+130000});expired.add('B');await expired.ready();await expired.advance(100);assert.equal(expired.clicks.length,0);
  console.log(folder,'PASS6 sequential gaps, busy-before-modal handoff <=60ms without extra HTTP, category preserves pending but respects filter, refresh restores pending/reservation, no cold-start old-order or expired replay');
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
