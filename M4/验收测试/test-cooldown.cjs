const assert=require('node:assert/strict'),{fixture}=require('./fixture.cjs');
function storage(){const saved={};return{saved,local:{get:async defaults=>({...defaults,...saved}),set:async values=>Object.assign(saved,values)}};}
const channels=[];class Bus{constructor(name){this.name=name;channels.push(this);}postMessage(data){for(const c of channels)if(c!==this&&c.name===this.name)c.onmessage?.({data:structuredClone(data)});}}
(async()=>{
 const aStore=storage(),bStore=storage(),a=fixture('check','check',[],undefined,{storage:aStore,BroadcastChannel:Bus}),b=fixture('review','review',[],undefined,{storage:bStore,BroadcastChannel:Bus});await a.ready();await b.ready();await a.advance(500);a.http(429);await a.event();
  // 轮询 0.5 秒后事件查询返回更慢，等待限流记录真正写入再断言
  for(let i=0;i<20&&!a.notes.some(x=>x.phase==='query-failed');i++)await a.advance(100);assert(a.monitor().nextAttemptAt-a.now()>=59000);assert(b.monitor().nextAttemptAt-b.now()>=59000);assert(aStore.saved.sharedCooldownUntil);assert.equal(aStore.saved.sharedCooldownUntil,bStore.saved.sharedCooldownUntil);
 const n=b.requests.length;b.add('NEW');await b.mutate();for(let i=0;i<20;i++){await b.event();await b.advance(50);}assert.equal(b.requests.length,n);assert.equal(b.clicks.length,0);
 const restored=fixture('review','review',[],undefined,{storage:bStore});await restored.ready();assert.equal(restored.requests.length,0);assert.equal(restored.monitor().status,'throttled');
 let f=fixture('check');await f.ready();await f.advance(500);f.http(429);f.body({message:'请求频繁，请120秒后重试'});await f.event();
 for(let i=0;i<20&&!f.notes.some(x=>x.phase==='query-failed');i++)await f.advance(100);assert(f.monitor().nextAttemptAt-f.now()>=119000);
 f=fixture('check');await f.ready();await f.advance(500);f.http(429);f.body({retryAfterSeconds:180});await f.event();for(let i=0;i<20&&!f.notes.some(x=>x.phase==='query-failed');i++)await f.advance(100);assert(f.monitor().nextAttemptAt-f.now()>=179000);
 f=fixture('check');await f.ready();await f.advance(500);f.http(429,'240');f.body({retryAfterSeconds:30});await f.event();for(let i=0;i<20&&!f.notes.some(x=>x.phase==='query-failed');i++)await f.advance(100);assert(f.monitor().nextAttemptAt-f.now()>=239000);
 f=fixture('check');await f.ready();await f.advance(500);f.pauseClaims('操作频繁，请稍后再试');assert(f.monitor().nextAttemptAt-f.now()>=60000);
 console.log('PASS 429 absent Retry-After waits60s; explicit body/header longer durations honored; two plugins share cooldown; refresh restores cooldown; events and DOM never bypass');
})().catch(e=>{console.error(e);process.exitCode=1;});
