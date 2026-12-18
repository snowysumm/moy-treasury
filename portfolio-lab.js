'use strict';
(() => {
  const e=PortfolioEngine, paper=PortfolioPaper;
  const view=document.querySelector('#view-strategy');
  const root=document.createElement('section');
  root.className='panel portfolio-lab';
  view.prepend(root);
  const el=(tag,text,parent=root)=>{
    const n=document.createElement(tag);
    if(text!=null)n.textContent=text;
    if(parent)parent.append(n);
    return n;
  };
  const dollars=n=>Number.isFinite(n)?'NT$'+n.toLocaleString('zh-TW',{maximumFractionDigits:2}):'—';
  const pc=n=>Number.isFinite(n)?(n*100).toFixed(2)+'%':'—';
  const numeric=n=>Number.isFinite(n)?n.toFixed(3):'—';
  const grid=parent=>{const n=el('div',null,parent);n.className='lab-grid';return n;};
  const button=(name,parent,fn)=>{const n=el('button',name,parent);n.type='button';n.onclick=fn;return n;};
  const field=(label,type,parent,settings={})=>{
    const input=el(type==='select'?'select':'input',null,el('label',label+' ',parent));
    if(type!=='select')input.type=type;
    Object.assign(input,settings);
    return input;
  };
  const option=(select,value,label)=>{el('option',label,select).value=value;};
  const collapse=(name,parent)=>{const n=el('details',null,parent);el('summary',name,n);return n;};
  const explain=(parent,rows)=>{
    if(globalThis.MoyCommentary)parent.append(MoyCommentary.card(rows));
  };
  const table=(parent,headers,rows)=>{
    const sc=el('div',null,parent);sc.className='lab-scroll';
    const sheet=el('table',null,sc), head=el('tr',null,el('thead',null,sheet)), body=el('tbody',null,sheet);
    headers.forEach(x=>{el('th',x,head).scope='col';});
    rows.forEach(row=>{const tr=el('tr',null,body);row.forEach(x=>el('td',String(x??'—'),tr));});
  };
  el('h2','投資組合實驗室');
  el('p','所有組合、模擬委託與備份只在瀏覽器處理。歷史實驗以現有標的事後選定，無歷史財報因子選股。');
  const status=el('p','');status.setAttribute('role','status');
  const controls=grid(root), picker=field('目前組合','select',controls), other=field('比較另一組合','select',controls);
  const title=field('組合名稱','text',controls,{maxLength:80});
  const capital=field('配置／回測初始資金','number',controls,{min:1,max:1e9,step:1});
  const reserve=field('保留現金 %','number',controls,{min:0,max:99.99,step:.01});
  const weighting=field('配置方式','select',controls);
  option(weighting,'equal','等權');option(weighting,'custom','自訂相對權重');
  const rebalance=field('歷史策略','select',controls);
  for(const r of [['hold','買入持有'],['monthly','每月再平衡'],['quarterly','每季再平衡']])option(rebalance,...r);
  button('新建組合',controls,()=>edit(next=>{const b=paper.create('組合 '+(next.books.length+1));next.books.push(b);next.active=b.id;}));
  const costArea=collapse('交易成本假設',root);
  const costGrid=grid(costArea);
  const costs={};
  for(const [k,label] of Object.entries({commission:'經紀手續費 %',minimum:'每筆最低手續費 NT$',stockTax:'股票賣出稅 %',etfTax:'ETF 賣出稅 %',slip:'單邊滑價 %',participation:'成交參與上限 %'})){
    costs[k]=field(label,'number',costGrid,{min:0,step:.0001});
  }
  el('p','手續費與最低費用依券商而異。股票賣出預設 0.3%，一般 ETF 為 0.1%。合格債券 ETF 免稅、其他例外及歷史稅制須自行核對。若同組 ETF 適用不同稅率，請分組試算。',costArea);
  for(const [label,url] of [['證券交易稅條例','https://law-out.mof.gov.tw/LawContent.aspx?id=FL006079'],
    ['證交所零股規則','https://www.twse.com.tw/en/products/system/trading.html'],
    ['證交所經紀手續費','https://twse-regulation.twse.com.tw/TW/law/DOC01_print.aspx?FLCODE=fl007304&FLNO=94']]){
    const link=el('a',label+'　',costArea);link.href=url;
  }
  const assets=grid(root), search=field('上市／上櫃代號','text',assets,{autocomplete:'off'});
  const list=el('datalist',null,root);list.id='portfolio-symbols';search.setAttribute('list',list.id);
  button('加入組合',assets,()=>{const q=search.value.trim().toUpperCase();const record=Object.keys(catalog).find(x=>x.toUpperCase()===q||x.split(':')[1]===q);if(record)add(record);else say('此代號未見於目前公開名冊。');});
  button('從本機觀察名單加入',assets,()=>{
    try {
      const saved=JSON.parse(localStorage.getItem('moy-screener-watch-v1')??'[]');
      const candidates=Array.isArray(saved)?saved.filter(key=>Object.hasOwn(catalog,key)&&!catalog[key].blocked):[];
      if(!candidates.length){say('本機觀察名單中沒有可辨識的標的。');return;}
      edit(next=>{const b=get(next);for(const symbol of candidates)if(b.positions.length<30&&!b.positions.some(x=>x.symbol===symbol))b.positions.push({symbol,weight:1});},true);
    }catch{say('本機觀察名單格式無法讀取。');}
  });
  const selections=el('div');
  const allocationArea=el('div');
  el('h3','歷史回測與風險');
  const historyGrid=grid(root);
  const mode=field('資料範圍','select',historyGrid);
  option(mode,'rolling','最近約 60 個交易日（風險）');option(mode,'research','研究名單歷史（含回測）');
  const from=field('開始日','date',historyGrid), to=field('結束日','date',historyGrid);
  const decline=field('假設各標的一律下跌 %','number',historyGrid,{value:20,min:0,max:100,step:.1});
  button('執行歷史分析',historyGrid,()=>run());
  const hist=el('div');
  el('h3','獨立模擬交易帳戶');
  const pgrid=grid(root), paperCapital=field('模擬帳戶初始資金','number',pgrid,{min:1,max:1e9,step:1});
  const pSymbol=field('模擬標的','select',pgrid), side=field('買賣','select',pgrid);
  option(side,'buy','買入');option(side,'sell','賣出');
  const units=field('整數股數','number',pgrid,{min:1,step:1,value:1});
  const limit=field('模擬限價 NT$','number',pgrid,{min:.01,step:.01});
  const reason=field('決策理由','text',pgrid,{maxLength:400});
  button('記錄模擬委託',pgrid,()=>{
    if(!Object.hasOwn(catalog,pSymbol.value)||catalog[pSymbol.value].blocked){say('請先加入有效標的。');return;}
    edit(next=>paper.order(get(next),{symbol:pSymbol.value,side:side.value,units:units.valueAsNumber,
      limit:limit.valueAsNumber,reason:reason.value}));
  });
  button('依後續官方收盤更新',pgrid,()=>refreshPaper());
  el('p','委託以台灣日期記錄，當天絕不模擬成交。等候官方日曆的首個後續交易日與所有相關市場同日行情，錯過即失效。以限價、收盤代理價及市場成交金額檢查可成交情境。');
  const pview=el('div');
  explain(root,['先記錄決策與委託，等待下一個可核對交易日。','已實現＝賣出扣費稅所得減已賣股成本。未實現＝持股同日估值減剩餘成本。','同期淨值由模擬現金加持股同日市值，並與同日 0050 比較。','缺價就不計完整淨值；這裡的成交條件只能描述試算。','像先寫購物清單與最高願付價格，再看隔天是否有貨和預算。']);
  const backup=grid(root);
  const file=field('匯入實驗室備份','file',backup,{accept:'application/json,.json'});
  button('匯出實驗室備份',backup,()=>{
    const url=URL.createObjectURL(new Blob([JSON.stringify(state,null,2)],{type:'application/json'}));
    const a=el('a',null,null);a.href=url;a.download='moy-portfolio-lab.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  });
  file.onchange=async()=>{
    const source=file.files?.[0];
    if(!source)return;
    try{
      if(source.size>8e6)throw Error('備份檔案過大');
      const next=paper.validate(JSON.parse(await source.text()));
      if(confirm('要以這份備份取代目前的實驗室組合與模擬帳戶？')){
        paper.write(localStorage,next);state=next;blocked=false;render();say('實驗室備份已還原。');
      }
    }catch(error){say(error.message);}
    finally{file.value='';}
  };
  let state, catalog={}, pending, request=0, charts=[];
  const say=message=>{status.textContent=message;};
  const get=(s=state)=>s.books.find(x=>x.id===s.active);
  let blocked=false;
  try{state=paper.read(localStorage);}catch{state=paper.fresh();blocked=true;say('既有實驗室資料無法讀取，請匯入有效備份。');}
  function edit(apply,keep=false){
    try{
      if(blocked)throw Error('請先還原備份，原有資料已保留');
      const next=structuredClone(state);
      apply(next);paper.write(localStorage,next);state=next;
      if(!keep)say('已保存在本機。');
      render();return true;
    }catch(error){say(error.message);return false;}
  }
  function add(symbol){
    if(!e.code.test(symbol)){say('不支援此市場代號。');return;}
    if(catalog[symbol]?.blocked){say('無法確認標的適用的新台幣股票或 ETF 交易口徑。');return;}
    if(get().positions.some(p=>p.symbol===symbol)){say('此標的已在目前組合。');return;}
    edit(next=>get(next).positions.push({symbol,weight:1}));
  }
  globalThis.PortfolioLab={add(symbol){
    go('strategy');
    add(symbol);
  }};
  function clearCharts(){charts.forEach(x=>x.disconnect());charts=[];hist.replaceChildren();request++;}
  const bind=(n,apply)=>{n.onchange=()=>{if(edit(next=>apply(get(next))))clearCharts();};};
  picker.onchange=()=>{if(edit(next=>{next.active=picker.value;}))clearCharts();};
  bind(title,b=>{b.name=title.value.trim();});
  bind(capital,b=>{b.capital=capital.valueAsNumber;});
  bind(reserve,b=>{b.reserve=reserve.valueAsNumber;});
  bind(weighting,b=>{b.equal=weighting.value==='equal';});
  bind(rebalance,b=>{b.rebalance=rebalance.value;});
  for(const [key,input] of Object.entries(costs))bind(input,b=>{b.costs[key]=input.valueAsNumber;});
  bind(paperCapital,b=>{
    if(b.paper.orders.length||b.paper.nav.length)throw Error('已有模擬紀錄，請用新組合調整起始資金');
    b.paper=paper.blankPaper(paperCapital.valueAsNumber);
  });
  function render(){
    const book=get(), comparison=other.value, tradeSymbol=pSymbol.value;
    picker.replaceChildren();other.replaceChildren();pSymbol.replaceChildren();option(other,'','不比較');
    for(const b of state.books){option(picker,b.id,b.name);if(b.id!==book.id)option(other,b.id,b.name);}
    picker.value=book.id;if(state.books.some(b=>b.id===comparison&&b.id!==book.id))other.value=comparison;
    title.value=book.name;capital.value=book.capital;reserve.value=book.reserve;
    weighting.value=book.equal?'equal':'custom';rebalance.value=book.rebalance;paperCapital.value=book.paper.capital;
    for(const [key,input] of Object.entries(costs))input.value=book.costs[key];
    selections.replaceChildren();
    for(const p of book.positions){
      const name=p.symbol+' '+(catalog[p.symbol]?.name??'');
      const group=grid(selections);
      const weight=field(name+' 權重','number',group,{value:p.weight,min:0,step:.01,disabled:book.equal});
      bind(weight,b=>{b.positions.find(x=>x.symbol===p.symbol).weight=weight.valueAsNumber;});
      button('移除 '+p.symbol,group,()=>{if(edit(next=>{get(next).positions=get(next).positions.filter(x=>x.symbol!==p.symbol);}))clearCharts();});
    }
    for(const key of new Set([...book.positions.map(p=>p.symbol),...Object.keys(book.paper.holdings)])){
      option(pSymbol,key,key+' '+(catalog[key]?.name??''));
    }
    if([...pSymbol.options].some(o=>o.value===tradeSymbol))pSymbol.value=tradeSymbol;
    allocationArea.replaceChildren();pview.replaceChildren();
    if(book.positions.length){
      const quotes=Object.fromEntries(book.positions.map(p=>[p.symbol,catalog[p.symbol]?.close]));
      try{
        const alloc=e.allocate(book,quotes);
        el('h3','目前報價的配置試算',allocationArea);
        if(alloc){
          el('p','保留現金及成本後剩餘現金 '+dollars(alloc.cash),allocationArea);
          table(allocationArea,['標的','官方報價日','整數股','整張／零股','目標權重','估值權重','偏差','支出含成本'],
            alloc.rows.map(r=>[r.symbol,catalog[r.symbol]?.day,r.units,r.lots+'／'+r.odd,pc(r.target),pc(r.actual),pc(r.deviation),dollars(r.expense)]));
        }else el('p','至少一檔缺收盤價，配置結果保留空白。',allocationArea);
        explain(allocationArea,['先留現金，再用剩餘預算分配整數股。','每檔按預算與含費用買價向下取整。','比較目標和實際估值比重。',
          '報價是各證券最新公布的收盤價，交易日可能不同，試算不代表實際成交。','像用固定預算買整盒商品，盒數只能向下取整。']);
      }catch(error){el('p',error.message,allocationArea);}
    }
    const p=book.paper, held=Object.entries(p.holdings), dates=new Set(held.map(([s])=>catalog[s]?.day));
    const all=dates.size<=1&&held.every(([s])=>e.positive(catalog[s]?.close));
    const unrealized=all ? held.reduce((sum,[s,h])=>sum+h.units*catalog[s].close-h.cost,0) : null;
    el('p','模擬現金 '+dollars(p.cash)+' · 已實現 '+dollars(p.realized)+' · 未實現 '+dollars(unrealized),pview);
    if(held.length)table(pview,['持股','股數','總成本','最新官方報價日','估值'],
      held.map(([s,h])=>[s,h.units,dollars(h.cost),catalog[s]?.day,dollars(e.positive(catalog[s]?.close)?h.units*catalog[s].close:null)]));
    if(p.orders.length)table(pview,['決策時間','標的與方向','股數／限價','理由','狀態','行情與假設'],
      p.orders.slice().reverse().map(o=>[new Date(o.decidedAt).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'}),o.symbol+' '+o.side,
        o.units+'／'+dollars(o.limit),o.reason,o.fill?'成交 '+dollars(o.fill.price)+' · 費 '+dollars(o.fill.fee)+' · 稅 '+dollars(o.fill.tax):
          o.state==='pending'?'等待後續交易日':'未成交',o.day?[o.day,o.source,o.note].join(' · '):'—']));
    if(p.orders.length){
      const synced=paper.aligned(p), latest=p.nav.at(-1), paired=synced ? latest?.base : null;
      el('p','原始投入 '+dollars(p.capital)+' · 首次決策 '+p.orders[0].after+
        (synced?' · 共同起始交易日 '+p.benchmark.day:' · 尚無可核對的 0050 同期基準'),pview);
      if(latest){
        el('p','最新淨值 '+latest.day+' · 組合 '+dollars(latest.value)+' · 0050 '+dollars(paired)+
          ' · 資金報酬 '+pc(paper.cumulative(p.capital,latest.value))+' · 0050 '+pc(paper.cumulative(p.capital,paired)),pview);
        table(pview,['交易日','組合淨值','0050 同期淨值'],p.nav.slice().reverse()
          .map(r=>[r.day,dollars(r.value),dollars(synced?r.base:null)]));
      }
    }
  }

  const calendarPath='./data/portfolio/calendar.json';
  const cache=new Map();
  function read(url,zipped=false){
    if(!cache.has(url))cache.set(url,fetch(url,{cache:'no-cache'}).then(async r=>{
      if(!r.ok)throw Error('公開行情暫時無法載入');
      if(!zipped)return r.json();
      const bytes=new Uint8Array(await r.arrayBuffer());
      if(bytes[0]!==31||bytes[1]!==139)return JSON.parse(new TextDecoder().decode(bytes));
      if(!globalThis.DecompressionStream)throw Error('瀏覽器缺少 gzip 讀取功能');
      return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
    }).catch(error=>{cache.delete(url);throw error;}));
    return cache.get(url);
  }
  function manifest(){
    return pending??=Promise.all([read('./data/screener.json'),read('./data/tw-quotes.json')]).then(([screen,quotes])=>{
      const values={};
      for(const row of screen.instruments){
        const group=quotes.markets[row.market];
        const q=group?.tradeDate===row.quoteDay ? group.securities?.[row.code] : null;
        const t=row.metrics.turnover;
        values[row.market+':'+row.code]={name:row.name,industry:row.industry,kind:row.kind,
          blocked:/-DR\b|\+[^ ]*U$/i.test(row.name)||(row.kind==='etf'&&/[KC]$/.test(row.code)),
          close:q?.close??null,day:row.quoteDay,turnover:t?.[1]===row.quoteDay&&t?.[4]==='valid'?t[0]:null,
          source:row.market+' 官方盤後收盤'};
      }
      catalog=values;list.replaceChildren();
      for(const [key,q] of Object.entries(values)){const o=el('option',null,list);o.value=key;o.label=q.name;}
      render();return values;
    }).catch(error=>{pending=undefined;throw error;});
  }
  async function rolling(symbols){
    const markets=[...new Set(symbols.map(s=>s.split(':')[0]))];
    const idx=await read('./data/portfolio/index.json');
    const books=await Promise.all(markets.map(m=>read('./data/portfolio/'+idx.markets[m].file,true)));
    return Object.fromEntries(markets.map((m,i)=>[m,books[i]]));
  }
  async function marketData(symbols,scope){
    const [actions,index]=await Promise.all([read('./data/market/actions.json'),read('./data/market/index.json')]);
    const events=actions.events.filter(event=>['split','reverseSplit'].includes(event.kind))
      .map(event=>({symbol:event.market+':'+event.code,day:event.effectiveDate,ratio:event.shareRatio}));
    const data={};
    if(scope==='research'){
      const groups=await Promise.all(symbols.map(async symbol=>{
        const r=index.records[symbol];
        if(!r?.years.length)throw Error(symbol+' 尚無研究日線，請改用短期風險或申請回補');
        const years=r.years.filter(y=>(!from.value||y>=from.value.slice(0,4))&&(!to.value||y<=to.value.slice(0,4)));
        const frames=await Promise.all(years.map(y=>read('./data/market/'+r.market+'/'+r.code+'/'+y+'.json.gz',true)));
        return Object.fromEntries(frames.flat().map(([d,,, ,c,v])=>[d,{close:c,volume:v}]));
      }));
      symbols.forEach((s,i)=>{data[s]=groups[i];});
    }else{
      const books=await rolling(symbols);
      for(const symbol of symbols){
        const [market,code]=symbol.split(':');
        data[symbol]=Object.fromEntries(Object.entries(books[market]).map(([day,row])=>[day,{close:row[code]??null,volume:null}]));
      }
    }
    const dates=[...new Set(Object.values(data).flatMap(Object.keys))].sort()
      .filter(d=>(!from.value||d>=from.value)&&(!to.value||d<=to.value));
    return {events,data,dates};
  }
  async function refreshPaper(){
    const active=state.active;
    try{
      for(const url of ['./data/screener.json','./data/tw-quotes.json','./data/portfolio/index.json','./data/market/actions.json']) cache.delete(url);
      for(const key of cache.keys()) if(key.startsWith('./data/portfolio/'))cache.delete(key);
      pending=undefined;
      const daily=await manifest(), book=get();
      if(book.id!==active)return;
      const symbols=[...new Set([e.BASE,...Object.keys(book.paper.holdings),...book.paper.orders.filter(o=>o.state==='pending').map(o=>o.symbol)])];
      const [books,raw,calendar]=await Promise.all([rolling(symbols),read('./data/market/actions.json'),read(calendarPath)]);
      if(state.active!==active)return;
      const calendars=Object.fromEntries(Object.entries(books).map(([market,days])=>[market,Object.keys(days).sort()]));
      const events=raw.events.filter(x=>['split','reverseSplit'].includes(x.kind))
        .map(x=>({symbol:x.market+':'+x.code,day:x.effectiveDate,ratio:x.shareRatio}));
      const guarded={...daily};
      for(const s of symbols){
        const [venue,code]=s.split(':'), current=daily[s];
        const previous=(calendars[venue]??[]).filter(day=>day<current?.day).at(-1);
        const before=previous?books[venue][previous][code]:null;
        if(e.positive(before)&&e.positive(current?.close)&&!events.some(event=>event.symbol===s&&event.day===current.day) &&
            Math.abs(Math.log(current.close/before))>=Math.log(1.3)) guarded[s]={...current,close:null};
      }
      if(edit(next=>{const target=get(next);target.paper=paper.advance(target,guarded,calendar,events);},true))say('已檢查官方收盤日與待處理委託。');
    }catch(error){say(error.message);}
  }
  function chart(parent,label,series,key){
    el('h4',label,parent);
    const canvas=el('canvas',null,parent);canvas.setAttribute('role','img');canvas.setAttribute('aria-label',label);
    const colors=['#67462f','#246754','#986b17','#655087'];
    const draw=()=>{
      const width=canvas.clientWidth,height=175;if(width<70)return;
      const zoom=Math.min(2,devicePixelRatio||1);
      canvas.width=width*zoom;canvas.height=height*zoom;
      const c=canvas.getContext('2d');c.scale(zoom,zoom);
      const values=series.flatMap(row=>row.points.map(p=>p[key]));
      const lo=Math.min(...values),hi=Math.max(...values);
      const y=n=>20+(hi-n)/Math.max(.00001,hi-lo)*(height-43);
      c.fillStyle='#554a3b'; const labelOf=key==='value'?dollars:pc;
      c.fillText(labelOf(hi),3,15);c.fillText(labelOf(lo),3,151);
      for(const [idx, item] of series.entries()){
        c.strokeStyle=colors[idx];c.beginPath();
        item.points.forEach((p,i)=>{
          const x=68+(width-81)*i/Math.max(1,item.points.length-1);
          if(i)c.lineTo(x,y(p[key]));else c.moveTo(x,y(p[key]));
        });c.stroke();
      }
      c.fillText(series[0].points[0].day,68,171);
      c.fillText(series[0].points.at(-1).day,Math.max(68,width-69),171);
    };
    const observer=new ResizeObserver(draw);observer.observe(canvas);charts.push(observer);
    el('p',series.map((s,i)=>['棕色','綠色','金色','紫色'][i]+' '+s.name).join(' · '),parent);
  }
  function describeRisk(result,w,out,shock,meta){
    const dates=result.days;
    el('p','共同有效日期 '+dates[0]+' ～ '+dates.at(-1)+' · '+dates.length+' 筆 · 排除 '+result.skipped+
      ' 日 · '+meta,out);
    const values=[{day:dates[0],value:1}];
    for(let i=0;i<dates.length-1;i++){
      const daily=Object.entries(w).reduce((sum,[s,n])=>sum+n*result.returns[s][i],0);
      values.push({day:dates[i+1],value:values.at(-1).value*(1+daily)});
    }
    const summary=e.curveStats(values), analysis=e.risk(result.returns,w);
    if(!analysis||!summary)return;
    table(out,['固定權重價格報酬','年化波動率','最大回撤','夏普比率（無風險利率 0）'],
      [[pc(summary.return),pc(analysis.volatility),pc(summary.drawdown),numeric(summary.sharpe)]]);
    table(out,['相關係數',...analysis.names],analysis.names.map((s,i)=>[s,...analysis.correlation[i].map(numeric)]));
    const sectors={};
    for(const [s,n] of Object.entries(w)){
      const industry=catalog[s]?.kind==='etf'?'ETF（未穿透成分）':catalog[s]?.industry??'產業未確認';
      sectors[industry]=(sectors[industry]??0)+n;
    }
    sectors['現金']=1-Object.values(w).reduce((sum,n)=>sum+n,0);
    table(out,['標的','目標比重','波動風險貢獻'],analysis.names.map((s,i)=>[s,pc(w[s]),pc(analysis.contribution[i])]));
    table(out,['產業／資產','配置'],Object.entries(sectors).map(([name,portion])=>[name,pc(portion)]));
    el('p','產業集中度（股票產業權重平方和） '+numeric(Object.entries(sectors)
      .filter(([s])=>!['ETF（未穿透成分）','產業未確認','現金'].includes(s)).reduce((sum,[,n])=>sum+n*n,0)),out);
    el('p','各標的假設同跌 '+pc(shock)+'，組合壓力情境 '+pc(e.stress(w,Object.fromEntries(Object.keys(w).map(s=>[s,-shock])))),out);
    el('p','報酬＝逐日(1＋Σ權重×價格報酬)連乘−1；年度波動＝日標準差×√252；最大回撤＝相對歷史高點最大跌幅；夏普＝日均報酬÷日標準差×√252。相關係數＝共變異÷兩日標準差乘積；風險貢獻＝權重×(共變異矩陣×權重)÷組合變異。壓力測試＝Σ權重×假設跌幅。',out);
    explain(out,['看組合在同一組日期內如何一起漲跌。','波動看起伏，回撤看離高點多遠，相關性看兩個標的是否常同步。','風險貢獻可有負值；未知產業及 ETF 未穿透成分，不納入產業平方和。','固定權重風險未扣成本；情境跌幅沒有預測機率。缺漏日期後的變動可能跨越多個交易日。','像看同一支球隊誰一起上場、誰較常補位，單人的表現無法直接相加。']);
  }
  async function run(){
    clearCharts();
    const ticket=request;
    const book=structuredClone(get()), selected=state.books.find(x=>x.id===other.value);
    const scope=mode.value, declineValue=decline.valueAsNumber;
    say('載入共同日期…');
    try{
      if(!e.finite(declineValue)||declineValue<0||declineValue>100)throw Error('請輸入 0–100% 的情境跌幅');
      const w=e.weights(book), alternatives=selected?[structuredClone(selected)]:[];
      const all=[book,...alternatives], weightList=[w,...alternatives.map(e.weights)];
      const symbols=[...new Set([e.BASE,...weightList.flatMap(Object.keys)])];
      if(symbols.some(s=>catalog[s]?.blocked))throw Error('組合含尚未支援的交易幣別或證券類型');
      const {dates,data,events}=await marketData(symbols,scope);
      if(ticket!==request)return;
      const result=e.sample(dates,data,symbols,events);
      if(result.days.length<3)throw Error('共同有效交易日不足三筆；指標保留缺值');
      const basis=scope==='research'?'原始收盤、依已驗證分割調整報酬／股數，未含股利':'盤後整市場原始收盤、只處理已驗證分割，未含股利';
      all.forEach((entry,i)=>{el('h3',entry.name,hist);describeRisk(result,weightList[i],hist,declineValue/100,basis);});
      if(scope!=='research'){
        el('p','短期快取只有收盤資料；缺交易量，僅作風險研究。回測請使用具有成交量的研究日線。',hist);
      }else{
        const calendar=await read(calendarPath);
        if(ticket!==request)return;
        const venues=[...new Set(symbols.map(e.marketOf))];
        el('h3','事後選定組合的歷史情境分析',hist);
        el('p','訊號日收盤後才決定股數與限價；只有官方日曆的首個後續交易日可試算，且兩個市場須有同日可核對資料。成交依收盤代理、成交量上限與資金條件。缺量、越限或資金不足會縮量或不成交。以期末標價，不假設賣出。',hist);
        const sims=all.map((entry,i)=>e.backtest(result.days,data,events,weightList[i],entry,calendar,venues));
        const comparison=all.flatMap((entry,i)=>{
          const baseline=e.backtest(result.days,data,events,{[e.BASE]:1-entry.reserve/100},
            {...entry,rebalance:'hold'},calendar,venues);
          return [{name:entry.name,outcome:sims[i]},{name:'0050（'+entry.name+' 的同期基準）',outcome:baseline}];
        });
        el('p','每組以自身本金、保留現金比例與成本設定建立 0050 買入持有基準。',hist);
        const curves=comparison.map(({name,outcome})=>({name,points:outcome.stats.track}));
        chart(hist,'累積資產（NT$）',curves,'value');chart(hist,'相對資產高點回撤',curves,'drawdown');
        const rows=comparison.map(({name,outcome:s})=>[name,pc(s.stats.return),pc(s.stats.drawdown),pc(s.stats.volatility),
          numeric(s.stats.sharpe),s.trades.length,s.skipped,s.pending]);
        table(hist,['組合','成本後報酬','最大回撤','年化波動率','夏普','已成交','未成交／縮量','最後未執行'],rows);
        for(const {name,outcome:sim} of comparison){
          const log=collapse(name+' 交易明細',hist);
          table(log,['信號日','成交日','標的','方向','股數','代理成交價','手續費','證交稅'],
            sim.trades.map(t=>[t.signal,t.day,t.symbol,t.side==='buy'?'買入':'賣出',t.quantity,dollars(t.price),dollars(t.fee),dollars(t.tax)]));
        }
        explain(hist,['先記下舊日收盤的決策，才看下一日會怎樣成交。','圖線反映本假設下扣掉交易成本的帳面價值。','用組合和 0050 的同日曲線比較歷史差距。','沒有逐筆委託簿，也沒有原始財報公布時點；不能據以證明選股策略有效。','像按去年每天發布的價格寫購物計畫，隔天才知道賣場是否接受限價。']);
      }
      say('已完成公開資料分析。');
    }catch(error){if(ticket===request){hist.replaceChildren();say(error.message);}}
  }
  const observer=new MutationObserver(()=>{if(!view.hidden)manifest().catch(error=>say(error.message));});
  observer.observe(view,{attributes:true,attributeFilter:['hidden']});
  render();
})();
