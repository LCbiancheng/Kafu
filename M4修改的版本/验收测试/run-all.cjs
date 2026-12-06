const {spawnSync}=require('node:child_process'),path=require('node:path');
const jobs=[['test-dom-speed.cjs'],['test-startup.cjs'],['test-selection.cjs'],['test-pipeline.cjs'],['test-limits.cjs'],['test-background.cjs'],['test-ui.cjs'],['test-arithmetic.cjs'],...['check','review'].flatMap(tab=>[['test-verification.cjs',tab],['test-worker.cjs',tab]])];
for(const [name,...args] of jobs){const r=spawnSync(process.execPath,[path.join(__dirname,name),...args],{stdio:'inherit',env:process.env});if(r.status!==0)process.exit(r.status||1);}
console.log('PASS 全部本地功能验收。模拟接口，不访问真实队列。');
