const {readSource,sourcePath}=require('./paths.cjs');
const assert=require('node:assert/strict');const{fixture,T}=require('./fixture.cjs');
(async()=>{
 for(const folder of ['check','review']){
  let f=fixture(folder);await f.ready();await f.advance(500);f.http(429,'120');await f.event();await f.advance(100);const limit=f.monitor().nextAttemptAt;assert(limit>=T+120000);const count=f.requests.length;for(let i=0;i<20;i++)await f.event();await f.advance(119800);assert.equal(f.requests.length,count);f.http(200);await f.advance(250);assert.equal(f.requests.length,count+1);assert.equal(f.monitor().status,'watching');
  f=fixture(folder);await f.ready();await f.advance(500);f.http(503,new Date(T+90000).toUTCString());await f.event();await f.advance(100);assert.equal(f.monitor().nextAttemptAt,T+90000);const n=f.requests.length;await f.advance(10000);await f.event();assert.equal(f.requests.length,n);
  f=fixture(folder);await f.ready();f.http(401);await f.event();await f.advance(100);assert.equal(f.monitor().status,'login');for(let i=0;i<10;i++)await f.event();assert.equal(f.requests.length,2);
  f=fixture(folder);await f.ready();f.http(500);await f.event();await f.advance(3500);const failed=f.requests.filter(x=>x.status===500);assert(failed.length>=3);assert(failed[1].at-failed[0].at>=450);assert(failed[2].at-failed[1].at>=850);
  console.log(folder,'PASS 429/503严格等待Retry-After、事件和轮询不打断、长等待不截断、登录暂停和指数退避');
 }
 const m=fixture('m4','check');await m.ready();await m.advance(500);m.http(429,'120');await m.event();await m.advance(100);const n=m.requests.length;await m.advance(500);await m.event();await m.advance(100);assert(m.requests.length>n);console.log('REPRO M4收到Retry-After=120后，后续队列事件仍可在1秒内触发新查询');
})().catch(e=>{console.error(e);process.exitCode=1;});
