// 页面重载（扩展重载 / 看门狗重启 / 崩溃恢复）期间入队的工单不能被永久跳过。
const assert=require('node:assert/strict'),{fixture}=require('./fixture.cjs');
const BASE=1800000000000;
const KEY=folder=>'grab-assistant-last-snapshot-v1-'+folder;
const order=no=>({id:9011,ticketNo:no,assignedAdminId:null,queuedAt:BASE-15000});
function store(initial){const m=new Map(Object.entries(initial));return{getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))};}
(async()=>{
 for(const folder of ['check','review']){
  // A：上次成功查询在 25 秒前（页面刚重载），重启期间入队、至今无人处理的单子要接手
  const noA='RA'+folder.slice(0,3)+'0000000';
  const a=fixture(folder,undefined,[order(noA)],[],{startAt:BASE,pageLoadAt:BASE,sessionStorage:store({[KEY(folder)]:String(BASE-25000)})});
  await a.ready();await a.advance(1200);
  a.add(noA);await a.mutate();await a.advance(1500);
  assert.equal(a.clicks.length,1,'reload within recovery window must claim the order that arrived while the page was down');

  // B：冷启动（没有快照记录）仍跳过存量工单
  const noB='RB'+folder.slice(0,3)+'0000000';
  const b=fixture(folder,undefined,[order(noB)],[],{startAt:BASE,pageLoadAt:BASE,sessionStorage:store({})});
  await b.ready();await b.advance(1200);
  b.add(noB);await b.mutate();await b.advance(1500);
  assert.equal(b.clicks.length,0,'cold start must still skip pre-existing orders');

  // C：快照太旧（10 分钟前）不复活存量工单
  const noC='RC'+folder.slice(0,3)+'0000000';
  const c=fixture(folder,undefined,[order(noC)],[],{startAt:BASE,pageLoadAt:BASE,sessionStorage:store({[KEY(folder)]:String(BASE-600000)})});
  await c.ready();await c.advance(1200);
  c.add(noC);await c.mutate();await c.advance(1500);
  assert.equal(c.clicks.length,0,'stale snapshot must not resurrect old orders');

  console.log(folder,'PASS baseline recovery: 重载期间入队的单仍接手，冷启动与过期快照仍跳过存量工单');
 }
})().catch(error=>{console.error(error.message);process.exit(1);});
