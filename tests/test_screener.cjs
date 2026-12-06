const test = require('node:test');
const assert = require('node:assert/strict');
require('../screener-factors.js');
const factors = globalThis.ScreenerFactors;
const rows = [1, 2, 2, 4, 5].map((v, i) => ({
  market: 'TWSE', code: String(i), industry: '測試', kind: 'stock',
  metrics: {pe: [v, '2026-12-04', null, [], 'valid'], pb: [v, '2026-12-04', null, [], 'valid'],
    growth: [i, '2026-12-05', '2026-10', [], 'valid'], margin: [i, '2026-12-05', '2026-Q3', [], 'valid']}
}));
test('ranks directions, ties and same industry only', () => {
  const result = factors.grade([...rows, {...rows[0], industry:'獨立',code:'另'}]);
  assert.equal(result.get('TWSE:0').value.score, 100);
  assert.equal(result.get('TWSE:1').value.parts.pe.score, 62.5);
  assert.equal(result.get('TWSE:2').value.parts.pe.n, 5);
  assert.equal(result.get('TWSE:4').growth.score, 100);
  assert.equal(result.get('TWSE:另').value, undefined);
});
test('stale values, sparse groups, and low weighted coverage do not rank', () => {
  const data = rows.map(r => structuredClone(r));
  data[0].metrics.growth[4] = 'stale';
  const result = factors.grade(data);
  const first = result.get('TWSE:0');
  assert.equal(first.growth, undefined);
  assert.equal(factors.combine(first, {value: 20, quality: 20, momentum: 60}).score, null);
  assert.equal(factors.combine(first, {value: 50, quality: 50}).score, 50);
});

test('an unchanged static file ages out and coverage follows', () => {
  const r = structuredClone(rows[0]);
  r.metrics.growth.push('2026-12-04');
  const data = {instruments: [r], coverage: {stock: {metrics: {growth: {fresh: 1, stale: 0}}}}};
  factors.expire(data, '2026-12-04');
  assert.equal(factors.valid(r, 'growth'), 0);
  factors.expire(data, '2026-12-05');
  factors.expire(data, '2026-12-06');
  assert.equal(factors.valid(r, 'growth'), null);
  assert.deepEqual(data.coverage.stock.metrics.growth, {fresh: 0, stale: 1});
});

test('month, quarter and trading-date cohorts are never mixed', () => {
  const otherPeriods = rows.map(source => {
    const row = structuredClone(source);
    row.code = 'B' + row.code;
    row.metrics.growth[0] += 1000;
    row.metrics.growth[2] = '2026-11';
    row.metrics.margin[0] += 1000;
    row.metrics.margin[2] = '2026-Q2';
    row.metrics.pe[1] = row.metrics.pb[1] = '2026-12-03';
    return row;
  });
  const unknown = structuredClone(rows[0]);
  unknown.code = 'unknown';
  unknown.metrics.growth[2] = null;
  unknown.metrics.margin[2] = null;
  let result = factors.grade([...rows, ...otherPeriods, unknown]);
  assert.equal(result.get('TWSE:4').growth.score, 100);
  assert.equal(result.get('TWSE:4').quality.parts.margin.n, 5);
  assert.equal(result.get('TWSE:0').growth.parts.growth.period, '2026-10');
  assert.equal(result.get('TWSE:B4').quality.parts.margin.period, '2026-Q2');
  assert.equal(result.get('TWSE:B1').value.parts.pe.n, 5);
  assert.equal(result.get('TWSE:unknown').growth, undefined);
  result = factors.grade([...rows.slice(0, 4), ...otherPeriods]);
  assert.equal(result.get('TWSE:0').growth, undefined, 'other month cannot satisfy minimum peers');
  assert.equal(result.get('TWSE:0').quality, undefined, 'other quarter cannot satisfy minimum peers');
});

test('weighted summary exposes the actual components and missing enabled factors', () => {
  const score = factors.combine(factors.grade(rows).get('TWSE:0'), {value: 30, quality: 50, momentum: 20});
  assert.deepEqual(score.used, [{key:'value', weight:30, parts:['pe','pb']}, {key:'quality', weight:50, parts:['margin']}]);
  assert.deepEqual(score.lacking, ['momentum']);
  assert.equal(score.available, 80);
  assert.equal(score.score, 37.5);
});

test('unadjusted rolling reports do not join the legacy adjusted cohort', () => {
  const records = rows.map((original, i) => {
    const row = structuredClone(original);
    row.metrics.momentum = [i, '2026-12-04', null, [], 'valid', '2026-12-12',
      i === 0 ? 'legacy-verified-splits' : 'raw-close-unadjusted', '2026-11-06'];
    return row;
  });
  const grouped = factors.grade(records);
  assert.equal(grouped.get('TWSE:0').momentum, undefined);
  assert.equal(grouped.get('TWSE:4').momentum, undefined);
  records[0].metrics.momentum[6] = 'raw-close-unadjusted';
  assert.equal(factors.grade(records).get('TWSE:4').momentum.score, 100);
});
