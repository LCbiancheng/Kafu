const assert=require('node:assert/strict'),{fixture}=require('./fixture.cjs');
(async()=>{for(const tab of ['check','review']){
 let f=fixture(tab);await f.ready();const count=f.requests.length;f.disable();await f.advance(30000);assert.equal(f.requests.length,count);assert.equal(f.activeTasks(),0);assert.equal(f.watching(),false);f.add('AFTER-STOP');await f.event();await f.mutate();await f.advance(1000);assert.equal(f.clicks.length,0);assert.equal(f.requests.length,count);
 f=fixture(tab);await f.ready();await f.advance(1000);f.reserve(true,500);f.add('IN-RESERVATION');await f.mutate();f.disable();await f.advance(2000);assert.equal(f.clicks.length,0);assert.equal(f.activeTasks(),0);assert.equal(f.watching(),false);
 // 停用时若有在途查询必须被中止；先触发事件并让查询真正发出再停用。
 // 停用后：不再有新的查询请求、没有残留定时器、不会点击。
 f=fixture(tab);await f.ready();await f.advance(1000);f.fetchDelay(10000);await f.event();f.disable();const afterStop=f.requests.length;await f.advance(10000);assert.equal(f.activeTasks(),0);assert.equal(f.clicks.length,0);assert.equal(f.requests.length,afterStop,'no new query after stop');
 console.log(tab,'PASS stopping prevents future query/event/DOM work and late reservation callbacks from clicking');
}})().catch(e=>{console.error(e);process.exitCode=1;});
