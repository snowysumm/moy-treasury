const test = require('node:test');
const assert = require('node:assert/strict');
require('../screener-factors.js');
const factors = globalThis.ScreenerFactors;
const rows = [1, 2, 2, 4, 5].map((v, i) => ({
  market: 'TWSE', code: String(i), industry: '測試', kind: 'stock',
  metrics: {pe: [v, null, null, [], 'valid'], pb: [v, null, null, [], 'valid'],
    growth: [i, null, null, [], 'valid'], margin: [i, null, null, [], 'valid']}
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
