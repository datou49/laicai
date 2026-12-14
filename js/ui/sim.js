/**
 * 模拟盘视图（ui-sim）
 * - 实时账户：store('sim')，engine.createAccountState() 初始化
 * - 历史重演：store('simReplay') = { active, datasetId, cursor, account }
 * 导出：render(root, ctx) / unmount()
 */
import { store } from '../core/store.js';
import { takeParams } from '../core/nav.js';
import {
  fmtMoney,
  fmtPct,
  fmtShares,
  todayStr,
  nowTimeStr,
  formatDateTime,
  round2,
  roundTo,
  addDays,
  daysBetween,
  clamp,
} from '../core/util.js';
import { h, toast, openSheet, confirmDialog, spinner, emptyState } from './dom.js';
import {
  createAccountState,
  placeOrder,
  cancelOrder,
  processPendingOrders,
  rollover,
  settleFundOrders,
  subscribeFund,
  redeemFund,
  getPortfolio,
  marketNowContext,
  nextTradingDay,
} from '../sim/engine.js';
import {
  loadReplayDataset,
  getReplayDates,
  getReplayBars,
  getReplayQuote,
  getReplayEvents,
  findAsset as findReplayAsset,
} from '../sim/replay.js';
import { getQuotes, getFundProfile } from '../data/api.js';
import { ASSETS, REPLAY_IDS, findAsset as findCatalogAsset, searchAssets } from '../data/catalog.js';
import { renderCandleChart } from './chart.js';
import { DEFAULT_CONFIG } from '../sim/config.js';

/* ============================================================
   常量与模块级状态
   ============================================================ */

const REPLAY_META = {
  'cn-2015-crash': {
    title: '2015 年 A 股杠杆牛破裂',
    desc: '杠杆资金退潮，上证指数从高点快速回落，千股跌停频现。',
    icon: '📉',
    market: 'CN',
  },
  'cn-2024-924': {
    title: '2024 年 9·24 行情',
    desc: '一揽子增量政策发布，A 股与 ETF 放量快速上涨。',
    icon: '📈',
    market: 'CN',
  },
  'us-2020-covid': {
    title: '2020 年美股新冠冲击',
    desc: '新冠疫情冲击全球市场，美股十天内四次熔断后反弹。',
    icon: '🌍',
    market: 'US',
  },
};

const DEFAULT_TIERS = [
  { maxDays: 7, rate: 0.015 },
  { maxDays: 30, rate: 0.0075 },
  { maxDays: 365, rate: 0.005 },
  { maxDays: 730, rate: 0.0025 },
  { maxDays: Infinity, rate: 0 },
];

const FALLBACK_CONFIG = {
  cn: {
    commissionRate: 0.00025,
    minCommission: 5,
    stampDutyRate: 0.0005,
    transferFeeRate: 0.00001,
    lotSize: 100,
    priceLimits: { main: 0.1, gem: 0.2, star: 0.2, st: 0.05, bj: 0.3 },
  },
  us: { commissionRate: 0, minCommission: 0, lotSize: 1 },
  etf: { commissionRate: 0.00025, minCommission: 5, lotSize: 100 },
  fund: { cutoff: '15:00', confirmDays: 1, subRateA: 0.0015, subRateC: 0, redeemTiers: DEFAULT_TIERS },
};

let rootEl = null;
let ctxRef = null;
let refreshTimer = null;
let renderSeq = 0;

let liveState = null;
let liveMarket = 'CNY'; // 'CNY' | 'USD'
let liveQuotes = {}; // code -> { code, name, price, prevClose, changePct }
let liveProfiles = {}; // code -> { code, name, nav, navDate, ... }
let quotesUnavailable = false;
let lastLiveResult = null;

let activeSheet = null;
let sheetSeq = 0;

let replayDatasetRef = null;
let replayAssetKey = null;
let lastReplayResult = null;

/* ============================================================
   通用小工具
   ============================================================ */

function getCfg() {
  return DEFAULT_CONFIG && typeof DEFAULT_CONFIG === 'object' ? DEFAULT_CONFIG : FALLBACK_CONFIG;
}

function isNum(v) {
  return v != null && v !== '' && Number.isFinite(Number(v));
}

function upDownClass(v) {
  const n = Number(v) || 0;
  return n > 0 ? 'up' : n < 0 ? 'down' : 'flat';
}

function plainNum(n, digits = 2) {
  return String(roundTo(Number(n) || 0, digits));
}

function ratePct(rate, digits = 4) {
  const v = roundTo((Number(rate) || 0) * 100, digits);
  return `${v}%`;
}

function boardLabel(board) {
  const map = { main: '主板', gem: '创业板', star: '科创板', st: 'ST', bj: '北交所' };
  return map[board] || '主板';
}

function assetTypeLabel(a) {
  if (!a) return '';
  if (a.market === 'FUND' || a.type === 'fund') return `场外基金${a.shareClass ? ' ' + a.shareClass + '类' : ''}`;
  if (a.type === 'etf') return a.t0 ? 'ETF · T+0' : 'ETF';
  if (a.type === 'index') return '指数';
  if (a.market === 'US') return '美股';
  return boardLabel(a.board);
}

function fmtTs(v) {
  if (v == null || v === '') return '';
  if (typeof v === 'number') return formatDateTime(v);
  const d = new Date(v);
  if (!Number.isNaN(d.getTime())) return formatDateTime(d.getTime());
  return String(v);
}

function tsNum(v) {
  if (isNum(v)) return Number(v);
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : 0;
}

function kvRow(k, v, cls = '') {
  return h(
    'div',
    { class: 'kv' },
    h('span', { class: 'k' }, k),
    h('span', { class: `v num ${cls}`.trim() }, v),
  );
}

function safePortfolio(state, quotes) {
  try {
    const p = getPortfolio(state, quotes);
    if (p && typeof p === 'object') return p;
  } catch (e) {
    console.warn('[sim] getPortfolio failed', e);
  }
  return null;
}

function findCatalog(code) {
  if (code == null) return null;
  try {
    const a = findCatalogAsset(code);
    if (a) return a;
  } catch {
    /* ignore */
  }
  return (ASSETS || []).find((x) => x && (x.code === code || x.secid === code)) || null;
}

function findFundAsset(code, shareClass) {
  const list = (ASSETS || []).filter((a) => a && a.market === 'FUND' && a.code === code);
  if (shareClass) {
    const m = list.find((a) => a.shareClass === shareClass);
    if (m) return m;
  }
  return list[0] || findCatalog(code) || null;
}

function resolveAssetForPosition(pos, market) {
  const cat = findCatalog(pos.code) || findCatalog(pos.secid);
  if (cat) return cat;
  return {
    market: pos.market || (market === 'US' ? 'US' : 'CN'),
    secid: pos.secid || pos.code,
    code: pos.code,
    name: pos.name || pos.code,
    type: pos.type || 'stock',
    board: pos.board || 'main',
    currency: pos.market === 'US' || market === 'US' ? 'USD' : 'CNY',
    t0: pos.t0 === true,
  };
}

function resolveReplayAsset(codeOrKey) {
  const ds = replayDatasetRef;
  if (!ds) return null;
  try {
    const a = findReplayAsset(ds, codeOrKey);
    if (a) return a;
  } catch {
    /* ignore */
  }
  return (ds.assets || []).find((a) => a && (a.code === codeOrKey || a.key === codeOrKey || a.secid === codeOrKey)) || null;
}

function heldFundShares(state, code) {
  const fh = state && state.fundHoldings ? state.fundHoldings[code] : null;
  if (!fh || !Array.isArray(fh.lots)) return 0;
  return round2(fh.lots.reduce((s, l) => s + (Number(l && l.shares) || 0), 0));
}

/* ============================================================
   费率估算（仅用于下单前预览，成交以引擎为准）
   ============================================================ */

function lotSizeFor(asset) {
  const c = getCfg();
  if (!asset) return 100;
  if (asset.market === 'US') return Math.max(1, Math.floor(Number(c.us && c.us.lotSize) || 1));
  if (asset.type === 'etf') return Math.max(1, Math.floor(Number(c.etf && c.etf.lotSize) || 100));
  return Math.max(1, Math.floor(Number(c.cn && c.cn.lotSize) || 100));
}

function floorLot(q, lot) {
  const l = Math.max(1, Math.floor(Number(lot) || 1));
  const v = Number(q) || 0;
  if (!(v > 0)) return 0;
  return Math.floor((v + 1e-9) / l) * l;
}

function estimateStockFees(asset, side, amount) {
  const c = getCfg();
  const cn = c.cn || {};
  const us = c.us || {};
  const etf = c.etf || {};
  const amt = Math.max(0, Number(amount) || 0);
  let commission = 0;
  let stampDuty = 0;
  let transferFee = 0;
  if (asset.market === 'US') {
    commission = round2(Math.max(amt * (Number(us.commissionRate) || 0), Number(us.minCommission) || 0));
  } else if (asset.type === 'etf') {
    const r = isNum(etf.commissionRate) ? Number(etf.commissionRate) : 0.00025;
    const m = isNum(etf.minCommission) ? Number(etf.minCommission) : 5;
    commission = round2(Math.max(amt * r, m));
  } else {
    const r = isNum(cn.commissionRate) ? Number(cn.commissionRate) : 0.00025;
    const m = isNum(cn.minCommission) ? Number(cn.minCommission) : 5;
    const tr = isNum(cn.transferFeeRate) ? Number(cn.transferFeeRate) : 0.00001;
    const sd = isNum(cn.stampDutyRate) ? Number(cn.stampDutyRate) : 0.0005;
    commission = round2(Math.max(amt * r, m));
    transferFee = round2(amt * tr);
    if (side === 'sell') stampDuty = round2(amt * sd);
  }
  return { commission, stampDuty, transferFee, total: round2(commission + stampDuty + transferFee) };
}

function maxBuyQty(asset, price, cash) {
  const lot = lotSizeFor(asset);
  const p = Number(price);
  const c = Number(cash);
  if (!(p > 0) || !(c > 0)) return 0;
  let q = lot > 1 ? Math.floor(c / (p * lot)) * lot : Math.floor(c / p);
  let guard = 0;
  while (q > 0 && guard < 100) {
    const amt = round2(q * p);
    const fees = estimateStockFees(asset, 'buy', amt).total;
    if (amt + fees <= c + 1e-6) break;
    q -= lot;
    guard++;
  }
  return Math.max(0, q);
}

function priceLimitInfo(asset, prevClose) {
  if (!asset || asset.market !== 'CN' || asset.type !== 'stock') return null;
  const pc = Number(prevClose);
  if (!(pc > 0)) return null;
  const limits = (getCfg().cn && getCfg().cn.priceLimits) || {};
  const key = asset.board || 'main';
  const rate = isNum(limits[key]) ? Number(limits[key]) : isNum(limits.main) ? Number(limits.main) : 0.1;
  return { rate, up: round2(pc * (1 + rate)), down: round2(pc * (1 - rate)) };
}

function feeRuleHint(asset, side) {
  const c = getCfg();
  const cn = c.cn || {};
  const etf = c.etf || {};
  const us = c.us || {};
  if (asset.market === 'US') {
    const rate = Number(us.commissionRate) || 0;
    const min = Number(us.minCommission) || 0;
    return `费用：美股佣金 ${ratePct(rate, 3)}${min > 0 ? '（最低 ' + fmtMoney(min, { currency: 'USD' }) + '）' : '（$0）'}；1 股起买；T+1（次日可卖）；无涨跌停限制。`;
  }
  if (asset.type === 'etf') {
    const r = isNum(etf.commissionRate) ? Number(etf.commissionRate) : 0.00025;
    const m = isNum(etf.minCommission) ? Number(etf.minCommission) : 5;
    return `费用：佣金 ${ratePct(r)}（最低 ${fmtMoney(m, { digits: 0 })}），免印花税、免过户费；${asset.t0 ? 'T+0 交易，当日买入可卖' : 'T+1，当日买入次日可卖'}；100 份整数倍。`;
  }
  const r = isNum(cn.commissionRate) ? Number(cn.commissionRate) : 0.00025;
  const m = isNum(cn.minCommission) ? Number(cn.minCommission) : 5;
  const tr = isNum(cn.transferFeeRate) ? Number(cn.transferFeeRate) : 0.00001;
  const sd = isNum(cn.stampDutyRate) ? Number(cn.stampDutyRate) : 0.0005;
  return `费用：佣金 ${ratePct(r)}（最低 ${fmtMoney(m, { digits: 0 })}）+ 过户费 ${ratePct(tr, 4)}${side === 'sell' ? ` + 印花税 ${ratePct(sd, 4)}（仅卖出）` : ''}；T+1，当日买入次日可卖；100 股整数倍。`;
}

function isWeekdayDate(dateStr) {
  const parts = String(dateStr || '')
    .split('-')
    .map(Number);
  if (parts.length < 3 || !parts[0] || !parts[1] || !parts[2]) return false;
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  const wd = d.getDay();
  return wd >= 1 && wd <= 5;
}

function fallbackNextTradingDay(dateStr) {
  let d = dateStr;
  for (let i = 0; i < 10; i++) {
    d = addDays(d, 1);
    if (isWeekdayDate(d)) return d;
  }
  return d;
}

function nextTrading(dateStr) {
  try {
    const d = nextTradingDay(dateStr);
    if (d) return d;
  } catch {
    /* ignore */
  }
  return fallbackNextTradingDay(dateStr);
}

function fundTradeDate(today, time) {
  const cutoff = (getCfg().fund && getCfg().fund.cutoff) || '15:00';
  if (isWeekdayDate(today) && String(time) <= String(cutoff)) return today;
  return nextTrading(today);
}

function estimateRedeem(asset, shares, state, tradeDate, nav) {
  const fh = state && state.fundHoldings ? state.fundHoldings[asset.code] : null;
  const lots = fh && Array.isArray(fh.lots) ? fh.lots : [];
  const tiers = (getCfg().fund && Array.isArray(getCfg().fund.redeemTiers) && getCfg().fund.redeemTiers.length
    ? getCfg().fund.redeemTiers
    : DEFAULT_TIERS
  )
    .slice()
    .sort((a, b) => (Number(a.maxDays) || 0) - (Number(b.maxDays) || 0));
  let remaining = Number(shares) || 0;
  let consumed = 0;
  let fee = 0;
  for (const lot of lots) {
    if (remaining <= 1e-9) break;
    const ls = Number(lot && lot.shares) || 0;
    const take = Math.min(remaining, ls);
    if (!(take > 0)) continue;
    const days = daysBetween(lot.buyDate, tradeDate);
    const tier = tiers.find((t) => days <= t.maxDays) || tiers[tiers.length - 1] || { rate: 0 };
    fee += take * nav * (Number(tier.rate) || 0);
    remaining -= take;
    consumed += take;
  }
  fee = round2(fee);
  const gross = round2(consumed * nav);
  return { fee, proceeds: round2(gross - fee), gross, consumed };
}

/* ============================================================
   实时账户状态与行情
   ============================================================ */

function isValidState(st) {
  return !!(st && typeof st === 'object' && st.accounts && st.accounts.CNY && st.accounts.USD);
}

function normalizeStateShape(st) {
  let s = st;
  if (!s.fundHoldings || typeof s.fundHoldings !== 'object') s = { ...s, fundHoldings: {} };
  if (!Array.isArray(s.fundOrders)) s = { ...s, fundOrders: [] };
  if (!Array.isArray(s.orders)) s = { ...s, orders: [] };
  if (!Array.isArray(s.trades)) s = { ...s, trades: [] };
  for (const k of ['CNY', 'USD']) {
    if (!s.accounts[k].positions || typeof s.accounts[k].positions !== 'object') {
      s = { ...s, accounts: { ...s.accounts, [k]: { ...s.accounts[k], positions: {} } } };
    }
  }
  return s;
}

function applySettle(state, today) {
  try {
    const out = settleFundOrders(state, today);
    if (out && out.state && isValidState(out.state)) return out.state;
    if (isValidState(out)) return out;
    if (out && out.state && out.state.accounts) return out.state;
    if (out && out.accounts) return out;
  } catch (e) {
    console.warn('[sim] settleFundOrders failed', e);
  }
  return state;
}

/** T+1 解冻：按各市场当地日期把昨日及更早买入的持仓置为可用 */
function applyLiveRollovers(state) {
  let s = state;
  for (const market of ['CN', 'US']) {
    try {
      const m = marketNowContext(market);
      if (!m || !m.date) continue;
      const next = rollover(s, market, m.date);
      if (isValidState(next)) s = next;
    } catch (e) {
      console.warn('[sim] rollover failed', market, e);
    }
  }
  return s;
}

function loadLiveState() {
  let st = store.get('sim', null);
  if (!isValidState(st)) st = createAccountState();
  st = normalizeStateShape(st);
  let next = applySettle(st, todayStr());
  next = applyLiveRollovers(next);
  store.set('sim', next);
  return next;
}

function safeLiveStateRead() {
  const st = store.get('sim', null);
  if (isValidState(st)) return st;
  return liveState && isValidState(liveState) ? liveState : null;
}

function normalizeQuote(q) {
  const price = Number(q.price);
  const prevClose = isNum(q.prevClose) && Number(q.prevClose) > 0 ? Number(q.prevClose) : price;
  return {
    ...q,
    price,
    prevClose,
    changePct: prevClose > 0 ? (price - prevClose) / prevClose : 0,
  };
}

/** 取某标的当前报价：重演用当日收盘，实时用最新报价；无有效报价返回 null */
function currentQuoteFor(asset, cfg) {
  if (!asset) return null;
  if (asset.market === 'FUND' || asset.type === 'fund') return null;
  if (cfg && cfg.mode === 'replay') {
    if (!cfg.dataset || !cfg.date) return null;
    let q = null;
    try {
      q = getReplayQuote(cfg.dataset, asset.key || asset.code, cfg.date);
    } catch {
      q = null;
    }
    if (!q) return null;
    const price = Number(q.price != null ? q.price : q.close);
    if (!(price > 0)) return null;
    const prevRaw = q.prevClose != null ? q.prevClose : q.pc;
    const prevClose = Number(prevRaw) > 0 ? Number(prevRaw) : price;
    return { price, prevClose, changePct: prevClose > 0 ? (price - prevClose) / prevClose : 0, raw: q };
  }
  const q = liveQuotes[asset.code];
  if (!q || !(Number(q.price) > 0)) return null;
  const price = Number(q.price);
  const prevClose = Number(q.prevClose) > 0 ? Number(q.prevClose) : price;
  return { price, prevClose, changePct: prevClose > 0 ? (price - prevClose) / prevClose : 0 };
}

function buildPortfolioQuotes(quotes, profiles) {
  const out = {};
  for (const [code, q] of Object.entries(quotes || {})) {
    if (q && Number(q.price) > 0) out[code] = { price: Number(q.price) };
  }
  for (const [code, p] of Object.entries(profiles || {})) {
    if (p && Number(p.nav) > 0) out['FUND:' + code] = { nav: Number(p.nav) };
  }
  return out;
}

async function refreshQuotes(state) {
  const assetMap = new Map();
  for (const accKey of ['CNY', 'USD']) {
    const acc = state && state.accounts ? state.accounts[accKey] : null;
    const positions = acc && acc.positions ? Object.values(acc.positions) : [];
    for (const pos of positions) {
      if (!pos || !(Number(pos.qty) > 0)) continue;
      const market = pos.market || (accKey === 'USD' ? 'US' : 'CN');
      const asset = findCatalog(pos.code) || findCatalog(pos.secid) || {
        market,
        secid: pos.secid || pos.code,
        code: pos.code,
        name: pos.name || pos.code,
        type: pos.type || 'stock',
        board: pos.board || 'main',
        currency: accKey === 'USD' ? 'USD' : 'CNY',
      };
      if (!assetMap.has(asset.code)) assetMap.set(asset.code, asset);
    }
  }
  // 自选：各市场前 3 只股票/ETF
  for (const market of ['CN', 'US']) {
    const list = (ASSETS || []).filter((a) => a && a.market === market && a.type !== 'fund' && a.type !== 'index').slice(0, 3);
    for (const a of list) if (!assetMap.has(a.code)) assetMap.set(a.code, a);
  }
  const assets = [...assetMap.values()];
  let failed = false;
  if (assets.length) {
    try {
      const res = await getQuotes(assets);
      let got = 0;
      if (res && typeof res === 'object') {
        for (const a of assets) {
          const raw = res[a.code];
          if (raw && Number(raw.price) > 0) {
            liveQuotes[a.code] = normalizeQuote(raw);
            got++;
          }
        }
        if (got === 0) failed = true;
      } else {
        failed = true;
      }
    } catch (e) {
      console.warn('[sim] getQuotes failed', e);
      failed = true;
    }
  }
  // 持仓场外基金净值
  const fundCodes = state && state.fundHoldings ? Object.keys(state.fundHoldings).filter((code) => heldFundShares(state, code) > 0) : [];
  if (fundCodes.length) {
    const settled = await Promise.allSettled(
      fundCodes.map(async (code) => {
        const p = await getFundProfile(code);
        if (!p || !(Number(p.nav) > 0)) throw new Error('净值缺失');
        liveProfiles[code] = { ...p, nav: Number(p.nav) };
        return p;
      }),
    );
    if (settled.some((r) => r.status === 'rejected')) failed = true;
  }
  quotesUnavailable = failed;
}

/** 处理实时账户的挂单（非交易时段下的市价单 / 未触发的限价单） */
async function processLivePending() {
  const state = loadLiveState();
  const pending = (state.orders || []).filter((o) => o && o.status === 'pending');
  if (!pending.length) return state;
  const ctxList = [];
  const seen = new Set();
  for (const o of pending) {
    if (!o || !o.code || seen.has(o.code)) continue;
    const q = liveQuotes[o.code];
    if (!q || !(Number(q.price) > 0)) continue;
    let m = null;
    try {
      m = marketNowContext(o.market === 'US' ? 'US' : 'CN');
    } catch {
      m = null;
    }
    if (!m) continue;
    seen.add(o.code);
    ctxList.push({
      code: o.code,
      date: m.date,
      time: m.time,
      inSession: !!m.inSession,
      quote: { price: Number(q.price), prevClose: Number(q.prevClose) > 0 ? Number(q.prevClose) : Number(q.price) },
    });
  }
  if (!ctxList.length) return state;
  try {
    const out = processPendingOrders(state, ctxList);
    if (out && out.state && isValidState(out.state)) {
      const before = new Map((state.orders || []).map((o) => [o.id, o.status]));
      const filledCount = (out.state.orders || []).filter((o) => o && o.status === 'filled' && before.get(o.id) === 'pending').length;
      store.set('sim', out.state);
      if (filledCount > 0) toast(`有 ${filledCount} 笔挂单已成交`, 'success');
      return out.state;
    }
  } catch (e) {
    console.warn('[sim] processPendingOrders failed', e);
  }
  return state;
}

/* ============================================================
   结果卡片 / 委托 / 成交记录
   ============================================================ */

function normalizeResultStatus(result) {
  if (!result) return 'rejected';
  if (result.status === 'filled' || result.status === 'pending' || result.status === 'rejected') return result.status;
  if (result.ok === false) return 'rejected';
  const os = result.order && result.order.status;
  if (os === 'done' || os === 'filled') return 'filled';
  if (os === 'pending') return 'pending';
  if (os === 'rejected' || os === 'cancelled') return 'rejected';
  return result.ok ? 'filled' : 'rejected';
}

function showResultToast(result) {
  const status = normalizeResultStatus(result);
  const msg = (result && result.message) || (status === 'filled' ? '已成交' : status === 'pending' ? '委托已提交，待成交' : '委托被拒绝');
  if (status === 'rejected') toast(msg, 'error', 3000);
  else if (status === 'filled') toast(msg, 'success');
  else toast(msg, 'info');
}

function buildResultDetails(result) {
  const order = (result && result.order) || {};
  const input = (result && result._input) || {};
  const isFund = result && (result._kind === 'fund' || order.action === 'subscribe' || order.action === 'redeem');
  const rows = [];
  if (isFund) {
    const isSub = (order.action || input.action || (result && result._action) || 'subscribe') === 'subscribe';
    const cur = 'CNY';
    const nav = isNum(order.nav) ? Number(order.nav) : null;
    const fee = isNum(order.fee) ? Number(order.fee) : null;
    if (isSub) {
      const amt = isNum(order.amount) ? Number(order.amount) : isNum(input.amount) ? Number(input.amount) : null;
      if (amt != null) rows.push(kvRow('申购金额', fmtMoney(amt, { currency: cur })));
      if (fee != null) rows.push(kvRow('申购费', fmtMoney(fee, { currency: cur })));
      if (amt != null && fee != null && nav > 0) rows.push(kvRow('预计确认份额', fmtShares(round2((amt - fee) / nav))));
    } else {
      const sh = isNum(order.shares) ? Number(order.shares) : isNum(input.shares) ? Number(input.shares) : null;
      if (sh != null) rows.push(kvRow('赎回份额', fmtShares(sh)));
      if (fee != null) rows.push(kvRow('赎回费', fmtMoney(fee, { currency: cur })));
      if (isNum(order.proceeds)) rows.push(kvRow('预计到账', fmtMoney(Number(order.proceeds), { currency: cur })));
    }
    if (nav != null) rows.push(kvRow('成交净值', `${fmtMoney(nav, { digits: 4 })}${order.navDate ? '（' + order.navDate + '）' : ''}`));
    const sc = order.shareClass || input.shareClass;
    if (sc) rows.push(kvRow('份额类别', sc + ' 类'));
    if (order.tradeDate) rows.push(kvRow('交易日期', order.tradeDate));
    if (order.confirmDate) rows.push(kvRow('确认日期', order.confirmDate));
    if (order.id) rows.push(kvRow('订单编号', order.id));
    return rows;
  }
  const cur = (order.market || input.market) === 'US' ? 'USD' : 'CNY';
  const side = (order.side || input.side) === 'sell' ? 'sell' : 'buy';
  const orderType = order.orderType || input.orderType || 'market';
  const qty = isNum(order.qty) ? Number(order.qty) : isNum(input.qty) ? Number(input.qty) : null;
  if (qty != null) {
    rows.push(kvRow('委托数量', `${fmtShares(qty)} 股 · ${side === 'sell' ? '卖出' : '买入'} · ${orderType === 'limit' ? '限价' : '市价'}`));
  }
  if (isNum(order.fillPrice)) {
    rows.push(kvRow('成交价', fmtMoney(Number(order.fillPrice), { currency: cur })));
    if (isNum(order.amount)) rows.push(kvRow('成交金额', fmtMoney(Number(order.amount), { currency: cur })));
  } else if (orderType === 'limit' && isNum(order.limitPrice != null ? order.limitPrice : input.limitPrice)) {
    const lp = Number(order.limitPrice != null ? order.limitPrice : input.limitPrice);
    rows.push(kvRow('委托价', fmtMoney(lp, { currency: cur })));
    if (qty != null) rows.push(kvRow('预估金额', fmtMoney(round2(qty * lp), { currency: cur })));
  } else {
    rows.push(kvRow('委托价', '市价'));
  }
  const fees = order.fees || {};
  if (isNum(fees.total) || isNum(fees.commission) || isNum(fees.stampDuty) || isNum(fees.transferFee)) {
    const total = isNum(fees.total)
      ? Number(fees.total)
      : round2((Number(fees.commission) || 0) + (Number(fees.stampDuty) || 0) + (Number(fees.transferFee) || 0));
    rows.push(kvRow('佣金', fmtMoney(Number(fees.commission) || 0, { currency: cur })));
    if (isNum(fees.transferFee)) rows.push(kvRow('过户费', fmtMoney(Number(fees.transferFee), { currency: cur })));
    if (isNum(fees.stampDuty)) rows.push(kvRow('印花税', fmtMoney(Number(fees.stampDuty), { currency: cur })));
    rows.push(kvRow('费用合计', fmtMoney(total, { currency: cur })));
  }
  const rp = result && result.trade && isNum(result.trade.realizedPnl) ? Number(result.trade.realizedPnl) : null;
  if (rp != null) rows.push(kvRow('实现盈亏', fmtMoney(rp, { currency: cur, sign: true }), upDownClass(rp)));
  if (order.createdAt != null) rows.push(kvRow('委托时间', fmtTs(order.createdAt)));
  if (order.filledAt != null) rows.push(kvRow('成交时间', fmtTs(order.filledAt)));
  return rows;
}

function buildResultCard(result) {
  if (!result) return null;
  const status = normalizeResultStatus(result);
  const order = result.order || {};
  const isFund = result._kind === 'fund' || order.action === 'subscribe' || order.action === 'redeem';
  const label = status === 'rejected' ? '被拒绝' : isFund ? (status === 'pending' ? '待确认' : '已确认') : status === 'filled' ? '已成交' : status === 'pending' ? '待成交' : status;
  const icon = status === 'rejected' ? '✕' : status === 'pending' ? '⏳' : '✓';
  const cls = status === 'rejected' ? 'rejected' : status === 'pending' ? 'pending' : 'filled';
  const ruleNotes = Array.isArray(result.ruleNotes) && result.ruleNotes.length
    ? result.ruleNotes
    : Array.isArray(order.ruleNotes)
      ? order.ruleNotes
      : [];
  const message = result.message || (status === 'rejected' ? '委托被拒绝' : status === 'pending' ? (isFund ? '申请已提交，待确认' : '委托已提交，待成交') : '委托已成交');
  const details = buildResultDetails(result);
  const market = (order.market || (result._input && result._input.market)) === 'US' ? 'US' : 'CN';
  return h(
    'div',
    { class: `card sim-result sim-result-${cls}`, dataset: { market } },
    h(
      'div',
      { class: 'sim-result-head' },
      h('span', { class: `sim-result-badge sim-result-badge-${cls}` }, `${icon} ${label}`),
      h('span', { class: 'tiny muted num' }, result._at ? formatDateTime(result._at) : ''),
    ),
    h('div', { class: 'sim-result-msg' }, message),
    details.length ? h('div', { class: 'sim-result-kv' }, details) : null,
    ruleNotes.length
      ? h(
          'div',
          { class: 'sim-result-rules' },
          h('div', { class: 'tiny semibold muted' }, '规则说明'),
          h('ul', {}, ruleNotes.map((n) => h('li', {}, String(n)))),
        )
      : null,
  );
}

function buildPendingStockOrder(o) {
  const cur = o.market === 'US' ? 'USD' : 'CNY';
  const typeText = o.orderType === 'limit' ? `限价 ${fmtMoney(Number(o.limitPrice) || 0, { currency: cur })}` : '市价';
  return h(
    'div',
    { class: 'sim-order', dataset: { market: o.market === 'US' ? 'US' : 'CN' } },
    h(
      'div',
      { class: 'sim-order-row' },
      h(
        'div',
        { class: 'row gap-4 grow sim-order-main' },
        h('span', { class: `tag ${o.side === 'sell' ? 'tag-green' : 'tag-brand'}` }, o.side === 'sell' ? '卖出' : '买入'),
        h('span', { class: 'semibold ellipsis' }, o.name || o.code || ''),
        h('span', { class: 'tiny muted mono' }, o.code || ''),
      ),
      h('button', { type: 'button', class: 'btn btn-xs btn-ghost', onclick: () => handleCancelOrder(o.id) }, '撤单'),
    ),
    h('div', { class: 'tiny muted num sim-order-meta' }, `待成交 · ${typeText} · ${fmtShares(o.qty)} 股 · ${fmtTs(o.createdAt)}`),
    o.message ? h('div', { class: 'tiny muted sim-order-msg' }, o.message) : null,
  );
}

function buildPendingFundOrder(o) {
  const isSub = o.action === 'subscribe';
  const nav = Number(o.nav) || 0;
  const fee = Number(o.fee) || 0;
  let meta;
  if (isSub) {
    const amt = Number(o.amount) || 0;
    const estShares = isNum(o.shares) ? Number(o.shares) : nav > 0 ? round2((amt - fee) / nav) : null;
    meta = `申购 ${fmtMoney(amt)} · 净值 ${fmtMoney(nav, { digits: 4 })}${o.navDate ? '（' + o.navDate + '）' : ''}${estShares != null ? ' · 份额 ' + fmtShares(estShares) : ''}`;
  } else {
    meta = `赎回 ${fmtShares(o.shares)} 份 · 净值 ${fmtMoney(nav, { digits: 4 })} · 预计到账 ${fmtMoney(Number(o.proceeds) || 0)}`;
  }
  return h(
    'div',
    { class: 'sim-order', dataset: { market: 'CN' } },
    h(
      'div',
      { class: 'sim-order-row' },
      h(
        'div',
        { class: 'row gap-4 grow sim-order-main' },
        h('span', { class: `tag ${isSub ? 'tag-brand' : 'tag-green'}` }, isSub ? '申购' : '赎回'),
        h('span', { class: 'semibold ellipsis' }, o.name || o.code || ''),
        h('span', { class: 'tiny muted mono' }, o.code || ''),
      ),
      h('span', { class: 'tag tag-gold' }, '待确认 T+1'),
    ),
    h('div', { class: 'tiny muted num sim-order-meta' }, meta),
    h('div', { class: 'tiny muted num sim-order-meta' }, `交易日期 ${o.tradeDate || '--'} · 确认日期 ${o.confirmDate || '--'} · 费用 ${fmtMoney(fee)}`),
  );
}

function buildOrdersCard(state) {
  const stockPending = (state.orders || []).filter((o) => o && o.status === 'pending').sort((a, b) => tsNum(b.createdAt) - tsNum(a.createdAt));
  const fundPending = (state.fundOrders || []).filter((o) => o && o.status === 'pending').sort((a, b) => tsNum(b.createdAt) - tsNum(a.createdAt));
  const nodes = [];
  for (const o of stockPending) nodes.push(buildPendingStockOrder(o));
  for (const o of fundPending) nodes.push(buildPendingFundOrder(o));
  return h('div', { class: 'card sim-orders-card' }, nodes.length ? nodes : h('div', { class: 'sim-hint-row' }, '暂无未成交委托'));
}

function buildTradeHistoryItem(t) {
  const cur = t.market === 'US' ? 'USD' : 'CNY';
  const side = t.side === 'sell' ? 'sell' : 'buy';
  const fees = t.fees || {};
  const feeTotal = isNum(fees.total)
    ? Number(fees.total)
    : round2((Number(fees.commission) || 0) + (Number(fees.stampDuty) || 0) + (Number(fees.transferFee) || 0));
  const price = isNum(t.fillPrice) ? Number(t.fillPrice) : isNum(t.price) ? Number(t.price) : null;
  const notes = Array.isArray(t.ruleNotes) ? t.ruleNotes : [];
  const details = [];
  if (isNum(t.amount)) details.push(kvRow('成交金额', fmtMoney(Number(t.amount), { currency: cur })));
  if (isNum(fees.commission)) details.push(kvRow('佣金', fmtMoney(Number(fees.commission), { currency: cur })));
  if (isNum(fees.transferFee) && Number(fees.transferFee) > 0) details.push(kvRow('过户费', fmtMoney(Number(fees.transferFee), { currency: cur })));
  if (isNum(fees.stampDuty) && Number(fees.stampDuty) > 0) details.push(kvRow('印花税', fmtMoney(Number(fees.stampDuty), { currency: cur })));
  if (isNum(fees.total) || isNum(fees.commission) || isNum(fees.stampDuty) || isNum(fees.transferFee)) {
    details.push(kvRow('费用合计', fmtMoney(feeTotal, { currency: cur })));
  }
  if (side === 'sell' && isNum(t.realizedPnl)) {
    const rp = Number(t.realizedPnl);
    details.push(kvRow('实现盈亏', fmtMoney(rp, { currency: cur, sign: true }), upDownClass(rp)));
  }
  if (t.filledAt != null) details.push(kvRow('成交时间', fmtTs(t.filledAt)));
  return h(
    'details',
    { class: 'sim-order-item', dataset: { market: cur === 'USD' ? 'US' : 'CN' } },
    h(
      'summary',
      { class: 'sim-order-summary' },
      h(
        'span',
        { class: 'sim-order-sum-left' },
        h('span', { class: `tag ${side === 'sell' ? 'tag-green' : 'tag-brand'}` }, side === 'sell' ? '卖出' : '买入'),
        h(
          'span',
          { class: 'sim-order-name' },
          h('span', { class: 'semibold ellipsis' }, t.name || t.code || ''),
          h('span', { class: 'tiny muted mono' }, ' ' + (t.code || '')),
        ),
      ),
      h(
        'span',
        { class: 'sim-order-sum-right' },
        h('span', { class: 'num small semibold' }, `${fmtShares(t.qty)} 股 @ ${price != null ? fmtMoney(price, { currency: cur }) : '--'}`),
        h('span', { class: 'tiny muted num' }, fmtTs(t.filledAt != null ? t.filledAt : t.createdAt)),
      ),
      h('span', { class: 'sim-caret' }, '▸'),
    ),
    h(
      'div',
      { class: 'sim-order-detail' },
      details,
      notes.length
        ? h(
            'div',
            { class: 'sim-rules' },
            h('div', { class: 'tiny semibold muted' }, '规则说明'),
            h('ul', { class: 'sim-rules-list' }, notes.map((n) => h('li', {}, String(n)))),
          )
        : null,
    ),
  );
}

function buildFundHistoryItem(o) {
  const isSub = o.action === 'subscribe';
  const nav = Number(o.nav) || 0;
  const fee = Number(o.fee) || 0;
  const details = [];
  if (isSub) {
    const amt = Number(o.amount) || 0;
    details.push(kvRow('申购金额', fmtMoney(amt)));
    details.push(kvRow('申购费', fmtMoney(fee)));
    if (isNum(o.shares)) details.push(kvRow('确认份额', fmtShares(Number(o.shares))));
    else if (nav > 0) details.push(kvRow('确认份额', fmtShares(round2((amt - fee) / nav))));
  } else {
    details.push(kvRow('赎回份额', fmtShares(o.shares)));
    details.push(kvRow('赎回费', fmtMoney(fee)));
    if (isNum(o.proceeds)) details.push(kvRow('到账金额', fmtMoney(Number(o.proceeds))));
  }
  details.push(kvRow('成交净值', `${fmtMoney(nav, { digits: 4 })}${o.navDate ? '（' + o.navDate + '）' : ''}`));
  details.push(kvRow('交易日期', o.tradeDate || '--'));
  details.push(kvRow('确认日期', o.confirmDate || '--'));
  if (o.shareClass) details.push(kvRow('份额类别', o.shareClass + ' 类'));
  const notes = Array.isArray(o.ruleNotes) ? o.ruleNotes : [];
  return h(
    'details',
    { class: 'sim-order-item' },
    h(
      'summary',
      { class: 'sim-order-summary' },
      h(
        'span',
        { class: 'sim-order-sum-left' },
        h('span', { class: `tag ${isSub ? 'tag-brand' : 'tag-green'}` }, isSub ? '申购' : '赎回'),
        h(
          'span',
          { class: 'sim-order-name' },
          h('span', { class: 'semibold ellipsis' }, o.name || o.code || ''),
          h('span', { class: 'tiny muted mono' }, ' ' + (o.code || '')),
        ),
      ),
      h(
        'span',
        { class: 'sim-order-sum-right' },
        h('span', { class: 'num small semibold' }, isSub ? fmtMoney(Number(o.amount) || 0) : `${fmtShares(o.shares)} 份`),
        h('span', { class: 'tiny muted num' }, fmtTs(o.createdAt)),
      ),
      h('span', { class: 'sim-caret' }, '▸'),
    ),
    h(
      'div',
      { class: 'sim-order-detail' },
      details,
      o.message ? h('div', { class: 'tiny muted sim-order-msg' }, String(o.message)) : null,
      notes.length
        ? h(
            'div',
            { class: 'sim-rules' },
            h('div', { class: 'tiny semibold muted' }, '规则说明'),
            h('ul', { class: 'sim-rules-list' }, notes.map((n) => h('li', {}, String(n)))),
          )
        : null,
      h('div', { class: 'tiny muted sim-order-done' }, '已确认 ' + (o.confirmDate || '')),
    ),
  );
}

function buildHistoryCard(state) {
  const trades = (state.trades || []).filter(Boolean).map((t) => ({ kind: 'trade', ts: tsNum(t.filledAt != null ? t.filledAt : t.createdAt), data: t }));
  const funds = (state.fundOrders || []).filter((o) => o && o.status === 'done').map((o) => ({ kind: 'fund', ts: tsNum(o.createdAt), data: o }));
  const items = [...trades, ...funds].sort((a, b) => b.ts - a.ts).slice(0, 10);
  return h(
    'div',
    { class: 'card sim-orders-card' },
    items.length ? items.map((it) => (it.kind === 'trade' ? buildTradeHistoryItem(it.data) : buildFundHistoryItem(it.data))) : h('div', { class: 'sim-hint-row' }, '暂无成交记录'),
  );
}

async function handleCancelOrder(orderId) {
  if (!orderId) return;
  const sess = getReplaySession();
  const isReplay = !!sess;
  const state = isReplay ? sess.account : loadLiveState();
  if (!state || !isValidState(state)) {
    toast('账户状态异常，无法撤单', 'error');
    return;
  }
  let out;
  try {
    out = cancelOrder(state, orderId);
  } catch (e) {
    console.error('[sim] cancelOrder failed', e);
    toast('撤单失败：' + (e && e.message ? e.message : '未知错误'), 'error');
    return;
  }
  const next = out && out.state && out.state.accounts ? out.state : state;
  const res = (out && out.result) || {};
  const failed = res.ok === false || (res.order && res.order.status === 'rejected');
  if (isReplay) {
    const fresh = getReplaySession() || sess;
    fresh.account = next;
    store.set('simReplay', fresh);
    repaintReplayFromStore();
  } else {
    store.set('sim', next);
    liveState = next;
    paintLive();
  }
  if (failed) toast(res.message || '撤单失败', 'error');
  else toast(res.message || '已撤单', 'success');
}

/* ============================================================
   账户卡 / 持仓 / 自选
   ============================================================ */

function accountCell(label, value, sub, cls) {
  return h(
    'div',
    { class: 'sim-account-cell' },
    h('span', { class: 'sim-account-k' }, label),
    h('span', { class: `sim-account-v num ${cls || ''}`.trim() }, value),
    sub ? h('span', { class: 'sim-account-sub' }, sub) : null,
  );
}

function buildAccountCard({ portfolio, curKey, market, showSeg, onSwitch, title, extraTag }) {
  const p = (portfolio && portfolio[curKey]) || {};
  const currency = curKey === 'USD' ? 'USD' : 'CNY';
  const total = isNum(p.totalAssets) ? Number(p.totalAssets) : 0;
  const cash = isNum(p.cash) ? Number(p.cash) : 0;
  const fundValue = isNum(p.fundValue) ? Number(p.fundValue) : 0;
  const holdings = round2(total - cash);
  const unrealized = Number(p.unrealizedPnl) || 0;
  const realized = Number(p.realizedPnl) || 0;
  const children = [];
  if (showSeg) {
    children.push(
      h(
        'div',
        { class: 'seg sim-account-seg' },
        h('button', { type: 'button', class: curKey === 'CNY' ? 'active' : '', onclick: () => onSwitch && onSwitch('CNY') }, '人民币账户'),
        h('button', { type: 'button', class: curKey === 'USD' ? 'active' : '', onclick: () => onSwitch && onSwitch('USD') }, '美元账户'),
      ),
    );
  }
  children.push(
    h(
      'div',
      { class: 'sim-account-label' },
      h('span', { class: 'tiny muted' }, title || (curKey === 'USD' ? '美元账户' : '人民币账户')),
      extraTag || h('span', { class: 'tiny muted' }, `总资产（${currency}）`),
    ),
  );
  children.push(h('div', { class: 'sim-total num' }, fmtMoney(total, { currency })));
  children.push(
    h(
      'div',
      { class: 'sim-account-grid' },
      accountCell('可用现金', fmtMoney(cash, { currency })),
      accountCell('持仓市值', fmtMoney(holdings, { currency }), fundValue > 0 ? `含基金 ${fmtMoney(fundValue, { currency })}` : null),
      accountCell('浮动盈亏', fmtMoney(unrealized, { currency, sign: true }), null, upDownClass(unrealized)),
      accountCell('已实现盈亏', fmtMoney(realized, { currency, sign: true }), null, upDownClass(realized)),
    ),
  );
  return h('div', { class: 'card sim-account', dataset: { market } }, ...children);
}

function buildStockHolding(pos, currency, market, opts = {}) {
  const asset = opts.mode === 'replay' ? resolveReplayAsset(pos.code) : resolveAssetForPosition(pos, market);
  const pnl = Number(pos.unrealizedPnl) || 0;
  const price = Number(pos.price);
  const avgCost = Number(pos.avgCost) || 0;
  const pct = isNum(pos.pnlPct) ? Number(pos.pnlPct) : avgCost > 0 && Number.isFinite(price) ? (price - avgCost) / avgCost : 0;
  const priceKnown = isNum(pos.price) && Number(pos.price) > 0;
  const typeText = asset && asset.type === 'etf' ? 'ETF' : '股票';
  return h(
    'div',
    { class: 'sim-holding' },
    h(
      'div',
      { class: 'sim-holding-top' },
      h(
        'div',
        { class: 'sim-holding-id' },
        h(
          'div',
          { class: 'row gap-4 wrap' },
          h('span', { class: 'semibold ellipsis' }, pos.name || (asset && asset.name) || pos.code),
          h('span', { class: 'tiny muted mono' }, pos.code || ''),
          h('span', { class: 'tag' }, typeText),
        ),
        h('div', { class: 'tiny muted num' }, `成本 ${fmtMoney(avgCost, { currency })}`),
      ),
      h(
        'div',
        { class: 'sim-holding-price text-right' },
        h('div', { class: 'num bold' }, priceKnown ? fmtMoney(price, { currency }) : '--'),
        h('div', { class: `tiny num ${upDownClass(pnl)}` }, `${fmtMoney(pnl, { currency, sign: true })} (${fmtPct(pct)})`),
      ),
    ),
    h(
      'div',
      { class: 'sim-holding-bottom' },
      h(
        'div',
        { class: 'tiny muted num' },
        `持有 ${fmtShares(pos.qty)} / 可用 ${fmtShares(pos.availableQty != null ? pos.availableQty : pos.qty)} · 市值 `,
        h('span', { class: 'semibold' }, fmtMoney(Number(pos.marketValue) || 0, { currency })),
      ),
      h(
        'div',
        { class: 'sim-holding-actions' },
        h('button', { type: 'button', class: 'chip sim-chip-buy', onclick: () => openTradeForAsset(asset, 'buy', opts) }, '买入'),
        h('button', { type: 'button', class: 'chip sim-chip-sell', onclick: () => openTradeForAsset(asset, 'sell', opts) }, '卖出'),
      ),
    ),
  );
}

function buildFundHolding(f, state, currency) {
  const code = f.code;
  const fh = state && state.fundHoldings ? state.fundHoldings[code] : null;
  const shareClass = (fh && fh.shareClass) || '';
  const prof = liveProfiles[code];
  const nav = Number(f.nav) || (prof ? Number(prof.nav) : 0) || 0;
  const navDate = prof && prof.navDate ? prof.navDate : '';
  const pnl = Number(f.unrealizedPnl) || 0;
  const cost = Number(f.cost) || 0;
  const pct = cost > 0 ? pnl / cost : 0;
  const baseAsset = findFundAsset(code, shareClass) || {
    code,
    name: f.name || code,
    market: 'FUND',
    type: 'fund',
    shareClass: shareClass || 'A',
    currency: 'CNY',
  };
  const asset = { ...baseAsset, shareClass: shareClass || baseAsset.shareClass || 'A', name: f.name || baseAsset.name || code };
  return h(
    'div',
    { class: 'sim-holding sim-holding-fund' },
    h(
      'div',
      { class: 'sim-holding-top' },
      h(
        'div',
        { class: 'sim-holding-id' },
        h(
          'div',
          { class: 'row gap-4 wrap' },
          h('span', { class: 'semibold ellipsis' }, f.name || code),
          h('span', { class: 'tiny muted mono' }, code),
          h('span', { class: 'tag tag-gold' }, `场外基金${shareClass ? ' ' + shareClass + '类' : ''}`),
        ),
        h('div', { class: 'tiny muted num' }, `净值 ${nav > 0 ? fmtMoney(nav, { currency, digits: 4 }) : '--'}${navDate ? ' · ' + navDate : ''}`),
      ),
      h(
        'div',
        { class: 'sim-holding-price text-right' },
        h('div', { class: 'num bold' }, fmtMoney(Number(f.marketValue) || 0, { currency })),
        h('div', { class: `tiny num ${upDownClass(pnl)}` }, `${fmtMoney(pnl, { currency, sign: true })} (${fmtPct(pct)})`),
      ),
    ),
    h(
      'div',
      { class: 'sim-holding-bottom' },
      h('div', { class: 'tiny muted' }, '持有份额 ', h('span', { class: 'num' }, fmtShares(f.shares))),
      h(
        'div',
        { class: 'sim-holding-actions' },
        h('button', { type: 'button', class: 'chip sim-chip-buy', onclick: () => openFundSheet(asset, 'subscribe') }, '申购'),
        h('button', { type: 'button', class: 'chip sim-chip-sell', onclick: () => openFundSheet(asset, 'redeem') }, '赎回'),
      ),
    ),
  );
}

function buildWatchlist(market) {
  const list = (ASSETS || []).filter((a) => a && a.market === market && a.type !== 'fund' && a.type !== 'index').slice(0, 3);
  if (!list.length) return null;
  return h(
    'div',
    { class: 'card sim-watch' },
    h(
      'div',
      { class: 'sim-watch-head' },
      h('span', { class: 'small semibold' }, market === 'US' ? '美股自选' : 'A 股自选'),
      h('span', { class: 'tiny muted' }, '点击快速交易'),
    ),
    ...list.map((a) => {
      const q = liveQuotes[a.code];
      const cur = a.currency || (a.market === 'US' ? 'USD' : 'CNY');
      const pct = q ? q.changePct : 0;
      return h(
        'button',
        {
          type: 'button',
          class: 'sim-watch-row',
          onclick: () => openTradeSheet({ mode: 'live', scope: market, initialAsset: a, side: 'buy' }),
        },
        h(
          'span',
          { class: 'sim-watch-name' },
          h('span', { class: 'semibold' }, a.name),
          h('span', { class: 'tiny muted mono' }, ' ' + a.code),
        ),
        h('span', { class: 'num small' }, q ? fmtMoney(q.price, { currency: cur }) : '--'),
        h('span', { class: `num small sim-watch-pct ${upDownClass(pct)}` }, q ? fmtPct(pct) : '--'),
      );
    }),
  );
}

/* ============================================================
   重演模式：数据与渲染
   ============================================================ */

function getReplaySession() {
  const s = store.get('simReplay', null);
  return s && s.active && s.datasetId ? s : null;
}

function currentReplayDate(sess, dataset) {
  try {
    const dates = getReplayDates(dataset) || [];
    if (!dates.length) return null;
    const c = clamp(Number(sess && sess.cursor) || 0, 0, dates.length - 1);
    return dates[c];
  } catch {
    return null;
  }
}

function currentReplaySelectedAsset() {
  const ds = replayDatasetRef;
  if (!ds) return null;
  const tradable = (ds.assets || []).filter((a) => a && a.type !== 'index' && a.market !== 'FUND' && a.type !== 'fund');
  return tradable.find((a) => a.key === replayAssetKey || a.code === replayAssetKey) || tradable[0] || null;
}

function buildEventsCard(dataset, date) {
  let events = [];
  try {
    events = getReplayEvents(dataset, date) || [];
  } catch {
    events = [];
  }
  events = events
    .filter(Boolean)
    .slice()
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
  const todayEvents = events.filter((e) => e.date === date);
  const shown = todayEvents.length ? todayEvents : events.length ? [events[events.length - 1]] : [];
  return h(
    'div',
    { class: 'card sim-events' },
    h(
      'div',
      { class: 'sim-events-head' },
      h('span', { class: 'small semibold' }, todayEvents.length ? '📰 当日事件' : shown.length ? '📰 最近事件' : '📰 当日事件'),
      shown.length && !todayEvents.length ? h('span', { class: 'tiny muted num' }, shown[0].date || '') : null,
    ),
    shown.length
      ? shown.map((e) =>
          h(
            'div',
            { class: 'sim-event' },
            h('div', { class: 'sim-event-title' }, e.title || '市场事件'),
            e.text ? h('div', { class: 'small muted sim-event-text' }, e.text) : null,
          ),
        )
      : h('div', { class: 'small muted mt-4' }, '当日暂无重大事件记录，继续观察盘面变化。'),
  );
}

function buildReplayQuoteCard(asset, q, currency) {
  if (!asset) return null;
  const price = q && isNum(q.price) ? Number(q.price) : null;
  const prevClose = q && isNum(q.prevClose) && Number(q.prevClose) > 0 ? Number(q.prevClose) : null;
  const pct = price != null && prevClose ? (price - prevClose) / prevClose : 0;
  const cur = asset.currency || currency || 'CNY';
  return h(
    'div',
    { class: 'card sim-replay-quote' },
    h(
      'div',
      { class: 'sim-replay-quote-top' },
      h(
        'div',
        { class: 'grow sim-holding-id' },
        h(
          'div',
          { class: 'row gap-4 wrap' },
          h('span', { class: 'semibold' }, asset.name || asset.code),
          h('span', { class: 'tiny muted mono' }, asset.code || ''),
          h('span', { class: 'tag' }, asset.type === 'etf' ? (asset.t0 ? 'ETF · T+0' : 'ETF') : asset.market === 'US' ? '美股' : boardLabel(asset.board)),
        ),
        h('div', { class: 'tiny muted num mt-4' }, q ? `${q.date || ''} 收盘行情` : '当日无行情（非交易日）'),
      ),
      h(
        'div',
        { class: 'text-right' },
        h('div', { class: `num bold sim-replay-price ${upDownClass(pct)}` }, price != null ? fmtMoney(price, { currency: cur }) : '--'),
        q ? h('div', { class: `tiny num ${upDownClass(pct)}` }, `${fmtPct(pct)} · 昨收 ${fmtMoney(prevClose != null ? prevClose : price, { currency: cur })}`) : null,
      ),
    ),
    q
      ? h(
          'div',
          { class: 'sim-quote-grid' },
          h('div', {}, h('span', { class: 'tiny muted' }, '今开'), h('span', { class: 'num small' }, isNum(q.open) ? fmtMoney(Number(q.open), { currency: cur }) : '--')),
          h('div', {}, h('span', { class: 'tiny muted' }, '最高'), h('span', { class: 'num small' }, isNum(q.high) ? fmtMoney(Number(q.high), { currency: cur }) : '--')),
          h('div', {}, h('span', { class: 'tiny muted' }, '最低'), h('span', { class: 'num small' }, isNum(q.low) ? fmtMoney(Number(q.low), { currency: cur }) : '--')),
        )
      : null,
  );
}

function drawReplayChart(canvas, bars, date) {
  const draw = () => {
    if (!canvas || !canvas.isConnected) return;
    try {
      renderCandleChart(canvas, bars, { height: 240, highlightDate: date });
    } catch (e) {
      console.warn('[sim] renderCandleChart failed', e);
      const p = canvas.parentElement;
      if (p) {
        p.innerHTML = '';
        p.appendChild(h('div', { class: 'sim-pick-empty' }, '图表渲染失败'));
      }
    }
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(draw);
  else draw();
}

function paintReplay(session, dataset, dates) {
  if (!rootEl) return;
  replayDatasetRef = dataset;
  const cursor = clamp(Number(session.cursor) || 0, 0, Math.max(0, dates.length - 1));
  const date = dates[cursor];
  const market = dataset.market === 'US' ? 'US' : 'CN';
  const curKey = dataset.currency === 'USD' || market === 'US' ? 'USD' : 'CNY';
  const currency = curKey;
  const title = dataset.title || (REPLAY_META[dataset.id] && REPLAY_META[dataset.id].title) || dataset.id || '历史重演';
  const assetsAll = Array.isArray(dataset.assets) ? dataset.assets.filter(Boolean) : [];
  const tradable = assetsAll.filter((a) => a.type !== 'index' && a.market !== 'FUND' && a.type !== 'fund');
  const sel = tradable.find((a) => a.key === replayAssetKey || a.code === replayAssetKey) || tradable[0] || null;
  if (sel) replayAssetKey = sel.key;
  const chartAsset = sel || assetsAll[0] || null;

  // 以当前日期的重演收盘价估值
  const quotes = {};
  for (const a of assetsAll) {
    try {
      const q = getReplayQuote(dataset, a.key || a.code, date);
      if (q && Number(q.price) > 0) quotes[a.code] = { price: Number(q.price) };
    } catch {
      /* ignore */
    }
  }
  const account = session.account && session.account.accounts ? session.account : createAccountState();
  const portfolio = safePortfolio(account, quotes);
  const accP = (portfolio && portfolio[curKey]) || {};

  const page = h('div', { class: 'sim-page sim-replay-page', dataset: { market } });

  // 顶部横幅
  page.appendChild(
    h(
      'div',
      { class: 'sim-replay-banner' },
      h(
        'div',
        { class: 'row between gap-8' },
        h('div', { class: 'sim-replay-banner-main' }, '历史重演 · ', h('span', { class: 'sim-replay-title' }, title), ' · ', h('span', { class: 'num' }, date)),
        h('span', { class: 'tag tag-gold' }, market === 'US' ? '美股' : 'A 股'),
      ),
      h('div', { class: 'sim-replay-sub tiny' }, dataset.description || '按历史真实行情逐日复盘，用虚拟资金练习交易规则'),
    ),
  );

  // 控制条
  page.appendChild(
    h(
      'div',
      { class: 'sim-replay-ctrl' },
      h('button', { type: 'button', class: 'btn btn-ghost', disabled: cursor <= 0, onclick: () => stepReplay(-1) }, '‹ 上一天'),
      h('button', { type: 'button', class: 'btn btn-ghost', disabled: cursor >= dates.length - 1, onclick: () => stepReplay(1) }, '下一天 ›'),
      h('button', { type: 'button', class: 'btn btn-ghost', onclick: resetReplay }, '重置'),
      h('button', { type: 'button', class: 'btn btn-soft', onclick: exitReplay }, '退出重演'),
    ),
  );

  // 重演账户卡
  page.appendChild(
    buildAccountCard({
      portfolio,
      curKey,
      market,
      showSeg: false,
      title: '重演账户',
      extraTag: h('span', { class: 'tag tag-gold' }, `重演账户 · ${cursor + 1}/${dates.length} 天`),
    }),
  );

  // 标的切换（排除指数）
  if (tradable.length) {
    page.appendChild(
      h(
        'div',
        { class: 'seg sim-replay-assets' },
        tradable.map((a) =>
          h(
            'button',
            {
              type: 'button',
              class: sel && a.key === sel.key ? 'active' : '',
              title: `${a.name} ${a.code}`,
              onclick: () => {
                replayAssetKey = a.key;
                repaintReplayFromStore();
              },
            },
            a.name || a.code,
          ),
        ),
      ),
    );
  }

  // 选中标的当日行情
  let selQuote = null;
  if (sel) {
    try {
      selQuote = getReplayQuote(dataset, sel.key || sel.code, date);
    } catch {
      selQuote = null;
    }
    page.appendChild(buildReplayQuoteCard(sel, selQuote, currency));
  }

  // K 线图
  let bars = [];
  let chartCanvas = null;
  if (chartAsset) {
    try {
      bars = getReplayBars(dataset, chartAsset.key || chartAsset.code, date) || [];
    } catch {
      bars = [];
    }
  }
  const chartCard = h(
    'div',
    { class: 'card sim-chart-card' },
    h(
      'div',
      { class: 'sim-chart-head' },
      h('span', { class: 'small semibold' }, `K 线走势 · ${chartAsset ? chartAsset.name : ''}`),
      h('span', { class: 'tiny muted' }, `截至 ${date} · 高亮当日`),
    ),
  );
  if (bars.length) {
    const chartBox = h('div', { class: 'sim-chart', dataset: { market } });
    chartCanvas = h('canvas', { class: 'sim-chart-canvas' });
    chartBox.appendChild(chartCanvas);
    chartCard.appendChild(chartBox);
  } else {
    chartCard.appendChild(h('div', { class: 'sim-pick-empty' }, '暂无 K 线数据'));
  }
  page.appendChild(chartCard);

  // 当日事件
  page.appendChild(buildEventsCard(dataset, date));

  // 重演持仓
  const positions = (accP.positions || []).filter((p) => (Number(p.qty) || 0) > 0);
  page.appendChild(
    h(
      'div',
      { class: 'sim-sec-title' },
      h('span', {}, '重演持仓'),
      h('span', { class: 'sim-more num' }, `浮动盈亏 ${fmtMoney(Number(accP.unrealizedPnl) || 0, { currency, sign: true })}`),
    ),
  );
  if (positions.length) {
    page.appendChild(h('div', { class: 'card sim-card-list' }, positions.map((pos) => buildStockHolding(pos, currency, market, { mode: 'replay' }))));
  } else {
    page.appendChild(
      h(
        'div',
        { class: 'card sim-empty-card' },
        emptyState({ icon: '📜', title: '重演账户暂无持仓', desc: '选择上方标的，点击“买入”按当日真实价格下单' }),
      ),
    );
  }

  // 最近一笔结果
  if (lastReplayResult) {
    page.appendChild(
      h(
        'div',
        { class: 'sim-last-result' },
        h(
          'div',
          { class: 'sim-last-result-head' },
          h('span', { class: 'small semibold' }, '最近一笔委托结果'),
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn-xs btn-ghost',
              onclick: () => {
                lastReplayResult = null;
                repaintReplayFromStore();
              },
            },
            '知道了',
          ),
        ),
        buildResultCard(lastReplayResult),
      ),
    );
  }

  // 委托与成交
  page.appendChild(h('div', { class: 'sim-sec-title' }, h('span', {}, '当前委托'), h('span', { class: 'sim-more' }, '限价未成交可撤单')));
  page.appendChild(buildOrdersCard(account));
  page.appendChild(h('div', { class: 'sim-sec-title' }, h('span', {}, '最近成交'), h('span', { class: 'sim-more' }, '最多显示 10 条')));
  page.appendChild(buildHistoryCard(account));

  page.appendChild(h('div', { class: 'sim-disclaimer' }, '历史重演使用真实历史行情与虚拟资金，仅供投资教育，不构成投资建议。'));

  // 操作栏
  if (sel) {
    page.appendChild(
      h(
        'div',
        { class: 'sim-actionbar sim-actionbar-2' },
        h('button', { type: 'button', class: 'btn btn-primary', onclick: () => openReplayTradeSheet(sel, 'buy') }, '买入'),
        h('button', { type: 'button', class: 'btn sim-btn-sell', onclick: () => openReplayTradeSheet(sel, 'sell') }, '卖出'),
      ),
    );
  }

  rootEl.innerHTML = '';
  rootEl.appendChild(page);
  if (chartCanvas) drawReplayChart(chartCanvas, bars, date);
}

/** 归一化重演会话：修正游标、补齐账户，并按重演当日解冻 T+1 持仓 */
function prepareReplaySession(session, dataset, dates) {
  const cursor = clamp(Number(session && session.cursor) || 0, 0, Math.max(0, dates.length - 1));
  const date = dates[cursor];
  let account = session && session.account && session.account.accounts ? session.account : createAccountState();
  const market = dataset && dataset.market === 'US' ? 'US' : 'CN';
  if (date) {
    try {
      const next = rollover(account, market, date);
      if (next && next.accounts) account = next;
    } catch (e) {
      console.warn('[sim] replay rollover failed', e);
    }
  }
  const norm = { active: true, datasetId: session.datasetId, cursor, account };
  if (!session || session.cursor !== cursor || session.account !== account || session.active !== true) {
    store.set('simReplay', norm);
  }
  return norm;
}

function repaintReplayFromStore() {
  const sess = getReplaySession();
  const dataset = replayDatasetRef;
  if (!sess || !dataset || !rootEl) return;
  let dates = [];
  try {
    dates = getReplayDates(dataset) || [];
  } catch {
    dates = [];
  }
  if (!dates.length) return;
  const norm = prepareReplaySession(sess, dataset, dates);
  paintReplay(norm, dataset, dates);
}

function stepReplay(delta) {
  const sess = getReplaySession();
  const ds = replayDatasetRef;
  if (!sess || !ds) return;
  let dates = [];
  try {
    dates = getReplayDates(ds) || [];
  } catch {
    dates = [];
  }
  if (!dates.length) return;
  const cur = clamp(Number(sess.cursor) || 0, 0, dates.length - 1);
  const nextCursor = clamp(cur + delta, 0, dates.length - 1);
  if (nextCursor === cur) return;
  sess.cursor = nextCursor;
  store.set('simReplay', sess);
  repaintReplayFromStore();
}

async function resetReplay() {
  const sess = getReplaySession();
  if (!sess) return;
  const ok = await confirmDialog({
    title: '重置重演',
    message: '将清空重演账户的持仓、委托与盈亏，并回到起始日期。',
    okText: '重置',
    danger: true,
  });
  if (!ok) return;
  const fresh = getReplaySession();
  if (!fresh) return;
  const next = { active: true, datasetId: fresh.datasetId, cursor: 0, account: createAccountState() };
  store.set('simReplay', next);
  lastReplayResult = null;
  repaintReplayFromStore();
  toast('重演已重置', 'success');
}

function exitReplay() {
  const sess = getReplaySession();
  if (sess) {
    sess.active = false;
    store.set('simReplay', sess);
  }
  replayDatasetRef = null;
  lastReplayResult = null;
  if (ctxRef && typeof ctxRef.rerender === 'function') ctxRef.rerender();
  else if (rootEl) paintLive();
}

function openReplayTradeSheet(asset, side) {
  const sess = getReplaySession();
  const dataset = replayDatasetRef;
  if (!sess || !dataset) {
    toast('重演数据尚未加载', 'error');
    return;
  }
  const tradable = (dataset.assets || []).filter((a) => a && a.type !== 'index' && a.market !== 'FUND' && a.type !== 'fund');
  const target = asset || tradable.find((a) => a.key === replayAssetKey) || tradable[0] || null;
  if (!target) {
    toast('该数据集暂无可交易标的', 'error');
    return;
  }
  const date = currentReplayDate(sess, dataset);
  if (!date) {
    toast('重演日期无效', 'error');
    return;
  }
  openTradeSheet({ mode: 'replay', dataset, date, scope: 'REPLAY', initialAsset: target, side: side === 'sell' ? 'sell' : 'buy' });
}

function startReplay(id) {
  if (!id) return;
  const session = { active: true, datasetId: id, cursor: 0, account: createAccountState() };
  store.set('simReplay', session);
  replayAssetKey = null;
  replayDatasetRef = null;
  lastReplayResult = null;
  if (ctxRef && typeof ctxRef.rerender === 'function') ctxRef.rerender();
  else if (rootEl) render(rootEl, ctxRef || { rerender: () => {} });
}

/* ============================================================
   Sheet 管理 & 历史重演入口
   ============================================================ */

function showSheet(opts) {
  closeActiveSheet();
  const id = ++sheetSeq;
  const userOnClose = opts.onClose;
  const sheet = openSheet({
    title: opts.title,
    content: opts.content,
    onClose: () => {
      if (activeSheet && activeSheet.id === id) activeSheet = null;
      if (typeof userOnClose === 'function') userOnClose();
    },
  });
  activeSheet = { id, close: sheet.close, el: sheet.el };
  return sheet;
}

function closeActiveSheet() {
  if (activeSheet) {
    const s = activeSheet;
    activeSheet = null;
    try {
      s.close();
    } catch {
      /* ignore */
    }
  }
}

function openReplayChooser() {
  const content = (close) => {
    const wrap = h('div', { class: 'sim-dataset-list' });
    wrap.appendChild(h('div', { class: 'banner sim-banner mb-12' }, '选择一段真实历史行情，用当时的真实价格逐日模拟交易。重演账户与实时账户完全隔离。'));
    for (const id of REPLAY_IDS) {
      const meta = REPLAY_META[id] || { title: id, desc: '', icon: '📊', market: 'CN' };
      wrap.appendChild(
        h(
          'button',
          {
            type: 'button',
            class: 'sim-dataset-item',
            onclick: () => {
              close();
              startReplay(id);
            },
          },
          h('span', { class: 'sim-dataset-icon' }, meta.icon),
          h(
            'span',
            { class: 'grow sim-dataset-info' },
            h(
              'span',
              { class: 'row gap-4' },
              h('span', { class: 'sim-dataset-title' }, meta.title),
              h('span', { class: `tag ${meta.market === 'US' ? 'tag-blue' : 'tag-brand'}` }, meta.market === 'US' ? '美股' : 'A 股'),
            ),
            h('span', { class: 'sim-dataset-desc' }, meta.desc),
          ),
          h('span', { class: 'sim-dataset-arrow' }, '›'),
        ),
      );
    }
    return wrap;
  };
  showSheet({ title: '历史重演 · 选择数据集', content });
}

/** 构造 engine.placeOrder 所需的 input 对象 */
function buildOrderInput(asset, side, orderType, qtyN, limitPriceVal) {
  const input = {
    market: asset.market === 'US' ? 'US' : 'CN',
    secid: asset.secid || asset.code,
    code: asset.code,
    name: asset.name || asset.code,
    type: asset.type === 'etf' ? 'etf' : 'stock',
    board: asset.board || 'main',
    t0: asset.t0 === true,
    side: side === 'sell' ? 'sell' : 'buy',
    orderType: orderType === 'limit' ? 'limit' : 'market',
    qty: qtyN,
  };
  if (orderType === 'limit') input.limitPrice = round2(Number(limitPriceVal));
  return input;
}

/* ============================================================
   交易面板（实时 / 重演共用）
   ============================================================ */

function openTradeSheet(opts = {}) {
  const mode = opts.mode === 'replay' ? 'replay' : 'live';
  const cfg = {
    mode,
    dataset: opts.dataset || null,
    date: opts.date || null,
    scope: opts.scope || (mode === 'replay' ? 'REPLAY' : 'CN'),
    initialAsset: opts.initialAsset || null,
    side: opts.side === 'sell' ? 'sell' : 'buy',
    fundAction: opts.fundAction === 'redeem' ? 'redeem' : 'subscribe',
  };
  if (mode === 'replay') {
    cfg.fundAction = 'subscribe';
    if (!cfg.date && cfg.dataset) {
      const sess = getReplaySession();
      if (sess) cfg.date = currentReplayDate(sess, cfg.dataset);
    }
  }

  let selected = cfg.initialAsset || null;
  let scope = cfg.scope;
  let pickerOpen = !selected;
  let side = cfg.side;
  let fundAction = cfg.fundAction;
  let orderType = 'market';
  let qty = '';
  let limitPrice = '';
  let amount = '';
  let redeemShares = '';
  let searchKeyword = '';
  let result = null;
  let fundProfileState = 'idle';
  let quoteLoading = false;
  let sheetAlive = true;
  let bodyEl = null;
  const pendingQuotes = new Set();

  /* ---------- 数据辅助 ---------- */

  function stateForSheet() {
    if (cfg.mode === 'replay') {
      const s = getReplaySession();
      return s && s.account && s.account.accounts ? s.account : null;
    }
    return safeLiveStateRead();
  }

  function currentQuote(asset) {
    return currentQuoteFor(asset, cfg);
  }

  function sameAsset(a, b) {
    if (!a || !b) return false;
    return a.market === b.market && a.code === b.code && (a.shareClass || '') === (b.shareClass || '');
  }

  function listPickerAssets(scopeVal, keyword) {
    const kw = String(keyword || '').trim().toLowerCase();
    if (cfg.mode === 'replay') {
      const list = ((cfg.dataset && cfg.dataset.assets) || []).filter((a) => a && a.type !== 'index' && a.market !== 'FUND' && a.type !== 'fund');
      return kw ? list.filter((a) => `${a.name || ''}${a.code || ''}${a.key || ''}`.toLowerCase().includes(kw)) : list;
    }
    let base = null;
    if (kw) {
      try {
        base = searchAssets(kw, 60);
      } catch {
        base = null;
      }
      if (!Array.isArray(base) || !base.length) {
        base = (ASSETS || []).filter((a) => a && `${a.name || ''}${a.code || ''}${a.secid || ''}`.toLowerCase().includes(kw));
      }
    } else {
      base = ASSETS || [];
    }
    const out = [];
    const seen = new Set();
    for (const a of base) {
      if (!a) continue;
      if (scopeVal === 'FUND') {
        if (a.market !== 'FUND') continue;
      } else if (scopeVal === 'US') {
        if (a.market !== 'US') continue;
      } else if (a.market !== 'CN' && a.market !== 'FUND') {
        continue;
      }
      const k = `${a.market}:${a.code}:${a.shareClass || ''}:${a.type || ''}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(a);
    }
    return out;
  }

  function ensureFundProfile(code) {
    if (!code) return;
    const existing = liveProfiles[code];
    if (existing && Number(existing.nav) > 0) {
      fundProfileState = 'done';
      return;
    }
    fundProfileState = 'loading';
    getFundProfile(code)
      .then((p) => {
        if (!p || !(Number(p.nav) > 0)) throw new Error('净值数据缺失');
        liveProfiles[code] = { ...p, nav: Number(p.nav) };
        if (sheetAlive && selected && selected.code === code) {
          fundProfileState = 'done';
          renderSheet(false);
        }
      })
      .catch((e) => {
        console.warn('[sim] getFundProfile failed', e);
        if (sheetAlive && selected && selected.code === code) {
          fundProfileState = 'error';
          renderSheet(false);
        }
      });
  }

  function ensureLiveQuote(asset) {
    if (!asset || cfg.mode !== 'live' || asset.market === 'FUND' || asset.type === 'fund') return;
    if (liveQuotes[asset.code]) return;
    if (pendingQuotes.has(asset.code)) return;
    pendingQuotes.add(asset.code);
    quoteLoading = true;
    getQuotes([asset])
      .then((res) => {
        const q = res && res[asset.code];
        if (q && Number(q.price) > 0) {
          liveQuotes[asset.code] = normalizeQuote(q);
          quotesUnavailable = false;
        }
      })
      .catch((e) => {
        console.warn('[sim] getQuotes(asset) failed', e);
      })
      .then(() => {
        pendingQuotes.delete(asset.code);
        quoteLoading = pendingQuotes.size > 0;
        if (sheetAlive && selected && selected.code === asset.code && cfg.mode === 'live') renderSheet(false);
        if (rootEl) refreshMainView();
      });
  }

  /* ---------- 下单提交 ---------- */

  function submitLiveStock() {
    const asset = selected;
    if (!asset) return;
    const q = currentQuote(asset);
    if (!q) {
      toast('暂无实时行情，无法下单，请稍后重试', 'error');
      return;
    }
    const qtyN = Number(qty);
    if (!Number.isFinite(qtyN) || qtyN <= 0 || !Number.isInteger(qtyN)) {
      toast('请输入正确的数量（正整数）', 'error');
      return;
    }
    if (orderType === 'limit') {
      const lp = Number(limitPrice);
      if (!Number.isFinite(lp) || lp <= 0) {
        toast('请输入正确的限价', 'error');
        return;
      }
    }
    const input = buildOrderInput(asset, side, orderType, qtyN, limitPrice);
    let state;
    try {
      state = loadLiveState();
    } catch (e) {
      toast('账户状态读取失败', 'error');
      return;
    }
    let m = null;
    try {
      m = marketNowContext(asset.market === 'US' ? 'US' : 'CN');
    } catch {
      m = null;
    }
    const tradeCtx = m
      ? { date: m.date, time: m.time, inSession: !!m.inSession, quote: { price: q.price, prevClose: q.prevClose } }
      : { date: todayStr(), time: nowTimeStr(), inSession: false, quote: { price: q.price, prevClose: q.prevClose } };
    let out;
    try {
      out = placeOrder(state, input, tradeCtx);
    } catch (e) {
      console.error('[sim] placeOrder failed', e);
      toast('下单失败：' + (e && e.message ? e.message : '未知错误'), 'error');
      return;
    }
    if (!out || !out.result) {
      toast('下单失败：引擎未返回结果', 'error');
      return;
    }
    const nextState = out.state && out.state.accounts ? out.state : state;
    store.set('sim', nextState);
    liveState = nextState;
    result = { ...out.result, _kind: 'stock', _input: input, _at: Date.now() };
    lastLiveResult = result;
    showResultToast(out.result);
    qty = '';
    refreshMainView();
    renderSheet(true);
  }

  function submitReplayStock() {
    const asset = selected;
    const sess = getReplaySession();
    const dataset = cfg.dataset || replayDatasetRef;
    if (!sess || !dataset) {
      toast('重演会话已失效，请退出后重新进入', 'error');
      return;
    }
    if (!asset) return;
    const date = currentReplayDate(sess, dataset);
    if (!date) {
      toast('当日无行情，无法交易', 'error');
      return;
    }
    cfg.date = date;
    const q = currentQuote(asset);
    if (!q) {
      toast('当日无行情，无法交易', 'error');
      return;
    }
    const qtyN = Number(qty);
    if (!Number.isFinite(qtyN) || qtyN <= 0 || !Number.isInteger(qtyN)) {
      toast('请输入正确的数量（正整数）', 'error');
      return;
    }
    if (orderType === 'limit') {
      const lp = Number(limitPrice);
      if (!Number.isFinite(lp) || lp <= 0) {
        toast('请输入正确的限价', 'error');
        return;
      }
    }
    const input = buildOrderInput(asset, side, orderType, qtyN, limitPrice);
    const tradeCtx = { date, time: '10:00', inSession: true, quote: { price: q.price, prevClose: q.prevClose } };
    const account = sess.account && sess.account.accounts ? sess.account : createAccountState();
    let out;
    try {
      out = placeOrder(account, input, tradeCtx);
    } catch (e) {
      console.error('[sim] placeOrder failed', e);
      toast('下单失败：' + (e && e.message ? e.message : '未知错误'), 'error');
      return;
    }
    if (!out || !out.result) {
      toast('下单失败：引擎未返回结果', 'error');
      return;
    }
    const nextState = out.state && out.state.accounts ? out.state : account;
    const fresh = getReplaySession() || sess;
    fresh.account = nextState;
    store.set('simReplay', fresh);
    result = { ...out.result, _kind: 'stock', _input: input, _at: Date.now() };
    lastReplayResult = result;
    showResultToast(out.result);
    qty = '';
    refreshMainView();
    renderSheet(true);
  }

  function submitFund(action) {
    const asset = selected;
    if (!asset) return;
    const prof = liveProfiles[asset.code];
    if (!prof || !(Number(prof.nav) > 0)) {
      toast('基金净值暂不可用，无法提交', 'error');
      return;
    }
    const nav = Number(prof.nav);
    const navDate = prof.navDate || todayStr();
    const today = todayStr();
    const time = nowTimeStr();
    const shareClass = asset.shareClass || 'A';
    let state;
    try {
      state = loadLiveState();
    } catch (e) {
      toast('账户状态读取失败', 'error');
      return;
    }
    let input;
    let out;
    if (action === 'subscribe') {
      const amt = Number(amount);
      if (!Number.isFinite(amt) || amt <= 0) {
        toast('请输入正确的申购金额', 'error');
        return;
      }
      input = { code: asset.code, name: asset.name, shareClass, amount: round2(amt) };
      try {
        out = subscribeFund(state, input, { today, time, nav, navDate });
      } catch (e) {
        console.error('[sim] subscribeFund failed', e);
        toast('申购失败：' + (e && e.message ? e.message : '未知错误'), 'error');
        return;
      }
    } else {
      const sh = Number(redeemShares);
      const held = heldFundShares(state, asset.code);
      if (!Number.isFinite(sh) || sh <= 0) {
        toast('请输入正确的赎回份额', 'error');
        return;
      }
      if (sh > held + 1e-9) {
        toast(`赎回份额不能超过持有份额 ${fmtShares(held)}`, 'error');
        return;
      }
      input = { code: asset.code, shares: round2(sh) };
      try {
        out = redeemFund(state, input, { today, time, nav, navDate });
      } catch (e) {
        console.error('[sim] redeemFund failed', e);
        toast('赎回失败：' + (e && e.message ? e.message : '未知错误'), 'error');
        return;
      }
    }
    if (!out || !out.result) {
      toast('提交失败：引擎未返回结果', 'error');
      return;
    }
    const nextState = out.state && out.state.accounts ? out.state : state;
    store.set('sim', nextState);
    liveState = nextState;
    result = { ...out.result, _kind: 'fund', _action: action, _input: input, _at: Date.now() };
    lastLiveResult = result;
    showResultToast(out.result);
    amount = '';
    redeemShares = '';
    refreshMainView();
    renderSheet(true);
  }

  /* ---------- Sheet DOM ---------- */

  const body = h('div', { class: 'sim-trade', dataset: { market: 'CN' } });
  const resultWrap = h('div', { class: 'sim-sheet-result' });
  const pickerWrap = h('div', { class: 'sim-picker' });
  const headerEl = h('div', { class: 'sim-picked' });
  const toolsEl = h('div', { class: 'sim-picker-tools' });
  const searchInput = h('input', {
    class: 'input sim-search-input',
    type: 'search',
    placeholder: '搜索名称 / 代码',
    value: searchKeyword,
    oninput: (e) => {
      searchKeyword = e.target.value;
      renderPickerList();
    },
  });
  const chipsEl = h('div', { class: 'sim-scope-chips' });
  const chipBtns = [];
  if (mode === 'live') {
    for (const [val, label] of [
      ['CN', '人民币'],
      ['US', '美元'],
      ['FUND', '场外基金'],
    ]) {
      const b = h(
        'button',
        {
          type: 'button',
          class: 'chip',
          dataset: { scope: val },
          onclick: () => {
            if (scope !== val) {
              scope = val;
              updateScopeChips();
              renderPickerList();
            }
          },
        },
        label,
      );
      chipBtns.push(b);
      chipsEl.appendChild(b);
    }
  }
  const listEl = h('div', { class: 'sim-picker-list' });
  toolsEl.appendChild(searchInput);
  if (mode === 'live') toolsEl.appendChild(chipsEl);
  toolsEl.appendChild(listEl);
  pickerWrap.appendChild(headerEl);
  pickerWrap.appendChild(toolsEl);
  const formWrap = h('div', { class: 'sim-form' });
  body.appendChild(resultWrap);
  body.appendChild(pickerWrap);
  body.appendChild(formWrap);

  function updateScopeChips() {
    for (const b of chipBtns) b.classList.toggle('active', b.dataset.scope === scope);
  }

  function renderPickerTools() {
    toolsEl.style.display = pickerOpen || !selected ? '' : 'none';
  }

  function renderPickerHeader() {
    headerEl.innerHTML = '';
    if (selected) {
      const q = currentQuote(selected);
      const cur = selected.currency || (selected.market === 'US' ? 'USD' : 'CNY');
      const isFund = selected.market === 'FUND' || selected.type === 'fund';
      headerEl.appendChild(
        h(
          'div',
          { class: 'grow sim-picked-info' },
          h(
            'div',
            { class: 'row gap-4 wrap' },
            h('span', { class: 'semibold' }, selected.name || selected.code),
            h('span', { class: 'tiny muted mono' }, selected.code || ''),
            h('span', { class: 'tag' }, assetTypeLabel(selected)),
          ),
          h(
            'div',
            { class: 'tiny muted num mt-4' },
            isFund
              ? `场外基金 · ${selected.shareClass || 'A'} 类`
              : q
                ? `现价 ${fmtMoney(q.price, { currency: cur })} · ${fmtPct(q.changePct)}`
                : mode === 'replay'
                  ? '当日无行情'
                  : quoteLoading
                    ? '报价加载中…'
                    : '暂无行情报价',
          ),
        ),
      );
      headerEl.appendChild(
        h(
          'button',
          {
            type: 'button',
            class: 'chip',
            onclick: () => {
              pickerOpen = !pickerOpen;
              renderPickerTools();
            },
          },
          pickerOpen ? '收起' : '更换标的',
        ),
      );
    } else {
      headerEl.appendChild(h('div', { class: 'grow small muted' }, '请选择交易标的'));
    }
  }

  function renderPickerList() {
    listEl.innerHTML = '';
    let items = [];
    try {
      items = listPickerAssets(scope, searchKeyword);
    } catch (e) {
      console.warn('[sim] picker list failed', e);
      items = [];
    }
    if (!items.length) {
      listEl.appendChild(h('div', { class: 'sim-pick-empty' }, '未找到匹配的标的'));
      return;
    }
    const frag = document.createDocumentFragment();
    for (const a of items.slice(0, 60)) {
      const q = currentQuote(a);
      const cur = a.currency || (a.market === 'US' ? 'USD' : 'CNY');
      const isFund = a.market === 'FUND' || a.type === 'fund';
      const isSel = sameAsset(selected, a);
      frag.appendChild(
        h(
          'button',
          { type: 'button', class: `sim-pick-item ${isSel ? 'active' : ''}`, onclick: () => selectAsset(a) },
          h(
            'span',
            { class: 'sim-pick-name' },
            h('span', { class: 'semibold' }, a.name || a.code),
            h('span', { class: 'tiny muted mono' }, ' ' + (a.code || '')),
            isFund && a.shareClass
              ? h('span', { class: 'tag tag-gold sim-pick-tag' }, a.shareClass + '类')
              : a.type === 'etf'
                ? h('span', { class: 'tag sim-pick-tag' }, 'ETF')
                : null,
          ),
          h(
            'span',
            { class: 'sim-pick-quote' },
            isFund
              ? h('span', { class: 'tiny muted' }, '场外基金')
              : q
                ? h('span', { class: `num small ${upDownClass(q.changePct)}` }, `${fmtMoney(q.price, { currency: cur })} ${fmtPct(q.changePct)}`)
                : h('span', { class: 'tiny muted' }, '--'),
          ),
        ),
      );
    }
    listEl.appendChild(frag);
  }

  function selectAsset(asset) {
    if (!asset) return;
    const wasFund = !!(selected && (selected.market === 'FUND' || selected.type === 'fund'));
    const nowFund = asset.market === 'FUND' || asset.type === 'fund';
    selected = asset;
    if (nowFund) {
      if (!wasFund) fundAction = cfg.fundAction === 'redeem' ? 'redeem' : 'subscribe';
    } else {
      orderType = 'market';
    }
    qty = '';
    limitPrice = '';
    amount = '';
    redeemShares = '';
    pickerOpen = false;
    result = null;
    searchKeyword = '';
    searchInput.value = '';
    if (nowFund) {
      if (cfg.mode === 'live') ensureFundProfile(asset.code);
    } else if (cfg.mode === 'live') {
      ensureLiveQuote(asset);
    }
    renderSheet(false);
  }

  /* ---------- 股票 / ETF 表单 ---------- */

  function renderStockForm() {
    const asset = selected;
    const isReplay = cfg.mode === 'replay';
    const q = currentQuote(asset);
    const price = q ? q.price : null;
    const lot = lotSizeFor(asset);
    const cur = asset.currency || (asset.market === 'US' ? 'USD' : 'CNY');
    const wrap = h('div', { class: 'sim-form-inner' });
    const effPrice = () => (orderType === 'limit' && Number(limitPrice) > 0 ? Number(limitPrice) : price);
    const st = stateForSheet();
    const accKey = asset.market === 'US' || cur === 'USD' ? 'USD' : 'CNY';
    const cash = Number(st && st.accounts && st.accounts[accKey] ? st.accounts[accKey].cash : 0) || 0;
    const pos = st && st.accounts && st.accounts[accKey] && st.accounts[accKey].positions ? st.accounts[accKey].positions[asset.code] : null;
    const availQty = pos ? Math.max(0, Number(pos.availableQty != null ? pos.availableQty : pos.qty) || 0) : 0;

    // 报价条
    wrap.appendChild(
      h(
        'div',
        { class: 'sim-quote-strip' },
        h(
          'div',
          {},
          h('div', { class: 'tiny muted' }, '现价'),
          h('div', { class: 'sim-quote-price num bold' }, price != null ? fmtMoney(price, { currency: cur }) : '--'),
        ),
        q
          ? h('div', { class: `sim-quote-chg num small ${upDownClass(q.changePct)}` }, fmtPct(q.changePct))
          : h('span', { class: 'tiny muted' }, quoteLoading ? '报价加载中…' : '暂无行情'),
        h('div', { class: 'tiny muted num text-right' }, isReplay ? `重演日 ${cfg.date}` : q ? `昨收 ${fmtMoney(q.prevClose, { currency: cur })}` : ''),
      ),
    );

    // 方向
    wrap.appendChild(
      h(
        'div',
        { class: 'sim-seg-row' },
        h('span', { class: 'sim-seg-label' }, '方向'),
        h(
          'div',
          { class: 'seg' },
          h(
            'button',
            {
              type: 'button',
              class: side === 'buy' ? 'active' : '',
              onclick: () => {
                if (side !== 'buy') {
                  side = 'buy';
                  qty = '';
                  renderForm();
                }
              },
            },
            '买入',
          ),
          h(
            'button',
            {
              type: 'button',
              class: side === 'sell' ? 'active' : '',
              onclick: () => {
                if (side !== 'sell') {
                  side = 'sell';
                  qty = '';
                  renderForm();
                }
              },
            },
            '卖出',
          ),
        ),
      ),
    );

    // 委托类型
    wrap.appendChild(
      h(
        'div',
        { class: 'sim-seg-row' },
        h('span', { class: 'sim-seg-label' }, '类型'),
        h(
          'div',
          { class: 'seg' },
          h(
            'button',
            {
              type: 'button',
              class: orderType === 'market' ? 'active' : '',
              onclick: () => {
                if (orderType !== 'market') {
                  orderType = 'market';
                  renderForm();
                }
              },
            },
            '市价',
          ),
          h(
            'button',
            {
              type: 'button',
              class: orderType === 'limit' ? 'active' : '',
              onclick: () => {
                if (orderType !== 'limit') {
                  orderType = 'limit';
                  if (!limitPrice && price != null) limitPrice = plainNum(price, 2);
                  renderForm();
                }
              },
            },
            '限价',
          ),
        ),
      ),
    );

    // 数量
    const estBox = h('div', { class: 'sim-estimate' });
    const updateEstimate = () => {
      estBox.innerHTML = '';
      const p = effPrice();
      const qn = Number(qty);
      if (!(p > 0) || !Number.isFinite(qn) || qn <= 0) {
        estBox.appendChild(h('div', { class: 'tiny muted' }, '输入数量后显示预估金额与费用'));
        return;
      }
      const amt = round2(p * qn);
      const fees = estimateStockFees(asset, side, amt);
      estBox.appendChild(kvRow('预估金额', fmtMoney(amt, { currency: cur })));
      estBox.appendChild(kvRow('预估费用', fmtMoney(fees.total, { currency: cur })));
      estBox.appendChild(
        h(
          'div',
          { class: 'tiny muted sim-fee-detail' },
          `佣金 ${fmtMoney(fees.commission, { currency: cur })}${fees.transferFee > 0 ? ' · 过户费 ' + fmtMoney(fees.transferFee, { currency: cur }) : ''}${fees.stampDuty > 0 ? ' · 印花税 ' + fmtMoney(fees.stampDuty, { currency: cur }) : ''}`,
        ),
      );
      estBox.appendChild(kvRow(side === 'buy' ? '预估需支付' : '预估到手', fmtMoney(side === 'buy' ? amt + fees.total : amt - fees.total, { currency: cur })));
    };
    const qtyInput = h('input', {
      class: 'input num sim-qty-input',
      type: 'number',
      inputmode: 'numeric',
      min: '0',
      step: String(lot),
      placeholder: lot > 1 ? `数量（${lot} 股整数倍）` : '数量（1 股起）',
      value: qty,
      oninput: (e) => {
        qty = e.target.value;
        updateEstimate();
      },
    });
    const setQty = (val) => {
      const s = String(val);
      qty = s;
      qtyInput.value = s;
      updateEstimate();
    };
    const quickRow = h('div', { class: 'sim-quick-chips' });
    if (side === 'buy') {
      const presets = asset.market === 'US' ? [1, 10, 100] : [100, 500, 1000];
      for (const n of presets) {
        quickRow.appendChild(h('button', { type: 'button', class: 'chip', onclick: () => setQty((Number(qty) || 0) + n) }, `+${n}`));
      }
      quickRow.appendChild(
        h(
          'button',
          {
            type: 'button',
            class: 'chip',
            onclick: () => {
              const p = effPrice();
              if (!(p > 0)) {
                toast('暂无行情，无法计算可买数量', 'error');
                return;
              }
              const max = maxBuyQty(asset, p, cash);
              setQty(Math.floor(max / 2 / lot) * lot);
            },
          },
          '半仓',
        ),
      );
      quickRow.appendChild(
        h(
          'button',
          {
            type: 'button',
            class: 'chip',
            onclick: () => {
              const p = effPrice();
              if (!(p > 0)) {
                toast('暂无行情，无法计算可买数量', 'error');
                return;
              }
              setQty(maxBuyQty(asset, p, cash));
            },
          },
          '全部',
        ),
      );
    } else {
      quickRow.appendChild(h('button', { type: 'button', class: 'chip', onclick: () => setQty(floorLot(availQty, lot)) }, '全部'));
      quickRow.appendChild(h('button', { type: 'button', class: 'chip', onclick: () => setQty(floorLot(availQty / 2, lot)) }, '半仓'));
      const presets = asset.market === 'US' ? [1, 10, 100] : [100, 500];
      for (const n of presets) {
        quickRow.appendChild(
          h(
            'button',
            { type: 'button', class: 'chip', onclick: () => setQty(Math.min(floorLot(availQty, lot), (Number(qty) || 0) + n)) },
            `+${n}`,
          ),
        );
      }
    }
    wrap.appendChild(
      h(
        'div',
        { class: 'sim-field' },
        h(
          'div',
          { class: 'sim-field-head' },
          h('span', { class: 'label' }, '数量（股）'),
          h('span', { class: 'tiny muted num' }, side === 'buy' ? `可用资金 ${fmtMoney(cash, { currency: cur })}` : `可用数量 ${fmtShares(availQty)} 股`),
        ),
        qtyInput,
        quickRow,
      ),
    );

    // 限价
    if (orderType === 'limit') {
      const lpInput = h('input', {
        class: 'input num',
        type: 'number',
        inputmode: 'decimal',
        min: '0',
        step: '0.01',
        placeholder: '委托限价',
        value: limitPrice,
        oninput: (e) => {
          limitPrice = e.target.value;
          updateEstimate();
        },
      });
      const pl = priceLimitInfo(asset, q ? q.prevClose : null);
      wrap.appendChild(
        h(
          'div',
          { class: 'sim-field' },
          h(
            'div',
            { class: 'sim-field-head' },
            h('span', { class: 'label' }, '委托限价'),
            price != null
              ? h(
                  'button',
                  {
                    type: 'button',
                    class: 'sim-link-btn',
                    onclick: () => {
                      limitPrice = plainNum(price, 2);
                      lpInput.value = limitPrice;
                      updateEstimate();
                    },
                  },
                  '填入现价',
                )
              : null,
          ),
          lpInput,
          pl
            ? h('div', { class: 'hint' }, `涨跌停价 ${fmtMoney(pl.down, { currency: cur })} ~ ${fmtMoney(pl.up, { currency: cur })}（${boardLabel(asset.board)} ±${Math.round(pl.rate * 100)}%）`)
            : null,
        ),
      );
    }

    wrap.appendChild(estBox);
    updateEstimate();

    // 时段 / 规则提示
    let sessionHint = '';
    if (isReplay) {
      sessionHint = '重演模式：以当日 10:00 的行情撮合，市价单立即成交；T+1 与涨跌停规则照常生效。';
    } else {
      let m = null;
      try {
        m = marketNowContext(asset.market === 'US' ? 'US' : 'CN');
      } catch {
        m = null;
      }
      if (m) {
        sessionHint = m.inSession
          ? `当前处于交易时段（市场当地 ${m.time}），市价单将立即成交。`
          : `当前为非交易时段（市场当地 ${m.time}），市价单将挂起，待下一交易时段处理。`;
      }
    }
    if (sessionHint) wrap.appendChild(h('div', { class: 'sim-hint' }, sessionHint));
    wrap.appendChild(h('div', { class: 'sim-hint' }, feeRuleHint(asset, side)));

    wrap.appendChild(
      h(
        'button',
        {
          type: 'button',
          class: `btn btn-lg btn-block sim-submit ${side === 'buy' ? 'btn-primary' : 'sim-btn-sell'}`,
          onclick: isReplay ? submitReplayStock : submitLiveStock,
        },
        side === 'buy' ? '提交买入委托' : '提交卖出委托',
      ),
    );
    return wrap;
  }

  /* ---------- 场外基金表单（仅实时） ---------- */

  function renderFundForm() {
    const asset = selected;
    const cur = 'CNY';
    const shareClass = asset.shareClass || 'A';
    const prof = liveProfiles[asset.code] && Number(liveProfiles[asset.code].nav) > 0 ? liveProfiles[asset.code] : null;
    const nav = prof ? Number(prof.nav) : null;
    const navDate = prof ? prof.navDate || '' : '';
    const fcfg = getCfg().fund || {};
    const subRate = shareClass === 'C' ? 0 : isNum(fcfg.subRateA) ? Number(fcfg.subRateA) : 0.0015;
    const st = stateForSheet();
    const held = heldFundShares(st, asset.code);
    const wrap = h('div', { class: 'sim-form-inner' });

    // 净值条
    if (prof) {
      wrap.appendChild(
        h(
          'div',
          { class: 'sim-fund-profile' },
          h('div', {}, h('div', { class: 'tiny sim-fund-k' }, '最新净值'), h('div', { class: 'sim-nav-value num' }, fmtMoney(nav, { currency: cur, digits: 4 }))),
          h(
            'div',
            { class: 'text-right' },
            h('div', { class: 'tiny sim-fund-k' }, navDate ? `净值日期 ${navDate}` : '净值日期 --'),
            h('div', { class: 'tiny sim-fund-k' }, `持有份额 ${fmtShares(held)}`),
          ),
        ),
      );
    } else if (fundProfileState === 'error') {
      wrap.appendChild(
        h(
          'div',
          { class: 'banner banner-red sim-banner' },
          h('span', { class: 'grow' }, '基金净值加载失败，暂时无法交易'),
          h('button', { type: 'button', class: 'btn btn-xs btn-ghost', onclick: () => ensureFundProfile(asset.code) }, '重试'),
        ),
      );
    } else {
      wrap.appendChild(h('div', { class: 'card-soft sim-fund-loading' }, spinner('正在获取最新净值…')));
    }

    // 申购 / 赎回
    wrap.appendChild(
      h(
        'div',
        { class: 'sim-seg-row' },
        h('span', { class: 'sim-seg-label' }, '操作'),
        h(
          'div',
          { class: 'seg' },
          h(
            'button',
            {
              type: 'button',
              class: fundAction === 'subscribe' ? 'active' : '',
              onclick: () => {
                if (fundAction !== 'subscribe') {
                  fundAction = 'subscribe';
                  renderForm();
                }
              },
            },
            '申购',
          ),
          h(
            'button',
            {
              type: 'button',
              class: fundAction === 'redeem' ? 'active' : '',
              onclick: () => {
                if (fundAction !== 'redeem') {
                  fundAction = 'redeem';
                  renderForm();
                }
              },
            },
            '赎回',
          ),
        ),
      ),
    );

    if (fundAction === 'subscribe') {
      const estBox = h('div', { class: 'sim-estimate' });
      const updateFundEstimate = () => {
        estBox.innerHTML = '';
        const a = Number(amount);
        if (!(a > 0)) {
          estBox.appendChild(h('div', { class: 'tiny muted' }, '输入金额后显示预估费用与份额'));
          return;
        }
        const fee = round2(a * subRate);
        estBox.appendChild(kvRow('申购费率', shareClass === 'C' ? '0%（C 类免申购费）' : ratePct(subRate, 2)));
        estBox.appendChild(kvRow('预估申购费', fmtMoney(fee, { currency: cur })));
        estBox.appendChild(kvRow('预估确认份额', nav > 0 ? fmtShares(round2((a - fee) / nav)) : '--'));
      };
      const amtInput = h('input', {
        class: 'input num',
        type: 'number',
        inputmode: 'decimal',
        min: '0',
        step: '100',
        placeholder: '申购金额（元）',
        value: amount,
        oninput: (e) => {
          amount = e.target.value;
          updateFundEstimate();
        },
      });
      const quick = h('div', { class: 'sim-quick-chips' });
      for (const n of [100, 500, 1000, 5000]) {
        quick.appendChild(
          h(
            'button',
            {
              type: 'button',
              class: 'chip',
              onclick: () => {
                amount = String(n);
                amtInput.value = amount;
                updateFundEstimate();
              },
            },
            `¥${n}`,
          ),
        );
      }
      wrap.appendChild(
        h(
          'div',
          { class: 'sim-field' },
          h(
            'div',
            { class: 'sim-field-head' },
            h('span', { class: 'label' }, '申购金额（元）'),
            h('span', { class: 'tiny muted num' }, `可用现金 ${fmtMoney(Number(st && st.accounts && st.accounts.CNY ? st.accounts.CNY.cash : 0) || 0, { currency: cur })}`),
          ),
          amtInput,
          quick,
        ),
      );
      wrap.appendChild(estBox);
      updateFundEstimate();
    } else {
      const estBox = h('div', { class: 'sim-estimate' });
      const updateRedeemEstimate = () => {
        estBox.innerHTML = '';
        const sh = Number(redeemShares);
        if (!(sh > 0)) {
          estBox.appendChild(h('div', { class: 'tiny muted' }, '输入份额后显示预估赎回费与到账金额'));
          return;
        }
        if (sh > held + 1e-9) {
          estBox.appendChild(h('div', { class: 'error-text' }, `赎回份额不能超过持有份额 ${fmtShares(held)}`));
          return;
        }
        if (!(nav > 0)) {
          estBox.appendChild(h('div', { class: 'tiny muted' }, '净值加载后可查看预估费用'));
          return;
        }
        const td = fundTradeDate(todayStr(), nowTimeStr());
        const est = estimateRedeem(asset, sh, st, td, nav);
        estBox.appendChild(kvRow('预估赎回金额', fmtMoney(round2(sh * nav), { currency: cur })));
        estBox.appendChild(kvRow('预估赎回费', fmtMoney(est.fee, { currency: cur })));
        estBox.appendChild(kvRow('预估到账', fmtMoney(est.proceeds, { currency: cur })));
      };
      const shInput = h('input', {
        class: 'input num',
        type: 'number',
        inputmode: 'decimal',
        min: '0',
        step: '0.01',
        placeholder: '赎回份额',
        value: redeemShares,
        oninput: (e) => {
          redeemShares = e.target.value;
          updateRedeemEstimate();
        },
      });
      const setSh = (v) => {
        const s = String(v);
        redeemShares = s;
        shInput.value = s;
        updateRedeemEstimate();
      };
      const quick = h('div', { class: 'sim-quick-chips' });
      quick.appendChild(h('button', { type: 'button', class: 'chip', onclick: () => setSh(plainNum(held, 2)) }, '全部'));
      quick.appendChild(h('button', { type: 'button', class: 'chip', onclick: () => setSh(plainNum(Math.floor((held / 2) * 100) / 100, 2)) }, '半仓'));
      quick.appendChild(h('button', { type: 'button', class: 'chip', onclick: () => setSh(plainNum(Math.floor((held / 4) * 100) / 100, 2)) }, '1/4'));
      wrap.appendChild(
        h(
          'div',
          { class: 'sim-field' },
          h(
            'div',
            { class: 'sim-field-head' },
            h('span', { class: 'label' }, '赎回份额'),
            h('span', { class: 'tiny muted num' }, `持有份额 ${fmtShares(held)}`),
          ),
          shInput,
          quick,
        ),
      );
      wrap.appendChild(estBox);
      updateRedeemEstimate();
    }

    // 规则提示
    const tierText = '赎回费按持有天数分档（≤7 天 1.5%，≤30 天 0.75%，≤365 天 0.5%，≤730 天 0.25%，超过 730 天 0）';
    wrap.appendChild(
      h(
        'div',
        { class: 'sim-hint' },
        shareClass === 'C'
          ? `C 类份额：免申购费（按日计提销售服务费），适合短期持有；${tierText}。`
          : `A 类份额：申购费 ${ratePct(subRate, 2)}（从申购金额中扣除），适合长期持有；${tierText}。`,
      ),
    );
    wrap.appendChild(h('div', { class: 'sim-hint' }, '交易日 15:00 前提交按当日净值，15:00 后顺延至下一交易日；份额/资金 T+1 确认（待确认）。'));

    wrap.appendChild(
      h(
        'button',
        {
          type: 'button',
          class: `btn btn-lg btn-block sim-submit ${fundAction === 'subscribe' ? 'btn-primary' : 'sim-btn-sell'} ${prof ? '' : 'disabled'}`,
          disabled: !prof,
          onclick: () => {
            if (!prof) {
              toast('基金净值尚未就绪，请稍候', 'error');
              return;
            }
            submitFund(fundAction);
          },
        },
        fundAction === 'subscribe' ? '提交申购申请' : '提交赎回申请',
      ),
    );
    return wrap;
  }

  function renderForm() {
    formWrap.innerHTML = '';
    if (!selected) {
      formWrap.appendChild(h('div', { class: 'sim-pick-empty' }, '请选择交易标的'));
      return;
    }
    const isFund = selected.market === 'FUND' || selected.type === 'fund';
    if (isFund) {
      if (mode === 'live') formWrap.appendChild(renderFundForm());
      else formWrap.appendChild(h('div', { class: 'sim-pick-empty' }, '重演模式不支持场外基金'));
    } else {
      formWrap.appendChild(renderStockForm());
    }
  }

  function renderSheet(scrollTop = false) {
    if (!sheetAlive) return;
    body.dataset.market = selected && selected.market === 'US' ? 'US' : 'CN';
    resultWrap.innerHTML = '';
    if (result) resultWrap.appendChild(buildResultCard(result));
    renderPickerHeader();
    renderPickerTools();
    renderPickerList();
    renderForm();
    if (scrollTop && bodyEl) bodyEl.scrollTop = 0;
  }

  updateScopeChips();
  renderSheet(false);

  const sheet = showSheet({
    title: mode === 'replay' ? '重演交易' : '模拟交易',
    content: () => body,
    onClose: () => {
      sheetAlive = false;
    },
  });
  bodyEl = sheet && sheet.el ? sheet.el.querySelector('.sheet-body') : null;
  if (selected) {
    if (selected.market === 'FUND' || selected.type === 'fund') {
      if (mode === 'live') ensureFundProfile(selected.code);
    } else if (mode === 'live') {
      ensureLiveQuote(selected);
    }
  }
}

/* ============================================================
   实时账户渲染
   ============================================================ */

function buildLiveHeader() {
  return h(
    'div',
    { class: 'page-head' },
    h('div', {}, h('div', { class: 'page-title' }, '模拟盘'), h('div', { class: 'page-sub' }, '用虚拟资金，按真实规则交易')),
    h('button', { type: 'button', class: 'btn btn-gold btn-sm sim-replay-entry', onclick: openReplayChooser }, '历史重演'),
  );
}

function buildLiveActionBar() {
  const scope = liveMarket === 'USD' ? 'US' : 'CN';
  return h(
    'div',
    { class: 'sim-actionbar' },
    h(
      'button',
      { type: 'button', class: 'btn btn-primary', onclick: () => openTradeSheet({ mode: 'live', scope, initialAsset: defaultAssetForScope(scope, 'buy'), side: 'buy' }) },
      '买入',
    ),
    h(
      'button',
      { type: 'button', class: 'btn sim-btn-sell', onclick: () => openTradeSheet({ mode: 'live', scope, initialAsset: defaultAssetForScope(scope, 'sell'), side: 'sell' }) },
      '卖出',
    ),
    h(
      'button',
      {
        type: 'button',
        class: 'btn btn-soft',
        onclick: () => openTradeSheet({ mode: 'live', scope: 'FUND', initialAsset: defaultAssetForScope('FUND', 'buy', 'subscribe'), side: 'buy', fundAction: 'subscribe' }),
      },
      '基金申购',
    ),
    h(
      'button',
      {
        type: 'button',
        class: 'btn btn-ghost',
        onclick: () => openTradeSheet({ mode: 'live', scope: 'FUND', initialAsset: defaultAssetForScope('FUND', 'sell', 'redeem'), side: 'sell', fundAction: 'redeem' }),
      },
      '基金赎回',
    ),
  );
}

function defaultAssetForScope(scope, side, fundAction) {
  const st = safeLiveStateRead();
  if (scope === 'FUND') {
    const funds = (ASSETS || []).filter((a) => a && a.market === 'FUND');
    if (fundAction === 'redeem' || side === 'sell') {
      const heldCode = st && st.fundHoldings ? Object.keys(st.fundHoldings).find((c) => heldFundShares(st, c) > 0) : null;
      if (heldCode) {
        const fh = st.fundHoldings[heldCode];
        return findFundAsset(heldCode, fh && fh.shareClass) || funds.find((a) => a.code === heldCode) || null;
      }
      return funds[0] || null;
    }
    return funds[0] || null;
  }
  const market = scope === 'US' ? 'US' : 'CN';
  const accKey = market === 'US' ? 'USD' : 'CNY';
  const positions = st && st.accounts && st.accounts[accKey] && st.accounts[accKey].positions ? Object.values(st.accounts[accKey].positions).filter((p) => p && Number(p.qty) > 0) : [];
  if (side === 'sell' && positions.length) return resolveAssetForPosition(positions[0], market);
  return (ASSETS || []).find((a) => a && a.market === market && a.type !== 'fund' && a.type !== 'index') || null;
}

function openFundSheet(asset, fundAction) {
  openTradeSheet({
    mode: 'live',
    scope: 'FUND',
    initialAsset: asset || defaultAssetForScope('FUND', fundAction === 'redeem' ? 'sell' : 'buy', fundAction),
    side: fundAction === 'redeem' ? 'sell' : 'buy',
    fundAction,
  });
}

function openTradeForAsset(asset, side, opts = {}) {
  const sess = getReplaySession();
  if (opts.mode === 'replay' || sess) {
    const target = asset || currentReplaySelectedAsset();
    if (target) openReplayTradeSheet(target, side);
    return;
  }
  if (!asset) return;
  if (asset.market === 'FUND' || asset.type === 'fund') {
    openFundSheet(asset, side === 'sell' ? 'redeem' : 'subscribe');
  } else {
    openTradeSheet({ mode: 'live', scope: asset.market === 'US' ? 'US' : 'CN', initialAsset: asset, side });
  }
}

function refreshMainView() {
  const sess = getReplaySession();
  if (sess) {
    if (replayDatasetRef && replayDatasetRef.id === sess.datasetId) repaintReplayFromStore();
    else if (ctxRef && typeof ctxRef.rerender === 'function') ctxRef.rerender();
    return;
  }
  if (rootEl) paintLive();
}

function paintLive() {
  if (!rootEl) return;
  let state;
  try {
    state = loadLiveState();
  } catch (e) {
    console.warn('[sim] loadLiveState failed', e);
    state = liveState || createAccountState();
  }
  liveState = state;
  const quotes = buildPortfolioQuotes(liveQuotes, liveProfiles);
  const portfolio = safePortfolio(state, quotes);
  const curKey = liveMarket === 'USD' ? 'USD' : 'CNY';
  const market = curKey === 'USD' ? 'US' : 'CN';
  const currency = curKey;
  const acc = (portfolio && portfolio[curKey]) || {};

  const page = h('div', { class: 'sim-page sim-live-page', dataset: { market } });
  page.appendChild(buildLiveHeader());
  if (quotesUnavailable) page.appendChild(h('div', { class: 'banner sim-banner' }, '⚠️ 行情暂不可用，按成本估值'));
  page.appendChild(
    buildAccountCard({
      portfolio,
      curKey,
      market,
      showSeg: true,
      onSwitch: (k) => {
        if (k !== liveMarket) {
          liveMarket = k;
          paintLive();
        }
      },
    }),
  );

  const positions = (acc.positions || []).filter((p) => p && (Number(p.qty) || 0) > 0);
  const funds = curKey === 'CNY' ? (acc.funds || []).filter((f) => f && (Number(f.shares) || 0) > 0) : [];
  const holdingCount = positions.length + funds.length;
  page.appendChild(
    h('div', { class: 'sim-sec-title' }, h('span', {}, '持仓'), h('span', { class: 'sim-more' }, holdingCount ? `${holdingCount} 项` : '暂无持仓')),
  );
  if (holdingCount) {
    const list = h('div', { class: 'card sim-card-list' });
    for (const pos of positions) list.appendChild(buildStockHolding(pos, currency, market, { mode: 'live' }));
    for (const f of funds) list.appendChild(buildFundHolding(f, state, currency));
    page.appendChild(list);
  } else {
    page.appendChild(
      h(
        'div',
        { class: 'card sim-empty-card' },
        emptyState({
          icon: '💼',
          title: curKey === 'USD' ? '美元账户暂无持仓' : '暂无持仓',
          desc: '点击下方“买入”或“基金申购”，用虚拟资金开始第一笔模拟交易',
          action: {
            text: '买入股票 / ETF',
            onClick: () => openTradeSheet({ mode: 'live', scope: market, initialAsset: defaultAssetForScope(market, 'buy'), side: 'buy' }),
          },
        }),
      ),
    );
  }

  const watch = buildWatchlist(market);
  if (watch) page.appendChild(watch);

  if (lastLiveResult) {
    page.appendChild(
      h(
        'div',
        { class: 'sim-last-result' },
        h(
          'div',
          { class: 'sim-last-result-head' },
          h('span', { class: 'small semibold' }, '最近一笔委托结果'),
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn-xs btn-ghost',
              onclick: () => {
                lastLiveResult = null;
                paintLive();
              },
            },
            '知道了',
          ),
        ),
        buildResultCard(lastLiveResult),
      ),
    );
  }

  page.appendChild(h('div', { class: 'sim-sec-title' }, h('span', {}, '当前委托'), h('span', { class: 'sim-more' }, '限价未成交可撤单')));
  page.appendChild(buildOrdersCard(state));
  page.appendChild(h('div', { class: 'sim-sec-title' }, h('span', {}, '最近成交与基金订单'), h('span', { class: 'sim-more' }, '最多显示 10 条')));
  page.appendChild(buildHistoryCard(state));

  page.appendChild(h('div', { class: 'sim-disclaimer' }, '模拟交易使用虚拟资金与真实规则，仅供投资教育，不构成投资建议。'));
  page.appendChild(buildLiveActionBar());

  rootEl.innerHTML = '';
  rootEl.appendChild(page);
}

/* ============================================================
   参数入口 & 渲染入口
   ============================================================ */

function openFromParams(params, mode) {
  if (!params) return;
  let code = null;
  let market = null;
  let shareClass = null;
  if (typeof params === 'string') {
    code = params;
  } else if (params && typeof params === 'object') {
    code = params.assetCode || params.code || null;
    if (!code && params.secid) code = params.secid;
    if (!code && params.key) code = params.key;
    const a = params.asset;
    if (typeof a === 'string') {
      code = code || a;
    } else if (a && typeof a === 'object') {
      code = code || a.code || a.secid || a.key || null;
      market = a.market || null;
      shareClass = a.shareClass || null;
    }
  }
  if (!code) return;

  if (mode === 'replay') {
    const sess = getReplaySession();
    const dataset = replayDatasetRef;
    if (!sess || !dataset) return;
    const tradable = (dataset.assets || []).filter((a) => a && a.type !== 'index' && a.market !== 'FUND' && a.type !== 'fund');
    let target = tradable.find((a) => a.code === code || a.secid === code || a.key === code);
    if (!target) {
      const any = resolveReplayAsset(code);
      if (any && any.type !== 'index' && any.market !== 'FUND' && any.type !== 'fund') target = any;
    }
    if (target) {
      replayAssetKey = target.key || target.code;
      repaintReplayFromStore();
      openReplayTradeSheet(target, 'buy');
    }
    return;
  }

  // 市场明确时优先匹配同市场标的（避免如 000001 同时是平安银行与华夏成长混合的歧义）
  const codeMatches = (ASSETS || []).filter((x) => x && (x.code === code || x.secid === code));
  let asset = null;
  const mk = market ? String(market).toUpperCase() : null;
  if (mk) {
    asset =
      codeMatches.find((x) => x.market === mk && (!shareClass || (x.shareClass || '') === String(shareClass).toUpperCase())) ||
      codeMatches.find((x) => x.market === mk) ||
      null;
  } else {
    asset = findCatalog(code) || codeMatches[0] || null;
  }
  if (!asset && mk && mk !== 'FUND') {
    asset = {
      code,
      name: code,
      market: mk === 'US' ? 'US' : 'CN',
      type: 'stock',
      secid: params && params.asset && params.asset.secid ? params.asset.secid : code,
      board: 'main',
      currency: mk === 'US' ? 'USD' : 'CNY',
    };
  }
  if (!asset) return;
  if (asset.market === 'FUND' || asset.type === 'fund') {
    if (shareClass) asset = { ...asset, shareClass };
    openFundSheet(asset, 'subscribe');
    return;
  }
  const scope = asset.market === 'US' ? 'US' : 'CN';
  openTradeSheet({ mode: 'live', scope, initialAsset: asset, side: 'buy' });
}

function clearTimer() {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
}

function startLiveTimer() {
  clearTimer();
  refreshTimer = setInterval(async () => {
    if (!rootEl) return;
    const mySeq = renderSeq;
    if (getReplaySession()) return;
    let st;
    try {
      st = loadLiveState();
    } catch {
      return;
    }
    try {
      await refreshQuotes(st);
    } catch (e) {
      console.warn('[sim] timer refreshQuotes failed', e);
    }
    if (mySeq !== renderSeq || !rootEl || getReplaySession()) return;
    try {
      await processLivePending();
    } catch {
      /* ignore */
    }
    if (mySeq !== renderSeq || !rootEl || getReplaySession()) return;
    paintLive();
  }, 30000);
}

async function renderReplayEntry(root, ctx, seq, session, params) {
  root.innerHTML = '';
  root.appendChild(
    h(
      'div',
      { class: 'sim-page' },
      h(
        'div',
        { class: 'sim-replay-banner' },
        h('div', { class: 'sim-replay-banner-main' }, '历史重演 · ', h('span', { class: 'sim-replay-title' }, (REPLAY_META[session.datasetId] && REPLAY_META[session.datasetId].title) || session.datasetId)),
      ),
      h('div', { class: 'card card-pad sim-loading' }, spinner('正在加载历史重演数据…')),
    ),
  );
  let dataset;
  try {
    dataset = await loadReplayDataset(session.datasetId);
  } catch (e) {
    if (seq !== renderSeq) return;
    root.innerHTML = '';
    root.appendChild(
      h(
        'div',
        { class: 'sim-page' },
        h(
          'div',
          { class: 'card card-pad sim-error-card' },
          h('div', { style: 'font-size:32px' }, '📉'),
          h('div', { class: 'bold mt-8' }, '历史重演数据加载失败'),
          h('div', { class: 'small muted mt-4' }, String((e && e.message) || e || '请检查网络后重试')),
          h(
            'div',
            { class: 'row gap-8 mt-12' },
            h(
              'button',
              {
                type: 'button',
                class: 'btn btn-primary btn-sm',
                onclick: () => {
                  if (ctxRef && typeof ctxRef.rerender === 'function') ctxRef.rerender();
                  else render(root, ctx);
                },
              },
              '重试',
            ),
            h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: exitReplay }, '退出重演'),
          ),
        ),
      ),
    );
    return;
  }
  if (seq !== renderSeq) return;
  let dates = [];
  try {
    dates = getReplayDates(dataset) || [];
  } catch {
    dates = [];
  }
  if (!dataset || !dates.length) {
    root.innerHTML = '';
    root.appendChild(
      h(
        'div',
        { class: 'sim-page' },
        h(
          'div',
          { class: 'card card-pad sim-error-card' },
          h('div', { style: 'font-size:32px' }, '📭'),
          h('div', { class: 'bold mt-8' }, '重演数据为空'),
          h('div', { class: 'small muted mt-4' }, '该数据集暂无可用行情，请选择其他数据集。'),
          h('div', { class: 'row gap-8 mt-12' }, h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: exitReplay }, '退出重演')),
        ),
      ),
    );
    return;
  }
  const norm = prepareReplaySession(session, dataset, dates);
  replayDatasetRef = dataset;
  paintReplay(norm, dataset, dates);
  if (params) {
    try {
      openFromParams(params, 'replay');
    } catch (e) {
      console.warn('[sim] open params failed', e);
    }
  }
}

/**
 * 渲染模拟盘 Tab
 * @param {HTMLElement} root 容器（#view）
 * @param {{ rerender: Function, navigate: Function }} ctx 视图上下文
 */
export async function render(root, ctx) {
  rootEl = root;
  ctxRef = ctx;
  const seq = ++renderSeq;
  clearTimer();
  closeActiveSheet();
  let params = null;
  try {
    params = takeParams('sim');
  } catch {
    params = null;
  }

  const session = store.get('simReplay', null);
  if (session && session.active && session.datasetId) {
    await renderReplayEntry(root, ctx, seq, session, params);
    return;
  }

  // 实时模式：先展示 loading
  root.innerHTML = '';
  root.appendChild(
    h(
      'div',
      { class: 'sim-page' },
      buildLiveHeader(),
      h('div', { class: 'card card-pad sim-loading' }, spinner('正在获取实时行情…')),
    ),
  );

  let state0;
  try {
    state0 = loadLiveState();
  } catch (e) {
    console.warn('[sim] init state failed', e);
    state0 = createAccountState();
    store.set('sim', state0);
  }
  try {
    await refreshQuotes(state0);
  } catch (e) {
    console.warn('[sim] refreshQuotes failed', e);
    quotesUnavailable = true;
  }
  if (seq !== renderSeq) return;
  try {
    await processLivePending();
  } catch (e) {
    console.warn('[sim] processLivePending failed', e);
  }
  if (seq !== renderSeq) return;
  paintLive();
  if (params) {
    try {
      openFromParams(params, 'live');
    } catch (e) {
      console.warn('[sim] openFromParams failed', e);
    }
  }
  startLiveTimer();
}

/** 离开 Tab 时清理定时器与弹层 */
export function unmount() {
  renderSeq++;
  clearTimer();
  rootEl = null;
  ctxRef = null;
  closeActiveSheet();
}
