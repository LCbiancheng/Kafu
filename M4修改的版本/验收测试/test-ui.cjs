const {readSource,sourcePath}=require('./paths.cjs');
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
async function test(folder,oldPage=false){
 const ids=[...readSource(folder,'popup.html').matchAll(/id="([^"]+)"/g)].map(x=>x[1]),elements={};
 for(const id of ids)elements[id]={textContent:'',checked:false,disabled:false,handlers:{},addEventListener(type,fn){this.handlers[type]=fn;}};
 const expected=folder==='check'?1:2,tab=folder==='check'?'check':'review';let copied='';
 const report={status:'watching',tab,contentVersion:oldPage?undefined:'4.0.1',lastAttemptAt:Date.now(),lastSuccessAt:Date.now(),baselineCount:2,queueCount:3,unassignedCount:1,pendingCount:1};
 const scope=vm.createContext({URL,Date,JSON,Intl,Map,Set,Object,Number,document:{getElementById:id=>{assert(elements[id],id);return elements[id];}},location:{href:'chrome-extension://test/popup.html'},setTimeout:()=>1,clearTimeout(){},navigator:{clipboard:{writeText:async text=>{copied=text;}}},chrome:{runtime:{getManifest:()=>({version:'4.0.1'}),sendMessage:async()=>({tabId:expected})},storage:{local:{get:async defaults=>({...defaults,recentActivity:[{at:Date.now(),phase:'confirmed',ticketNo:'TEST',reason:'接手成功'}]})},onChanged:{addListener(){}}},tabs:{query:async()=>[{id:1,url:'https://kefu.ttzzaaww.shop/admin/queue?tab=check',lastAccessed:10},{id:2,url:'https://kefu.ttzzaaww.shop/admin/queue?tab=review',lastAccessed:20}],onUpdated:{addListener(){}},connect:id=>{assert.equal(id,expected);return{onMessage:{addListener:fn=>fn(report)},onDisconnect:{addListener(){}},disconnect(){}};}}}});
 for(const name of ['scope.js','popup.js'])vm.runInContext(readSource(folder,name),scope);
 for(let i=0;i<30;i++)await Promise.resolve();
 assert.match(elements['build-version'].textContent,/4\.0\.1/);assert.equal(elements.auto.checked,true);
 assert.match(elements['monitor-state'].textContent,oldPage?/版本不一致/:/正在监控/);
 assert.match(elements['monitor-detail'].textContent,/队列返回 3 单/);
 await elements['copy-activity'].handlers.click();assert.equal(JSON.parse(copied).version,'4.0.1');assert.match(elements['activity-status'].textContent,/已复制/);
}
(async()=>{for(const folder of ['check','review']){await test(folder);await test(folder,true);}console.log('PASS 两个弹窗只连接自己的队列、4.0.1版本显示、旧网页提醒、队列统计与运行记录复制');})().catch(e=>{console.error(e);process.exitCode=1;});
