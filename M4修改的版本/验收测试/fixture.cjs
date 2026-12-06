const {readSource,sourcePath}=require('./paths.cjs');
const fs=require('node:fs'),vm=require('node:vm');
const T=1800000000000;
function fixture(folder,tab=folder.startsWith('review')?'review':'check',initial=[],legacyGlobal){
 let now=T,sequence=0,tasks=new Map(),items=initial,status=200,retryAfter='',delay=50,reserveDelay=10,allow=true,checkingObserver=false,dialog=false,busy=false;
 const observers=new Set();const rows=new Map(),events={},navigation={},requests=[],clicks=[],arms=[],messages=[],notes=[],leases=new Set();let monitor;
 const location={href:'https://kefu.ttzzaaww.shop/admin/queue?tab='+tab,origin:'https://kefu.ttzzaaww.shop'};
 const root={parentElement:null,querySelectorAll:selector=>selector==='button'?[...rows.values()].map(r=>r.button):[...rows.values()].flatMap(r=>r.numbers)};
 function add(number,{legacy=true,key=number,disabled=false,extraNumbers=[]}={}){
  const row={parentElement:root,numbers:[number,...extraNumbers].map(textContent=>({textContent,dataset:{}})),querySelectorAll:selector=>selector==='button'?[row.button]:row.numbers};
  row.button={parentElement:row,textContent:'接手',disabled,matches(){return this.disabled;},getClientRects:()=>[{}],closest:()=>legacy?row:null,click(){clicks.push({number,at:now});dialog=true;}};
  rows.set(key,row);return row.button;
 }
 function timeout(fn,ms){const id=++sequence;tasks.set(id,{fn,at:now+ms});return id;}
 const window={addEventListener:(type,fn)=>events[type]=fn,navigation:{addEventListener:(type,fn)=>navigation[type]=fn}};
 const document={documentElement:root,querySelector:()=>dialog?{}:null,querySelectorAll:selector=>selector==='button'||selector.endsWith(' button')?[...rows.values()].map(r=>r.button):selector==='.font-mono, [data-ticket-no], code'?[...rows.values()].flatMap(r=>r.numbers):[...rows.values()],visibilityState:'visible',hasFocus:()=>true};
 const scope=vm.createContext({URL,URLSearchParams,Map,Set,Date:{now:()=>now,parse:Date.parse},Math,AbortSignal:{timeout:()=>null},console:{log(){},warn(){}},navigator:{},document,window,location,MutationObserver:class{constructor(fn){this.fn=fn;}observe(){observers.add(this);checkingObserver=observers.size>0;}disconnect(){observers.delete(this);checkingObserver=observers.size>0;}},
 setTimeout:timeout,clearTimeout:id=>tasks.delete(id),setInterval(fn,ms){function recur(){fn();timeout(recur,ms);}timeout(recur,ms);},queueMicrotask,
 fetch:async endpoint=>{requests.push({endpoint,at:now,status});const snapshot=structuredClone(items),replyStatus=status,header=retryAfter;return new Promise(resolve=>timeout(()=>resolve({ok:replyStatus>=200&&replyStatus<300,status:replyStatus,headers:{get:()=>header},json:async()=>({items:snapshot})}),delay));},
 grabAssistantRecord:(phase,value)=>notes.push({phase,at:now,...value}),
 grabAssistantVerification:{notify(){},arm(number){if(busy)return false;busy=true;arms.push(number);return true;}},
 chrome:{runtime:{onConnect:{addListener(){}},onMessage:{addListener:fn=>monitor=fn},sendMessage:async message=>{messages.push({...message,at:now});if(message.action==='focusTab')return;
 if(message.action==='releaseTake'){leases.delete(message.ticketNo);return true;}
 if(message.action==='reserveTake')return new Promise(resolve=>timeout(()=>{const granted=allow&&!leases.has(message.ticketNo);if(granted)leases.add(message.ticketNo);resolve(granted);},reserveDelay));return{};}}}});
 if(legacyGlobal!==undefined)scope.GrabAssistantQueueSelection=legacyGlobal;
 for(const name of ['scope.js','take.js'])vm.runInContext(readSource(folder,name),scope);
 const settle=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
 async function advance(ms){await settle();const end=now+ms;while(true){const next=[...tasks].sort((a,b)=>a[1].at-b[1].at)[0];if(!next||next[1].at>end)break;tasks.delete(next[0]);now=next[1].at;next[1].fn();await settle();}now=end;await settle();}
 return{requests,clicks,arms,messages,notes,leases,add,now:()=>now,watching:()=>checkingObserver,advance,ready:()=>advance(60),snapshot:value=>items=value,http:(value,header='')=>{status=value;retryAfter=header;},reserve:(value,ms=10)=>{allow=value;reserveDelay=ms;},busy:value=>busy=value,
 event:async()=>{events.message({source:window,origin:location.origin,data:{grabAssistant:'queue-event-'+tab}});await settle();},
 mutate:async()=>{for(const observer of [...observers])observer.fn();await settle();},
 complete:async()=>{busy=false;dialog=false;for(const observer of [...observers])observer.fn();await settle();},
 navigate:async value=>{location.href='https://kefu.ttzzaaww.shop/admin/queue?tab='+value;navigation.currententrychange();await settle();},
 monitor:()=>{let report;monitor?.({action:'getMonitorStatus'},null,value=>report=value);return report;},
 };
}
module.exports={fixture,T};
