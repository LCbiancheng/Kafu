const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process'),assert=require('node:assert/strict');
const root=process.env.KAFU_TEST_ROOT||path.resolve(__dirname,'..'),profile=fs.mkdtempSync('/tmp/kafu-453-chrome-'),log=fs.openSync(path.join(profile,'chrome.log'),'w');
const source=tab=>fs.existsSync(path.join(root,tab))?path.join(root,tab):path.join(root,tab==='check'?'需核对':'待审核');
let browser,server;const requests=[],visibility=[];const https=require('node:https'),{execFileSync}=require('node:child_process');
execFileSync('/usr/bin/openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',path.join(profile,'key.pem'),'-out',path.join(profile,'cert.pem'),'-days','1','-subj','/CN=kefu.ttzzaaww.shop'],{stdio:'ignore'});

const sleep=ms=>new Promise(r=>setTimeout(r,ms));let ws,seq=0;const pending=new Map(),hooks=new Map(),exceptions=[],nativePrompts=[];
function on(name,fn){hooks.set(name,[...(hooks.get(name)||[]),fn]);}
function call(method,params={},sessionId){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('Timeout '+method));},15000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));});}
async function evaluate(sessionId,expression){const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},sessionId);if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;}
async function until(fn,test,ms=10000){const end=Date.now()+ms;let value;do{value=await fn();if(test(value))return value;await sleep(80);}while(Date.now()<end);throw Error('Condition timed out: '+JSON.stringify(value));}
(async()=>{
 server=https.createServer({key:fs.readFileSync(path.join(profile,'key.pem')),cert:fs.readFileSync(path.join(profile,'cert.pem'))},(req,res)=>{
  const url=new URL(req.url,'https://kefu.ttzzaaww.shop');const api=url.pathname==='/api/admin/queue';if(url.pathname==='/fixture-state')visibility.push(url.searchParams.get('hidden'));if(api)requests.push({tab:url.searchParams.get('tab'),at:Date.now()});
  res.writeHead(200,{'Content-Type':api?'application/json':'text/html; charset=utf-8'});res.end(api?'{"items":[]}':'<!doctype html><meta charset=utf-8><title>isolated-monitor-fixture</title><p>本地模拟监控页面</p><script>fetch("/fixture-state?hidden="+document.hidden)</script>');
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));
 browser=spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',['--headless=new','--enable-unsafe-extension-debugging','--no-first-run','--disable-background-networking','--disable-sync','--enable-features=IntensiveWakeUpThrottling:grace_period_seconds/10','--ignore-certificate-errors','--host-resolver-rules=MAP kefu.ttzzaaww.shop 127.0.0.1:'+server.address().port+', MAP * ~NOTFOUND','--proxy-server=127.0.0.1:9','--proxy-bypass-list=kefu.ttzzaaww.shop','--user-data-dir='+profile,'--remote-debugging-port=0','about:blank'],{stdio:['ignore',log,log]});
 let port;for(let i=0;i<100;i++){try{port=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').trim().split('\n');break;}catch{}await sleep(100);}assert(port);
 ws=new WebSocket('ws://127.0.0.1:'+port[0]+port[1]);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const q=pending.get(m.id);if(q){clearTimeout(q.timer);pending.delete(m.id);m.error?q.reject(Error(JSON.stringify(m.error))):q.resolve(m.result);}}else for(const fn of hooks.get(m.method)||[])Promise.resolve(fn(m.params,m.sessionId)).catch(e=>exceptions.push(String(e)));};
 const ids=[];for(const tab of ['check','review'])ids.push((await call('Extensions.loadUnpacked',{path:source(tab)})).id);
 // 测量期间不附加页面或service worker调试器，避免检查动作改变隐藏计时或worker寿命。
 const began=Date.now();for(let i=0;i<9;i++){await sleep(5000);if(i===3||i===7)console.log('sample',i*5+5,'seconds, requests',requests.length);}
 const finished=Date.now(),reports=[];const targets=(await call('Target.getTargets')).targetInfos;
 for(const tab of ['check','review']){
  const q=requests.filter(r=>r.tab===tab),gaps=q.slice(1).map((r,i)=>r.at-q[i].at);const row={tab,requests:q.length,minGapMs:gaps.length?Math.min(...gaps):null,maxGapMs:gaps.length?Math.max(...gaps):null,lastQueryAgeMs:q.length?finished-q.at(-1).at:null};reports.push(row);
 }
 const versions=[];for(const target of targets.filter(t=>t.type==='service_worker'&&ids.some(id=>t.url.startsWith('chrome-extension://'+id+'/')))){
  const {sessionId}=await call('Target.attachToTarget',{targetId:target.targetId,flatten:true});await call('Runtime.enable',{},sessionId);
  const info=await evaluate(sessionId,"(async()=>{const tabs=await chrome.tabs.query({url:'https://kefu.ttzzaaww.shop/admin/*'});const tab=tabs.find(t=>grabAssistantMatchesQueue(t.url));return {version:grabAssistantQueue.version,tab:grabAssistantQueue.tab,report:tab?await chrome.tabs.sendMessage(tab.id,{action:'getMonitorStatus'}):null};})()");versions.push(info);
 }
 console.log('clock intervals',JSON.stringify(reports));
 const version=process.env.KAFU_EXPECT_VERSION||'4.5.8';if(version==='4.5.8')for(const row of reports){assert(row.requests>=8);assert(row.minGapMs>=3500,'idle queries must not exceed original4s cadence');assert(row.maxGapMs<6500,'background clock lost cadence');assert(row.lastQueryAgeMs<6500);assert.equal(versions.find(v=>v.tab===row.tab)?.report?.pollingMode,'background');}
 assert(visibility.length>=2&&visibility.every(x=>x==='true'),'queues must actually remain hidden');
 const result={version,durationMs:finished-began,noDebuggerDuringMeasurement:true,onlyLocalMockWebsite:true,acceleratedBackgroundTimerGraceSeconds:10,visibility,reports,versions};fs.writeFileSync(path.join(profile,'clock-results.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));console.log('Report:',path.join(profile,'clock-results.json'));
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{ws?.close();browser?.kill('SIGTERM');server?.closeAllConnections();server?.close();fs.closeSync(log);});
