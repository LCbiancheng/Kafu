const {readSource,sourcePath}=require('./paths.cjs');
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
function fixture(tab,existing=true){
 const hooks={},created=[],updated=[],focus=[],messages=[],fetches=[], saved={};
 const url='https://kefu.ttzzaaww.shop/admin/queue?tab='+tab;
 let windowOpen=true,nextId=10;
 const rows=[{id:tab==='check'?1:2,url,windowId:4,lastAccessed:123},{id:9,url:'https://kefu.ttzzaaww.shop/admin/queue?tab='+(tab==='check'?'review':'check'),windowId:4}];
 if(!existing)rows.shift();
 const chrome={runtime:{onMessage:{addListener:fn=>hooks.message=fn},onConnect:{addListener:fn=>hooks.connect=fn},onInstalled:{addListener:fn=>hooks.install=fn},onStartup:{addListener:fn=>hooks.start=fn},sendMessage:async m=>{messages.push(m);return{};}},
  tabs:{sendMessage:async()=>({contentVersion:scope.grabAssistantQueue.version,verificationBusy:false,blockingDialog:false}),onUpdated:{addListener:fn=>hooks.updated=fn},onRemoved:{addListener:fn=>hooks.removed=fn},query:async()=>rows.map(x=>({...x})),create:async o=>{created.push(o);const row={id:nextId++,windowId:4,...o};rows.push(row);return {...row};},update:async(id,o)=>{updated.push({id,...o});const row=rows.find(r=>r.id===id);if(row)Object.assign(row,o);return row?{...row}:{id,windowId:4,...o};}},
  windows:{getAll:async()=>windowOpen?[{id:4}]:[],get:(id,fn)=>fn({state:'normal'}),update:(id,o)=>focus.push({id,...o})},
  storage:{local:{get:async defaults=>({...defaults,...saved}),set:async value=>Object.assign(saved,value)},onChanged:{addListener(){}}},offscreen:{hasDocument:async()=>true}};
 const fetch=(url,options)=>{fetches.push({url,options});return Promise.resolve({ok:true,status:200});};
 let scope;scope=vm.createContext({URL,chrome,Map,Date,setTimeout,clearTimeout,fetch,location:{href:'chrome-extension://test/background.js'},importScripts:name=>vm.runInContext(readSource(tab,name),scope)});
 vm.runInContext(readSource(tab,'background.js'),scope);
 const settle=async()=>{for(let i=0;i<2000;i++)await Promise.resolve();};
 function message(data,sender){let reply;hooks.message(data,sender,x=>reply=x);return{get value(){return reply;}};}
 return{hooks,created,updated,focus,messages,fetches,message,settle,url,saved,rows,windowOpen:value=>windowOpen=value,
 navigate(id,url){const row=rows.find(r=>r.id===id);row.url=url;hooks.updated(id,{url},{...row});},
 remove(id,isWindowClosing=false){const index=rows.findIndex(r=>r.id===id);if(index>=0)rows.splice(index,1);hooks.removed(id,{isWindowClosing});}};
}

module.exports={fixture};
