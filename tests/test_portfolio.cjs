const test=require('node:test');
const a=require('node:assert/strict');
require('../portfolio-engine.js');
require('../portfolio-paper.js');
const e=globalThis.PortfolioEngine,p=globalThis.PortfolioPaper;
const stock='TWSE:2330',fund='TWSE:0050',peer='TPEx:6488';
const free={...e.startCosts,commission:0,minimum:0,stockTax:0,etfTax:0,slip:0};
const model={...p.create('測試'),costs:free};
const d=['2026-11-30','2026-12-01','2026-12-02','2026-12-03','2026-12-04'];
const calendar=require('../portfolio-calendar.json');
const source='官方收盤測試';
const bookWith=(prices,volume=1000000)=>Object.fromEntries(prices.map((close,i)=>[d[i],{close,volume}]));
test('minimum fees, slippage, security-specific sell taxes and odd lots',()=>{
  const c={...e.startCosts,slip:0};
  a.equal(e.tradeCosts('buy',stock,90,1,c).cash,-110);
  a.equal(e.tradeCosts('sell',stock,100,10,c).tax,3);
  a.equal(e.tradeCosts('sell',fund,100,10,c).tax,1);
  a.equal(e.tradeCosts('buy',stock,100,1,{...c,slip:1}).price,101);
  const result=e.allocate({...model,capital:3000,reserve:10,positions:[{symbol:stock,weight:1}],costs:c},{[stock]:90});
  a.equal(result.rows[0].units,29);a.equal(result.rows[0].odd,29);a.equal(result.cash,370);
  a.equal(e.afford(stock,90,100,c),0);
  a.equal(e.allocate({...model,positions:[{symbol:stock,weight:1}]},{}),null);
});
test('common dates, missing data, covariance, drawdown and zero variance',()=>{
  const data={[stock]:bookWith([100,110,99,120]),[peer]:bookWith([200,220,198,240])};
  const timeline=e.sample(d,data,[stock,peer],[]);
  a.equal(timeline.skipped,1);
  const r=e.risk(timeline.returns,{[stock]:.5,[peer]:.5});
  a.ok(Math.abs(r.correlation[0][1]-1)<1e-10);
  a.ok(Math.abs(r.contribution[0]-.5)<1e-10);
  a.equal(e.risk({[stock]:[0,0]},{[stock]:1}).correlation[0][0],null);
  a.equal(e.risk({[stock]:[0]},{[stock]:1}),null);
  const dd=e.curveStats([100,120,90,110].map((value,i)=>({day:d[i],value})));
  a.equal(dd.drawdown,-.25);
  a.ok(Math.abs(e.stress({[stock]:.7},{[stock]:-.2})+.14)<1e-10);
});
test('orders use prior close, missing volume and missed sessions do not fill',()=>{
  const prices={[stock]:bookWith([100,109,111,112,115])};
  const outcome=e.backtest(d,prices,[],{[stock]:1},model,calendar);
  a.equal(outcome.trades[0].signal,d[0]);a.equal(outcome.trades[0].day,d[1]);
  a.equal(outcome.trades[0].quantity,27);
  const changed={[stock]:bookWith([100,150,151,152,153])};
  a.equal(e.backtest(d,changed,[],{[stock]:1},model,calendar).trades.length,0);
  const zero={[stock]:bookWith([100,101,102,103,104],0)};
  a.equal(e.backtest(d,zero,[],{[stock]:1},model,calendar).trades.length,0);
  a.equal(e.backtest([d[0],...d.slice(2)],prices,[],{[stock]:1},model,calendar).trades.length,0);
  a.equal(e.backtest(d,prices,[],{[stock]:1},{...model,rebalance:'monthly'},calendar).trades.every(t=>t.day>t.signal),true);
});
test('verified splits preserve wealth; unknown jumps and fractional splits stop',()=>{
  const data={[fund]:bookWith([100,100,25,25,25])};
  const events=[{symbol:fund,day:d[2],ratio:4}];
  a.equal(e.sample(d,data,[fund],events).returns[fund][1],0);
  a.throws(()=>e.sample(d,data,[fund],[]),/跳躍/);
  a.throws(()=>e.knownSplit({[fund]:1},{symbol:fund,ratio:.5}),/不足一股/);
  const result=e.backtest(d,data,events,{[fund]:1},model,calendar);
  a.equal(result.stats.return,0);
});
const quote=(day,price=50,turnover=1e7)=>({day,close:price,turnover,source});
const clock=day=>new Date(day+'T12:00:00+08:00');
test('paper order waits for later evidence, enforces limits and cash, then records P&L once',()=>{
  let book={...p.create('獨立帳戶'),costs:free};
  p.order(book,{symbol:stock,side:'buy',units:10,limit:55,reason:'模擬買入'},clock(d[0]));
  book.paper=p.advance(book,{[stock]:quote(d[0]),[fund]:quote(d[0])},calendar,[],clock(d[0]));
  a.equal(book.paper.orders[0].state,'pending');
  book.paper=p.advance(book,{[stock]:quote(d[1]),[fund]:quote(d[1])},calendar,[],clock(d[1]));
  a.equal(book.paper.cash,2500);a.equal(book.paper.nav[0].base,3000);
  p.order(book,{symbol:stock,side:'sell',units:4,limit:45,reason:'減碼'},clock(d[1]));
  book.paper=p.advance(book,{[stock]:quote(d[2],55),[fund]:quote(d[2])},calendar,[],clock(d[2]));
  a.equal(book.paper.realized,20);a.equal(book.paper.holdings[stock].units,6);
  book.paper=p.advance(book,{[stock]:quote(d[2],55),[fund]:quote(d[2])},calendar,[],clock(d[2]));
  a.equal(book.paper.realized,20);a.equal(book.paper.nav.length,2);
  a.throws(()=>p.order(book,{symbol:stock,side:'sell',units:10,limit:45,reason:'測試'},clock(d[2])),/股數不足/);
  p.order(book,{symbol:stock,side:'buy',units:100,limit:60,reason:'資金檢查'},clock(d[2]));
  book.paper=p.advance(book,{[stock]:quote(d[3],55),[fund]:quote(d[3])},calendar,[],clock(d[3]));
  a.match(book.paper.orders.at(-1).note,/資金或持股不足/);
});
test('missed paper session expires; invalid backups do not replace local data',()=>{
  const state=p.fresh(), b=state.books[0];b.costs=free;
  p.order(b,{symbol:stock,side:'buy',units:10,limit:100,reason:'不回填'},clock(d[0]));
  b.paper=p.advance(b,{[stock]:quote(d[2]),[fund]:quote(d[2])},calendar,[],clock(d[2]));
  a.match(b.paper.orders[0].note,/已錯過/);
  const map=new Map([['moy-treasury-v1','original']]);
  const storage={getItem:k=>map.get(k),setItem:(k,v)=>map.set(k,v)};
  p.write(storage,state);
  a.deepEqual(p.read(storage),state);
  const prior=map.get(p.STORAGE);
  a.throws(()=>p.write(storage,{...state,version:99}),/備份/);
  a.equal(map.get(p.STORAGE),prior);a.equal(map.get('moy-treasury-v1'),'original');
});

test('official holidays, settlement-only days and unverified year boundaries',()=>{
  const markets=['TWSE','TPEx'];
  a.deepEqual(e.nextSession('2026-02-11',markets,calendar),{day:'2026-02-23',shared:true});
  a.deepEqual(e.nextSession('2027-02-01',markets,calendar),{day:'2027-02-11',shared:true});
  a.deepEqual(e.nextSession('2027-09-10',markets,calendar),{day:'2027-09-13',shared:true});
  a.equal(e.nextSession('2027-12-30',markets,calendar),null);
  a.equal(e.nextSession('2026-11-30',markets,{markets:{TWSE:{2026:[]}}}),null);
});
test('historical account and benchmark cannot skip a missing official session',()=>{
  const prices={[peer]:bookWith([100,101,102,103,104]),[fund]:bookWith([100,101,102,103,104])};
  delete prices[peer][d[1]];
  const days=e.sample(d,prices,[peer,fund],[]).days, venues=['TWSE','TPEx'];
  for(const s of [peer,fund]){
    const sim=e.backtest(days,prices,[],{[s]:1},model,calendar,venues);
    a.equal(sim.trades.length,0);a.equal(sim.skipped,1);
  }
  const asymmetric={markets:{TWSE:{2026:[]},TPEx:{2026:['12-01']}}};
  a.equal(e.backtest(d,prices,[],{[fund]:1},model,asymmetric,venues).trades.length,0);
});
test('paper waits for both publication orders and retains exact matching first session and sunk costs',()=>{
  const costs={...free,minimum:20,slip:1};
  const tick=(day,price=100,turnover=1e7)=>quote(day,price,turnover);
  for(const early of [peer,fund]){
    const book={...p.create('上櫃與 0050'),costs}, late=early===peer?fund:peer;
    p.order(book,{symbol:peer,side:'buy',units:10,limit:120,reason:'同期上櫃'},clock(d[0]));
    book.paper=p.advance(book,{[early]:tick(d[1]),[late]:tick(d[0])},calendar,[],clock(d[1]));
    a.equal(book.paper.orders[0].state,'pending');
    a.equal(book.paper.benchmark,null);a.equal(book.paper.nav.length,0);
    book.paper=p.advance(book,{[peer]:tick(d[1]),[fund]:tick(d[1])},calendar,[],clock(d[1]));
    const f=book.paper.orders[0], base=book.paper.benchmark;
    a.equal(f.day,d[1]);a.equal(base.day,f.day);a.equal(base.decisionAt,f.decidedAt);
    a.equal(base.units,29);a.equal(base.cash,51);a.ok(p.aligned(book.paper));
    a.deepEqual(book.paper.nav,[{day:d[1],value:2970,base:2951}]);
    a.equal(p.cumulative(book.paper.capital,2970),2970/3000-1);
    a.equal(p.cumulative(book.paper.capital,2951),2951/3000-1);
    book.paper=p.advance(book,{[peer]:tick(d[2],103),[fund]:tick(d[1])},calendar,[],clock(d[2]));
    a.equal(book.paper.nav.length,1);
    book.paper=p.advance(book,{[peer]:tick(d[2],103),[fund]:tick(d[2],103)},calendar,[],clock(d[2]));
    a.deepEqual(book.paper.nav.at(-1),{day:d[2],value:3000,base:3038});
  }
});
test('a missed published session cannot start the benchmark later or rewrite legacy comparisons',()=>{
  const book={...p.create('缺漏上市日'),costs:free};
  const spec={symbol:peer,side:'buy',units:1,limit:80,reason:'缺行情'};
  p.order(book,spec,clock(d[0]));
  const later={[peer]:quote(d[2]),[fund]:quote(d[2])};
  const noSchedule={markets:{TWSE:{2026:[]}}};
  const paused=p.advance(book,later,noSchedule,[],clock(d[2]));
  a.equal(paused.orders[0].state,'pending');a.equal(paused.nav.length,0);
  book.paper=p.advance(book,later,calendar,[],clock(d[2]));
  a.equal(book.paper.orders[0].state,'closed');a.equal(book.paper.orders[0].day,d[1]);
  p.order(book,spec,clock(d[2]));
  book.paper=p.advance(book,{[peer]:quote(d[3]),[fund]:quote(d[3])},calendar,[],clock(d[3]));
  a.equal(book.paper.orders[1].state,'filled');a.equal(book.paper.benchmark,null);
  a.equal(book.paper.nav.at(-1).base,null);a.equal(p.cumulative(book.paper.capital,null),null);
  const legacy={...book.paper,benchmark:{day:d[3],units:1,cash:2950,costs:free}};
  a.equal(p.aligned(legacy),false);
});
