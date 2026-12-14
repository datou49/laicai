/**
 * 模拟交易引擎（纯函数）。
 * 约定：所有导出函数都不修改传入的 state / input / ctx，而是返回新的 state。
 * 金额统一用 round2 四舍五入到分，持仓均价保留 4 位小数。
 */
import {
  addDays,
  daysBetween,
  fmtMoney,
  nowTimeStr,
  round2,
  roundTo,
  todayStr,
  uid,
  zonedNow,
} from '../core/util.js';
import { DEFAULT_CONFIG } from './config.js';

/** 板块中文名 */
const BOARD_NAMES = { main: '主板', gem: '创业板', star: '科创板', st: 'ST 股', bj: '北交所' };

/** 空费用 */
const ZERO_FEES = () => ({ commission: 0, stampDuty: 0, transferFee: 0, total: 0 });

/** 深拷贝纯数据（结构化克隆优先） */
function clone(value) {
  if (value == null || typeof value !== 'object') return value;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      /* 含不可克隆值时退回 JSON */
    }
  }
  return JSON.parse(JSON.stringify(value));
}

/** 合并用户配置与默认配置（支持局部覆盖） */
export function resolveConfig(config) {
  if (!config || typeof config !== 'object') return DEFAULT_CONFIG;
  const cn = config.cn || {};
  const fund = config.fund || {};
  return {
    cn: {
      ...DEFAULT_CONFIG.cn,
      ...cn,
      priceLimits: { ...DEFAULT_CONFIG.cn.priceLimits, ...(cn.priceLimits || {}) },
    },
    us: { ...DEFAULT_CONFIG.us, ...(config.us || {}) },
    etf: { ...DEFAULT_CONFIG.etf, ...(config.etf || {}) },
    fund: {
      ...DEFAULT_CONFIG.fund,
      ...fund,
      redeemTiers: Array.isArray(fund.redeemTiers) ? fund.redeemTiers : DEFAULT_CONFIG.fund.redeemTiers,
    },
    initialCash: { ...DEFAULT_CONFIG.initialCash, ...(config.initialCash || {}) },
    trading: { ...DEFAULT_CONFIG.trading, ...(config.trading || {}) },
  };
}

/** 市场 -> 结算币种 */
function currencyOf(market) {
  return market === 'US' ? 'USD' : 'CNY';
}

/** 校验日期字符串（本地时区），返回 Date 或 null */
function parseDate(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr ?? ''));
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(y, mo - 1, d);
  if (Number.isNaN(dt.getTime())) return null;
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  return dt;
}

/** 是否周一至周五（不考虑法定节假日） */
function isTradingDay(dateStr) {
  const dt = parseDate(dateStr);
  if (!dt) return false;
  const w = dt.getDay();
  return w >= 1 && w <= 5;
}

/** 将 'H:MM' / 'HH:MM:SS' 规范为 'HH:MM'，非法返回 null */
function normalizeTime(time) {
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(String(time ?? '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
}

/** 由市场本地日期+时间生成时间戳（用于订单 createdAt/filledAt，便于 formatDateTime 展示） */
function toTimestamp(dateStr, timeStr) {
  const dt = parseDate(dateStr);
  if (dt) {
    const t = /^(\d{1,2}):(\d{2})/.exec(String(timeStr ?? ''));
    const hh = t ? Number(t[1]) : 0;
    const mm = t ? Number(t[2]) : 0;
    dt.setHours(hh, mm, 0, 0);
    if (!Number.isNaN(dt.getTime())) return dt.getTime();
  }
  return Date.now();
}

/** 比率 -> 中文百分比文本：0.00025 -> '0.025%' */
function fmtRate(rate) {
  const n = Number(rate);
  if (!Number.isFinite(n)) return '0%';
  return `${String(Number((n * 100).toFixed(6)))}%`;
}

/** 订单基础字段 */
function makeOrderBase(input, ctx) {
  const orderType = input.orderType === 'limit' ? 'limit' : input.orderType === 'market' ? 'market' : '';
  let limitPrice = null;
  if (orderType === 'limit' && Number.isFinite(Number(input.limitPrice))) {
    limitPrice = roundTo(Number(input.limitPrice), 4);
  }
  return {
    id: uid('ord'),
    market: input.market ? String(input.market) : '',
    secid: input.secid ? String(input.secid) : '',
    code: input.code ? String(input.code) : '',
    name: input.name ? String(input.name) : input.code ? String(input.code) : '',
    type: input.type ? String(input.type) : '',
    board: input.board ? String(input.board) : 'main',
    t0: input.t0 === true,
    side: input.side ? String(input.side) : '',
    orderType,
    qty: Number.isFinite(Number(input.qty)) ? Number(input.qty) : null,
    limitPrice,
    status: 'pending',
    createdAt: toTimestamp(ctx?.date, ctx?.time),
    filledAt: null,
    fillPrice: null,
    amount: 0,
    fees: ZERO_FEES(),
    ruleNotes: [],
    message: '',
  };
}

/** 计算费用（成交额已 round2） */
function calcFees(cfg, market, type, side, amount) {
  const amt = round2(amount);
  if (market === 'US') {
    const c = cfg.us;
    const commission = round2(Math.max(amt * Number(c.commissionRate), Number(c.minCommission)));
    return { commission, stampDuty: 0, transferFee: 0, total: commission };
  }
  if (type === 'etf') {
    const c = cfg.etf;
    const commission = round2(Math.max(amt * Number(c.commissionRate), Number(c.minCommission)));
    return { commission, stampDuty: 0, transferFee: 0, total: commission };
  }
  const c = cfg.cn;
  const commission = round2(Math.max(amt * Number(c.commissionRate), Number(c.minCommission)));
  const transferFee = round2(amt * Number(c.transferFeeRate));
  const stampDuty = side === 'sell' ? round2(amt * Number(c.stampDutyRate)) : 0;
  return { commission, stampDuty, transferFee, total: round2(commission + transferFee + stampDuty) };
}

/** CN 股票涨跌停信息（其他资产返回 null） */
function computeLimitInfo(cfg, market, type, board, prevClose) {
  if (market !== 'CN' || type !== 'stock') return null;
  const pc = Number(prevClose);
  if (!Number.isFinite(pc) || pc <= 0) return null;
  const b = board || 'main';
  const limits = cfg.cn.priceLimits || {};
  const rate = Number.isFinite(Number(limits[b])) ? Number(limits[b]) : Number(limits.main);
  if (!Number.isFinite(rate)) return null;
  return { board: b, rate, upper: round2(pc * (1 + rate)), lower: round2(pc * (1 - rate)) };
}

/** 是否需要 T+1（ETF 且 t0 === true 除外） */
function isT1Order(type, t0) {
  return !(type === 'etf' && t0 === true);
}

/** 创建初始账户状态 */
export function createAccountState(config = DEFAULT_CONFIG) {
  const cfg = resolveConfig(config);
  const cny = round2(Number(cfg.initialCash?.CNY) || 0);
  const usd = round2(Number(cfg.initialCash?.USD) || 0);
  return {
    version: 1,
    accounts: {
      CNY: { currency: 'CNY', cash: cny, positions: {} },
      USD: { currency: 'USD', cash: usd, positions: {} },
    },
    fundHoldings: {},
    fundOrders: [],
    orders: [],
    trades: [],
    realizedPnl: 0,
  };
}

/** 生成成交说明（中文规则解释） */
function buildFillNotes(order, cfg, currency, amount, fees, fillPrice, avgCost, realizedPnl, limitInfo) {
  const notes = [];
  const money = (v) => fmtMoney(v, { currency });
  const qty = order.qty;
  const side = order.side;
  const type = order.type;
  const market = order.market;

  // 数量规则
  if (market === 'US') {
    notes.push('美股数量：1 股起买，无 100 股整数倍限制');
    notes.push('涨跌停：美股无涨跌停限制');
  } else {
    const lot = type === 'etf' ? cfg.etf.lotSize : cfg.cn.lotSize;
    notes.push(`A 股数量：${lot} 股为一手，委托数量 ${qty} 股为 ${lot} 股的整数倍`);
  }

  // 涨跌停（仅 CN 股票）
  if (limitInfo) {
    const boardName = BOARD_NAMES[limitInfo.board] || limitInfo.board;
    notes.push(
      `涨跌停：${boardName}涨跌幅限制 ±${fmtRate(limitInfo.rate)}，涨停价 ${limitInfo.upper}、跌停价 ${limitInfo.lower}，现价在范围内`,
    );
  }

  // 委托类型
  if (order.orderType === 'limit') {
    const better =
      (side === 'buy' && fillPrice < order.limitPrice) || (side === 'sell' && fillPrice > order.limitPrice);
    notes.push(
      `限价单：${side === 'buy' ? '买入' : '卖出'}限价 ${order.limitPrice}，按现价 ${fillPrice} 成交${
        better ? '（价格改善）' : ''
      }`,
    );
  } else {
    notes.push(`市价单：按当前市价 ${fillPrice} 成交`);
  }

  // T+1 / T+0
  if (type === 'etf' && order.t0 === true) {
    notes.push('ETF T+0：支持当日买入当日卖出，买入后可用数量立即增加');
  } else if (market === 'US') {
    notes.push(
      side === 'buy'
        ? 'T+1（美股简化）：今日买入的股份下一交易日才能卖出，可用数量暂不增加'
        : 'T+1（美股简化）：卖出使用可用数量，今日买入的股份下一交易日才可卖出',
    );
  } else {
    notes.push(
      side === 'buy'
        ? 'T+1：今日买入的股票下一个交易日才能卖出，可用数量暂不增加'
        : 'T+1：卖出使用可用数量，卖出后可用数量相应减少',
    );
  }

  // 费用
  if (market === 'US') {
    if (Number(cfg.us.commissionRate) === 0 && Number(cfg.us.minCommission) === 0) {
      notes.push('美股免佣金：本次佣金 $0.00');
    } else {
      notes.push(
        `美股佣金：成交额 × ${fmtRate(cfg.us.commissionRate)}，最低 ${money(cfg.us.minCommission)} → 本次 ${money(
          fees.commission,
        )}`,
      );
    }
  } else if (type === 'etf') {
    const c = cfg.etf;
    const minApplied = amount * Number(c.commissionRate) < Number(c.minCommission);
    notes.push(
      `ETF 佣金：成交额 × ${fmtRate(c.commissionRate)}，最低 ${c.minCommission} 元 → 本次 ${money(
        fees.commission,
      )}${minApplied ? '（按最低佣金收取）' : ''}`,
    );
    notes.push('ETF 费用：免印花税、免过户费');
  } else {
    const c = cfg.cn;
    const minApplied = amount * Number(c.commissionRate) < Number(c.minCommission);
    notes.push(
      `佣金：成交额 × ${fmtRate(c.commissionRate)}，最低 ${c.minCommission} 元 → 本次 ${money(
        fees.commission,
      )}${minApplied ? '（按最低佣金收取）' : ''}`,
    );
    if (side === 'sell') {
      notes.push(`印花税：卖出成交额 × ${fmtRate(c.stampDutyRate)} → 本次 ${money(fees.stampDuty)}`);
    }
    notes.push(`过户费：成交额 × ${fmtRate(c.transferFeeRate)}（双边收取）→ 本次 ${money(fees.transferFee)}`);
  }

  // 成本 / 盈亏
  if (side === 'buy') {
    notes.push(
      `买入费用计入持仓成本：成交额 ${money(amount)} + 费用 ${money(fees.total)}，最新持仓均价 ${avgCost}`,
    );
  } else {
    notes.push(
      `已实现盈亏：（成交价 ${fillPrice} - 持仓均价 ${avgCost}）× ${qty} 股 - 卖出费用 ${money(
        fees.total,
      )} = ${fmtMoney(realizedPnl, { currency, sign: true })}`,
    );
  }
  return notes;
}

/**
 * 在草稿 state 上执行成交（内部函数，会修改 draft）。
 * existingIndex >= 0 表示更新已有 pending 订单，否则为新建订单。
 */
function settleFill(draft, order, fillPrice, ctx, cfg, existingIndex = -1) {
  const currency = currencyOf(order.market);
  const account = draft.accounts?.[currency];
  const price = Number(fillPrice);

  const reject = (message, ruleNotes) => {
    const rejectedOrder = {
      ...order,
      status: 'rejected',
      filledAt: null,
      fillPrice: null,
      amount: 0,
      fees: ZERO_FEES(),
      message,
      ruleNotes,
    };
    if (existingIndex >= 0) draft.orders[existingIndex] = rejectedOrder;
    else draft.orders.push(rejectedOrder);
    return { ok: false, status: 'rejected', order: rejectedOrder, message, ruleNotes };
  };

  if (!account) return reject(`未找到 ${currency} 账户，无法成交`, [`账户校验：缺少 ${currency} 账户`]);
  if (!account.positions || typeof account.positions !== 'object') account.positions = {};
  if (!Array.isArray(draft.orders)) draft.orders = [];
  if (!Array.isArray(draft.trades)) draft.trades = [];

  const qty = Number(order.qty);
  const amount = round2(price * qty);
  const fees = calcFees(cfg, order.market, order.type, order.side, amount);
  const code = order.code;
  const t0 = order.type === 'etf' && order.t0 === true;
  let realizedPnl = 0;
  let avgCostAfter = 0;

  if (order.side === 'buy') {
    const total = round2(amount + fees.total);
    const cash = round2(Number(account.cash) || 0);
    if (cash + 1e-9 < total) {
      return reject(`资金不足：需 ${fmtMoney(total, { currency })}，可用现金 ${fmtMoney(cash, { currency })}`, [
        '资金校验：买入需现金 ≥ 成交额 + 费用',
      ]);
    }
    account.cash = round2(cash - total);
    const old = account.positions[code];
    const oldQty = old ? Number(old.qty) || 0 : 0;
    const oldAvg = old ? Number(old.avgCost) || 0 : 0;
    const newQty = oldQty + qty;
    const avgCost = roundTo((oldAvg * oldQty + amount + fees.total) / newQty, 4);
    avgCostAfter = avgCost;
    account.positions[code] = {
      code,
      secid: order.secid || old?.secid || '',
      name: order.name || old?.name || code,
      market: order.market,
      type: order.type,
      qty: newQty,
      availableQty: (old ? Number(old.availableQty) || 0 : 0) + (t0 ? qty : 0),
      avgCost,
      lastBuyDate: ctx?.date || old?.lastBuyDate || null,
    };
  } else {
    const pos = account.positions[code];
    const held = pos ? Number(pos.qty) || 0 : 0;
    const avail = pos ? Number(pos.availableQty) || 0 : 0;
    if (!pos || held < qty) {
      return reject(`持仓不足：当前持有 ${held} 股，无法卖出 ${qty} 股`, [
        '持仓校验：卖出数量不能超过持仓数量',
      ]);
    }
    if (avail + 1e-9 < qty) {
      return reject(
        `T+1 限制：可用数量不足（可用 ${avail} 股，需卖出 ${qty} 股），当日买入的股份需下一交易日才能卖出`,
        ['T+1：今日买入的股份下一个交易日才能卖出'],
      );
    }
    const proceeds = round2(amount - fees.total);
    account.cash = round2((Number(account.cash) || 0) + proceeds);
    realizedPnl = round2((price - Number(pos.avgCost)) * qty - fees.total);
    avgCostAfter = pos.avgCost;
    pos.qty = held - qty;
    pos.availableQty = Math.max(0, avail - qty);
    if (pos.qty <= 0) delete account.positions[code];
    draft.realizedPnl = round2((Number(draft.realizedPnl) || 0) + realizedPnl);
  }

  const limitInfo = computeLimitInfo(cfg, order.market, order.type, order.board, ctx?.quote?.prevClose);
  const ruleNotes = buildFillNotes(order, cfg, currency, amount, fees, price, avgCostAfter, realizedPnl, limitInfo);
  const message =
    order.side === 'buy'
      ? `买入成交：${order.name} ${qty} 股 @ ${price}，成交额 ${fmtMoney(amount, {
          currency,
        })}，费用 ${fmtMoney(fees.total, { currency })}`
      : `卖出成交：${order.name} ${qty} 股 @ ${price}，成交额 ${fmtMoney(amount, {
          currency,
        })}，费用 ${fmtMoney(fees.total, { currency })}，已实现盈亏 ${fmtMoney(realizedPnl, {
          currency,
          sign: true,
        })}`;

  const filledOrder = {
    ...order,
    status: 'filled',
    filledAt: toTimestamp(ctx?.date, ctx?.time),
    fillPrice: price,
    amount,
    fees,
    ruleNotes,
    message,
  };
  if (existingIndex >= 0) draft.orders[existingIndex] = filledOrder;
  else draft.orders.push(filledOrder);

  const trade = { ...filledOrder, realizedPnl: order.side === 'sell' ? realizedPnl : 0 };
  draft.trades.push(trade);
  return { ok: true, status: 'filled', order: filledOrder, trade, message, ruleNotes };
}

/** 待成交订单的规则说明 */
function buildPendingNotes(order, cfg, currency, quotePrice, estPrice, estAmount, estFees) {
  const money = (v) => fmtMoney(v, { currency });
  const notes = [];
  if (order.market === 'US') {
    notes.push('美股数量：1 股起买，无整数倍限制；美股无涨跌停限制');
  } else {
    const lot = order.type === 'etf' ? cfg.etf.lotSize : cfg.cn.lotSize;
    notes.push(`A 股数量：${lot} 股为一手，委托数量 ${order.qty} 股符合整数倍要求`);
  }
  if (order.orderType === 'market') {
    notes.push('非交易时段：市价单暂不成交，将在下一交易时段按当时市价处理');
  } else {
    notes.push(
      order.side === 'buy'
        ? `限价单：买入限价 ${order.limitPrice} 低于现价 ${quotePrice}，进入待成交队列，价格触及后按现价成交`
        : `限价单：卖出限价 ${order.limitPrice} 高于现价 ${quotePrice}，进入待成交队列，价格触及后按现价成交`,
    );
  }
  if (order.side === 'buy') {
    notes.push(
      `费用预估：按${order.orderType === 'limit' ? '委托价' : '现价'} ${estPrice} 计算成交额 ${money(
        estAmount,
      )}，费用约 ${money(estFees.total)}，成交时按实际成交价重新计算`,
    );
  } else {
    notes.push('T+1：卖出使用可用数量，成交后可用数量相应减少');
  }
  notes.push('待成交订单可撤单，撤单不产生费用');
  return notes;
}

/**
 * 下单（股票/ETF）。
 * @param {object} state 账户状态
 * @param {object} input { market, secid, code, name, type, board, t0, side, orderType, qty, limitPrice }
 * @param {object} ctx { date, time, inSession, quote: { price, prevClose } }
 * @param {object} config 配置
 * @returns {{state:object,result:{ok:boolean,status:string,order:object,trade?:object,message:string,ruleNotes:string[]}}}
 */
export function placeOrder(state, input = {}, ctx = {}, config = DEFAULT_CONFIG) {
  const cfg = resolveConfig(config);
  const inputObj = input && typeof input === 'object' ? input : {};
  const ctxObj = ctx && typeof ctx === 'object' ? ctx : {};
  const order = makeOrderBase(inputObj, ctxObj);

  const hasState = state && typeof state === 'object' && state.accounts;
  const draft = hasState ? clone(state) : null;

  const reject = (message, ruleNotes = []) => {
    order.status = 'rejected';
    order.message = message;
    order.ruleNotes = ruleNotes;
    if (draft) {
      if (!Array.isArray(draft.orders)) draft.orders = [];
      draft.orders.push(order);
    }
    return {
      state: draft || (state && typeof state === 'object' ? state : createAccountState(cfg)),
      result: { ok: false, status: 'rejected', order, message, ruleNotes },
    };
  };

  if (!hasState) return reject('账户状态无效，无法下单', ['账户校验：缺少有效的模拟账户']);
  if (!Array.isArray(draft.orders)) draft.orders = [];
  if (!Array.isArray(draft.trades)) draft.trades = [];
  if (draft.realizedPnl == null) draft.realizedPnl = 0;

  const market = order.market;
  const side = order.side;
  const type = order.type;
  const orderType = order.orderType;

  if (market !== 'CN' && market !== 'US') {
    return reject(`不支持的市场：${market || '未知'}`, ['市场校验：仅支持 A 股（CN）与美股（US）']);
  }
  if (type !== 'stock' && type !== 'etf') {
    return reject(`不支持的资产类型：${type || '未知'}`, ['资产类型：仅支持股票（stock）与 ETF（etf）']);
  }
  if (side !== 'buy' && side !== 'sell') {
    return reject(`委托方向无效：${side || '未知'}`, ['委托方向：仅支持买入（buy）与卖出（sell）']);
  }
  if (orderType !== 'market' && orderType !== 'limit') {
    return reject(`委托类型无效：${orderType || '未知'}`, ['委托类型：仅支持市价单（market）与限价单（limit）']);
  }
  if (!order.code) return reject('缺少标的代码，无法下单', ['标的信息：缺少标的代码']);

  const currency = currencyOf(market);
  const account = draft.accounts?.[currency];
  if (!account) return reject(`未找到 ${currency} 账户，无法下单`, [`账户校验：缺少 ${currency} 账户`]);

  // 数量
  const qty = Number(inputObj.qty);
  const lotSize = market === 'CN' ? (type === 'etf' ? Number(cfg.etf.lotSize) : Number(cfg.cn.lotSize)) : Number(cfg.us.lotSize);
  if (!Number.isFinite(qty) || qty <= 0) {
    return reject('委托数量必须大于 0', ['数量规则：委托数量需为正数']);
  }
  if (market === 'CN') {
    if (!Number.isInteger(qty) || qty % lotSize !== 0) {
      return reject(`委托数量必须为 ${lotSize} 股的整数倍（一手 ${lotSize} 股）`, [
        `数量规则：A 股${type === 'etf' ? ' ETF' : ''}须按 ${lotSize} 股整数倍委托`,
      ]);
    }
  } else if (!Number.isInteger(qty)) {
    return reject('美股委托数量必须为正整数（1 股起买）', ['数量规则：美股 1 股起买，须为正整数']);
  }
  order.qty = qty;

  // 行情
  const quote = ctxObj.quote;
  const price = Number(quote?.price);
  if (!quote || !Number.isFinite(price) || price <= 0) {
    return reject('缺少有效行情报价，无法下单', ['行情校验：未获取到最新价格']);
  }
  const prevClose = Number(quote?.prevClose);

  // 限价合法性
  if (orderType === 'limit' && (!Number.isFinite(order.limitPrice) || order.limitPrice <= 0)) {
    return reject('限价单委托价格必须大于 0', ['价格校验：限价单需填写有效的委托价格']);
  }

  // 涨跌停（仅 CN 股票）
  const limitInfo = computeLimitInfo(cfg, market, type, order.board, prevClose);
  if (limitInfo) {
    if (orderType === 'market') {
      if (side === 'buy' && price >= limitInfo.upper - 1e-9) {
        return reject('涨停无法买入', [
          `涨跌停：现价 ${price} 已达到涨停价 ${limitInfo.upper}（昨收 ${prevClose} × (1+${fmtRate(
            limitInfo.rate,
          )})），涨停无法买入`,
        ]);
      }
      if (side === 'sell' && price <= limitInfo.lower + 1e-9) {
        return reject('跌停无法卖出', [
          `涨跌停：现价 ${price} 已达到跌停价 ${limitInfo.lower}（昨收 ${prevClose} × (1-${fmtRate(
            limitInfo.rate,
          )})），跌停无法卖出`,
        ]);
      }
    } else if (order.limitPrice > limitInfo.upper + 1e-9 || order.limitPrice < limitInfo.lower - 1e-9) {
      return reject(`委托价 ${order.limitPrice} 超出涨跌停范围（跌停价 ${limitInfo.lower} ~ 涨停价 ${limitInfo.upper}）`, [
        `涨跌停：${BOARD_NAMES[limitInfo.board] || limitInfo.board}涨跌幅限制 ±${fmtRate(
          limitInfo.rate,
        )}，委托价须在 ${limitInfo.lower} ~ ${limitInfo.upper} 之间`,
      ]);
    }
  }

  // 成交方式
  let immediate = false;
  let pendingMessage = '';
  if (orderType === 'market') {
    if (ctxObj.inSession === false) pendingMessage = '非交易时段，订单将在下一交易时段处理';
    else immediate = true;
  } else if (side === 'buy' && order.limitPrice >= price - 1e-9) {
    immediate = true;
  } else if (side === 'sell' && order.limitPrice <= price + 1e-9) {
    immediate = true;
  } else {
    pendingMessage =
      side === 'buy'
        ? `限价买入已提交：委托价 ${order.limitPrice} 低于现价 ${price}，等待价格触及后成交`
        : `限价卖出已提交：委托价 ${order.limitPrice} 高于现价 ${price}，等待价格触及后成交`;
  }

  // 资金 / 持仓预校验
  const estPrice = orderType === 'limit' ? order.limitPrice : price;
  const estAmount = round2(estPrice * qty);
  const estFees = calcFees(cfg, market, type, side, estAmount);
  if (side === 'buy') {
    const needed = round2(estAmount + estFees.total);
    const cash = round2(Number(account.cash) || 0);
    if (cash + 1e-9 < needed) {
      return reject(`资金不足：需 ${fmtMoney(needed, { currency })}，可用现金 ${fmtMoney(cash, { currency })}`, [
        '资金校验：买入需现金 ≥ 成交额 + 费用',
      ]);
    }
  } else {
    const pos = account.positions?.[order.code];
    const held = pos ? Number(pos.qty) || 0 : 0;
    const avail = pos ? Number(pos.availableQty) || 0 : 0;
    if (!pos || held < qty) {
      return reject(`持仓不足：当前持有 ${held} 股，无法卖出 ${qty} 股`, ['持仓校验：卖出数量不能超过持仓数量']);
    }
    if (avail + 1e-9 < qty) {
      return reject(
        `T+1 限制：可用数量不足（可用 ${avail} 股，需卖出 ${qty} 股），当日买入的股份需下一交易日才能卖出`,
        [isT1Order(type, order.t0) ? 'T+1：今日买入的股份下一个交易日才能卖出' : '可用数量校验：可用数量不足'],
      );
    }
  }

  if (immediate) {
    return { state: draft, result: settleFill(draft, order, price, ctxObj, cfg, -1) };
  }

  // 进入待成交
  order.status = 'pending';
  order.message = pendingMessage;
  order.ruleNotes = buildPendingNotes(order, cfg, currency, price, estPrice, estAmount, estFees);
  draft.orders.push(order);
  return {
    state: draft,
    result: { ok: true, status: 'pending', order, message: pendingMessage, ruleNotes: order.ruleNotes },
  };
}

/**
 * 处理待成交订单。ctxList 每项：{ code, date, time, inSession, quote:{price, prevClose} }
 * @returns {{state:object,results:Array}}
 */
export function processPendingOrders(state, ctxList = [], config = DEFAULT_CONFIG) {
  const cfg = resolveConfig(config);
  if (!state || typeof state !== 'object' || !state.accounts) {
    return { state: state ?? createAccountState(cfg), results: [] };
  }
  const draft = clone(state);
  if (!Array.isArray(draft.orders)) draft.orders = [];
  if (!Array.isArray(draft.trades)) draft.trades = [];
  const results = [];
  const list = Array.isArray(ctxList) ? ctxList.filter((c) => c && typeof c === 'object') : [];
  const pendingIds = draft.orders.filter((o) => o && o.status === 'pending').map((o) => o.id);

  for (const id of pendingIds) {
    const idx = draft.orders.findIndex((o) => o && o.id === id);
    if (idx < 0) continue;
    const order = draft.orders[idx];
    if (!order || order.status !== 'pending') continue;

    let lastPending = null;
    for (const c of list) {
      const codeMatch = c.code && order.code && String(c.code) === String(order.code);
      const secidMatch = c.secid && order.secid && String(c.secid) === String(order.secid);
      if (!codeMatch && !secidMatch) continue;

      if (c.date) applyRollover(draft, order.market, c.date, cfg);

      const quotePrice = Number(c.quote?.price);
      if (!c.quote || !Number.isFinite(quotePrice) || quotePrice <= 0) {
        const message = '行情缺失，订单保持待成交';
        order.message = message;
        lastPending = {
          ok: true,
          status: 'pending',
          order: { ...order },
          message,
          ruleNotes: ['行情校验：缺少有效报价，暂不成交'],
        };
        continue;
      }

      if (order.orderType === 'market' && c.inSession === false) {
        const message = '非交易时段，订单将在下一交易时段处理';
        order.message = message;
        lastPending = {
          ok: true,
          status: 'pending',
          order: { ...order },
          message,
          ruleNotes: ['市价单：非交易时段不成交，顺延至下一交易时段'],
        };
        continue;
      }

      if (order.orderType === 'limit') {
        const lp = Number(order.limitPrice);
        const triggered = order.side === 'buy' ? quotePrice <= lp + 1e-9 : quotePrice >= lp - 1e-9;
        if (!triggered) {
          const message = `限价单尚未触发：现价 ${quotePrice}，委托价 ${lp}`;
          order.message = message;
          lastPending = {
            ok: true,
            status: 'pending',
            order: { ...order },
            message,
            ruleNotes: [
              `限价单：${order.side === 'buy' ? '买入限价需 ≥ 现价' : '卖出限价需 ≤ 现价'}，当前未满足`,
            ],
          };
          continue;
        }
      }

      const res = settleFill(draft, order, quotePrice, { date: c.date, time: c.time, inSession: c.inSession, quote: c.quote }, cfg, idx);
      results.push(res);
      lastPending = null;
      if (res.status === 'filled' || res.status === 'rejected') break;
    }
    if (lastPending) results.push(lastPending);
  }
  return { state: draft, results };
}

/** 内部：把某市场持仓中 lastBuyDate < date 的数量解冻（修改 draft） */
function applyRollover(draft, market, date, cfg) {
  const currency = currencyOf(market);
  const account = draft.accounts?.[currency];
  if (!account || !account.positions) return;
  for (const pos of Object.values(account.positions)) {
    if (!pos) continue;
    if (pos.market && pos.market !== market) continue;
    if (pos.lastBuyDate == null || String(pos.lastBuyDate) < String(date)) {
      pos.availableQty = Number(pos.qty) || 0;
      pos.lastBuyDate = date;
    }
  }
}

/**
 * T+1 解冻：把某市场持仓中早于 date 买入的数量置为可用。
 */
export function rollover(state, market, date, config = DEFAULT_CONFIG) {
  if (!state || typeof state !== 'object') return state;
  const cfg = resolveConfig(config);
  const draft = clone(state);
  applyRollover(draft, market, date, cfg);
  return draft;
}

/**
 * 撤销待成交订单。
 * @returns {{state:object,result:{ok:boolean,status:string,order:object|null,message:string}}}
 */
export function cancelOrder(state, orderId) {
  if (!state || typeof state !== 'object') {
    return {
      state,
      result: { ok: false, status: 'rejected', order: null, message: '账户状态无效，无法撤单' },
    };
  }
  const draft = clone(state);
  const orders = Array.isArray(draft.orders) ? draft.orders : [];
  const idx = orders.findIndex((o) => o && o.id === orderId);
  if (idx < 0) {
    return { state: draft, result: { ok: false, status: 'rejected', order: null, message: '未找到该订单' } };
  }
  const cur = orders[idx];
  if (!cur || cur.status !== 'pending') {
    const reason =
      cur?.status === 'filled'
        ? '订单已成交，无法撤单'
        : cur?.status === 'cancelled'
          ? '订单已撤销'
          : '订单已拒绝，无法撤单';
    return { state: draft, result: { ok: false, status: 'rejected', order: cur || null, message: reason } };
  }
  const cancelled = { ...cur, status: 'cancelled', message: '订单已撤销' };
  draft.orders[idx] = cancelled;
  return {
    state: draft,
    result: { ok: true, status: 'cancelled', order: cancelled, message: '订单已撤销' },
  };
}

/** 下一个交易日（周一至周五，不考虑法定节假日） */
export function nextTradingDay(dateStr) {
  let cur = String(dateStr ?? '');
  if (!parseDate(cur)) return cur;
  for (let i = 0; i < 10; i++) {
    cur = addDays(cur, 1);
    if (isTradingDay(cur)) return cur;
  }
  return cur;
}

/**
 * 判断市场是否处于交易时段。
 * @param {'CN'|'US'} market
 * @param {string} date 'YYYY-MM-DD'（市场当地日期）
 * @param {string} time 'HH:MM'
 */
export function isMarketOpen(market, date, time) {
  const key = market === 'CN' ? 'cn' : market === 'US' ? 'us' : null;
  if (!key) return false;
  if (!isTradingDay(date)) return false;
  const t = normalizeTime(time);
  if (!t) return false;
  const sessions = DEFAULT_CONFIG.trading[key].sessions || [];
  return sessions.some(([start, end]) => t >= normalizeTime(start) && t <= normalizeTime(end));
}

/**
 * 某市场当前时间上下文。
 * @returns {{date:string,time:string,inSession:boolean,tz:string}}
 */
export function marketNowContext(market, now = new Date()) {
  const key = market === 'CN' ? 'cn' : market === 'US' ? 'us' : null;
  if (!key) {
    return { date: todayStr(now), time: nowTimeStr(now), inSession: false, tz: '' };
  }
  const tz = DEFAULT_CONFIG.trading[key].tz;
  const z = zonedNow(tz, now);
  return { date: z.date, time: z.time, inSession: isMarketOpen(market, z.date, z.time), tz };
}

/** 组合估值：quotes = { [code]: { price }, ['FUND:'+code]: { nav } } */
export function getPortfolio(state, quotes = {}, config = DEFAULT_CONFIG) {
  const q = quotes && typeof quotes === 'object' ? quotes : {};
  const out = {};

  const lookupPrice = (code) => {
    const item = q[code];
    if (typeof item === 'number' && Number.isFinite(item)) return item;
    if (item && typeof item === 'object') {
      const v = item.price ?? item.close ?? item.nav;
      if (Number.isFinite(Number(v))) return Number(v);
    }
    return NaN;
  };
  const lookupFundNav = (code) => {
    const fundQuote = q[`FUND:${code}`];
    if (fundQuote != null) {
      const v = typeof fundQuote === 'number' ? fundQuote : (fundQuote.nav ?? fundQuote.price);
      if (Number.isFinite(Number(v))) return Number(v);
    }
    const plain = q[code];
    if (plain && typeof plain === 'object') {
      const v = plain.nav;
      if (Number.isFinite(Number(v))) return Number(v);
    }
    return NaN;
  };
  const accountRealized = (currency) => {
    const trades = Array.isArray(state?.trades) ? state.trades : [];
    if (!trades.length) return round2(currency === 'CNY' ? Number(state?.realizedPnl) || 0 : 0);
    let sum = 0;
    for (const t of trades) {
      const isUs = t && t.market === 'US';
      if ((currency === 'USD') === isUs) sum += Number(t.realizedPnl) || 0;
    }
    return round2(sum);
  };

  for (const currency of ['CNY', 'USD']) {
    const acc = state?.accounts?.[currency];
    const cash = round2(Number(acc?.cash) || 0);
    const positions = [];
    let marketValue = 0;
    let unrealizedPnl = 0;

    for (const pos of Object.values(acc?.positions || {})) {
      if (!pos) continue;
      const quoted = lookupPrice(pos.code);
      const price = Number.isFinite(quoted) && quoted > 0 ? quoted : Number(pos.avgCost) || 0;
      const qty = Number(pos.qty) || 0;
      const avgCost = Number(pos.avgCost) || 0;
      const mv = round2(price * qty);
      const pnl = round2((price - avgCost) * qty);
      const pnlPct = avgCost > 0 ? (price - avgCost) / avgCost : 0;
      positions.push({ ...pos, price, marketValue: mv, unrealizedPnl: pnl, pnlPct });
      marketValue = round2(marketValue + mv);
      unrealizedPnl = round2(unrealizedPnl + pnl);
    }

    const funds = [];
    let fundValue = 0;
    let fundUnrealized = 0;
    if (currency === 'CNY') {
      for (const holding of Object.values(state?.fundHoldings || {})) {
        if (!holding) continue;
        const lots = Array.isArray(holding.lots) ? holding.lots : [];
        let cost = 0;
        for (const lot of lots) cost += (Number(lot.shares) || 0) * (Number(lot.nav) || 0);
        cost = round2(cost);
        const shares = round2(lots.reduce((s, lot) => s + (Number(lot.shares) || 0), 0));
        const lastNav = lots.length ? Number(lots[lots.length - 1].nav) : 0;
        const quotedNav = lookupFundNav(holding.code);
        const nav =
          Number.isFinite(quotedNav) && quotedNav > 0
            ? quotedNav
            : Number.isFinite(lastNav) && lastNav > 0
              ? lastNav
              : shares > 0
                ? cost / shares
                : 0;
        const mv = round2(shares * nav);
        const pnl = round2(shares * nav - cost);
        funds.push({
          code: holding.code,
          name: holding.name,
          shareClass: holding.shareClass,
          shares,
          nav,
          marketValue: mv,
          cost,
          unrealizedPnl: pnl,
        });
        fundValue = round2(fundValue + mv);
        fundUnrealized = round2(fundUnrealized + pnl);
      }
    }

    out[currency] = {
      cash,
      marketValue,
      fundValue,
      totalAssets: round2(cash + marketValue + fundValue),
      unrealizedPnl: round2(unrealizedPnl + fundUnrealized),
      realizedPnl: accountRealized(currency),
      positions,
      funds,
    };
  }
  return out;
}

/* ============================== 场外基金 ============================== */

/** 基金订单基础字段 */
function makeFundOrderBase(input, ctx, action) {
  return {
    id: uid('fnd'),
    code: input?.code ? String(input.code) : '',
    name: input?.name ? String(input.name) : input?.code ? String(input.code) : '',
    shareClass: input?.shareClass ? String(input.shareClass).toUpperCase() : 'A',
    action,
    fee: 0,
    nav: Number(ctx?.nav) || 0,
    navDate: ctx?.navDate ? String(ctx.navDate) : '',
    tradeDate: '',
    confirmDate: '',
    status: 'rejected',
    createdAt: toTimestamp(ctx?.today, ctx?.time),
    message: '',
    ruleNotes: [],
  };
}

/** 场外基金交易日 / 确认日规则 */
function fundSchedule(ctx, cfg) {
  const today = parseDate(ctx?.today) ? String(ctx.today) : todayStr();
  const time = normalizeTime(ctx?.time) || normalizeTime(nowTimeStr()) || '00:00';
  const cutoff = normalizeTime(cfg.fund.cutoff) || '15:00';
  const tradingDay = isTradingDay(today);
  const beforeCutoff = time <= cutoff;
  const tradeDate = tradingDay && beforeCutoff ? today : nextTradingDay(today);
  const confirmDate = nextTradingDay(tradeDate);
  return { today, time, cutoff, tradingDay, beforeCutoff, tradeDate, confirmDate };
}

/** 基金交易日规则说明 */
function scheduleNotes(schedule) {
  if (schedule.tradingDay && schedule.beforeCutoff) {
    return `交易日规则：${schedule.today} ${schedule.time} 在 ${schedule.cutoff} 截止时间前（含），按当日（${schedule.tradeDate}）净值计算`;
  }
  const reason = schedule.tradingDay
    ? `已过 ${schedule.cutoff} 截止时间`
    : '为非交易日';
  return `交易日规则：${schedule.today} ${schedule.time} ${reason}，顺延至下一交易日 ${schedule.tradeDate}，按该日净值计算`;
}

/**
 * 申购场外基金。
 * @param {object} state
 * @param {object} input { code, name, shareClass:'A'|'C', amount }
 * @param {object} ctx { today, time, nav, navDate }
 * @returns {{state:object,result:{ok:boolean,order:object,message:string,ruleNotes:string[]}}}
 */
export function subscribeFund(state, input = {}, ctx = {}, config = DEFAULT_CONFIG) {
  const cfg = resolveConfig(config);
  const inputObj = input && typeof input === 'object' ? input : {};
  const ctxObj = ctx && typeof ctx === 'object' ? ctx : {};
  const order = makeFundOrderBase(inputObj, ctxObj, 'subscribe');

  const hasState = state && typeof state === 'object' && state.accounts;
  const draft = hasState ? clone(state) : null;
  const reject = (message, ruleNotes = [], useDraft = draft) => {
    order.status = 'rejected';
    order.message = message;
    order.ruleNotes = ruleNotes;
    return {
      state: useDraft || (state && typeof state === 'object' ? state : createAccountState(cfg)),
      result: { ok: false, order, message, ruleNotes },
    };
  };

  if (!hasState) return reject('账户状态无效，无法申购', ['账户校验：缺少有效的模拟账户'], null);
  if (!draft.accounts.CNY) return reject('未找到人民币账户，无法申购基金', ['账户校验：缺少 CNY 账户']);
  if (!draft.fundHoldings || typeof draft.fundHoldings !== 'object') draft.fundHoldings = {};
  if (!Array.isArray(draft.fundOrders)) draft.fundOrders = [];

  if (!order.code) return reject('缺少基金代码，无法申购', ['标的信息：缺少基金代码']);
  const shareClass = order.shareClass;
  if (shareClass !== 'A' && shareClass !== 'C') {
    return reject(`基金份额类别无效：${shareClass}（仅支持 A 类或 C 类）`, ['份额类别：场外基金分为 A 类与 C 类']);
  }

  const amount = round2(Number(inputObj.amount));
  if (!Number.isFinite(amount) || amount <= 0) {
    return reject('申购金额必须大于 0', ['申购金额：需为大于 0 的金额']);
  }
  const nav = Number(ctxObj.nav);
  if (!Number.isFinite(nav) || nav <= 0) {
    return reject('基金净值缺失或无效，无法申购', ['净值校验：缺少有效单位净值']);
  }

  const account = draft.accounts.CNY;
  const cash = round2(Number(account.cash) || 0);
  if (cash + 1e-9 < amount) {
    return reject(`资金不足：申购需 ${fmtMoney(amount)}，可用现金 ${fmtMoney(cash)}`, [
      '资金校验：申购款需 ≤ 可用现金',
    ]);
  }

  const feeRate = shareClass === 'A' ? Number(cfg.fund.subRateA) || 0 : Number(cfg.fund.subRateC) || 0;
  const fee = round2(amount * feeRate);
  const netAmount = round2(amount - fee);
  const shares = round2(netAmount / nav);
  if (!Number.isFinite(shares) || shares <= 0) {
    return reject('申购金额过小，扣除费用后无法确认份额', ['份额计算：净申购金额 ÷ 净值需大于 0']);
  }

  const schedule = fundSchedule(ctxObj, cfg);
  const name = inputObj.name ? String(inputObj.name) : order.name;
  order.name = name || order.code;
  order.amount = amount;
  order.fee = fee;
  order.shares = shares;
  order.nav = nav;
  order.navDate = ctxObj.navDate ? String(ctxObj.navDate) : schedule.tradeDate;
  order.tradeDate = schedule.tradeDate;
  order.confirmDate = schedule.confirmDate;
  order.status = 'pending';

  const ruleNotes = [];
  if (shareClass === 'A') {
    ruleNotes.push(`申购费：A 类按申购金额 × ${fmtRate(feeRate)} 从申购金额中扣除 → ${fmtMoney(fee)}`);
  } else {
    ruleNotes.push(`申购费：C 类免申购费（费率 ${fmtRate(feeRate)}）→ ${fmtMoney(fee)}`);
  }
  ruleNotes.push(
    `确认份额：（${fmtMoney(amount)} - ${fmtMoney(fee)}）÷ 净值 ${nav} = ${shares} 份（四舍五入到 0.01 份）`,
  );
  ruleNotes.push(scheduleNotes(schedule));
  ruleNotes.push(
    `T+1 确认：${schedule.tradeDate} 提交，${schedule.confirmDate} 确认份额并计入持仓`,
  );
  ruleNotes.push(`资金：申购款 ${fmtMoney(amount)} 立即从人民币账户扣除，确认前不计入持仓`);
  const firstTier = (cfg.fund.redeemTiers || [])[0];
  if (firstTier) {
    ruleNotes.push(
      `赎回费提示：持有 ≤ ${firstTier.maxDays} 天赎回费率 ${fmtRate(firstTier.rate)}，短期赎回成本较高`,
    );
  }

  const message = `申购申请已提交：${order.name}（${shareClass} 类）${fmtMoney(amount)}，预计 ${
    schedule.confirmDate
  } 确认 ${shares} 份`;
  order.message = message;
  order.ruleNotes = ruleNotes;

  account.cash = round2(cash - amount);
  draft.fundOrders.push(order);
  return { state: draft, result: { ok: true, order, message, ruleNotes } };
}

/**
 * 赎回场外基金（FIFO，按持有天数分档收费）。
 * @param {object} state
 * @param {object} input { code, shares }
 * @param {object} ctx { today, time, nav, navDate }
 * @returns {{state:object,result:{ok:boolean,order:object,message:string,ruleNotes:string[]}}}
 */
export function redeemFund(state, input = {}, ctx = {}, config = DEFAULT_CONFIG) {
  const cfg = resolveConfig(config);
  const inputObj = input && typeof input === 'object' ? input : {};
  const ctxObj = ctx && typeof ctx === 'object' ? ctx : {};
  const order = makeFundOrderBase(inputObj, ctxObj, 'redeem');

  const hasState = state && typeof state === 'object' && state.accounts;
  const draft = hasState ? clone(state) : null;
  const reject = (message, ruleNotes = [], useDraft = draft) => {
    order.status = 'rejected';
    order.message = message;
    order.ruleNotes = ruleNotes;
    return {
      state: useDraft || (state && typeof state === 'object' ? state : createAccountState(cfg)),
      result: { ok: false, order, message, ruleNotes },
    };
  };

  if (!hasState) return reject('账户状态无效，无法赎回', ['账户校验：缺少有效的模拟账户'], null);
  if (!draft.accounts.CNY) return reject('未找到人民币账户，无法赎回基金', ['账户校验：缺少 CNY 账户']);
  if (!draft.fundHoldings || typeof draft.fundHoldings !== 'object') draft.fundHoldings = {};
  if (!Array.isArray(draft.fundOrders)) draft.fundOrders = [];

  if (!order.code) return reject('缺少基金代码，无法赎回', ['标的信息：缺少基金代码']);
  const code = order.code;
  const holding = draft.fundHoldings[code];
  if (!holding || !Array.isArray(holding.lots) || !holding.lots.length) {
    return reject('未持有该基金，无法赎回', ['持仓校验：没有可赎回的基金份额']);
  }

  const rawShares = round2(Number(inputObj.shares));
  if (!Number.isFinite(rawShares) || rawShares <= 0) {
    return reject('赎回份额必须大于 0', ['赎回份额：需为大于 0 的份额']);
  }
  const totalShares = round2(holding.lots.reduce((s, lot) => s + (Number(lot.shares) || 0), 0));
  if (rawShares > totalShares + 1e-9) {
    return reject(`赎回份额不足：持有 ${totalShares} 份，申请赎回 ${rawShares} 份`, [
      '持仓校验：赎回份额不能超过持有份额',
    ]);
  }
  const shares = rawShares > totalShares ? totalShares : rawShares;

  const nav = Number(ctxObj.nav);
  if (!Number.isFinite(nav) || nav <= 0) {
    return reject('基金净值缺失或无效，无法赎回', ['净值校验：缺少有效单位净值']);
  }

  const schedule = fundSchedule(ctxObj, cfg);
  order.name = holding.name || order.name || code;
  order.shareClass = holding.shareClass || order.shareClass || 'A';
  order.shares = shares;
  order.nav = nav;
  order.navDate = ctxObj.navDate ? String(ctxObj.navDate) : schedule.tradeDate;
  order.tradeDate = schedule.tradeDate;
  order.confirmDate = schedule.confirmDate;
  order.status = 'pending';

  const tiers = Array.isArray(cfg.fund.redeemTiers) && cfg.fund.redeemTiers.length
    ? cfg.fund.redeemTiers
    : DEFAULT_CONFIG.fund.redeemTiers;
  const lots = holding.lots;
  let remaining = shares;
  let totalFee = 0;
  const details = [];

  for (const lot of lots) {
    if (remaining <= 1e-9) break;
    const lotShares = Number(lot.shares) || 0;
    if (lotShares <= 0) continue;
    const take = lotShares <= remaining + 1e-9 ? lotShares : remaining;
    const days = Math.max(0, daysBetween(lot.buyDate, schedule.tradeDate));
    const tier = tiers.find((t) => days <= Number(t.maxDays)) || tiers[tiers.length - 1];
    const rate = Number(tier.rate) || 0;
    const feePart = round2(take * nav * rate);
    totalFee = round2(totalFee + feePart);
    details.push({ buyDate: lot.buyDate, shares: take, days, rate, maxDays: tier.maxDays, fee: feePart });
    remaining = round2(remaining - take);
    lot.shares = lotShares - take <= 1e-9 ? 0 : round2(lotShares - take);
  }

  holding.lots = lots.filter((lot) => (Number(lot.shares) || 0) > 1e-9);
  if (!holding.lots.length) delete draft.fundHoldings[code];

  const gross = round2(shares * nav);
  const proceeds = round2(gross - totalFee);
  order.fee = totalFee;
  order.proceeds = proceeds;

  const ruleNotes = [];
  ruleNotes.push('赎回规则：按先进先出（FIFO）逐批扣减持有份额，每批按持有天数对应费率计算赎回费');
  details.forEach((d, i) => {
    const tierDesc =
      d.maxDays === Infinity
        ? `持有超过 ${tiers[tiers.length - 2]?.maxDays ?? 0} 天`
        : `持有 ≤ ${d.maxDays} 天`;
    ruleNotes.push(
      `第 ${i + 1} 批：${d.buyDate} 买入 ${d.shares} 份，持有 ${d.days} 天（${tierDesc}），费率 ${fmtRate(
        d.rate,
      )} → 赎回费 ${fmtMoney(d.fee)}`,
    );
  });
  ruleNotes.push(`赎回金额：${shares} 份 × 净值 ${nav} = ${fmtMoney(gross)}`);
  ruleNotes.push(`赎回费合计 ${fmtMoney(totalFee)}，预计到账金额 ${fmtMoney(proceeds)}`);
  ruleNotes.push(scheduleNotes(schedule));
  ruleNotes.push(`到账时间：${schedule.tradeDate} 提交，${schedule.confirmDate} 确认后资金到账`);

  const message = `赎回申请已提交：${order.name} ${shares} 份，赎回费 ${fmtMoney(
    totalFee,
  )}，预计 ${schedule.confirmDate} 到账 ${fmtMoney(proceeds)}`;
  order.message = message;
  order.ruleNotes = ruleNotes;

  draft.fundOrders.push(order);
  return { state: draft, result: { ok: true, order, message, ruleNotes } };
}

/**
 * 结算到期的基金订单（申购加份额、赎回到账）。
 * @returns {object} 新 state
 */
export function settleFundOrders(state, today, config = DEFAULT_CONFIG) {
  if (!state || typeof state !== 'object') return state;
  const cfg = resolveConfig(config);
  const draft = clone(state);
  if (!Array.isArray(draft.fundOrders)) draft.fundOrders = [];
  if (!draft.fundHoldings || typeof draft.fundHoldings !== 'object') draft.fundHoldings = {};
  if (!draft.accounts || typeof draft.accounts !== 'object') draft.accounts = {};
  const day = parseDate(today) ? String(today) : todayStr();

  for (const order of draft.fundOrders) {
    if (!order || order.status !== 'pending' || !order.confirmDate) continue;
    if (String(order.confirmDate) > day) continue;

    if (order.action === 'subscribe') {
      const code = order.code;
      const existing = draft.fundHoldings[code];
      const lot = { shares: Number(order.shares) || 0, nav: Number(order.nav) || 0, buyDate: order.tradeDate };
      if (existing) {
        if (!Array.isArray(existing.lots)) existing.lots = [];
        existing.lots.push(lot);
        if (!existing.name) existing.name = order.name;
        if (!existing.shareClass) existing.shareClass = order.shareClass;
      } else {
        draft.fundHoldings[code] = {
          code,
          name: order.name,
          shareClass: order.shareClass || 'A',
          lots: [lot],
        };
      }
    } else if (order.action === 'redeem') {
      const account = draft.accounts.CNY;
      if (account) account.cash = round2((Number(account.cash) || 0) + (Number(order.proceeds) || 0));
    }
    order.status = 'done';
    order.settledAt = day;
  }
  return draft;
}
