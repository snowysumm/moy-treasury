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
          const pool = members.map(row => [id(row), valid(row, name)]).filter(([, score]) => score !== null)
            .sort((a, b) => direction * (a[1] - b[1]));
          if (pool.length < 5) continue;
          for (let first = 0; first < pool.length;) {
            let past = first + 1;
            while (past < pool.length && pool[past][1] === pool[first][1]) past++;
            const score = 100 * (first + (past - first - 1) / 2) / (pool.length - 1);
            for (const [key] of pool.slice(first, past)) {
              if (!scores.has(key)) scores.set(key, {});
              scores.get(key)[name] = {score, n: pool.length};
            }
            first = past;
          }
        }
        for (const [key, parts] of scores) {
          const values = Object.values(parts);
          if (values.length >= rule.minimum) {
            results.get(key)[factor] = {score: values.reduce((sum, part) => sum + part.score, 0)/values.length, parts};
          }
        }
      }
    }
    return results;
  }

  function combine(factors, weights) {
    let total = 0, available = 0, sum = 0, n = 0;
    const lacking = [];
    for (const key of Object.keys(groups)) {
      const weight = Number(weights[key]);
      if (!Number.isFinite(weight) || weight <= 0) continue;
      total += weight;
      if (Number.isFinite(factors?.[key]?.score)) {
        available += weight;
        sum += weight * factors[key].score;
        n++;
      } else lacking.push(key);
    }
    const coverage = total ? available / total : 0;
    return {score: n >= 2 && coverage >= .6 ? sum / available : null, coverage, lacking};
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
