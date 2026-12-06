'use strict';
(() => {
  const e = PortfolioEngine;
  const STORAGE = 'moy-portfolio-lab-v1';
  const taipei = stamp => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Taipei',
      year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(stamp).map(x => [x.type,x.value]));
    return parts.year+'-'+parts.month+'-'+parts.day;
  };
  const id = () => globalThis.crypto.randomUUID();
  const clone = value => structuredClone(value);
  const strings = (x,max=400) => typeof x === 'string' && x.length > 0 && x.length <= max;
  const number = x => e.finite(x) && Math.abs(x) <= 1e12;
  const count = n => Number.isSafeInteger(n) && n > 0 && n <= 1e9;
  const timestamp = s => typeof s === 'string' && e.finite(Date.parse(s));
  const symbol = s => typeof s === 'string' && e.code.test(s);
  const filled = x => x && count(x.quantity) && e.positive(x.price) && number(x.gross) &&
    number(x.fee) && number(x.tax) && number(x.cash) && timestamp(x.observedAt);
  function blankPaper(capital) {
    return {capital,cash:capital,holdings:{},orders:[],nav:[],realized:0,applied:[], benchmark:null};
  }
  function create(name='未命名組合') {
    return {id:id(),name,capital:3000,equal:true,reserve:0,positions:[],rebalance:'hold',
      costs:{...e.startCosts},paper:blankPaper(3000)};
  }
  function validate(state) {
    const bookOK = book => book && strings(book.id,80) && strings(book.name,80) &&
      number(book.capital) && book.capital>0 && number(book.reserve) && book.reserve>=0 && book.reserve<100 &&
      typeof book.equal==='boolean' && ['hold','monthly','quarterly'].includes(book.rebalance) && e.validCosts(book.costs) &&
      Array.isArray(book.positions) && book.positions.length<=30 &&
      new Set(book.positions.map(x=>x?.symbol)).size===book.positions.length &&
      book.positions.every(x=>x && symbol(x.symbol) && number(x.weight) && x.weight>=0) && paperOK(book.paper);
    const paperOK = p => p && number(p.capital) && p.capital>0 && number(p.cash) && p.cash>=0 &&
      number(p.realized) && p.holdings && typeof p.holdings==='object' && !Array.isArray(p.holdings) &&
      Object.entries(p.holdings).every(([s,h])=>symbol(s)&&h&&count(h.units)&&number(h.cost)&&h.cost>=0) &&
      Array.isArray(p.orders) && new Set(p.orders.map(x=>x?.id)).size===p.orders.length &&
      p.orders.every(o=>o&&strings(o.id,80)&&symbol(o.symbol)&&count(o.units)&&e.positive(o.limit)&&
        strings(o.reason)&&timestamp(o.decidedAt)&&e.validDay(o.after)&&o.after===taipei(new Date(o.decidedAt))&&
        e.validCosts(o.costs)&&['buy','sell'].includes(o.side)&&['pending','filled','closed'].includes(o.state)&&
        (o.state==='pending'||(e.validDay(o.day)&&strings(o.source)&&strings(o.note)))&&
        (o.state!=='filled'||filled(o.fill))) &&
      Array.isArray(p.nav) && p.nav.every((r,i)=>r&&e.validDay(r.day)&&(i===0||p.nav[i-1].day<r.day)&&
        (r.value===null||number(r.value))&&(r.base===null||number(r.base))) &&
      Array.isArray(p.applied) && p.applied.every(x=>strings(x,100)) &&
      (p.benchmark===null||(p.benchmark&&Number.isSafeInteger(p.benchmark.units)&&p.benchmark.units>=0&&
        number(p.benchmark.cash)&&p.benchmark.cash>=0&&e.validDay(p.benchmark.day)&&e.validCosts(p.benchmark.costs)&&
        (p.benchmark.decisionAt===undefined||timestamp(p.benchmark.decisionAt))));
    if (!state||state.version!==1||!Array.isArray(state.books)||state.books.length<1||state.books.length>40||
        !state.books.every(bookOK)||new Set(state.books.map(b=>b.id)).size!==state.books.length||
        !state.books.some(b=>b.id===state.active)) throw Error('備份欄位、版本或交易格式不符');
    return state;
  }
  function fresh() { const book=create(); return {version:1,active:book.id,books:[book]}; }
  function read(storage) {
    const raw=storage.getItem(STORAGE);
    return raw ? validate(JSON.parse(raw)) : fresh();
  }
  function write(storage, value) { storage.setItem(STORAGE,JSON.stringify(validate(value))); }
  function order(book, spec, clock=new Date()) {
    if (!symbol(spec.symbol)||!['buy','sell'].includes(spec.side)||!count(spec.units)||!e.positive(spec.limit)||
        !strings(spec.reason?.trim())||!timestamp(clock.toISOString())||!e.validCosts(book.costs)) throw Error('請填正確的標的、整數股數、限價及理由');
    if (spec.side==='sell' && (book.paper.holdings[spec.symbol]?.units??0)<spec.units) throw Error('可賣股數不足');
    const decidedAt=clock.toISOString();
    book.paper.orders.push({...spec,id:id(),reason:spec.reason.trim(),decidedAt,after:taipei(clock),costs:clone(book.costs),state:'pending'});
  }
  function apply(p, event) {
    const key=event.symbol+'@'+event.day;
    if (p.applied.includes(key)) return;
    const h=p.holdings[event.symbol];
    if (h) {
      const units={ [event.symbol]:h.units };
      e.knownSplit(units,event);
      h.units=units[event.symbol];
    }
    if (event.symbol===e.BASE&&p.benchmark&&event.day>p.benchmark.day) {
      const units={ [e.BASE]:p.benchmark.units };
      e.knownSplit(units,event);
      p.benchmark.units=units[e.BASE];
    }
    p.applied.push(key);
  }
  const aligned = p => Boolean(p.orders.length && p.benchmark?.decisionAt === p.orders[0].decidedAt);
  const cumulative = (capital, value) => e.positive(capital) && e.finite(value) ? value/capital-1 : null;
  function advance(book, daily, calendar, events, clock=new Date()) {
    const p=clone(book.paper), today=taipei(clock), first=p.orders[0];
    if (!first) return p;
    const last=[p.nav.at(-1)?.day,...p.orders.filter(o=>o.state!=='pending').map(o=>o.day)]
      .filter(Boolean).sort().at(-1);
    const eligible=Object.fromEntries(Object.entries(daily).filter(([key,q])=>
      symbol(key)&&q&&e.validDay(q.day)&&q.day<=today));
    const pending=p.orders.filter(o=>o.state==='pending');
    const venues = keys => [...new Set(keys.map(e.marketOf))];
    const phase = (day, keys) => {
      if (keys.some(s=>eligible[s]?.day>day)) return 'missed';
      return keys.every(s=>eligible[s]?.day===day && e.positive(eligible[s].close)) ? 'ready' : 'wait';
    };
    const heldSymbols=()=>Object.keys(p.holdings);
    const orderMarket=(order,dayKeys)=>venues([e.BASE,...heldSymbols(),...dayKeys,order.symbol]);
    const groups=new Map();
    for (const o of pending) {
      const peers=p.orders.filter(x=>x.after===o.after).map(x=>x.symbol);
      const next=e.nextSession(o.after,orderMarket(o,peers),calendar);
      if(!next || next.day>today) continue;
      if(!groups.has(next.day)) groups.set(next.day,{shared:next.shared,orders:[]});
      groups.get(next.day).orders.push(o);
    }
    const markDay=eligible[e.BASE]?.day;
    const dates=[...new Set([...groups.keys(),markDay].filter(Boolean))].sort();
    for (const day of dates) {
      const group=groups.get(day), orders=group?.orders??[];
      const required=[...new Set([e.BASE,...heldSymbols(),...orders.map(o=>o.symbol)])];
      const state=phase(day,required);
      const close=(o,note)=>Object.assign(o,{state:'closed',day,
        source:eligible[o.symbol]?.source??o.symbol.split(':')[0]+' 官方交易日曆',note});
      if (orders.length && (state==='missed'||group.shared===false||day<(last??day))) {
        for(const o of orders)close(o,'首個後續交易日已錯過或無法共同核對，未成交');
        continue;
      }
      if (day<(last??day)||state!=='ready'||!e.session(day,venues(required),calendar)?.all) continue;
      // A delayed market may still publish this exact session. Skip nothing until it can be verified.
      if (orders.some(o=>!e.positive(eligible[o.symbol].turnover)) ||
          (orders.includes(first)&&!e.positive(eligible[e.BASE].turnover))) continue;
      for (const event of events) {
        if (event.day>day) continue;
        const previousFill=p.orders.some(o=>o.state==='filled'&&o.symbol===event.symbol&&o.day<event.day);
        if (previousFill||(event.symbol===e.BASE&&p.benchmark&&p.benchmark.day<event.day)) apply(p,event);
      }
      // The baseline has exactly one opportunity, tied to the first original decision.
      // A legacy comparison or a missed first session is preserved as unavailable.
      if (!p.benchmark && orders.includes(first) &&
          !events.some(event=>event.symbol===e.BASE&&event.day>first.after&&event.day<=day)) {
        const baseline=eligible[e.BASE], settings=first.costs;
        const units=e.afford(e.BASE,baseline.close,p.capital,settings);
        const fill=units ? e.tradeCosts('buy',e.BASE,baseline.close,units,settings) : null;
        if (fill&&fill.gross<=baseline.turnover*settings.participation/100) {
          p.benchmark={day,units,cash:e.money(p.capital+fill.cash),costs:clone(settings),decisionAt:first.decidedAt};
        }
      }
      for (const o of orders) {
        const q=eligible[o.symbol];
        if (events.some(h=>h.symbol===o.symbol&&h.day>o.after&&h.day<=day)) { close(o,'出現公司行動，原委託失效'); continue; }
        const fill=e.tradeCosts(o.side,o.symbol,q.close,o.units,o.costs);
        if ((o.side==='buy'?fill.price>o.limit:fill.price<o.limit)||fill.gross>q.turnover*o.costs.participation/100) {
          close(o,'未通過限價或成交金額上限'); continue;
        }
        const h=p.holdings[o.symbol];
        if (p.cash+fill.cash<0||(o.side==='sell'&&(h?.units??0)<o.units)) { close(o,'資金或持股不足'); continue; }
        if (o.side==='buy') p.holdings[o.symbol]={units:(h?.units??0)+o.units,cost:e.money((h?.cost??0)-fill.cash)};
        else {
          const share=h.cost*o.units/h.units;
          p.realized=e.money(p.realized+fill.cash-share);
          h.units-=o.units; h.cost=e.money(h.cost-share);
          if (!h.units) delete p.holdings[o.symbol];
        }
        p.cash=e.money(p.cash+fill.cash);
        Object.assign(o,{state:'filled',day,source:q.source,note:'官方收盤代理價、限價及流動性門檻；非真實成交',
          fill:{...fill,quantity:o.units,observedAt:clock.toISOString()}});
      }
      if (day<=first.after || first.state==='pending') continue;
      const value=e.money(p.cash+Object.entries(p.holdings).reduce((sum,[s,h])=>sum+h.units*eligible[s].close,0));
      const base=aligned(p) ? e.money(p.benchmark.cash+p.benchmark.units*eligible[e.BASE].close) : null;
      const row={day,value,base};
      if (p.nav.at(-1)?.day===day) p.nav[p.nav.length-1]=row;
      else p.nav.push(row);
    }
    return p;
  }
  globalThis.PortfolioPaper={STORAGE,taipei,create,fresh,validate,read,write,blankPaper,order,advance,aligned,cumulative};
})();
