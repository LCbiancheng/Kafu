const {fixture}=require('./fixture.cjs'),{readSource}=require('./paths.cjs'),assert=require('node:assert/strict');
(async()=>{
 for(const folder of ['check','review']){
  const manifest=JSON.parse(readSource(folder,'manifest.json'));
  assert.equal(manifest.version,folder==='review'?'4.0.2':'4.0.1');assert(!manifest.content_scripts.some(x=>x.js.includes('queue-selection.js')));
  // Reproduce the screenshot's missing constructor and cover a conflicting/non-constructible global.
  for(const legacyGlobal of [undefined,{},()=>{}]){
   const f=fixture(folder,folder,[],legacyGlobal);await f.ready();assert.equal(f.monitor().status,'watching');
   const number='BOOT-'+folder;f.snapshot([{id:number,ticketNo:number,assignedAdminId:null}]);f.add(number);await f.event();await f.advance(100);assert.equal(f.clicks.length,1);assert.equal(f.arms[0],number);
  }
 }
 console.log('PASS 无独立队列模块、缺失/损坏/不可构造全局变量时，两套插件均完成启动、查单和打开验证');
})().catch(e=>{console.error(e);process.exitCode=1;});
