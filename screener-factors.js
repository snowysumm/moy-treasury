'use strict';
(() => {
  const groups = {
    value: {label: '價值', metrics: {pe: -1, pb: -1, yield: 1}, minimum: 2},
    growth: {label: '成長', metrics: {growth: 1}, minimum: 1},
    quality: {label: '獲利品質代理', metrics: {margin: 1, roe: 1}, minimum: 1},
    momentum: {label: '動能', metrics: {momentum: 1}, minimum: 1},
    risk: {label: '低風險代理', metrics: {debt: -1, volatility: -1}, minimum: 1}
  };
  const valid = (record, key) => {
    const cell = record.metrics[key];
    return cell?.[4] === 'valid' && Number.isFinite(cell[0]) &&
      (!['pe', 'pb'].includes(key) || cell[0] > 0) ? cell[0] : null;
  };
  const id = row => row.market + ':' + row.code;

  const MONTHLY = new Set(['growth', 'revenue']);
  const QUARTERLY = new Set(['eps', 'margin', 'roe', 'debt']);

  function comparisonPeriod(row, metric) {
    const cell = row.metrics[metric];
    if (MONTHLY.has(metric)) return /^\d{4}-(?:0[1-9]|1[0-2])$/.test(cell?.[2] ?? '') ? cell[2] : null;
    if (QUARTERLY.has(metric)) return /^\d{4}-Q[1-4]$/.test(cell?.[2] ?? '') ? cell[2] : null;
    return /^\d{4}-\d{2}-\d{2}$/.test(cell?.[1] ?? '') ? cell[1] : null;
  }

  function grade(instruments) {
    const cohorts = new Map(), results = new Map();
    for (const row of instruments) {
      if (row.kind !== 'stock' || !row.industry || /^\d+$/.test(row.industry)) continue;
      if (!cohorts.has(row.industry)) cohorts.set(row.industry, []);
      cohorts.get(row.industry).push(row);
      results.set(id(row), {});
    }
    for (const members of cohorts.values()) {
      for (const [factor, rule] of Object.entries(groups)) {
        const scores = new Map();
        for (const [name, direction] of Object.entries(rule.metrics)) {
          const periods = new Map();
          for (const row of members) {
            const value = valid(row, name), period = comparisonPeriod(row, name);
            if (value === null || !period) continue;
            const basis = ['momentum', 'volatility'].includes(name) ? row.metrics[name][6] ?? 'legacy' : '';
            const start = ['momentum', 'volatility'].includes(name) ? row.metrics[name][7] ?? '' : '';
            const group = JSON.stringify([period, basis, start]);
            if (!periods.has(group)) periods.set(group, {period, pool: []});
            periods.get(group).pool.push([id(row), value]);
          }
          for (const {period, pool} of periods.values()) {
            if (pool.length < 5) continue;
            pool.sort((a, b) => direction * (a[1] - b[1]));
            for (let first = 0; first < pool.length;) {
              let past = first + 1;
              while (past < pool.length && pool[past][1] === pool[first][1]) past++;
              const score = 100 * (first + (past - first - 1) / 2) / (pool.length - 1);
              for (const [key] of pool.slice(first, past)) {
                if (!scores.has(key)) scores.set(key, {});
                scores.get(key)[name] = {score, n: pool.length, period};
              }
              first = past;
            }
          }
        }
        for (const [key, parts] of scores) {
          const values = Object.values(parts);
          if (values.length >= rule.minimum) {
            results.get(key)[factor] = {score: values.reduce((sum, part) => sum + part.score, 0) / values.length, parts};
          }
        }
      }
    }
    return results;
  }

  function combine(factors, weights) {
    let total = 0, available = 0, sum = 0, n = 0;
    const lacking = [], used = [];
    for (const key of Object.keys(groups)) {
      const weight = Number(weights[key]);
      if (!Number.isFinite(weight) || weight <= 0) continue;
      total += weight;
      if (Number.isFinite(factors?.[key]?.score)) {
        available += weight;
        sum += weight * factors[key].score;
        n++;
        used.push({key, weight, parts: Object.keys(factors[key].parts ?? {})});
      } else lacking.push(key);
    }
    const coverage = total ? available / total : 0;
    return {score: n >= 2 && coverage >= .6 ? sum / available : null, coverage, lacking, used, available};
  }
  function expire(data, today) {
    for (const instrument of data.instruments) {
      for (const [metric, cell] of Object.entries(instrument.metrics)) {
        if (cell[4] === 'valid' && cell[5] && cell[5] < today) {
          cell[4] = 'stale';
          const coverage = data.coverage[instrument.kind].metrics[metric];
          coverage.fresh--;
          coverage.stale++;
        }
      }
    }
  }
  globalThis.ScreenerFactors = {grade, combine, groups, valid, id, expire};
})();
