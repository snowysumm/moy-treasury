'use strict';
(() => {
  const sources = {
    TWSE: 'https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL',
    TPEx: 'https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes'
  };
  const inputs = [
    ['pCode', 'pName', 'pLookup'],
    ['tCode', 'tName', 'tLookup'],
    ['eqCode', 'eqName', 'eqLookup']
  ];
  const codeFor = value => value.normalize('NFKC').trim().toUpperCase();
  let quotes, pending;

  function indexSnapshot(snapshot) {
    if (snapshot?.version !== 1) throw Error('資料庫格式錯誤');
    const index = new Map();
    for (const [market, source] of Object.entries(sources)) {
      const data = snapshot.markets?.[market];
      const day = data?.tradeDate;
      const updatedAt = data?.updatedAt;
      const timestamp = Date.parse(updatedAt);
      if (data?.source !== source || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
          !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day ||
          !Number.isFinite(timestamp) || !data.securities || Array.isArray(data.securities)) {
        throw Error('市場或交易日期格式錯誤');
      }
      const rows = Object.entries(data.securities);
      if (!rows.length) throw Error('市場資料為空');
      for (const [code, row] of rows) {
        if (!/^(?:[1-9][0-9]{3}[A-Z]?|00[0-9]{2,4}[A-Z]?)$/.test(code) ||
            typeof row?.name !== 'string' || !row.name.trim() ||
            (row.close !== null && !positive(row.close))) throw Error('證券資料格式錯誤');
        const previous = index.get(code);
        if (previous?.day === day) throw Error('同日市場代號重複');
        if (!previous || previous.day < day) {
          index.set(code, {name: row.name, close: row.close, market, day, updatedAt});
        }
      }
    }
    return index;
  }

  function loadQuotes() {
    if (!pending) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      pending = fetch('./data/tw-quotes.json', {
        cache: 'no-store',
        signal: controller.signal
      }).then(response => {
        if (!response.ok) throw Error('無法下載收盤資料');
        return response.json();
      }).then(indexSnapshot).then(index => (quotes = index))
        .finally(() => {
          clearTimeout(timeout);
          pending = undefined;
        });
    }
    return pending;
  }

  for (const [codeId, nameId, messageId] of inputs) {
    const code = $(codeId), name = $(nameId), message = $(messageId);
    let automatic = '';
    let previousCode = '';
    const fill = () => {
      const symbol = codeFor(code.value);
      const row = quotes?.get(symbol);
      if (codeId === 'eqCode' || !name.value || (name.value === automatic && symbol !== previousCode)) {
        name.value = automatic = row?.name ?? '';
      }
      previousCode = symbol;
      message.textContent = symbol && quotes && !row ? '未找到代號' : '';
    };
    code.addEventListener('input', () => {
      fill();
      if (code.value.trim() && !quotes) loadQuotes().then(fill).catch(() => {
        if (code.value.trim()) message.textContent = '股票資料暫時無法載入';
      });
    });
    code.addEventListener('change', () => { code.value = codeFor(code.value); });
    code.form.addEventListener('submit', () => { code.value = codeFor(code.value); }, true);
    code.form.addEventListener('reset', () => {
      automatic = previousCode = '';
      message.textContent = '';
    });
  }

  $('refreshQuotes').addEventListener('click', async event => {
    const button = event.currentTarget;
    const accountKey = current, startingState = state;
    const message = $('quoteStatus');
    if (!account().positions.length) {
      message.textContent = '此帳本沒有持股。';
      return;
    }
    button.disabled = true;
    message.textContent = '正在下載官方收盤資料…';
    try {
      const startingStorage = localStorage.getItem(KEY);
      const index = await loadQuotes();
      if (current !== accountKey || state !== startingState || localStorage.getItem(KEY) !== startingStorage) {
        throw Error('帳本在更新期間有變動，請重新更新');
      }
      let updated = 0;
      const skipped = [];
      const positions = account().positions.map(position => {
        const quote = index.get(codeFor(position.code));
        if (!quote || quote.close === null || quote.day < position.date ||
            (quote.day === position.date && Date.parse(quote.updatedAt) < Date.parse(position.quote?.updatedAt))) {
          skipped.push(position.code);
          return position;
        }
        updated++;
        return {...position, price: quote.close, date: quote.day,
          quote: {market: quote.market, updatedAt: quote.updatedAt}};
      });
      if (updated) {
        const next = {...state, accounts: {...state.accounts, [accountKey]: {...account(), positions}}};
        localStorage.setItem(KEY, JSON.stringify(next));
        state = next;
        render();
        homeMetrics();
      }
      message.textContent = `已套用 ${updated} 筆收盤價。` +
        (skipped.length ? `保留原報價（無收盤價、代號未收錄或已有更新報價）︰${skipped.join('、')}。` : '');
    } catch (error) {
      if (current === accountKey) message.textContent = `更新失敗，原報價已保留。${error.message}`;
    } finally {
      button.disabled = false;
    }
  });
  $('tabs').addEventListener('click', () => { $('quoteStatus').textContent = ''; });
})();
