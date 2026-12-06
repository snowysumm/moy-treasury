'use strict';
(() => {
  const model = globalThis.ScreenerFactors;
  const market = document.querySelector('#view-market');
  const panel = document.createElement('section');
  panel.className = 'panel stock-screener';
  market.prepend(panel);
  const make = (tag, value, parent = panel) => {
    const el = document.createElement(tag);
    if (value != null) el.textContent = value;
    if (parent) parent.append(el);
    return el;
  };
  const defs = {
    revenue: ['月營收', '官方當月認列營收（千元）。', '像看店家月收銀總額。', '無法代表已收現金或淨利。'],
    growth: ['營收年增率', '（當月營收 ÷ 去年同月營收 − 1）×100%。', '今年端午與去年端午的銷售比較。', '基期很低時增幅會放大。'],
    eps: ['每股盈餘', '官方報表所列期間基本 EPS，單位元／股。', '把公司的期間獲利攤給每股。', '公司股數和報表期間不同，須分開核對。'],
    roe: ['股東權益報酬率', '累計母公司淨利 ÷ 期初及期末平均母公司權益 ×100%，未年化。', '比較店家賺的錢占股東投入的比例。', '缺少前年底權益或期別不一致時留空；槓桿會影響比率。'],
    margin: ['毛利率', '營業毛利淨額 ÷ 營業收入 ×100%。', '賣一杯飲料先扣材料成本。', '還未扣租金等營業費用，且僅涵蓋來源中的一般業報表。'],
    debt: ['負債比率', '總負債 ÷ 總資產 ×100%。', '比較一間店的資產有多少靠借款支撐。', '同業比較較合理，無法看出債務到期時間。'],
    pe: ['本益比', '官方股價 ÷ 每股盈餘。評分排除非正數。', '把店的成交金額換算成當前獲利的倍數。', '不保證多久回本；一次性盈餘會影響。'],
    pb: ['股價淨值比', '官方股價 ÷ 每股帳面淨值。評分排除非正數。', '比較店的售價與帳面資產扣除負債後的金額。', '帳面價格未必等於實際可變現價值。'],
    yield: ['殖利率', '官方股票現金股利相對於股價的百分比。', '將一年的分配和買入價格相比。', '過去分配可能調整，不能套用至 ETF。'],
    cap: ['估算市值', '官方收盤價 × 公司基本資料所列普通股數（元）。日期採兩者較早。', '估算所有同類股份按收盤價合計多少。', '不同股別、資料時間差及交易幣別會影響估算。'],
    turnover: ['單日成交金額', '官方交易日成交金額（元）。', '比起只數買家，也看當日總交易金額。', '無法保證較大委託能以相同價格成交。'],
    momentum: ['20 期相對價格報酬', '近 20 個共同交易區間，標的價格報酬減 0050 價格報酬（百分點）。', '兩條通勤路線從同一日期起算，看看過去哪條較快。', '整市場指標使用原始收盤價；公司行動可能影響價格，未反映股利再投入。'],
    volatility: ['歷史波動率', '20 日對數報酬的標準差 × √252，以年化百分比表示。', '像比較每天氣溫跳動的幅度。', '衡量過去起伏，無法預測方向或最大損失。']
  };
  const format = value => Number.isFinite(value) ? value.toLocaleString('zh-TW', {maximumFractionDigits: 2}) : '—';
  make('h2', '選股研究室');
  make('p', '研究排序尚未經歷史驗證。百分位與綜合分數都不代表預測或交易訊號。');
  const form = make('form');
  form.className = 'screener-grid';
  const field = (name, tag, host = form) => make(tag, null, make('label', name, host));
  const kind = field('評估框架 ', 'select');
  for (const [value, title] of [['stock', '個股'], ['etf', 'ETF']]) make('option', title, kind).value = value;
  const search = field('代號或名稱 ', 'input');
  search.placeholder = '例如 0050 或台積電';
  const industry = field('產業 ', 'select');
  make('option', '所有產業', industry).value = '';
  const constraints = [
    ['cap', '最低市值（億元）', 1e8, 'min'], ['margin', '最低毛利率（%）', 1, 'min'],
    ['growth', '最低營收年增率（%）', 1, 'min'], ['pe', '最高本益比', 1, 'max'],
    ['turnover', '最低單日成交金額（萬元）', 1e4, 'min']
  ].map(([key, label, unit, op]) => {
    const input = field(label + ' ', 'input');
    input.type = 'number'; input.step = 'any';
    return {key, unit, op, input, stock: key !== 'turnover'};
  });
  const filter = make('button', '套用篩選', form);
  filter.className = 'primary';
  const settings = make('details');
  make('summary', '因子公式與權重', settings);
  make('p', '先在同產業及同一期別內對各有效值排名。財報比同一季度、營收比同一月份、價量及估值比同一交易日。每個指標至少需五家公司，百分位＝同順位平均名次 ÷（樣本數 − 1）× 100（名次從 0 起算，較佳方向分數較高）。因子用可用成分的算術平均；價值至少有兩項。綜合分數＝各可用因子（分數 × 權重）合計 ÷ 可用權重合計。至少兩個因子可用且涵蓋指定總權重的 60% 才計分。有效因子、成分或比較期別不同的分數不完全可比。', settings);
  const weightArea = make('div', null, settings);
  weightArea.className = 'screener-grid';
  const weights = {};
  for (const [key, rule] of Object.entries(model.groups)) {
    const description = Object.entries(rule.metrics).map(([name, direction]) => defs[name][0] + (direction < 0 ? '↓' : '↑')).join('、');
    const input = field(rule.label + ' · ' + description + ' ', 'input', weightArea);
    input.type = 'number'; input.min = '0'; input.max = '100'; input.step = '1';
    input.value = key === 'momentum' ? '10' : key === 'quality' || key === 'value' ? '25' : '20';
    weights[key] = input;
  }
  const etfHelp = make('p', 'ETF 以成交金額、相對價格報酬與波動率研究。基金跨股票、債券及其他資產，尚未建立同類基金分組，因此先保留原始值。基金費用、追蹤誤差及分配來源仍需核對公開說明書。');
  const glossary = make('details');
  make('summary', '指標字典', glossary);
  for (const [name, formula, example, limit] of Object.values(defs)) {
    const item = make('details', null, glossary);
    make('summary', name, item);
    make('p', formula, item);
    if (globalThis.MoyCommentary) item.append(MoyCommentary.card([name, formula, '可對照上方定義核對同口徑數字。', limit, example]));
    else make('p', limit, item);
  }
  const coverage = make('details');
  make('summary', '資料日期、覆蓋率與官方來源', coverage);
  const coverageContent = make('div', null, coverage);
  const status = make('p', '讀取官方資料快照…');
  status.setAttribute('role', 'status');
  const results = make('div');
  const pagination = make('div');
  pagination.className = 'actions';
  const next = make('button', '下一頁', pagination);
  const prev = make('button', '上一頁', pagination);
  const privateKey = 'moy-screener-watch-v1';
  let watch = new Set();
  try {
    const prior = JSON.parse(localStorage.getItem(privateKey) ?? '[]');
    if (Array.isArray(prior)) watch = new Set(prior.filter(key => typeof key === 'string'));
  } catch {}
  const privateOnly = field('僅看本機觀察名單 ', 'input');
  privateOnly.type = 'checkbox';
  make('p', '本機觀察名單只存於此瀏覽器。公開回補需另行提出，會公開所申請的市場與代號。');
  let dataset, scores, offset = 0;
  const pageSize = 18;
  function saved(key, button) {
    const copy = new Set(watch);
    if (copy.has(key)) copy.delete(key);
    else copy.add(key);
    try {
      localStorage.setItem(privateKey, JSON.stringify([...copy]));
      watch = copy;
      if (privateOnly.checked) refresh();
      else button.textContent = watch.has(key) ? '移出本機觀察' : '加入本機觀察';
    } catch {
      status.textContent = '瀏覽器無法保存觀察名單。';
    }
  }
  function coverageFor(type) {
    coverageContent.replaceChildren();
    const group = dataset.coverage[type];
    if (type === 'stock') make('p', 'ROE 來源查核：E 點通可查官方比率；已驗證的年度 CSV 缺可核對財報期別，未併入季報排名。', coverageContent);
    make('p', '整理日期 ' + dataset.asOf + ' · ' + group.total + ' 檔。分母含來源沒有欄位的證券。', coverageContent);
    for (const [key, entry] of Object.entries(group.metrics)) {
      if (type === 'etf' && !['turnover','momentum','volatility'].includes(key)) continue;
      make('p', defs[key][0] + ' · 日期有效 ' + entry.fresh + '（' + (100 * entry.fresh / Math.max(1, group.total)).toFixed(1) +
        '%） · 過期或日期未知 ' + entry.stale + ' · 缺值 ' + (group.total - entry.fresh - entry.stale), coverageContent);
    }

    for (const [market, info] of Object.entries(dataset.rollingSessions ?? {})) {
      make('p', market + ' 整市場日報 ' + info.reports + '/60 · ' + (info.first ?? '—') +
        ' ～ ' + (info.last ?? '—') + ' · 末端連續可核對 ' + info.contiguous + ' 日', coverageContent);
    }
    for (const [source, entry] of Object.entries(dataset.sources)) {
      const p = make('p', source + ' · 擷取 ' + (entry.retrieved ?? '尚無') + ' · ', coverageContent);
      make('a', '資料來源', p).href = entry.url;
      const update = entry.update;
      const statusLabels = {updated: '更新成功', unchanged: '驗證成功，資料無變動',
        retained: '更新失敗，保留最後有效快照', unavailable: '更新失敗，尚無有效快照'};
      if (update) make('span', ' · ' + statusLabels[update.state] + '（' + update.attemptedAt + '）' +
        (update.reason ? ' · ' + update.reason : ''), p);
    }
  }

  function render(row, summary, chosen) {
    const key = model.id(row), factors = scores.get(key) ?? {};
    const entry = make('article', null, results);
    entry.className = 'screener-card';
    make('h3', row.code + ' ' + row.name, entry);
    make('p', row.market + ' · ' + (row.industry ?? (row.kind === 'etf' ? 'ETF' : '產業待確認')) +
      ' · 名冊交易日 ' + row.quoteDay + (row.watched ? ' · 公開研究樣本' : ''), entry);
    if (row.kind === 'stock') {
      make('p', '研究排序分數 ' + format(summary.score) + ' · 權重覆蓋 ' + format(summary.coverage * 100) + '%' +
        (summary.lacking.length ? ' · 資料不足：' + summary.lacking.map(k => model.groups[k].label).join('、') : ''), entry);
      const used = summary.used.map(part => model.groups[part.key].label + '（' +
        part.parts.map(name => defs[name][0]).join('、') + '；占可用權重 ' +
        format(100 * part.weight / summary.available) + '%）');
      make('p', (summary.score == null ? '可用因子（未達總分門檻）：' : '本次總分使用：') +
        (used.join('；') || '無'), entry);
      if (summary.lacking.length) make('p', '已選權重但缺少有效同業分數：' +
        summary.lacking.map(key => model.groups[key].label).join('、') + '。', entry);
      make('p', '有效因子、成分或期別不同時，分數不完全可比。', entry);
    }
    const data = make('details', null, entry);
    make('summary', '專業數值與各項分數來源', data);
    const metrics = row.kind === 'stock' ? Object.keys(defs) : ['turnover','momentum','volatility'];
    for (const name of metrics) {
      const cell = row.metrics[name];
      const line = make('p', defs[name][0] + ' · ' + (cell ? format(cell[0]) + ' · ' + (cell[2] ?? '') + ' ' +
        (cell[1] ?? '來源日期未知') + (cell[4] === 'stale' ? ' · 已過期／日期未確認' : '') : '缺值'), data);
      if (cell?.[6] === 'raw-close-unadjusted') make('span', ' · 原始收盤（未還原）' + (cell[7] ? ' · 起始 ' + cell[7] : ''), line);
      if (cell?.[6] === 'legacy-verified-splits') make('span', ' · 研究名單已知分割調整口徑', line);
      for (const source of cell?.[3] ?? []) if (dataset.sources[source]) {
        make('a', ' ' + source, line).href = dataset.sources[source].url;
      }
    }
    for (const [factor, info] of Object.entries(factors)) {
      make('p', model.groups[factor].label + ' ' + format(info.score) + ' · ' +
        Object.entries(info.parts).map(([name, value]) => defs[name][0] + ' ' + format(value.score) + '（' + value.period + ' · 同業 ' + value.n + ' 檔）').join('；'), data);
    }
    const top = Object.entries(factors).sort((a, b) => b[1].score - a[1].score)[0];
    const qualified = chosen.length ? '符合已選門檻：' + chosen.map(rule => defs[rule.key][0]).join('、') + '。' : '符合目前市場、類型及搜尋條件。';
    const debt = model.valid(row, 'debt'), volatility = model.valid(row, 'volatility');
    const risk = row.kind === 'etf' ? (volatility === null ? '歷史波動率缺值。' : '觀察到年化波動率 ' + format(volatility) + '%。') :
      (debt === null ? '負債比率尚未取得可用值。' : '負債比率為 ' + format(debt) + '%，須搭配負債到期與產業口徑判讀。');
    const missing = metrics.filter(name => model.valid(row, name) === null);
    const reason = make('details', null, entry);
    make('summary', '入選原因、風險與待查證', reason);
    const why = qualified + (top ? ' 同業中分數最高的可用因子為' + model.groups[top[0]].label + '（' + format(top[1].score) + '）。' : '');
    const verify = (missing.length ? '核對缺值或過期欄位：' + missing.map(name => defs[name][0]).join('、') + '。' : '') +
      (row.kind === 'etf' ? '另查基金費用、追蹤標的及分配來源。' : '另查財報附註與近期公告。');
    make('p', why, reason);
    make('p', risk, reason);
    make('p', verify, reason);
    if (globalThis.MoyCommentary) reason.append(MoyCommentary.card([qualified, why, risk, verify,
      '像先用條件縮小店面清單，再逐家核對租約與帳本，入選只是下一步的研究起點。']));
    const actions = make('div', null, entry);
    actions.className = 'actions';
    const button = make('button', watch.has(key) ? '移出本機觀察' : '加入本機觀察', actions);
    button.onclick = () => saved(key, button);
    if (globalThis.PortfolioLab) {
      const portfolio = make('button', '加入實驗室組合', actions);
      portfolio.onclick = () => PortfolioLab.add(key);
    }
    if (!row.watched) {
      const request = make('details', null, entry);
      make('summary', '申請公開歷史回補', request);
      make('p', '可複製下列公開市場與代號，交由維護者審核後加入 data/research-watchlist.json。合併後沿用 V0.7 排程或手動指定代號。此頁不會送出申請。', request);
      make('code', JSON.stringify({market: row.market, code: row.code, legacy: false}), request);
      const manual = make('a', '維運與回補流程', request);
      manual.href = 'https://github.com/snowysumm/moy-treasury/blob/main/MARKET_HISTORY.md';
    }
  }

  function refresh() {
    if (!dataset) return;
    const stock = kind.value === 'stock';
    industry.parentNode.hidden = !stock;
    settings.hidden = !stock;
    etfHelp.hidden = stock;
    for (const rule of constraints) rule.input.parentNode.hidden = rule.stock && !stock;
    const chosen = constraints.filter(rule => (!rule.stock || stock) && rule.input.value !== '' && Number.isFinite(rule.input.valueAsNumber));
    const selectedWeights = Object.fromEntries(Object.entries(weights).map(([key, input]) => [key, Math.min(100, Math.max(0, input.valueAsNumber || 0))]));
    const query = search.value.normalize('NFKC').trim().toUpperCase();
    const matches = dataset.instruments.filter(row => row.kind === kind.value &&
      (!privateOnly.checked || watch.has(model.id(row))) && (!stock || !industry.value || row.industry === industry.value) &&
      (!query || row.code.includes(query) || row.name.toUpperCase().includes(query)) && chosen.every(rule => {
        const value = model.valid(row, rule.key), threshold = rule.input.valueAsNumber * rule.unit;
        return value !== null && (rule.op === 'min' ? value >= threshold : value <= threshold);
      })).map(row => [row, stock ? model.combine(scores.get(model.id(row)), selectedWeights) : {}]);
    matches.sort(([a, ag], [b, bg]) => stock ?
      String(a.industry ?? '未分類').localeCompare(String(b.industry ?? '未分類'), 'zh-TW') ||
        (bg.score ?? -1) - (ag.score ?? -1) || a.code.localeCompare(b.code) :
      (model.valid(b, 'turnover') ?? -1) - (model.valid(a, 'turnover') ?? -1) || a.code.localeCompare(b.code));
    offset = Math.min(offset, Math.max(0, Math.ceil(matches.length / pageSize) - 1));
    results.replaceChildren();
    coverageFor(kind.value);
    status.textContent = matches.length + ' 檔符合 · 第 ' + (offset + 1) + ' 頁' +
      (stock ? ' · 依產業分組，再按各組研究分數排序' : ' · 按最新有效成交金額排序');
    prev.disabled = offset === 0;
    next.disabled = (offset + 1) * pageSize >= matches.length;
    matches.slice(offset * pageSize, (offset + 1) * pageSize).forEach(([row, summary]) => render(row, summary, chosen));
  }

  next.onclick = () => { offset++; refresh(); };
  prev.onclick = () => { offset--; refresh(); };
  form.onsubmit = event => { event.preventDefault(); offset = 0; refresh(); };
  kind.onchange = industry.onchange = privateOnly.onchange = () => { offset = 0; refresh(); };
  for (const input of Object.values(weights)) input.onchange = () => { offset = 0; refresh(); };
  const observer = new MutationObserver(() => { if (!market.hidden) load(); });
  observer.observe(market, {attributes: true, attributeFilter: ['hidden']});
  function load() {
    observer.disconnect();
    fetch('./data/screener.json').then(response => {
      if (!response.ok) throw Error('選股資料無法載入');
      return response.json();
    }).then(data => {
      const now = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Taipei',
        year: 'numeric', month: '2-digit', day: '2-digit'}).formatToParts(new Date());
      const calendar = Object.fromEntries(now.map(part => [part.type, part.value]));
      model.expire(data, calendar.year + '-' + calendar.month + '-' + calendar.day);
      dataset = data;
      scores = model.grade(data.instruments);
      const names = [...new Set(data.instruments.map(row => row.industry).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-TW'));
      for (const name of names) make('option', name, industry).value = name;
      refresh();
    }).catch(() => { status.textContent = '公開研究快照暫時無法載入。'; });
  }
  if (!market.hidden) load();
})();
