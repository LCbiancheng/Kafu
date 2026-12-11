const {readSource}=require('./paths.cjs'),vm=require('node:vm'),assert=require('node:assert/strict');
let count=0;
for(const folder of ['check','review']){
 const ctx=vm.createContext({});vm.runInContext(readSource(folder,'arithmetic.js'),ctx);const solve=ctx.grabAssistantArithmetic;
 for(let a=0;a<=30;a++)for(let b=0;b<=30;b++)for(const [op,n] of [['+',a+b],['-',a-b],['x',a*b],['×',a*b],['÷',b?a/b:NaN],['➗',b?a/b:NaN]]){
  const answer=Number.isSafeInteger(n)?String(n):null;
  for(const suffix of ['=?','=?2','=2?','=?-']){assert.equal(solve(`${a}${op}${b}${suffix}`),answer);count++;}
 }
 assert.equal(solve('17-+9=7?','+'),'26');assert.equal(solve('17-+9=7?'),null);
 assert.equal(solve('14−1=?2'), '13');assert.equal(solve('14-12=?2'),'2');
 assert.equal(solve('142-1=?2',null,[2,1]),null);assert.equal(solve('14-1=?2',null,[2,1]),'13');
 for(const bad of ['14-1=?22','14-1=22?','14-1=?-2','14-1=2+?','14-1=?2+3','14-1=?2;alert(1)','14-1=42','14-1+2=?2','14-=?2','14--1=?2','1-1=?2x','99999-1=?2'])assert.equal(solve(bad),null,bad);
 assert.equal(solve('14+1=?2','-'),null);assert.equal(solve('14-1=?2','+'),null);
}
console.log('PASS 算术回归',count,'个组合；Unicode乘除、问号噪点、位数证据、非法输入和符号冲突');
