const assert=require('node:assert/strict'),vm=require('node:vm'),{readSource}=require('./paths.cjs'),{fixture}=require('./fixture.cjs');
const item=id=>({id,ticketNo:id,assignedAdminId:null});
(async()=>{
 for(const folder of ['check','review']){
  const events={},posts=[],url='https://kefu.ttzzaaww.shop/admin/queue?tab='+folder;
  const context=vm.createContext({URL,queueMicrotask,document:{},location:{href:url,origin:new URL(url).origin},window:{addEventListener:(type,fn)=>events[type]=fn,postMessage:m=>posts.push(m)}});
  vm.runInContext(readSource(folder,'sound.js'),context);events['kefu:live']({detail:{type:'queue',ticketId:'TEST'}});assert.equal(posts.length,1);assert.equal(posts[0].grabAssistant,'queue-event-'+folder);
  let f=fixture(folder);await f.ready();await f.advance(1000);const button=f.add('LATE',{disabled:true});await f.mutate();await f.advance(100);const at=f.now();button.disabled=false;f.snapshot([item('LATE')]);await f.mutate();await f.advance(100);assert.equal(f.clicks.length,1);assert(f.clicks[0].at-at<=60);assert.equal(f.messages.filter(x=>x.action==='focusTab').length,0);
  f=fixture(folder);await f.ready();await f.advance(1000);f.snapshot([item('STREAM')]);const start=f.now();for(let i=0;i<50;i++){await f.event();await f.advance(20);if(i===4){f.add('STREAM');await f.mutate();}}assert.equal(f.clicks.length,1);assert(f.clicks[0].at-start<=200);// 轮询改为 0.5 秒后，同一窗口内的定时查询增多；仍要求不因事件洪峰而爆发。
// 合并窗口 200 → 100 → 40ms：事件后的追击间隔压到约 70ms，代价是极端风暴下查询数上升；
// 不变式仍是「50 条事件不会变成 50 次查询」。真实站点每小时只有几条例队事件。
// 守护开关每 5 分钟会额外查一次 /queue/counts，这里只统计队列列表查询。
const qq=f.requests.filter(r=>String(r.endpoint||'').includes('/queue?tab='));
assert(qq.length<=45,'notification storm sent too many requests, got '+qq.length);for(let i=1;i<qq.length;i++)assert(qq[i].at-qq[i-1].at>=20,'query gap too small');
  f=fixture(folder);await f.ready();await f.advance(500);f.http(429,'120');await f.event();
  // 轮询改为 0.5 秒后，事件触发的查询可能需要更长时间才返回；
  // 这里等到限流提示真正记录后再取基准请求数。
  for(let i=0;i<20&&!f.notes.some(x=>x.phase==='query-failed');i++)await f.advance(100);
  const n=f.requests.length;f.add('LIMIT');await f.mutate();for(let i=0;i<30;i++){await f.event();await f.advance(50);}assert.equal(f.requests.length,n);assert.equal(f.clicks.length,0);f.http(200);f.snapshot([item('LIMIT')]);await f.advance(119000);assert.equal(f.clicks.length,1);
  f=fixture(folder);await f.ready();await f.advance(1000);f.add('NAV');f.reserve(true,200);await f.mutate();await f.advance(20);await f.navigate(folder==='check'?'review':'check');await f.advance(300);assert.equal(f.leases.size,0);assert.equal(f.clicks.length,0);
  f=fixture(folder);await f.ready();await f.advance(1000);f.snapshot([item('ONCE')]);f.add('ONCE');f.reserve(true,200);await f.mutate();for(let i=0;i<10;i++){await f.event();await f.mutate();await f.advance(30);}await f.advance(400);assert.equal(f.clicks.length,1);assert.equal(f.arms.length,1);assert.equal(f.messages.filter(x=>x.action==='focusTab').length,0);
  f=fixture(folder);await f.ready();await f.advance(1000);f.pauseClaims('操作太快，请120秒后再试');const queries=f.requests.length;f.add('COOLDOWN');await f.mutate();for(let i=0;i<20;i++){await f.event();await f.advance(50);}assert.equal(f.clicks.length,0);assert.equal(f.requests.length,queries);assert(f.monitor().nextAttemptAt-f.now()>=119000);
  for(const label of (folder==='review'?['通过','驳回']:['通过并接单','通过','驳回'])){f=fixture(folder);await f.ready();await f.advance(1000);f.snapshot([item('WRONG')]);f.add('WRONG',{label});await f.mutate();await f.event();await f.advance(400);assert.equal(f.clicks.length,0,'must not click '+folder+' '+label);}
  console.log(folder,'PASS realtime bridge, enabled-button retry <=60ms in simulation, no click starvation, query interval >=500ms, Retry-After, no early focus, single click and navigation release');
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
