/**
 * 数据层测试：目录结构、东财返回解析、缓存与降级。
 * 全部使用 mock fetch，不依赖外网。
 */
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { ASSETS, REPLAY_IDS, findAsset, searchAssets } from '../js/data/catalog.js';
import {
  getQuotes,
  getKline,
  getFundProfile,
  loadReplay,
  clearCache,
  parseUlist,
  parseKline,
  parsePingzhong,
} from '../js/data/api.js';
import { store } from '../js/core/store.js';

const originalFetch = globalThis.fetch;
const originalDocument = globalThis.document;

/** 构造 Response 形状 */
function jsonResponse(obj, { ok = true, status = 200 } = {}) {
  return { ok, status, json: async () => obj };
}

/** 真实结构的 ulist fixture（请求带 fltt=2：f2/f18 为十进制价格，f3 为百分比数值） */
const ULIST_FIXTURE = {
  rc: 0,
  data: {
    total: 5,
    diff: [
      { f2: 1539.8, f3: -0.14, f12: '600519', f13: 1, f14: '贵州茅台', f18: 1542, f124: 1797235908, f152: 2 },
      { f2: 4.07, f3: 0.07, f12: '510300', f13: 1, f14: '沪深300ETF华泰柏瑞', f18: 4.067, f124: 1797235911, f152: 2 },
      { f2: 338.55, f3: -0.03, f12: 'AAPL', f13: 105, f14: '苹果', f18: 338.65, f124: 1797261667, f152: 2 },
      { f2: 11.96, f3: -1.16, f12: '000001', f13: 0, f14: '平安银行', f18: 12.1, f124: 1797233676, f152: 2 },
      { f2: '-', f3: '-', f12: '000002', f13: 0, f14: '万科A', f18: 8.1, f152: 2 },
    ],
  },
};

/** 真实结构的 kline fixture */
const KLINE_FIXTURE = {
  rc: 0,
  data: {
    code: '600519',
    market: 1,
    name: '贵州茅台',
    decimal: 2,
    dktotal: 6063,
    preKPrice: 1339.73,
    klines: [
      '2024-09-02,1326.54,1291.54,1334.54,1291.54,34135,4801049927.00,3.21,-3.60,-48.19,0.27',
      '2024-09-03,1294.54,1306.54,1311.52,1289.56,17888,2516125842.00,1.70,1.16,15.00,0.14',
    ],
  },
};

/** 净值序列：x 为北京时间当日 0 点对应的时间戳 */
function navTrendFixture(n = 260) {
  const start = Date.UTC(2023, 0, 1, 16); // 2023-01-02 00:00 北京时间
  const list = [];
  for (let i = 0; i < n; i++) {
    list.push({ x: start + i * 86400000, y: 1 + i / 1000, equityReturn: 0.1 });
  }
  return list;
}

function beijingDate(ms) {
  return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

beforeEach(() => {
  clearCache();
  globalThis.fetch = originalFetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.document = originalDocument;
});

// ---------------------------------------------------------------- catalog

test('catalog：各市场数量满足要求', () => {
  const count = (market, type) =>
    ASSETS.filter((a) => a.market === market && (!type || a.type === type)).length;
  assert.ok(count('CN', 'stock') >= 12, 'A 股 >= 12');
  assert.ok(count('CN', 'etf') >= 6, 'ETF >= 6');
  assert.ok(count('FUND') >= 8, '场外基金 >= 8');
  assert.ok(count('US') >= 8, '美股 >= 8');
  assert.deepEqual(REPLAY_IDS, ['cn-2015-crash', 'cn-2024-924', 'us-2020-covid']);
});

test('catalog：Asset 字段完整且规则正确', () => {
  const seen = new Set();
  const t0Codes = new Set(['518880', '513100', '511010', '513050', '159920']);

  for (const a of ASSETS) {
    const tag = `${a.market}:${a.code}`;
    assert.ok(!seen.has(tag), `重复标的 ${tag}`);
    seen.add(tag);

    assert.ok(['CN', 'US', 'FUND'].includes(a.market), `${tag} market`);
    assert.ok(['stock', 'etf', 'fund', 'index'].includes(a.type), `${tag} type`);
    assert.ok(['CNY', 'USD'].includes(a.currency), `${tag} currency`);
    assert.equal(typeof a.name, 'string', `${tag} name`);
    assert.ok(a.name.length > 0, `${tag} name 非空`);
    assert.equal(typeof a.t0, 'boolean', `${tag} t0`);
    assert.ok('board' in a, `${tag} board 字段存在`);

    if (a.market === 'CN') {
      assert.match(a.code, /^\d{6}$/, `${tag} 6 位代码`);
      assert.match(a.secid, /^[01]\.\d{6}$/, `${tag} secid`);
      const expectPrefix = /^[56]/.test(a.code) ? '1.' : '0.';
      assert.ok(a.secid.startsWith(expectPrefix), `${tag} secid 交易所前缀`);
      if (a.type === 'stock') {
        const expected = a.code.startsWith('300') ? 'gem' : a.code.startsWith('688') ? 'star' : 'main';
        assert.equal(a.board, expected, `${tag} board`);
      } else if (a.type === 'etf') {
        assert.ok(['main', 'gem', 'star'].includes(a.board), `${tag} ETF board`);
        if (a.code === '588000') assert.equal(a.board, 'star');
        if (a.code === '159915') assert.equal(a.board, 'gem');
        assert.equal(a.t0, t0Codes.has(a.code), `${tag} ETF t0`);
      }
    } else if (a.market === 'US') {
      assert.match(a.code, /^[A-Z]+$/, `${tag} 美股代码大写`);
      assert.match(a.secid, /^(105|106|107)\.[A-Z]+$/, `${tag} 美股 secid`);
      assert.equal(a.board, null, `${tag} 美股 board 为 null`);
      assert.equal(a.currency, 'USD');
    } else {
      assert.equal(a.secid, undefined, `${tag} FUND 无 secid`);
      assert.equal(a.type, 'fund');
      assert.equal(a.currency, 'CNY');
      assert.ok(['A', 'C'].includes(a.shareClass), `${tag} shareClass`);
      assert.equal(a.board, null);
    }
  }

  assert.ok(ASSETS.some((a) => a.type === 'stock' && a.board === 'gem'));
  assert.ok(ASSETS.some((a) => a.type === 'stock' && a.board === 'star'));
  assert.ok(ASSETS.some((a) => a.type === 'etf' && a.t0 === true));
  assert.ok(ASSETS.some((a) => a.type === 'etf' && a.t0 === false));
});

test('catalog：findAsset / searchAssets', () => {
  assert.equal(findAsset('600519')?.name, '贵州茅台');
  assert.equal(findAsset('1.600519')?.code, '600519');
  assert.equal(findAsset('sh600519')?.name, '贵州茅台');
  assert.equal(findAsset('105.AAPL')?.name, '苹果');
  assert.equal(findAsset('aapl')?.name, '苹果');
  assert.equal(findAsset('000001')?.name, '平安银行', '同代码时优先返回 A 股');
  assert.equal(findAsset('FUND:000001')?.market, 'FUND');
  assert.equal(findAsset('茅台')?.name, '贵州茅台');
  assert.equal(findAsset(''), null);
  assert.equal(findAsset('不存在的标的'), null);

  const etfs = searchAssets('ETF', 50);
  assert.ok(etfs.length >= 6);
  assert.ok(etfs.every((a) => /ETF/i.test(a.name)));

  const limited = searchAssets('300', 5);
  assert.equal(limited.length, 5);
  assert.ok(searchAssets('300').some((a) => a.code === '300750'));
  assert.equal(searchAssets('').length, 20, '空关键字返回前 20 个');
});

// ---------------------------------------------------------------- parsers

test('parseUlist：fltt=2 十进制价格、百分比与停牌过滤', () => {
  const quotes = parseUlist(ULIST_FIXTURE);
  assert.equal(quotes.length, 4, 'f2 为 "-" 的停牌项被跳过');

  const moutai = quotes.find((q) => q.secid === '1.600519');
  assert.equal(moutai.code, '600519');
  assert.equal(moutai.market, 1);
  assert.equal(moutai.price, 1539.8);
  assert.equal(moutai.prevClose, 1542);
  assert.equal(moutai.changePct, -0.14);
  assert.equal(moutai.time, 1797235908000, 'f124 秒转毫秒');

  const etf = quotes.find((q) => q.code === '510300');
  assert.equal(etf.price, 4.07);
  assert.equal(etf.prevClose, 4.067);
  assert.equal(etf.changePct, 0.07);

  const aapl = quotes.find((q) => q.secid === '105.AAPL');
  assert.equal(aapl.price, 338.55);
  assert.equal(aapl.prevClose, 338.65);
  assert.equal(aapl.changePct, -0.03);

  // 三位小数、缺 f18、缺 f3 的兼容
  const extra = parseUlist({
    data: {
      diff: [
        { f2: 12.345, f18: 12.3, f3: 0.37, f12: 'X1', f13: 107, f14: '测试一' },
        { f2: 4.0, f18: 3.8, f12: 'X2', f13: 106, f14: '测试二' },
        { f2: 5.0, f12: 'X3', f13: 1, f14: '测试三' },
      ],
    },
  });
  assert.equal(extra[0].price, 12.345);
  assert.equal(extra[1].prevClose, 3.8);
  assert.equal(extra[1].changePct, 5.2632, '缺 f3 时按价格计算涨跌幅');
  assert.equal(extra[2].prevClose, 5.0, '缺 f18 时回退到现价');
  assert.equal(extra[2].changePct, 0);
  assert.equal(extra[2].time, null);

  assert.deepEqual(parseUlist(null), []);
  assert.deepEqual(parseUlist({ data: { diff: null } }), []);
});

test('parseKline：字段顺序、pc 推导与非法行过滤', () => {
  const bars = parseKline(KLINE_FIXTURE);
  assert.equal(bars.length, 2);
  assert.deepEqual(bars[0], {
    d: '2024-09-02',
    o: 1326.54,
    h: 1334.54,
    l: 1291.54,
    c: 1291.54,
    v: 34135,
    pc: 1339.73,
  });
  assert.equal(bars[1].pc, 1291.54, '第二根 pc 取上一根收盘');
  assert.equal(bars[1].o, 1294.54);
  assert.equal(bars[1].c, 1306.54);

  // preKPrice 缺失时首根 pc 用开盘
  const noPre = parseKline({ data: { klines: [KLINE_FIXTURE.data.klines[0]] } });
  assert.equal(noPre[0].pc, 1326.54);

  // 非正价格（前复权为负）与坏行被剔除
  const negative = parseKline({
    data: {
      preKPrice: -66.74,
      klines: [
        '2015-05-04,-72.04,-69.94,-66.28,-74.44,54739,1,1,1,1,1',
        KLINE_FIXTURE.data.klines[0],
        'bad,line',
      ],
    },
  });
  assert.equal(negative.length, 1);
  assert.equal(negative[0].pc, 1326.54, '负数首根被剔除后，首根 pc 回退到自身开盘');

  assert.deepEqual(parseKline({ data: null }), []);
});

test('parsePingzhong：费率百分比、净值日期与最近 250 点', () => {
  const trend = navTrendFixture(260);
  const profile = parsePingzhong(
    {
      fS_name: '华夏成长混合',
      fS_code: '000001',
      fund_Rate: '0.15',
      fund_sourceRate: '1.50',
      Data_netWorthTrend: trend,
    },
    '000001',
  );

  assert.equal(profile.code, '000001');
  assert.equal(profile.name, '华夏成长混合');
  assert.equal(profile.navTrend.length, 250);
  assert.equal(profile.navTrend[0].date, beijingDate(trend[10].x));
  assert.equal(profile.navTrend[0].nav, trend[10].y);
  assert.equal(profile.nav, trend[259].y);
  assert.equal(profile.navDate, beijingDate(trend[259].x));
  assert.equal(profile.subRate, 0.0015);
  assert.equal(profile.sourceRate, 0.015);

  // 支持原始 JS 文本
  const raw = `var fS_name = "华夏成长混合";var fS_code = "000001";var fund_Rate = "0.15";var fund_sourceRate = "1.50";var Data_netWorthTrend = ${JSON.stringify(trend)};`;
  const fromText = parsePingzhong(raw);
  assert.equal(fromText.name, '华夏成长混合');
  assert.equal(fromText.navTrend.length, 250);
  assert.equal(fromText.subRate, 0.0015);

  // 费率缺失按 0 处理；空净值序列返回 null
  const minimal = parsePingzhong({ fS_name: '测试基金', fund_Rate: '1.00' });
  assert.deepEqual(minimal.navTrend, []);
  assert.equal(minimal.nav, null);
  assert.equal(minimal.navDate, null);
  assert.equal(minimal.subRate, 0.01);

  assert.throws(() => parsePingzhong({}), /基金资料格式异常/);
});

// ---------------------------------------------------------------- quotes cache

test('getQuotes：成功请求、结构化输出与 60s 缓存', async () => {
  let calls = 0;
  let seenUrl = '';
  globalThis.fetch = async (url) => {
    calls++;
    seenUrl = String(url);
    return jsonResponse(ULIST_FIXTURE);
  };

  const assets = [findAsset('600519'), findAsset('AAPL')];
  const quotes = await getQuotes(assets);

  assert.equal(calls, 1);
  assert.match(seenUrl, /push2\.eastmoney\.com\/api\/qt\/ulist\.np\/get/);
  assert.match(seenUrl, /secids=1\.600519,105\.AAPL/);
  assert.match(seenUrl, /fields=f12,f13,f14,f2,f18,f3,f124,f152/);
  assert.match(seenUrl, /fltt=2/);

  assert.deepEqual(Object.keys(quotes).sort(), ['600519', 'AAPL']);
  assert.equal(quotes['600519'].price, 1539.8);
  assert.equal(quotes['600519'].currency, 'CNY');
  assert.equal(quotes['600519'].name, '贵州茅台');
  assert.equal(quotes['AAPL'].price, 338.55);
  assert.equal(quotes['AAPL'].currency, 'USD');
  assert.equal(quotes['AAPL'].time, 1797261667000);

  // TTL 内再次调用不再请求
  const again = await getQuotes(assets);
  assert.equal(calls, 1);
  assert.deepEqual(again, quotes);

  // 过期后重新请求
  const key = store.keys().find((k) => k.startsWith('cache:quotes:'));
  assert.ok(key);
  store.set(key, { t: Date.now() - 61 * 1000, data: quotes });
  const changed = {
    data: { diff: [{ f2: 1600, f3: 1.0, f12: '600519', f13: 1, f14: '贵州茅台', f18: 1584, f124: 1797235999, f152: 2 }] },
  };
  globalThis.fetch = async () => {
    calls++;
    return jsonResponse(changed);
  };
  const refreshed = await getQuotes(assets);
  assert.equal(calls, 2);
  assert.equal(refreshed['600519'].price, 1600);
  assert.equal(refreshed['AAPL'], undefined, '未返回的标的不会伪造报价');
});

test('getQuotes：网络失败降级过期缓存，无缓存抛中文错误', async () => {
  globalThis.fetch = async () => jsonResponse(ULIST_FIXTURE);
  const assets = [findAsset('600519'), findAsset('AAPL')];
  const first = await getQuotes(assets);

  const key = store.keys().find((k) => k.startsWith('cache:quotes:'));
  store.set(key, { t: Date.now() - 24 * 3600 * 1000, data: first });

  globalThis.fetch = async () => {
    throw new TypeError('fetch failed');
  };
  const fallback = await getQuotes(assets);
  assert.deepEqual(fallback, first, '失败时返回旧缓存');

  clearCache();
  await assert.rejects(getQuotes(assets), /行情获取失败/);

  // 超时（AbortError）映射为中文错误
  globalThis.fetch = async () => {
    const err = new Error('aborted');
    err.name = 'AbortError';
    throw err;
  };
  await assert.rejects(getQuotes(assets), /请求超时/);
});

test('getQuotes：跳过 FUND、空列表不请求', async () => {
  let calls = 0;
  let seenUrl = '';
  globalThis.fetch = async (url) => {
    calls++;
    seenUrl = String(url);
    return jsonResponse(ULIST_FIXTURE);
  };

  assert.deepEqual(await getQuotes([]), {});
  assert.equal(calls, 0);

  const quotes = await getQuotes([findAsset('000001'), findAsset('FUND:000001')]);
  assert.equal(calls, 1);
  assert.match(seenUrl, /secids=0\.000001/);
  assert.doesNotMatch(seenUrl, /FUND/);
  assert.equal(quotes['000001'].price, 11.96);
});

// ---------------------------------------------------------------- kline cache

test('getKline：请求参数、解析与 10 分钟缓存；指数强制 fqt=0', async () => {
  let calls = 0;
  let seenUrl = '';
  globalThis.fetch = async (url) => {
    calls++;
    seenUrl = String(url);
    return jsonResponse(KLINE_FIXTURE);
  };

  const bars = await getKline(findAsset('600519'), { count: 2 });
  assert.equal(calls, 1);
  assert.match(seenUrl, /push2his\.eastmoney\.com\/api\/qt\/stock\/kline\/get/);
  assert.match(seenUrl, /secid=1\.600519/);
  assert.match(seenUrl, /klt=101/);
  assert.match(seenUrl, /fqt=1/);
  assert.match(seenUrl, /lmt=2/);
  assert.doesNotMatch(seenUrl, /beg=/);
  assert.equal(bars.length, 2);
  assert.deepEqual(bars[0], {
    d: '2024-09-02',
    o: 1326.54,
    h: 1334.54,
    l: 1291.54,
    c: 1291.54,
    v: 34135,
    pc: 1339.73,
  });

  await getKline(findAsset('600519'), { count: 2 });
  assert.equal(calls, 1, '缓存期内不重复请求');

  // 指数：即使默认 adjust=qfq 也应为 fqt=0
  globalThis.fetch = async (url) => {
    calls++;
    seenUrl = String(url);
    return jsonResponse({
      data: { name: '上证指数', preKPrice: 3635.07, klines: ['2026-12-14,3630.06,3632.59,3648.41,3622.70,517912118,1,1,0.1,3.49,1.06'] },
    });
  };
  const indexBars = await getKline({ market: 'CN', secid: '1.000001', code: '000001', type: 'index' }, { count: 1 });
  assert.match(seenUrl, /fqt=0/);
  assert.equal(indexBars[0].pc, 3635.07);
});

test('getKline：失败降级缓存，无缓存抛中文错误；缺 secid 报错', async () => {
  globalThis.fetch = async () => jsonResponse(KLINE_FIXTURE);
  const asset = findAsset('600519');
  const first = await getKline(asset, { count: 2 });

  const key = store.keys().find((k) => k.startsWith('cache:kline:'));
  store.set(key, { t: Date.now() - 24 * 3600 * 1000, data: first });

  globalThis.fetch = async () => {
    throw new TypeError('fetch failed');
  };
  assert.deepEqual(await getKline(asset, { count: 2 }), first);

  clearCache();
  await assert.rejects(getKline(asset, { count: 2 }), /K 线获取失败/);
  await assert.rejects(getKline(findAsset('FUND:000001')), /行情代码/);
});

// ---------------------------------------------------------------- fund

test('getFundProfile：Node 环境抛友好错误', async () => {
  globalThis.document = undefined;
  clearCache();
  await assert.rejects(getFundProfile('000001'), /浏览器环境/);
  await assert.rejects(getFundProfile('abc'), /基金代码格式不正确/);
});

test('getFundProfile：script 注入解析并缓存 6 小时，失败降级', async () => {
  const trend = navTrendFixture(260);
  let scripts = [];
  const installDoc = (fail) => {
    scripts = [];
    globalThis.document = {
      head: {
        appendChild(script) {
          scripts.push(script);
          queueMicrotask(() => {
            if (fail) {
              script.onerror?.(new Error('load failed'));
              return;
            }
            globalThis.fS_name = '华夏成长混合';
            globalThis.fS_code = '000001';
            globalThis.fund_Rate = '0.15';
            globalThis.fund_sourceRate = '1.50';
            globalThis.Data_netWorthTrend = trend;
            script.onload?.();
          });
        },
      },
      createElement(tag) {
        assert.equal(tag, 'script');
        return {
          tagName: 'SCRIPT',
          src: '',
          async: false,
          onload: null,
          onerror: null,
          removed: false,
          remove() {
            this.removed = true;
          },
        };
      },
    };
  };

  installDoc(false);
  const profile = await getFundProfile('000001');
  assert.equal(profile.code, '000001');
  assert.equal(profile.name, '华夏成长混合');
  assert.equal(profile.navTrend.length, 250);
  assert.equal(profile.subRate, 0.0015);
  assert.equal(scripts.length, 1);
  assert.match(scripts[0].src, /fund\.eastmoney\.com\/pingzhongdata\/000001\.js\?rt=\d+/);
  assert.equal(scripts[0].removed, true);
  assert.equal(globalThis.fS_name, undefined, '读取后清理全局变量');

  // 6 小时内命中缓存，不再注入脚本
  const cached = await getFundProfile('000001');
  assert.deepEqual(cached, profile);
  assert.equal(scripts.length, 1);

  // 缓存过期但加载失败 -> 降级旧缓存
  const key = 'cache:fund:000001';
  store.set(key, { t: Date.now() - 7 * 3600 * 1000, data: profile });
  installDoc(true);
  const stale = await getFundProfile('000001');
  assert.deepEqual(stale, profile);

  // 无缓存且加载失败 -> 中文错误
  clearCache();
  installDoc(true);
  await assert.rejects(getFundProfile('000001'), /基金资料获取失败/);
});

// ---------------------------------------------------------------- replay

test('loadReplay：请求相对路径并永久缓存', async () => {
  const dataset = {
    id: 'cn-2024-924',
    title: '2024 年 9·24 行情',
    market: 'CN',
    currency: 'CNY',
    description: '测试',
    startDate: '2024-09-02',
    endDate: '2024-11-01',
    assets: [],
    bars: {},
    events: [],
  };
  let calls = 0;
  let seenUrl = '';
  globalThis.fetch = async (url) => {
    calls++;
    seenUrl = String(url);
    return jsonResponse(dataset);
  };

  const first = await loadReplay('cn-2024-924');
  assert.equal(calls, 1);
  assert.equal(seenUrl, './content/replay/cn-2024-924.json');
  assert.equal(first.id, 'cn-2024-924');

  const again = await loadReplay('cn-2024-924');
  assert.equal(calls, 1, '永久缓存命中');
  assert.deepEqual(again, dataset);

  // 即便 fetch 失效，缓存仍可用
  globalThis.fetch = async () => {
    throw new TypeError('fetch failed');
  };
  assert.deepEqual(await loadReplay('cn-2024-924'), dataset);

  await assert.rejects(loadReplay('../etc/passwd'), /重演数据编号不正确/);
  clearCache();
  await assert.rejects(loadReplay('cn-2024-924'), /重演数据加载失败/);
});

test('content/replay：三个数据集文件符合 schema 与固定资产 key', async () => {
  const expected = {
    'cn-2015-crash': {
      market: 'CN',
      currency: 'CNY',
      range: ['2015-05-04', '2015-09-30'],
      required: ['sh600519', 'sz000001', 'sh510300', 'sh000001'],
      optional: [],
    },
    'cn-2024-924': {
      market: 'CN',
      currency: 'CNY',
      range: ['2024-09-02', '2024-11-01'],
      required: ['sh510300', 'sh600519', 'sz300750', 'sh000001'],
      optional: [],
    },
    'us-2020-covid': {
      market: 'US',
      currency: 'USD',
      range: ['2020-01-02', '2020-06-30'],
      required: ['us_aapl', 'us_msft'],
      optional: ['us_spy'],
    },
  };

  for (const id of REPLAY_IDS) {
    const exp = expected[id];
    const file = new URL(`../content/replay/${id}.json`, import.meta.url);
    const ds = JSON.parse(await readFile(file, 'utf8'));

    assert.equal(ds.id, id);
    assert.equal(ds.market, exp.market);
    assert.equal(ds.currency, exp.currency);
    assert.equal(ds.startDate, exp.range[0]);
    assert.equal(ds.endDate, exp.range[1]);
    assert.ok(ds.title && ds.description);
    assert.ok(ds.events.length >= 3 && ds.events.length <= 6, `${id} events 3–6 条`);
    for (const ev of ds.events) {
      assert.match(ev.date, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(ev.date >= ds.startDate && ev.date <= ds.endDate, `${id} event 日期越界`);
      assert.ok(ev.title && ev.text);
    }

    const keys = ds.assets.map((a) => a.key);
    assert.equal(new Set(keys).size, keys.length, `${id} 资产 key 唯一`);
    for (const k of exp.required) assert.ok(keys.includes(k), `${id} 缺少资产 ${k}`);
    for (const k of keys) {
      assert.ok([...exp.required, ...exp.optional].includes(k), `${id} 存在未约定的资产 ${k}`);
    }

    for (const a of ds.assets) {
      for (const f of ['key', 'market', 'secid', 'code', 'name', 'type', 'board', 'currency', 't0']) {
        assert.ok(f in a, `${id}/${a.key} 缺少字段 ${f}`);
      }
      assert.equal(a.market, exp.market);
      assert.equal(a.currency, exp.currency);

      const bars = ds.bars[a.key];
      assert.ok(Array.isArray(bars) && bars.length > 0, `${id}/${a.key} bars 非空`);
      assert.equal(bars[0].d, ds.startDate, `${id}/${a.key} 首日覆盖`);
      assert.equal(bars[bars.length - 1].d, ds.endDate, `${id}/${a.key} 末日覆盖`);

      let prev = null;
      for (const b of bars) {
        for (const f of ['d', 'o', 'h', 'l', 'c', 'v', 'pc']) {
          assert.ok(f in b, `${id}/${a.key} ${b.d} 缺少字段 ${f}`);
        }
        assert.ok(b.o > 0 && b.h > 0 && b.l > 0 && b.c > 0 && b.pc > 0);
        assert.ok(b.h >= Math.max(b.o, b.c) - 1e-9 && b.l <= Math.min(b.o, b.c) + 1e-9);
        assert.ok(b.d >= ds.startDate && b.d <= ds.endDate);
        if (prev) {
          assert.ok(b.d > prev.d, `${id}/${a.key} 日期升序`);
          assert.equal(b.pc, prev.c, `${id}/${a.key} ${b.d} 的 pc 应等于前一根收盘`);
        }
        prev = b;
      }
    }
  }
});

test('clearCache：按前缀清理且不影响业务状态', () => {
  store.set('cache:quotes:a', { t: Date.now(), data: 1 });
  store.set('cache:kline:b', { t: Date.now(), data: 2 });
  store.set('cache:replay:c', { t: Date.now(), data: 3 });
  store.set('sim', { version: 1 });

  assert.equal(clearCache('cache:kline:'), 1);
  assert.equal(store.get('cache:kline:b'), null);
  assert.ok(store.get('cache:quotes:a'));
  assert.ok(store.get('sim'));

  assert.equal(clearCache(), 2);
  assert.equal(store.get('cache:quotes:a'), null);
  assert.equal(store.get('cache:replay:c'), null);
  assert.ok(store.get('sim'), '业务状态不受影响');

  store.remove('sim');
});
