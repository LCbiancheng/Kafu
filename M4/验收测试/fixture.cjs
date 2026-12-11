const {readSource,sourcePath}=require('./paths.cjs');
const fs=require('node:fs'),vm=require('node:vm');
const T=1800000000000;
function fixture(folder,tab=folder.startsWith('review')?'review':'check',initial=[],legacyGlobal,environment={}){
 let now=environment.startAt??T,sequence=0,tasks=new Map(),intervals=new Set(),items=initial,status=200,retryAfter='',delay=50,responseBody=null,reserveDelay=10,allow=true,checkingObserver=false,dialog=false,busy=false;
 const observers=new Set();const rows=new Map(),events={},navigation={},requests=[],clicks=[],arms=[],messages=[],notes=[],leases=environment.leases||new Set();let monitor;
 const location={href:'https://kefu.ttzzaaww.shop/admin/queue?tab='+tab,origin:'https://kefu.ttzzaaww.shop'};
 const root={parentElement:null,querySelectorAll:selector=>selector==='button'?[...rows.values()].map(r=>r.button):[...rows.values()].flatMap(r=>r.numbers)};
 function add(number,{legacy=true,key=number,disabled=false,extraNumbers=[],label=(tab==='review'?'通过并接单':'接手')}={}){
  const row={parentElement:root,numbers:[number,...extraNumbers].map(textContent=>({textContent,dataset:{}})),querySelectorAll:selector=>selector==='button'?[row.button]:row.numbers};
  row.button={parentElement:row,textContent:label,setAttribute(){},removeAttribute(){},disabled,matches(){return this.disabled;},getClientRects:()=>[{}],closest:()=>legacy?row:null,click(){clicks.push({number,at:now});dialog=true;}};
  rows.set(key,row);return row.button;
 }
 function timeout(fn,ms){const id=++sequence;tasks.set(id,{fn,at:now+ms});return id;}
 const window={addEventListener:(type,fn)=>events[type]=fn,removeEventListener:(type,fn)=>{if(events[type]===fn)delete events[type];},navigation:{addEventListener:(type,fn)=>navigation[type]=fn,removeEventListener:(type,fn)=>{if(navigation[type]===fn)delete navigation[type];}}};
 const document={documentElement:root,querySelector:()=>dialog?{}:null,querySelectorAll:selector=>selector==='button'||selector.endsWith(' button')?[...rows.values()].map(r=>r.button):selector==='.font-mono, [data-ticket-no], code'?[...rows.values()].flatMap(r=>r.numbers):[...rows.values()],visibilityState:'visible',hasFocus:()=>true};
 const scope=vm.createContext({sessionStorage:environment.sessionStorage,performance:{timeOrigin:environment.pageLoadAt??now},BroadcastChannel:environment.BroadcastChannel,URL,URLSearchParams,Map,Set,Date:{now:()=>now,parse:Date.parse},Math,AbortController,AbortSignal:{timeout:()=>null},console:{log(){},warn(){}},navigator:{},document,window,location,MutationObserver:class{constructor(fn){this.fn=fn;}observe(){observers.add(this);checkingObserver=observers.size>0;}disconnect(){observers.delete(this);checkingObserver=observers.size>0;}},
 setTimeout:timeout,clearTimeout:id=>tasks.delete(id),setInterval(fn,ms){ms=Math.max(ms,environment.minimumPageIntervalMs||0);const id=++sequence;intervals.add(id);function recur(){fn();if(intervals.has(id))tasks.set(id,{fn:recur,at:now+ms});}tasks.set(id,{fn:recur,at:now+ms});return id;},clearInterval(id){intervals.delete(id);tasks.delete(id);},queueMicrotask,
 fetch:async (endpoint,options={})=>{const entry={endpoint,at:now,status,aborted:false};requests.push(entry);const snapshot=structuredClone(items),replyStatus=status,header=retryAfter;return new Promise((resolve,reject)=>{const id=timeout(()=>resolve({ok:replyStatus>=200&&replyStatus<300,status:replyStatus,headers:{get:()=>header},json:async()=>responseBody??({items:snapshot})}),delay);options.signal?.addEventListener('abort',()=>{entry.aborted=true;tasks.delete(id);reject(Error('aborted'));},{once:true});});},
 grabAssistantRecord:(phase,value)=>notes.push({phase,at:now,...value}),
 grabAssistantVerification:{notify(){},busy:()=>busy,arm(number){if(busy)return false;busy=true;arms.push(number);return true;}},
 chrome:{storage:environment.storage,runtime:{id:'fixture-extension',connect:environment.connect,onConnect:{addListener(){},removeListener(){}},onMessage:{addListener:fn=>monitor=fn,removeListener:fn=>{if(monitor===fn)monitor=null;}},sendMessage:async message=>{messages.push({...message,at:now});if(message.action==='focusTab')return;
 if(message.action==='releaseTake'){leases.delete(message.ticketNo);return true;}
 if(message.action==='reserveTake')return new Promise(resolve=>timeout(()=>{const granted=allow&&!leases.has(message.ticketNo);if(granted)leases.add(message.ticketNo);resolve(granted);},reserveDelay));return{};}}}});
 if(legacyGlobal!==undefined)scope.GrabAssistantQueueSelection=legacyGlobal;
 for(const name of ['scope.js','lifecycle.js','polling.js','take.js'])vm.runInContext(readSource(folder,name),scope);
 const settle=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
 async function advance(ms){await settle();const end=now+ms;while(true){const next=[...tasks].sort((a,b)=>a[1].at-b[1].at)[0];if(!next||next[1].at>end)break;tasks.delete(next[0]);now=next[1].at;next[1].fn();await settle();}now=end;await settle();}
 return{requests,clicks,arms,messages,notes,leases,add,stop:()=>scope.grabAssistantLifecycle.stop(),disable:()=>{scope.chrome.runtime.id=undefined;scope.grabAssistantLifecycle.alive();},activeTasks:()=>tasks.size,dialog:value=>dialog=value,pauseClaims:text=>scope.grabAssistantPauseClaims(text),now:()=>now,watching:()=>checkingObserver,advance,ready:()=>advance(60),snapshot:value=>items=value,http:(value,header='')=>{status=value;retryAfter=header;},reserve:(value,ms=10)=>{allow=value;reserveDelay=ms;},busy:value=>busy=value,body:value=>responseBody=value,fetchDelay:value=>delay=value,
 event:async()=>{events.message?.({source:window,origin:location.origin,data:{grabAssistant:'queue-event-'+tab}});await settle();},
 mutate:async(records=[])=>{for(const observer of [...observers])observer.fn(records);await settle();},
 completeQuiet:async()=>{busy=false;dialog=false;scope.grabAssistantResumePending?.();await settle();},
 complete:async()=>{busy=false;dialog=false;for(const observer of [...observers])observer.fn();await settle();},
 category:async value=>{location.href='https://kefu.ttzzaaww.shop/admin/queue?tab='+tab+'&cat='+value;navigation.currententrychange?.();await settle();},
 leave:async()=>{location.href='https://kefu.ttzzaaww.shop/admin/tickets/TEST-A';navigation.currententrychange?.();await settle();},
 navigate:async value=>{location.href='https://kefu.ttzzaaww.shop/admin/queue?tab='+value;navigation.currententrychange?.();await settle();},
 monitor:()=>{let report;monitor?.({action:'getMonitorStatus'},null,value=>report=value);return report;},
 };
}
module.exports={fixture,T};
