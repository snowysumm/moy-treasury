'use strict';
(() => {
  const commentary = globalThis.MoyCommentary;
  const base = './data/research/';
  const covered = ['0050', '2330', '6488', '00679B'];
  const read = async path => {
    const response = await fetch(path, {cache: 'no-cache'});
    if (!response.ok) throw Error('公開資料暫時無法載入');
    return response.json();
  };
  const average = a => a.reduce((sum, n) => sum + n, 0) / a.length;
  const deviation = a => Math.sqrt(average(a.map(n => (n - average(a)) ** 2)));
  const pct = n => typeof n === 'number' && Number.isFinite(n) ? (100 * n).toFixed(2) + '%' : '—';
  const fmt = n => typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString('zh-TW', {maximumFractionDigits: 3}) : '—';
  const node = (tag, text, parent) => {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (parent) parent.append(el);
    return el;
  };
  function panel(view, title) {
    const el = node('section');
    el.className = 'panel research-engine';
    node('h2', title, el);
    document.getElementById('view-' + view).prepend(el);
    return el;
  }
  const card = panel('market', '台股歷史資料');
  const form = node('form', undefined, card);
  const label = node('label', '股票代號或名稱', form);
  const input = node('input', undefined, label);
  input.required = true;
  input.setAttribute('list', 'research-symbols');
  input.autocapitalize = 'characters';
  const list = node('datalist', undefined, card);
  list.id = 'research-symbols';
  node('button', '查詢公開資料', form).className = 'primary';
  const status = node('p', '歷史日線首批涵蓋 0050、2330、6488、00679B。', card);
  status.setAttribute('role', 'status');
  const output = node('div', undefined, card);
  const fundamentals = panel('equity', '基本面、技術面與籌碼');
  const lookup = node('button', '查詢上方代號的分析', fundamentals);
  const analysis = node('div', '請輸入代號並查詢。', fundamentals);
  const researchOverview = [
    '先確認資料範圍，再解讀數字。',
    '同一標的有時只取得價格，有時也有財務與法人紀錄。',
    '可先查交易日期，再從各欄的來源核對口徑。',
    '名單有代號，並不表示歷史、財報或籌碼資料都齊全。',
    '像先看圖書館目錄，再確認想讀的冊數是否真的到齊。'
  ];
  output.append(commentary.card(researchOverview));
  analysis.append(commentary.card(researchOverview));
  const guide = panel('library', '產業分類與供應鏈');
  const sectors = [
    ['IC 設計', '設計圖交晶圓代工。觀察新品導入、庫存天數與下游客戶需求。'],
    ['晶圓代工', '製造晶圓後交封裝測試。觀察產能利用率、製程組合與資本支出。'],
    ['封裝測試', '將晶圓切割、封裝和驗證後供整機廠使用。觀察先進封裝產能與量產進度。'],
    ['面板', '面板與顯示驅動 IC 組成顯示模組。比較面板價格、面積出貨與通路庫存。'],
    ['車用電子', '車規晶片與零組件經 Tier 1 整合後交車廠。留意驗證週期、車廠產量與訂單修正。']
  ];
  for (const [name, description] of sectors) {
    node('h3', name, guide);
    node('p', description, guide);
  }
  node('p', '庫存週期：先比較終端銷量、通路庫存和上游營收，再檢查領先／落後期。長鞭效應：比較各層訂單變動的波動幅度與終端銷量，並分開檢查促銷、重複下單與供應中斷。以公開財報和月營收記下公布日，保留反例。', guide);

  let catalog = new Map(), generation = 0;
  const catalogReady = read('./data/tw-quotes.json').then(snapshot => {
    catalog = new Map(Object.entries(snapshot.markets).flatMap(([market, group]) =>
      Object.entries(group.securities).map(([code, item]) => [code, {...item, market}])));
    for (const [code, item] of catalog) {
      const option = node('option', undefined, list);
      option.value = code;
      option.label = item.name;
    }
  }).catch(() => {});
  function series(snapshot) {
    return Object.values(snapshot.months).flatMap(group => Object.entries(group.rows))
      .sort(([a], [b]) => a.localeCompare(b));
  }
  function splitAdjusted(rows, splits) {
    return rows.map(([day, row]) => {
      const divisor = Object.entries(splits).reduce((acc, [date, ratio]) => day < date ? acc * ratio : acc, 1);
      return [day, row.map((n, i) => n === null ? null : i < 4 ? n / divisor : n)];
    });
  }
  function totalSeries(rows, raw, actions) {
    if (!actions) return null;
    const years = actions.years;
    const end = rows.at(-1)[0];
    for (let y = Number(rows[0][0].slice(0, 4)); y <= Number(end.slice(0, 4)); y++) {
      if (years[y]?.through < (y === Number(end.slice(0, 4)) ? end : y + '-12-31') || !years[y]) return null;
    }
    const events = Object.assign({}, ...Object.values(years).map(y => y.events));
    const dates = new Set(rows.map(([day]) => day));
    if (Object.entries(events).some(([day, event]) =>
      day >= rows[0][0] && day <= end && (!dates.has(day) || event.cash === null))) return null;
    let level = 100, previous = null;
    return rows.map(([day, r], i) => {
      if (r[3] === null) return [day, null];
      const rawClose = raw[i][1][3];
      const factor = rawClose / r[3];
      const cash = (events[day]?.cash ?? 0) / factor;
      if (previous !== null) level *= (r[3] + cash) / previous;
      previous = r[3];
      return [day, level];
    });
  }
  function continuous(rows) {
    let start = rows.length;
    while (start > 0 && rows[start - 1][1][3] !== null &&
        (start === rows.length || Date.parse(rows[start][0]) - Date.parse(rows[start - 1][0]) <= 16 * 86400000)) start--;
    return rows.slice(start);
  }
  function ema(values, n, alpha = 2 / (n + 1)) {
    if (values.length < n) return [];
    const first = average(values.slice(0, n));
    return values.slice(n).reduce((all, value) => {
      all.push(all.at(-1) + alpha * (value - all.at(-1)));
      return all;
    }, [first]);
  }
  const definitions = {
    '相對強弱': ['最近 20 個共同交易日的個股報酬減 0050 報酬。正值表示近期領先。', '未計股利；不是 RSI。'],
    '相對強弱指數（RSI）': ['14 期上漲與下跌幅度，以 Wilder 平滑計算 100−100/(1+平均漲幅/平均跌幅)。高值代表近期漲勢較強。', '高檔可持續，不能單獨當買賣訊號。'],
    '指數平滑異同移動平均線（MACD）': ['12 日指數均線減 26 日指數均線，訊號線為此差值的 9 日指數均線。正值表示較短期均價較高。', '震盪盤容易反覆交叉。'],
    '布林通道': ['20 日均價上下各加減兩倍標準差。通道變寬代表近期價格起伏增加。', '碰到上下緣不保證反轉。'],
    '平均真實波幅（ATR）': ['取當日高低差、最高與昨收差、最低與昨收差三者的最大值，再以 Wilder 平滑 14 期。', '單位為元，不能直接比較不同價位股票。'],
    '成交量變化': ['最近一日股數除以前 20 日平均股數再減一。放量表示交易熱絡。', '分割或大額交易會影響比較。'],
    '歷史波動率': ['20 日對數報酬的標準差乘 √252，換算為年化波動率。', '衡量起伏，無法指示漲跌方向。'],
    '趨勢': ['以 20 日均價和 60 日均價比較，前者較高時標為短期偏強。', '是落後指標，未衡量個別交易成本。'],
    '月營收': ['公司申報當月銷售收入，千元。觀察同產業與同月份。', '營收不同於獲利。'],
    '營收年增率': ['當月營收 ÷ 去年同月營收 − 1。正數代表較去年同月成長。', '低基期或會計變更會扭曲。'],
    '每股盈餘': ['歸屬普通股股東的盈餘 ÷ 加權平均流通股數，採申報值。', '申報期別不同不得直接比較；一次性收益會影響。'],
    '本益比': ['每股價格 ÷ 每股盈餘。比較同產業獲利的相對價格。', '虧損公司可能沒有值。'],
    '股價淨值比': ['每股價格 ÷ 每股帳面淨值。用來看股價相對帳面資產的水準。', '無形資產或低品質資產會扭曲比較。'],
    '毛利率': ['營業毛利 ÷ 營業收入。觀察產品定價及成本。', '不含營業費用。'],
    '營業利益率': ['營業利益 ÷ 營業收入。反映本業在營業費用後的獲利。', '受產品組合與費用認列影響。'],
    '負債比率': ['負債總額 ÷ 資產總額。看資產有多少由負債融資。', '高低需與產業及利息保障一起判讀。'],
    '股東權益報酬率（ROE）': ['淨利 ÷ 期初期末平均股東權益。看股東資金的獲利效率。', '需同口徑平均權益和完整公布期別，目前缺值。'],
    '存貨': ['財報期末庫存帳面金額，千元。可與營收一起看累積速度。', '不同公司會計分類不一致。'],
    '存貨週轉天數': ['平均存貨 ÷ 同期銷貨成本 × 期間天數。天數上升表示庫存留存較久。', '目前缺期初存貨與一致期間成本。'],
    '歷史股利': ['以除息日列每股現金股利。可比較公司的配息紀錄。', '缺除權或部分期間時不能推算完整含息報酬。'],
    '外資買賣超': ['外資買進股數減賣出股數，採證交所不含外資自營商口徑。', '交易流向未說明買賣理由。'],
    '投信買賣超': ['投信買進股數減賣出股數。正值表示當日淨買。', '基金換股可能造成較大變化。'],
    '自營商買賣超': ['自營商買進股數減賣出股數。正值表示當日淨買。', '包含避險需求。'],
    '融資餘額': ['當日未償還的融資部位，採來源張數。', '餘額提高可能代表槓桿提高，無法單獨預測價格。'],
    '融券餘額': ['當日未回補的融券部位，採來源張數。', '融券與其他借券機制不同。']
  };
  function item(parent, title, value, context = {}) {
    const help = definitions[title] ?? context.help;
    const row = node('details', undefined, parent);
    node('summary', title + ' · ' + value, row);
    if (help) node('p', help.join(' '), row);
    row.append(commentary.card(commentary.metric(title, value, context)));
  }
  function technical(parent, data, benchmark, stale) {
    const rows = continuous(data), c = rows.map(([, r]) => r[3]);
    const indicator = (name, value, help) => item(parent, name, value, {stale, help});
    const last = n => c.slice(-n), mean = n => c.length >= n ? average(last(n)) : undefined;
    const returns = c.slice(1).map((v, i) => v / c[i] - 1);
    for (const n of [5, 10, 20, 60, 120, 240]) {
      indicator(n + ' 日移動平均線（MA）', fmt(mean(n)), ['最近 n 個交易日收盤價的平均。用來平滑短期波動。', '它會落後價格，且不足 n 筆時留空。']);
    }
    const moves = c.slice(1).map((v, i) => v - c[i]);
    const up = ema(moves.map(x => Math.max(x, 0)), 14, 1/14).at(-1);
    const down = ema(moves.map(x => Math.max(-x, 0)), 14, 1/14).at(-1);
    indicator('相對強弱指數（RSI）', fmt(up === 0 && down === 0 ? 50 : 100 - 100 / (1 + up / down)));
    const slow = ema(c, 26), fast = ema(c, 12);
    const macd = slow.map((x, i) => fast[i + 14] - x);
    indicator('指數平滑異同移動平均線（MACD）', fmt(macd.at(-1)) + ' ／訊號 ' + fmt(ema(macd, 9).at(-1)));
    const band = c.length >= 20 ? 2 * deviation(last(20)) : NaN;
    indicator('布林通道', fmt(mean(20) - band) + ' ～ ' + fmt(mean(20) + band));
    const tr = rows.slice(1).map(([, r], i) => Math.max(r[1] - r[2], Math.abs(r[1] - c[i]), Math.abs(r[2] - c[i])));
    indicator('平均真實波幅（ATR）', fmt(ema(tr, 14, 1/14).at(-1)));
    const volume = rows.slice(-21).map(([, r]) => r[4]);
    indicator('成交量變化', volume.length === 21 ? pct(volume.at(-1) / average(volume.slice(0, 20)) - 1) : '—');
    indicator('歷史波動率', returns.length >= 20 ? pct(deviation(returns.slice(-20).map(r => Math.log1p(r))) * Math.sqrt(252)) : '—');
    indicator('趨勢', c.length >= 60 ? mean(20) >= mean(60) ? '短期偏強' : '短期偏弱' : '—');
    const matching = rows.filter(([day]) => benchmark?.get(day)).slice(-21);
    const first = matching[0], end = matching.at(-1);
    indicator('相對強弱', matching.length === 21 ? pct(end[1][3] / first[1][3] - benchmark.get(end[0]) / benchmark.get(first[0])) : '—');
  }

  function chart(canvas, rows, total, mode, period) {
    const width = canvas.clientWidth || 600, height = 300;
    const dpi = Math.min(devicePixelRatio || 1, 2);
    canvas.width = width * dpi;
    canvas.height = height * dpi;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpi, dpi);
    const view = rows.slice(-period), totalView = total?.slice(-period);
    const plot = mode === 'total' ? totalView?.map(([, v]) => v) ?? [] :
      mode === 'return' ? view.map(([, r]) => r[3]) : view.flatMap(([, r]) => r.slice(1, 3));
    const numeric = plot.filter(Number.isFinite);
    if (!numeric.length) {
      ctx.fillText('此序列缺乏可驗證的資料', 15, 35);
      return;
    }
    const lo = Math.min(...numeric), hi = Math.max(...numeric);
    const left = 56, spacing = (width - left - 8) / view.length;
    const y = n => 16 + 174 * (hi - n) / Math.max(.00001, hi - lo);
    const volume = Math.max(1, ...view.map(([, r]) => r[4] ?? 0));
    ctx.fillStyle = '#554a3c';
    const start = numeric[0];
    ctx.fillText(mode === 'return' || mode === 'total' ? pct(hi / start - 1) : fmt(hi), 4, 18);
    ctx.fillText(mode === 'return' || mode === 'total' ? pct(lo / start - 1) : fmt(lo), 4, 190);
    ctx.fillText('成交股數', 4, 234);
    let prior;
    view.forEach(([, row], i) => {
      const [o, h, l, c, v] = row;
      const x = left + spacing * (i + .5);
      const value = mode === 'total' ? totalView[i][1] : c;
      if (value === null) { prior = undefined; return; }
      ctx.fillStyle = ctx.strokeStyle = c >= o ? '#a54242' : '#277158';
      if (mode === 'raw' || mode === 'adjusted') {
        ctx.beginPath(); ctx.moveTo(x, y(h)); ctx.lineTo(x, y(l)); ctx.stroke();
        ctx.fillRect(x - spacing * .3, Math.min(y(o), y(c)), Math.max(1, spacing * .6), Math.max(1, Math.abs(y(o) - y(c))));
      } else if (prior) {
        ctx.beginPath(); ctx.moveTo(...prior); ctx.lineTo(x, y(value)); ctx.stroke();
      }
      prior = [x, y(value)];
      ctx.fillRect(x - spacing * .3, 267 - v / volume * 52, Math.max(1, spacing * .6), v / volume * 52);
    });
    ctx.fillStyle = '#554a3c';
    ctx.fillText(view[0][0], left, 291);
    ctx.fillText(view.at(-1)[0], Math.max(left, width - 75), 291);
  }

  function isOld(value, days) {
    const roc = /^(\d{3})(\d{2})(\d{2})$/.exec(value ?? '');
    const date = roc ? `${Number(roc[1]) + 1911}-${roc[2]}-${roc[3]}` : value;
    return Date.now() - Date.parse(date) > days * 86400000;
  }
  function renderFacts(facts, days, etf) {
    const names = ['月營收', '營收年增率', '每股盈餘', '本益比', '股價淨值比', '毛利率', '營業利益率',
      '股東權益報酬率（ROE）', '負債比率', '存貨', '存貨週轉天數', '融資餘額', '融券餘額'];
    for (const name of names) {
      const source = Object.values(facts).find(group => Object.hasOwn(group.values ?? {}, name));
      const numeric = source?.values[name];
      const value = typeof numeric === 'number' && /率/.test(name) ? pct(numeric / 100) : fmt(numeric);
      const daily = source && (source === facts.valuation || source === facts.margin);
      const ageLimit = daily ? 7 : source && source === facts.revenue ? 62 : 150;
      const inapplicable = etf && !Number.isFinite(numeric) &&
        !['融資餘額', '融券餘額'].includes(name);
      item(analysis, name, value, {inapplicable, stale: isOld(source?.reportDate ?? source?.observedAt, ageLimit)});
      if (source) {
        const line = node('small', [source.period, source.reportDate ? '來源出表 ' + source.reportDate : null,
          '擷取 ' + source.observedAt].filter(Boolean).join(' · ') + ' ', analysis);
        if (/^https:\/\/(?:openapi\.twse\.com\.tw|www\.tpex\.org\.tw)\//.test(source.source)) {
          const link = node('a', '公開來源', line);
          link.href = source.source;
        }
      }
    }
    const cash = Object.assign({}, ...Object.values(facts.actions?.years ?? {}).map(y => y.events));
    item(analysis, '歷史股利', Object.keys(cash).length ? '每股現金股利，元' : '資料不足');
    if (Object.keys(cash).length) node('p', Object.entries(cash).sort().reverse().slice(0, 30)
      .map(([day, event]) => day + ' ' + (event.cash ?? event.kind)).join('　'), analysis);
    const rows = facts.institutional?.rows ?? {};
    const last = Object.keys(rows).sort().at(-1);
    for (const type of ['外資買賣超', '投信買賣超', '自營商買賣超']) {
      const value = rows[last]?.[type], sign = Math.sign(value ?? 0);
      let streak = 0;
      for (const day of days.slice(0, days.indexOf(last) + 1).reverse()) {
        if (!sign || Math.sign(rows[day]?.[type]) !== sign) break;
        streak++;
      }
      item(analysis, type, last ? `${last} · ${fmt(value)} 股 · 可驗證連${sign > 0 ? '買' : '賣'} ${streak} 日` : '資料不足',
        {stale: isOld(last, 7)});
    }
  }
  async function search(value) {
    const id = ++generation;
    await catalogReady;
    if (id !== generation) return;
    const query = value.normalize('NFKC').trim().toUpperCase();
    const codes = [...new Set([...covered, ...catalog.keys()])];
    const matches = codes.filter(code => catalog.get(code)?.name.includes(query));
    const code = codes.includes(query) ? query : query && matches.length === 1 ? matches[0] : '';
    output.replaceChildren();
    analysis.replaceChildren();
    if (!code || !covered.includes(code)) {
      status.textContent = code ? code + ' 已收錄於報價名單，歷史研究尚未回補。' :
        '請輸入完整代號，或選擇名稱相符的代號。';
      analysis.textContent = status.textContent;
      output.append(commentary.card(code ? commentary.missing : researchOverview));
      analysis.append(commentary.card(code ? commentary.missing : researchOverview));
      return;
    }
    input.value = code;
    status.textContent = '正在載入已發布的官方資料…';
    try {
      const [history, facts, benchmark] = await Promise.all([read(base + code + '.json'),
        read(base + code + '-facts.json').catch(() => ({})), read(base + '0050.json').catch(() => null)]);
      if (id !== generation) return;
      const raw = series(history), adjusted = splitAdjusted(raw, history.splits);
      const latest = raw.at(-1)[0];
      const stale = Date.now() - Date.parse(latest) > 7 * 86400000;
      const gaps = [];
      const date = new Date(raw[0][0].slice(0, 7) + '-01T00:00:00Z');
      while (date.toISOString().slice(0, 7) <= latest.slice(0, 7)) {
        const month = date.toISOString().slice(0, 7);
        if (!history.months[month]) gaps.push(month);
        date.setUTCMonth(date.getUTCMonth() + 1);
      }
      const total = gaps.length ? null : totalSeries(adjusted, raw, facts.actions);
      status.textContent = `${code} ${catalog.get(code)?.name ?? ''} · ${history.market} · ${raw[0][0]} ～ ${latest} · ${raw.length} 筆${stale ? ' · 資料已過期' : ''}`;
      const source = node('a', history.market + ' 官方日線', output);
      source.href = history.source;
      node('p', '資料更新 ' + history.updatedAt + '。無成交紀錄或停牌不補價。' +
        (gaps.length ? '缺月份 ' + gaps.join('、') : '') +
        (total ? ' 已有可驗證的現金股息序列。' : ' 含息資料不足。') +
        (history.market === 'TPEx' ? ' 成交量依來源千股或張換算。' : ''), output);
      const options = node('select', undefined, output);
      options.setAttribute('aria-label', '圖表資料口徑');
      for (const [key, name] of [['raw', '原始股價 K 線'], ['adjusted', '已核對分割還原 K 線'], ['return', '價格報酬'], ['total', '含息報酬']]) {
        const option = node('option', name, options);
        option.value = key;
        option.disabled = key === 'total' && !total;
      }
      const windowSelect = node('select', undefined, output);
      windowSelect.setAttribute('aria-label', '圖表期間');
      for (const n of [60, 240, 1250]) {
        const opt = node('option', n === 1250 ? '最長約五年' : `近 ${n} 筆`, windowSelect);
        opt.value = n;
      }
      const canvas = node('canvas', undefined, output);
      canvas.setAttribute('aria-label', '歷史股價、報酬及成交量圖');
      canvas.setAttribute('role', 'img');
      canvas.style.cssText = 'width:100%;height:300px;display:block';
      let explanation;
      const render = () => {
        chart(canvas, options.value === 'raw' ? raw : adjusted, total, options.value, Number(windowSelect.value));
        const [heading, meaning, know] = {
          raw: ['先看原始成交價格，再看下方成交量。', '每根 K 線整理開盤、最高、最低和收盤，下方長條是同日成交股數。', '可觀察當天價格範圍與交易是否熱絡。'],
          adjusted: ['分割調整能把前後不同的交易單位放在一起看。', '已核對的分割會調整歷史價格，成交量仍依原來源口徑。', '可查看校正已知分割後的走勢。'],
          return: ['價格報酬從這段圖的起點開始比較。', '以首筆可用的價格為基準表示相對變化，未加入股利。', '可看這一段價格相對於起點上升或下跌多少。'],
          total: ['含息報酬將可核對的現金股利納入。', '用理論上的股息再投入方式比較這段期間的變化。', '可觀察股利對歷史累積報酬的影響。']
        }[options.value];
        const count = raw.slice(-Number(windowSelect.value)).length;
        const notices = [stale ? '資料已過期。' : '', gaps.length ? '部分月份缺資料。' : '',
          !total ? '目前無法完整計算含息圖。' : ''].join('');
        const next = commentary.card([heading, `目前圖窗涵蓋 ${count} 筆日線紀錄。${meaning}${notices}`,
          know, '無法用這張歷史圖推斷下一次成交價；缺漏也不代表價格或成交量為零。',
          '像看每日最高和最低氣溫，曲線能整理過去變化，無法替代明天的實際觀測。']);
        if (explanation) explanation.replaceWith(next);
        else canvas.after(next);
        explanation = next;
      };
      options.onchange = windowSelect.onchange = render;
      render();
      node('p', '最新一筆收盤 ' + fmt(raw.at(-1)[1][3]) + ' 元。還原序列只校正已核對分割，未把股利混入股價。', output);
      node('h3', status.textContent, analysis);
      analysis.append(commentary.card(researchOverview));
      renderFacts(facts, raw.map(([day]) => day), /^00[0-9]{2,4}[A-Z]?$/.test(code));
      technical(analysis, adjusted, benchmark ? new Map(splitAdjusted(series(benchmark), benchmark.splits).map(([d, r]) => [d, r[3]])) : null, stale);
    } catch (error) {
      if (id === generation) {
        status.textContent = '資料載入失敗，請稍後重試。';
        analysis.textContent = status.textContent;
        output.replaceChildren(commentary.card(commentary.missing));
        analysis.append(commentary.card(commentary.missing));
      }
    }
  }
  form.onsubmit = event => { event.preventDefault(); search(input.value); };
  lookup.onclick = () => search(document.getElementById('eqCode').value || input.value);

  const forecast = panel('forecast', '量化預測與樣本外驗證');
  const strategy = panel('strategy', '機器學習研究策略');
  const performance = panel('performance', '模型樣本外績效');
  node('p', '訊號於收盤後形成，以次一交易日收盤作為模擬買價。手續費、最低手續費、交易稅與滑價均由研究程式列入成本。', strategy);
  strategy.append(commentary.card(commentary.blocks.modelStrategy));
  node('p', '尚無可靠預測', forecast).setAttribute('role', 'status');
  node('p', 'Brier 分數是機率預測的平均平方誤差，越低越好。平均絕對誤差衡量預測報酬與實際報酬的距離。最大回撤比較相鄰評估點的資金高點到低點，可能低估持有期間的損失；夏普比率採零無風險利率。', performance);
  performance.append(commentary.card(commentary.blocks.modelPerformance));
  read(base + 'model.json').then(model => {
    const stale = Date.now() - Date.parse(model.end) > 30 * 86400000;
    node('p', `模型版本 ${model.version} · ${model.symbol} / 基準 ${model.benchmark} · ${model.start} ～ ${model.end}${stale ? ' · 驗證報告已超過 30 天' : ''}`, forecast);
    node('p', model.target, forecast);
    for (const report of model.reports) {
      node('h3', report.horizon + ' 個交易日 · ' + report.status, forecast);
      node('p', report.reason || '沒有足夠的不重疊驗證樣本。', forecast);
      if (report.historicalScenarios && Array.isArray(report.historicalScenarios.quantiles)) {
        const {quantiles, n, downsideFrequency} = report.historicalScenarios;
        node('p', `歷史測試 ${n} 筆 · 下跌比例 ${pct(downsideFrequency)} · 第 5 百分位 ${pct(quantiles[0])} · 歷史悲觀／中性／樂觀分位數（10／50／90） ${quantiles.slice(1).map(pct).join(' ／ ')}。這是已發生的樣本，不代表預測。`, forecast);
      }
      const explanation = commentary.historical(report, stale);
      forecast.append(commentary.card(explanation.copy, explanation.proportion));
      const split = node('details', undefined, performance);
      node('summary', report.horizon + ' 日 · 驗證起始 ' + report.validationFrom + ' · 測試起始 ' + report.testFrom, split);
      for (const [name, set] of [['驗證', report.validation], ['測試', report.test]]) {
        node('h3', name, split);
        if (!Object.keys(set ?? {}).length) {
          node('p', '樣本不足', split);
          split.append(commentary.card(commentary.missing));
        }
        for (const [modelName, score] of Object.entries(set ?? {})) {
          const entry = node('details', undefined, split);
          node('summary', modelName + ' · ' + score.n + ' 筆 · 成本後 ' + pct(score.net), entry);
          node('p', 'Brier ' + fmt(score.brier) + ' · 平均絕對誤差 ' + pct(score.mae) +
            ' · 最大回撤 ' + pct(score.drawdown) + ' · 夏普 ' + fmt(score.sharpe) +
            ' · 平均實際超額報酬 ' + pct(score.meanExcess) + ' · 超額報酬誤差 ' + pct(score.excessMae), entry);
          if (score.calibration) node('p', score.calibration.map(([lower, n, p, actual]) =>
            `機率區間 ${pct(lower)} 起、${n} 筆：平均預測 ${pct(p)}，實際上漲 ${pct(actual)}`).join('；'), entry);
          const result = Number.isFinite(score.net) ? '這段模擬的成本後報酬為 ' + pct(score.net) + '。' :
            '這段測試未提供成本後報酬。';
          entry.append(commentary.card([
            '先在相同測試期間和基準比較。',
            result + (Number.isFinite(score.brier) ? ' Brier 分數越低，代表這批實驗的機率誤差越小。' : ' 這一列沒有可解讀的機率誤差。') +
              (stale ? ' 報告已超過 30 天。' : ''),
            '可比較同種數字，也可以分開看報酬、預估誤差和跌幅。',
            '報酬高不一定代表機率較準；低誤差也不能證明下一次會獲利。',
            '像比較兩種通勤路線，速度和遲到機率要分開看。'
          ]));
        }
      }
    }
  }).catch(() => {
    node('p', '驗證報告尚未發布或暫時無法載入。', forecast);
    forecast.append(commentary.card(commentary.missing));
  });
})();
