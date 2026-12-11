'use strict';
(() => {
  const title = "MOY'S COMMENTARY · 莫伊的白話講解";
  const modeKey = 'moy-treasury-reading-mode';
  const percent = value => new Intl.NumberFormat('zh-TW', {
    style: 'percent', maximumFractionDigits: 2, minimumFractionDigits: 2
  }).format(value);
  const finite = Number.isFinite;
  const missing = [
    '這一欄目前無法解讀。',
    '現有資料不足以計算這一欄，或來源尚未提供適用數字。',
    '你可以確認原始來源的日期和欄位是否齊全。',
    '不能把空白當作零，也不能據此判斷公司好壞或股價方向。',
    '像帳單少了一頁，仍可核對手上的收據，但無法知道全月花費。'
  ];
  const metrics = {
    '月營收': ['看一個月做了多少生意。', '月營收是這個月認列的銷售收入。', '可與上月、去年同月和同業比對銷售規模。', '看不出扣掉成本後賺了多少。', '像咖啡店的月收銀總額，要扣租金和原料才知道賺多少。'],
    '營收年增率': ['先和去年同一個月比較。', '正值代表比去年同月多，負值代表比去年同月少。', '可觀察同季節的銷售規模如何變化。', '不代表獲利也同比例變化；去年基期低會放大增幅。', '把今年過年檔期和去年過年檔期比，比和淡季比更有意義。'],
    '每股盈餘': ['把這段期間的盈餘換算成每股。', '這個金額是申報期間每股分攤到的盈餘。', '可在期別和口徑一致時比較盈利變化。', '不等於股東實際收到的現金股利。', '店家把盈餘分攤給每個出資單位，但可能先留一部分做營運。'],
    '本益比': ['看股價相當於多少倍的每股盈餘。', '倍數反映市場對已記錄盈餘付出的價格。', '可用一致口徑比較同業估值。', '高低都不足以判定貴便宜，也不能當成回本年限承諾。', '像比較兩間店的售價與目前獲利，還得看生意能維持多久。'],
    '股價淨值比': ['把股價和每股的帳面淨值放在一起看。', '倍數比較市場價格與會計帳上資產扣掉負債後的金額。', '可比較同類公司受到市場的定價方式。', '帳面金額無法保證資產實際變現的價格。', '同一間店的設備帳面價值與轉手價格可能差很多。'],
    '毛利率': ['每收一筆營收，先扣直接成本。', '百分比是尚未扣管理、行銷等費用前剩下的比例。', '可觀察定價與直接成本是否有變。', '不能拿來當公司的最後淨利率。', '一杯咖啡扣掉咖啡豆和杯子後，還要負擔租金。'],
    '營業利益率': ['看本業在扣掉日常營業費用後留多少。', '比例把直接成本及營業費用納入。', '可比對本業效率的變化。', '未涵蓋所有利息、稅和非本業損益。', '店家付完食材、薪資與房租後，還可能要支付借款利息。'],
    '負債比率': ['看資產裡有多少由負債支撐。', '比例越高，負債占帳面資產越大。', '可作為比較同業財務結構的起點。', '看不出貸款何時到期，也無法單獨判定違約風險。', '兩家借款金額相同，一家明天到期、另一家還有五年，壓力不同。'],
    '存貨': ['看期末帳上還剩多少備貨。', '欄位顯示存貨帳面金額，不是庫房的件數。', '搭配銷售可觀察備貨是否累積。', '不能只看存貨上升就判定滯銷。', '超市節日前先補貨，庫存上升可能是準備迎接需求。'],
    '股東權益報酬率（ROE）': ['看股東投入的帳面資金產生多少利潤。', '以期間獲利和平均權益比較。', '可在同口徑下比較資金使用效率。', '不能把舉債提高的比率直接當成經營改善。', '兩家店賺同樣多，但出資額與借款結構不同。'],
    '存貨週轉天數': ['估算存貨平均要多久才用掉或賣掉。', '天數取決於平均庫存、當期銷貨成本和期間長度。', '口徑一致時可觀察備貨周轉是否變慢。', '不能確定某批貨的實際售出日期。', '每週大約用掉一袋米，家裡有兩袋，就可粗估能用兩週。'],
    '歷史股利': ['看公開紀錄裡曾經配發的現金。', '有核對日期的現金股利以每股列示。', '可比對過去配息紀錄和價格資料。', '不能預測下次會配多少；缺漏也不能視為從未配息。', '像看去年的分紅紀錄，今年還要看新的決定。'],
    '相對強弱指數（RSI）': ['看近期上漲幅度相對於下跌幅度的大小。', '指數偏高代表近期上漲幅度相對較大。', '可用來描述近期漲跌力道。', '高低都不能單獨判斷轉折。', '一段路多在上坡，只能描述已走過的路。'],
    '指數平滑異同移動平均線（MACD）': ['比較快線與慢線所反映的近期價格變化。', '主線看較快與較慢平均的差，訊號線把這個差再平滑。', '可觀察近期動向如何相對於較長期變化。', '交叉在盤整期間也可能反覆出現。', '像比較最近一週和平常一個月的平均步速。'],
    '布林通道': ['看價格相對於最近常見波動範圍的位置。', '上下兩條線圍繞近期均價，波動越大通常越寬。', '可看出價格在這段時間是否特別偏離均價。', '到通道邊緣不代表必然回頭。', '像記錄通勤時間的常見區間，遇到塞車仍可能超出。'],
    '平均真實波幅（ATR）': ['用金額描述一個交易日通常起伏多大。', '它連隔夜跳空一起考慮，再看近期典型變動。', '可比較同一標的不同時段的波動幅度。', '數字沒有漲跌方向，也不宜直接比較價位不同的股票。', '兩天都走一公里，路程一樣，方向卻可能相反。'],
    '成交量變化': ['看最近一個交易日比平常熱絡多少。', '把當日交易股數和前一段時間的平均交易股數相比。', '可觀察參與量是否異常。', '無法從交易量得知誰更有信心或下一步怎麼走。', '店裡今天人潮多，不表示大家進店的原因都一樣。'],
    '歷史波動率': ['看過去報酬起伏有多大。', '將近期每日漲跌的不穩定程度換算成年化比例。', '可用同一算法比較不同時段的波動。', '這個百分比不是預期漲跌幅，也不是最大可能損失。', '天氣忽冷忽熱代表變動大，不能因此知道明天冷或熱。'],
    '趨勢': ['比較較近與較遠的平均價。', '近期平均高於較長期平均時，介面標記短期偏強。', '可概括近一段時間的價格走勢。', '均價反應比較慢，不能據此辨認轉折。', '像看本週與本月平均氣溫的差，無法因此確定明天氣溫。'],
    '相對強弱': ['看同一段時間比基準多漲或少跌多少。', '使用相同交易日期比較個股與基準的價格報酬差。', '可確認個股相對於基準領先或落後。', '相對領先時個股仍可能下跌，也未計股利。', '兩家店都少賣，少跌的一家表現相對較好，但並未成長。'],
    '融資餘額': ['看還沒還清的借錢買股部位。', '數字是來源在該日記錄的未償還量。', '可觀察同口徑下槓桿部位多寡。', '不能得知借款者的原因或下一步的價格。', '像看還沒繳完的分期金額，無法從中知道買家何時還款。'],
    '融券餘額': ['看融券賣出後還沒回補的部位。', '數字涵蓋該資料來源的融券餘額。', '可觀察尚未回補的量。', '不包含所有其他借券方式，也不能推論何時回補。', '圖書館借出件數能說明還沒歸還的現況，無法確定每本何時歸還。']
  };
  const flows = {
    '外資買賣超': '官方外資口徑',
    '投信買賣超': '投信',
    '自營商買賣超': '自營商（含避險）'
  };
  const blocks = {
    market: ['先把大環境和個股分開看。', '市場資料來自不同公開來源，公布時間可能不同。', '核對同一日期的大盤、利率、匯率和產業變化。', '幾個數字同時波動無法證明彼此有因果關係。', '同天人潮與氣溫都上升，仍要排除假日等其他因素。'],
    equity: ['先知道標的靠什麼運作，再看數字。', '工作表把公司營運、價格行為、資金與風險分開記；ETF 可先看追蹤對象與費用。', '讓同一個判斷有來源與日期，之後可以回頭核對。', '一項好看的數字無法證明整家公司值得投資。', '評估一家店時會分別看商品、成本和客群，而非只看今天人潮。'],
    legacyForecast: ['這一區保留早期的研究規劃。', '頁首的樣本外驗證區才是目前已發布的歷史測試報告。', '可以了解模型原本規劃如何驗證。', '空白欄位不能當成零機率或可用預測。', '像研究計畫書和實驗紀錄，兩份都能看，回答的問題不同。'],
    strategy: ['回測是在舊資料上重走一遍規則。', '依訊號與模擬成交規則，將成本扣入實驗帳。', '可與同期間的基準比較同一套規則的表現。', '不能確認實際成交價格、流動性或未來報酬。', '像用去年的交通紀錄試算通勤路線，今年的塞車仍可能不同。'],
    hypothesis: ['把想法寫成可以被資料推翻的問題。', '假說需要事前指定觀察資料、日期和判斷標準。', '可用產業資料研究需求、庫存與超額報酬的先後關係。', '眼前相關性無法證明因果，也不能直接轉成交易。', '懷疑雨天外送量上升，會先比較同星期與同季節，避免把週末效應混進來。'],
    performance: ['帳本損益和完整投資報酬率是不同口徑。', '已實現看已完成的賣出，未實現用手上持股報價估算。', '可分開核對已入帳的交易結果與仍在變動的持股價值。', '缺資金流與股利時，無法算出可與基準公平比較的總報酬。', '小店已賣出的商品可算毛利，倉庫裡的商品只能先估價。'],
    holdings: ['持股表可以看單筆成本、估價和價差。', '股數乘報價是估計市值；股數乘報價與平均成本的差是未實現損益。', '可逐筆核對日期、來源與帳面變化。', '收盤或手動報價都不能保證目前能以該價格成交。缺價時也不能當成零元。', '家裡二手車的估價可以參考，真正賣出金額仍要看成交。'],
    modelStrategy: ['研究訊號與模擬成交之間隔了一個交易日。', '這個設計讓訊號只使用當時可知的資料，模擬損益也會扣成本。', '可觀察加入成本後，研究規則和基準如何比較。', '無法保證真實委託能以模擬時點與價格成交。', '像下午決定要買菜，隔天去市場時會用隔天的價格結算。'],
    modelPerformance: ['每種分數都只回答一個問題。', '誤差評估預估差距、最大回撤描述下跌幅度，成本後報酬描述模擬資金變動。', '用同一期間、同一種分數與基準比較，才能看清差異。', '小樣本裡某一分數較好，不能證明模型普遍更可靠。', '兩趟通勤最快的一次和平均最穩定的路線，回答的問題不同。']
  };

  function historical(report, stale = false) {
    const data = report?.historicalScenarios;
    const horizon = report?.horizon;
    const n = data?.n, rate = data?.downsideFrequency;
    if (!Number.isSafeInteger(horizon) || horizon <= 0 || !Number.isSafeInteger(n) || n <= 0 || !finite(rate) || rate < 0 || rate > 1) {
      return {copy: ['這個期限目前沒有足夠的歷史測試數字。', ...missing.slice(1)]};
    }
    const count = Math.round(n * rate);
    const hasCount = Math.abs(n * rate - count) < 1e-7;
    const q = data.quantiles;
    const validQuantiles = Array.isArray(q) && q.length === 4 && q.every((v, i) => finite(v) && (i === 0 || v >= q[i - 1]));
    return {proportion: rate, copy: [
      `這是 ${n} 次歷史持有 ${horizon} 個交易日的實驗${hasCount ? `，其中 ${count} 次下跌` : ''}。`,
      `歷史下跌比例為 ${percent(rate)}。每次實驗來自不同的歷史時間段。${stale ? ' 這份驗證報告已超過 30 天，未反映後續市場。' : ''}`,
      validQuantiles ? `歷史報酬中間位置為 ${percent(q[2])}；較差一端的第 5 百分位為 ${percent(q[0])}。分位數是把各次報酬從低到高排列後的位置。` :
        '可以描述這批實驗的下跌比例；分位數資料不足，無法解釋分布。',
      '目前的測試不足以證明可靠的預測能力，不能把歷史下跌比例視為未來下跌機率。樣本數也不是單一持有期間內的觀察次數。',
      '像比較不同週末的通勤時間：每趟是一次紀錄，某一趟路上有幾個紅燈不會變成好幾筆通勤紀錄。'
    ]};
  }
  function metric(name, displayed, options = {}) {
    if (options.inapplicable) return ['這個公司財報指標不適用於此 ETF。', 'ETF 主要持有一籃子資產，以基金口徑揭露資料。', '可以改看追蹤標的、費用與分配紀錄。', '不能把不適用當成零，也不宜用此欄替 ETF 評分。', '像用超市購物籃和單一店家的帳本相比，兩者要回答不同問題。'];
    if (!displayed || displayed.includes('資料不足') || displayed.includes('—')) return missing;
    let copy = metrics[name];
    if (Object.hasOwn(flows, name)) copy = [
      `看 ${flows[name]} 買進與賣出的股數差。`, '正值代表買進多於賣出，負值代表賣出多於買進；連續天數只計可核對的紀錄。',
      '可觀察該類交易者這幾天的淨流向。', '無法從淨量知道交易原因，也不能據此推定股價方向。',
      '車站入站人次減去出站人次可以描述人流，但不會告訴你旅客的目的。'
    ];
    if (/^\d+ 日移動平均線/.test(name)) copy = [
      '把幾天的收盤價攤平，觀察大致位置。', '這個數字是所選交易日視窗內的平均收盤價。',
      '較短視窗反映近期變動，較長視窗比較平滑。', '移動平均線會落後價格，不能據此確定買賣時點。',
      '如同看一週的平均睡眠，能看出大致作息，無法知道明晚會睡多久。'
    ];
    if (!copy) return missing;
    const observation = options.stale ? ' 資料較舊，解讀以顯示的日期為準。' : '';
    return [copy[0], `本次顯示 ${displayed}。${copy[1]}${observation}`, ...copy.slice(2)];
  }

  function element(tag, text) {
    const value = document.createElement(tag);
    if (text) value.textContent = text;
    return value;
  }
  function card(copy, proportion) {
    const section = element('aside');
    section.className = 'moy-commentary';
    section.setAttribute('aria-label', title);
    section.append(element('h4', title), element('p', copy[0]));
    if (finite(proportion)) {
      const meter = element('meter');
      meter.min = 0;
      meter.max = 1;
      meter.value = proportion;
      meter.setAttribute('aria-label', '歷史下跌比例 ' + percent(proportion));
      section.append(meter);
    }
    const details = element('dl');
    ['數字是什麼', '可以知道', '推論的界線', '生活例子'].forEach((label, index) => {
      const row = element('div');
      row.append(element('dt', label), element('dd', copy[index + 1]));
      details.append(row);
    });
    section.append(details);
    return section;
  }
  function mode() {
    const controls = ['#homeBrand', '#workspaceReading'].map((selector, index) => {
      const label = element('label', index ? '' : '閱讀模式');
      label.className = 'moy-reading';
      const select = element('select');
      if (index) select.setAttribute('aria-label', '閱讀模式');
      for (const [id, caption] of [['both', '白話＋專業'], ['professional', '僅專業']]) {
        const option = element('option', caption);
        option.value = id;
        select.append(option);
      }
      label.append(select);
      document.querySelector(selector).append(label);
      return select;
    });
    function apply(value) {
      document.documentElement.dataset.readingMode = value;
      for (const select of controls) select.value = value;
    }
    let initial = 'both';
    try {
      if (localStorage.getItem(modeKey) === 'professional') initial = 'professional';
    } catch {}
    apply(initial);
    for (const select of controls) select.onchange = () => {
      apply(select.value);
      try { localStorage.setItem(modeKey, select.value); } catch {}
    };
  }
  function portfolio() {
    const metricsRoot = document.getElementById('metrics');
    const anchor = document.getElementById('valuationNote');
    let last;
    const update = () => {
      const {known, pnl} = totals(account());
      const count = account().positions.length;
      const performance = count === 0 ? '此帳本目前沒有持股。' :
        pnl === null ? `目前 ${count} 筆持股中有 ${known} 筆具備報價，整體市值與未實現損益先留白。` :
          `目前 ${count} 筆持股都有報價，帳面未實現損益為 ${signed(pnl)}。`;
      const next = card([
        '先分清現金、成本、市值與損益。',
        performance + ' 總資產需要同時知道現金和完整市值；仍持有與已賣出的損益分開計。',
        '可用已填報價核對帳面估值，並留意各筆取價日期。',
        '缺少報價或現金資料時不能以零補上，帳面估值也不是實際可變現金額。',
        '像盤點店裡的現金與貨物，只有全數知道價格，才能算出完整總值。'
      ]);
      if (last) last.replaceWith(next);
      else anchor.after(next);
      last = next;
    };
    new MutationObserver(update).observe(metricsRoot, {childList: true});
    update();
  }
  function backtest() {
    const result = document.getElementById('btResult');
    let previous;
    new MutationObserver(() => {
      previous?.remove();
      const grid = result.querySelector('.resultgrid');
      if (!grid) return;
      const figures = Array.from(grid.children).slice(0, 2)
        .map(entry => Array.from(entry.children, child => child.textContent).join(' ')).join('；');
      previous = card([
        '把策略和同一檔股票的買入持有並排讀。',
        figures + '。結果取決於匯入的價格與畫面設定的費用。',
        '可觀察這段歷史裡，採用規則和一路持有的差別。',
        '這是樣本內模擬。教學資料是虛構的，真實歷史資料也無法確保未來重現。',
        '像用同一份考古題比較兩種解法的速度，不能保證下次考試也有相同成績。'
      ]);
      result.after(previous);
    }).observe(result, {childList: true});
  }
  function legacy() {
    for (const [view, keys] of Object.entries({market: ['market'], equity: ['equity'], forecast: ['legacyForecast'],
      strategy: ['strategy', 'hypothesis'], performance: ['performance']})) {
      const panels = document.querySelectorAll(`#view-${view} > .panel`);
      keys.forEach((key, index) => panels[index].append(card(blocks[key])));
    }
    document.getElementById('holdings').after(card(blocks.holdings));
    portfolio();
    backtest();
  }
  globalThis.MoyCommentary = {historical, metric, card, blocks, missing};
  if (typeof document !== 'undefined') {
    mode();
    legacy();
  }
})();
