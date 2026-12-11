const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process'),assert=require('node:assert/strict');
const root=process.env.KAFU_TEST_ROOT||path.resolve(__dirname,'..'),profile=fs.mkdtempSync('/tmp/kafu-453-chrome-'),log=fs.openSync(path.join(profile,'chrome.log'),'w');
const source=tab=>fs.existsSync(path.join(root,tab))?path.join(root,tab):path.join(root,tab==='check'?'需核对':'待审核');
const browser=spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',['--headless=new','--enable-unsafe-extension-debugging','--no-first-run','--disable-background-networking','--disable-sync','--proxy-server=127.0.0.1:9','--proxy-bypass-list=<-loopback>','--user-data-dir='+profile,'--remote-debugging-port=0','about:blank'],{stdio:['ignore',log,log]});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));let ws,seq=0;const pending=new Map(),hooks=new Map(),exceptions=[],nativePrompts=[];
function on(name,fn){hooks.set(name,[...(hooks.get(name)||[]),fn]);}
function call(method,params={},sessionId){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('Timeout '+method));},15000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));});}
async function evaluate(sessionId,expression){const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},sessionId);if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;}
async function until(fn,test,ms=10000){const end=Date.now()+ms;let value;do{value=await fn();if(test(value))return value;await sleep(80);}while(Date.now()<end);throw Error('Condition timed out: '+JSON.stringify(value));}
(async()=>{
 let port;for(let i=0;i<100;i++){try{port=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').trim().split('\n');break;}catch{}await sleep(100);}assert(port);
 ws=new WebSocket('ws://127.0.0.1:'+port[0]+port[1]);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
 ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const q=pending.get(m.id);if(q){clearTimeout(q.timer);pending.delete(m.id);m.error?q.reject(Error(JSON.stringify(m.error))):q.resolve(m.result);}}else for(const fn of hooks.get(m.method)||[])Promise.resolve(fn(m.params,m.sessionId)).catch(e=>exceptions.push(String(e)));};
 on('Page.javascriptDialogOpening',async(p,s)=>{nativePrompts.push(p.message);await call('Page.handleJavaScriptDialog',{accept:false},s);});
 on('Runtime.exceptionThrown',(p,s)=>exceptions.push({session:s,error:p.exceptionDetails.exception?.description||p.exceptionDetails.text}));
 const ids=[];for(const tab of ['check','review'])ids.push((await call('Extensions.loadUnpacked',{path:source(tab)})).id);await sleep(1600);
 const workers=[];
 for(const target of (await call('Target.getTargets')).targetInfos.filter(t=>t.type==='service_worker'&&ids.some(id=>t.url.startsWith('chrome-extension://'+id+'/')))){
  const {sessionId}=await call('Target.attachToTarget',{targetId:target.targetId,flatten:true});await call('Runtime.enable',{},sessionId);
  const config=await evaluate(sessionId,'({id:chrome.runtime.id,tab:grabAssistantQueue.tab,version:chrome.runtime.getManifest().version})');assert.equal(config.version,'4.5.10');
  await evaluate(sessionId,'globalThis.__focusEvents=[];globalThis.__originalFocus=focusTab;focusTab=tab=>{__focusEvents.push({tabId:tab.id,at:Date.now()});__originalFocus(tab);};');workers.push({...config,sessionId});
 }
 assert.equal(workers.length,2);
 const image='data:image/png;base64,'+fs.readFileSync(path.join(__dirname,'question.png')).toString('base64');
 const reports=[];
 const cases=[['check','success'],['review','success'],['check','consecutive'],['check','captcha-failed'],['check','taken'],['review','rate']];
 for(const [index,[tab,outcome]] of cases.entries()){
  const worker=workers.find(w=>w.tab===tab),firstId=1300+index*2,ticket='TP261208'+String(810000+index*2),secondTicket='TP261208'+String(810001+index*2);
  let items=[],requests=[],challengeCount=0,serverSuccess=0,fixtureImage=image;
  const {targetId}=await call('Target.createTarget',{url:'about:blank'}),{sessionId}=await call('Target.attachToTarget',{targetId,flatten:true});
  const html=`<!doctype html><meta charset=utf-8><title>${ticket}</title><main><h1>客服队列</h1><p>模拟列表始终没有新单按钮</p></main><script>window.testFixtureImage='';(async()=>{const raw=new Image();raw.src='${image}';await raw.decode();const c=document.createElement('canvas');c.width=150;c.height=48;c.getContext('2d').drawImage(raw,0,0,150,48);window.testFixtureImage=c.toDataURL('image/png');})();</script>`;
  on('Fetch.requestPaused',async(p,s)=>{
   if(s!==sessionId)return;const u=new URL(p.request.url);let status=200,body='',mime='application/json',headers=[];
   if(u.pathname==='/admin/queue'){body=html;mime='text/html';}
   else if(u.pathname==='/api/admin/queue'){await sleep(350);body=JSON.stringify({items});}
   else if(u.pathname==='/api/admin/captcha'){challengeCount++;await sleep(100);body=JSON.stringify({id:'challenge-'+index+'-'+challengeCount,image:fixtureImage});}
   else if(/^\/api\/admin\/tickets\/\d+\/(claim|review)$/.test(u.pathname)){
    const payload=JSON.parse(p.request.postData||'{}');requests.push({at:Date.now(),path:u.pathname,payload});await sleep(100);
    assert.equal(payload.action,tab==='review'?'approve_take':undefined);
    if(outcome==='taken'){status=409;body=JSON.stringify({error:'工单已被其他客服接手',code:'ALREADY_CLAIMED'});}
    else if(outcome==='rate'){status=429;headers=[{name:'Retry-After',value:'60'}];body=JSON.stringify({error:'操作太快，请60秒后再试'});}
    else if(!payload.captchaId){status=403;body=JSON.stringify({error:'请完成接单验证',code:'CAPTCHA_REQUIRED'});}
    else if(outcome==='captcha-failed'){status=400;body=JSON.stringify({error:'验证码错误',code:'CAPTCHA_FAILED'});}
    else {assert.equal(payload.captchaAnswer,'13');assert.equal((await evaluate(worker.sessionId,'__focusEvents')).length,serverSuccess,'must not focus before this response');serverSuccess++;body='{}';}
   }else{status=204;body='';}
   await call('Fetch.fulfillRequest',{requestId:p.requestId,responseCode:status,responseHeaders:[{name:'Content-Type',value:mime+'; charset=utf-8'},...headers],body:Buffer.from(body).toString('base64')},s);
  });
  await call('Page.enable',{},sessionId);await call('Runtime.enable',{},sessionId);await call('Fetch.enable',{patterns:[{urlPattern:'*',requestStage:'Request'}]},sessionId);
  await call('Page.navigate',{url:'https://kefu.ttzzaaww.shop/admin/queue?tab='+tab},sessionId);
  const getStatus=()=>evaluate(worker.sessionId,`(async()=>{const t=(await chrome.tabs.query({})).find(t=>t.title==='${ticket}');try{return await chrome.tabs.sendMessage(t.id,{action:'getMonitorStatus'});}catch{return null;}})()`);
  await until(getStatus,x=>x?.status==='watching'); fixtureImage=await until(()=>evaluate(sessionId,'window.testFixtureImage'),Boolean);
  const front=await call('Target.createTarget',{url:'about:blank'});await call('Target.activateTarget',{targetId:front.targetId});
  await until(()=>evaluate(sessionId,'document.visibilityState'),x=>x==='hidden');await evaluate(worker.sessionId,'__focusEvents=[]');await sleep(550);
  items=[{id:firstId,ticketNo:ticket,assignedAdminId:null,enqueuedAt:Date.now(),reviewShots:0}];
  if(outcome==='consecutive')items.push({id:firstId+1,ticketNo:secondTicket,assignedAdminId:null,enqueuedAt:Date.now(),reviewShots:1});
  const eventAt=Date.now();await evaluate(sessionId,`window.dispatchEvent(new CustomEvent('kefu:live',{detail:{type:'queue',ticketId:${firstId}}}))`);
  if(outcome==='success'||outcome==='consecutive'){
   const count=outcome==='consecutive'?2:1;
   try{await until(()=>evaluate(worker.sessionId,'__focusEvents'),x=>x.length===count,15000);}catch(e){console.log('API DIAGNOSTIC',await evaluate(worker.sessionId,'chrome.storage.local.get({recentActivity:[]})'),await evaluate(sessionId,'document.body.innerText'));throw e;}
   assert.equal(serverSuccess,count);assert.equal(challengeCount,count);assert.equal(requests.length,count*2);
   const tabs=await evaluate(worker.sessionId,'chrome.tabs.query({})');
   assert(tabs.some(t=>t.title===ticket&&t.url.includes('/admin/queue?tab='+tab)),'monitor page must remain open');
   for(let n=0;n<count;n++)assert(tabs.some(t=>t.url==='https://kefu.ttzzaaww.shop/admin/tickets/'+(firstId+n)),'confirmed detail not opened');
   const activity=(await until(()=>evaluate(worker.sessionId,'chrome.storage.local.get({recentActivity:[]})'),x=>x.recentActivity.some(r=>r.ticketNo===ticket&&r.phase==='confirmed'))).recentActivity;
   const ours=activity.filter(r=>r.ticketNo===ticket);
   assert(ours.some(r=>r.phase==='claim-api-start'));assert(ours.some(r=>r.phase==='recognized'&&r.answer==='13'));assert(ours.some(r=>r.phase==='confirmed'));
   const requestDelay=requests[0].at-eventAt;assert(requestDelay<1200,'API entry waited for nonexistent row');
   reports.push({tab,outcome,noListButtons:true,recognition:ours.find(r=>r.phase==='recognized')?.reason,initialRequestAfterEventMs:requestDelay,serverSuccess,focusCalls:count,requests:requests.length});
   for(const t of (await call('Target.getTargets')).targetInfos.filter(t=>t.url.startsWith('https://kefu.ttzzaaww.shop/admin/tickets/'+firstId)||outcome==='consecutive'&&t.url.endsWith('/'+(firstId+1))))await call('Target.closeTarget',{targetId:t.targetId});
  }else{
   await until(async()=>requests.length,x=>x>=(outcome==='captcha-failed'?2:1));await sleep(900);
   assert.equal((await evaluate(worker.sessionId,'__focusEvents')).length,0);
   if(outcome==='captcha-failed'){assert.equal(challengeCount,2);assert.equal(requests.length,2,'must not auto-submit second challenge');assert.equal(await evaluate(sessionId,`document.querySelector('input').readOnly`),false,'manual input must be released');}
   if(outcome==='taken'){assert.equal(challengeCount,0);assert.equal(requests.length,1);}
   if(outcome==='rate'){
    const state=await getStatus();assert.equal(state.status,'throttled');assert(state.nextAttemptAt-Date.now()>57000);
    for(let n=0;n<5;n++)await evaluate(sessionId,`window.dispatchEvent(new CustomEvent('kefu:live',{detail:{type:'queue'}}))`);
    assert.equal(requests.length,1);assert.equal(challengeCount,0);
   }
   reports.push({tab,outcome,noListButtons:true,serverSuccess,focusCalls:0,requests:requests.length,challengeCount});
  }
  console.log('PASS API entry',tab,outcome,JSON.stringify(reports.at(-1)));
  await call('Target.closeTarget',{targetId});await call('Target.closeTarget',{targetId:front.targetId});
 }
 assert.deepEqual(exceptions,[]);assert.deepEqual(nativePrompts,[]);
 const result={version:'4.5.10',realChrome:true,mockedWebsite:true,realOrdersTouched:false,reports,exceptions};
 fs.writeFileSync(path.join(profile,'api-entry-results.json'),JSON.stringify(result,null,2));console.log('Report:',path.join(profile,'api-entry-results.json'));
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{ws?.close();browser.kill('SIGTERM');fs.closeSync(log);});
