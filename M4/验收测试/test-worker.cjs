const {readSource}=require('./paths.cjs');
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
let listener,now=1000,created=0,recognized=0,terminated=0,mode='normal',nextTimer=0;
const timers=new Map();
const context=vm.createContext({
 chrome:{runtime:{id:'fixture',getURL:x=>x,onMessage:{addListener:fn=>listener=fn}}},
 Tesseract:{PSM:{SINGLE_LINE:'7'},createWorker:async()=>{
  created++;return {setParameters:async()=>{},terminate:async()=>{terminated++;},
   recognize:async()=>{recognized++;if(mode==='hang')return new Promise(()=>{});
    return {data:{text:'10+2',confidence:90}};}};
 }},
 Date:{now:()=>now},performance:{now:()=>now},
 setTimeout:(fn,ms)=>{const id=++nextTimer;timers.set(id,fn);return id;},
 clearTimeout:id=>timers.delete(id),console,
});
vm.runInContext(readSource(process.argv[2],'ocr.js'),context);
const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
const send=message=>new Promise(resolve=>listener({target:'ocr-document',...message},{id:'fixture'},resolve));
(async()=>{
 await send({operation:'prepare'});
 assert.equal(created,1);
 const first=await send({image:'fixture',deadline:2000});
 assert.equal(first.text,'10+2');assert.equal(created,1);assert.equal(recognized,1);
 const expired=await send({image:'fixture',deadline:999});
 assert.ok(expired.error);assert.equal(recognized,1);
 mode='hang';const stuck=send({image:'fixture',deadline:2000});await flush();
 for(const fn of [...timers.values()])fn();
 const timeout=await stuck;assert.ok(timeout.error);assert.equal(terminated,1);
 mode='normal';
 const recovered=await send({image:'fixture',deadline:3000});
 assert.equal(recovered.text,'10+2');assert.equal(created,2);
 assert.equal(timers.size,0);
 console.log('PASS: warm worker reuse, expired job skip, timeout termination, next job recovery');
})().catch(e=>{console.error(e);process.exitCode=1;});
