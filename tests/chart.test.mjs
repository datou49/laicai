/**
 * chart.js 纯函数测试（不依赖 DOM）
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calcPriceRange,
  formatChartPrice,
  extractLineValues,
  candleDirection,
} from '../js/ui/chart.js';

test('calcPriceRange 计算最高/最低并留白', () => {
  const bars = [
    { h: 10, l: 8 },
    { h: 12, l: 9 },
    { h: 11, l: 10.5 },
  ];
  const r = calcPriceRange(bars, 0.1);
  assert.ok(r);
  assert.equal(r.high, 12);
  assert.equal(r.low, 8);
  assert.ok(r.min < 8);
  assert.ok(r.max > 12);
});

test('calcPriceRange 处理空数据与单点', () => {
  assert.equal(calcPriceRange([]), null);
  assert.equal(calcPriceRange(null), null);
  const r = calcPriceRange([{ h: 5, l: 5 }], 0);
  assert.ok(r);
  assert.ok(r.max > r.min);
});

test('calcPriceRange 忽略非法数据', () => {
  const r = calcPriceRange([
    { h: 'x', l: undefined },
    { h: 2, l: 1 },
  ]);
  assert.equal(r.high, 2);
  assert.equal(r.low, 1);
});

test('formatChartPrice 按数量级选择小数位', () => {
  assert.equal(formatChartPrice(3.2), '3.20');
  assert.equal(formatChartPrice(1539.8), '1540');
  assert.equal(formatChartPrice(0.1234), '0.123');
  assert.equal(formatChartPrice(NaN), '--');
});

test('extractLineValues 支持数字与对象', () => {
  const vals = extractLineValues([1, 2.5, { x: '2024-01-01', y: 3 }, { y: NaN }, null]);
  assert.deepEqual(vals, [
    { x: '', y: 1 },
    { x: '', y: 2.5 },
    { x: '2024-01-01', y: 3 },
  ]);
  assert.deepEqual(extractLineValues(null), []);
});

test('candleDirection 优先比较昨收', () => {
  assert.equal(candleDirection({ o: 10, c: 10.5, pc: 10 }), 'up');
  assert.equal(candleDirection({ o: 10, c: 9.8, pc: 10 }), 'down');
  assert.equal(candleDirection({ o: 10, c: 10.6, pc: 10.6 }), 'up');
  assert.equal(candleDirection({ o: 10, c: 9.9, pc: 10.6 }), 'down');
  assert.equal(candleDirection({ o: 10, c: 10, pc: 10 }), 'flat');
});
