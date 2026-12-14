/**
 * 数据层：东方财富实时报价 / 日 K / 场外基金资料 / 历史重演数据。
 *
 * 约定：
 * - 顶层不访问 document / window，可被 node --test 直接导入。
 * - 网络请求 8 秒超时（AbortController）；失败时降级读取 store 中的 cache:* 旧缓存。
 * - 缓存结构统一为 { t: 时间戳, data }；报价 60s、K 线 10min、基金 6h、重演数据永久。
 */
import { store } from '../core/store.js';
import { roundTo } from '../core/util.js';

const TIMEOUT_MS = 8000;
const QUOTE_TTL = 60 * 1000;
const KLINE_TTL = 10 * 60 * 1000;
const FUND_TTL = 6 * 60 * 60 * 1000;

const QUOTE_FIELDS = 'f12,f13,f14,f2,f18,f3,f124,f152';
const KLINE_FIELDS1 = 'f1,f2,f3,f4,f5,f6';
const KLINE_FIELDS2 = 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61';
const ADJUST_FQT = { qfq: 1, hfq: 2, none: 0, bfq: 0, '': 0 };

/** 数字兼容解析：'-'、''、null 等返回 null */
function num(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v ?? '').trim();
  if (!s || s === '-' || s === '--') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** 读取缓存；ttl 为 null 表示永久。allowStale=true 时忽略过期时间。 */
function readCache(key, ttl, { allowStale = false } = {}) {
  const entry = store.get(key, null);
  if (!entry || typeof entry !== 'object' || !('data' in entry)) return null;
  if (!allowStale && ttl != null) {
    const t = Number(entry.t);
    if (!Number.isFinite(t) || Date.now() - t > ttl) return null;
  }
  return entry.data;
}

function writeCache(key, data) {
  store.set(key, { t: Date.now(), data });
}

/** fetch JSON，超时/网络错误统一抛出（调用方再包装中文提示） */
async function fetchJson(url) {
  if (typeof fetch !== 'function') throw new Error('当前环境不支持网络请求');
  const ctrl = new AbortController();
  const timer = setTimeout(() => {
    try {
      ctrl.abort();
    } catch {
      /* ignore */
    }
  }, TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res || !res.ok) throw new Error(`HTTP ${res?.status ?? '请求失败'}`);
    return await res.json();
  } catch (err) {
    if (err?.name === 'AbortError' || ctrl.signal?.aborted) throw new Error('请求超时');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 解析东财 ulist 批量报价（请求带 fltt=2）。
 *
 * 实测结论（600519 / 510300 / 105.AAPL）：
 * - 不传 fltt 时：A 股 f2 放大 100、ETF 与美股放大 1000（f152 恒为 2，不能据此还原价格，
 *   f59 在 ulist 中也不是价格小数位）；f3 为百分比×100。
 * - 传 fltt=2 时：f2 / f18 直接为十进制价格，f3 直接为百分比数值（0.07 表示 +0.07%）。
 * 因此批量报价统一使用 fltt=2，解析时不再缩放。
 * f124 为秒级时间戳；f13 为市场号（1 沪 / 0 深 / 105-107 美）。
 * @param {object} json
 * @returns {Array<{secid:string,code:string,market:number,name:string,price:number,prevClose:number,changePct:number,time:number|null}>}
 */
export function parseUlist(json) {
  const diff = json?.data?.diff;
  const list = Array.isArray(diff) ? diff : diff && typeof diff === 'object' ? Object.values(diff) : [];
  const out = [];
  for (const it of list) {
    if (!it || typeof it !== 'object') continue;
    const code = String(it.f12 ?? '').trim();
    const market = num(it.f13);
    const price = num(it.f2);
    if (!code || market == null || price == null) continue;

    const rawPrev = num(it.f18);
    const prevClose = rawPrev != null ? rawPrev : price;

    const rawPct = num(it.f3);
    const changePct =
      rawPct != null
        ? rawPct
        : prevClose > 0
          ? roundTo(((price - prevClose) / prevClose) * 100, 4)
          : 0;

    const ts = num(it.f124);
    out.push({
      secid: `${market}.${code}`,
      code,
      market,
      name: String(it.f14 ?? '').trim() || code,
      price,
      prevClose,
      changePct,
      time: ts != null ? ts * 1000 : null,
    });
  }
  return out;
}

/**
 * 解析东财 kline 返回。klines 每项为
 * "日期,开,收,高,低,量,额,振幅,涨跌幅,涨跌额,换手"。
 * 首根 pc 取 preKPrice（区间前一日收盘），其后取上一根收盘；非正价格的行会被剔除。
 * @param {object} json
 * @returns {Array<{d:string,o:number,h:number,l:number,c:number,v:number,pc:number}>}
 */
export function parseKline(json) {
  const data = json?.data;
  const rows = Array.isArray(data?.klines) ? data.klines : [];
  const preK = num(data?.preKPrice);
  let prevClose = preK != null && preK > 0 ? preK : null;
  const bars = [];
  for (const row of rows) {
    if (typeof row !== 'string') continue;
    const p = row.split(',');
    if (p.length < 6) continue;
    const d = String(p[0] ?? '').trim();
    const o = num(p[1]);
    const c = num(p[2]);
    const h = num(p[3]);
    const l = num(p[4]);
    const v = num(p[5]);
    if (!d || o == null || c == null || h == null || l == null) continue;
    if (!(o > 0 && c > 0 && h > 0 && l > 0)) continue;
    const pc = prevClose != null && prevClose > 0 ? prevClose : o;
    bars.push({ d, o, h, l, c, v: v ?? 0, pc });
    prevClose = c;
  }
  return bars;
}

/**
 * 解析 pingzhongdata 全局变量（对象或原始 JS 文本）。
 * fund_Rate / fund_sourceRate 为百分比字符串（"0.15" 表示 0.15% -> 0.0015）。
 * Data_netWorthTrend x 为北京时间当日 0 点对应的毫秒时间戳，转换为 YYYY-MM-DD。
 * @param {object|string} source
 * @param {string} [fallbackCode]
 * @returns {{code:string,name:string,nav:number|null,navDate:string|null,navTrend:Array<{date:string,nav:number}>,subRate:number,sourceRate:number}}
 */
export function parsePingzhong(source, fallbackCode = '') {
  let g;
  if (typeof source === 'string') {
    g = {};
    const pickString = (name) => {
      const m = source.match(new RegExp(`var\\s+${name}\\s*=\\s*("(?:[^"\\\\]|\\\\.)*")`));
      if (!m) return undefined;
      try {
        return JSON.parse(m[1]);
      } catch {
        return undefined;
      }
    };
    g.fS_name = pickString('fS_name');
    g.fS_code = pickString('fS_code');
    g.fund_Rate = pickString('fund_Rate');
    g.fund_sourceRate = pickString('fund_sourceRate');
    const tm = source.match(/var\s+Data_netWorthTrend\s*=\s*(\[[\s\S]*?\]);/);
    if (tm) {
      try {
        g.Data_netWorthTrend = JSON.parse(tm[1]);
      } catch {
        g.Data_netWorthTrend = [];
      }
    }
  } else if (source && typeof source === 'object') {
    g = source;
  } else {
    g = {};
  }

  const name = String(g.fS_name ?? '').trim();
  if (!name) throw new Error('基金资料格式异常');

  const pctToRate = (v) => {
    const n = num(v);
    return n == null ? 0 : roundTo(n / 100, 6);
  };

  const rawTrend = Array.isArray(g.Data_netWorthTrend) ? g.Data_netWorthTrend : [];
  const points = [];
  for (const item of rawTrend) {
    const x = num(item?.x);
    const y = num(item?.y);
    if (x == null || y == null) continue;
    // 加 8 小时按北京时间取日期，避免浏览器时区影响
    const date = new Date(x + 8 * 3600 * 1000).toISOString().slice(0, 10);
    points.push({ x, date, nav: y });
  }
  points.sort((a, b) => a.x - b.x);
  const navTrend = points.slice(-250).map(({ date, nav }) => ({ date, nav }));
  const last = navTrend[navTrend.length - 1] || null;

  return {
    code: String(g.fS_code ?? fallbackCode ?? '').trim(),
    name,
    nav: last ? last.nav : null,
    navDate: last ? last.date : null,
    navTrend,
    subRate: pctToRate(g.fund_Rate),
    sourceRate: pctToRate(g.fund_sourceRate),
  };
}

/**
 * 批量报价。无 secid 的标的（场外基金）会被跳过。
 * @param {Array<object>} assets Asset 数组（也可传含 code/secid/name/currency 的持仓对象）
 * @returns {Promise<Object<string, {code:string,name:string,price:number,prevClose:number,changePct:number,time:number|null,currency:string}>>}
 */
export async function getQuotes(assets) {
  const list = (Array.isArray(assets) ? assets : []).filter(
    (a) => a && typeof a.secid === 'string' && a.secid.trim(),
  );
  if (!list.length) return {};

  const secids = [...new Set(list.map((a) => a.secid.trim()))].sort((a, b) => a.localeCompare(b));
  const key = `cache:quotes:${secids.join(',')}`;
  const fresh = readCache(key, QUOTE_TTL);
  if (fresh) return fresh;
  const stale = readCache(key, QUOTE_TTL, { allowStale: true });

  try {
    const url = `https://push2.eastmoney.com/api/qt/ulist.np/get?secids=${secids.join(',')}&fields=${QUOTE_FIELDS}&fltt=2`;
    const parsed = parseUlist(await fetchJson(url));
    if (!parsed.length) throw new Error('未返回有效报价');

    const bySecid = new Map(parsed.map((q) => [q.secid.toUpperCase(), q]));
    const out = {};
    for (const asset of list) {
      const q = bySecid.get(String(asset.secid).toUpperCase());
      if (!q) continue;
      const market = asset.market || ([105, 106, 107].includes(q.market) ? 'US' : 'CN');
      const code = String(asset.code ?? q.code);
      out[code] = {
        code,
        name: asset.name || q.name,
        price: q.price,
        prevClose: q.prevClose,
        changePct: q.changePct,
        time: q.time,
        currency: asset.currency || (market === 'US' ? 'USD' : 'CNY'),
      };
    }
    if (!Object.keys(out).length) throw new Error('未返回有效报价');
    writeCache(key, out);
    return out;
  } catch (err) {
    if (stale) return stale;
    throw new Error(`行情获取失败，请检查网络后重试（${err?.message || '网络异常'}）`);
  }
}

/**
 * 日 K 线（最近 count 根，默认前复权）。指数强制 fqt=0。
 * 说明：东财接口在带 beg=0 时会忽略 lmt，因此省略 beg 以只取最近 count 根。
 * @param {object|string} asset Asset 或 secid
 * @param {{count?:number, adjust?:'qfq'|'hfq'|'none'|'bfq'}} [opts]
 * @returns {Promise<Array<{d:string,o:number,h:number,l:number,c:number,v:number,pc:number}>>}
 */
export async function getKline(asset, { count = 120, adjust = 'qfq' } = {}) {
  const secid = typeof asset === 'string' ? asset : asset?.secid;
  if (!secid) throw new Error('该标的缺少行情代码，无法获取 K 线');
  const type = typeof asset === 'object' && asset ? asset.type : undefined;
  const fqt = type === 'index' ? 0 : (ADJUST_FQT[adjust] ?? 1);
  const limit = Math.max(1, Math.min(1000, Math.trunc(Number(count) || 120)));
  const key = `cache:kline:${secid}:${fqt}:${limit}`;
  const fresh = readCache(key, KLINE_TTL);
  if (fresh) return fresh;
  const stale = readCache(key, KLINE_TTL, { allowStale: true });

  try {
    const url =
      `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${secid}` +
      `&klt=101&fqt=${fqt}&end=20500101&lmt=${limit}` +
      `&fields1=${KLINE_FIELDS1}&fields2=${KLINE_FIELDS2}`;
    const bars = parseKline(await fetchJson(url)).slice(-limit);
    if (!bars.length) throw new Error('未返回 K 线数据');
    writeCache(key, bars);
    return bars;
  } catch (err) {
    if (stale) return stale;
    throw new Error(`K 线获取失败，请检查网络后重试（${err?.message || '网络异常'}）`);
  }
}

/** 浏览器端通过 <script> 注入 pingzhongdata，读取其全局变量（8 秒超时） */
function loadPingzhongGlobals(code) {
  return new Promise((resolve, reject) => {
    if (typeof document === 'undefined' || !document?.createElement) {
      reject(new Error('获取基金资料需要在浏览器环境中运行'));
      return;
    }
    const keys = ['fS_name', 'fS_code', 'fund_Rate', 'fund_sourceRate', 'Data_netWorthTrend'];
    // 先清掉旧值，避免脚本加载失败时误读上一只基金的数据
    for (const k of keys) {
      try {
        globalThis[k] = undefined;
      } catch {
        /* ignore */
      }
    }

    const script = document.createElement('script');
    script.src = `https://fund.eastmoney.com/pingzhongdata/${code}.js?rt=${Date.now()}`;
    script.async = true;

    let done = false;
    let timer = null;
    const finish = (err) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      script.onload = null;
      script.onerror = null;
      try {
        script.remove?.();
      } catch {
        /* ignore */
      }
      if (err) {
        reject(err);
        return;
      }
      const globals = {};
      for (const k of keys) globals[k] = globalThis[k];
      for (const k of keys) {
        try {
          globalThis[k] = undefined;
        } catch {
          /* ignore */
        }
      }
      resolve(globals);
    };

    script.onload = () => finish(null);
    script.onerror = () => finish(new Error('基金资料加载失败'));
    timer = setTimeout(() => finish(new Error('基金资料加载超时')), TIMEOUT_MS);

    const parent = document.head || document.body || document.documentElement;
    if (!parent?.appendChild) {
      finish(new Error('获取基金资料需要在浏览器环境中运行'));
      return;
    }
    parent.appendChild(script);
  });
}

/**
 * 场外基金资料（最近 250 个净值点）。仅浏览器可用；Node 下抛中文错误。
 * @param {string} code 6 位基金代码
 * @returns {Promise<{code:string,name:string,nav:number|null,navDate:string|null,navTrend:Array<{date:string,nav:number}>,subRate:number,sourceRate:number}>}
 */
export async function getFundProfile(code) {
  const fundCode = String(code ?? '').trim();
  if (!/^\d{6}$/.test(fundCode)) throw new Error('基金代码格式不正确');

  const key = `cache:fund:${fundCode}`;
  const fresh = readCache(key, FUND_TTL);
  if (fresh) return fresh;
  const stale = readCache(key, FUND_TTL, { allowStale: true });

  if (typeof document === 'undefined' || !document?.createElement) {
    if (stale) return stale;
    throw new Error('获取基金资料需要在浏览器环境中运行');
  }

  try {
    const globals = await loadPingzhongGlobals(fundCode);
    const profile = parsePingzhong(globals, fundCode);
    profile.code = fundCode;
    writeCache(key, profile);
    return profile;
  } catch (err) {
    if (stale) return stale;
    throw new Error(`基金资料获取失败，请检查网络或基金代码（${fundCode}）`);
  }
}

/**
 * 加载历史重演数据集（永久缓存）。
 * @param {string} id 如 'cn-2024-924'
 * @returns {Promise<object>} 符合 SPEC 第 3 节 schema
 */
export async function loadReplay(id) {
  const datasetId = String(id ?? '').trim();
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(datasetId)) throw new Error('重演数据编号不正确');

  const key = `cache:replay:${datasetId}`;
  const cached = readCache(key, null);
  if (cached) return cached;

  try {
    const json = await fetchJson(`./content/replay/${datasetId}.json`);
    if (!json || typeof json !== 'object' || !json.bars || !Array.isArray(json.assets)) {
      throw new Error('数据格式不正确');
    }
    writeCache(key, json);
    return json;
  } catch (err) {
    throw new Error(`重演数据加载失败：${datasetId}（${err?.message || '网络异常'}）`);
  }
}

/**
 * 清空指定前缀的缓存（默认全部 cache:*）。
 * @param {string} prefix
 * @returns {number} 清除条数
 */
export function clearCache(prefix = 'cache:') {
  const p = String(prefix ?? 'cache:');
  if (!p) return 0;
  let n = 0;
  for (const key of store.keys()) {
    if (key.startsWith(p)) {
      store.remove(key);
      n++;
    }
  }
  return n;
}
