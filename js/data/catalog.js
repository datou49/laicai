/**
 * 精选标的目录（Asset 结构见 SPEC 第 3 节）。
 * 字段：market / secid(FUND 无) / code / name / type / board / currency / t0 / shareClass(FUND)。
 * secid 规则：沪市 1.xxxxxx、深市 0.xxxxxx；美股 105=纳斯达克、106=纽交所、107=其他。
 * 全部报价代码与场外基金名称均已通过东财接口实测校验。
 */

/** A 股 + ETF + 美股 + 场外基金 */
export const ASSETS = [
  // ---------- A 股（16 只：主板 10 / 创业板 3 / 科创板 3）----------
  { market: 'CN', secid: '1.600519', code: '600519', name: '贵州茅台', type: 'stock', board: 'main', currency: 'CNY', t0: false },
  { market: 'CN', secid: '0.000001', code: '000001', name: '平安银行', type: 'stock', board: 'main', currency: 'CNY', t0: false },
  { market: 'CN', secid: '1.600036', code: '600036', name: '招商银行', type: 'stock', board: 'main', currency: 'CNY', t0: false },
  { market: 'CN', secid: '1.601318', code: '601318', name: '中国平安', type: 'stock', board: 'main', currency: 'CNY', t0: false },
  { market: 'CN', secid: '1.600900', code: '600900', name: '长江电力', type: 'stock', board: 'main', currency: 'CNY', t0: false },
  { market: 'CN', secid: '0.000858', code: '000858', name: '五粮液', type: 'stock', board: 'main', currency: 'CNY', t0: false },
  { market: 'CN', secid: '0.000333', code: '000333', name: '美的集团', type: 'stock', board: 'main', currency: 'CNY', t0: false },
  { market: 'CN', secid: '1.601899', code: '601899', name: '紫金矿业', type: 'stock', board: 'main', currency: 'CNY', t0: false },
  { market: 'CN', secid: '0.002594', code: '002594', name: '比亚迪', type: 'stock', board: 'main', currency: 'CNY', t0: false },
  { market: 'CN', secid: '1.600030', code: '600030', name: '中信证券', type: 'stock', board: 'main', currency: 'CNY', t0: false },
  { market: 'CN', secid: '0.300750', code: '300750', name: '宁德时代', type: 'stock', board: 'gem', currency: 'CNY', t0: false },
  { market: 'CN', secid: '0.300059', code: '300059', name: '东方财富', type: 'stock', board: 'gem', currency: 'CNY', t0: false },
  { market: 'CN', secid: '0.300760', code: '300760', name: '迈瑞医疗', type: 'stock', board: 'gem', currency: 'CNY', t0: false },
  { market: 'CN', secid: '1.688981', code: '688981', name: '中芯国际', type: 'stock', board: 'star', currency: 'CNY', t0: false },
  { market: 'CN', secid: '1.688111', code: '688111', name: '金山办公', type: 'stock', board: 'star', currency: 'CNY', t0: false },
  { market: 'CN', secid: '1.688036', code: '688036', name: '传音控股', type: 'stock', board: 'star', currency: 'CNY', t0: false },

  // ---------- ETF（11 只：黄金/跨境/国债 T+0，股票 ETF T+1）----------
  { market: 'CN', secid: '1.510300', code: '510300', name: '沪深300ETF', type: 'etf', board: 'main', currency: 'CNY', t0: false },
  { market: 'CN', secid: '1.510500', code: '510500', name: '中证500ETF', type: 'etf', board: 'main', currency: 'CNY', t0: false },
  { market: 'CN', secid: '0.159915', code: '159915', name: '创业板ETF', type: 'etf', board: 'gem', currency: 'CNY', t0: false },
  { market: 'CN', secid: '1.588000', code: '588000', name: '科创50ETF', type: 'etf', board: 'star', currency: 'CNY', t0: false },
  { market: 'CN', secid: '1.512480', code: '512480', name: '半导体ETF', type: 'etf', board: 'main', currency: 'CNY', t0: false },
  { market: 'CN', secid: '1.512880', code: '512880', name: '证券ETF', type: 'etf', board: 'main', currency: 'CNY', t0: false },
  { market: 'CN', secid: '1.518880', code: '518880', name: '黄金ETF', type: 'etf', board: 'main', currency: 'CNY', t0: true },
  { market: 'CN', secid: '1.513100', code: '513100', name: '纳指ETF', type: 'etf', board: 'main', currency: 'CNY', t0: true },
  { market: 'CN', secid: '1.513050', code: '513050', name: '中概互联网ETF', type: 'etf', board: 'main', currency: 'CNY', t0: true },
  { market: 'CN', secid: '1.511010', code: '511010', name: '国债ETF', type: 'etf', board: 'main', currency: 'CNY', t0: true },
  { market: 'CN', secid: '0.159920', code: '159920', name: '恒生ETF', type: 'etf', board: 'main', currency: 'CNY', t0: true },

  // ---------- 场外基金（10 只，A/C 类标注，名称经 pingzhongdata 实测）----------
  { market: 'FUND', code: '000001', name: '华夏成长混合', type: 'fund', board: null, currency: 'CNY', t0: false, shareClass: 'A' },
  { market: 'FUND', code: '110022', name: '易方达消费行业股票A', type: 'fund', board: null, currency: 'CNY', t0: false, shareClass: 'A' },
  { market: 'FUND', code: '161725', name: '招商中证白酒指数(LOF)A', type: 'fund', board: null, currency: 'CNY', t0: false, shareClass: 'A' },
  { market: 'FUND', code: '110020', name: '易方达沪深300ETF联接A', type: 'fund', board: null, currency: 'CNY', t0: false, shareClass: 'A' },
  { market: 'FUND', code: '000961', name: '天弘沪深300ETF联接A', type: 'fund', board: null, currency: 'CNY', t0: false, shareClass: 'A' },
  { market: 'FUND', code: '001593', name: '天弘创业板ETF联接C', type: 'fund', board: null, currency: 'CNY', t0: false, shareClass: 'C' },
  { market: 'FUND', code: '003096', name: '中欧医疗健康混合C', type: 'fund', board: null, currency: 'CNY', t0: false, shareClass: 'C' },
  { market: 'FUND', code: '003095', name: '中欧医疗健康混合A', type: 'fund', board: null, currency: 'CNY', t0: false, shareClass: 'A' },
  { market: 'FUND', code: '005827', name: '易方达蓝筹精选混合A', type: 'fund', board: null, currency: 'CNY', t0: false, shareClass: 'A' },
  { market: 'FUND', code: '163406', name: '兴全合润混合A', type: 'fund', board: null, currency: 'CNY', t0: false, shareClass: 'A' },

  // ---------- 美股（13 只，报价 secid 均实测成功）----------
  { market: 'US', secid: '105.AAPL', code: 'AAPL', name: '苹果', type: 'stock', board: null, currency: 'USD', t0: false },
  { market: 'US', secid: '105.MSFT', code: 'MSFT', name: '微软', type: 'stock', board: null, currency: 'USD', t0: false },
  { market: 'US', secid: '105.NVDA', code: 'NVDA', name: '英伟达', type: 'stock', board: null, currency: 'USD', t0: false },
  { market: 'US', secid: '105.AMZN', code: 'AMZN', name: '亚马逊', type: 'stock', board: null, currency: 'USD', t0: false },
  { market: 'US', secid: '105.GOOGL', code: 'GOOGL', name: '谷歌-A', type: 'stock', board: null, currency: 'USD', t0: false },
  { market: 'US', secid: '105.META', code: 'META', name: 'Meta', type: 'stock', board: null, currency: 'USD', t0: false },
  { market: 'US', secid: '105.TSLA', code: 'TSLA', name: '特斯拉', type: 'stock', board: null, currency: 'USD', t0: false },
  { market: 'US', secid: '105.AVGO', code: 'AVGO', name: '博通', type: 'stock', board: null, currency: 'USD', t0: false },
  { market: 'US', secid: '105.NFLX', code: 'NFLX', name: '奈飞', type: 'stock', board: null, currency: 'USD', t0: false },
  { market: 'US', secid: '106.BABA', code: 'BABA', name: '阿里巴巴', type: 'stock', board: null, currency: 'USD', t0: false },
  { market: 'US', secid: '106.JPM', code: 'JPM', name: '摩根大通', type: 'stock', board: null, currency: 'USD', t0: false },
  { market: 'US', secid: '106.V', code: 'V', name: '维萨', type: 'stock', board: null, currency: 'USD', t0: false },
  { market: 'US', secid: '106.KO', code: 'KO', name: '可口可乐', type: 'stock', board: null, currency: 'USD', t0: false },
];

/** 内置历史重演数据集 ID（对应 content/replay/{id}.json） */
export const REPLAY_IDS = ['cn-2015-crash', 'cn-2024-924', 'us-2020-covid'];

function norm(v) {
  return String(v ?? '').trim().toUpperCase();
}

function findByCodeOrSecid(code) {
  const q = norm(code);
  if (!q) return null;

  // FUND:000001 / US.AAPL / US_AAPL / SH600519 / SZ000001
  if (q.startsWith('FUND:')) {
    const c = q.slice(5);
    return ASSETS.find((a) => a.market === 'FUND' && a.code === c) || null;
  }
  const prefix = q.match(/^(SH|SZ|US)[._]?(.+)$/);
  if (prefix) {
    const tail = prefix[2];
    if (prefix[1] === 'SH') {
      return ASSETS.find((a) => a.market === 'CN' && a.code === tail && a.secid?.startsWith('1.')) || null;
    }
    if (prefix[1] === 'SZ') {
      return ASSETS.find((a) => a.market === 'CN' && a.code === tail && a.secid?.startsWith('0.')) || null;
    }
    return ASSETS.find((a) => a.market === 'US' && a.code === tail) || null;
  }

  return (
    ASSETS.find((a) => a.secid && norm(a.secid) === q) ||
    ASSETS.find((a) => a.code === q) ||
    null
  );
}

/**
 * 按代码或 secid 查找标的（精确优先，其次支持 sh600519 / FUND:000001 等前缀）。
 * @param {string} codeOrSecid
 * @returns {object|null}
 */
export function findAsset(codeOrSecid) {
  const hit = findByCodeOrSecid(codeOrSecid);
  if (hit) return hit;
  if (!norm(codeOrSecid)) return null;
  return searchAssets(codeOrSecid, 1)[0] || null;
}

/**
 * 关键字搜索（代码 / 名称 / secid 子串），精确与前缀命中优先。
 * @param {string} keyword
 * @param {number} limit
 * @returns {object[]}
 */
export function searchAssets(keyword, limit = 20) {
  const q = norm(keyword);
  const max = Math.max(1, Math.trunc(Number(limit) || 20));
  if (!q) return ASSETS.slice(0, max);

  const scored = [];
  for (const a of ASSETS) {
    const code = norm(a.code);
    const name = norm(a.name);
    const secid = norm(a.secid);
    let score = -1;
    if (code === q || secid === q) score = 100;
    else if (code.startsWith(q)) score = 80;
    else if (name.startsWith(q)) score = 70;
    else if (name.includes(q)) score = 50;
    else if (secid.includes(q)) score = 40;
    else if (code.includes(q)) score = 30;
    if (score >= 0) scored.push({ a, score });
  }
  scored.sort((x, y) => y.score - x.score || x.a.code.localeCompare(y.a.code));
  return scored.slice(0, max).map((x) => x.a);
}
