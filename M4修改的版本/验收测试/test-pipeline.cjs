const {readSource,sourcePath}=require('./paths.cjs');
const assert=require('node:assert/strict');const{fixture,T}=require('./fixture.cjs');
const ticket=(id,extra={})=>({id,ticketNo:id,assignedAdminId:null,...extra});
(async()=>{
 for(const folder of ['check','review']){
  for(const fields of [{createdAt:T-3600000,waitSeconds:1},{createdAt:T-3600000},{}, {enqueuedAt:T+200}]){
   let f=fixture(folder);await f.ready();await f.advance(5000);f.snapshot([ticket('A',fields)]);f.add('A');await f.event();await f.advance(100);assert.deepEqual(f.clicks.map(x=>x.number),['A']);assert.equal(f.arms.length,1);
  }
  let f=fixture(folder);await f.ready();f.snapshot([ticket('A'),ticket('B')]);f.add('A');f.add('B');await f.advance(2);await f.event();await f.advance(100);assert.deepEqual(f.clicks.map(x=>x.number),['A']);await f.advance(12000);assert.equal(f.clicks.length,1);await f.complete();await f.advance(100);assert.deepEqual(f.clicks.map(x=>x.number),['A','B']);assert.equal(f.arms.length,2);
  f=fixture(folder);await f.ready();f.snapshot([{id:'A',assignedAdminId:null}]);await f.event();await f.advance(60);assert.equal(f.clicks.length,0);f.snapshot([ticket('A')]);f.add('A',{legacy:false,extraNumbers:['OTHER']});await f.event();await f.advance(100);assert.equal(f.clicks.length,1);
  f=fixture(folder);await f.ready();f.snapshot([ticket('A')]);await f.event();await f.advance(60);f.add('A');f.snapshot([ticket('A',{assignedAdminId:7})]);await f.mutate();await f.advance(100);assert.equal(f.clicks.length,0);
  f=fixture(folder);await f.ready();f.snapshot([ticket('A')]);await f.event();await f.advance(60);f.add('A');f.snapshot([]);await f.mutate();await f.advance(100);assert.equal(f.clicks.length,0);f.snapshot([ticket('A')]);await f.event();await f.advance(100);assert.equal(f.clicks.length,1);
  f=fixture(folder,folder==='review'?'review':'check',[ticket('OLD')]);f.add('OLD');await f.ready();await f.event();await f.advance(100);assert.equal(f.clicks.length,0);
  f=fixture(folder);await f.ready();f.snapshot([ticket('A')]);f.add('A');f.add('A',{key:'DUP'});await f.event();await f.advance(100);assert.equal(f.clicks.length,0);
  f=fixture(folder);await f.ready();f.snapshot([ticket('A')]);f.add('A');f.reserve(true,200);await f.event();await f.advance(70);await f.navigate(folder==='check'?'review':'check');await f.advance(250);assert.equal(f.leases.size,0);assert.equal(f.clicks.length,0);
  f=fixture(folder);await f.ready();f.snapshot([ticket('A')]);f.add('A');f.busy(true);await f.event();await f.advance(100);assert.equal(f.clicks.length,0);f.busy(false);await f.mutate();await f.advance(500);assert.equal(f.clicks.length,1);
  console.log(folder,'PASS 新入队误筛选修复、同批多单依次处理、已有弹窗不打断、编号补全、样式变更、后台被接手/消失不误点、重复编号、切换释放、验证忙时不裸点');
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
