/**
 * 生成历史重演数据集：node scripts/fetch_replay.mjs
 *
 * 数据源：东方财富 push2his 日 K 接口（klt=101）。
 * - 股票/ETF 优先 fqt=1（前复权）；若区间内出现非正价格（如贵州茅台 2015 年前复权为负），
 *   自动回退 fqt=0（不复权）并在 description 中说明。
 * - 指数使用 fqt=0。
 * - 首日 pc 取接口 preKPrice（区间前一交易日收盘），其后 pc 取上一根收盘。
 * 每个数据集输出 content/replay/{id}.json，并在控制台校验资产数与 bar 数。
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'content', 'replay');

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36',
  Referer: 'https://quote.eastmoney.com/',
};
const FIELD1 = 'f1,f2,f3,f4,f5,f6';
const FIELD2 = 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 数据集定义（ID / 日期范围 / 资产 key 严格对齐 SPEC 第 3 节） */
const DATASETS = [
  {
    id: 'cn-2015-crash',
    title: '2015 年 A 股杠杆牛破裂',
    market: 'CN',
    currency: 'CNY',
    startDate: '2015-05-04',
    endDate: '2015-09-30',
    description:
      '2015 年 5 月至 9 月 A 股由杠杆牛市高点快速下跌阶段的历史日 K。股票与 ETF 优先采用前复权价格（fqt=1），上证指数为指数点位（fqt=0）。首日 pc 取东财接口返回的 preKPrice（前一交易日收盘价）；v 为接口返回的成交量（A 股/ETF 与指数单位为手）。仅供投资教育，不构成投资建议。',
    assets: [
      { key: 'sh600519', secid: '1.600519', code: '600519', name: '贵州茅台', type: 'stock', board: 'main' },
      { key: 'sz000001', secid: '0.000001', code: '000001', name: '平安银行', type: 'stock', board: 'main' },
      { key: 'sh510300', secid: '1.510300', code: '510300', name: '沪深300ETF', type: 'etf', board: 'main' },
      { key: 'sh000001', secid: '1.000001', code: '000001', name: '上证指数', type: 'index', board: null },
    ],
    events: [
      {
        date: '2015-06-12',
        title: '沪指创 5178 点阶段高点',
        text: '上证指数盘中最高触及 5178.19 点，收于 5166.35 点，创 2008 年以来新高。',
      },
      {
        date: '2015-06-27',
        title: '央行宣布降息并定向降准',
        text: '中国人民银行宣布自 6 月 28 日起下调存贷款基准利率 0.25 个百分点，并对部分金融机构定向降准 0.5 个百分点。',
      },
      {
        date: '2015-07-04',
        title: '21 家券商联合出资救市',
        text: '21 家证券公司召开会议，宣布合计出资不低于 1200 亿元投资蓝筹股 ETF，多项市场维稳措施陆续出台。',
      },
      {
        date: '2015-07-27',
        title: '沪指单日暴跌 8.48%',
        text: '上证指数收跌 8.48% 至 3725.56 点，创逾八年最大单日跌幅，两市逾 1800 只个股跌停。',
      },
      {
        date: '2015-08-24',
        title: '全球股市“黑色星期一”',
        text: '上证指数收跌 8.49% 至 3209.91 点，创 2007 年以来最大单日跌幅，全球主要股市同步大跌。',
      },
      {
        date: '2015-08-25',
        title: '央行再次降息降准',
        text: '中国人民银行宣布自 8 月 26 日起下调存贷款基准利率 0.25 个百分点、下调存款准备金率 0.5 个百分点。',
      },
    ],
  },
  {
    id: 'cn-2024-924',
    title: '2024 年 9·24 行情',
    market: 'CN',
    currency: 'CNY',
    startDate: '2024-09-02',
    endDate: '2024-11-01',
    description:
      '2024 年 9 月初至 11 月初 A 股行情历史日 K，覆盖 9·24 一揽子增量政策发布前后的快速上涨与震荡。股票与 ETF 采用前复权价格（fqt=1），上证指数为指数点位（fqt=0）。首日 pc 取东财接口返回的 preKPrice（前一交易日收盘价）；v 为接口返回的成交量（A 股/ETF 与指数单位为手）。仅供投资教育，不构成投资建议。',
    assets: [
      { key: 'sh510300', secid: '1.510300', code: '510300', name: '沪深300ETF', type: 'etf', board: 'main' },
      { key: 'sh600519', secid: '1.600519', code: '600519', name: '贵州茅台', type: 'stock', board: 'main' },
      { key: 'sz300750', secid: '0.300750', code: '300750', name: '宁德时代', type: 'stock', board: 'gem' },
      { key: 'sh000001', secid: '1.000001', code: '000001', name: '上证指数', type: 'index', board: null },
    ],
    events: [
      {
        date: '2024-09-24',
        title: '一揽子增量政策发布',
        text: '国新办举行新闻发布会，中国人民银行、金融监管总局、证监会宣布降准降息、下调存量房贷利率、创设资本市场支持工具等政策；上证指数当日上涨 4.15% 至 2863.13 点。',
      },
      {
        date: '2024-09-26',
        title: '中央政治局会议部署经济工作',
        text: '中共中央政治局召开会议，强调加大财政货币政策逆周期调节力度、努力提振资本市场；上证指数上涨 3.61%，重新站上 3000 点。',
      },
      {
        date: '2024-09-27',
        title: '降准落地，创业板指创单日最大涨幅',
        text: '央行自 9 月 27 日起下调存款准备金率 0.5 个百分点；上证指数涨 2.89%，创业板指涨 10%，上交所早盘出现成交确认缓慢现象。',
      },
      {
        date: '2024-09-30',
        title: '节前成交额创历史新高',
        text: '国庆长假前最后一个交易日，上证指数上涨 8.06% 收于 3336.50 点，沪深两市成交额约 2.59 万亿元，创历史新高。',
      },
      {
        date: '2024-10-08',
        title: '节后高开回落，成交额再创新高',
        text: '国庆假期后首个交易日，A 股大幅高开后涨幅收窄，上证指数收涨 4.59% 至 3489.78 点，创业板指涨 17.25%，两市成交额约 3.45 万亿元。',
      },
      {
        date: '2024-10-18',
        title: '金融街论坛释放政策信号',
        text: '2024 金融街论坛年会开幕，央行行长潘功胜表示年底前将视市场流动性情况择机进一步下调存款准备金率 0.25 至 0.5 个百分点；上证指数当日上涨 2.91% 至 3261.56 点。',
      },
    ],
  },
  {
    id: 'us-2020-covid',
    title: '2020 年美股新冠冲击',
    market: 'US',
    currency: 'USD',
    startDate: '2020-01-02',
    endDate: '2020-06-30',
    description:
      '2020 年上半年美股在新冠疫情冲击下快速下跌后反弹的历史日 K（前复权 fqt=1）。首日 pc 取东财接口返回的 preKPrice（2019 年最后一个交易日收盘价）；v 为接口返回的成交量（股）。仅供投资教育，不构成投资建议。',
    assets: [
      { key: 'us_aapl', secid: '105.AAPL', code: 'AAPL', name: '苹果', type: 'stock', board: null },
      { key: 'us_msft', secid: '105.MSFT', code: 'MSFT', name: '微软', type: 'stock', board: null },
      { key: 'us_spy', secid: '107.SPY', code: 'SPY', name: '标普500ETF', type: 'etf', board: null, optional: true },
    ],
    events: [
      {
        date: '2020-01-30',
        title: '世卫组织宣布新冠疫情构成国际关注的突发公共卫生事件',
        text: '世界卫生组织在日内瓦宣布，新型冠状病毒疫情构成国际关注的突发公共卫生事件（PHEIC）。',
      },
      {
        date: '2020-02-19',
        title: '标普500创历史收盘新高',
        text: '标普500指数收于 3386.15 点，创当时历史最高收盘点位，市场对疫情影响的担忧尚未充分反映。',
      },
      {
        date: '2020-03-09',
        title: '美股触发熔断机制',
        text: '受新冠疫情蔓延与国际油价暴跌影响，标普500指数开盘后暴跌 7%，触发 1997 年以来首次熔断，当日收跌 7.60%。',
      },
      {
        date: '2020-03-12',
        title: '美股一周内第二次熔断',
        text: '标普500指数开盘即触发熔断，当日收跌 9.51%，为 1987 年“黑色星期一”以来最大单日跌幅。',
      },
      {
        date: '2020-03-15',
        title: '美联储紧急降息至零并启动量化宽松',
        text: '美联储紧急将联邦基金利率目标区间下调 100 个基点至 0–0.25%，并宣布启动约 7000 亿美元的资产购买计划。',
      },
      {
        date: '2020-03-23',
        title: '美联储宣布无限量量化宽松',
        text: '美联储宣布将不限量按需购买国债和机构抵押贷款支持证券；标普500指数当日收跌 2.93% 至 2237.40 点，为本轮下跌低点。',
      },
    ],
  },
];

async function fetchJson(url, attempt = 1) {
  try {
    const res = await fetch(url, { headers: HEADERS });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (!json || json.rc !== 0) throw new Error(`接口返回异常 rc=${json?.rc}`);
    return json;
  } catch (err) {
    if (attempt < 3) {
      await sleep(600 * attempt);
      return fetchJson(url, attempt + 1);
    }
    throw err;
  }
}

async function fetchKline(secid, beg, end, fqt) {
  const url =
    `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${secid}` +
    `&klt=101&fqt=${fqt}&beg=${beg.replace(/-/g, '')}&end=${end.replace(/-/g, '')}&lmt=1000` +
    `&fields1=${FIELD1}&fields2=${FIELD2}`;
  const json = await fetchJson(url);
  const data = json.data;
  if (!data || !Array.isArray(data.klines) || !data.klines.length) {
    throw new Error(`${secid} 无 K 线数据`);
  }
  return data;
}

/** 原始行 -> 数值数组（保持接口顺序：日期,开,收,高,低,量,...） */
function rowNumbers(row) {
  const p = String(row).split(',');
  return {
    d: p[0],
    o: Number(p[1]),
    c: Number(p[2]),
    h: Number(p[3]),
    l: Number(p[4]),
    v: Number(p[5]),
  };
}

function isPositiveBar(b) {
  return b.o > 0 && b.c > 0 && b.h > 0 && b.l > 0;
}

/**
 * 生成 bars：pc 首根取 preKPrice，其后取上一根收盘；剔除价格缺失/非正/停牌（v=0 且无价格变化）行。
 */
function buildBars(data, startDate, endDate) {
  const preK = Number(data.preKPrice);
  let prevClose = Number.isFinite(preK) && preK > 0 ? preK : null;
  const bars = [];
  for (const row of data.klines) {
    const b = rowNumbers(row);
    if (!b.d || b.d < startDate || b.d > endDate) continue;
    if (![b.o, b.c, b.h, b.l].every(Number.isFinite) || !isPositiveBar(b)) continue;
    if (!Number.isFinite(b.v) || b.v < 0) continue;
    const pc = prevClose != null && prevClose > 0 ? prevClose : b.o;
    bars.push({ d: b.d, o: b.o, h: b.h, l: b.l, c: b.c, v: Math.round(b.v), pc });
    prevClose = b.c;
  }
  if (bars.length && !(bars[0].pc > 0)) bars[0].pc = bars[0].o;
  return bars;
}

/** 前复权是否在区间内出现非正价格（含 preKPrice） */
function qfqHasNonPositive(data) {
  const preK = Number(data.preKPrice);
  if (Number.isFinite(preK) && preK <= 0) return true;
  return data.klines.some((row) => !isPositiveBar(rowNumbers(row)));
}

async function buildDataset(config) {
  const assets = [];
  const bars = {};
  const noteParts = [];

  for (const asset of config.assets) {
    const fqt = asset.type === 'index' ? 0 : 1;
    let data = await fetchKline(asset.secid, config.startDate, config.endDate, fqt);
    let usedFqt = fqt;
    if (fqt === 1 && qfqHasNonPositive(data)) {
      data = await fetchKline(asset.secid, config.startDate, config.endDate, 0);
      usedFqt = 0;
      noteParts.push(`${asset.name}（${asset.code}）`);
    }
    const assetBars = buildBars(data, config.startDate, config.endDate);
    if (!assetBars.length) {
      if (asset.optional) {
        console.warn(`  ! 跳过可选资产 ${asset.key}（${asset.secid}）：无有效数据`);
        continue;
      }
      throw new Error(`${config.id} / ${asset.key} 未生成任何 bar`);
    }
    assets.push({
      key: asset.key,
      market: config.market,
      secid: asset.secid,
      code: asset.code,
      name: asset.name,
      type: asset.type,
      board: asset.board ?? null,
      currency: config.currency,
      t0: false,
    });
    bars[asset.key] = assetBars;
    console.log(
      `  - ${asset.key.padEnd(10)} ${data.name.padEnd(12)} fqt=${usedFqt} bars=${assetBars.length} ` +
        `${assetBars[0].d} ~ ${assetBars[assetBars.length - 1].d}`,
    );
    await sleep(250);
  }

  let description = config.description;
  if (noteParts.length) {
    description += `注意：${noteParts.join('、')}的前复权价格在该历史区间出现非正值（累计分红导致），已改用不复权价格（fqt=0）计算。`;
  }
  return {
    id: config.id,
    title: config.title,
    market: config.market,
    currency: config.currency,
    description,
    startDate: config.startDate,
    endDate: config.endDate,
    assets,
    bars,
    events: config.events,
  };
}

function validateDataset(ds) {
  const errors = [];
  if (!ds.assets.length) errors.push('assets 为空');
  if (ds.events.length < 3 || ds.events.length > 6) errors.push('events 数量应为 3–6');
  const keys = new Set(ds.assets.map((a) => a.key));
  for (const key of Object.keys(ds.bars)) {
    if (!keys.has(key)) errors.push(`bars 存在多余 key: ${key}`);
  }
  for (const asset of ds.assets) {
    const list = ds.bars[asset.key] || [];
    if (!list.length) {
      errors.push(`${asset.key} bars 为空`);
      continue;
    }
    let prev = null;
    for (const b of list) {
      const vals = [b.o, b.h, b.l, b.c, b.v, b.pc];
      if (!vals.every((n) => typeof n === 'number' && Number.isFinite(n))) {
        errors.push(`${asset.key} ${b.d} 存在非数值字段`);
        break;
      }
      if (b.o <= 0 || b.h <= 0 || b.l <= 0 || b.c <= 0 || b.pc <= 0) {
        errors.push(`${asset.key} ${b.d} 存在非正价格`);
        break;
      }
      if (b.d < ds.startDate || b.d > ds.endDate) errors.push(`${asset.key} ${b.d} 超出日期范围`);
      if (prev && b.d <= prev) errors.push(`${asset.key} 日期未严格升序: ${prev} -> ${b.d}`);
      if (b.h + 1e-9 < Math.max(b.o, b.c) || b.l - 1e-9 > Math.min(b.o, b.c)) {
        errors.push(`${asset.key} ${b.d} 高低价与开收价不一致`);
        break;
      }
      prev = b.d;
    }
    if (list[0].d > ds.startDate || list[list.length - 1].d < ds.endDate) {
      errors.push(`${asset.key} 未覆盖完整区间（${list[0].d} ~ ${list[list.length - 1].d}）`);
    }
  }
  for (const ev of ds.events) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ev.date || '') || !ev.title || !ev.text) {
      errors.push('event 字段不完整');
    }
    if (ev.date < ds.startDate || ev.date > ds.endDate) errors.push(`event 日期越界: ${ev.date}`);
  }
  return errors;
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  let failed = false;

  for (const config of DATASETS) {
    console.log(`\n抓取 ${config.id}（${config.startDate} ~ ${config.endDate}）...`);
    let ds;
    try {
      ds = await buildDataset(config);
    } catch (err) {
      console.error(`✗ ${config.id} 抓取失败：${err.message}`);
      failed = true;
      continue;
    }
    const errors = validateDataset(ds);
    if (errors.length) {
      console.error(`✗ ${config.id} 校验失败：\n  - ${errors.join('\n  - ')}`);
      failed = true;
      continue;
    }
    const file = path.join(OUT_DIR, `${ds.id}.json`);
    await writeFile(file, `${JSON.stringify(ds, null, 2)}\n`, 'utf8');

    const totalBars = Object.values(ds.bars).reduce((n, list) => n + list.length, 0);
    console.log(
      `✓ ${path.relative(ROOT, file)}：assets=${ds.assets.length} events=${ds.events.length} ` +
        `bars=${totalBars}，日期 ${ds.startDate} ~ ${ds.endDate}`,
    );
  }

  if (failed) {
    console.error('\n部分数据集生成失败，请检查网络后重试。');
    process.exitCode = 1;
    return;
  }
  console.log('\n全部数据集生成完成。');
}

main().catch((err) => {
  console.error('生成失败：', err);
  process.exitCode = 1;
});
