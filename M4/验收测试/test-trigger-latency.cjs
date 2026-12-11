const assert = require('node:assert/strict');
const {fixture} = require('./fixture.cjs');
const before = process.env.KAFU_COMPARE_BEFORE === '1';
const item = ticketNo => ({id:ticketNo,ticketNo,assignedAdminId:null});
const rowMutation = () => [{type:'childList',target:{},addedNodes:[{nodeType:1,matches:()=>true}]}];
(async()=>{
  for(const tab of ['check','review']){
    const folder = tab + (before ? '-before' : '');
    let f = fixture(folder,tab); await f.ready(); await f.advance(1000);
    const ticket = 'TP261208900001'; f.snapshot([item(ticket)]);
    await f.event(); await f.advance(60); // API has confirmed the target, row has not rendered.
    await f.advance(500); f.fetchDelay(800); await f.event(); // Another query is now in flight.
    const at = f.now(); f.add(ticket,{extraNumbers:['LD261208ABCDE']}); await f.mutate(rowMutation());
    await f.advance(850);
    assert.equal(f.clicks.length,1); const queryOverlapMs = f.clicks[0].at-at;
    assert(before ? queryOverlapMs>=800 : queryOverlapMs<=20);
    // 队列事件后现在有 1.6 秒高频追击窗口（约 100ms 一次，用于覆盖列表写入延迟），
    // 所以这个窗口内的查询数上限相应放宽；「不因重复触发而成倍增长」由 test-event-burst.cjs 单独约束。
    assert(f.requests.length>=3 && f.requests.length<=45,'query count should stay bounded, got '+f.requests.length);
    await f.advance(1000); assert.equal(f.clicks.length,1,'late snapshot must not reopen same ticket');
    f = fixture(folder,tab); await f.ready(); await f.advance(1000);
    await f.mutate(); // An unrelated render has just consumed the merged scan slot.
    await f.advance(1); const start=f.now(); f.add('TP261208900002',{extraNumbers:['LD261208ABCDE']});
    await f.mutate(rowMutation()); await f.advance(100);
    assert.equal(f.clicks.length,1); const newRowMs=f.clicks[0].at-start;
    assert(before ? newRowMs>=49 : newRowMs<=20);
    const queries=f.requests.length;
    for(let n=0;n<100;n++)await f.mutate([{type:'attributes',target:{closest:()=>null},attributeName:'style'}]);
    await f.advance(100); assert.equal(f.requests.length,queries,'cosmetic mutations must not add requests');
    console.log(JSON.stringify({tab,before,queryOverlapMs,newRowMs,duplicateClicks:0,requests:f.requests.length,polling:'1s'}));
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
