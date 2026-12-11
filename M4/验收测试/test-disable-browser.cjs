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
 const ids={};for(const tab of ['check','review'])ids[tab]=(await call('Extensions.loadUnpacked',{path:source(tab)})).id;
 const pageInfo={};for(const tab of ['check','review']){
  const info=await until(async()=>(await call('Target.getTargets')).targetInfos.find(t=>t.type==='page'&&t.url.includes('/admin/queue?tab='+tab)),Boolean);
  pageInfo[tab]={targetId:info.targetId,session:await until(()=>Promise.resolve(pages.get(info.targetId)),Boolean)};
 }
 await until(()=>Promise.resolve(new Set(requests.map(r=>r.tab)).size),n=>n===2);await sleep(4200);
 const manager=await call('Target.createTarget',{url:'chrome://extensions/'}),managerSession=await until(()=>Promise.resolve(pages.get(manager.targetId)),Boolean);
 await until(()=>evaluate(managerSession,'typeof chrome.management?.setEnabled'),x=>x==='function');
 const disable=async tab=>{await evaluate(managerSession,`new Promise((resolve,reject)=>chrome.management.setEnabled('${ids[tab]}',false,()=>{const e=chrome.runtime.lastError;e?reject(Error(e.message)):resolve(true)}))`);assert.equal(await evaluate(managerSession,`new Promise(r=>chrome.management.get('${ids[tab]}',info=>r(info.enabled)))`),false);};
 const firstStop=Date.now();await disable('check');await sleep(4600);
 assert.equal(requests.filter(r=>r.tab==='check'&&r.at>firstStop+500).length,0,'disabled check must not query');
 assert(requests.some(r=>r.tab==='review'&&r.at>firstStop+500),'disabling check must not stop active review');
 const secondStop=Date.now();await disable('review');await sleep(8500);
 const reports=[];for(const tab of ['check','review']){
  const stoppedAt=tab==='check'?firstStop:secondStop;const after=requests.filter(r=>r.tab===tab&&r.at>stoppedAt+500);assert.equal(after.length,0,tab+' residual queries after disable');
  const session=pageInfo[tab].session;
  await evaluate(session,"window.__forwarded=0;window.addEventListener('message',e=>{if(e.data?.grabAssistant?.startsWith('queue-event-'))__forwarded++;});window.dispatchEvent(new CustomEvent('kefu:live',{detail:{type:'queue'}}));");await sleep(120);
  assert.equal(await evaluate(session,'__forwarded'),0,'MAIN live bridge must detach');
  if(tab==='review')assert(await evaluate(session,"Function.prototype.toString.call(window.confirm).includes('[native code]')"),'native confirm restored');
  reports.push({tab,extensionDisabledConfirmed:true,oldPageRemainsOpen:true,queriesAfterDisable:after.length,liveBridgeDetached:true,reviewConfirmRestored:tab==='review'});
 }
 const remaining=(await call('Target.getTargets')).targetInfos.filter(t=>Object.values(ids).some(id=>t.url.startsWith('chrome-extension://'+id+'/')));assert.equal(remaining.length,0,'disabled background/offscreen views must be gone');
 const errs=await evaluate(managerSession,`(async()=>{const info=await new Promise(r=>chrome.developerPrivate.getExtensionsInfo({includeDisabled:true,includeTerminated:true},r));return info.filter(x=>${JSON.stringify(Object.values(ids))}.includes(x.id)).map(x=>({name:x.name,runtimeErrors:x.runtimeErrors,manifestErrors:x.manifestErrors}));})()`);
 for(const info of errs){assert.deepEqual(info.runtimeErrors,[]);assert.deepEqual(info.manifestErrors,[]);}assert.deepEqual(exceptions,[]);
 const result={version:'4.5.10',realChrome:true,onlyLocalMockWebsite:true,reports,onePluginStopDoesNotStopOther:true,backgroundAndOffscreenViewsAfterDisable:remaining.length,exceptions,chromeErrors:errs};
 fs.writeFileSync(path.join(profile,'disable-results.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));console.log('Report:',path.join(profile,'disable-results.json'));
})().catch(e=>{console.error(e);console.error('EXCEPTIONS',JSON.stringify(exceptions));process.exitCode=1;}).finally(()=>{ws?.close();browser?.kill('SIGTERM');server?.closeAllConnections();server?.close();fs.closeSync(log);});
