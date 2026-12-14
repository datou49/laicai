/**
 * 来财 · 轻量 Canvas 2D 图表（无第三方依赖）
 * - renderCandleChart(canvas, bars, { width, height, highlightDate })
 * - renderLineChart(canvas, points, { width, height, color })
 *
 * 颜色取自 canvas 上的 CSS 变量（--up / --down / --flat / --line / --muted / --brand），
 * 因此给 canvas 或其祖先设置 data-market="US" 时会自动变为绿涨红跌。
 */

const FONT = '10px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
const GOLD = '#C9963C';

/** 读取元素上的 CSS 变量（带兜底） */
function readCssVar(el, name, fallback) {
  try {
    if (typeof getComputedStyle !== 'function') return fallback;
    const v = getComputedStyle(el).getPropertyValue(name).trim();
    return v || fallback;
  } catch {
    return fallback;
  }
}

/** 解析画布所需的颜色集合 */
function resolveColors(canvas) {
  return {
    up: readCssVar(canvas, '--up', '#D9363E'),
    down: readCssVar(canvas, '--down', '#1E9E6A'),
    flat: readCssVar(canvas, '--flat', '#7A8088'),
    grid: readCssVar(canvas, '--line', '#ECE7DE'),
    muted: readCssVar(canvas, '--muted', '#7A8088'),
    text: readCssVar(canvas, '--text-2', '#4A5058'),
    brand: readCssVar(canvas, '--brand', '#D9363E'),
    bg: readCssVar(canvas, '--card', '#FFFFFF'),
  };
}

/**
 * 纯函数：根据 K 线数组计算价格范围（含上下留白）
 * @param {Array<{h:number,l:number}>} bars
 * @param {number} padRatio 留白比例
 * @returns {{min:number,max:number,high:number,low:number}|null}
 */
export function calcPriceRange(bars, padRatio = 0.06) {
  let hi = -Infinity;
  let lo = Infinity;
  for (const b of Array.isArray(bars) ? bars : []) {
    const h = Number(b?.h);
    const l = Number(b?.l);
    if (Number.isFinite(h) && h > hi) hi = h;
    if (Number.isFinite(l) && l < lo) lo = l;
  }
  if (!Number.isFinite(hi) || !Number.isFinite(lo)) return null;
  if (hi === lo) {
    const d = Math.abs(hi) * 0.02 || 0.01;
    hi += d;
    lo -= d;
  }
  const pad = (hi - lo) * padRatio;
  return { min: lo - pad, max: hi + pad, high: hi, low: lo };
}

/**
 * 纯函数：价格刻度格式化
 * @param {number} v
 * @returns {string}
 */
export function formatChartPrice(v) {
  if (!Number.isFinite(v)) return '--';
  const a = Math.abs(v);
  if (a >= 1000) return v.toFixed(0);
  if (a >= 1) return v.toFixed(2);
  return v.toFixed(3);
}

/**
 * 纯函数：归一化折线图数据 -> [{ x, y }]
 * points 支持 [{ x, y }] 或 [number]
 */
export function extractLineValues(points) {
  const out = [];
  for (const p of Array.isArray(points) ? points : []) {
    if (typeof p === 'number') {
      if (Number.isFinite(p)) out.push({ x: '', y: p });
    } else if (p && typeof p === 'object') {
      const y = Number(p.y);
      if (Number.isFinite(y)) out.push({ x: p.x == null ? '' : String(p.x), y });
    }
  }
  return out;
}

/** 纯函数：K 线涨跌方向（与昨收比，缺失时退化为与开盘比） */
export function candleDirection(bar) {
  const c = Number(bar?.c);
  const o = Number(bar?.o);
  const pcRaw = Number(bar?.pc);
  const base = bar?.pc != null && Number.isFinite(pcRaw) ? pcRaw : o;
  if (!Number.isFinite(c)) return 'flat';
  if (c > base) return 'up';
  if (c < base) return 'down';
  if (c > o) return 'up';
  if (c < o) return 'down';
  return 'flat';
}

/** 设置 canvas 物理尺寸（适配 devicePixelRatio），返回 2D 上下文与 CSS 尺寸 */
function setupCanvas(canvas, opts, defaultHeight) {
  const parent = canvas.parentElement;
  let pw = 0;
  if (parent) {
    pw = parent.clientWidth || 0;
    try {
      if (typeof getComputedStyle === 'function') {
        const cs = getComputedStyle(parent);
        pw -= (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      }
    } catch {
      /* ignore */
    }
  }
  let w = Math.round(Number(opts.width) || pw || canvas.clientWidth || 320);
  w = Math.max(120, w);
  let h = Math.round(Number(opts.height) || defaultHeight);
  h = Math.max(80, h);
  const dpr = Math.min(3, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
  if (!ctx) return { ctx: null, w, h };
  // 先重置变换，再按 devicePixelRatio 放大绘制坐标系
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

function drawEmpty(ctx, w, h, colors) {
  ctx.fillStyle = colors.muted;
  ctx.font = '12px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('暂无数据', w / 2, h / 2);
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
  ctx.closePath();
}

/** 在指定中心点附近绘制带底色的文字标签（自动夹在可视区域内） */
function drawTag(ctx, text, cx, cy, bounds, colors) {
  ctx.font = FONT;
  const tw = ctx.measureText(text).width + 8;
  const th = 14;
  const bx = Math.min(Math.max(cx - tw / 2, bounds.x0), Math.max(bounds.x0, bounds.x1 - tw));
  const by = Math.min(Math.max(cy - th / 2, bounds.y0), Math.max(bounds.y0, bounds.y1 - th));
  roundRectPath(ctx, bx, by, tw, th, 4);
  ctx.fillStyle = colors.bg;
  ctx.globalAlpha = 0.86;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.fillStyle = colors.text;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, bx + tw / 2, by + th / 2 + 0.5);
}

/**
 * 渲染日 K 线图
 * @param {HTMLCanvasElement} canvas
 * @param {Array<{d:string,o:number,h:number,l:number,c:number,v?:number,pc?:number}>} bars
 * @param {{width?:number,height?:number,highlightDate?:string}} [opts]
 * @returns {{width:number,height:number,count:number}|null}
 */
export function renderCandleChart(canvas, bars, { width, height, highlightDate } = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  const { ctx, w, h } = setupCanvas(canvas, { width, height }, 200);
  if (!ctx) return null;
  const colors = resolveColors(canvas);

  const list = [];
  for (const b of Array.isArray(bars) ? bars : []) {
    if (!b) continue;
    const o = Number(b.o);
    const hi = Number(b.h);
    const lo = Number(b.l);
    const c = Number(b.c);
    if (![o, hi, lo, c].every(Number.isFinite)) continue;
    const pcRaw = Number(b.pc);
    list.push({
      d: String(b.d ?? b.date ?? ''),
      o,
      h: hi,
      l: lo,
      c,
      v: Number(b.v) || 0,
      pc: b.pc != null && Number.isFinite(pcRaw) ? pcRaw : null,
    });
  }
  if (!list.length) {
    drawEmpty(ctx, w, h, colors);
    return { width: w, height: h, count: 0 };
  }

  const pad = { top: 22, right: 48, bottom: 24, left: 6 };
  const plotW = Math.max(10, w - pad.left - pad.right);
  const plotH = Math.max(10, h - pad.top - pad.bottom);
  // 每根蜡烛至少 5px 宽，超出则只显示最近的一段
  const maxBars = Math.max(5, Math.floor(plotW / 5));
  const data = list.length > maxBars ? list.slice(list.length - maxBars) : list;
  const range = calcPriceRange(data, 0.06);
  const yOf = (p) => pad.top + ((range.max - p) / (range.max - range.min)) * plotH;
  const xOf = (i) => pad.left + ((i + 0.5) / data.length) * plotW;

  ctx.font = FONT;
  ctx.textBaseline = 'middle';

  // 横向网格 + 右侧价格刻度
  const gridLines = 4;
  ctx.lineWidth = 1;
  for (let g = 0; g <= gridLines; g++) {
    const ratio = g / gridLines;
    const y = Math.round(pad.top + ratio * plotH) + 0.5;
    ctx.strokeStyle = colors.grid;
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(pad.left + plotW, y);
    ctx.stroke();
    const price = range.max - ratio * (range.max - range.min);
    ctx.fillStyle = colors.muted;
    ctx.textAlign = 'left';
    ctx.fillText(formatChartPrice(price), pad.left + plotW + 6, y);
  }
  // 纵向参考线
  ctx.strokeStyle = colors.grid;
  for (let g = 1; g < 3; g++) {
    const x = Math.round(pad.left + (g / 3) * plotW) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, pad.top);
    ctx.lineTo(x, pad.top + plotH);
    ctx.stroke();
  }

  // 蜡烛
  const slot = plotW / data.length;
  const bodyW = Math.max(2, Math.min(11, slot * 0.62));
  for (let i = 0; i < data.length; i++) {
    const b = data[i];
    const dir = candleDirection(b);
    const color = dir === 'up' ? colors.up : dir === 'down' ? colors.down : colors.flat;
    const cx = Math.round(xOf(i)) + 0.5;
    // 影线
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx, yOf(b.h));
    ctx.lineTo(cx, yOf(b.l));
    ctx.stroke();
    // 实体
    const yO = yOf(b.o);
    const yC = yOf(b.c);
    const top = Math.min(yO, yC);
    const bh = Math.max(1, Math.round(Math.abs(yC - yO)));
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(xOf(i) - bodyW / 2), Math.round(top), Math.max(2, Math.round(bodyW)), bh);
  }

  // 最高 / 最低价标签
  let hiI = 0;
  let loI = 0;
  for (let i = 1; i < data.length; i++) {
    if (data[i].h > data[hiI].h) hiI = i;
    if (data[i].l < data[loI].l) loI = i;
  }
  const tagBounds = { x0: pad.left, x1: pad.left + plotW, y0: 2, y1: pad.top + plotH - 2 };
  drawTag(ctx, `最高 ${formatChartPrice(data[hiI].h)}`, xOf(hiI), yOf(data[hiI].h) - 9, tagBounds, colors);
  drawTag(ctx, `最低 ${formatChartPrice(data[loI].l)}`, xOf(loI), yOf(data[loI].l) + 9, tagBounds, colors);

  // X 轴日期（首 / 中 / 尾）
  ctx.fillStyle = colors.muted;
  ctx.font = FONT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const labelIdx = data.length <= 2 ? [0, data.length - 1] : [0, Math.floor((data.length - 1) / 2), data.length - 1];
  const used = new Set();
  for (const i of labelIdx) {
    if (used.has(i)) continue;
    used.add(i);
    const d = data[i].d;
    if (!d) continue;
    const label = d.length >= 10 ? d.slice(5) : d;
    const tw = ctx.measureText(label).width;
    const x = Math.min(Math.max(xOf(i), pad.left + tw / 2), pad.left + plotW - tw / 2);
    ctx.fillText(label, x, h - 9);
  }

  // highlightDate 高亮竖线 + 日期标签
  let highlightIndex = -1;
  if (highlightDate) {
    const target = String(highlightDate);
    highlightIndex = data.findIndex((b) => b.d === target);
    if (highlightIndex < 0) {
      // 非交易日：取不晚于目标日的最近一根
      for (let i = data.length - 1; i >= 0; i--) {
        if (data[i].d && data[i].d <= target) {
          highlightIndex = i;
          break;
        }
      }
    }
    if (highlightIndex >= 0) {
      const cx = xOf(highlightIndex);
      const bandW = Math.max(slot, 8);
      ctx.fillStyle = 'rgba(201, 150, 60, 0.14)';
      ctx.fillRect(cx - bandW / 2, pad.top - 2, bandW, plotH + 4);
      ctx.save();
      ctx.strokeStyle = GOLD;
      ctx.lineWidth = 1;
      if (ctx.setLineDash) ctx.setLineDash([3, 3]);
      const lx = Math.round(cx) + 0.5;
      ctx.beginPath();
      ctx.moveTo(lx, pad.top - 2);
      ctx.lineTo(lx, pad.top + plotH + 2);
      ctx.stroke();
      ctx.restore();
      // 高亮日期标签
      const hd = data[highlightIndex].d || target;
      const label = hd.length >= 10 ? hd.slice(5) : hd;
      ctx.font = FONT;
      const tw = ctx.measureText(label).width + 10;
      const bx = Math.min(Math.max(cx - tw / 2, pad.left), Math.max(pad.left, pad.left + plotW - tw));
      roundRectPath(ctx, bx, h - 18, tw, 14, 7);
      ctx.fillStyle = GOLD;
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, bx + tw / 2, h - 10.5);
    }
  }

  return { width: w, height: h, count: data.length, highlightIndex };
}

/**
 * 渲染折线图
 * @param {HTMLCanvasElement} canvas
 * @param {Array<{x?:string,y:number}|number>} points
 * @param {{width?:number,height?:number,color?:string}} [opts]
 * @returns {{width:number,height:number,count:number}|null}
 */
export function renderLineChart(canvas, points, { width, height, color } = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  const { ctx, w, h } = setupCanvas(canvas, { width, height }, 140);
  if (!ctx) return null;
  const colors = resolveColors(canvas);
  const vals = extractLineValues(points);
  if (!vals.length) {
    drawEmpty(ctx, w, h, colors);
    return { width: w, height: h, count: 0 };
  }

  const stroke = color || colors.brand;
  const hasX = vals.some((v) => v.x);
  const pad = { top: 12, right: 10, bottom: hasX ? 20 : 8, left: 10 };
  const plotW = Math.max(10, w - pad.left - pad.right);
  const plotH = Math.max(10, h - pad.top - pad.bottom);
  let min = Infinity;
  let max = -Infinity;
  for (const v of vals) {
    if (v.y < min) min = v.y;
    if (v.y > max) max = v.y;
  }
  if (min === max) {
    const d = Math.abs(min) * 0.02 || 1;
    min -= d;
    max += d;
  }
  const range = max - min;
  const yOf = (y) => pad.top + ((max - y) / range) * plotH;
  const xOf = (i) => (vals.length === 1 ? pad.left + plotW / 2 : pad.left + (i / (vals.length - 1)) * plotW);

  ctx.font = FONT;
  ctx.textBaseline = 'middle';

  // 横向网格
  ctx.strokeStyle = colors.grid;
  ctx.lineWidth = 1;
  for (let g = 0; g <= 2; g++) {
    const y = Math.round(pad.top + (g / 2) * plotH) + 0.5;
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(pad.left + plotW, y);
    ctx.stroke();
  }

  if (vals.length > 1) {
    // 面积填充
    ctx.beginPath();
    vals.forEach((v, i) => {
      const x = xOf(i);
      const y = yOf(v.y);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.lineTo(xOf(vals.length - 1), pad.top + plotH);
    ctx.lineTo(xOf(0), pad.top + plotH);
    ctx.closePath();
    ctx.save();
    ctx.globalAlpha = 0.1;
    ctx.fillStyle = stroke;
    ctx.fill();
    ctx.restore();
    // 折线
    ctx.beginPath();
    vals.forEach((v, i) => {
      const x = xOf(i);
      const y = yOf(v.y);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();
  }

  // 末端点
  const lastX = xOf(vals.length - 1);
  const lastY = yOf(vals[vals.length - 1].y);
  ctx.beginPath();
  ctx.arc(lastX, lastY, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = colors.bg;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(lastX, lastY, 3, 0, Math.PI * 2);
  ctx.fillStyle = stroke;
  ctx.fill();

  // X 轴标签
  if (hasX) {
    ctx.fillStyle = colors.muted;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const labelIdx = vals.length <= 2 ? [0, vals.length - 1] : [0, Math.floor((vals.length - 1) / 2), vals.length - 1];
    const used = new Set();
    for (const i of labelIdx) {
      if (used.has(i)) continue;
      used.add(i);
      const label = vals[i].x;
      if (!label) continue;
      const short = label.length > 10 ? label.slice(-5) : label;
      const tw = ctx.measureText(short).width;
      const x = Math.min(Math.max(xOf(i), pad.left + tw / 2), pad.left + plotW - tw / 2);
      ctx.fillText(short, x, h - 8);
    }
  }

  return { width: w, height: h, count: vals.length };
}
