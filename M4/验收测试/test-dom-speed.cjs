const assert=require('node:assert/strict'),{fixture}=require('./fixture.cjs');
(async()=>{for(const tab of ['check','review']){
 const ticket='TP261208123456';for(const notify of [false,true]){
  const f=fixture(tab);await f.ready();await f.advance(1000);f.fetchDelay(350);f.snapshot([{id:ticket,ticketNo:ticket,assignedAdminId:null}]);const at=f.now();f.add(ticket,{extraNumbers:['LD261208ABCDE']});await f.mutate();if(notify)await f.event();await f.advance(200);assert.equal(f.clicks.length,1);assert.equal(f.arms[0],ticket);assert(f.clicks[0].at-at<=60);assert.equal(f.notes.filter(n=>n.phase==='dom-event').length,1);assert.equal(f.messages.filter(m=>m.ticketNo==='LD261208ABCDE').length,0,'never reserve order number');console.log(tab,'TP+LD visible-to-click',f.clicks[0].at-at,'ms, event',notify);
 }
 let f=fixture(tab);await f.ready();await f.advance(1000);f.add(ticket,{extraNumbers:['TP261208654321']});await f.mutate();await f.advance(1000);assert.equal(f.clicks.length,0,'two ticket numbers must not use direct path');
 f=fixture(tab);await f.ready();await f.advance(1000);f.add(ticket,{extraNumbers:['LD261208ABCDE'],disabled:true});await f.mutate();await f.advance(300);assert.equal(f.clicks.length,0);f.pauseClaims('操作太快，请60秒后再试');const b=f.add(ticket,{extraNumbers:['LD261208ABCDE']});await f.mutate();await f.advance(500);assert.equal(f.clicks.length,0,'direct path respects cooldown');
 console.log(tab,'PASS same row ticket+order distinction, no ambiguous/disabled/cooldown click');
}})().catch(e=>{console.error(e);process.exitCode=1;});
