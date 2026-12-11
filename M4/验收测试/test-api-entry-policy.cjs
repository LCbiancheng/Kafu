const assert=require('node:assert/strict'),vm=require('node:vm'),{readSource}=require('./paths.cjs'),{fixture}=require('./background-fixture.cjs');
(async()=>{
 for(const tab of ['check','review']){
  const now=1800000000000;
  const scope=vm.createContext({URL,Date:{now:()=>now},location:{href:'https://kefu.ttzzaaww.shop/admin/queue?tab='+tab,origin:'https://kefu.ttzzaaww.shop'},
   grabAssistantLifecycle:{alive:()=>true,setTimeout,clearTimeout},grabAssistantQueue:{tab},grabAssistantMatchesQueue:()=>true,grabAssistantClaimPaused:()=>false});
  vm.runInContext(readSource(tab,'claim-entry.js'),scope);
  const valid={id:'1032',number:'TP261208438129',apiConfirmedAt:now,observedAt:now,available:true};
  assert(scope.grabAssistantApiClaimAction(valid));
  for(const change of [{id:'TP261208438129'},{id:'../1032'},{id:0},{number:'LD261208438129'},{available:false},{apiConfirmedAt:now-8001},{apiConfirmedAt:undefined}])assert.equal(scope.grabAssistantApiClaimAction({...valid,...change}),null);
  scope.grabAssistantClaimPaused=()=>true;assert.equal(scope.grabAssistantApiClaimAction(valid),null);
  scope.grabAssistantClaimPaused=()=>false;scope.grabAssistantMatchesQueue=()=>false;assert.equal(scope.grabAssistantApiClaimAction(valid),null);
  const f=fixture(tab);await f.settle();const sender={tab:{id:tab==='check'?1:2,windowId:4,url:f.url}};
  const m=data=>f.message(data,sender);
  assert.equal(m({action:'reserveTake',ticketNo:valid.number,ticketId:'1032'}).value,true);
  const reply=m({action:'claimConfirmed',ticketNo:valid.number,ticketId:'1032'});await f.settle();
  assert.equal(reply.value.focused,true);assert(f.created.some(t=>t.url==='https://kefu.ttzzaaww.shop/admin/tickets/1032'&&t.active));
  assert(f.rows.some(t=>t.id===sender.tab.id&&t.url===f.url),'queue must remain open');
  const count=f.created.length;m({action:'claimConfirmed',ticketNo:valid.number,ticketId:'1032'});await f.settle();assert.equal(f.created.length,count,'duplicate confirmation must not open more details');
  console.log(tab,'PASS API entry only confirmed numeric IDs, correct queue/fresh snapshot/cooldown; confirmed ID-bound detail once while monitor remains open');
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
