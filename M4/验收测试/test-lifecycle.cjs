const vm=require('node:vm'),assert=require('node:assert/strict'),{readSource}=require('./paths.cjs');
function fixture(tab){
 let time=0,seq=0;const tasks=new Map(),intervals=new Set(),listeners=new Map(),events=[],ports=[],observers=[];
 const event=()=>({handlers:new Set(),addListener(fn){this.handlers.add(fn);},removeListener(fn){this.handlers.delete(fn);},emit(...args){for(const fn of [...this.handlers])fn(...args);}});
 const window={addEventListener(type,fn){if(!listeners.has(type))listeners.set(type,new Set());listeners.get(type).add(fn);},removeEventListener(type,fn){listeners.get(type)?.delete(fn);},dispatchEvent(e){events.push(e.type);for(const fn of [...(listeners.get(e.type)||[])])fn(e);}};
 const runtime={id:'fixture-extension',connect(){const p={onDisconnect:event(),disconnect(){p.disconnected=true;p.onDisconnect.emit();},postMessage(){p.sent=(p.sent||0)+1;}};ports.push(p);return p;},sendMessage(){return Promise.resolve();}};
 const timeout=(fn,ms)=>{const id=++seq;tasks.set(id,{fn,at:time+ms});return id;};
 const scope=vm.createContext({chrome:{runtime},window,CustomEvent:class{constructor(type){this.type=type;}},MutationObserver:class{constructor(fn){this.fn=fn;observers.push(this);}disconnect(){this.disconnected=true;}},grabAssistantQueue:{tab},grabAssistantMatchesQueue:()=>true,queueMicrotask,
 setTimeout:timeout,clearTimeout:id=>tasks.delete(id),setInterval(fn,ms){const id=++seq;intervals.add(id);function run(){fn();if(intervals.has(id))tasks.set(id,{fn:run,at:time+ms});}tasks.set(id,{fn:run,at:time+ms});return id;},clearInterval:id=>{intervals.delete(id);tasks.delete(id);}});
 for(const file of ['lifecycle.js','focus.js'])vm.runInContext(readSource(tab,file),scope);
 return{scope,ports,events,tasks,observers,window,event,advance(ms){const end=time+ms;for(;;){const next=[...tasks].sort((a,b)=>a[1].at-b[1].at)[0];if(!next||next[1].at>end)break;tasks.delete(next[0]);time=next[1].at;next[1].fn();}time=end;}};
}
(async()=>{for(const tab of ['check','review']){
 let f=fixture(tab),life=f.scope.grabAssistantLifecycle;assert.equal(f.ports.length,1);
 f.ports[0].onDisconnect.emit();assert(life.alive(),'ordinary worker disconnect must not stop valid extension');f.advance(25000);assert.equal(f.ports.length,2);assert(life.alive());
 let called=0;const api=f.event();life.subscribe(api,()=>called++);life.listen(f.window,'test',()=>called++);const observer=life.observe(()=>called++);life.setTimeout(()=>called++,10);life.setInterval(()=>called++,20);
 const pending=life.race(new Promise(()=>{})).catch(e=>e.message);
 f.scope.chrome.runtime.id=undefined;f.ports[1].onDisconnect.emit();assert.equal(life.alive(),false);assert.equal(f.tasks.size,0);assert(observer.disconnected);assert.equal(api.handlers.size,0);assert(f.ports[1].disconnected);assert(f.events.includes('grab-assistant-stop-'+tab));
 f.advance(60000);observer.fn();api.emit();f.window.dispatchEvent({type:'test'});assert.equal(called,0);assert((await pending).includes('已停用'));assert.equal(f.tasks.size,0);
 f=fixture(tab);life=f.scope.grabAssistantLifecycle;let timerCalls=0;life.setTimeout(()=>timerCalls++,1);f.scope.chrome.runtime.id=undefined;f.advance(1);assert.equal(timerCalls,0);assert.equal(f.tasks.size,0,'callback guard clears tasks even when disconnect event absent');
 console.log(tab,'PASS invalid context tears down timers/listeners/observers/ports/pending work; ordinary background disconnect keeps running; no polling watchdog added');
}})().catch(e=>{console.error(e);process.exitCode=1;});
