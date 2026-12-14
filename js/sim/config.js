/**
 * 模拟交易默认配置与规则中文说明
 * 所有费率均为比率（0.00025 → 0.025%），金额单位为元/美元。
 */

/** 默认费率、交易规则与初始资金 */
export const DEFAULT_CONFIG = {
  cn: {
    commissionRate: 0.00025,
    minCommission: 5,
    stampDutyRate: 0.0005,
    transferFeeRate: 0.00001,
    lotSize: 100,
    priceLimits: { main: 0.10, gem: 0.20, star: 0.20, st: 0.05, bj: 0.30 },
  },
  us: { commissionRate: 0, minCommission: 0, lotSize: 1 },
  etf: { commissionRate: 0.00025, minCommission: 5, lotSize: 100 },
  fund: {
    cutoff: '15:00',
    confirmDays: 1,
    subRateA: 0.0015,
    subRateC: 0,
    redeemTiers: [
      { maxDays: 7, rate: 0.015 },
      { maxDays: 30, rate: 0.0075 },
      { maxDays: 365, rate: 0.005 },
      { maxDays: 730, rate: 0.0025 },
      { maxDays: Infinity, rate: 0 },
    ],
  },
  initialCash: { CNY: 100000, USD: 10000 },
  trading: {
    cn: {
      sessions: [
        ['09:30', '11:30'],
        ['13:00', '15:00'],
      ],
      tz: 'Asia/Shanghai',
    },
    us: { sessions: [['09:30', '16:00']], tz: 'America/New_York' },
  },
};

/** 规则中文说明字典（供 UI 展示） */
export const RULE_EXPLAIN = {
  cnLot: 'A 股股票与 ETF 以 100 股为一手，委托数量必须为 100 股的整数倍。',
  t1: 'A 股股票与不支持 T+0 的 ETF 实行 T+1：当日买入的份额下一交易日才可卖出。',
  etfT0: '黄金、跨境、债券等部分 ETF 支持 T+0，当日买入可当日卖出。',
  priceLimit:
    'A 股主板涨跌幅 ±10%，创业板/科创板 ±20%，ST ±5%，北交所 ±30%；涨停无法买入，跌停无法卖出，限价单委托价不得超出涨跌停范围。',
  commission: 'A 股股票与 ETF 佣金为成交额的 0.025%，单笔最低 5 元。',
  stampDuty: 'A 股股票卖出时缴纳印花税，为成交额的 0.05%；ETF 免印花税。',
  transferFee: 'A 股股票买卖双边收取过户费，为成交额的 0.001%；ETF 免过户费。',
  usStock: '美股 1 股起买，无涨跌停限制，免佣金；本模拟中同样按 T+1 简化处理。',
  marketHours:
    'A 股交易时段为北京时间 09:30–11:30、13:00–15:00；美股为纽约时间 09:30–16:00；非交易时段市价单顺延至下一交易时段。',
  limitOrder: '限价单在价格满足条件时按现价成交（价格改善），否则进入待成交队列，可撤单。',
  fundCutoff:
    '场外基金每个交易日 15:00 前（含）提交按当日净值计算，之后或非交易日顺延至下一交易日。',
  fundConfirm: '场外基金 T+1 确认份额：申购在下一交易日确认并计入持仓，赎回资金下一交易日到账。',
  fundSubFee: 'A 类基金申购费 0.15% 从申购金额中扣除，C 类免申购费。',
  fundRedeemFee:
    '场外基金赎回按先进先出（FIFO）逐批计算：持有 ≤7 天 1.5%、≤30 天 0.75%、≤365 天 0.5%、≤730 天 0.25%、超过 730 天 0。',
};
