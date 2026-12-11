const assert=require('node:assert/strict'),vm=require('node:vm');
const {readSource}=require('./paths.cjs');
const known='该工单的买家还没有上传任何截图，确定直接审核通过并接单吗？接单后工单归你处理。';
function fixture(){
 const listeners={},notices=[],calls=[],microtasks=[];
 const location={href:'https://kefu.ttzzaaww.shop/admin/queue?tab=review',origin:'https://kefu.ttzzaaww.shop'};
 const window={addEventListener:(name,fn)=>listeners[name]=fn,confirm:function(...args){calls.push({args,context:this});return 'native';},postMessage(){},removeEventListener(name,fn){if(listeners[name]===fn)delete listeners[name];}};
 const document={dispatchEvent:event=>notices.push(event)};
 vm.runInNewContext(readSource('review','sound.js'),{window,document,location,URL,Reflect,CustomEvent:class{constructor(type,options){this.type=type;this.detail=options.detail;}},queueMicrotask:fn=>microtasks.push(fn)});
 const button={textContent:'通过并接单',isConnected:true,value:null,disabled:false,getAttribute(){return this.value;},matches(){return this.disabled;},getClientRects(){return[{}];},closest(){return this;}};
 const click=()=>listeners.click({target:button});
 return{window,button,location,calls,notices,click,stop:()=>listeners["grab-assistant-stop-review"](),flush(){microtasks.splice(0).forEach(fn=>fn());}};
}
let f=fixture();f.button.value='TP123';f.click();assert.equal(f.window.confirm(known),true);assert.equal(f.calls.length,0);assert.equal(f.notices[0].detail,'TP123');assert.equal(f.window.confirm(known),'native','only one confirmation per click');
f=fixture();f.button.value='TP123';f.click();assert.equal(f.window.confirm(known.replace('吗？','吗?\n ')),true,'screenshot ASCII question mark and line breaks');
f=fixture();f.click();assert.equal(f.window.confirm(known),'native','manual button click must keep native dialog');
f=fixture();f.button.value='TP123';f.click();assert.equal(f.window.confirm('确定删除工单吗？'),'native');assert.equal(f.window.confirm(known),'native','unknown first prompt consumes context');assert.equal(f.notices.length,0);
for(const label of ['通过','驳回','接手']){f=fixture();f.button.value='TP123';f.button.textContent=label;f.click();assert.equal(f.window.confirm(known),'native',label);}
f=fixture();f.button.value='TP123';f.location.href=f.location.href.replace('review','check');f.click();assert.equal(f.window.confirm(known),'native');
for(const mode of ['microtask','removed-marker','changed-ticket','disconnected','disabled']){
 f=fixture();f.button.value='TP123';if(mode==='disabled')f.button.disabled=true;f.click();
 if(mode==='microtask')f.flush();if(mode==='removed-marker')f.button.value=null;if(mode==='changed-ticket')f.button.value='TP999';if(mode==='disconnected')f.button.isConnected=false;
 assert.equal(f.window.confirm(known),'native',mode);
}
f=fixture();const arg={toString(){throw Error('must not convert before native');}};assert.equal(f.window.confirm(arg,7),'native');assert.equal(f.calls[0].args[0],arg);assert.equal(f.calls[0].args[1],7);assert.equal(f.calls[0].context,f.window);
f=fixture();f.button.value='TP123';f.click();f.stop();assert.equal(f.window.confirm(known),'native','stop restores original confirm');
f=fixture();const later=()=>123;f.window.confirm=later;f.stop();assert.equal(f.window.confirm,later,'stop must preserve later page wrapper');
console.log('PASS review native confirm only current tagged claim click + exact text; manual/other buttons/queue/message/expired context delegate native');
