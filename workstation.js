'use strict';
(() => {
  const core=MoyWorkstation, e=PortfolioEngine, paper=PortfolioPaper;
  const root=document.createElement('section');
  root.className='panel workstation';
  document.querySelector('#view-overview').prepend(root);
  const el=(parent,tag,text)=>{
    const node=document.createElement(tag);
    if(text!==undefined)node.textContent=text;
    parent.append(node);return node;
  };
  const para=(p,s)=>el(p,'p',s);
  const title=(p,s)=>el(p,'h3',s);
  const btn=(p,name,action)=>{
    const b=el(p,'button',name);b.type='button';b.onclick=action;return b;
  };
  const fmt=(v,n=2)=>e.finite(v)?new Intl.NumberFormat('zh-TW',{maximumFractionDigits:n}).format(v):'—';
  const pct=v=>e.finite(v)?fmt(v*100)+'%':'—';
  const time=v=>v&&Number.isFinite(Date.parse(v))&&v.length>10
    ?new Date(v).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'}):v??'—';
  const labels={price:'收盤價（原幣）',daily:'單日漲跌（%）',ma5:'5 日平均收盤價',ma10:'10 日平均收盤價',
    ma20:'20 日平均收盤價',ma60:'60 日平均收盤價',rsi:'相對強弱指數（14 日）',macd:'指數均線差離柱（12／26／9）',
    vol:'20 日年化波動率（%）',revenue:'月營收年增率（%）'};
  const acts={observe:'觀察',buy:'買入',sell:'賣出',hold:'暫不操作'};
  const panels={report:'每日報告',market:'市場簡報',radar:'監測雷達',health:'組合健康',journal:'決策日誌',data:'來源與備份'};
  const sources={quote:'官方收盤快照',history:'重點研究日線',fundamentals:'重點基本面',
    screener:'公開選股資料',sessions:'整市場日報封存'};
  let privateData, privateError=false, tab='report', modelDay='', bookId='', refreshed=false;
  try{const saved=localStorage.getItem(core.key);privateData=saved?core.validateState(JSON.parse(saved)):core.fresh();}
  catch{privateData=core.fresh();privateError=true;}
  const context={clock:new Date(),catalog:{},frames:{},calendar:null,actions:[]};
  let market;
  const heading=el(root,'h2','每日投資研究工作站');
  heading.id='workstation-heading';
  para(root,'先讀市場變化，再處理提醒與風險。私人監測在開啟網站後才計算。');
  const nav=el(root,'nav');nav.setAttribute('aria-label','每日工作站');
  if(globalThis.MoyStorageSafety?.boot==='recovered'){
    const notice=para(root,'上次的完整備份還原沒有完成，已在載入前自動放回原始資料，未變更任何資料。');
    notice.id='storage-safety-recovered';notice.setAttribute('role','alert');
  }
  const status=para(root,'準備公開資料…');status.setAttribute('role','status');
  const view=el(root,'div');view.className='workstation-content';
  const option=(p,value,label)=>{
    const o=el(p,'option',label);o.value=value;return o;
  };
  const field=(p,label,type,props={})=>{
    const parent=el(p,'label',label+' ');
    const input=el(parent,type==='select'||type==='textarea'?type:'input');
    if(input.tagName==='INPUT')input.type=type;
    Object.assign(input,props);return input;
  };
  function table(parent,headers,rows) {
    const box=el(parent,'div');box.className='workstation-scroll';box.tabIndex=0;
    const t=el(box,'table'), header=el(el(t,'thead'),'tr'), body=el(t,'tbody');
    for(const h of headers)el(header,'th',h).scope='col';
    for(const series of rows){
      const row=el(body,'tr');
      for(const cell of series)el(row,'td',String(cell??'—'));
    }
  }
  function commentary(parent,items){if(globalThis.MoyCommentary)parent.append(MoyCommentary.card(items));}
  function reportedDates(){return [...new Set(Object.values(market?.venues??{}).flatMap(x=>x.rows.map(d=>d.day)))].sort().reverse().slice(0,30);}
  function write(change){
    try{
      if(privateError)throw Error('現有工作站資料無法讀取。請先還原一份有效備份。');
      const raw=localStorage.getItem(core.key);
      const next=raw?core.validateState(JSON.parse(raw)):structuredClone(privateData);
      change(next);
      core.validateState(next);
      localStorage.setItem(core.key,JSON.stringify(next));privateData=next;
      return true;
    }catch(error){status.textContent=error.message;return false;}
  }
  function readLocal(key,fallback){
    try{return JSON.parse(localStorage.getItem(key)??'null')??fallback;}catch{return fallback;}
  }
  function books(){return readLocal(paper.STORAGE,{books:[]}).books??[];}
  function resolve(raw){
    const code=String(raw).normalize('NFKC').trim().replace(/^(twse|tpex):/i,venue=>venue.toLowerCase()==='twse:'?'TWSE:':'TPEx:').replace(/[a-z]$/i,x=>x.toUpperCase());
    if(e.code.test(code))return code;
    const choices=Object.keys(context.catalog).filter(k=>k.split(':')[1]===code);
    return choices.length===1?choices[0]:null;
  }
  function universe(){
    const fromWatch=readLocal('moy-screener-watch-v1',[]);
    return [...new Set([...fromWatch,...books().flatMap(b=>[...b.positions.map(x=>x.symbol),...Object.keys(b.paper.holdings)]),
      ...privateData.rules.map(r=>r.symbol)])].filter(x=>e.code.test(x));
  }
  function watchSymbols(p,label){
    const list=field(p,label,'text',{required:true,maxLength:32,placeholder:'0050 或 TWSE:0050'});
    const hints=el(p,'datalist');hints.id='workstation-symbols';list.setAttribute('list',hints.id);
    for(const s of universe())option(hints,s,context.catalog[s]?.name??s);
    return list;
  }
  function goResearch(symbol){
    const equity=document.querySelector('#view-equity');
    let note=equity.querySelector('.workstation-context');
    if(!note){note=document.createElement('p');note.className='panel workstation-context';equity.prepend(note);}
    note.textContent='來自工作站的提醒標的 '+symbol+' '+(context.catalog[symbol]?.name??'')+'。可在本頁自行查詢公開研究資料。';
    document.querySelector('#dashboard [data-go=equity]')?.click();
    note.scrollIntoView({block:'nearest'});
  }
  const mark=(symbol)=>core.metric('price',symbol,context);
  function backupDue(){
    const value=localStorage.getItem(core.backupKey);
    return !value||!e.finite(Date.parse(value))||context.clock.getTime()-Date.parse(value)>=7*86400000;
  }
  function calculate(){
    if(!context.calendar)return;
    const copy=structuredClone(privateData);
    let changed=core.alerts(copy,context).length>0;
    for(const item of copy.journal)for(const n of [5,20,60]){
      const key=item.id+'|'+n;
      if(Object.hasOwn(copy.reviews,key))continue;
      const row=core.review(item,n,context);
      if(row){copy.reviews[key]=row;changed=true;}
    }
    if(changed)write(next=>{
      const active=new Set(next.rules.map(r=>r.id));
      for(const [key,hit] of Object.entries(copy.alerts))
        if(active.has(hit.id)&&!Object.hasOwn(next.alerts,key))next.alerts[key]=hit;
      for(const [key,review] of Object.entries(copy.reviews))
        if(!Object.hasOwn(next.reviews,key))next.reviews[key]=review;
    });
  }
  function marketPanel(p){
    title(p,'每日市場簡報');
    const choices=reportedDates();
    if(!choices.length){para(p,'公開市場摘要暫時無法讀取。');return;}
    const select=field(p,'交易日期','select');
    for(const day of choices)option(select,day,day);
    select.value=choices.includes(modelDay)?modelDay:choices[0];
    select.onchange=()=>{modelDay=select.value;render();};
    for(const [venue,info] of Object.entries(market.venues)){
      const row=info.rows.find(x=>x.day===select.value);
      const card=el(p,'section');el(card,'h4',venue==='TWSE'?'上市市場':'上櫃市場');
      if(!row){para(card,'此交易日尚無核對資料。最新有效日 '+info.quoteDay+'。');continue;}
      const b=row.breadth;
      if(row.matched)para(card,'上漲 '+b.up+' ／ 持平 '+b.flat+' ／ 下跌 '+b.down+'。可比較 '+row.matched+' / '+row.total+' 檔，對照 '+(row.previous??'—')+'。');
      else para(card,'缺前一交易日或當日的可比較收盤，漲跌分布留白。涵蓋 0 / '+row.total+' 檔。');
      para(card,'成交金額 '+(row.turnover?'NT$'+fmt(row.turnover.value,0)+'（'+row.turnover.count+'/'+row.turnover.total+' 檔，'+(row.turnover.basis==='report'?'整市場報表':'現行名冊成交資料')+'）':'—')+'。同期口徑的前日差 '+fmt(row.turnoverChange,0)+' 元。');
      if(row.benchmark){
        const b=row.benchmark;
        para(card,'0050 收盤 '+fmt(b.close)+' 元；前一交易日 '+fmt(b.previousClose)+' 元；價格變動 '+pct(b.change)+'。');
      }
      const src=el(card,'a','官方日行情來源');src.href=info.archiveSource;
      para(card,'交易日期 '+row.day+'。最新收盤快照更新 '+time(info.updated)+'（'+info.quoteDay+'）。');
      const sectors=[...row.sectors].sort((a,b)=>b.change-a.change);
      if(sectors.length){
        const details=el(card,'details');el(details,'summary','產業強弱及樣本數');
        table(details,['產業','等權價格變動','樣本'],sectors.map(x=>[x.name,pct(x.change),x.count]));
      }
      commentary(card,[row.matched?'可比較的 '+row.matched+' 檔中，有 '+b.up+' 檔上漲、'+b.down+' 檔下跌。':'缺兩日皆有收盤資料的標的，漲跌分布留白。',
        '用同一標的的兩日收盤比較，產業採當期名冊分類及等權平均。','可看上漲是否集中在少數產業。',
        '缺價與異常跳價會排除。收盤變動無法說明新聞原因或之後走勢。',
        '像逐一比較同一籃菜兩天的價格，缺標價的菜不算進漲跌分布。']);
    }
  }
  function radar(p){
    title(p,'自選標的監測雷達');
    para(p,'私人觀察名單與組合共 '+universe().length+' 檔。新增條件才發出提醒，缺值或過期不觸發。');
    if(universe().length){
      const list=el(p,'details');el(list,'summary','查看整合名單與可用收盤');
      table(list,['標的','公司','收盤','日期'],universe().map(s=>[s,context.catalog[s]?.name,fmt(mark(s)?.value),mark(s)?.day]));
    }
    const form=el(p,'form');form.className='workstation-form';
    const symbol=watchSymbols(form,'監測標的');
    const kind=field(form,'指標','select'), op=field(form,'比較','select');
    for(const name of core.codes)option(kind,name,labels[name]);
    option(op,'gte','大於或等於');option(op,'lte','小於或等於');
    const limit=field(form,'提醒門檻','number',{required:true,step:'any'});
    const save=el(form,'button','新增監測條件');save.type='submit';
    form.onsubmit=ev=>{
      ev.preventDefault();const s=resolve(symbol.value);
      if(!s||!e.finite(limit.valueAsNumber)){status.textContent='請輸入可辨識的標的與門檻。';return;}
      if(write(next=>next.rules.push({id:crypto.randomUUID(),symbol:s,kind:kind.value,op:op.value,level:limit.valueAsNumber}))){
        calculate();render();status.textContent='條件已保存在本機。';
      }
    };
    for(const rule of privateData.rules){
      const data=core.metric(rule.kind,rule.symbol,context);
      const line=para(p,rule.symbol+' '+labels[rule.kind]+' '+(rule.op==='gte'?'≥':'≤')+' '+fmt(rule.level)+'。'+
        (data?'最新 '+fmt(data.value)+'（'+(data.period??data.day)+'）':'等待新資料或足夠樣本。')+' ');
      btn(line,'移除條件',()=>{if(write(x=>{x.rules=x.rules.filter(r=>r.id!==rule.id);}))render();});
    }
    title(p,'觸發紀錄');
    const hits=Object.values(privateData.alerts).reverse().slice(0,30);
    if(!hits.length)para(p,'尚無觸發紀錄。');
    for(const h of hits){
      const line=para(p,h.symbol+' '+labels[h.kind]+' '+(h.op==='gte'?'≥':'≤')+' '+fmt(h.level)+'，實際 '+fmt(h.value)+'（'+h.day+(h.period?' · '+h.period:'')+'）。 ');
      btn(line,'前往個股研究',()=>goResearch(h.symbol));
    }
    para(p,'單日漲跌＝今日收盤÷前一交易日收盤−1。均線為最近 N 個交易日平均。RSI 為 14 日 Wilder 平滑漲跌幅比。MACD 柱為 EMA12−EMA26 再扣 9 日訊號線。波動率為 20 個對數報酬的母體標準差 × √252。營收採官方同月年增率。');
    commentary(p,['條件可提醒何時回頭核對資料。','目前本機留有 '+privateData.rules.length+' 個條件及 '+Object.keys(privateData.alerts).length+' 筆觸發。',
      '可知道哪個數字越過原先設定的範圍。','漲跌與指標不能單獨證明買賣有利。','像設定溫度警示，達線後需要查明狀況。']);
  }
  function bookHealth(positions,cash){
    if(positions.some(p=>context.catalog[p.symbol]?.twd===false))return null;
    const latest=positions.map(pos=>[pos.symbol,mark(pos.symbol)]);
    const dates=new Set(latest.map(([,m])=>m?.day));
    if(dates.size>1||latest.some(([,m])=>!m))return null;
    const day=dates.values().next().value;
    const marks=Object.fromEntries(latest.map(([s,m])=>[s,m.value]));
    const info=core.breakdown(positions,cash,marks,context.catalog);
    if(!info)return null;
    const series=positions.map(p=>core.history(p.symbol,day,context.frames,context.calendar,context.actions));
    const overlap=series.length?Math.min(...series.map(s=>s.length)):0;
    const values=overlap>0 ? series[0].slice(-overlap).map(({day:date},i)=>({day:date,
      value:positions.reduce((sum,pos,k)=>sum+pos.units*series[k].at(i-overlap).price,0)+(cash??0)})) : [];
    const exact=overlap>0&&series.every(x=>x.slice(-overlap).every((r,i)=>r.day===values[i]?.day));
    const risk=exact&&values.length>=21?e.curveStats(values):null;
    return {...info,day,marks,values:exact?values:[],risk,count:exact?overlap:0};
  }
  function healthTable(p,h){
    if(!h){para(p,'報價日期不一致、缺價或含未換算的外幣標的時，集中度、曝險與風險留白。');return;}
    para(p,'估值日 '+(h.day??'—')+' · 現金比 '+pct(h.cashRatio)+' · 最大單一持股 '+pct(h.max)+' · 年化波動 '+pct(h.risk?.volatility)+' · 最大回撤 '+pct(h.risk?.drawdown)+'（共同 '+h.count+' 日）。');
    for(const [name,value,threshold] of core.breaches(h,privateData))
      para(p,name+'提醒：實際 '+pct(value)+'，門檻 '+fmt(threshold)+'%。');
    if(h.sectors.length)table(p,['產業／資產','持股市值占比'],h.sectors.map(([a,b])=>[a,pct(b)]));
  }
  function realHealth(){
    const real=readLocal('moy-treasury-v1',{}).accounts?.existing;
    if(!real)return null;
    const positions=real.positions.map(s=>({symbol:resolve(s.code)??'',units:s.shares,cost:s.cost}));
    const h=bookHealth(positions,real.cash);
    const prev=h?.values.at(-2);
    const trades=real.trades.filter(t=>prev?.day&&t.date>prev.day&&t.date<=h.day);
    const daily=prev&&!trades.length?h.values.at(-1).value-prev.value:null;
    return {h,daily,pnl:h?positions.reduce((sum,p)=>sum+p.units*(h.marks[p.symbol]-p.cost),0):null};
  }
  function simHealth(id){
    const book=books().find(b=>b.id===id)??books()[0];
    if(!book)return null;
    const sim=book.paper, latest=sim.nav.at(-1), prior=sim.nav.at(-2);
    const positions=Object.entries(sim.holdings).map(([symbol,v])=>({symbol,units:v.units}));
    const h=bookHealth(positions,sim.cash);
    const markets=[...new Set([...positions.map(x=>e.marketOf(x.symbol)), 'TWSE'])];
    const match=prior&&e.nextSession(prior.day,markets,context.calendar)?.day===latest?.day;
    const navRisk=sim.nav.length>=21?e.curveStats(sim.nav.slice(-61).filter(r=>e.finite(r.value))):null;
    return {book,h,latest,daily:match&&e.finite(prior.value)&&e.finite(latest.value)?latest.value-prior.value:null,
      return:paper.cumulative(sim.capital,latest?.value), base:paper.aligned(sim)?paper.cumulative(sim.capital,latest?.base):null,navRisk};
  }
  function health(p){
    title(p,'投資組合健康檢查');
    const limits=el(p,'div');limits.className='workstation-form';
    for(const [key,label,initial] of [['risk','集中度',50],['riskVol','年化波動',30],['riskDraw','最大回撤',20]]){
      const fieldNode=field(limits,label+'提醒門檻（%）','number',{value:privateData[key]??initial,min:.01,max:100,step:.01});
      fieldNode.onchange=()=>{if(write(x=>{x[key]=fieldNode.valueAsNumber;}))render();};
    }
    const real=realHealth();
    el(p,'h4','真實持股帳本');
    if(real){
      para(p,'持股單日估值損益 NT$'+fmt(real.daily)+' · 未實現損益 NT$'+fmt(real.pnl)+' · 累積報酬 —。');
      para(p,'真實帳本缺完整入出金與股利歷史；單日有交易或缺同期行情時留白。');
      healthTable(p,real.h);
    }else para(p,'目前沒有可讀取的真實持股帳本。');
    el(p,'h4','V0.9 模擬帳戶');
    const sim=simHealth(bookId);
    if(sim){
      const select=field(p,'模擬組合','select');
      for(const b of books())option(select,b.id,b.name);
      select.value=sim.book.id;select.onchange=()=>{bookId=select.value;render();};
      para(p,'模擬淨值日期 '+(sim.latest?.day??'—')+' · 單日損益 NT$'+fmt(sim.daily)+' · 原始本金報酬 '+pct(sim.return)+' · 0050 同期 '+pct(sim.base)+'。');
      if(sim.navRisk)para(p,'模擬已記錄淨值回撤 '+pct(sim.navRisk.drawdown)+'。');
      healthTable(p,sim.h);
    }else para(p,'可從策略實驗室建立 V0.9 模擬帳戶。');
    para(p,'現金比例＝現金÷總估值；產業曝險與最大持股比以持股市值為分母。風險使用共同交易日的現有持股價格與固定現金，成本留在實際淨值口徑中。');
    commentary(p,['真實帳本與模擬帳戶分開看。','單一持股門檻 '+fmt(privateData.risk)+'%，波動與回撤也有各自可調整的門檻。',
      '可辨識是否主要承擔單一公司或主要產業價格風險。','ETF 未穿透成分，現有持股回推的風險也不代表曾經持有的歷史績效。','像比較兩個獨立錢包，各自計算現金與資產。']);
  }
  function journal(p){
    title(p,'投資決策日誌');
    const form=el(p,'form');form.className='workstation-form';
    const symbol=watchSymbols(form,'決策標的'), action=field(form,'決策類別','select');
    for(const [k,v] of Object.entries(acts))option(action,k,v);
    const horizon=field(form,'預期觀察期限（交易日）','select');
    for(const n of [5,20,60])option(horizon,n,n);
    const fields={};
    for(const [k,label] of Object.entries({basis:'研究依據',hypothesis:'投資假設',risk:'風險',invalid:'反證條件'}))
      fields[k]=field(form,label,'textarea',{required:true,maxLength:4000,rows:2});
    el(form,'button','保存決策及當時快照').type='submit';
    form.onsubmit=ev=>{
      ev.preventDefault();const s=resolve(symbol.value);
      if(!s){status.textContent='請輸入明確的市場與代號。';return;}
      const now=new Date(), reading=mark(s);
      const indicators=Object.fromEntries(core.codes.filter(k=>k!=='price').flatMap(k=>{
        const result=core.metric(k,s,context);
        return result?[[k,result]]:[];
      }));
      const snapshot=reading?{...reading,indicators,source:market?.venues?.[e.marketOf(s)]?.archiveSource??'官方日行情'}:null;
      const row={id:crypto.randomUUID(),symbol:s,time:now.toISOString(),action:action.value,horizon:Number(horizon.value),snapshot,
        ...Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,v.value.trim()]))};
      if(write(next=>next.journal.push(row))){render();status.textContent='已保存決策；快照之後保持原樣。';}
    };
    if(!privateData.journal.length)para(p,'尚無決策紀錄。');
    for(const j of privateData.journal.slice().reverse()){
      const details=el(p,'details');el(details,'summary',j.symbol+' · '+acts[j.action]+' · '+time(j.time));
      para(details,'決策收盤快照 '+fmt(j.snapshot?.value)+' 元 · '+(j.snapshot?.day??'當時資料不足')+' · '+(j.snapshot?.source??'—'));
      if(j.snapshot?.indicators&&Object.keys(j.snapshot.indicators).length)
        table(details,['決策快照指標','數值','資料日','期別'],
          Object.entries(j.snapshot.indicators).map(([k,v])=>[labels[k],fmt(v.value),v.day,v.period]));
      para(details,'預期觀察 '+j.horizon+' 個交易日');
      for(const [label,text] of [['研究依據',j.basis],['投資假設',j.hypothesis],['風險',j.risk],['反證條件',j.invalid]])para(details,label+'　'+text);
      table(details,['決策後交易日','檢視日期','收盤','對決策快照價格變動'],[5,20,60].map(n=>{
        const r=privateData.reviews[j.id+'|'+n];return [n,r?.day,fmt(r?.close),pct(r?.return)];
      }));
    }
    para(p,'檢驗採原始收盤快照，遇公司行動、未能核對的交易日或滾動檔已移除日期時留白。價格變動不含交易成本和股息。');
  }
  function data(p){
    title(p,'資料來源與完整本機備份');
    const backup=localStorage.getItem(core.backupKey);
    para(p,(!backup?'尚無完整備份。':backupDue()?'已達七天未備份提醒。':'七天內已匯出備份。')+' 上次匯出 '+time(backup)+'。');
    const list=Object.entries(market?.attempts??{}).map(([k,v])=>[sources[k]??k,time(v.lastSuccess),
      time(v.attempt),'工作流程層級',v.state==='success'?'完成':v.state]);
    for(const [k,v] of Object.entries(market?.venues??{}))list.push([k+' 收盤',time(v.updated),time(market?.attempts?.quote?.attempt),v.quoteDay,market?.attempts?.quote?.state==='failure'?'保留最後有效資料':'有效快照']);
    for(const [k,v] of Object.entries(market?.sources??{}))list.push([k,time(v.update?.lastSuccessAt??v.retrieved),time(v.update?.attemptedAt),
      v.periods?.join(' ～ ')??(k.endsWith(':sessions')?v.retrieved:'—'),
      (v.update?.state??'—')+(v.update?.reason?' · '+v.update.reason:'')]);
    if(list.length)table(p,['來源','最後有效更新','最近嘗試','快照期別','狀態'],list);
    para(p,'個別財務指標的月份與季別見監測、選股研究室及個股資料。來源的失敗狀態可和最後有效快照同時存在。');
    btn(p,'匯出完整本機備份',()=>{
      try{
        localStorage.setItem(core.backupKey,new Date().toISOString());
        const payload=core.backup(localStorage);
        const url=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:'application/json'}));
        const link=document.createElement('a');link.href=url;link.download='moy-complete-backup.json';link.click();
        setTimeout(()=>URL.revokeObjectURL(url),1500);render();
      }catch(err){status.textContent=err.message;}
    });
    const upload=field(p,'還原完整本機備份','file',{accept:'application/json,.json'});
    upload.onchange=async()=>{
      try{
        const file=upload.files?.[0];
        if(!file)return;
        if(file.size>12e6)throw Error('備份檔超過 12 MB');
        const str=await file.text(), parsed=JSON.parse(str), unpack=fn=>x=>fn(JSON.parse(x));
        const validators={
          [core.key]:unpack(core.validateState),[core.backupKey]:x=>e.finite(Date.parse(x)),
          'moy-treasury-v1':unpack(x=>typeof valid==='function'&&valid(x)),
          'moy-study-v2':unpack(x=>Array.isArray(x)&&x.every(Number.isInteger)),
          'moy-treasury-reading-mode':x=>['both','professional'].includes(x),
          'moy-screener-watch-v1':unpack(x=>Array.isArray(x)&&x.every(s=>typeof s==='string'&&e.code.test(s))),
          [paper.STORAGE]:unpack(paper.validate)
        };
        if(confirm('要以備份取代此瀏覽器的實驗室、帳本及閱讀資料？')){
          core.restore(localStorage,parsed,validators);location.reload();
        }
      }catch(error){
        status.textContent=error.message;
        if(error.state==='pending')location.reload();
      }
      finally{upload.value='';}
    };
  }
  function report(p){
    title(p,'莫伊的每日研究報告');
    el(p,'h4','今日變化');
    const latest=Object.entries(market?.venues??{}).flatMap(([m,v])=>v.rows.length?[[m,v.rows.at(-1)]]:[]);
    if(!latest.length)para(p,'公開市場摘要尚未載入。');
    for(const [m,r] of latest)para(p,m+' '+r.day+' · 可比較 '+r.matched+'/'+r.total+' 檔。'+
      (r.matched?'上漲 '+r.breadth.up+' 檔、下跌 '+r.breadth.down+' 檔。':'漲跌分布留白。')+
      (r.benchmark?' 0050 價格變動 '+pct(r.benchmark.change)+'。':''));
    el(p,'h4','值得關注的訊號');
    const timeframe=reportedDates()[0];
    const hits=Object.values(privateData.alerts).filter(x=>x.day===timeframe||PortfolioPaper.taipei(new Date(x.triggered))===PortfolioPaper.taipei(context.clock));
    if(!hits.length)para(p,'本次沒有可顯示的新訊號。');
    for(const h of hits.slice(-5)){
      const row=para(p,h.symbol+' '+labels[h.kind]+' '+fmt(h.value)+'，門檻 '+fmt(h.level)+'（'+(h.period??h.day)+'）。 ');
      btn(row,'前往個股研究',()=>goResearch(h.symbol));
    }
    el(p,'h4','可能的風險');
    const real=realHealth(), sim=simHealth(bookId);
    for(const [name,h] of [['真實帳本',real?.h],['模擬帳戶',sim?.h]]){
      para(p,name+'最大單一持股 '+pct(h?.max)+'，提醒線 '+fmt(privateData.risk)+'%。');
      for(const [label,value,limit] of core.breaches(h,privateData))
        para(p,name+' '+label+' '+pct(value)+'，已達 '+fmt(limit)+'% 提醒線。');
    }
    el(p,'h4','尚待確認的資訊');
    if(backupDue()){const line=para(p,localStorage.getItem(core.backupKey)?'待處理：已達七天未備份提醒。 ':'待處理：尚無完整備份。 ');btn(line,'開啟完整備份',()=>{tab='data';render();});}
    const pending=privateData.rules.filter(r=>!core.metric(r.kind,r.symbol,context)).length;
    para(p,pending+' 個監測條件因行情日期、樣本或資料不足而待確認。市場兩所若日期不同，簡報各自呈現。');
    if(latest.length)commentary(p,['先看每個市場可以拿來比較的股票有多少。',
      latest.map(([m,r])=>m+' 有 '+r.matched+' 檔兩日可比').join('；')+'。',
      '可找出今日要回頭研究的標的及自己的集中風險。',
      '未評估消息因果，也未將規則提醒視為預測。','像先寫一張待辦清單，再決定今天要核對哪幾筆資料。']);
  }
  const draw={report,market:marketPanel,radar,health,journal,data};
  function render(){
    for(const b of nav.children)b.setAttribute('aria-pressed',String(b.dataset.tab===tab));
    view.replaceChildren();
    draw[tab](view);
  }
  for(const [k,label] of Object.entries(panels)){
    const b=btn(nav,label,()=>{tab=k;render();});b.dataset.tab=k;
  }
  async function read(path,gzip=false) {
    const r=await fetch(path,{cache:'no-cache'});
    if(!r.ok)throw Error('公開檔暫時無法讀取');
    if(!gzip)return r.json();
    const bytes=new Uint8Array(await r.arrayBuffer());
    if(bytes[0]===31&&bytes[1]===139){
      return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
    }
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  async function refresh(){
    if(refreshed)return;
    refreshed=true;context.clock=new Date();
    // This fixed public request list is independent of every local holding, rule and journal.
    const files=['./data/workstation.json','./data/portfolio/calendar.json',
      './data/portfolio/TWSE.json.gz','./data/portfolio/TPEx.json.gz','./data/market/actions.json'];
    const data=await Promise.allSettled(files.map(path=>read(path,path.endsWith('.gz'))));
    const [brief,c,tw,otc,actions]=data.map(r=>r.value);
    market=brief??market;context.calendar=c??context.calendar;
    context.catalog=market?.catalog??{};
    context.frames={TWSE:tw??{},TPEx:otc??{}};
    for(const [id,row] of Object.entries(context.catalog)){
      const [venue,code]=id.split(':');
      if(!e.validDay(row.quoteDay)||!e.positive(row.close))continue;
      const frame=context.frames[venue][row.quoteDay]??={};
      frame[code]??=row.close;
    }
    if(actions)context.actions=actions.events.filter(x=>['split','reverseSplit'].includes(x.kind))
      .map(x=>({symbol:x.market+':'+x.code,day:x.effectiveDate}));
    if(!actions){context.frames={};}
    calculate();render();
    status.textContent=data.every(r=>r.status==='fulfilled')?'公開資料已載入；本機分析已檢查。':'有公開資料無法讀取，缺值留白。私人紀錄仍可在本機操作。';
    refreshed=false;
  }
  btn(root,'重新檢查公開資料',refresh);
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')refresh();});
  document.querySelector('#dashboard').addEventListener('click',event=>{if(event.target.closest('[data-go=overview]')){render();refresh();}});
  addEventListener('storage',event=>{
    if(!core.stores.includes(event.key))return;
    if(event.key===core.key){
      try{privateData=event.newValue?core.validateState(JSON.parse(event.newValue)):core.fresh();privateError=false;}
      catch{privateError=true;}
    }
    render();refresh();
  });
  render();refresh();
})();
