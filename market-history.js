'use strict';
(() => {
  const folder = './data/market/';
  const iso = value => value.toISOString().slice(0, 10);
  const num = value => value == null ? '—' : new Intl.NumberFormat('zh-TW', {maximumFractionDigits: 2}).format(value);
  const pct = value => value == null ? '—' : new Intl.NumberFormat('zh-TW', {
    style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2
  }).format(value);
  const node = (tag, text, parent) => {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    if (parent) parent.append(el);
    return el;
  };
  const explain = (parent, copy) => {
    if (globalThis.MoyCommentary) parent.append(MoyCommentary.card(copy));
  };
  const panel = (view, title) => {
    const section = node('section');
    section.className = 'panel market-db';
    section.dataset.marketHistory = view;
    node('h2', title, section);
    document.getElementById('view-' + view).prepend(section);
    return section;
  };
  async function json(url) {
    const response = await fetch(url);
    if (!response.ok) throw Error('無法載入資料');
    return response.json();
  }
  async function unpack(url) {
    const response = await fetch(url);
    if (!response.ok) throw Error('歷史分檔暫時無法載入');
    const bytes = new Uint8Array(await response.arrayBuffer());
    // Some hosts apply Content-Encoding and fetch has already decoded the response.
    if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return JSON.parse(new TextDecoder().decode(bytes));
    if (!globalThis.DecompressionStream) throw Error('此瀏覽器無法解壓縮歷史分檔');
    return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
  }
  let indexRequest, actionsRequest, analysisRequest;
  const getIndex = () => (indexRequest ??= Promise.all([
    json(folder + 'index.json'),
    json('./data/tw-quotes.json').catch(() => null)
  ]).then(([index, quotes]) => {
    for (const [market, group] of Object.entries(quotes?.markets ?? {})) {
      for (const [code, item] of Object.entries(group.securities)) {
        index.records[market + ':' + code] ??= {
          code, market, name: item.name, active: true, watched: false, last: null,
          close: item.close, quoteDay: group.tradeDate
        };
      }
    }
    return index;
  }).catch(() => {
    indexRequest = undefined;
    return null;
  }));
  const getActions = () => (actionsRequest ??= json(folder + 'actions.json').catch(() => null));
  const getAnalysis = () => (analysisRequest ??= json(folder + 'analysis.json').catch(() => null));
  const library = panel('library', '藏書閣・資料庫總覽');
  const research = panel('equity', '上市與上櫃歷史行情');
  const form = node('form', null, research);
  const label = node('label', '股票或 ETF 代號', form);
  const search = node('input', null, label);
  search.setAttribute('list', 'market-symbols');
  search.setAttribute('autocapitalize', 'characters');
  search.required = true;
  const list = node('datalist', null, form);
  list.id = 'market-symbols';
  node('button', '查詢歷史行情', form).className = 'primary';
  search.setAttribute('spellcheck', 'false');
  const controls = node('div', null, research);
  controls.className = 'history-controls';
  const period = node('select', null, node('label', '期間', controls));
  const ranges = [[1, '1 個月'], [3, '3 個月'], [6, '6 個月'], [12, '1 年'], [36, '3 年'], [60, '5 年']];
  for (const [months, caption] of ranges) node('option', caption, period).value = months;
  const compare = node('input', null, node('label', '與 0050 同期比較 ', controls));
  compare.type = 'checkbox';
  const method = node('select', null, node('label', '報酬口徑', controls));
  node('option', '價格報酬（已知分割校正）', method).value = 'price';
  node('option', '含息報酬（資料足夠時）', method).value = 'total';
  const report = node('p', '請輸入代號查詢。', research);
  report.setAttribute('role', 'status');
  const result = node('div', null, research);
  result.className = 'history-plots';
  let generation = 0;
  const shards = new Map();
  const priorFacts = new Map();

  function datesThrough(end, months) {
    const d = new Date(end + 'T00:00:00Z');
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() - months);
    const cap = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(cap, day));
    return iso(d);
  }
  async function series(record, start, end) {
    if (!record) return [];
    const years = record.years.filter(year => year >= start.slice(0, 4) && year <= end.slice(0, 4));
    const rows = await Promise.all(years.map(year => {
      const url = folder + record.market + '/' + record.code + '/' + year + '.json.gz';
      if (!shards.has(url)) {
        if (shards.size >= 32) shards.delete(shards.keys().next().value);
        shards.set(url, unpack(url).catch(error => { shards.delete(url); throw error; }));
      }
      return shards.get(url);
    }));
    return rows.flat().filter(row => row[0] >= start && row[0] <= end);
  }
  function adjusted(rows, record, actions) {
    const events = actions?.events?.filter(e => e.market === record.market && e.code === record.code &&
      ['split', 'reverseSplit'].includes(e.kind) && Number.isFinite(e.shareRatio) && e.shareRatio > 0) ?? [];
    return rows.map(([day, open, high, low, close, volume]) => {
      const factor = events.reduce((scale, e) => day < e.effectiveDate ? scale * e.shareRatio : scale, 1);
      return [day, ...[open, high, low, close].map(value => value === null ? null : value / factor), volume, factor];
    });
  }
  async function dividends(record, rows) {
    if (!record || !rows.length) return null;
    // Use only the existing individually validated dividend feeds; the broad archive has no synthetic dividends.
    const url = './data/research/' + record.code + '-facts.json';
    if (!priorFacts.has(url)) priorFacts.set(url, json(url).catch(() => null));
    const years = (await priorFacts.get(url))?.actions?.years;
    const first = rows[0][0], last = rows.at(-1)[0];
    if (record.market !== 'TWSE' || !years) return null;
    for (let year = Number(first.slice(0, 4)); year <= Number(last.slice(0, 4)); year++) {
      if (!years[year] || years[year].through < (String(year) === last.slice(0, 4) ? last : year + '-12-31')) return null;
    }
    const events = Object.assign({}, ...Object.values(years).map(x => x.events));
    const priced = new Set(rows.filter(row => row[4] != null).map(row => row[0]));
    if (Object.entries(events).some(([day, e]) => day >= first && day <= last &&
      (!priced.has(day) || !Number.isFinite(e.cash)))) return null;
    let index = 1, previous = null;
    return new Map(rows.filter(row => row[4] != null).map(([day, , , , close, , factor]) => {
      if (previous !== null) index *= (close + (events[day]?.cash ?? 0) / factor) / previous;
      previous = close;
      return [day, index];
    }));
  }
  function plot(parent, rows, lines) {
    const canvas = node('canvas', null, parent);
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', lines ? '同期累計報酬圖' : '開高低收及成交量圖');
    const paint = () => {
      const width = canvas.clientWidth;
      if (width < 100 || !rows.length) return;
      const scale = Math.min(devicePixelRatio || 1, 2), height = 244;
      canvas.width = width * scale;
      canvas.height = height * scale;
      const ctx = canvas.getContext('2d');
      ctx.scale(scale, scale);
      const numbers = lines ? lines.flatMap(line => [...line.values.values()]) : rows.flatMap(row => [row[2], row[3]]).filter(Number.isFinite);
      if (!numbers.length) return;
      const lo = Math.min(...numbers), hi = Math.max(...numbers);
      const y = x => 15 + (hi - x) * 156 / Math.max(hi - lo, .0001);
      const step = (width - 67) / rows.length;
      const x = i => 58 + (i + .5) * step;
      ctx.fillStyle = '#554a3c';
      ctx.fillText(lines ? pct(hi) : num(hi), 2, 16);
      ctx.fillText(lines ? pct(lo) : num(lo), 2, 174);
      ctx.fillText(rows[0][0], 56, 240);
      ctx.fillText(rows.at(-1)[0], Math.max(58, width - 70), 240);
      if (lines) {
        for (const [i, line] of lines.entries()) {
          ctx.strokeStyle = i === 0 ? '#795322' : '#277158';
          ctx.beginPath();
          let began = false;
          rows.forEach(([day], index) => {
            const value = line.values.get(day);
            if (!Number.isFinite(value)) { began = false; return; }
            if (began) ctx.lineTo(x(index), y(value));
            else ctx.moveTo(x(index), y(value));
            began = true;
          });
          ctx.stroke();
        }
        return;
      }
      const maxVolume = Math.max(1, ...rows.map(row => row[5] ?? 0));
      ctx.fillText('成交量', 2, 212);
      rows.forEach(([, o, h, l, c, v], i) => {
        ctx.fillStyle = ctx.strokeStyle = c >= o ? '#a54242' : '#277158';
        if ([o, h, l, c].every(Number.isFinite)) {
          ctx.beginPath(); ctx.moveTo(x(i), y(h)); ctx.lineTo(x(i), y(l)); ctx.stroke();
          ctx.fillRect(x(i) - step / 3, Math.min(y(o), y(c)), Math.max(1, step * 2 / 3), Math.max(1, Math.abs(y(o) - y(c))));
        }
        if (Number.isFinite(v)) ctx.fillRect(x(i) - step / 3, 224 - 37 * v / maxVolume, Math.max(1, step * 2 / 3), 37 * v / maxVolume);
      });
    };
    const resize = new ResizeObserver(paint);
    resize.observe(canvas);
    return resize;
  }
  let observers = [];
  function clear() {
    observers.forEach(observer => observer.disconnect());
    observers = [];
    result.replaceChildren();
  }
  function dailyIndicators(snapshot, record, parent) {
    const item = snapshot?.records?.[record.market + ':' + record.code];
    node('h3', '每日技術指標', parent);
    if (item?.monitor) {
      const labels = {current: '已達官方行情日期', awaitingPrices: '官方收盤已公布，日線待補',
        insufficient: '有效日線不足', unknownOfficialDate: '尚未取得官方行情日期'};
      node('p', '每日監測 · ' + labels[item.monitor.state] +
        ' · 官方日期 ' + (item.monitor.officialDay ?? '—') + ' · 可用 ' + item.monitor.available.length +
        ' 項 · 資料不足 ' + item.monitor.insufficient.length + ' 項', parent);
    }
    if (snapshot?.notImplemented?.length) node('p', '每日監測尚未提供：' + snapshot.notImplemented.join('、') + '。', parent);
    if (!item?.asOf) {
      node('p', '尚無可計算的日線區段，或每日指標暫時無法載入。', parent);
      return;
    }
    const old = Date.now() - Date.parse(item.asOf) > 7 * 86400000;
    node('p', '交易日期 ' + item.asOf + ' · 產出時間 ' + snapshot.publishedAt +
      ' · ' + item.observations + ' 筆近期日線' + (old ? ' · 與今日相距超過 7 天' : '') +
      (item.complete ? '' : ' · 歷史仍有缺漏'), parent);
    node('p', '以已核對分割校正的價格計算，不含現金股利。指數平滑以最近 300 筆有效區段為上限。缺價或資料間隔超過 16 天時重新起算。', parent);
    const rows = [
      ...Object.entries(item.ma).map(([n, value]) => [n + ' 日移動平均線（MA）', num(value), '近 n 日平均收盤價。']),
      ['相對強弱指數（RSI）', num(item.rsi), '14 日 Wilder 平滑；100 × 平均漲幅 ÷（平均漲幅＋平均跌幅）。'],
      ['指數平滑異同移動平均線（MACD）', num(item.macd) + ' ／ 訊號 ' + num(item.signal), '12 日 EMA 減 26 日 EMA；訊號線為差值的 9 日 EMA。'],
      ['布林通道', item.band?.map(num).join(' ～ ') ?? '—', '20 日均價上下各兩個標準差。'],
      ['平均真實波幅（ATR）', num(item.atr), '高低差與高低各自到昨收之差的最大值，取 14 日 Wilder 平滑。'],
      ['成交量變化', pct(item.volumeChange), '最新量 ÷ 前 20 日均量 − 1。'],
      ['歷史波動率', pct(item.volatility), '20 日對數報酬母體標準差乘上 √252。'],
      ['趨勢', item.trend ?? '—', '比較 20 日和 60 日均價。'],
      ['相對強弱', pct(item.relative), '個股減 0050 的近 20 個共同交易區間價格報酬。須有同期末日。']
    ];
    for (const [name, value, formula] of rows) {
      const detail = node('details', null, parent);
      node('summary', name + ' · ' + value, detail);
      node('p', formula, detail);
      if (globalThis.MoyCommentary) explain(detail, MoyCommentary.metric(name, value, {stale: old}));
    }
  }
  function getRecord(index, text) {
    const query = text.normalize('NFKC').trim().toUpperCase();
    if (index.records[query.replace(/^TPEX:/, 'TPEx:')]) return index.records[query.replace(/^TPEX:/, 'TPEx:')];
    const records = Object.values(index.records).filter(r => r.code === query);
    return records.find(r => r.active && r.first) ?? records.find(r => r.active) ?? records.find(r => r.first) ?? records[0];
  }
  async function choose() {
    const token = ++generation;
    clear();
    const index = await getIndex();
    if (token !== generation) return;
    if (!index) { report.textContent = '資料庫索引暫時無法載入。'; return; }
    const record = getRecord(index, search.value);
    if (!record) { report.textContent = '查無此代號。歷史市場身份也可用 TWSE:代號 或 TPEx:代號查詢。'; return; }
    const identity = record.code + ' ' + record.name + ' · ' + record.market;
    report.textContent = identity + ' · 正在載入分檔。';
    if (!record.last) {
      report.textContent = identity + (record.watched ? ' · 研究名單待回補' : ' · 僅有最新行情') +
        (record.quoteDay ? ' · ' + record.quoteDay + ' 收盤 ' + num(record.close) : '');
      explain(result, ['這一檔目前沒有可用歷史日線。', '上方日期和價格來自當天的官方收盤快照。',
        '如果有收盤價，可以確認來源在該日的報價。', '單筆收盤價無法計算趨勢、波動或多日報酬。',
        '像手上只有一張電費帳單，可以知道這期金額，無法算出全年變化。']);
      return;
    }
    const end = record.last;
    const start = datesThrough(end, Number(period.value));
    const benchmark = index.records['TWSE:0050'];
    try {
      const [raw, baseline, actions, daily] = await Promise.all([series(record, start, end),
        compare.checked ? series(benchmark, start, end) : [], getActions(), getAnalysis()]);
      if (token !== generation) return;
      if (!raw.length) { report.textContent = identity + ' · 區間沒有日線。'; return; }
      const segment = raw.filter(row => Number.isFinite(row[4]));
      report.textContent = identity + ' · ' + raw[0][0] + ' ～ ' + raw.at(-1)[0] + ' · ' + num(raw.length) + ' 筆';
      const old = Date.now() - Date.parse(end) > 7 * 86400000;
      if (old) report.textContent += ' · 最新日線距今超過 7 天';
      node('p', (record.complete ? '已達研究回補口徑' : '部分歷史') + ' · 目標月份 ' + record.coveredMonths +
        '／' + record.targetMonths + '。本圖只顯示已下載的交易日；缺漏期間不補價。', result);
      if (record.pendingFinalMonths?.length) node('p', '待確認封存月份：' + record.pendingFinalMonths.join('、'), result);
      if (!record.active) node('p', '此市場身份只見於歷史日報；尚未核對轉板或下市狀態。', result);
      const source = node('a', record.market + ' 官方個股月日線', result);
      source.href = index.sources[record.market];
      if (record.hasLegacy) {
        node('p', '部分較早資料沿用既有個股日線。', result);
      }
      node('h3', '原始開高低收與成交量', result);
      observers.push(plot(result, raw));
      const last = segment.at(-1);
      if (last) node('p', '最近一筆 ' + last[0] + ' · 開 ' + num(last[1]) + ' · 高 ' + num(last[2]) +
        ' · 低 ' + num(last[3]) + ' · 收 ' + num(last[4]) + ' · 量 ' + num(last[5]) + ' 股', result);
      explain(result, ['K 線整理每個交易日的價格範圍。', '一根 K 線含開盤、最高、最低和收盤；下方長條是來源報告的成交股數。',
        '可以查看這段期間每天的波動與交易熱度。', '空白不能視為零，歷史價格也不能決定下一個交易日怎麼走。',
        '像看每天最高、最低氣溫及降雨量，可回顧變化，無法替代明天的實際觀測。']);
      const priced = adjusted(raw, record, actions);
      const base = benchmark ? adjusted(baseline, benchmark, actions) : [];
      const total = method.value === 'total';
      const hasBaseline = compare.checked && benchmark && base.length > 0;
      if (compare.checked && !hasBaseline) node('p', '0050 在這個區間沒有可用資料。', result);
      // Cash distributions are available only for individually collected series. Refuse partial bulk windows.
      const toMap = rows => new Map(rows.filter(row => Number.isFinite(row[4])).map(row => [row[0], row[4]]));
      const [primary, peer] = total ? await Promise.all([
        record.hasLegacy ? dividends(record, priced) : null,
        hasBaseline && benchmark.hasLegacy ? dividends(benchmark, base) : null
      ]) : [toMap(priced), hasBaseline ? toMap(base) : null];
      if (token !== generation) return;
      node('h3', total ? '含息報酬' : '價格報酬', result);
      if (!primary || (hasBaseline && !peer)) {
        node('p', '缺乏可核對且涵蓋本區間的現金股利或公司行動資料，無法計算所選含息報酬。可切回價格報酬。', result);
      } else {
        const days = [...primary.keys()].filter(day => !peer || peer.has(day));
        if (days.length < 2) {
          node('p', '可比較的共同交易日不足兩筆，無法計算同期報酬。', result);
        } else {
          const lines = [primary, peer].filter(Boolean).map(map => ({
            values: new Map(days.map(day => [day, map.get(day) / map.get(days[0]) - 1]))
          }));
          observers.push(plot(result, days.map(day => [day]), lines));
          const lastDay = days.at(-1);
          node('p', days[0] + ' ～ ' + lastDay + ' · ' + days.length + ' 個可比較日期 · 棕色 ' + record.code +
            ' ' + pct(lines[0].values.get(lastDay)) +
            (peer ? ' · 綠色 0050 ' + pct(lines[1].values.get(lastDay)) : ''), result);
        }
      }
      node('p', total ? '公式：區間含息指數終值 ÷ 起值 − 1；以可核對的現金股利於除息日理論再投入。' :
        '公式：區間終點收盤價 ÷ 起點收盤價 − 1；只調整已核對分割，不含現金股利或其他未核對公司行動。', result);
      explain(result, ['同期比較先對齊起訖交易日。', '價格報酬看股價變化，含息報酬才把可核對的現金股利算入。',
        '若兩條線都有值，可以比較同期間的帳面變化。', '報酬未反映交易成本，缺漏的公司行動也會限制解讀，不能作為買賣建議。',
        '像比較兩趟通勤，都從同一起點計時；若一趟漏記一段，就省略該項比較。']);
      dailyIndicators(daily, record, result);
    } catch (error) {
      if (token === generation) report.textContent = identity + ' · ' + error.message;
    }
  }
  form.onsubmit = event => { event.preventDefault(); choose(); };
  for (const control of [period, compare, method]) control.onchange = () => { if (search.value) choose(); };
  const oldCode = document.getElementById('eqCode');
  let lookupTimer;
  function recognize(input) {
    clearTimeout(lookupTimer);
    const text = input.value.normalize('NFKC').trim().toUpperCase();
    if (!/^(?:(?:TWSE|TPEX):)?[0-9]{4,6}[A-Z]?$/.test(text)) return;
    lookupTimer = setTimeout(async () => {
      const index = await getIndex();
      if (index && input.value.normalize('NFKC').trim().toUpperCase() === text && getRecord(index, text)) {
        search.value = text;
        choose();
      }
    }, 280);
  }
  search.addEventListener('input', () => recognize(search));
  oldCode.addEventListener('input', () => recognize(oldCode));

  let listLoaded = false;
  search.addEventListener('focus', async () => {
    const index = await getIndex();
    if (!index || listLoaded) return;
    listLoaded = true;
    for (const entry of Object.values(index.records)) {
      const option = node('option', null, list);
      option.value = entry.active ? entry.code : entry.market + ':' + entry.code;
      option.label = entry.name;
    }
  });

  const libraryView = document.getElementById('view-library');
  const libraryObserver = new MutationObserver(() => {
    if (libraryView.hidden) return;
    libraryObserver.disconnect();
    getIndex().then(renderLibrary);
  });
  libraryObserver.observe(libraryView, {attributes: true, attributeFilter: ['hidden']});
  if (!libraryView.hidden) {
    libraryObserver.disconnect();
    getIndex().then(renderLibrary);
  }

  function renderLibrary(index) {
    if (!index) { node('p', '資料庫索引無法載入。重新載入頁面可重試。', library); return; }
    node('p', '全市場現行名單 ' + num(index.coverage.all.total) + ' 檔 · 重點研究 ' + index.coverage.research.total +
      ' 檔 · 歷史範圍 ' + (index.first ?? '—') + ' ～ ' + (index.last ?? '—'), library);
    node('p', '第一層維護全市場名冊與收盤快照。第二層按研究名單回補。第三層量化報告獨立管理。', library);
    node('p', '索引建立 ' + index.updatedAt + ' · 五年回補目標 ' + index.from + ' ～ ' + index.through, library);
    const table = node('table', null, node('div', null, library));
    table.parentNode.className = 'market-table';
    const header = node('tr', null, node('thead', null, table));
    for (const title of ['範圍', '名單', '未列入研究', '有日線／比例', '完成／比例', '研究待完成']) node('th', title, header).scope = 'col';
    const body = node('tbody', null, table);
    for (const [key, title] of [['all', '全部'], ['research', '重點研究'], ['TWSE', '上市'], ['TPEx', '上櫃'], ['ETF', 'ETF（兩市場）']]) {
      const group = index.coverage[key];
      const tr = node('tr', null, body);
      node('th', title, tr).scope = 'row';
      for (const value of [num(group.total), key === 'research' ? '—' : num(group.total - group.watched), num(group.withHistory) + '／' + pct(group.total ? group.withHistory / group.total : null),
        num(group.complete) + '／' + pct(group.total ? group.complete / group.total : null), num(group.watched - group.complete)]) node('td', value, tr);
    }
    for (const [name, market] of Object.entries(index.markets)) {
      node('h3', name + ' 更新狀態', library);
      node('p', '研究名單待回補月份 ' + market.pendingMonths, library);
      const source = node('a', name + ' 官網', library);
      source.href = index.sources[name];
      if (market.failures.length) {
        const failures = node('details', null, library);
        node('summary', '最近失敗紀錄', failures);
        for (const failure of market.failures) node('p', failure.filter(Boolean).join(' · '), failures);
      }
    }
    const watch = node('details', null, library);
    node('summary', '重點研究標的與回補進度', watch);
    for (const r of Object.values(index.records).filter(r => r.watched)) {
      const row = node('p', null, watch);
      node('span', r.code + ' ' + r.name + ' · ' + r.market + ' · ' + r.coveredMonths + '／' + r.targetMonths +
        ' 月 · ' + (r.complete ? '完成' : r.first ? '部分歷史' : '等待資料') + ' · ' + num(r.rows) + ' 筆', row);
    }
    node('p', '全市場分母為現行官方報價名單。完整的操作定義是目標月份各有官方日線並已更新至名冊交易日；沒有單日交易曆交叉查核。未列入研究名單的標的不排入回補。', library);
    explain(library, ['「有日線」和「完成回補」分開計算。', '只要有可用收盤價便算有日線；覆蓋率＝檔數 ÷ 現行名單檔數。完整回補以研究名單的目標月份與最新官方報價日期衡量。',
      '可看哪些市場已收錄，以及還有多少研究月份待抓或待核對。', '已取得部分歷史不能解讀為已完成五年；歷史身份也不能當成已確認下市。',
      '一本書先取得數頁就能開始閱讀，完整度仍應以整本書衡量。']);
  }
})();
