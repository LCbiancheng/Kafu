const assert=require('node:assert/strict'),vm=require('node:vm'),{readSource}=require('./paths.cjs');
const settle=async()=>{for(let i=0;i<100;i++)await Promise.resolve();};
function fixture(tab){
 let alive=true;const stops=new Set(),requests=[],results=[],cooldowns=[],notes=[];
 const scope=vm.createContext({URL,Date,AbortController,location:{href:'https://kefu.ttzzaaww.shop/admin/queue?tab='+tab,origin:'https://kefu.ttzzaaww.shop'},
  grabAssistantLifecycle:{alive:()=>alive,setTimeout,clearTimeout,onStop(fn){stops.add(fn);return()=>stops.delete(fn);}},
  grabAssistantQueue:{tab},grabAssistantMatchesQueue:()=>true,grabAssistantClaimPaused:()=>false,
  grabAssistantRecord:(phase,fields)=>notes.push({phase,...fields}),grabAssistantPauseClaims:t=>cooldowns.push(t),
  grabAssistantVerification:{apiResult:async(...r)=>{results.push(r);return true;},notify(){}},
  fetch:(path,options)=>new Promise((resolve,reject)=>{requests.push({path,options,reply:(status,body,headers={})=>resolve({ok:status>=200&&status<300,status,headers:{get:n=>headers[n]||null},text:async()=>typeof body==='string'?body:JSON.stringify(body)})});options.signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true});})});
 vm.runInContext(readSource(tab,'claim-entry.js'),scope);
 const action=()=>scope.grabAssistantApiClaimAction({id:'1032',number:'TP261208438129',observedAt:Date.now(),apiConfirmedAt:Date.now(),available:true});
 return{action,requests,results,cooldowns,notes,stop(){alive=false;for(const fn of [...stops])fn();},stops};
}
(async()=>{for(const tab of ['check','review']){
 for(const stage of ['claim','captcha']){
  const f=fixture(tab);f.action().click();assert.equal(f.requests.length,1);
  if(stage==='captcha'){f.requests[0].reply(403,{code:'CAPTCHA_REQUIRED',error:'请验证'});await settle();assert.equal(f.requests.length,2);}
  f.stop();await settle();assert(f.requests.at(-1).options.signal.aborted);assert.equal(f.results.length,0,'late reply must not confirm or release another job');assert.equal(f.stops.size,0);
 }
 for(const reply of [{status:429,body:'<html>rate limited</html>',headers:{'Retry-After':'120'},wait:120000},{status:503,body:'unavailable',headers:{},wait:5000},{status:200,body:{error:'操作太快，请60秒后再试'},headers:{},wait:60000}]){
  const f=fixture(tab);f.action().click();f.requests[0].reply(reply.status,reply.body,reply.headers);await settle();assert.equal(f.requests.length,1);assert(f.cooldowns[0].startsWith(reply.wait+'毫秒'));assert.equal(f.results[0][1],false,'limited response must not confirm');assert.equal(f.stops.size,0);
 }
 for(const body of ['<html>login</html>',{code:'OTHER_ERROR',error:'拒绝接单'}]){
  const f=fixture(tab);f.action().click();f.requests[0].reply(typeof body==='string'?200:403,body);await settle();assert.equal(f.results[0][1],false);assert.equal(f.requests.length,1);
 }
 const f=fixture(tab);f.action().click();f.requests[0].reply(403,{code:'CAPTCHA_REQUIRED'});await settle();f.requests[1].reply(200,{id:'abc',image:'https://unrelated.example/image.png'});await settle();assert.equal(f.results[0][1],false);assert.equal(f.requests.length,2);
 console.log(tab,'PASS stop aborts claim/captcha and ignores late results; HTML429 Retry-After120s,503,200 limit, malformed success/login and external image cannot confirm');
}})().catch(e=>{console.error(e);process.exitCode=1;});
