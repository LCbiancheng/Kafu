const assert=require('node:assert/strict'),{fixture,T}=require('./fixture.cjs');
const item=id=>({id,ticketNo:id,assignedAdminId:null,createdAt:T-3600000});
(async()=>{
 const timings={};let folders=['review'];try{require('./paths.cjs').readSource('review-before','take.js');folders.unshift('review-before');}catch{}
 for(const folder of folders){
  const f=fixture(folder,'review');await f.ready();await f.advance(1000);const at=f.now();f.snapshot([item('NEW')]);f.add('NEW');await f.mutate();await f.advance(3300);assert.equal(f.clicks.length,1);timings[folder]=f.clicks[0].at-at;
  const count=f.requests.length;for(let i=0;i<50;i++)await f.mutate();await f.advance(100);assert.equal(f.requests.length,count);
 }
 assert(timings.review<100);if(timings['review-before']!=null)assert(timings['review-before']>2500);
 let f=fixture('review');await f.ready();f.add('LAG');await f.mutate();await f.advance(100);assert.equal(f.clicks.length,0);f.snapshot([item('LAG')]);await f.advance(400);assert.equal(f.clicks.length,1);
 f=fixture('review');await f.ready();f.add('ABSENT');await f.mutate();await f.advance(1500);assert.equal(f.clicks.length,0);assert.equal(f.requests.length,4);for(let i=0;i<20;i++)await f.mutate();await f.advance(100);assert.equal(f.requests.length,4);
 f=fixture('review');await f.ready();f.http(429,'120');await f.event();await f.advance(100);const count=f.requests.length;f.add('LIMITED');await f.mutate();await f.advance(2000);assert.equal(f.requests.length,count);assert.equal(f.clicks.length,0);
 f=fixture('review','review',[item('OLD')]);f.add('OLD');await f.ready();await f.mutate();await f.advance(500);assert.equal(f.clicks.length,0);assert.equal(f.requests.length,1);
 f=fixture('review');await f.ready();f.snapshot([{...item('TAKEN'),assignedAdminId:9}]);f.add('TAKEN');await f.mutate();await f.advance(500);assert.equal(f.clicks.length,0);assert.equal(f.requests.length,2);
 f=fixture('review');await f.ready();f.snapshot([item('DUP')]);f.add('DUP');f.add('DUP',{key:'other'});await f.mutate();await f.advance(500);assert.equal(f.clicks.length,0);assert.equal(f.requests.length,1);
 f=fixture('review','check');await f.ready();f.snapshot([item('WRONG')]);f.add('WRONG');await f.mutate();await f.advance(1000);assert.equal(f.requests.length,0);
 console.log('PASS 无即时事件时DOM出现至点击：模拟旧版',timings['review-before'],'ms，新版',timings.review,'ms；真实新行才触发、API短暂滞后有限补查、无关DOM不额外查询、启动旧单不点、已分配/重复/跨队列不点、限流不绕过');
})().catch(e=>{console.error(e);process.exitCode=1;});
