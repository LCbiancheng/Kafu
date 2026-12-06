const {readSource,sourcePath}=require('./paths.cjs');
const fs=require('node:fs');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const source=readSource(process.argv[2],'verification.js');
const arithmetic=readSource(process.argv[2],'arithmetic.js');
function fixture(operator=null, matchesQueue=true, digits=null, failSettings=false){
 let now=0, seq=0, requests=0, submits=0, ticks=new Map(), handler, pending;
 const events={}, body=element(), globalErrors=[], traces=[];
 function element(){
  return {children:[],dataset:{},style:{},isConnected:true,textContent:'',
   setAttribute(){},append(e){this.children.push(e);},replaceChildren(...items){this.children=items;},
   getClientRects:()=>[{}]};
 }
 const input=element();
 let value='';
 Object.defineProperty(input,'value',{get:()=>value,set:x=>{value=x;}});
 input.readOnly=false; input.dispatchEvent=()=>{};
 class HTMLInputElement {}
 Object.defineProperty(HTMLInputElement.prototype,'value',{set(x){input.value=x;}});
 const image={...element(),complete:true,naturalWidth:120,naturalHeight:40,src:'fixture.png'};
 const dialog=element();dialog.textContent='接单验证';
 const errors=[];
 const button={...element(),textContent:'验证并接单',matches:()=>false,closest:()=>dialog,click:()=>{submits++;}};
 dialog.contains=e=>e===input;
 dialog.querySelector=selector=>selector.startsWith('img')?image:dialog.children.find(e=>e.dataset.grabVerificationStatus==='');
 dialog.querySelectorAll=selector=>selector.startsWith('input')?[input]:selector==='button'?[button]:errors;
 input.closest=()=>dialog;
 let shown=true;
 const pixels=new Uint8ClampedArray([100,110,120,255,255,255,255,255]);
 let pixelsWritten;
 const scope=vm.createContext({
  grabAssistantQueue:{label:process.argv[2]==='review'?'待审核助手':'需核对助手'},
  grabAssistantRecord:(phase,entry)=>traces.push({phase,...entry}),
  grabAssistantMatchesQueue:()=>matchesQueue,
  grabAssistantPrepareImage:()=>({image:'data:image/png;base64,fixture',operator,operandDigits:digits}),
  chrome:{storage:{local:{get:async()=>{if(failSettings)throw Error('fixture settings failure');return{autoVerification:true};}},onChanged:{addListener(){}}},
   runtime:{sendMessage:message=>{requests++;return new Promise(resolve=>{pending=resolve;});}}},
  document:{visibilityState:"visible",body,documentElement:element(),getElementById:id=>body.children.find(e=>e.id===id),
   createElement(tag){if(tag!=='canvas')return element();return {
    getContext:()=>({fillRect(){},drawImage(){},getImageData:()=>({data:pixels}),
     putImageData:p=>{pixelsWritten=p.data;}}),toDataURL:()=>{assert.equal(pixelsWritten[0],0);assert.equal(pixelsWritten[1],0);assert.equal(pixelsWritten[4],255);return 'data:image/png;base64,fixture';}};},
   querySelectorAll:selector=>selector.includes('[role="alert"]')?globalErrors:shown?[dialog]:[],addEventListener:(type,fn)=>{events[type]=fn;}},
  location:{href:'https://fixture.invalid/queue'},
  getComputedStyle:()=>({visibility:'visible'}),
  MutationObserver:class{constructor(fn){handler=fn;}observe(){}},
  HTMLInputElement,Event:class{},queueMicrotask,
  Date:{now:()=>now},
  requestAnimationFrame:fn=>{const id=++seq;ticks.set(id,{fn,at:now+16});return id;},
  setTimeout(fn,ms){const id=++seq;ticks.set(id,{fn,at:now+ms});return id;},
  clearTimeout:id=>ticks.delete(id),console:{log(){},warn(){}},
 });
 vm.runInContext(arithmetic,scope);vm.runInContext(source,scope);
 const settle=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
 const advance=async(ms)=>{
  const end=now+ms;
  while(true){
   const next=[...ticks].sort((a,b)=>a[1].at-b[1].at)[0];
   if(!next||next[1].at>end)break;
   ticks.delete(next[0]);now=next[1].at;next[1].fn();await settle();
  }
  now=end;await settle();
 };
 return {
  input,image,dialog,button,events,errors,globalErrors,traces,
  tryArm:(number="NEXT")=>scope.grabAssistantVerification.arm(number),
  notify:()=>scope.grabAssistantVerification.notify("不能覆盖当前识别提示"),
  closeWithoutInspect:()=>{shown=false;dialog.isConnected=false;},
  reopen:()=>{shown=true;dialog.isConnected=true;},
  indicator:()=>body.children[0],
  close:async()=>{shown=false;dialog.isConnected=false;handler();await settle();},
  arm:async()=>{scope.grabAssistantVerification.arm("T-TEST");await settle();},
  result:async(text='15+3=?',confidence=30)=>{pending({text,confidence});await settle();},
  mutate:async()=>{handler();await settle();},
  advance, requests:()=>requests,submits:()=>submits,
  title:()=>body.children[0]?.children[0].textContent,
  cancel:()=>events.click({isTrusted:true,target:{closest:()=>({textContent:'取消',closest:()=>dialog})}}),
 };
}
(async()=>{
 let guarded=fixture(null,true,[2,1]);await guarded.arm();await guarded.result('104+2=?');await guarded.advance(100);assert.equal(guarded.submits(),0);assert(guarded.traces.some(x=>x.reason?.includes('位数')));
 let success=fixture();await success.arm();await success.result();await success.advance(32);success.globalErrors.push({textContent:'接手成功',isConnected:true,getClientRects:()=>[{}]});await success.mutate();assert.equal(success.title(),'网站提示接手成功');assert(success.traces.some(x=>x.phase==='confirmed'));assert.equal(success.input.readOnly,false);await success.advance(3000);assert.equal(success.indicator().style.display,'none');
 let staleSuccess=fixture();staleSuccess.globalErrors.push({textContent:'接手成功',isConnected:true,getClientRects:()=>[{}]});await staleSuccess.arm();await staleSuccess.result();await staleSuccess.advance(32);assert.equal(staleSuccess.title(),'等待后台确认');
 let loading=fixture();await loading.arm();await loading.result();await loading.advance(32);loading.globalErrors.push({textContent:'验证处理中，请稍后',isConnected:true,getClientRects:()=>[{}]});await loading.mutate();assert.equal(loading.title(),'等待后台确认');
 let settings=fixture(null,true,null,true);await settings.arm();assert.equal(settings.requests(),0);assert.equal(settings.title(),'插件尚未就绪');
 let active=fixture();await active.arm();assert.equal(active.tryArm(),false);assert.equal(active.notify(),false);await active.result();await active.advance(32);active.closeWithoutInspect();assert.equal(active.tryArm('NEXT'),true);active.reopen();await active.advance(0);assert.equal(active.requests(),2);await active.result('14-1=?2');await active.advance(32);assert.equal(active.submits(),2);assert.equal(active.input.value,'13');
 let recoveredImageText=fixture();await recoveredImageText.arm();await recoveredImageText.result('14−1=?2');await recoveredImageText.advance(32);assert.equal(recoveredImageText.input.value,'13');assert.equal(recoveredImageText.requests(),1);assert.equal(recoveredImageText.submits(),1);assert.equal(recoveredImageText.title(),'等待后台确认');assert(recoveredImageText.traces.some(x=>x.phase==='recognized'&&x.answer==='13'));
 let timed=fixture();await timed.arm();await timed.result('unreadable');
 assert.equal(timed.indicator().style.display,'grid');await timed.advance(2999);assert.equal(timed.indicator().style.display,'grid');await timed.advance(1);assert.equal(timed.indicator().style.display,'none');
 let renewed=fixture();await renewed.arm();await renewed.result('unreadable');await renewed.advance(2000);await renewed.arm();await renewed.advance(1000);assert.equal(renewed.indicator().style.display,'grid');await renewed.advance(2000);assert.equal(renewed.indicator().style.display,'none');await renewed.result();await renewed.advance(32);assert.equal(renewed.submits(),1);assert.equal(renewed.indicator().style.display,'grid');
 let closed=fixture();await closed.arm();await closed.result();await closed.advance(32);await closed.close();assert.equal(closed.title(),'提交结果未确认');assert.equal(closed.input.readOnly,false);assert(closed.traces.some(x=>x.phase==='unconfirmed'&&x.ticketNo==='T-TEST'));assert.equal(closed.requests(),1);await closed.advance(3000);assert.equal(closed.indicator().style.display,'none');
 let rejected=fixture();await rejected.arm();await rejected.result();await rejected.advance(32);rejected.globalErrors.push({textContent:'工单已被其他客服接手',isConnected:true,getClientRects:()=>[{}]});await rejected.close();assert.equal(rejected.title(),'已交给人工');assert(rejected.traces.some(x=>x.phase==='failed'&&x.reason.includes('已被其他客服')));
 let unrelated=fixture();await unrelated.arm();await unrelated.result();await unrelated.advance(32);unrelated.globalErrors.push({textContent:'其他区域网络连接错误',isConnected:true,getClientRects:()=>[{}]});await unrelated.mutate();assert.equal(unrelated.title(),'等待后台确认');
 let stale=fixture();stale.globalErrors.push({textContent:'之前的验证码错误',isConnected:true,getClientRects:()=>[{}]});await stale.arm();await stale.result();await stale.advance(32);assert.equal(stale.title(),'等待后台确认');
 let wrongQueue=fixture(null,false);await wrongQueue.arm();assert.equal(wrongQueue.requests(),0);
 let recovered=fixture('+');await recovered.arm();await recovered.result('17-+9=7?');await recovered.advance(100);
 assert.equal(recovered.input.value,'26');assert.equal(recovered.submits(),1);assert.equal(recovered.requests(),1);
 let noEvidence=fixture();await noEvidence.arm();await noEvidence.result('17-+9=7?');await noEvidence.advance(100);
 assert.equal(noEvidence.submits(),0);assert.equal(noEvidence.title(),'已交给人工');
 let f=fixture();await f.arm();
 assert.equal(f.input.readOnly,true);assert.equal(f.requests(),1);
 assert.equal(f.title(),(process.argv[2]==='check'?'需核对助手':'待审核助手')+'已接管');assert.equal(f.events.mousemove,undefined);
 let blocked=0;f.events.beforeinput({isTrusted:true,target:f.input,preventDefault(){blocked++;}});
 f.events.click({isTrusted:true,target:{closest:()=>f.button},preventDefault(){blocked++;},stopImmediatePropagation(){}});
 assert.equal(blocked,2);
 await f.result();await f.advance(31);assert.equal(f.submits(),0);await f.advance(1);
 assert.equal(f.input.value,'18');assert.equal(f.submits(),1);assert.equal(f.requests(),1);
 assert.equal(f.title(),'等待后台确认');
 f.image.src='second.png';await f.mutate();
 assert.equal(f.title(),'已交给人工');assert.equal(f.input.readOnly,false);
 await f.advance(8000);assert.equal(f.submits(),1);

 f=fixture();await f.arm();await f.result('unreadable');
 assert.equal(f.title(),'已交给人工');assert.equal(f.input.readOnly,false);assert.equal(f.submits(),0);

 f=fixture();await f.arm();await f.advance(4000);
 assert.equal(f.title(),'已交给人工');assert.equal(f.input.readOnly,false);
 await f.result();await f.advance(100);assert.equal(f.submits(),0);

 f=fixture();await f.arm();f.cancel();
 assert.equal(f.input.readOnly,false);assert.equal(f.title(),'自动验证已停止');
 await f.result();await f.advance(100);assert.equal(f.submits(),0);

 f=fixture();await f.arm();await f.result();await f.advance(100);
 f.errors.push({textContent:'验证码错误',isConnected:true,getClientRects:()=>[{}]});await f.mutate();
 assert.equal(f.title(),'已交给人工');assert.equal(f.input.readOnly,false);assert.equal(f.submits(),1);

 f=fixture();await f.arm();await f.result();await f.advance(8100);
 assert.equal(f.title(),'提交结果未确认');assert.equal(f.input.readOnly,false);assert.equal(f.submits(),1);
 console.log('PASS: 位数不一致拒绝提交、明确成功/旧成功/加载中不混淆、设置读取失败提示、上一单状态清理后可立即接新单；三秒隐藏、旧计时器不干扰新提示、隐藏不取消识别、关闭弹窗不冒充成功、全局错误优先识别、旧错误不误判；单次识别提交、首轮输入隔离、答错交接、超时释放、取消、过期结果不再提交');
})().catch(e=>{console.error(e);process.exitCode=1;});
