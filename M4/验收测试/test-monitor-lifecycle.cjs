const assert=require('node:assert/strict'),{fixture}=require('./background-fixture.cjs');
(async()=>{for(const tab of ['check','review']){
 let f=fixture(tab,false);await f.settle();assert.equal(f.created.length,1,'enable/wake restores missing monitor');assert.equal(f.created[0].active,false);assert.equal(f.created[0].url,f.url);assert.equal(f.focus.length,0);
 f.hooks.install();f.hooks.start();await f.settle();assert.equal(f.created.length,1,'install/start reuse existing tab');
 f=fixture(tab);await f.settle();const oldId=tab==='check'?1:2;f.navigate(oldId,'https://kefu.ttzzaaww.shop/admin/tickets/CLAIMED');await f.settle();assert.equal(f.created.length,1);assert.equal(f.rows.find(r=>r.id===oldId).url,'https://kefu.ttzzaaww.shop/admin/tickets/CLAIMED','processing page not redirected');assert.equal(f.focus.length,0);
 f.navigate(oldId,'https://kefu.ttzzaaww.shop/admin/tickets/CLAIMED#chat');await f.settle();assert.equal(f.created.length,1,'unrelated detail updates do not spawn more');
 const newId=f.rows.find(r=>r.url===f.url).id;f.remove(newId);await f.settle();assert.equal(f.created.length,2);assert.equal(f.focus.length,0);
 const newest=f.rows.find(r=>r.url===f.url).id;f.remove(newest,true);await f.settle();assert.equal(f.created.length,2,'closing window does not reopen tabs/windows');
 f=fixture(tab);await f.settle();f.rows.push({id:22,url:f.url,windowId:4});f.navigate(oldId,'https://kefu.ttzzaaww.shop/admin/queue?tab='+(tab==='check'?'review':'check'));await f.settle();assert.equal(f.created.length,0,'existing matching tab reused');
 f=fixture(tab);await f.settle();f.navigate(oldId,f.url+'&cat=korea');await f.settle();assert.equal(f.created.length,0,'category changes keep current monitor');
 f=fixture(tab);await f.settle();f.navigate(oldId,'https://kefu.ttzzaaww.shop/admin/login');await f.settle();assert.equal(f.created.length,0,'logout does not spawn tabs');f.message({action:'ensureMonitorQueue'},{});await f.settle();assert.equal(f.created.length,0,'passive restore does not loop on login');
 f=fixture(tab,false);f.windowOpen(false);await f.settle();assert.equal(f.created.length,0,'worker wake with no open window does not create a window');
 f=fixture(tab);await f.settle();f.rows.splice(f.rows.findIndex(r=>r.id===oldId),1);const a=f.message({action:'ensureMonitorQueue'},{}),b=f.message({action:'ensureMonitorQueue'},{});await f.settle();assert.equal(f.created.length,1,'concurrent popup recovery deduped');assert.equal(a.value.tabId,b.value.tabId);assert.equal(f.focus.length,0);
 const explicit=f.message({action:'openMonitorQueue'},{});await f.settle();assert.equal(explicit.value.tabId,a.value.tabId);assert.equal(f.focus.length,1,'only explicit open button focuses');
 console.log(tab,'PASS monitor enable/wake/recovery/close/category/login/window guards, dedup, background-only restore and explicit focus');
}})().catch(e=>{console.error(e);process.exitCode=1;});
