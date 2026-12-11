const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process'),assert=require('node:assert/strict');
const root=process.env.KAFU_TEST_ROOT||path.resolve(__dirname,'..'),profile=fs.mkdtempSync('/tmp/kafu-453-chrome-'),log=fs.openSync(path.join(profile,'chrome.log'),'w');
const source=tab=>fs.existsSync(path.join(root,tab))?path.join(root,tab):path.join(root,tab==='check'?'需核对':'待审核');
let browser,server;const requests=[];const https=require('node:https'),{execFileSync}=require('node:child_process');
execFileSync('/usr/bin/openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',path.join(profile,'key.pem'),'-out',path.join(profile,'cert.pem'),'-days','1','-subj','/CN=kefu.ttzzaaww.shop'],{stdio:'ignore'});

const sleep=ms=>new Promise(r=>setTimeout(r,ms));let ws,seq=0;const pending=new Map(),hooks=new Map(),exceptions=[],nativePrompts=[];
function on(name,fn){hooks.set(name,[...(hooks.get(name)||[]),fn]);}
function call(method,params={},sessionId){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('Timeout '+method));},15000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));});}
async function evaluate(sessionId,expression){const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},sessionId);if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;}
async function until(fn,test,ms=10000){const end=Date.now()+ms;let value;do{value=await fn();if(test(value))return value;await sleep(80);}while(Date.now()<end);throw Error('Condition timed out: '+JSON.stringify(value));}
(async()=>{
 server=https.createServer({key:fs.readFileSync(path.join(profile,'key.pem')),cert:fs.readFileSync(path.join(profile,'cert.pem'))},(req,res)=>{
  const url=new URL(req.url,'https://kefu.ttzzaaww.shop');const api=url.pathname==='/api/admin/queue';if(api)requests.push({tab:url.searchParams.get('tab'),at:Date.now()});
  res.writeHead(200,{'Content-Type':api?'application/json':'text/html; charset=utf-8'});res.end(api?'{"items":[]}':'<!doctype html><meta charset=utf-8><title>isolated-monitor-fixture</title><p>本地模拟监控页面</p>');
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));
 browser=spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',['--headless=new','--enable-unsafe-extension-debugging','--no-first-run','--disable-background-networking','--disable-sync','--ignore-certificate-errors','--host-resolver-rules=MAP kefu.ttzzaaww.shop 127.0.0.1:'+server.address().port+', MAP * ~NOTFOUND','--proxy-server=127.0.0.1:9','--proxy-bypass-list=kefu.ttzzaaww.shop','--user-data-dir='+profile,'--remote-debugging-port=0','about:blank'],{stdio:['ignore',log,log]});
 let port;for(let i=0;i<100;i++){try{port=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').trim().split('\n');break;}catch{}await sleep(100);}assert(port);
 ws=new WebSocket('ws://127.0.0.1:'+port[0]+port[1]);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const q=pending.get(m.id);if(q){clearTimeout(q.timer);pending.delete(m.id);m.error?q.reject(Error(JSON.stringify(m.error))):q.resolve(m.result);}}else for(const fn of hooks.get(m.method)||[])Promise.resolve(fn(m.params,m.sessionId)).catch(e=>exceptions.push(String(e)));};
 const pages=new Map();
 on('Runtime.exceptionThrown',(p,s)=>exceptions.push({session:s,error:p.exceptionDetails.exception?.description||p.exceptionDetails.text}));
 on('Runtime.consoleAPICalled',(p,s)=>{if(['error','assert','warning'].includes(p.type))exceptions.push({session:s,type:p.type,text:p.args.map(x=>x.value||x.description).join(' ')});});
 on('Target.attachedToTarget',async p=>{
  if(p.targetInfo.type!=='page')return;
  const s=p.sessionId;pages.set(p.targetInfo.targetId,s);await call('Page.enable',{},s);await call('Runtime.enable',{},s);await call('Runtime.runIfWaitingForDebugger',{},s);
 });
 await call('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:true,flatten:true,filter:[{type:'page',exclude:false}]});
 const ids=[];for(const tab of ['check','review'])ids.push((await call('Extensions.loadUnpacked',{path:source(tab)})).id);await sleep(1600);
 const workers=[];for(const target of (await call('Target.getTargets')).targetInfos.filter(t=>t.type==='service_worker'&&ids.some(id=>t.url.startsWith('chrome-extension://'+id+'/')))){
  const {sessionId}=await call('Target.attachToTarget',{targetId:target.targetId,flatten:true});await call('Runtime.enable',{},sessionId);const config=await evaluate(sessionId,'({id:chrome.runtime.id,tab:grabAssistantQueue.tab,version:chrome.runtime.getManifest().version})');assert.equal(config.version,'4.5.11');await evaluate(sessionId,'globalThis.__focusEvents=[];globalThis.__originalFocus=focusTab;focusTab=tab=>{__focusEvents.push(tab.id);__originalFocus(tab);};');workers.push({...config,sessionId,targetId:target.targetId});
 }
 assert.equal(workers.length,2);const reports=[];
 const manager=await call('Target.createTarget',{url:'chrome://extensions/'}),managerSession=await until(()=>Promise.resolve(pages.get(manager.targetId)),Boolean);
 await until(()=>evaluate(managerSession,'typeof chrome.management?.setEnabled'),x=>x==='function');
 const matching=(w)=>evaluate(w.sessionId,'chrome.tabs.query({url:grabAssistantQueue.url})');
 const report=(w,id)=>evaluate(w.sessionId,`(async()=>{try{return await chrome.tabs.sendMessage(${id},{action:'getMonitorStatus'});}catch{return null;}})()`);
 for(const worker of workers){
  let tabs=await until(()=>matching(worker),x=>x.length===1);const original=tabs[0];const target=await until(async()=>(await call('Target.getTargets')).targetInfos.find(t=>t.type==='page'&&t.url===original.url),Boolean);const oldSession=await until(()=>Promise.resolve(pages.get(target.targetId)),Boolean);
  try{await until(()=>report(worker,original.id),x=>x?.status==='watching');}catch(e){console.log('START DIAG',requests,[...pages],(await call('Target.getTargets')).targetInfos);for(const [id,s]of pages){try{console.log(id,await evaluate(s,'({url:location.href,ready:document.readyState,html:document.body?.innerText})'));}catch(err){console.log(String(err));}}throw e;}assert(requests.some(r=>r.tab===worker.tab));
  // 真正重载扩展但保留原队列页：旧content context失效，新worker必须自动修复。
  const foregroundBefore=(await evaluate(worker.sessionId,'chrome.tabs.query({active:true,lastFocusedWindow:true})'))[0].id;
  const oldWorkerId=worker.targetId;
  await evaluate(managerSession,`new Promise((resolve,reject)=>chrome.management.setEnabled('${worker.id}',false,()=>{const e=chrome.runtime.lastError;e?reject(Error(e.message)):resolve(true)}))`);
  await evaluate(managerSession,`new Promise((resolve,reject)=>chrome.management.setEnabled('${worker.id}',true,()=>{const e=chrome.runtime.lastError;e?reject(Error(e.message)):resolve(true)}))`);
  const freshWorker=await until(async()=>(await call('Target.getTargets')).targetInfos.find(t=>t.type==='service_worker'&&t.url.startsWith('chrome-extension://'+worker.id+'/')&&t.targetId!==oldWorkerId),Boolean);
  worker.targetId=freshWorker.targetId;worker.sessionId=(await call('Target.attachToTarget',{targetId:freshWorker.targetId,flatten:true})).sessionId;
  await call('Runtime.enable',{},worker.sessionId);
  await until(()=>report(worker,original.id),x=>x?.status==='watching'&&x.contentVersion==='4.5.11',15000);
  const afterReload=await matching(worker);assert.equal(afterReload.length,1);assert.equal(afterReload[0].id,original.id,'repair must reuse same monitor tab');
  assert.equal((await evaluate(worker.sessionId,'chrome.tabs.query({active:true,lastFocusedWindow:true})'))[0].id,foregroundBefore,'repair must not focus');
  const recoveryLogs=await evaluate(worker.sessionId,'chrome.storage.local.get({recentActivity:[]})');assert.equal(recoveryLogs.recentActivity.filter(r=>r.phase==='monitor-recovery'&&r.version==='4.5.11').length,1,'reload must trigger exactly one automatic repair');
  // 同版本正常页面重复检查不会继续刷新。
  for(let n=0;n<3;n++)await evaluate(worker.sessionId,'ensureMonitorTab()');
  assert.equal((await evaluate(worker.sessionId,'chrome.storage.local.get({recentActivity:[]})')).recentActivity.filter(r=>r.phase==='monitor-recovery'&&r.version==='4.5.11').length,1);
  await evaluate(worker.sessionId,'globalThis.__focusEvents=[];globalThis.__originalFocus=focusTab;focusTab=tab=>{__focusEvents.push(tab.id);__originalFocus(tab);};');
  await call('Target.activateTarget',{targetId:target.targetId});const active=await evaluate(worker.sessionId,'chrome.tabs.query({active:true,lastFocusedWindow:true})');assert.equal(active[0].id,original.id);await evaluate(worker.sessionId,'__focusEvents=[]');
  // 与接单后进入详情相同：全页面跳转，原始页面继续留给用户处理工单。
  await call('Page.navigate',{url:'https://kefu.ttzzaaww.shop/admin/tickets/COMPLETED-'+worker.tab},oldSession);
  tabs=await until(()=>matching(worker),x=>x.length===1&&x[0].id!==original.id);let replacement=tabs[0];
  await until(()=>report(worker,replacement.id),x=>x?.status==='watching');
  let front=await evaluate(worker.sessionId,'chrome.tabs.query({active:true,lastFocusedWindow:true})');assert.equal(front[0].id,original.id);assert.equal((await evaluate(worker.sessionId,'__focusEvents')).length,0);assert((await evaluate(worker.sessionId,`chrome.tabs.get(${original.id})`)).url.includes('/admin/tickets/COMPLETED-'));
  // 同一队列筛选变化不会开第二个；关闭普通监控标签后只补一个后台页。
  let replacementTarget=(await call('Target.getTargets')).targetInfos.find(t=>t.type==='page'&&t.url===replacement.url);let replacementSession=pages.get(replacementTarget.targetId);
  await evaluate(replacementSession,"history.pushState({},'',location.href+'&cat=Korea')");await sleep(300);assert.equal((await evaluate(worker.sessionId,'chrome.tabs.query({url:"https://kefu.ttzzaaww.shop/admin/queue*"})')).filter(t=>new URL(t.url).searchParams.get('tab')===worker.tab).length,1);
  await call('Target.closeTarget',{targetId:replacementTarget.targetId});tabs=await until(()=>matching(worker),x=>x.length===1&&x[0].id!==replacement.id);replacement=tabs[0];await until(()=>report(worker,replacement.id),x=>x?.status==='watching');front=await evaluate(worker.sessionId,'chrome.tabs.query({active:true,lastFocusedWindow:true})');assert.equal(front[0].id,original.id);assert.equal((await evaluate(worker.sessionId,'__focusEvents')).length,0);
  // 真实弹窗脚本读到当前状态，导出包含实时报表而非只有旧事件。
  const popupTarget=await call('Target.createTarget',{url:'chrome-extension://'+worker.id+'/popup.html'});const popupSession=await until(()=>Promise.resolve(pages.get(popupTarget.targetId)),Boolean);await until(()=>evaluate(popupSession,"document.getElementById('monitor-state')?.textContent"),x=>x==='正在监控新单');
  await evaluate(popupSession,"globalThis.__copy='';navigator.clipboard.writeText=async value=>{__copy=value};document.getElementById('copy-activity').click()");const exported=JSON.parse(await until(()=>evaluate(popupSession,'__copy'),Boolean));assert.equal(exported.version,'4.5.11');assert.equal(exported.monitor.matchingTabCount,1);assert.equal(exported.monitor.tabs[0].report.contentVersion,'4.5.11');assert(exported.monitor.tabs[0].report.lastSuccessAt>0);await call('Target.closeTarget',{targetId:popupTarget.targetId});
  reports.push({tab:worker.tab,enabledCreatedQueue:true,extensionReenableAutomaticallyRepairedSameTab:true,oneAutomaticRefresh:true,detailNavigationRestored:true,originalDetailPreserved:true,closeRestored:true,categoryNoDuplicate:true,focusCalls:0,popupLiveExport:true});console.log('PASS native monitor recovery',worker.tab,JSON.stringify(reports.at(-1)));
 }
 assert.deepEqual(exceptions,[]);fs.writeFileSync(path.join(profile,'monitor-results.json'),JSON.stringify({version:'4.5.11',realChrome:true,mockedWebsite:true,reports,exceptions},null,2));console.log('PASS native monitor lifecycle and popup; report:',path.join(profile,'monitor-results.json'));
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{ws?.close();browser?.kill('SIGTERM');server?.closeAllConnections();server?.close();fs.closeSync(log);});
