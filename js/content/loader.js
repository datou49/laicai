/**
 * 课程内容加载器（浏览器原生 ES Modules，顶层不访问 DOM）
 * - loadManifest(): 读取 ./content/manifest.json
 * - loadLevel(id): 读取对应关卡 Markdown 并解析，返回 { ...meta, meta, frontmatter, blocks }
 * - loadAllLevels(): 按 manifest 顺序加载全部关卡
 * 带内存缓存；失败抛出中文错误信息。
 */
import { parseLevel } from './parser.js';

let manifestPromise = null;
const levelCache = new Map(); // id -> Promise<level>

/** 读取文本资源，统一中文错误 */
async function fetchText(url, label) {
  let res;
  try {
    res = await fetch(url);
  } catch {
    throw new Error(`${label}加载失败：网络异常，请检查网络连接后重试`);
  }
  if (!res || !res.ok) {
    const status = res && res.status ? `（HTTP ${res.status}）` : '';
    throw new Error(`${label}加载失败${status}，请稍后重试`);
  }
  try {
    return await res.text();
  } catch {
    throw new Error(`${label}读取失败，请稍后重试`);
  }
}

async function fetchManifest() {
  const text = await fetchText('./content/manifest.json', '课程目录');
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('课程目录解析失败：manifest.json 不是合法的 JSON');
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.tracks) || !Array.isArray(data.levels)) {
    throw new Error('课程目录格式不正确：缺少 tracks 或 levels');
  }
  return data;
}

/** 加载课程目录（带内存缓存） */
export async function loadManifest() {
  if (!manifestPromise) {
    manifestPromise = fetchManifest().catch((e) => {
      manifestPromise = null; // 失败不缓存，允许重试
      throw e;
    });
  }
  return manifestPromise;
}

/** 加载单关：Markdown -> parseLevel 结果 + manifest meta（带内存缓存） */
export async function loadLevel(id) {
  if (!id || typeof id !== 'string') throw new Error('关卡 ID 无效');
  if (levelCache.has(id)) return levelCache.get(id);

  const task = (async () => {
    const manifest = await loadManifest();
    const meta = manifest.levels.find((l) => l && l.id === id);
    if (!meta) throw new Error(`找不到关卡：${id}`);
    const file = String(meta.file || '').replace(/^\.?\//, '');
    if (!file) throw new Error(`关卡「${meta.title || id}」缺少文件路径配置`);
    const label = `关卡「${meta.title || id}」`;
    const text = await fetchText('./content/' + file, label);
    let parsed;
    try {
      parsed = parseLevel(text);
    } catch (e) {
      throw new Error(`${label}解析失败：${e && e.message ? e.message : e}`);
    }
    return { ...meta, meta, frontmatter: parsed.frontmatter, blocks: parsed.blocks };
  })();

  levelCache.set(id, task);
  task.catch(() => {
    if (levelCache.get(id) === task) levelCache.delete(id); // 失败不缓存
  });
  return task;
}

/** 按 manifest 顺序加载全部关卡 */
export async function loadAllLevels() {
  const manifest = await loadManifest();
  return Promise.all(manifest.levels.map((l) => loadLevel(l.id)));
}

/** 清空内容缓存（测试或内容更新后使用） */
export function clearContentCache() {
  manifestPromise = null;
  levelCache.clear();
}

export default { loadManifest, loadLevel, loadAllLevels, clearContentCache };
