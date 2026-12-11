const vm=require('node:vm'),assert=require('node:assert/strict'),{readSource}=require('./paths.cjs'),{fixture}=require('./fixture.cjs');
function event(){return{fns:new Set(),addListener(fn){this.fns.add(fn);},removeListener(fn){this.fns.delete(fn);},emit(value){for(const fn of [...this.fns])fn(value);}};}
function port(tab,name='queue-poll'){const p={name,sender:{tab:{url:'https://fixture/queue?tab='+tab},frameId:0},onMessage:event(),onDisconnect:event(),sent:[],postMessage(m){this.sent.push(m);},disconnect(){this.disconnected=true;this.onDisconnect.emit();}};return p;}
function clock(tab){let now=0,id=0;const tasks=new Map();const scope=vm.createContext({Map,Date:{now:()=>now},setTimeout(fn,ms){const key=++id;tasks.set(key,{fn,at:now+ms});return key;},clearTimeout:key=>tasks.delete(key),grabAssistantMatchesQueue:url=>url==='https://fixture/queue?tab='+tab});vm.runInContext(readSource(tab,'queue-clock.js'),scope);return{connect:p=>scope.grabAssistantConnectQueueClock(p),tasks,advance(ms){const end=now+ms;for(;;){const next=[...tasks].sort((a,b)=>a[1].at-b[1].at)[0];if(!next||next[1].at>end)break;tasks.delete(next[0]);now=next[1].at;next[1].fn();}now=end;}};}
(async()=>{for(const tab of ['check','review']){
  // 后台时钟：连接后间隔一个周期才发 tick，期间的实时查询只重置周期
  let c=clock(tab),p=port(tab);
  assert(c.connect(p));
  assert.equal(p.sent[0].type,'queue-poll-ready');
  const tickCount=()=>p.sent.filter(m=>m.type==='queue-poll-tick').length;
  c.advance(300);
  assert.equal(tickCount(),0,'no tick before first interval');
  p.onMessage.emit({type:'queue-query-started'});
  c.advance(300);
  assert.equal(tickCount(),0,'realtime query resets idle period instead of adding a tick');
  c.advance(300);
  assert.equal(tickCount(),1,'idle tick fires after a full interval');
  assert.equal(c.tasks.size,1,'single scheduled timer');
  p.disconnect();
  assert.equal(c.tasks.size,0,'disconnect clears the timer');

  // 队列与 frame 校验
  c=clock(tab);
  p=port(tab==='check'?'review':'check');
  assert(c.connect(p));
  assert(p.disconnected,'wrong queue rejected');
  assert.equal(c.tasks.size,0);
  p=port(tab);
  p.sender.frameId=1;
  c.connect(p);
  assert(p.disconnected,'non-main frame rejected');
  assert.equal(c.tasks.size,0);

  // 后台调度优先于网页计时器；断连后退回网页计时并重连
  const ports=[];
  const connect=()=>{const q=port(tab);ports.push(q);queueMicrotask(()=>q.onMessage.emit({type:'queue-poll-ready'}));return q;};
  let f=fixture(tab,tab,[],undefined,{connect,minimumPageIntervalMs:60000});
  await f.ready();
  assert.equal(f.monitor().pollingMode,'background');
  const initial=f.requests.length;
  ports[0].onMessage.emit({type:'queue-poll-tick'});
  // 轮询改为 1 秒后，tick 触发的查询需要在更长窗口内完成
  await f.advance(1200);
  assert(f.requests.length>initial,'background tick still queries when page timer is clamped');
  ports[0].disconnect();
  assert.equal(f.monitor().pollingMode,'page-fallback');
  await f.advance(1000);
  assert.equal(ports.length,2,'reconnects after disconnect');
  assert.equal(f.monitor().pollingMode,'background');
  f.disable();
  assert(ports[1].disconnected);
  await f.advance(70000);
  assert.equal(f.activeTasks(),0,'stop clears every timer');
  console.log(tab,'PASS 1s background clock, realtime query resets period, wrong queue/frame rejected, background-preferred with page fallback and reconnect, stop cleanup');
}})().catch(e=>{console.error(e);process.exitCode=1;});
