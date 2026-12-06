const {readSource,sourcePath}=require('./paths.cjs');
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
function fixture(tab,existing=true){
 const hooks={},created=[],updated=[],focus=[],messages=[], saved={};
 const url='https://kefu.ttzzaaww.shop/admin/queue?tab='+tab;
 const rows=[{id:tab==='check'?1:2,url,windowId:4,lastAccessed:123},{id:9,url:'https://kefu.ttzzaaww.shop/admin/queue?tab='+(tab==='check'?'review':'check'),windowId:4}];
 if(!existing)rows.shift();
 const chrome={runtime:{onMessage:{addListener:fn=>hooks.message=fn},onConnect:{addListener:fn=>hooks.connect=fn},onInstalled:{addListener:fn=>hooks.install=fn},onStartup:{addListener:fn=>hooks.start=fn},sendMessage:async m=>{messages.push(m);return{};}},
  tabs:{query:async()=>rows,create:async o=>{created.push(o);return{id:8,windowId:4,...o};},update:async(id,o)=>{updated.push({id,...o});return{id,windowId:4};}},
  windows:{get:(id,fn)=>fn({state:'normal'}),update:(id,o)=>focus.push({id,...o})},
  storage:{local:{get:async defaults=>({...defaults,...saved}),set:async value=>Object.assign(saved,value)},onChanged:{addListener(){}}},offscreen:{hasDocument:async()=>true}};
 let scope;scope=vm.createContext({URL,chrome,Map,Date,location:{href:'chrome-extension://test/background.js'},importScripts:name=>vm.runInContext(readSource(tab,name),scope)});
 vm.runInContext(readSource(tab,'background.js'),scope);
 const settle=async()=>{for(let i=0;i<2000;i++)await Promise.resolve();};
 function message(data,sender){let reply;hooks.message(data,sender,x=>reply=x);return{get value(){return reply;}};}
 return{hooks,created,updated,focus,messages,message,settle,url,saved};
}
(async()=>{
 for(const tab of ['check','review']){
  let f=fixture(tab);f.hooks.install();f.hooks.start();await f.settle();assert.equal(f.created.length,0);assert.equal(f.updated.filter(x=>x.autoDiscardable===false).length,1);
  const sender={tab:{id:1,url:f.url,windowId:4}};
  assert.equal(f.message({action:'reserveTake',ticketNo:'NEW'},sender).value,true);
  assert.equal(f.message({action:'reserveTake',ticketNo:'NEW'},sender).value,false);
  assert.equal(f.message({action:'releaseTake',ticketNo:'NEW'},{tab:{id:999,url:f.url}}).value,false);
  assert.equal(f.message({action:'releaseTake',ticketNo:'NEW'},{tab:{id:1,url:'https://kefu.ttzzaaww.shop/admin/queue?tab=other'}}).value,true);
  assert.equal(f.message({action:'reserveTake',ticketNo:'NEW'},sender).value,true);
  const wrong={tab:{url:'https://kefu.ttzzaaww.shop/admin/queue?tab='+(tab==='check'?'review':'check')}};
  assert.equal(f.message({action:'reserveTake',ticketNo:'OTHER'},wrong).value,false);
  const reply=f.message({action:'recognizeArithmetic',image:'data:image/png;base64,fake'},wrong);assert.match(reply.value.error,/来源/);
  const r=f.message({action:'openMonitorQueue'},{});await f.settle();assert.equal(typeof r.value.tabId,'number');assert.equal(f.created.length,0);
  for(let i=0;i<50;i++)assert.equal(f.message({action:'recordActivity',entry:{phase:'submitted',ticketNo:'N'+i,elapsedMs:i,reason:'x'.repeat(300),authorization:'must-not-save'}},sender).value.queued,true);
  await f.settle();assert.equal(f.saved.recentActivity.length,40);assert.equal(f.saved.recentActivity[0].ticketNo,'N10');assert.equal(f.saved.recentActivity.at(-1).ticketNo,'N49');assert.equal(f.saved.recentActivity.at(-1).reason.length,160);assert.equal(f.saved.recentActivity.at(-1).authorization,undefined);
  f.message({action:'recordActivity',entry:{phase:'failed',ticketNo:'wrong'}},wrong);await f.settle();assert.equal(f.saved.recentActivity.at(-1).ticketNo,'N49');
  f=fixture(tab,false);f.hooks.install();await f.settle();assert.equal(f.created.length,1);assert.equal(f.created[0].url,f.url);assert.equal(f.created[0].active,false);assert.equal(f.updated[0].autoDiscardable,false);
 }
 console.log('PASS: 点击名额仅允许原标签页释放、切换页面后可释放、避免永久误占；运行记录串行保存不丢失、上限40条、字段截断、拒绝跨队列记录；安装/启动只打开自己的队列、已有监控页复用、并发启动不重复建页、禁用自动丢弃、跨队列请求被拒绝');
})().catch(e=>{console.error(e);process.exitCode=1;});
