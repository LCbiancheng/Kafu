const assert=require('node:assert/strict'),{fixture}=require('./background-fixture.cjs');
(async()=>{
 const f=fixture('check'),sender={tab:{id:1,url:f.url,windowId:4}};
 f.saved.barkUrl='https://api.day.app/TESTONLY';
 const skipped=(ticketNo,adminId,reason='该工单已有处理人，按设置不抢别人已接手的单')=>
  f.message({action:'recordActivity',entry:{phase:'skipped',ticketNo,reason,text:'claimable=false assigned='+adminId}},sender);
 await skipped('TP261224544148',55);await f.settle();
 assert.equal(f.fetches.length,1,'a newly skipped ticket must send one Bark miss alert');
 const url=decodeURIComponent(f.fetches[0].url);
 assert(url.includes('漏单了')&&url.includes('TP261224544148')&&url.includes('客服小羊'),'alert names the ticket and assignee');
 assert.equal(f.fetches[0].options.cache,'no-store');
 assert.equal(f.saved.barkMissSeen.TP261224544148>0,true);
 await skipped('TP261224544148',55);await f.settle();
 assert.equal(f.fetches.length,1,'same ticket must not alert twice within the dedupe window');
 await skipped('TP261224000047',47);await f.settle();
 assert.equal(f.fetches.length,1,'our own ticket must not be reported as missed');
 await f.message({action:'recordActivity',entry:{phase:'skipped',ticketNo:'TP261224000001',reason:'入队太久',text:'assigned=null'}},sender);await f.settle();
 assert.equal(f.fetches.length,1,'unrelated skips must not alert');
 f.saved.barkUrl='';await skipped('TP261224000002',54);await f.settle();
 assert.equal(f.fetches.length,1,'no configured Bark URL means no request');
 console.log('PASS missed ticket Bark alert is async, deduped, names assignee, ignores own/other skips');
})().catch(e=>{console.error(e);process.exitCode=1;});
