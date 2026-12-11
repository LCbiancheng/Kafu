const {readSource,sourcePath}=require('./paths.cjs');
const fs=require('node:fs');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const source=readSource(process.argv[2],'verification.js');
const arithmetic=readSource(process.argv[2],'arithmetic.js');
function fixture(operator=null, matchesQueue=true, digits=null, failSettings=false,variant=null,hidden=false){
 let now=0, seq=0, requests=0, submits=0, ticks=new Map(), handler, pending;
 const focusRequests=[];const events={}, body=element(), globalErrors=[], traces=[];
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
  grabAssistantQueue:{tab:process.argv[2],label:process.argv[2]==='review'?'待审核助手':'需核对助手'},
  grabAssistantRecord:(phase,entry)=>traces.push({phase,...entry}),
  grabAssistantMatchesQueue:()=>matchesQueue,
  grabAssistantPrepareImage:()=>({image:'data:image/png;base64,fixture',operator,operandDigits:digits}),
  grabAssistantPrepareImageVariant:variant?()=>({image:'data:image/png;base64,variant',operator:variant.operator||null,operandDigits:variant.digits||null}):undefined,
  chrome:{storage:{local:{get:async()=>{if(failSettings)throw Error('fixture settings failure');return{autoVerification:true};}},onChanged:{addListener(){},removeListener(){}}},
   runtime:{id:'fixture-extension',sendMessage:message=>{if(message.action==='claimConfirmed'){focusRequests.push(message);return Promise.resolve({focused:true});}requests++;return new Promise(resolve=>{pending=resolve;});}}},
  document:{visibilityState:hidden?"hidden":"visible",body,documentElement:element(),getElementById:id=>body.children.find(e=>e.id===id),
   createElement(tag){if(tag!=='canvas')return element();return {
    getContext:()=>({fillRect(){},drawImage(){},getImageData:()=>({data:pixels}),
     putImageData:p=>{pixelsWritten=p.data;}}),toDataURL:()=>{assert.equal(pixelsWritten[0],0);assert.equal(pixelsWritten[1],0);assert.equal(pixelsWritten[4],255);return 'data:image/png;base64,fixture';}};},
   querySelectorAll:selector=>selector.includes('[role="alert"]')?globalErrors:shown?[dialog]:[],addEventListener:(type,fn)=>{events[type]=fn;},removeEventListener:(type,fn)=>{if(events[type]===fn)delete events[type];}},
  location:{href:'https://fixture.invalid/queue'},
  getComputedStyle:()=>({visibility:'visible'}),
  MutationObserver:class{constructor(fn){handler=fn;}observe(){}disconnect(){}},
  HTMLInputElement,Event:class{},queueMicrotask,
  Date:{now:()=>now},
  requestAnimationFrame:fn=>{const id=++seq;ticks.set(id,{fn,at:now+16});return id;},
  setTimeout(fn,ms){const id=++seq;ticks.set(id,{fn,at:now+ms});return id;},
  clearTimeout:id=>ticks.delete(id),console:{log(){},warn(){}},
 });
 vm.runInContext(readSource(process.argv[2],'lifecycle.js'),scope);vm.runInContext(arithmetic,scope);vm.runInContext(source,scope);
 const settle=async()=>{for(let i=0;i<50;i++)await Promise.resolve();};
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
  input,image,dialog,button,events,errors,globalErrors,traces,focusRequests,disable:()=>{scope.chrome.runtime.id=undefined;scope.grabAssistantLifecycle.alive();},activeTasks:()=>ticks.size,
  reply:async value=>{pending(value);await settle();},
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

module.exports={fixture};
