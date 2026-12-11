const assert=require('node:assert/strict'),{fixture}=require('./background-fixture.cjs');
(async()=>{
 for(const tab of ['check','review']){
  const f=fixture(tab),sender={tab:{id:1,url:f.url,windowId:4}};
  f.message({action:'focusTab'},sender);await f.settle();assert.equal(f.focus.length,0);
  assert.equal(f.message({action:'claimConfirmed',ticketNo:'NONE'},sender).value.focused,false);
  assert.equal(f.message({action:'reserveTake',ticketNo:'A'},sender).value,true);assert.equal(f.focus.length,0);
  assert.equal(f.message({action:'claimConfirmed',ticketNo:'A'},{tab:{id:999,url:f.url,windowId:4}}).value.focused,false);
  assert.equal(f.message({action:'claimConfirmed',ticketNo:'A'},{tab:{id:1,url:'https://other.invalid/admin/queue',windowId:4}}).value.focused,false);
  assert.equal(f.message({action:'claimConfirmed',ticketNo:'A'},sender).value.focused,true);await f.settle();assert.equal(f.focus.length,1);assert.equal(f.updated.filter(x=>x.active).length,1);
  assert.equal(f.message({action:'claimConfirmed',ticketNo:'A'},sender).value.focused,false);assert.equal(f.focus.length,1);
  assert.equal(f.message({action:'reserveTake',ticketNo:'B'},sender).value,true);
  assert.equal(f.message({action:'claimConfirmed',ticketNo:'B'},{tab:{id:1,url:new URL('/admin/tickets/B',f.url).href,windowId:4}}).value.focused,true);
  console.log(tab,'PASS focus only for owning reserved tab after confirmation, once, same-origin redirects supported, legacy focus ignored');
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
