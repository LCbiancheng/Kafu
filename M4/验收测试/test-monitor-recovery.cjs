const assert=require('node:assert/strict'),vm=require('node:vm'),{readSource}=require('./paths.cjs');
function fixture(tab,options={}){
 const calls=[],reloads=[],notes=[],store=options.store||{};let index=0;
 const url='https://kefu.ttzzaaww.shop/admin/queue?tab='+tab;
 const report=options.report||{contentVersion:'4.5.11',status:'watching'};
 const scope=vm.createContext({Map,Set,Promise,Number,String,Array,setTimeout,clearTimeout,
  chrome:{storage:{session:{get:async d=>({...d,...store}),set:async d=>Object.assign(store,d)}},tabs:{
   sendMessage:async(id,m)=>{calls.push({id,m});if(options.timeout)return new Promise(()=>{});if(options.error)throw Error(options.error);return options.replies?options.replies[index++]:report;},
   get:async id=>({id,url:options.latestUrl||url,status:options.latestStatus||'complete'}),reload:async id=>reloads.push(id)}}});
 vm.runInContext(readSource(tab,'monitor-recovery.js'),scope);
 const recovery=scope.grabAssistantCreateMonitorRecovery({version:'4.5.11',matches:value=>value.startsWith(url),timeoutMs:10,settleMs:0,note:(phase,fields)=>notes.push({phase,...fields})});
 return{recovery,calls,reloads,notes,store,tab:{id:7,url,status:options.status||'complete'}};
}
(async()=>{for(const tab of ['check','review']){
 for(const status of ['watching','starting','network','format','login','throttled']){const f=fixture(tab,{report:{contentVersion:'4.5.11',status}});assert.equal((await f.recovery.ensure(f.tab)).state,'healthy');assert.equal(f.reloads.length,0);assert.equal(f.calls.length,1);}
 let f=fixture(tab,{error:'Could not establish connection. Receiving end does not exist.'});
 const results=await Promise.all([f.recovery.ensure(f.tab),f.recovery.ensure(f.tab),f.recovery.ensure(f.tab)]);
 assert(results.every(r=>r.state==='reloaded'));assert.deepEqual(f.reloads,[7]);assert.equal(f.calls.length,2);
 assert.equal((await f.recovery.ensure(f.tab)).state,'blocked');assert.equal(f.reloads.length,1);
 const wake=fixture(tab,{error:'Could not establish connection. Receiving end does not exist.',store:f.store});assert.equal((await wake.recovery.ensure(wake.tab)).state,'blocked');assert.equal(wake.reloads.length,0,'worker restart must retain retry budget');
 f=fixture(tab,{status:'loading'});assert.equal((await f.recovery.ensure(f.tab)).state,'loading');assert.equal(f.calls.length,0);
 f=fixture(tab,{timeout:true});assert.equal((await f.recovery.ensure(f.tab)).state,'timeout');assert.equal(f.reloads.length,0);
 for(const report of [{contentVersion:'4.5.10',verificationBusy:true,blockingDialog:false},{contentVersion:'4.5.10',verificationBusy:false,blockingDialog:true},{contentVersion:'4.5.10'}]){f=fixture(tab,{report});assert.equal((await f.recovery.ensure(f.tab)).state,'busy');assert.equal(f.reloads.length,0);}
 f=fixture(tab,{report:{contentVersion:'4.5.10',verificationBusy:false,blockingDialog:false}});assert.equal((await f.recovery.ensure(f.tab)).state,'reloaded');assert.equal(f.reloads.length,1);
 f=fixture(tab,{replies:[undefined,{contentVersion:'4.5.11'}]});assert.equal((await f.recovery.ensure(f.tab)).state,'healthy');assert.equal(f.reloads.length,0,'document_idle grace must avoid unnecessary reload');
 for(const latestUrl of ['https://kefu.ttzzaaww.shop/admin/login','https://kefu.ttzzaaww.shop/admin/tickets/1032']){f=fixture(tab,{replies:[undefined,undefined],latestUrl});assert.equal((await f.recovery.ensure(f.tab)).state,'inactive');assert.equal(f.reloads.length,0);}
 f=fixture(tab,{error:'Cannot access contents of the page'});assert.equal((await f.recovery.ensure(f.tab)).state,'unavailable');assert.equal(f.reloads.length,0);
 f=fixture(tab);assert.equal((await f.recovery.ensure({...f.tab,url:f.tab.url.replace(tab,tab==='check'?'review':'check')})).state,'inactive');assert.equal(f.calls.length,0);
 console.log(tab,'PASS missing script reload once, concurrent requests deduped, worker restart budget, document_idle grace, healthy/network/login/rate/busy/timeout/wrong queue/detail guards');
}})().catch(e=>{console.error(e);process.exitCode=1;});
