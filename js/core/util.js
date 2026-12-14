/**
 * 通用工具函数（纯函数，可在 Node 与浏览器中使用）
 */

/** 四舍五入到指定小数位（half up，规避 1.005 类浮点误差） */
export function roundTo(n, digits = 2) {
  if (!Number.isFinite(n)) return 0;
  const f = Math.pow(10, digits);
  return Math.round((n + Number.EPSILON * Math.sign(n) * Math.abs(n)) * f + Number.EPSILON * Math.sign(n)) / f;
}

/** 保留两位小数 */
export function round2(n) {
  return roundTo(n, 2);
}

function thousands(intStr) {
  return intStr.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 金额格式化：fmtMoney(100000) -> "¥100,000.00" */
export function fmtMoney(n, { currency = 'CNY', sign = false, digits = 2 } = {}) {
  const sym = currency === 'USD' ? '$' : '¥';
  const v = Number.isFinite(n) ? n : 0;
  const neg = v < 0;
  const abs = Math.abs(v).toFixed(digits);
  const [intPart, decPart] = abs.split('.');
  let out = thousands(intPart) + (digits > 0 ? '.' + decPart : '');
  const prefix = neg ? '-' : sign && v > 0 ? '+' : '';
  return `${prefix}${sym}${out}`;
}

/** 数字格式化（千分位） */
export function fmtNum(n, digits = 2) {
  const v = Number.isFinite(n) ? n : 0;
  const fixed = v.toFixed(digits);
  const [intPart, decPart] = fixed.split('.');
  return thousands(intPart) + (digits > 0 ? '.' + decPart : '');
}

/** 百分比格式化：入参为比率 0.0123 -> "+1.23%" */
export function fmtPct(ratio, { digits = 2, sign = true } = {}) {
  const v = Number.isFinite(ratio) ? ratio * 100 : 0;
  const s = v.toFixed(digits);
  const prefix = v > 0 && sign ? '+' : '';
  return `${prefix}${s}%`;
}

/** 份额格式化：最多两位小数并去掉末尾 0 */
export function fmtShares(n) {
  const v = Number.isFinite(n) ? n : 0;
  return fmtNum(v, 2).replace(/\.?0+$/, '');
}

/** 本地日期 YYYY-MM-DD */
export function todayStr(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** 本地时间 HH:MM */
export function nowTimeStr(date = new Date()) {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function parseDateStr(s) {
  const [y, m, d] = String(s).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

/** 日期加减天数，返回 YYYY-MM-DD */
export function addDays(dateStr, n) {
  const dt = parseDateStr(dateStr);
  dt.setDate(dt.getDate() + n);
  return todayStr(dt);
}

/** b - a 的天数（整数） */
export function daysBetween(a, b) {
  const da = parseDateStr(a);
  const db = parseDateStr(b);
  return Math.round((db.getTime() - da.getTime()) / 86400000);
}

/** 某时区的当前时间信息 -> { date, time, weekday } */
export function zonedNow(timeZone, now = new Date()) {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      weekday: 'short',
    });
    const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
    const map = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 0 };
    return {
      date: `${parts.year}-${parts.month}-${parts.day}`,
      time: `${parts.hour}:${parts.minute}`,
      weekday: map[parts.weekday] ?? 0,
    };
  } catch {
    return { date: todayStr(now), time: nowTimeStr(now), weekday: now.getDay() };
  }
}

/** HTML 转义 */
export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 生成唯一 id */
export function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/** 防抖 */
export function debounce(fn, ms = 300) {
  let timer = null;
  const wrapped = (...args) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, ms);
  };
  wrapped.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  return wrapped;
}

export function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

/** 时间戳 -> 'MM-DD HH:mm' */
export function formatDateTime(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const p = (x) => String(x).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
