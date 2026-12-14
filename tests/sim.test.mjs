import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cancelOrder,
  createAccountState,
  getPortfolio,
  isMarketOpen,
  marketNowContext,
  nextTradingDay,
  placeOrder,
  processPendingOrders,
  redeemFund,
  rollover,
  settleFundOrders,
  subscribeFund,
} from '../js/sim/engine.js';
import {
  findAsset,
  getReplayBars,
  getReplayDates,
  getReplayEvents,
  getReplayQuote,
  loadReplayDataset,
} from '../js/sim/replay.js';
import { addDays, round2 } from '../js/core/util.js';

/* ------------------------------ fixtures ------------------------------ */

const STOCK = { market: 'CN', secid: '0.000001', code: '000001', name: '平安银行', type: 'stock', board: 'main' };
const ETF = { market: 'CN', secid: '1.510300', code: '510300', name: '沪深300ETF', type: 'etf', board: 'main', t0: false };
const ETF_T0 = { market: 'CN', secid: '1.518880', code: '518880', name: '黄金ETF', type: 'etf', board: 'main', t0: true };
const US = { market: 'US', secid: '105.AAPL', code: 'AAPL', name: '苹果', type: 'stock' };

const ctx = (over = {}) => ({
  date: '2024-01-02',
  time: '10:00',
  inSession: true,
  quote: { price: 10, prevClose: 10 },
  ...over,
});

const fundCtx = (over = {}) => ({
  today: '2024-01-02',
  time: '14:00',
  nav: 1.25,
  navDate: '2024-01-02',
  ...over,
});

function deepFreeze(obj) {
  if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const v of Object.values(obj)) deepFreeze(v);
  }
  return obj;
}

function fundStateWithLot(buyDate, { code = 'F001', shares = 100, nav = 2, shareClass = 'C' } = {}) {
  const state = createAccountState();
  state.accounts.CNY.cash = 0;
  state.fundHoldings[code] = { code, name: '测试基金', shareClass, lots: [{ shares, nav, buyDate }] };
  return state;
}

const REPLAY_FIXTURE = {
  id: 'fixture',
  title: '测试数据集',
  market: 'CN',
  currency: 'CNY',
  assets: [
    { key: 'sh510300', market: 'CN', secid: '1.510300', code: '510300', name: '沪深300ETF', type: 'etf', board: 'main', currency: 'CNY', t0: false },
    { key: 'sh600519', market: 'CN', secid: '1.600519', code: '600519', name: '贵州茅台', type: 'stock', board: 'main', currency: 'CNY' },
    { key: 'sh000001', market: 'CN', secid: '1.000001', code: '000001', name: '上证指数', type: 'index', board: 'main', currency: 'CNY' },
  ],
  bars: {
    sh510300: [
      { d: '2024-09-02', o: 3.3, h: 3.35, l: 3.28, c: 3.32, v: 100, pc: 3.28 },
      { d: '2024-09-03', o: 3.32, h: 3.4, l: 3.3, c: 3.38, v: 120, pc: 3.32 },
    ],
    sh600519: [
      { d: '2024-09-02', o: 1400, h: 1420, l: 1390, c: 1410, v: 10, pc: 1395 },
      { d: '2024-09-03', o: 1410, h: 1430, l: 1400, c: 1425, v: 12, pc: 1410 },
    ],
    sh000001: [
      { d: '2024-09-02', o: 2800, h: 2820, l: 2790, c: 2810, v: 1000, pc: 2795 },
      { d: '2024-09-03', o: 2810, h: 2830, l: 2800, c: 2825, v: 1100, pc: 2810 },
    ],
  },
  events: [
    { date: '2024-09-03', title: '事件B', text: 'B' },
    { date: '2024-09-02', title: '事件A', text: 'A' },
  ],
};

/* ------------------------------ 账户 ------------------------------ */

test('createAccountState 初始化双币种账户与空记录', () => {
  const s = createAccountState();
  assert.equal(s.version, 1);
  assert.equal(s.accounts.CNY.cash, 100000);
  assert.equal(s.accounts.USD.cash, 10000);
  assert.deepEqual(s.accounts.CNY.positions, {});
  assert.deepEqual(s.fundHoldings, {});
  assert.deepEqual(s.fundOrders, []);
  assert.deepEqual(s.orders, []);
  assert.deepEqual(s.trades, []);
  assert.equal(s.realizedPnl, 0);

  const custom = createAccountState({ initialCash: { CNY: 5000 } });
  assert.equal(custom.accounts.CNY.cash, 5000);
  assert.equal(custom.accounts.USD.cash, 10000);
});

/* ------------------------------ A 股买卖 ------------------------------ */

test('A 股买入费用精确计算：佣金、过户费、成本价、T+1', () => {
  const r = placeOrder(createAccountState(), { ...STOCK, side: 'buy', orderType: 'market', qty: 1000 }, ctx());
  assert.equal(r.result.ok, true);
  assert.equal(r.result.status, 'filled');
  const { state, result } = r;
  const pos = state.accounts.CNY.positions['000001'];
  assert.equal(pos.qty, 1000);
  assert.equal(pos.availableQty, 0);
  assert.equal(pos.lastBuyDate, '2024-01-02');
  assert.equal(pos.avgCost, 10.0051);
  assert.equal(result.order.fillPrice, 10);
  assert.equal(result.order.amount, 10000);
  assert.deepEqual(result.order.fees, { commission: 5, stampDuty: 0, transferFee: 0.1, total: 5.1 });
  assert.equal(state.accounts.CNY.cash, 89994.9);
  assert.equal(state.trades.length, 1);
  assert.equal(state.trades[0].realizedPnl, 0);
  const notes = result.ruleNotes.join('\n');
  for (const kw of ['100 股', 'T+1', '佣金', '过户费', '持仓成本']) {
    assert.ok(notes.includes(kw), `ruleNotes 缺少 ${kw}`);
  }
});

test('最低佣金 5 元生效（小额成交）', () => {
  const r = placeOrder(createAccountState(), { ...STOCK, side: 'buy', orderType: 'market', qty: 100 }, ctx());
  assert.deepEqual(r.result.order.fees, { commission: 5, stampDuty: 0, transferFee: 0.01, total: 5.01 });
  assert.equal(r.state.accounts.CNY.cash, 98994.99);
  assert.equal(r.state.accounts.CNY.positions['000001'].avgCost, 10.0501);
  assert.ok(r.result.ruleNotes.some((n) => n.includes('最低佣金')));
});

test('佣金按成交额计算（超过最低佣金）', () => {
  const cfg = { initialCash: { CNY: 200000, USD: 10000 } };
  const r = placeOrder(
    createAccountState(cfg),
    { ...STOCK, side: 'buy', orderType: 'market', qty: 1000 },
    ctx({ quote: { price: 100, prevClose: 100 } }),
    cfg,
  );
  assert.equal(r.result.status, 'filled');
  assert.deepEqual(r.result.order.fees, { commission: 25, stampDuty: 0, transferFee: 1, total: 26 });
  assert.equal(r.state.accounts.CNY.cash, 99974);
  assert.equal(r.state.accounts.CNY.positions['000001'].avgCost, 100.026);
});

test('A 股卖出费用与已实现盈亏精确计算', () => {
  let state = createAccountState();
  let r = placeOrder(state, { ...STOCK, side: 'buy', orderType: 'market', qty: 1000 }, ctx());
  state = rollover(r.state, 'CN', '2024-01-03');
  r = placeOrder(
    state,
    { ...STOCK, side: 'sell', orderType: 'market', qty: 1000 },
    ctx({ date: '2024-01-03', quote: { price: 11, prevClose: 10 } }),
  );
  assert.equal(r.result.status, 'filled');
  assert.deepEqual(r.result.order.fees, { commission: 5, stampDuty: 5.5, transferFee: 0.11, total: 10.61 });
  assert.equal(r.state.accounts.CNY.cash, 100984.29);
  assert.equal(r.state.realizedPnl, 984.29);
  assert.equal(r.state.trades.length, 2);
  assert.equal(r.state.trades[1].realizedPnl, 984.29);
  assert.equal(r.state.accounts.CNY.positions['000001'], undefined);
  assert.ok(r.result.ruleNotes.some((n) => n.includes('印花税')));
  assert.ok(r.result.ruleNotes.some((n) => n.includes('已实现盈亏')));
});

test('T+1：当日买入当日卖出被拒，可用数量不足', () => {
  const buy = placeOrder(createAccountState(), { ...STOCK, side: 'buy', orderType: 'market', qty: 1000 }, ctx());
  const sell = placeOrder(
    buy.state,
    { ...STOCK, side: 'sell', orderType: 'market', qty: 100 },
    ctx(),
  );
  assert.equal(sell.result.ok, false);
  assert.equal(sell.result.status, 'rejected');
  assert.ok(sell.result.message.includes('T+1'));
  assert.equal(sell.state.accounts.CNY.cash, 89994.9);
  assert.equal(sell.state.trades.length, 1);
  assert.equal(sell.state.orders.at(-1).status, 'rejected');
  assert.equal(buy.state.orders.length, 1, '原始 state 未被修改');
});

test('rollover 次日解冻；部分卖出后可用数量同步减少', () => {
  const buy = placeOrder(createAccountState(), { ...STOCK, side: 'buy', orderType: 'market', qty: 1000 }, ctx());
  const rolled = rollover(buy.state, 'CN', '2024-01-03');
  const pos = rolled.accounts.CNY.positions['000001'];
  assert.equal(pos.availableQty, 1000);
  assert.equal(pos.lastBuyDate, '2024-01-03');

  const sell = placeOrder(
    rolled,
    { ...STOCK, side: 'sell', orderType: 'market', qty: 400 },
    ctx({ date: '2024-01-03', quote: { price: 11, prevClose: 10 } }),
  );
  assert.equal(sell.result.status, 'filled');
  const after = sell.state.accounts.CNY.positions['000001'];
  assert.equal(after.qty, 600);
  assert.equal(after.availableQty, 600);
  assert.equal(after.avgCost, 10.0051);
  assert.equal(sell.result.trade.realizedPnl, 390.72);
  assert.equal(sell.state.accounts.CNY.cash, 94387.66);
});

/* ------------------------------ ETF / 美股 ------------------------------ */

test('ETF T+0：当日买入可当日卖出，免印花税与过户费', () => {
  let r = placeOrder(
    createAccountState(),
    { ...ETF_T0, side: 'buy', orderType: 'market', qty: 1000 },
    ctx({ quote: { price: 4, prevClose: 4 } }),
  );
  assert.equal(r.result.status, 'filled');
  assert.deepEqual(r.result.order.fees, { commission: 5, stampDuty: 0, transferFee: 0, total: 5 });
  assert.equal(r.state.accounts.CNY.positions['518880'].availableQty, 1000);
  assert.equal(r.state.accounts.CNY.cash, 95995);

  const sell = placeOrder(
    r.state,
    { ...ETF_T0, side: 'sell', orderType: 'market', qty: 1000 },
    ctx({ quote: { price: 4.2, prevClose: 4.2 } }),
  );
  assert.equal(sell.result.status, 'filled');
  assert.deepEqual(sell.result.order.fees, { commission: 5, stampDuty: 0, transferFee: 0, total: 5 });
  assert.equal(sell.result.trade.realizedPnl, 190);
  assert.equal(sell.state.accounts.CNY.cash, 100190);
  assert.ok(sell.result.ruleNotes.some((n) => n.includes('T+0')));
  assert.ok(sell.result.ruleNotes.some((n) => n.includes('免印花税')));
});

test('ETF 非 T+0 仍执行 T+1，次日可卖', () => {
  const buy = placeOrder(
    createAccountState(),
    { ...ETF, side: 'buy', orderType: 'market', qty: 1000 },
    ctx({ quote: { price: 4, prevClose: 4 } }),
  );
  const blocked = placeOrder(buy.state, { ...ETF, side: 'sell', orderType: 'market', qty: 1000 }, ctx());
  assert.equal(blocked.result.status, 'rejected');
  assert.ok(blocked.result.message.includes('T+1'));

  const rolled = rollover(buy.state, 'CN', '2024-01-03');
  const sell = placeOrder(
    rolled,
    { ...ETF, side: 'sell', orderType: 'market', qty: 1000 },
    ctx({ date: '2024-01-03', quote: { price: 4.2, prevClose: 4.2 } }),
  );
  assert.equal(sell.result.status, 'filled');
  assert.deepEqual(sell.result.order.fees, { commission: 5, stampDuty: 0, transferFee: 0, total: 5 });
  assert.equal(sell.result.trade.realizedPnl, 190);
});

test('美股：1 股起买、免佣金、无涨跌停、T+1 简化', () => {
  let r = placeOrder(
    createAccountState(),
    { ...US, side: 'buy', orderType: 'market', qty: 5 },
    ctx({ quote: { price: 200, prevClose: 198 } }),
  );
  assert.equal(r.result.status, 'filled');
  assert.deepEqual(r.result.order.fees, { commission: 0, stampDuty: 0, transferFee: 0, total: 0 });
  assert.equal(r.state.accounts.USD.cash, 9000);
  assert.equal(r.state.accounts.USD.positions.AAPL.avgCost, 200);
  assert.equal(r.state.accounts.USD.positions.AAPL.availableQty, 0);
  const notes = r.result.ruleNotes.join('\n');
  assert.ok(notes.includes('1 股起买'));
  assert.ok(notes.includes('无涨跌停'));
  assert.ok(notes.includes('免佣金'));

  const blocked = placeOrder(r.state, { ...US, side: 'sell', orderType: 'market', qty: 5 }, ctx());
  assert.equal(blocked.result.status, 'rejected');
  assert.ok(blocked.result.message.includes('T+1'));

  const rolled = rollover(r.state, 'US', '2024-01-03');
  const sell = placeOrder(
    rolled,
    { ...US, side: 'sell', orderType: 'market', qty: 5 },
    ctx({ date: '2024-01-03', quote: { price: 210, prevClose: 200 } }),
  );
  assert.equal(sell.result.status, 'filled');
  assert.equal(sell.result.trade.realizedPnl, 50);
  assert.equal(sell.state.accounts.USD.cash, 10050);
  assert.equal(sell.state.realizedPnl, 50);
  assert.equal(sell.state.accounts.CNY.cash, 100000);
});

test('美股数量必须为正整数', () => {
  const fractional = placeOrder(
    createAccountState(),
    { ...US, side: 'buy', orderType: 'market', qty: 0.5 },
    ctx({ quote: { price: 200, prevClose: 200 } }),
  );
  assert.equal(fractional.result.status, 'rejected');
  const one = placeOrder(
    createAccountState(),
    { ...US, side: 'buy', orderType: 'market', qty: 1 },
    ctx({ quote: { price: 200, prevClose: 200 } }),
  );
  assert.equal(one.result.status, 'filled');
});

/* ------------------------------ 涨跌停 ------------------------------ */

test('主板涨跌停：市价涨停拒买、跌停拒卖，限价越界拒单', () => {
  const base = createAccountState();
  let r = placeOrder(
    base,
    { ...STOCK, side: 'buy', orderType: 'market', qty: 100 },
    ctx({ quote: { price: 11, prevClose: 10 } }),
  );
  assert.equal(r.result.status, 'rejected');
  assert.ok(r.result.message.includes('涨停无法买入'));

  r = placeOrder(
    base,
    { ...STOCK, side: 'buy', orderType: 'market', qty: 100 },
    ctx({ quote: { price: 10.99, prevClose: 10 } }),
  );
  assert.equal(r.result.status, 'filled');

  r = placeOrder(
    base,
    { ...STOCK, side: 'buy', orderType: 'limit', qty: 100, limitPrice: 11.01 },
    ctx({ quote: { price: 10.5, prevClose: 10 } }),
  );
  assert.equal(r.result.status, 'rejected');
  assert.ok(r.result.message.includes('涨跌停'));

  r = placeOrder(
    base,
    { ...STOCK, side: 'buy', orderType: 'limit', qty: 100, limitPrice: 8.99 },
    ctx({ quote: { price: 10.5, prevClose: 10 } }),
  );
  assert.equal(r.result.status, 'rejected');

  r = placeOrder(
    base,
    { ...STOCK, side: 'buy', orderType: 'limit', qty: 100, limitPrice: 11 },
    ctx({ quote: { price: 10.5, prevClose: 10 } }),
  );
  assert.equal(r.result.status, 'filled', '涨停价本身允许委托');
  assert.equal(r.result.order.fillPrice, 10.5);

  const bought = placeOrder(base, { ...STOCK, side: 'buy', orderType: 'market', qty: 1000 }, ctx());
  const rolled = rollover(bought.state, 'CN', '2024-01-03');
  const sell = placeOrder(
    rolled,
    { ...STOCK, side: 'sell', orderType: 'market', qty: 100 },
    ctx({ date: '2024-01-03', quote: { price: 9, prevClose: 10 } }),
  );
  assert.equal(sell.result.status, 'rejected');
  assert.ok(sell.result.message.includes('跌停无法卖出'));

  const sellLimit = placeOrder(
    rolled,
    { ...STOCK, side: 'sell', orderType: 'limit', qty: 100, limitPrice: 11.01 },
    ctx({ date: '2024-01-03', quote: { price: 10.5, prevClose: 10 } }),
  );
  assert.equal(sellLimit.result.status, 'rejected');
});

test('创业板/科创板 ±20%、ST ±5%、北交所 ±30%', () => {
  const gem = { ...STOCK, code: '300750', secid: '0.300750', name: '宁德时代', board: 'gem' };
  let r = placeOrder(
    createAccountState(),
    { ...gem, side: 'buy', orderType: 'market', qty: 100 },
    ctx({ quote: { price: 11.5, prevClose: 10 } }),
  );
  assert.equal(r.result.status, 'filled', '创业板 11.5 未到 12 涨停');

  r = placeOrder(
    createAccountState(),
    { ...gem, side: 'buy', orderType: 'market', qty: 100 },
    ctx({ quote: { price: 12, prevClose: 10 } }),
  );
  assert.equal(r.result.status, 'rejected');

  const st = { ...STOCK, code: '600001', board: 'st' };
  r = placeOrder(
    createAccountState(),
    { ...st, side: 'buy', orderType: 'market', qty: 100 },
    ctx({ quote: { price: 10.5, prevClose: 10 } }),
  );
  assert.equal(r.result.status, 'rejected');
  r = placeOrder(
    createAccountState(),
    { ...st, side: 'buy', orderType: 'market', qty: 100 },
    ctx({ quote: { price: 10.4, prevClose: 10 } }),
  );
  assert.equal(r.result.status, 'filled');

  const bj = { ...STOCK, code: '830001', board: 'bj' };
  r = placeOrder(
    createAccountState(),
    { ...bj, side: 'buy', orderType: 'market', qty: 100 },
    ctx({ quote: { price: 12.9, prevClose: 10 } }),
  );
  assert.equal(r.result.status, 'filled', '北交所 12.9 未到 13 涨停');
  r = placeOrder(
    createAccountState(),
    { ...bj, side: 'buy', orderType: 'market', qty: 100 },
    ctx({ quote: { price: 13, prevClose: 10 } }),
  );
  assert.equal(r.result.status, 'rejected');
});

/* ------------------------------ 限价单 / 待成交 ------------------------------ */

test('限价单立即成交且获得价格改善', () => {
  const buy = placeOrder(
    createAccountState(),
    { ...STOCK, side: 'buy', orderType: 'limit', qty: 100, limitPrice: 10.5 },
    ctx({ quote: { price: 10.2, prevClose: 10.2 } }),
  );
  assert.equal(buy.result.status, 'filled');
  assert.equal(buy.result.order.fillPrice, 10.2);
  assert.ok(buy.result.ruleNotes.some((n) => n.includes('价格改善')));

  const setup = placeOrder(
    createAccountState(),
    { ...STOCK, side: 'buy', orderType: 'market', qty: 1000 },
    ctx({ quote: { price: 10, prevClose: 10 } }),
  );
  const rolled = rollover(setup.state, 'CN', '2024-01-03');
  const sell = placeOrder(
    rolled,
    { ...STOCK, side: 'sell', orderType: 'limit', qty: 100, limitPrice: 9.8 },
    ctx({ date: '2024-01-03', quote: { price: 10.2, prevClose: 10.2 } }),
  );
  assert.equal(sell.result.status, 'filled');
  assert.equal(sell.result.order.fillPrice, 10.2);
});

test('限价买入低于现价进入 pending，processPendingOrders 价格触及时成交', () => {
  const placed = placeOrder(
    createAccountState(),
    { ...STOCK, side: 'buy', orderType: 'limit', qty: 100, limitPrice: 9.5 },
    ctx({ quote: { price: 10, prevClose: 10 } }),
  );
  assert.equal(placed.result.ok, true);
  assert.equal(placed.result.status, 'pending');
  assert.equal(placed.state.orders[0].status, 'pending');
  assert.equal(placed.state.accounts.CNY.cash, 100000);
  assert.equal(placed.state.trades.length, 0);
  assert.ok(placed.result.message.includes('限价'));

  const still = processPendingOrders(placed.state, [
    { code: '000001', date: '2024-01-02', time: '11:00', inSession: true, quote: { price: 9.8, prevClose: 10 } },
  ]);
  assert.equal(still.results.length, 1);
  assert.equal(still.results[0].status, 'pending');
  assert.equal(still.state.accounts.CNY.cash, 100000);

  const filled = processPendingOrders(still.state, [
    { code: '000001', date: '2024-01-02', time: '14:00', inSession: true, quote: { price: 9.45, prevClose: 10 } },
  ]);
  assert.equal(filled.results[0].status, 'filled');
  const order = filled.state.orders[0];
  assert.equal(order.status, 'filled');
  assert.equal(order.fillPrice, 9.45);
  assert.equal(order.amount, 945);
  assert.deepEqual(order.fees, { commission: 5, stampDuty: 0, transferFee: 0.01, total: 5.01 });
  assert.equal(filled.state.accounts.CNY.cash, 99049.99);
  assert.equal(filled.state.trades.length, 1);
  assert.equal(filled.state.accounts.CNY.positions['000001'].avgCost, 9.5001);
});

test('限价卖出 pending，价格上升后成交', () => {
  const setup = placeOrder(
    createAccountState(),
    { ...STOCK, side: 'buy', orderType: 'market', qty: 1000 },
    ctx(),
  );
  const rolled = rollover(setup.state, 'CN', '2024-01-03');
  const placed = placeOrder(
    rolled,
    { ...STOCK, side: 'sell', orderType: 'limit', qty: 100, limitPrice: 11 },
    ctx({ date: '2024-01-03', quote: { price: 10.2, prevClose: 10.2 } }),
  );
  assert.equal(placed.result.status, 'pending');
  assert.equal(placed.state.accounts.CNY.cash, 89994.9);

  const notYet = processPendingOrders(placed.state, [
    { code: '000001', date: '2024-01-03', time: '11:00', inSession: true, quote: { price: 10.8, prevClose: 10.2 } },
  ]);
  assert.equal(notYet.results[0].status, 'pending');

  const filled = processPendingOrders(notYet.state, [
    { code: '000001', date: '2024-01-03', time: '14:00', inSession: true, quote: { price: 11.05, prevClose: 10.2 } },
  ]);
  assert.equal(filled.results[0].status, 'filled');
  const order = filled.state.orders.at(-1);
  assert.equal(order.fillPrice, 11.05);
  assert.deepEqual(order.fees, { commission: 5, stampDuty: 0.55, transferFee: 0.01, total: 5.56 });
  assert.equal(order.trade?.realizedPnl, undefined, '订单本身不直接带 trade');
  assert.equal(filled.results[0].trade.realizedPnl, 98.93);
  assert.equal(filled.state.accounts.CNY.cash, 91094.34);
  assert.equal(filled.state.accounts.CNY.positions['000001'].qty, 900);
  assert.equal(filled.state.accounts.CNY.positions['000001'].availableQty, 900);
});

test('非交易时段市价单转 pending，下一交易时段成交', () => {
  const placed = placeOrder(
    createAccountState(),
    { ...STOCK, side: 'buy', orderType: 'market', qty: 100 },
    ctx({ inSession: false }),
  );
  assert.equal(placed.result.status, 'pending');
  assert.ok(placed.result.message.includes('非交易时段'));
  assert.equal(placed.state.accounts.CNY.cash, 100000);
  assert.equal(placed.state.orders[0].status, 'pending');

  const still = processPendingOrders(placed.state, [
    { code: '000001', date: '2024-01-02', time: '11:00', inSession: false, quote: { price: 10, prevClose: 10 } },
  ]);
  assert.equal(still.results[0].status, 'pending');
  assert.equal(still.state.accounts.CNY.cash, 100000);

  const filled = processPendingOrders(still.state, [
    { code: '000001', date: '2024-01-03', time: '09:35', inSession: true, quote: { price: 10.5, prevClose: 10 } },
  ]);
  assert.equal(filled.results[0].status, 'filled');
  assert.equal(filled.state.orders[0].status, 'filled');
  assert.equal(filled.state.orders[0].fillPrice, 10.5);
  assert.deepEqual(filled.state.orders[0].fees, { commission: 5, stampDuty: 0, transferFee: 0.01, total: 5.01 });
  assert.equal(filled.state.accounts.CNY.cash, 98944.99);
});

test('pending 订单成交时资金不足 → rejected 且资金不变', () => {
  const poor = createAccountState({ initialCash: { CNY: 1005.01, USD: 10000 } });
  const placed = placeOrder(
    poor,
    { ...STOCK, side: 'buy', orderType: 'market', qty: 100 },
    ctx({ inSession: false }),
  );
  assert.equal(placed.result.status, 'pending');
  assert.equal(placed.state.accounts.CNY.cash, 1005.01);

  const res = processPendingOrders(placed.state, [
    { code: '000001', date: '2024-01-03', time: '09:35', inSession: true, quote: { price: 12, prevClose: 12 } },
  ]);
  assert.equal(res.results[0].status, 'rejected');
  assert.ok(res.results[0].message.includes('资金不足'));
  assert.equal(res.state.accounts.CNY.cash, 1005.01);
  assert.equal(res.state.trades.length, 0);
  assert.equal(res.state.orders[0].status, 'rejected');
});

test('processPendingOrders 会顺带解冻 T+1 持仓', () => {
  const buy = placeOrder(createAccountState(), { ...STOCK, side: 'buy', orderType: 'market', qty: 1000 }, ctx());
  const pending = placeOrder(
    buy.state,
    { ...STOCK, side: 'buy', orderType: 'limit', qty: 100, limitPrice: 9.5 },
    ctx(),
  );
  assert.equal(pending.result.status, 'pending');
  const res = processPendingOrders(pending.state, [
    { code: '000001', date: '2024-01-03', time: '10:00', inSession: true, quote: { price: 10, prevClose: 10 } },
  ]);
  assert.equal(res.results[0].status, 'pending');
  const pos = res.state.accounts.CNY.positions['000001'];
  assert.equal(pos.availableQty, 1000);
  assert.equal(pos.lastBuyDate, '2024-01-03');
});

test('行情缺失时 pending 订单保持待成交', () => {
  const placed = placeOrder(
    createAccountState(),
    { ...STOCK, side: 'buy', orderType: 'limit', qty: 100, limitPrice: 9.5 },
    ctx(),
  );
  const res = processPendingOrders(placed.state, [
    { code: '000001', date: '2024-01-02', time: '11:00', inSession: true },
  ]);
  assert.equal(res.results[0].status, 'pending');
  assert.ok(res.results[0].message.includes('行情缺失'));
});

test('cancelOrder 仅能撤销 pending 订单', () => {
  const placed = placeOrder(
    createAccountState(),
    { ...STOCK, side: 'buy', orderType: 'limit', qty: 100, limitPrice: 9.5 },
    ctx(),
  );
  const id = placed.result.order.id;
  const cancelled = cancelOrder(placed.state, id);
  assert.equal(cancelled.result.ok, true);
  assert.equal(cancelled.result.status, 'cancelled');
  assert.equal(cancelled.state.orders[0].status, 'cancelled');
  assert.equal(placed.state.orders[0].status, 'pending', '原始 state 不被修改');

  assert.equal(cancelOrder(cancelled.state, id).result.ok, false);
  assert.equal(cancelOrder(createAccountState(), 'nope').result.ok, false);

  const filled = placeOrder(createAccountState(), { ...STOCK, side: 'buy', orderType: 'market', qty: 100 }, ctx());
  assert.equal(cancelOrder(filled.state, filled.result.order.id).result.ok, false);
});

/* ------------------------------ 边界与不可变 ------------------------------ */

test('非法数量、非法价格、缺行情、未知市场均优雅拒绝', () => {
  const base = createAccountState();
  for (const qty of [0, -100, 150, 100.5]) {
    const r = placeOrder(base, { ...STOCK, side: 'buy', orderType: 'market', qty }, ctx());
    assert.equal(r.result.status, 'rejected', `qty=${qty}`);
    assert.equal(typeof r.result.message, 'string');
  }
  for (const limitPrice of [0, -1, NaN, undefined, null]) {
    const r = placeOrder(base, { ...STOCK, side: 'buy', orderType: 'limit', qty: 100, limitPrice }, ctx());
    assert.equal(r.result.status, 'rejected', `limitPrice=${limitPrice}`);
  }
  const noQuote = placeOrder(base, { ...STOCK, side: 'buy', orderType: 'market', qty: 100 }, { date: '2024-01-02', time: '10:00', inSession: true });
  assert.equal(noQuote.result.status, 'rejected');
  assert.ok(noQuote.result.message.includes('行情'));

  const badMarket = placeOrder(base, { ...STOCK, market: 'HK', side: 'buy', orderType: 'market', qty: 100 }, ctx());
  assert.equal(badMarket.result.status, 'rejected');
  assert.ok(badMarket.result.message.includes('市场'));

  const badSide = placeOrder(base, { ...STOCK, side: 'hold', orderType: 'market', qty: 100 }, ctx());
  assert.equal(badSide.result.status, 'rejected');

  const badType = placeOrder(base, { ...STOCK, type: 'bond', side: 'buy', orderType: 'market', qty: 100 }, ctx());
  assert.equal(badType.result.status, 'rejected');

  const noUsd = createAccountState();
  delete noUsd.accounts.USD;
  const noAccount = placeOrder(noUsd, { ...US, side: 'buy', orderType: 'market', qty: 1 }, ctx({ quote: { price: 200, prevClose: 200 } }));
  assert.equal(noAccount.result.status, 'rejected');
  assert.ok(noAccount.result.message.includes('USD'));
});

test('资金不足与持仓不足下单被拒', () => {
  const poor = createAccountState({ initialCash: { CNY: 500, USD: 10000 } });
  const buy = placeOrder(poor, { ...STOCK, side: 'buy', orderType: 'market', qty: 100 }, ctx());
  assert.equal(buy.result.status, 'rejected');
  assert.ok(buy.result.message.includes('资金不足'));
  assert.equal(buy.state.accounts.CNY.cash, 500);

  const sell = placeOrder(createAccountState(), { ...STOCK, side: 'sell', orderType: 'market', qty: 100 }, ctx());
  assert.equal(sell.result.status, 'rejected');
  assert.ok(sell.result.message.includes('持仓不足'));
});

test('placeOrder / processPendingOrders / rollover 不修改入参', () => {
  const state = createAccountState();
  const input = { ...STOCK, side: 'buy', orderType: 'limit', qty: 100, limitPrice: 9.5 };
  const c = ctx();
  const stateSnap = JSON.stringify(state);
  const inputSnap = JSON.stringify(input);
  const ctxSnap = JSON.stringify(c);
  deepFreeze(state);
  deepFreeze(input);
  deepFreeze(c);

  const placed = placeOrder(state, input, c);
  assert.notEqual(placed.state, state);
  assert.equal(JSON.stringify(state), stateSnap);
  assert.equal(JSON.stringify(input), inputSnap);
  assert.equal(JSON.stringify(c), ctxSnap);

  const list = [{ code: '000001', date: '2024-01-03', time: '10:00', inSession: true, quote: { price: 9.4, prevClose: 10 } }];
  const listSnap = JSON.stringify(list);
  deepFreeze(list);
  const processed = processPendingOrders(placed.state, list);
  assert.equal(JSON.stringify(list), listSnap);
  assert.equal(JSON.stringify(placed.state), JSON.stringify(placed.state));

  const buy = placeOrder(createAccountState(), { ...STOCK, side: 'buy', orderType: 'market', qty: 100 }, ctx());
  const buySnap = JSON.stringify(buy.state);
  deepFreeze(buy.state);
  const rolled = rollover(buy.state, 'CN', '2024-01-03');
  assert.equal(JSON.stringify(buy.state), buySnap);
  assert.equal(rolled.accounts.CNY.positions['000001'].availableQty, 100);
});

/* ------------------------------ 基金 ------------------------------ */

test('基金申购 A 类：申购费从金额扣除、T+1 确认、立即扣现金', () => {
  const state = createAccountState();
  const input = { code: '000001', name: '华夏成长混合', shareClass: 'A', amount: 1000 };
  const c = fundCtx();
  const snap = JSON.stringify(state);
  deepFreeze(state);
  deepFreeze(input);
  deepFreeze(c);
  const r = subscribeFund(state, input, c);
  assert.equal(r.result.ok, true);
  assert.equal(r.result.order.status, 'pending');
  assert.equal(r.result.order.fee, 1.5);
  assert.equal(r.result.order.shares, 798.8);
  assert.equal(r.result.order.tradeDate, '2024-01-02');
  assert.equal(r.result.order.confirmDate, '2024-01-03');
  assert.equal(r.result.order.navDate, '2024-01-02');
  assert.equal(r.state.accounts.CNY.cash, 99000);
  assert.equal(r.state.fundOrders.length, 1);
  assert.equal(JSON.stringify(state), snap, '原始 state 未被修改');
  const notes = r.result.ruleNotes.join('\n');
  assert.ok(notes.includes('A 类'));
  assert.ok(notes.includes('T+1'));
});

test('基金申购 C 类免申购费', () => {
  const r = subscribeFund(
    createAccountState(),
    { code: 'F001', name: '测试基金C', shareClass: 'C', amount: 1000 },
    fundCtx(),
  );
  assert.equal(r.result.ok, true);
  assert.equal(r.result.order.fee, 0);
  assert.equal(r.result.order.shares, 800);
  assert.equal(r.state.accounts.CNY.cash, 99000);
});

test('基金 15:00 截止与周末顺延规则', () => {
  const input = { code: 'F001', name: '测试基金', shareClass: 'C', amount: 100 };

  let r = subscribeFund(createAccountState(), input, fundCtx({ today: '2024-01-05', time: '15:00', nav: 1 }));
  assert.equal(r.result.order.tradeDate, '2024-01-05');
  assert.equal(r.result.order.confirmDate, '2024-01-08');

  r = subscribeFund(createAccountState(), input, fundCtx({ today: '2024-01-05', time: '15:01', nav: 1 }));
  assert.equal(r.result.order.tradeDate, '2024-01-08');
  assert.equal(r.result.order.confirmDate, '2024-01-09');

  r = subscribeFund(createAccountState(), input, fundCtx({ today: '2024-01-06', time: '10:00', nav: 1 }));
  assert.equal(r.result.order.tradeDate, '2024-01-08');
  assert.equal(r.result.order.confirmDate, '2024-01-09');
});

test('基金申购结算：确认日前不加份额，确认日加 lot 且幂等', () => {
  const sub = subscribeFund(
    createAccountState(),
    { code: '000001', name: '华夏成长混合', shareClass: 'A', amount: 1000 },
    fundCtx(),
  );
  assert.equal(sub.state.accounts.CNY.cash, 99000);

  const before = settleFundOrders(sub.state, '2024-01-02');
  assert.equal(before.fundOrders[0].status, 'pending');
  assert.deepEqual(before.fundHoldings, {});
  assert.equal(before.accounts.CNY.cash, 99000);

  const settled = settleFundOrders(before, '2024-01-03');
  assert.equal(settled.fundOrders[0].status, 'done');
  const holding = settled.fundHoldings['000001'];
  assert.equal(holding.name, '华夏成长混合');
  assert.equal(holding.shareClass, 'A');
  assert.equal(holding.lots.length, 1);
  assert.deepEqual(holding.lots[0], { shares: 798.8, nav: 1.25, buyDate: '2024-01-02' });
  assert.equal(settled.accounts.CNY.cash, 99000);

  const again = settleFundOrders(settled, '2024-01-03');
  assert.equal(again.fundHoldings['000001'].lots.length, 1);
  assert.equal(again.accounts.CNY.cash, 99000);
});

test('基金申购异常：资金不足、金额/净值/类别/代码非法', () => {
  const poor = createAccountState({ initialCash: { CNY: 500, USD: 10000 } });
  let r = subscribeFund(poor, { code: 'F001', shareClass: 'C', amount: 1000 }, fundCtx());
  assert.equal(r.result.ok, false);
  assert.ok(r.result.message.includes('资金不足'));
  assert.equal(r.state.accounts.CNY.cash, 500);
  assert.equal(r.state.fundOrders.length, 0);

  for (const amount of [0, -1, NaN, undefined]) {
    r = subscribeFund(createAccountState(), { code: 'F001', shareClass: 'C', amount }, fundCtx());
    assert.equal(r.result.ok, false, `amount=${amount}`);
  }
  r = subscribeFund(createAccountState(), { code: 'F001', shareClass: 'C', amount: 100 }, fundCtx({ nav: 0 }));
  assert.equal(r.result.ok, false);
  r = subscribeFund(createAccountState(), { code: 'F001', shareClass: 'B', amount: 100 }, fundCtx());
  assert.equal(r.result.ok, false);
  r = subscribeFund(createAccountState(), { name: '无代码', shareClass: 'C', amount: 100 }, fundCtx());
  assert.equal(r.result.ok, false);
});

test('基金赎回 FIFO、按持有天数分档收费、T+1 到账', () => {
  let state = createAccountState();
  let r = subscribeFund(
    state,
    { code: 'F001', name: '测试基金C', shareClass: 'C', amount: 1000 },
    fundCtx({ today: '2024-01-02', time: '10:00', nav: 1 }),
  );
  state = settleFundOrders(r.state, '2024-01-03');
  r = subscribeFund(
    state,
    { code: 'F001', name: '测试基金C', shareClass: 'C', amount: 600 },
    fundCtx({ today: '2024-01-10', time: '10:00', nav: 1.2 }),
  );
  state = settleFundOrders(r.state, '2024-01-11');
  assert.equal(state.accounts.CNY.cash, 98400);
  assert.equal(state.fundHoldings.F001.lots.length, 2);

  const redeemed = redeemFund(
    state,
    { code: 'F001', shares: 1200 },
    fundCtx({ today: '2024-01-16', time: '14:00', nav: 1.3 }),
  );
  assert.equal(redeemed.result.ok, true);
  const order = redeemed.result.order;
  assert.equal(order.status, 'pending');
  assert.equal(order.shares, 1200);
  assert.equal(order.fee, 13.65);
  assert.equal(order.proceeds, 1546.35);
  assert.equal(order.tradeDate, '2024-01-16');
  assert.equal(order.confirmDate, '2024-01-17');
  assert.equal(redeemed.state.accounts.CNY.cash, 98400, '确认前不到账');
  const lots = redeemed.state.fundHoldings.F001.lots;
  assert.equal(lots.length, 1);
  assert.equal(lots[0].shares, 300);
  assert.equal(lots[0].buyDate, '2024-01-10');
  const notes = redeemed.result.ruleNotes.join('\n');
  assert.ok(notes.includes('FIFO'));
  assert.ok(notes.includes('第 1 批'));
  assert.ok(notes.includes('第 2 批'));

  const before = settleFundOrders(redeemed.state, '2024-01-16');
  assert.equal(before.accounts.CNY.cash, 98400);
  assert.equal(before.fundOrders.at(-1).status, 'pending');

  const settled = settleFundOrders(before, '2024-01-17');
  assert.equal(settled.accounts.CNY.cash, 99946.35);
  assert.equal(settled.fundOrders.at(-1).status, 'done');
  assert.equal(settled.fundHoldings.F001.lots.length, 1);
  assert.equal(settled.fundHoldings.F001.lots[0].shares, 300);
});

test('基金赎回费分档边界（≤7/30/365/730 天与超过 730 天）', () => {
  const cases = [
    { days: 7, fee: 3 },
    { days: 8, fee: 1.5 },
    { days: 30, fee: 1.5 },
    { days: 31, fee: 1 },
    { days: 365, fee: 1 },
    { days: 366, fee: 0.5 },
    { days: 730, fee: 0.5 },
    { days: 731, fee: 0 },
  ];
  for (const { days, fee } of cases) {
    const buyDate = '2024-01-01';
    const today = addDays(buyDate, days);
    const state = fundStateWithLot(buyDate, { shares: 100, nav: 2 });
    const r = redeemFund(state, { code: 'F001', shares: 100 }, { today, time: '10:00', nav: 2, navDate: today });
    assert.equal(r.result.ok, true, `days=${days} ${today}`);
    assert.equal(r.result.order.fee, fee, `days=${days} 费率档`);
    assert.equal(r.result.order.proceeds, round2(200 - fee));
  }
});

test('基金赎回异常：未持有、份额不足/非法、净值缺失', () => {
  const state = fundStateWithLot('2024-01-02');
  let r = redeemFund(state, { code: 'NOPE', shares: 100 }, fundCtx());
  assert.equal(r.result.ok, false);
  assert.ok(r.result.message.includes('未持有'));

  for (const shares of [0, -10, 150]) {
    r = redeemFund(state, { code: 'F001', shares }, fundCtx());
    assert.equal(r.result.ok, false, `shares=${shares}`);
  }
  r = redeemFund(state, { code: 'F001', shares: 100 }, fundCtx({ nav: 0 }));
  assert.equal(r.result.ok, false);
  assert.equal(r.state.fundHoldings.F001.lots[0].shares, 100, '失败时份额不变');

  const partial = redeemFund(state, { code: 'F001', shares: 40 }, fundCtx({ nav: 2 }));
  assert.equal(partial.result.ok, true);
  assert.equal(partial.state.fundHoldings.F001.lots[0].shares, 60);
});

/* ------------------------------ 估值 ------------------------------ */

test('getPortfolio 持仓/基金估值、缺失行情回退成本', () => {
  let state = createAccountState();
  let r = placeOrder(state, { ...STOCK, side: 'buy', orderType: 'market', qty: 1000 }, ctx());
  state = r.state;
  r = subscribeFund(
    state,
    { code: 'F001', name: '测试基金C', shareClass: 'C', amount: 1000 },
    fundCtx({ nav: 1 }),
  );
  state = settleFundOrders(r.state, '2024-01-03');

  const pf = getPortfolio(state, { '000001': { price: 11 }, 'FUND:F001': { nav: 1.2 } });
  assert.equal(pf.CNY.cash, 88994.9);
  assert.equal(pf.CNY.marketValue, 11000);
  assert.equal(pf.CNY.fundValue, 1200);
  assert.equal(pf.CNY.totalAssets, 101194.9);
  assert.equal(pf.CNY.unrealizedPnl, 1194.9);
  assert.equal(pf.CNY.realizedPnl, 0);
  const pos = pf.CNY.positions[0];
  assert.equal(pos.code, '000001');
  assert.equal(pos.price, 11);
  assert.equal(pos.marketValue, 11000);
  assert.equal(pos.unrealizedPnl, 994.9);
  assert.ok(Math.abs(pos.pnlPct - 0.9949 / 10.0051) < 1e-12);
  const fund = pf.CNY.funds[0];
  assert.equal(fund.code, 'F001');
  assert.equal(fund.shares, 1000);
  assert.equal(fund.nav, 1.2);
  assert.equal(fund.marketValue, 1200);
  assert.equal(fund.cost, 1000);
  assert.equal(fund.unrealizedPnl, 200);

  assert.equal(pf.USD.cash, 10000);
  assert.equal(pf.USD.totalAssets, 10000);
  assert.deepEqual(pf.USD.positions, []);
  assert.deepEqual(pf.USD.funds, []);

  const noQuote = getPortfolio(state, {});
  assert.equal(noQuote.CNY.positions[0].price, 10.0051);
  assert.equal(noQuote.CNY.positions[0].marketValue, 10005.1);
  assert.equal(noQuote.CNY.positions[0].unrealizedPnl, 0);
  assert.equal(noQuote.CNY.funds[0].nav, 1);
  assert.equal(noQuote.CNY.funds[0].marketValue, 1000);
  assert.equal(noQuote.CNY.funds[0].unrealizedPnl, 0);
  assert.equal(noQuote.CNY.totalAssets, 100000);
});

test('getPortfolio 已实现盈亏与美股账户估值', () => {
  let state = createAccountState();
  let r = placeOrder(state, { ...STOCK, side: 'buy', orderType: 'market', qty: 1000 }, ctx());
  state = rollover(r.state, 'CN', '2024-01-03');
  r = placeOrder(
    state,
    { ...STOCK, side: 'sell', orderType: 'market', qty: 1000 },
    ctx({ date: '2024-01-03', quote: { price: 11, prevClose: 10 } }),
  );
  const pf = getPortfolio(r.state, {});
  assert.equal(pf.CNY.realizedPnl, 984.29);
  assert.equal(pf.CNY.cash, 100984.29);
  assert.deepEqual(pf.CNY.positions, []);
  assert.equal(pf.CNY.totalAssets, 100984.29);

  const usBuy = placeOrder(
    createAccountState(),
    { ...US, side: 'buy', orderType: 'market', qty: 5 },
    ctx({ quote: { price: 200, prevClose: 200 } }),
  );
  const pfUs = getPortfolio(usBuy.state, { AAPL: { price: 210 } });
  assert.equal(pfUs.USD.cash, 9000);
  assert.equal(pfUs.USD.marketValue, 1050);
  assert.equal(pfUs.USD.unrealizedPnl, 50);
  assert.equal(pfUs.USD.positions[0].pnlPct, 0.05);
  assert.equal(pfUs.USD.totalAssets, 10050);
  assert.equal(pfUs.USD.realizedPnl, 0);
  assert.equal(pfUs.CNY.totalAssets, 100000);

  const empty = getPortfolio(createAccountState(), null);
  assert.equal(empty.CNY.cash, 100000);
  assert.equal(empty.CNY.totalAssets, 100000);
  assert.deepEqual(empty.CNY.positions, []);
  assert.deepEqual(empty.CNY.funds, []);
});

/* ------------------------------ 交易日 / 时段 ------------------------------ */

test('nextTradingDay 跨周末与跨年', () => {
  assert.equal(nextTradingDay('2024-01-05'), '2024-01-08', '周五 → 周一');
  assert.equal(nextTradingDay('2024-01-06'), '2024-01-08', '周六 → 周一');
  assert.equal(nextTradingDay('2024-01-07'), '2024-01-08', '周日 → 周一');
  assert.equal(nextTradingDay('2024-01-08'), '2024-01-09');
  assert.equal(nextTradingDay('2024-02-29'), '2024-03-01');
  assert.equal(nextTradingDay('2024-03-01'), '2024-03-04');
  assert.equal(nextTradingDay('2024-12-31'), '2025-01-01');
});

test('isMarketOpen 交易时段边界（含端点）', () => {
  assert.equal(isMarketOpen('CN', '2024-01-02', '09:29'), false);
  assert.equal(isMarketOpen('CN', '2024-01-02', '09:30'), true);
  assert.equal(isMarketOpen('CN', '2024-01-02', '11:30'), true);
  assert.equal(isMarketOpen('CN', '2024-01-02', '11:31'), false);
  assert.equal(isMarketOpen('CN', '2024-01-02', '12:59'), false);
  assert.equal(isMarketOpen('CN', '2024-01-02', '13:00'), true);
  assert.equal(isMarketOpen('CN', '2024-01-02', '15:00'), true);
  assert.equal(isMarketOpen('CN', '2024-01-02', '15:01'), false);
  assert.equal(isMarketOpen('CN', '9:30'), false, '缺少日期');
  assert.equal(isMarketOpen('CN', '2024-01-06', '10:00'), false, '周六');
  assert.equal(isMarketOpen('US', '2024-01-02', '09:29'), false);
  assert.equal(isMarketOpen('US', '2024-01-02', '09:30'), true);
  assert.equal(isMarketOpen('US', '2024-01-02', '16:00'), true);
  assert.equal(isMarketOpen('US', '2024-01-02', '16:01'), false);
  assert.equal(isMarketOpen('US', '2024-01-06', '10:00'), false);
  assert.equal(isMarketOpen('HK', '2024-01-02', '10:00'), false);
  assert.equal(isMarketOpen('CN', '2024-01-02', 'bad'), false);
});

test('marketNowContext 使用市场时区并判断是否开市', () => {
  const cn = marketNowContext('CN', new Date('2024-09-27T02:00:00Z'));
  assert.deepEqual(cn, { date: '2024-09-27', time: '10:00', inSession: true, tz: 'Asia/Shanghai' });

  const cnLunch = marketNowContext('CN', new Date('2024-09-27T04:00:00Z'));
  assert.equal(cnLunch.time, '12:00');
  assert.equal(cnLunch.inSession, false);

  const cnClose = marketNowContext('CN', new Date('2024-09-27T07:00:00Z'));
  assert.equal(cnClose.time, '15:00');
  assert.equal(cnClose.inSession, true);

  const us = marketNowContext('US', new Date('2024-09-27T14:00:00Z'));
  assert.deepEqual(us, { date: '2024-09-27', time: '10:00', inSession: true, tz: 'America/New_York' });

  const usAfter = marketNowContext('US', new Date('2024-09-27T21:00:00Z'));
  assert.equal(usAfter.time, '17:00');
  assert.equal(usAfter.inSession, false);

  const usWeekend = marketNowContext('US', new Date('2024-09-28T15:00:00Z'));
  assert.equal(usWeekend.date, '2024-09-28');
  assert.equal(usWeekend.inSession, false);

  const unknown = marketNowContext('HK', new Date('2024-09-27T02:00:00Z'));
  assert.equal(unknown.inSession, false);
  assert.equal(unknown.tz, '');
});

/* ------------------------------ 历史重演 ------------------------------ */

test('loadReplayDataset 使用约定 URL 并做内存缓存', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  try {
    globalThis.fetch = async (url) => {
      calls.push(url);
      return { ok: true, status: 200, json: async () => ({ id: 'mock-a', assets: [], bars: {}, events: [] }) };
    };
    const d1 = await loadReplayDataset('mock-a');
    const d2 = await loadReplayDataset('mock-a');
    assert.equal(d1, d2);
    assert.deepEqual(calls, ['./content/replay/mock-a.json']);

    globalThis.fetch = async () => ({ ok: false, status: 404 });
    await assert.rejects(() => loadReplayDataset('mock-b'), /HTTP 404/);

    globalThis.fetch = async (url) => {
      calls.push(url);
      return { ok: true, status: 200, json: async () => ({ id: 'mock-b' }) };
    };
    const d3 = await loadReplayDataset('mock-b');
    assert.equal(d3.id, 'mock-b');
    assert.ok(calls.includes('./content/replay/mock-b.json'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('getReplayDates / getReplayBars 截止日期（含）与升序', () => {
  const snapshot = JSON.stringify(REPLAY_FIXTURE);
  const dates = getReplayDates(REPLAY_FIXTURE);
  assert.deepEqual(dates, ['2024-09-02', '2024-09-03']);

  assert.equal(getReplayBars(REPLAY_FIXTURE, 'sh510300').length, 2);
  const upTo = getReplayBars(REPLAY_FIXTURE, 'sh510300', '2024-09-02');
  assert.equal(upTo.length, 1);
  assert.equal(upTo[0].d, '2024-09-02');
  assert.deepEqual(getReplayBars(REPLAY_FIXTURE, 'unknown'), []);
  assert.equal(getReplayBars(REPLAY_FIXTURE, '510300', '2024-09-03').length, 2, '兼容 code 查询');
  assert.equal(JSON.stringify(REPLAY_FIXTURE), snapshot, '不修改数据集');
});

test('getReplayQuote 与事件截止', () => {
  const quote = getReplayQuote(REPLAY_FIXTURE, 'sh510300', '2024-09-03');
  assert.deepEqual(quote, {
    price: 3.38,
    prevClose: 3.32,
    open: 3.32,
    high: 3.4,
    low: 3.3,
    close: 3.38,
    date: '2024-09-03',
  });
  assert.equal(getReplayQuote(REPLAY_FIXTURE, 'sh510300', '2024-09-04'), null);
  assert.equal(getReplayQuote(REPLAY_FIXTURE, 'unknown', '2024-09-03'), null);

  const events = getReplayEvents(REPLAY_FIXTURE, '2024-09-02');
  assert.equal(events.length, 1);
  assert.equal(events[0].title, '事件A');
  const all = getReplayEvents(REPLAY_FIXTURE);
  assert.deepEqual(all.map((e) => e.title), ['事件A', '事件B']);
  assert.deepEqual(getReplayEvents(REPLAY_FIXTURE, '2024-08-31'), []);
});

test('findAsset 按 key/code 查找', () => {
  assert.equal(findAsset(REPLAY_FIXTURE, 'sh600519').name, '贵州茅台');
  assert.equal(findAsset(REPLAY_FIXTURE, '600519').name, '贵州茅台');
  assert.equal(findAsset(REPLAY_FIXTURE, '1.510300').name, '沪深300ETF');
  assert.equal(findAsset(REPLAY_FIXTURE, 'missing'), null);
  assert.equal(findAsset(null, 'sh600519'), null);
});
