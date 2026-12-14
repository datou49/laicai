/**
 * 历史重演数据集读取（纯函数 + 内存缓存）。
 * 数据集文件由 data-agent 生成：content/replay/{id}.json
 */

const datasetCache = new Map();

/** 找到资产对象：支持 asset.key 或 asset.code（也兼容 secid） */
export function findAsset(dataset, keyOrCode) {
  if (!dataset || !Array.isArray(dataset.assets) || keyOrCode == null) return null;
  const key = String(keyOrCode);
  return (
    dataset.assets.find((a) => a && (a.key === key || a.code === key || a.secid === key)) || null
  );
}

/** 由 key 或 code 解析出数据集 bars 中的键 */
function resolveBarsKey(dataset, assetKey) {
  if (!dataset || !dataset.bars || typeof dataset.bars !== 'object') return null;
  if (Array.isArray(dataset.bars[assetKey])) return assetKey;
  const asset = findAsset(dataset, assetKey);
  if (asset && asset.key && Array.isArray(dataset.bars[asset.key])) return asset.key;
  if (asset && asset.code && Array.isArray(dataset.bars[asset.code])) return asset.code;
  return null;
}

/** 取资产 bars（升序副本） */
function barsOf(dataset, assetKey) {
  const key = resolveBarsKey(dataset, assetKey);
  if (!key) return [];
  return dataset.bars[key]
    .filter((b) => b && b.d)
    .slice()
    .sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
}

/** 主资产 bars：优先指数，其次第一个有数据的资产 */
function primaryBars(dataset) {
  if (!dataset) return [];
  const assets = Array.isArray(dataset.assets) ? dataset.assets : [];
  const indexAsset = assets.find((a) => a && a.type === 'index' && a.key && Array.isArray(dataset.bars?.[a.key]));
  if (indexAsset) return barsOf(dataset, indexAsset.key);
  for (const a of assets) {
    if (!a || !a.key) continue;
    if (Array.isArray(dataset.bars?.[a.key]) && dataset.bars[a.key].length) return barsOf(dataset, a.key);
  }
  const firstKey = dataset.bars && Object.keys(dataset.bars)[0];
  return firstKey ? barsOf(dataset, firstKey) : [];
}

/**
 * 加载重演数据集（带内存缓存）。
 * @param {string} id 数据集 ID
 * @returns {Promise<object>} dataset
 */
export async function loadReplayDataset(id) {
  const key = String(id ?? '').trim();
  if (!key) throw new Error('缺少重演数据集 ID');
  if (datasetCache.has(key)) return datasetCache.get(key);

  let res;
  try {
    res = await fetch(`./content/replay/${key}.json`);
  } catch (e) {
    throw new Error(`加载历史重演数据失败（${key}）：${e?.message || '网络错误'}`);
  }
  if (!res || !res.ok) {
    throw new Error(`加载历史重演数据失败（${key}）：HTTP ${res?.status ?? '未知'}`);
  }
  let dataset;
  try {
    dataset = await res.json();
  } catch {
    throw new Error(`历史重演数据格式错误（${key}）：不是合法 JSON`);
  }
  if (!dataset || typeof dataset !== 'object') {
    throw new Error(`历史重演数据格式错误（${key}）：内容为空`);
  }
  datasetCache.set(key, dataset);
  return dataset;
}

/**
 * 重演日期数组（升序，来自主资产/指数 bars）。
 */
export function getReplayDates(dataset) {
  const dates = new Set();
  for (const bar of primaryBars(dataset)) dates.add(bar.d);
  return [...dates].sort();
}

/**
 * 某资产截止某日（含）的 bars 数组（升序副本）。
 * @param {object} dataset
 * @param {string} assetKey 资产 key（也兼容 code）
 * @param {string} [upToDate] 'YYYY-MM-DD'，缺省返回全部
 */
export function getReplayBars(dataset, assetKey, upToDate) {
  const bars = barsOf(dataset, assetKey);
  if (upToDate == null || upToDate === '') return bars;
  const limit = String(upToDate);
  return bars.filter((b) => b.d <= limit);
}

/**
 * 某资产某日行情；非交易日返回 null。
 * @returns {{price:number,prevClose:number,open:number,high:number,low:number,close:number,date:string}|null}
 */
export function getReplayQuote(dataset, assetKey, date) {
  const bars = barsOf(dataset, assetKey);
  const day = String(date ?? '');
  const idx = bars.findIndex((b) => b.d === day);
  if (idx < 0) return null;
  const bar = bars[idx];
  const prev = idx > 0 ? bars[idx - 1] : null;
  const prevClose = Number.isFinite(Number(bar.pc))
    ? Number(bar.pc)
    : prev && Number.isFinite(Number(prev.c))
      ? Number(prev.c)
      : Number(bar.o);
  return {
    price: Number(bar.c),
    prevClose,
    open: Number(bar.o),
    high: Number(bar.h),
    low: Number(bar.l),
    close: Number(bar.c),
    date: bar.d,
  };
}

/**
 * 截止某日（含）的历史事件（按日期升序副本）。
 */
export function getReplayEvents(dataset, upToDate) {
  const events = Array.isArray(dataset?.events) ? dataset.events.filter((e) => e && e.date) : [];
  const list =
    upToDate == null || upToDate === ''
      ? events.slice()
      : events.filter((e) => String(e.date) <= String(upToDate));
  return list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}
