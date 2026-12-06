const test=require('node:test'), assert=require('node:assert/strict');
require('../storage-safety.js');
require('../portfolio-engine.js');
require('../portfolio-paper.js');
require('../workstation-core.js');
const w=globalThis.MoyWorkstation, p=globalThis.PortfolioPaper;
const calendar=require('../portfolio-calendar.json');
const symbol='TWSE:0050', peer='TPEx:6488';
const time=day=>new Date(day+'T21:30:00+08:00');
function fixture(){
  const start='2026-11-30', end='2026-12-04';
  const days=[start,'2026-12-01','2026-12-02','2026-12-03',end];
  const maps=code=>Object.fromEntries(days.map((day,i)=>[day,{[code]:100+i}]));
  const entry={quoteDay:end,metrics:{growth:[15,'2026-11-10','2026-10',[], 'valid','2026-12-05']}};
  return {clock:time(end),calendar,actions:[],catalog:{[symbol]:structuredClone(entry),[peer]:structuredClone(entry)},
    frames:{TWSE:maps('0050'),TPEx:maps('6488')}};
}
test('price and full-series formulas preserve missing samples',()=>{
  const context=fixture();
  assert.equal(w.metric('price',symbol,context).value,104);
  assert.equal(w.metric('ma5',symbol,context).value,102);
  assert.equal(w.metric('rsi',symbol,context),null);
  assert.equal(w.metric('ma20',symbol,context),null);
  delete context.frames.TWSE['2026-12-03'];
  assert.equal(w.metric('daily',symbol,context),null);
  assert.equal(w.metric('ma5',symbol,context),null);
  const series=Array.from({length:60},(_,i)=>({price:i+100}));
  const x=w.indicators(series);
  assert.equal(x.rsi,100);assert.equal(x.ma60,129.5);
  assert.ok(Math.abs(x.macd)<1e-10);assert.ok(x.vol>0);
});
test('delayed market and new trading date cannot raise stale alerts; same day deduplicates',()=>{
  const c=fixture(), state=w.fresh();
  state.rules.push({id:'price',symbol,kind:'price',op:'gte',level:100},{id:'peer',symbol:peer,kind:'price',op:'gte',level:100});
  c.catalog[peer].quoteDay='2026-12-03';
  assert.equal(w.alerts(state,c).length,1);
  assert.equal(w.alerts(state,c).length,0);
  c.catalog[peer].quoteDay='2026-12-04';
  assert.equal(w.alerts(state,c).length,1);
  c.clock=time('2026-12-07');
  assert.equal(w.alerts(state,c).length,0);
  c.catalog[symbol].quoteDay='2026-12-07';
  c.frames.TWSE['2026-12-07']={'0050':103};
  assert.equal(w.alerts(state,c).length,1);
  c.calendar=null;
  assert.equal(w.metric('price',symbol,c),null);
});
test('revenue date is not its fiscal period and the same period triggers once',()=>{
  const c=fixture(), state=w.fresh();
  state.rules.push({id:'revenue',symbol,kind:'revenue',op:'gte',level:10});
  assert.equal(w.alerts(state,c)[0].period,'2026-10');
  c.catalog[symbol].metrics.growth[1]='2026-11-11';
  assert.equal(w.alerts(state,c).length,0);
  c.clock=time('2026-12-06');
  assert.equal(w.metric('revenue',symbol,c),null);
});
test('snapshot remains immutable; exact 5, 20 and 60 sessions, missing links and company actions',()=>{
  const ctx=fixture(), now='2026-05-04';
  const entry={symbol,time:time(now).toISOString(),snapshot:{day:now,value:100,source:'交易所'}};
  const original=JSON.stringify(entry);
  let day=now;
  const all=[];
  for(let i=0;i<60;i++){
    day=PortfolioEngine.nextSession(day,['TWSE'],calendar).day;all.push(day);
    ctx.frames.TWSE[day]={'0050':101+i};
  }
  for(const n of [5,20,60]){
    const result=w.review(entry,n,ctx);
    assert.equal(result.day,all[n-1]);assert.equal(result.close,100+n);
  }
  assert.equal(JSON.stringify(entry),original);
  ctx.actions=[{symbol,day:all[3]}];
  assert.equal(w.review(entry,5,ctx),null);
  ctx.actions=[];delete ctx.frames.TWSE[all[2]];
  assert.equal(w.review(entry,5,ctx),null);
});
test('health valuation concentration, nullable cash and V0.9 comparison basis',()=>{
  const c=fixture();
  const h=w.breakdown([{symbol,units:10},{symbol:peer,units:20}],1000,{[symbol]:100,[peer]:200},c.catalog);
  assert.equal(h.cashRatio,1/6);assert.equal(h.max,.8);
  assert.equal(w.breakdown([{symbol,units:10}],null,{[symbol]:100},c.catalog).cashRatio,null);
  assert.equal(w.breakdown([{symbol,units:10}],0,{},{}),null);
  assert.deepEqual(w.breaches({...h,risk:{volatility:.29,drawdown:-.2}},{risk:80,riskVol:30,riskDraw:19}),
    [['集中度',.8,80],['最大回撤',.2,19]]);
  const book=p.create('test'), old=book.paper;
  old.nav=[{day:'2026-12-04',value:2970,base:2951}];
  assert.equal(p.aligned(old),false);
  assert.equal(p.cumulative(old.capital,old.nav[0].value),2970/3000-1);
});
test('full backup validates before writes and restores old ledger and workstation',()=>{
  const storage=new Map([['moy-treasury-v1','old1'],[w.key,JSON.stringify(w.fresh())],['other-app','other']]);
  const api={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
  const doc=w.backup(api);
  const validators=Object.fromEntries(w.stores.map(k=>[k,()=>true]));
  validators[w.key]=x=>w.validateState(JSON.parse(x));
  storage.set('moy-treasury-v1','new1');
  assert.throws(()=>w.restore(api,{...doc,values:{...doc.values,[w.key]:'{}'}},validators));
  assert.equal(storage.get('moy-treasury-v1'),'new1');
  w.restore(api,doc,validators);
  assert.equal(storage.get('moy-treasury-v1'),'old1');
  assert.equal(storage.get('other-app'),'other');
});
