const test = require('node:test');
const assert = require('node:assert/strict');
const report = require('../data/research/model.json');
require('../commentary.js');
const {historical, metric} = globalThis.MoyCommentary;

test('historical explanations agree with every published horizon', () => {
  for (const horizon of report.reports) {
    const {n, downsideFrequency} = horizon.historicalScenarios;
    const {copy, proportion} = historical(horizon);
    const count = Math.round(n * downsideFrequency);
    assert.ok(copy[0].includes(`${n} 次歷史持有 ${horizon.horizon} 個交易日`));
    assert.ok(copy[0].includes(`${count} 次下跌`));
    assert.equal(proportion, downsideFrequency);
    assert.match(copy[3], /不能把歷史下跌比例視為未來下跌機率/);
  }
});

test('dynamic, absent and invalid values have distinct outcomes', () => {
  const different = {horizon: 7, historicalScenarios: {n: 9, downsideFrequency: 2 / 9, quantiles: [-.1, -.04, .01, .08]}};
  assert.match(historical(different, true).copy[0], /9 次.*7 個交易日.*2 次下跌/);
  assert.match(historical(different, true).copy[1], /超過 30 天/);
  assert.match(historical({horizon: 7}).copy[0], /沒有足夠/);
  assert.equal(historical({horizon: 7, historicalScenarios: {n: 0, downsideFrequency: 0}}).proportion, undefined);
  const partial = {horizon: 2, historicalScenarios: {n: 12, downsideFrequency: .3, quantiles: null}};
  assert.doesNotMatch(historical(partial).copy[0], /其中/);
  assert.match(historical(partial).copy[2], /分位數資料不足/);
  const noLosses = {horizon: 2, historicalScenarios: {n: 12, downsideFrequency: 0}};
  assert.match(historical(noLosses).copy[0], /0 次下跌/);
});

test('zero is data, missing is blank, ETF financial scales may be inapplicable', () => {
  assert.match(metric('營收年增率', '0.00%')[1], /0\.00%/);
  assert.match(metric('本益比', '—')[3], /不能把空白當作零/);
  assert.match(metric('每股盈餘', '—', {inapplicable: true})[0], /不適用/);
  assert.match(metric('外資買賣超', '2026-01-01 · -10 股', {stale: true})[1], /資料較舊/);
  assert.match(metric('5 日移動平均線（MA）', '123.5')[0], /收盤價/);
});
