'use strict';
(() => {
  const e = globalThis.PortfolioEngine;
  const key = 'moy-workstation-v1';
  const backupKey = 'moy-workstation-backup-at';
  const stores = [key, backupKey, 'moy-treasury-v1', 'moy-study-v2', 'moy-treasury-reading-mode',
    'moy-screener-watch-v1', 'moy-portfolio-lab-v1'];
  const positive = e.positive;
  const codes = ['price','daily','ma5','ma10','ma20','ma60','rsi','macd','vol','revenue'];
  const fresh = () => ({version:1,rules:[],alerts:{},journal:[],reviews:{},risk:50,riskVol:30,riskDraw:20});
  function shift(day, amount) {
    const d=new Date(day);
    d.setUTCDate(d.getUTCDate()+amount);
    return d.toISOString().slice(0,10);
  }
  function expected(clock, venue, calendar) {
    const day=PortfolioPaper.taipei(clock);
    const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Taipei',hour:'2-digit',hourCycle:'h23'}).format(clock));
    let target=hour<20?shift(day,-1):day;
    for(let i=0;i<45;i++,target=shift(target,-1)){
      const s=e.session(target,[venue],calendar);
      if(!s)return null;
      if(s.all)return target;
    }
    return null;
  }
  function history(symbol, end, frames, cal, actions=[]) {
    if(!e.validDay(end))return [];
    const [venue,code]=symbol.split(':');
    const out=[];
    let day=end;
    for(let i=0;i<120&&out.length<60;i++,day=shift(day,-1)){
      const status=e.session(day,[venue],cal);
      if(!status)break;
      if(!status.all)continue;
      const price=frames?.[venue]?.[day]?.[code];
      if(!positive(price))break;
      if(out.length&&(Math.abs(Math.log(out.at(-1).price/price))>=Math.log(1.3)||
          actions.some(a=>a.symbol===symbol&&a.day===out.at(-1).day)))break;
      out.push({price,day});
    }
    return out.reverse();
  }
  const avg = a => a.reduce((s,n)=>s+n,0)/a.length;
  const sma = (a,n) => a.length>=n?avg(a.slice(-n)):null;
  function ema(a, n) {
    if(a.length<n)return [];
    const result=[avg(a.slice(0,n))];
    for(const value of a.slice(n))result.push(result.at(-1)+(value-result.at(-1))*2/(n+1));
    return result;
  }
  function indicators(series) {
    const p=series.map(x=>x.price), value=p.at(-1)??null;
    const changes=p.slice(1).map((x,i)=>x-p[i]);
    const macdFast=ema(p,12).slice(14), macdSlow=ema(p,26);
    const diff=macdSlow.map((x,i)=>macdFast[i]-x), signal=ema(diff,9);
    let rsi=null;
    if(changes.length>=14){
      let gain=avg(changes.slice(0,14).map(x=>Math.max(x,0)));
      let loss=avg(changes.slice(0,14).map(x=>Math.max(-x,0)));
      for(const x of changes.slice(14)){
        gain=(13*gain+Math.max(x,0))/14; loss=(13*loss+Math.max(-x,0))/14;
      }
      rsi=loss===0?(gain===0?50:100):100-100/(1+gain/loss);
    }
    const logReturns=p.slice(1).map((x,i)=>Math.log(x/p[i])).slice(-20);
    const vol=logReturns.length===20?Math.sqrt(avg(logReturns.map(x=>(x-avg(logReturns))**2))*252)*100:null;
    return {price:value,daily:p.length>1?(value/p.at(-2)-1)*100:null,ma5:sma(p,5),ma10:sma(p,10),
      ma20:sma(p,20),ma60:sma(p,60),rsi,macd:signal.length?diff.at(-1)-signal.at(-1):null,vol};
  }
  function metric(kind, symbol, context) {
    const venue=e.marketOf(symbol), info=context.catalog[symbol];
    const today=PortfolioPaper.taipei(context.clock);
    const end=info?.quoteDay===today&&e.session(today,[venue],context.calendar)?.all
      ? today : expected(context.clock,venue,context.calendar);
    if(!end||!info||info.quoteDay!==end)return null;
    if(kind==='revenue'){
      const cell=info.metrics.growth;
      const local=PortfolioPaper.taipei(context.clock);
      return cell?.[4]==='valid'&&cell[5]>=local&&cell[1]<=local&&e.finite(cell[0])&&cell[2]
        ?{value:cell[0],day:cell[1],period:cell[2]}:null;
    }
    const rows=history(symbol,end,context.frames,context.calendar,context.actions);
    const value=indicators(rows)[kind];
    return e.finite(value)?{value,day:end,count:rows.length}:null;
  }
  function alerts(state, context) {
    const added=[];
    for(const rule of state.rules){
      const reading=metric(rule.kind,rule.symbol,context);
      if(!reading)continue;
      const id=rule.id+'|'+(reading.period??reading.day);
      if(Object.hasOwn(state.alerts,id))continue;
      if(rule.op==='gte'?reading.value>=rule.level:reading.value<=rule.level){
        const hit={...reading,...rule,triggered:context.clock.toISOString()};
        state.alerts[id]=hit;added.push(hit);
      }
    }
    return added;
  }
  function review(entry, horizon, context) {
    const {snapshot}=entry;
    if(!positive(snapshot?.value)||!e.validDay(snapshot.day))return null;
    const [venue,code]=entry.symbol.split(':');
    const anchor=PortfolioPaper.taipei(new Date(entry.time));
    const open=[venue], frame=context.frames[venue]??{};
    let day=anchor, previous=snapshot.value;
    for(let i=0;i<horizon;i++){
      const next=e.nextSession(day,open,context.calendar);
      if(!next||!Object.hasOwn(frame,next.day))return null;
      day=next.day;
      const price=frame[day][code];
      if(!positive(price)||Math.abs(Math.log(price/previous))>=Math.log(1.3))return null;
      previous=price;
    }
    const mark=frame[day][code];
    if(!positive(mark)||context.actions.some(a=>a.symbol===entry.symbol&&a.day>snapshot.day&&a.day<=day))return null;
    return {day,close:mark,return:mark/snapshot.value-1};
  }
  function breakdown(positions, cash, marks, catalog) {
    if(!positions.every(p=>positive(marks[p.symbol])&&positive(p.units)))return null;
    const gross=positions.reduce((s,p)=>s+p.units*marks[p.symbol],0);
    const net=e.finite(cash)?gross+cash:null;
    const sectors=Object.create(null);
    for(const p of positions){
      const info=catalog[p.symbol];
      const name=info?.kind==='etf'?'ETF（未拆解成分）':info?.industry||'未分類';
      sectors[name]=(sectors[name]??0)+p.units*marks[p.symbol];
    }
    const max=gross?Math.max(...positions.map(p=>p.units*marks[p.symbol]))/gross:null;
    return {gross,net,cashRatio:positive(net)?cash/net:null,max,
      sectors:Object.entries(sectors).map(([name,v])=>[name,v/gross]).sort((a,b)=>b[1]-a[1])};
  }
  function breaches(h, state) {
    if(!h)return [];
    return [
      ['集中度',h.max,state.risk],
      ['年化波動',h.risk?.volatility,state.riskVol??30],
      ['最大回撤',e.finite(h.risk?.drawdown)?Math.abs(h.risk.drawdown):null,state.riskDraw??20]
    ].filter(([,value,threshold])=>e.finite(value)&&value*100>=threshold);
  }
  function validateState(s) {
    const str = (x,n=4000) => typeof x==='string'&&x.length<=n;
    const stamp = x => typeof x==='string'&&e.finite(Date.parse(x));
    const id = x => str(x,100)&&/^[\w-]+$/.test(x);
    const reading = x => x&&e.finite(x.value)&&e.validDay(x.day);
    const limit = x => e.finite(x)&&x>0&&x<=100;
    const rule = r => r&&id(r.id)&&e.code.test(r.symbol)&&codes.includes(r.kind)&&
      ['gte','lte'].includes(r.op)&&e.finite(r.level);
    const decision = j => j&&id(j.id)&&e.code.test(j.symbol)&&stamp(j.time)&&['observe','buy','sell','hold'].includes(j.action)&&
      ['basis','hypothesis','risk','invalid'].every(k=>str(j[k]))&&[5,20,60].includes(j.horizon)&&
      (j.snapshot===null||(reading(j.snapshot)&&positive(j.snapshot.value)&&str(j.snapshot.source,200)&&
       (j.snapshot.indicators===undefined||map(j.snapshot.indicators,reading))));
    const obj = x => x&&typeof x==='object'&&!Array.isArray(x);
    const map = (x,check) => obj(x)&&Object.values(x).every(check);
    if(!s||s.version!==1||!Array.isArray(s.rules)||!s.rules.every(rule)||!Array.isArray(s.journal)||
      !s.journal.every(decision)||!map(s.alerts,x=>rule(x)&&reading(x)&&stamp(x.triggered))||
      !map(s.reviews,x=>x&&e.validDay(x.day)&&positive(x.close)&&e.finite(x.return))||
      !limit(s.risk)||[s.riskVol,s.riskDraw].some(x=>x!==undefined&&!limit(x)))throw Error('工作站資料格式無法驗證');
    return s;
  }
  function restore(storage, backup, validators) {
    if(!backup||backup.version!==1||backup.app!=='moy-workstation'||!backup.values||
      typeof backup.values!=='object'||Object.keys(backup.values).length!==stores.length||
      stores.some(k=>!Object.hasOwn(backup.values,k)))throw Error('完整備份格式不符');
    for(const k of stores){
      const value=backup.values[k];
      if(value!==null&&(typeof value!=='string'||!validators[k]?.(value)))throw Error('備份欄位無法驗證：'+k);
    }
    const prev=Object.fromEntries(stores.map(k=>[k,storage.getItem(k)]));
    const write=(k,v)=>v===null?storage.removeItem(k):storage.setItem(k,v);
    try{for(const k of stores)write(k,backup.values[k]);}
    catch(error){for(const k of stores)write(k,prev[k]);throw error;}
  }
  function backup(storage) {
    return {version:1,app:'moy-workstation',values:Object.fromEntries(stores.map(k=>[k,storage.getItem(k)]))};
  }
  globalThis.MoyWorkstation={key,backupKey,stores,codes,fresh,shift,expected,history,indicators,metric,alerts,review,
    breakdown,breaches,validateState,restore,backup};
})();
