'use strict';
(() => {
  const BASE = 'TWSE:0050';
  const startCosts = {commission: .1425, minimum: 20, stockTax: .3, etfTax: .1, slip: .1, participation: .1};
  const finite = Number.isFinite, positive = n => finite(n) && n > 0;
  const money = n => Math.round((n + Number.EPSILON) * 100) / 100;
  const code = /^(?:TWSE|TPEx):\d{4,6}[A-Z]?$/;
  const validDay = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) &&
    finite(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;
  const marketOf = symbol => symbol.split(':')[0];
  function session(day, markets, calendar) {
    if (!validDay(day)) return null;
    const date = new Date(day), year = day.slice(0,4);
    const schedules = markets.map(m => calendar?.markets?.[m]?.[year]);
    if (!schedules.length || schedules.some(d => !Array.isArray(d))) return null;
    if ([0,6].includes(date.getUTCDay())) return {any:false,all:false};
    const open = schedules.map(closed => !closed.includes(day.slice(5)));
    return {any:open.some(Boolean),all:open.every(Boolean)};
  }
  function nextSession(after, markets, calendar) {
    if (!validDay(after)) return null;
    const date = new Date(after);
    // A year without verified coverage is a boundary, including the decision year.
    if (!session(after, markets, calendar)) return null;
    for (let i=0;i<45;i++) {
      date.setUTCDate(date.getUTCDate()+1);
      const day=date.toISOString().slice(0,10), status=session(day,markets,calendar);
      if (!status) return null;
      if (status.any) return {day,shared:status.all};
    }
    return null;
  }
  const validCosts = c => c && Object.keys(startCosts).every(k => finite(c[k]) && c[k] >= 0 &&
    (k === 'minimum' || c[k] <= (k === 'participation' ? 100 : 10)));
  const etf = symbol => symbol.split(':')[1].startsWith('00');
  const average = a => a.reduce((sum, n) => sum + n, 0) / a.length;
  const covariance = (a, b) => {
    const x = average(a), y = average(b);
    return a.reduce((sum, n, i) => sum + (n - x) * (b[i] - y), 0) / (a.length - 1);
  };
  function tradeCosts(side, symbol, close, count, settings) {
    if (!validCosts(settings) || !['buy','sell'].includes(side) || !code.test(symbol) ||
      !positive(close) || !Number.isSafeInteger(count) || count < 1) throw Error('成交輸入不正確');
    const price = close * (1 + (side === 'buy' ? 1 : -1) * settings.slip / 100);
    const gross = money(price * count);
    const fee = money(Math.max(settings.minimum, gross * settings.commission / 100));
    const tax = side === 'sell' ? money(gross * (etf(symbol) ? settings.etfTax : settings.stockTax) / 100) : 0;
    return {price, gross, fee, tax, cash: money(side === 'buy' ? -gross - fee : gross - fee - tax)};
  }
  function afford(symbol, close, moneyLeft, settings, max = Number.MAX_SAFE_INTEGER) {
    let lo = 0, hi = Math.min(Math.max(0, Math.floor(moneyLeft / close)), max, Number.MAX_SAFE_INTEGER);
    while (lo < hi) {
      const n = lo + Math.ceil((hi - lo) / 2);
      if (-tradeCosts('buy', symbol, close, n, settings).cash <= moneyLeft) lo = n;
      else hi = n - 1;
    }
    return lo;
  }
  function weights(book) {
    if (!book.positions.length) throw Error('請先加入標的');
    const sum = book.positions.reduce((n, row) => n + (book.equal ? 1 : row.weight), 0);
    if (!positive(sum)) throw Error('相對權重合計須大於零');
    return Object.fromEntries(book.positions.map(row => [row.symbol, (book.equal ? 1 : row.weight) / sum * (1 - book.reserve / 100)]));
  }
  function allocate(book, quotes) {
    const targets = weights(book);
    if (Object.keys(targets).some(s => !positive(quotes[s]))) return null;
    let cash = book.capital;
    const rows = Object.entries(targets).map(([symbol, target]) => {
      const close = quotes[symbol];
      const units = afford(symbol, close, book.capital * target, book.costs);
      const expense = units ? -tradeCosts('buy', symbol, close, units, book.costs).cash : 0;
      cash = money(cash - expense);
      return {symbol, units, lots: Math.floor(units/1000), odd: units % 1000, target, value: units * close, expense};
    });
    const net = cash + rows.reduce((sum, row) => sum + row.value, 0);
    return {cash, net, rows: rows.map(row => ({...row, actual: row.value/net, deviation: row.value/net-row.target}))};
  }
  function eventsAt(events, symbols, day) {
    return events.filter(e => e.day === day && symbols.includes(e.symbol));
  }
  function sample(dates, data, symbols, events) {
    const common = [];
    let skipped = 0;
    for (const day of dates) {
      if (symbols.every(s => positive(data[s]?.[day]?.close))) common.push(day);
      else skipped++;
    }
    // A known action on a skipped date cannot be applied to a common timeline.
    const present = new Set(common);
    const first = common[0], last = common.at(-1);
    if (events.some(e => symbols.includes(e.symbol) && e.day > first && e.day <= last && !present.has(e.day))) {
      throw Error('共同日期缺少已知公司行動日，無法對齊');
    }
    const returns = Object.fromEntries(symbols.map(s => [s, []]));
    for (let i = 1; i < common.length; i++) {
      const a = common[i-1], b = common[i];
      for (const symbol of symbols) {
        const splits = eventsAt(events, [symbol], b);
        if (splits.some(e => !positive(e.ratio))) throw Error('缺少公司行動比例');
        const change = data[symbol][b].close * splits.reduce((n, e) => n * e.ratio, 1) / data[symbol][a].close - 1;
        if (!splits.length && Math.abs(Math.log1p(change)) >= Math.log(1.3)) throw Error('發現未核對的價格跳躍，暫停計算');
        returns[symbol].push(change);
      }
    }
    return {days: common, returns, skipped};
  }
  function curveStats(points) {
    if (points.length < 2 || !points.every(p => positive(p.value))) return null;
    let peak = points[0].value;
    const track = points.map(point => {
      peak = Math.max(peak, point.value);
      return {...point, drawdown: point.value / peak - 1};
    });
    const changes = track.slice(1).map((point,i) => point.value / track[i].value - 1);
    const daily = changes.length > 1 ? Math.sqrt(covariance(changes, changes)) : null;
    return {
      return: track.at(-1).value / track[0].value - 1,
      volatility: daily === null ? null : daily * Math.sqrt(252),
      sharpe: daily ? average(changes) / daily * Math.sqrt(252) : null,
      drawdown: Math.min(...track.map(p => p.drawdown)), track
    };
  }
  function risk(returns, w) {
    const names = Object.keys(w);
    if (!names.length || returns[names[0]]?.length < 2 || !returns[names[0]]) return null;
    const matrix = names.map(a => names.map(b => covariance(returns[a], returns[b])));
    const marginal = matrix.map(row => row.reduce((sum,n,j) => sum + n * w[names[j]], 0));
    const variance = marginal.reduce((sum,n,i) => sum + n * w[names[i]], 0);
    const correlation = matrix.map((row,i) => row.map((n,j) =>
      matrix[i][i] > 0 && matrix[j][j] > 0 ? Math.max(-1,Math.min(1,n/Math.sqrt(matrix[i][i]*matrix[j][j]))) : null));
    return {names, correlation, contribution: marginal.map((n,i) => variance > 0 ? n*w[names[i]]/variance : null),
      volatility: Math.sqrt(Math.max(0,variance)*252)};
  }
  function knownSplit(positions, event) {
    const held = positions[event.symbol] ?? 0;
    if (!held) return;
    const count = held * event.ratio;
    if (!Number.isSafeInteger(count)) throw Error('公司行動有不足一股的處理，缺少現金補償資料');
    positions[event.symbol] = count;
  }
  function backtest(days, data, events, targets, book, calendar, markets) {
    const instruments = Object.keys(targets);
    const positions = Object.fromEntries(instruments.map(s => [s,0]));
    let cash = book.capital, skipped = 0, queue = [], bucket = '';
    const trades = [], values = [];
    const venues = markets ?? [...new Set([...instruments,BASE].map(marketOf))];
    for (const day of days) {
      const mark = symbol => data[symbol][day].close;
      const splits = eventsAt(events, instruments, day);
      for (const event of splits) knownSplit(positions, event);
      // Orders contain only prior closing information. Known split cancels the prior lot instruction.
      for (const order of queue) {
        const {symbol, side, units, signal, limit} = order;
        if(order.session?.day!==day||!order.session.shared){skipped++;continue;}
        const bar = data[symbol][day];
        const volumeLimit = Math.floor((bar.volume ?? 0) * book.costs.participation / 100);
        let qty = Math.min(units, volumeLimit);
        if (splits.some(e => e.symbol === symbol) || qty < 1) { skipped++; continue; }
        if (side === 'buy') qty = afford(symbol, bar.close, cash, book.costs, qty);
        else qty = Math.min(qty, positions[symbol]);
        if (!qty) { skipped++; continue; }
        const fill = tradeCosts(side, symbol, bar.close, qty, book.costs);
        if ((side === 'buy' && fill.price > limit) || (side === 'sell' && fill.price < limit) || cash + fill.cash < 0) { skipped++; continue; }
        cash = money(cash + fill.cash);
        positions[symbol] += (side === 'buy' ? qty : -qty);
        trades.push({day, symbol, side, quantity: qty, signal, ...fill});
        if (qty < units) skipped++;
      }
      const net = cash + instruments.reduce((sum,s) => sum + positions[s] * mark(s),0);
      values.push({day, value:net});
      const period = book.rebalance === 'hold' ? 'once' : book.rebalance === 'monthly' ? day.slice(0,7) :
        day.slice(0,4)+'-Q'+Math.ceil(Number(day.slice(5,7))/3);
      queue = [];
      if (period !== bucket && session(day,venues,calendar)?.all) {
        bucket = period;
        const session = nextSession(day,venues,calendar);
        const plans = instruments.map(symbol => {
          const close = mark(symbol);
          const target = afford(symbol, close, net * targets[symbol], book.costs);
          const delta = target - positions[symbol];
          return {symbol, side:delta < 0 ? 'sell' : 'buy', units:Math.abs(delta), signal:day, session,
            limit:close * (delta < 0 ? .9 : 1.1)};
        });
        queue = plans.filter(p => p.units && p.side === 'sell').concat(plans.filter(p => p.units && p.side === 'buy'));
      }
    }
    return {stats: curveStats(values), trades, skipped, pending:queue.length};
  }
  function stress(w, shocks) {
    return Object.entries(w).reduce((sum,[s,n]) => sum + n * (shocks[s] ?? 0),0);
  }
  globalThis.PortfolioEngine = {BASE, startCosts, finite, positive, money, code, validDay, validCosts, tradeCosts,
    afford, weights, allocate, sample, curveStats, risk, backtest, stress, knownSplit, marketOf, session, nextSession};
})();
