// 按用户要求：已经被别人接手的工单，即使站点标记 claimable=true 也不抢。
// 只接真正无人接手的工单。
const assert=require('node:assert/strict'),{fixture}=require('./fixture.cjs');
const order=(no,assigned,claimable,f)=>({id:9200+no.length, ticketNo:no, assignedAdminId:assigned,
  claimable, queuedAt:f.now()-1000});
(async()=>{
 for(const folder of ['check','review']){
  // A: 已被他人接手且 claimable=true → 不抢（站点允许争抢，但用户要求不抢）
  let a=fixture(folder); await a.ready(); await a.advance(1200);
  const noA='POOL'+folder.toUpperCase().slice(0,3);
  a.snapshot([order(noA,17,true,a)]); await a.advance(300);
  a.add(noA); await a.mutate(); await a.advance(1200);
  assert.equal(a.clicks.length,0,'已被他人接手的工单不得抢，即使 claimable=true');

  // B: 已被他人接手且 claimable=false → 不抢
  let b=fixture(folder); await b.ready(); await b.advance(1200);
  const noB='LOCK'+folder.toUpperCase().slice(0,3);
  b.snapshot([order(noB,17,false,b)]); await b.advance(300);
  b.add(noB); await b.mutate(); await b.advance(1200);
  assert.equal(b.clicks.length,0,'已被他人接手的工单不得抢');

  // C: 无人接手 → 必须接手（这是唯一该抢的情况）
  let c=fixture(folder); await c.ready(); await c.advance(1200);
  const noC='FREE'+folder.toUpperCase().slice(0,3);
  c.snapshot([order(noC,null,false,c)]); await c.advance(300);
  c.add(noC); await c.mutate(); await c.advance(1200);
  assert.equal(c.clicks.length,1,'无人接手的工单必须接');

  console.log(folder,'PASS 只接无人接手：已占用(无论 claimable)一律跳过，未分配才接');
 }
})().catch(e=>{console.error(e.message);process.exit(1);});
