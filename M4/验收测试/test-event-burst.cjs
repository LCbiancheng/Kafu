// 队列事件到达时列表可能还没写入：事件后必须短时间高频追击，而不是等下一个 500ms 周期。
const assert=require('node:assert/strict'),{fixture}=require('./fixture.cjs');
(async()=>{
 for(const folder of ['check','review']){
  const f=fixture(folder);await f.ready();await f.advance(1200);
  const before=f.requests.length;
  await f.event();                       // 事件到达 → 立即查询（此时列表还是空的）
  await f.advance(60);
  const afterFirst=f.requests.length;
  assert(afterFirst>=before+1,'event must trigger an immediate query');
  // 列表现在才写入这个新单（模拟服务端几百毫秒的写入延迟）
  f.snapshot([{id:9101,ticketNo:'CHASE'+folder.toUpperCase().slice(0,3),assignedAdminId:null,queuedAt:f.now()-400}]);
  f.add('CHASE'+folder.toUpperCase().slice(0,3));
  await f.mutate();
  await f.advance(400);                  // 追击窗口内应再查一次并接手
  assert(f.requests.length>afterFirst,'must re-query inside the burst window instead of waiting 500ms');
  assert.equal(f.clicks.length,1,'must claim the ticket that appeared right after the event');
  // 追击窗口结束后不再高频查询（先走完 1.6 秒窗口）
  await f.advance(1800);
  const settled=f.requests.length;
  // 追击窗口不叠加：连续 10 个事件也只给一个窗口，不会变成 10 倍查询。
  for(let i=0;i<10;i++) await f.event();
  const burstStart=f.requests.length;
  await f.advance(1700);
  const burstQueries=f.requests.length-burstStart;
  assert(burstQueries<=45,'repeated events must not multiply the burst, got '+burstQueries+' queries in 1.7s');
  const settled2=f.requests.length;
  await f.advance(2000);
  const idle=f.requests.length-settled2;
  assert(idle<=6,'burst must stop and fall back to the normal 500ms cadence, got '+idle+' queries in 2s');
  console.log(folder,'PASS event burst: 事件后立即追击，列表延迟写入也能接住，窗口结束回到 500ms');
 }
})().catch(e=>{console.error(e.message);process.exit(1);});
