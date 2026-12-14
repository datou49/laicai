/**
 * 复盘模块：学习记录、错题重练（间隔复习）、进度/连续学习/成就统计，
 * 以及「复盘」Tab 的渲染。顶层不访问 DOM，可在 Node 测试中直接导入。
 */
import { store } from '../core/store.js';
import { todayStr, addDays, daysBetween, uid, formatDateTime, fmtPct } from '../core/util.js';
import { h, toast, openSheet, emptyState } from './dom.js';
import { navigate as navTo } from '../core/nav.js';

const KEY = 'review';

/** 间隔重练：stage 1 后 3 天，stage 2 后 7 天；答对满 3 次移出队列 */
const RETRY_NEXT_DAYS = { 1: 3, 2: 7 };
const RETRY_MAX_STAGE = 3;

/** 完成一关默认计入的每日学习分钟数 */
const LEVEL_MINUTES = 10;

const KIND_LABEL = { quiz: '测验', decision: '决策', trade: '模拟交易' };
const OUTCOME_LABEL = {
  filled: '已成交',
  pending: '待成交',
  rejected: '被拒绝',
  loss: '亏损',
  profit: '盈利',
};
const OUTCOME_TAG = {
  filled: 'tag-green',
  pending: 'tag-gold',
  rejected: 'tag-brand',
  loss: 'tag-brand',
  profit: 'tag-green',
};

/* ============================================================
 * 状态读写
 * ============================================================ */

function defaultState() {
  return {
    decisions: [],
    retryQueue: [],
    progress: {},
    streak: { count: 0, lastDate: null },
    daily: {},
    achievements: {},
  };
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/** 归一化存储中的状态，补齐缺失字段并做浅拷贝，避免外部直接改到持久化数据 */
function normalizeState(raw) {
  const s = isPlainObject(raw) ? raw : {};
  const streak = isPlainObject(s.streak) ? s.streak : {};
  const out = defaultState();
  out.decisions = Array.isArray(s.decisions) ? s.decisions.filter(isPlainObject).map((d) => ({ ...d })) : [];
  out.retryQueue = Array.isArray(s.retryQueue) ? s.retryQueue.filter(isPlainObject).map((r) => ({ ...r })) : [];
  if (isPlainObject(s.progress)) {
    for (const [k, v] of Object.entries(s.progress)) {
      if (isPlainObject(v)) out.progress[k] = { ...v };
    }
  }
  out.streak = {
    count: Number.isFinite(Number(streak.count)) ? Number(streak.count) : 0,
    lastDate: typeof streak.lastDate === 'string' && streak.lastDate ? streak.lastDate : null,
  };
  if (isPlainObject(s.daily)) {
    for (const [k, v] of Object.entries(s.daily)) {
      if (isPlainObject(v)) {
        out.daily[k] = { minutes: Number(v.minutes) || 0, steps: Number(v.steps) || 0 };
      }
    }
  }
  if (isPlainObject(s.achievements)) {
    for (const [k, v] of Object.entries(s.achievements)) {
      if (typeof v === 'string' && v) out.achievements[k] = v;
    }
  }
  return out;
}

function saveState(state) {
  store.set(KEY, state);
  return state;
}

/**
 * 读取复盘状态（结构见 SPEC 第 6 节）。
 * @returns {{decisions:Array, retryQueue:Array, progress:Object, streak:{count:number,lastDate:string|null}, daily:Object, achievements:Object}}
 */
export function getReviewState() {
  return normalizeState(store.get(KEY, null));
}

function ensureProgress(state, levelId) {
  if (!levelId) return null;
  let p = state.progress[levelId];
  if (!isPlainObject(p)) {
    p = { completed: false, stepsDone: 0, totalSteps: 0, stars: 0, correct: 0, wrong: 0, completedAt: null };
    state.progress[levelId] = p;
  }
  p.completed = p.completed === true;
  p.stepsDone = Number(p.stepsDone) || 0;
  p.totalSteps = Number(p.totalSteps) || 0;
  p.stars = Number(p.stars) || 0;
  p.correct = Number(p.correct) || 0;
  p.wrong = Number(p.wrong) || 0;
  p.completedAt = p.completedAt || null;
  return p;
}

function ensureDaily(state, today) {
  let d = state.daily[today];
  if (!isPlainObject(d)) {
    d = { minutes: 0, steps: 0 };
    state.daily[today] = d;
  }
  d.minutes = Number(d.minutes) || 0;
  d.steps = Number(d.steps) || 0;
  return d;
}

/**
 * 更新连续学习：当天首次学习 count+1（上次是昨天则延续，否则重置为 1），lastDate=today。
 * @returns {boolean} 是否发生了变更
 */
function touchStreak(state, today) {
  const s = state.streak;
  if (s.lastDate === today) return false;
  if (s.lastDate && daysBetween(s.lastDate, today) === 1) {
    s.count = (Number(s.count) || 0) + 1;
  } else {
    s.count = 1;
  }
  s.lastDate = today;
  return true;
}

/* ============================================================
 * 成就
 * ============================================================ */

function answeredInfo(state) {
  const answered = state.decisions.filter((d) => d.correct === true || d.correct === false);
  const correct = answered.filter((d) => d.correct === true).length;
  return {
    total: answered.length,
    correct,
    wrong: answered.length - correct,
    rate: answered.length ? correct / answered.length : 0,
  };
}

function completedLevelCount(state) {
  return Object.values(state.progress).filter((p) => p && p.completed === true).length;
}

// 各条线包含的关卡（与 content/manifest.json 保持一致）
const TRACK_LEVELS = {
  'stock-': ['stock-01', 'stock-02', 'stock-03'],
  'fund-': ['fund-01', 'fund-02', 'fund-03'],
  'us-': ['us-01'],
};

function allTrackCompleted(state, prefix) {
  const required = TRACK_LEVELS[prefix];
  if (!required || !required.length) return false;
  return required.every((id) => state.progress[id] && state.progress[id].completed === true);
}

function tradeCount(state) {
  return state.decisions.filter((d) => d.kind === 'trade').length;
}

const ACHIEVEMENTS = [
  {
    id: 'first_level',
    title: '初次闯关',
    desc: '完成任意一关课程',
    icon: '🎯',
    test: (s) => completedLevelCount(s) >= 1,
  },
  {
    id: 'streak_3',
    title: '连续学习 3 天',
    desc: '连续 3 天保持学习',
    icon: '🔥',
    test: (s) => (Number(s.streak.count) || 0) >= 3,
  },
  {
    id: 'streak_7',
    title: '连续学习 7 天',
    desc: '连续 7 天保持学习',
    icon: '🏆',
    test: (s) => (Number(s.streak.count) || 0) >= 7,
  },
  {
    id: 'first_trade',
    title: '第一笔模拟交易',
    desc: '完成第一笔模拟交易',
    icon: '💹',
    test: (s) => tradeCount(s) >= 1,
  },
  {
    id: 'trades_5',
    title: '模拟交易 5 笔',
    desc: '累计完成 5 笔模拟交易',
    icon: '🧾',
    test: (s) => tradeCount(s) >= 5,
  },
  {
    id: 'first_retry',
    title: '首次复盘',
    desc: '重练一道错题',
    icon: '🔁',
    test: (s, extra) => Boolean(extra && extra.retried),
  },
  {
    id: 'stock_master',
    title: '股票线通关',
    desc: '完成全部股票线关卡',
    icon: '📈',
    test: (s) => allTrackCompleted(s, 'stock-'),
  },
  {
    id: 'fund_master',
    title: '基金线通关',
    desc: '完成全部基金线关卡',
    icon: '💰',
    test: (s) => allTrackCompleted(s, 'fund-'),
  },
  {
    id: 'us_master',
    title: '美股线通关',
    desc: '完成全部美股线关卡',
    icon: '🌎',
    test: (s) => allTrackCompleted(s, 'us-'),
  },
  {
    id: 'accuracy_80',
    title: '正确率 80%',
    desc: '作答 5 题以上且正确率不低于 80%',
    icon: '🎖️',
    test: (s) => {
      const info = answeredInfo(s);
      return info.total >= 5 && info.rate >= 0.8;
    },
  },
];

/**
 * 检查并记录新解锁的成就（直接修改传入的 state）。
 * @returns {Array<{id,title,desc,icon,unlocked,date}>} 新解锁的成就列表
 */
function checkAchievements(state, today, extra = {}) {
  if (!isPlainObject(state.achievements)) state.achievements = {};
  const fresh = [];
  for (const def of ACHIEVEMENTS) {
    if (state.achievements[def.id]) continue;
    let ok = false;
    try {
      ok = Boolean(def.test(state, extra));
    } catch {
      ok = false;
    }
    if (ok) {
      state.achievements[def.id] = today;
      fresh.push({ id: def.id, title: def.title, desc: def.desc, icon: def.icon, unlocked: true, date: today });
    }
  }
  return fresh;
}

/* ============================================================
 * 记录函数（learn 模块会 import，签名与 SPEC 第 6 节一致）
 * ============================================================ */

function isTradeLoss(decision) {
  if (decision.kind !== 'trade') return false;
  if (decision.outcome === 'rejected' || decision.outcome === 'loss') return true;
  const s = decision.userAnswer;
  if (isPlainObject(s)) {
    if (s.loss === true || s.isLoss === true) return true;
    const pnl = Number(s.pnl ?? s.realizedPnl ?? s.profit);
    if (Number.isFinite(pnl) && pnl < 0) return true;
  }
  return false;
}

/** 错误/亏损/被拒的决策进入重练队列；同一关卡同一题只保留一条，重复答错则重置进度 */
function enqueueRetry(state, decision, today) {
  const dueDate = addDays(today, 1);
  const existing = state.retryQueue.find((r) => {
    if (!isPlainObject(r)) return false;
    if (r.decisionId === decision.id) return true;
    if (!decision.blockId) return false;
    return (
      r.levelId === decision.levelId &&
      r.blockId === decision.blockId &&
      (r.kind || '') === decision.kind
    );
  });
  if (existing) {
    existing.decisionId = decision.id;
    existing.dueDate = dueDate;
    existing.stage = 0;
    existing.levelId = decision.levelId;
    existing.blockId = decision.blockId;
    existing.kind = decision.kind;
    return existing;
  }
  const item = {
    id: uid('retry'),
    decisionId: decision.id,
    levelId: decision.levelId,
    blockId: decision.blockId,
    kind: decision.kind,
    dueDate,
    stage: 0,
  };
  state.retryQueue.push(item);
  return item;
}

function record(kind, input, today) {
  const src = isPlainObject(input) ? input : {};
  const state = getReviewState();
  const correct = src.correct === true ? true : src.correct === false ? false : null;
  const rawPoints = src.points;
  const points = Array.isArray(rawPoints)
    ? rawPoints.map((p) => String(p)).filter(Boolean)
    : rawPoints != null && rawPoints !== ''
      ? [String(rawPoints)]
      : [];
  const decision = {
    id: uid('dec'),
    levelId: src.levelId ? String(src.levelId) : '',
    blockId: src.blockId != null ? String(src.blockId) : '',
    kind,
    title: src.title ? String(src.title) : '',
    prompt: src.prompt ? String(src.prompt) : '',
    userAnswer: src.userAnswer !== undefined ? src.userAnswer : null,
    correct,
    outcome: src.outcome ? String(src.outcome) : 'info',
    explain: src.explain ? String(src.explain) : '',
    points,
    createdAt: Date.now(),
  };
  state.decisions.push(decision);

  // 进度：correct / wrong / stepsDone
  const prog = ensureProgress(state, decision.levelId);
  if (prog) {
    prog.stepsDone += 1;
    if (correct === true) prog.correct += 1;
    else if (correct === false) prog.wrong += 1;
  }

  // 每日步骤与连续学习
  const day = ensureDaily(state, today);
  day.steps += 1;
  touchStreak(state, today);

  // 错题 / 模拟交易亏损或被拒 → 重练队列（次日到期）
  if (correct === false || isTradeLoss(decision)) {
    enqueueRetry(state, decision, today);
  }

  checkAchievements(state, today);
  saveState(state);
  return decision;
}

/**
 * 记录一道测验题。correct: true|false|null
 * @returns {object} 新写入的 decision
 */
export function recordQuiz(input = {}) {
  const src = isPlainObject(input) ? input : {};
  return record('quiz', { ...src, outcome: src.outcome || 'info' }, todayStr());
}

/**
 * 记录一道决策题。outcome 可省略。
 * @returns {object} 新写入的 decision
 */
export function recordDecision(input = {}) {
  return record('decision', input, todayStr());
}

/**
 * 记录一笔模拟交易。summary 存入 userAnswer，outcome 存入 outcome。
 * correct: true|false|null；outcome: 'filled'|'pending'|'rejected'|'info'
 * @returns {object} 新写入的 decision
 */
export function recordTrade(input = {}) {
  const src = isPlainObject(input) ? input : {};
  return record(
    'trade',
    {
      ...src,
      userAnswer: src.summary !== undefined ? src.summary : src.userAnswer,
    },
    todayStr(),
  );
}

/**
 * 合并更新 progress[levelId]。
 * @returns {object|null} 更新后的进度条目
 */
export function setLevelProgress(levelId, patch = {}) {
  if (!levelId) return null;
  const state = getReviewState();
  const prog = ensureProgress(state, levelId);
  if (!prog) return null;
  if (isPlainObject(patch)) {
    const { completed, ...rest } = patch;
    Object.assign(prog, rest);
    if (completed !== undefined) {
      prog.completed = completed === true;
      if (prog.completed && !prog.completedAt) prog.completedAt = Date.now();
    }
    // 保持数值字段类型稳定
    for (const k of ['stepsDone', 'totalSteps', 'stars', 'correct', 'wrong']) {
      if (prog[k] != null) prog[k] = Number(prog[k]) || 0;
    }
  }
  checkAchievements(state, todayStr());
  saveState(state);
  return { ...prog };
}

/**
 * 完成关卡：写入 completed / completedAt / stars（正确率 ≥0.9→3，≥0.6→2，否则 1；无作答给 1），
 * 累加每日 10 分钟学习时长，更新连续学习并检查成就。
 * @returns {{stars:number, newAchievements:Array}}
 */
export function completeLevel(levelId, { totalSteps } = {}) {
  if (!levelId) return { stars: 0, newAchievements: [] };
  const state = getReviewState();
  const today = todayStr();
  const prog = ensureProgress(state, levelId);
  if (!prog) return { stars: 0, newAchievements: [] };

  if (totalSteps != null && Number.isFinite(Number(totalSteps))) {
    prog.totalSteps = Math.max(0, Number(totalSteps));
  }
  const total = prog.correct + prog.wrong;
  let stars = 1;
  if (total > 0) {
    const rate = prog.correct / total;
    stars = rate >= 0.9 ? 3 : rate >= 0.6 ? 2 : 1;
  }
  prog.completed = true;
  prog.stars = stars;
  prog.completedAt = prog.completedAt || Date.now();

  const day = ensureDaily(state, today);
  day.minutes += LEVEL_MINUTES;
  touchStreak(state, today);

  const newAchievements = checkAchievements(state, today);
  saveState(state);
  return { stars, newAchievements };
}

/* ============================================================
 * 间隔重练
 * ============================================================ */

/**
 * 今日（含逾期）待重练队列，按到期日升序。
 * @param {string} [today]
 * @returns {Array}
 */
export function getDueRetries(today = todayStr()) {
  const state = getReviewState();
  return state.retryQueue
    .filter((r) => typeof r.dueDate === 'string' && r.dueDate <= today)
    .sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0))
    .map((r) => ({ ...r }));
}

/**
 * 回答一道重练题：
 *  - 答对：stage+1；stage 1 后隔 3 天、stage 2 后隔 7 天再复习；stage≥3 移出队列；
 *  - 答错：stage 重置为 0，明天再练。
 * @returns {{ok:boolean, removed:boolean, item:object|null, newAchievements:Array}}
 */
export function answerRetry(retryId, correct) {
  const state = getReviewState();
  const today = todayStr();
  const idx = state.retryQueue.findIndex((r) => r.id === retryId || r.decisionId === retryId);
  if (idx < 0) return { ok: false, removed: false, item: null, newAchievements: [] };

  const item = state.retryQueue[idx];
  let removed = false;
  let updated;
  if (correct === true) {
    item.stage = (Number(item.stage) || 0) + 1;
    if (item.stage >= RETRY_MAX_STAGE) {
      state.retryQueue.splice(idx, 1);
      removed = true;
      updated = { ...item, removed: true };
    } else {
      item.dueDate = addDays(today, RETRY_NEXT_DAYS[item.stage] || 7);
      updated = { ...item };
    }
  } else {
    item.stage = 0;
    item.dueDate = addDays(today, 1);
    updated = { ...item };
  }

  const day = ensureDaily(state, today);
  day.steps += 1;
  touchStreak(state, today);
  const newAchievements = checkAchievements(state, today, { retried: true });
  saveState(state);
  return { ok: true, removed, item: updated, newAchievements };
}

/* ============================================================
 * 统计
 * ============================================================ */

/**
 * 全部成就（含未解锁），基于当前复盘状态判断。
 * @returns {Array<{id:string,title:string,desc:string,icon:string,unlocked:boolean,date:string|null}>}
 */
export function getAchievements() {
  const state = getReviewState();
  const fresh = checkAchievements(state, todayStr());
  if (fresh.length) saveState(state);
  return ACHIEVEMENTS.map((def) => {
    const date = state.achievements[def.id] || null;
    return {
      id: def.id,
      title: def.title,
      desc: def.desc,
      icon: def.icon,
      unlocked: Boolean(date),
      date,
    };
  });
}

/**
 * 汇总统计。
 * @returns {{completedLevels:number, totalLevels:number, decisions:number, answered:number, correct:number, wrong:number, correctRate:number, trades:number, streak:number}}
 */
export function getStats() {
  const state = getReviewState();
  const progressList = Object.values(state.progress);
  const info = answeredInfo(state);
  return {
    completedLevels: completedLevelCount(state),
    totalLevels: progressList.length,
    decisions: state.decisions.length,
    answered: info.total,
    correct: info.correct,
    wrong: info.wrong,
    correctRate: info.rate,
    trades: tradeCount(state),
    streak: getStreakInfo(),
  };
}

/**
 * 连续学习天数：仅当最近学习日是今天或昨天时返回 count，否则为 0。
 * @param {string} [today]
 */
export function getStreakInfo(today = todayStr()) {
  const { streak } = getReviewState();
  const count = Number(streak.count) || 0;
  if (!streak.lastDate || count <= 0) return 0;
  if (streak.lastDate === today) return count;
  if (daysBetween(streak.lastDate, today) === 1) return count;
  return 0;
}

/* ============================================================
 * 复盘 Tab 渲染（仅浏览器调用）
 * ============================================================ */

let activeFilter = 'all'; // all | wrong | retry（保留在模块级，rerender 时沿用）
const expandedIds = new Set();
let activeSheet = null;

/** 离开/重绘时关闭残留弹层（筛选与展开状态需保留，供 rerender 使用） */
export function unmount() {
  if (activeSheet) {
    try {
      activeSheet.close();
    } catch {
      /* ignore */
    }
    activeSheet = null;
  }
}

function goTab(ctx, tab) {
  if (ctx && typeof ctx.navigate === 'function') ctx.navigate(tab);
  else navTo(tab);
}

function levelLabel(levelId) {
  const id = String(levelId || '');
  const m = /^([a-z]+)-(\d+)$/i.exec(id);
  if (m) {
    const track = { stock: '股票', fund: '基金', us: '美股', etf: 'ETF' }[m[1].toLowerCase()] || m[1].toUpperCase();
    return `${track}线 · 第${Number(m[2])}关`;
  }
  return id || '综合';
}

function formatAnswer(d) {
  const ua = d ? d.userAnswer : null;
  if (ua == null || ua === '') {
    if (d && d.kind === 'trade' && d.outcome && OUTCOME_LABEL[d.outcome]) return OUTCOME_LABEL[d.outcome];
    return '—';
  }
  if (typeof ua === 'string' || typeof ua === 'number' || typeof ua === 'boolean') return String(ua);
  if (typeof ua === 'object') {
    if (typeof ua.text === 'string' && ua.text) return ua.text;
    if (typeof ua.label === 'string' && ua.label) return ua.label;
    if (typeof ua.summary === 'string' && ua.summary) return ua.summary;
    if (typeof ua.message === 'string' && ua.message) return ua.message;
    const parts = [];
    if (ua.name) parts.push(String(ua.name));
    if (ua.side) parts.push(ua.side === 'buy' ? '买入' : ua.side === 'sell' ? '卖出' : String(ua.side));
    if (ua.qty != null) parts.push(`${ua.qty} 股/份`);
    if (ua.price != null) parts.push(`价格 ${ua.price}`);
    if (ua.amount != null && Number.isFinite(Number(ua.amount))) parts.push(`金额 ${ua.amount}`);
    if (ua.pnl != null && Number.isFinite(Number(ua.pnl))) parts.push(`盈亏 ${ua.pnl}`);
    if (parts.length) return parts.join(' · ');
    try {
      return JSON.stringify(ua);
    } catch {
      return String(ua);
    }
  }
  return String(ua);
}

function outcomeLabel(outcome) {
  if (!outcome || outcome === 'info') return '';
  return OUTCOME_LABEL[outcome] || String(outcome);
}

function statBox(icon, value, unit, label, hot) {
  return h(
    'div',
    { class: 'review-stat' },
    h('div', { class: 'review-stat-icon', 'aria-hidden': 'true' }, icon),
    h(
      'div',
      { class: `review-stat-value${hot ? ' is-hot' : ''}` },
      String(value),
      unit ? h('small', {}, unit) : null,
    ),
    h('div', { class: 'review-stat-label' }, label),
  );
}

function renderStats(stats) {
  const rateText = stats.answered > 0 ? fmtPct(stats.correctRate, { digits: 0, sign: false }) : '—';
  return h(
    'div',
    { class: 'card review-stats-card' },
    h(
      'div',
      { class: 'review-stats' },
      statBox('🔥', stats.streak, '天', '连续学习', stats.streak > 0),
      statBox('📚', stats.completedLevels, '关', '已通关卡', false),
      statBox('🎯', rateText, '', '决策正确率', false),
      statBox('💱', stats.trades, '笔', '模拟交易', false),
    ),
  );
}

function sheetBlock(label, text) {
  return h(
    'div',
    { class: 'review-sheet-block' },
    h('div', { class: 'review-sheet-label' }, label),
    h('div', { class: 'review-sheet-text' }, text),
  );
}

function openRetrySheet(item, dec, ctx) {
  const finish = (correct) => {
    const res = answerRetry(item.id, correct);
    if (activeSheet) {
      activeSheet.close();
      activeSheet = null;
    }
    if (!res || !res.ok) {
      toast('该重练项已不存在', 'info');
      if (ctx && ctx.rerender) ctx.rerender();
      return;
    }
    if (correct) {
      toast(res.removed ? '太棒了，已彻底掌握并移出错题本' : `答对了！下次复习：${res.item.dueDate}`, 'success');
    } else {
      toast('没关系，明天再来练一次', 'info');
    }
    const fresh = res.newAchievements || [];
    if (fresh.length) {
      setTimeout(() => toast(`解锁成就：${fresh.map((a) => a.title).join('、')}`, 'success', 2800), 500);
    }
    if (ctx && ctx.rerender) ctx.rerender();
  };

  const content = () => {
    const wrap = h('div', { class: 'review-sheet' });
    wrap.appendChild(
      h(
        'div',
        { class: 'review-sheet-tags' },
        h('span', { class: 'tag tag-gold' }, levelLabel(item.levelId || dec?.levelId)),
        h('span', { class: 'tag' }, KIND_LABEL[dec?.kind || item.kind] || '练习'),
        h('span', { class: 'tag tag-blue' }, `第 ${(Number(item.stage) || 0) + 1} 轮复习`),
      ),
    );
    if (dec?.title) wrap.appendChild(h('div', { class: 'review-sheet-title' }, dec.title));
    wrap.appendChild(sheetBlock('原题', dec?.prompt || '（原题内容已不可用，请回顾对应关卡）'));
    if (dec) {
      const ol = outcomeLabel(dec.outcome);
      wrap.appendChild(sheetBlock('你的选择 / 结果', `${formatAnswer(dec)}${ol ? `（${ol}）` : ''}`));
      if (dec.explain) wrap.appendChild(sheetBlock('解析', dec.explain));
      if (Array.isArray(dec.points) && dec.points.length) {
        wrap.appendChild(
          h(
            'div',
            { class: 'review-sheet-block' },
            h('div', { class: 'review-sheet-label' }, '知识点'),
            h(
              'div',
              { class: 'review-points' },
              dec.points.map((p) => h('span', { class: 'tag tag-gold' }, String(p))),
            ),
          ),
        );
      }
    }
    wrap.appendChild(
      h(
        'div',
        { class: 'review-sheet-actions' },
        h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => finish(false) }, '没答对'),
        h('button', { class: 'btn btn-primary', type: 'button', onclick: () => finish(true) }, '答对了'),
      ),
    );
    wrap.appendChild(
      h('div', { class: 'tiny muted text-center mt-8' }, '答对后间隔 1 → 3 → 7 天复习，连续答对 3 次移出错题本'),
    );
    return wrap;
  };

  activeSheet = openSheet({
    title: '错题重练',
    content,
    onClose: () => {
      activeSheet = null;
    },
  });
}

function renderRetrySection(due, state, ctx) {
  const wrap = h(
    'section',
    { class: 'review-section' },
    h(
      'div',
      { class: 'section-title' },
      h('span', {}, '今日待重练'),
      due.length
        ? h('span', { class: 'badge' }, String(due.length))
        : h('span', { class: 'more' }, '按 1 / 3 / 7 天间隔复习'),
    ),
  );

  if (!due.length) {
    wrap.appendChild(
      h(
        'div',
        { class: 'card card-soft review-retry-empty' },
        h('span', { class: 'review-retry-empty-icon', 'aria-hidden': 'true' }, '✅'),
        h(
          'div',
          { class: 'grow' },
          h('div', { class: 'semibold small' }, '今天没有到期的错题'),
          h(
            'div',
            { class: 'tiny muted' },
            state.decisions.length
              ? '继续学习新关卡，答错的题会在到期后出现在这里。'
              : '答错的题目会自动进入错题本，按间隔安排复习。',
          ),
        ),
      ),
    );
    return wrap;
  }

  const list = h('div', { class: 'review-retry-list' });
  const today = todayStr();
  for (const item of due) {
    const dec = state.decisions.find((d) => d.id === item.decisionId);
    const overdue = daysBetween(item.dueDate, today);
    const title = dec?.title || '错题重练';
    const prompt = dec?.prompt || '点击重练，回顾这道题的知识点。';
    list.appendChild(
      h(
        'div',
        { class: 'card review-retry-item' },
        h(
          'div',
          { class: 'review-retry-main' },
          h(
            'div',
            { class: 'review-item-tags' },
            h('span', { class: 'tag tag-gold' }, levelLabel(item.levelId || dec?.levelId)),
            h('span', { class: 'tag' }, KIND_LABEL[dec?.kind || item.kind] || '练习'),
            h('span', { class: 'tag tag-blue' }, `第 ${(Number(item.stage) || 0) + 1} 轮复习`),
          ),
          h('div', { class: 'review-retry-title clamp-2' }, title),
          h('div', { class: 'review-retry-prompt clamp-2' }, prompt),
          h(
            'div',
            { class: 'review-retry-meta tiny muted' },
            overdue > 0 ? `已逾期 ${overdue} 天` : '今日到期',
            ' · 到期日 ',
            item.dueDate,
          ),
        ),
        h(
          'button',
          {
            class: 'btn btn-primary btn-sm review-retry-btn',
            type: 'button',
            onclick: () => openRetrySheet(item, dec, ctx),
          },
          '重练',
        ),
      ),
    );
  }
  wrap.appendChild(list);
  return wrap;
}

function renderDecisionItem(d, inRetry) {
  const isOpen = expandedIds.has(d.id);
  const card = h('div', {
    class: `card review-item${isOpen ? ' open' : ''}${d.correct === false ? ' is-wrong' : ''}`,
  });

  const resultEl =
    d.correct === true
      ? h('span', { class: 'review-item-result ok', title: '正确', 'aria-label': '正确' }, '✓')
      : d.correct === false
        ? h('span', { class: 'review-item-result bad', title: '错误', 'aria-label': '错误' }, '✗')
        : h('span', { class: 'review-item-result neutral', title: '已记录', 'aria-label': '已记录' }, '·');

  const ol = outcomeLabel(d.outcome);
  card.appendChild(
    h(
      'div',
      { class: 'review-item-head' },
      h(
        'div',
        { class: 'review-item-tags' },
        h('span', { class: 'tag tag-gold' }, levelLabel(d.levelId)),
        h(
          'span',
          { class: `tag ${d.kind === 'trade' ? 'tag-blue' : d.kind === 'decision' ? 'tag-green' : ''}` },
          KIND_LABEL[d.kind] || '练习',
        ),
        ol ? h('span', { class: `tag ${OUTCOME_TAG[d.outcome] || ''}` }, ol) : null,
        inRetry ? h('span', { class: 'tag tag-brand' }, '待重练') : null,
      ),
      resultEl,
    ),
  );
  if (d.title) card.appendChild(h('div', { class: 'review-item-title' }, d.title));
  if (d.prompt) card.appendChild(h('div', { class: 'review-item-prompt' }, d.prompt));
  card.appendChild(
    h(
      'div',
      { class: 'review-item-answer' },
      h('span', { class: 'review-item-answer-k' }, d.kind === 'trade' ? '交易结果：' : '你的选择：'),
      h('span', { class: 'review-item-answer-v' }, formatAnswer(d)),
    ),
  );

  const foot = h(
    'div',
    { class: 'review-item-foot' },
    h('span', { class: 'tiny muted' }, formatDateTime(d.createdAt)),
  );
  const points = Array.isArray(d.points) ? d.points.filter(Boolean) : [];
  const hasDetail = Boolean(d.explain || points.length);
  const explainBox = h(
    'div',
    { class: 'review-explain', hidden: !isOpen },
    d.explain ? h('div', { class: 'review-explain-text' }, d.explain) : h('div', { class: 'tiny muted' }, '暂无解析'),
    points.length
      ? h(
          'div',
          { class: 'review-points' },
          h('span', { class: 'tiny muted' }, '知识点'),
          points.map((p) => h('span', { class: 'tag tag-gold' }, String(p))),
        )
      : null,
  );

  if (hasDetail) {
    const btn = h(
      'button',
      {
        type: 'button',
        class: 'review-expand-btn',
        'aria-expanded': isOpen ? 'true' : 'false',
      },
      isOpen ? '收起解析 ▲' : '查看解析 ▼',
    );
    btn.addEventListener('click', () => {
      const open = !expandedIds.has(d.id);
      if (open) expandedIds.add(d.id);
      else expandedIds.delete(d.id);
      explainBox.hidden = !open;
      card.classList.toggle('open', open);
      btn.textContent = open ? '收起解析 ▲' : '查看解析 ▼';
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    foot.appendChild(btn);
  }

  card.appendChild(foot);
  card.appendChild(explainBox);
  return card;
}

function renderDecisionsSection(state, ctx) {
  const retryIds = new Set(state.retryQueue.map((r) => r.decisionId));
  const all = state.decisions;
  const counts = {
    all: all.length,
    wrong: all.filter((d) => d.correct === false).length,
    retry: all.filter((d) => retryIds.has(d.id)).length,
  };
  const wrap = h(
    'section',
    { class: 'review-section' },
    h(
      'div',
      { class: 'section-title' },
      h('span', {}, '决策记录'),
      h('span', { class: 'more' }, `共 ${all.length} 条`),
    ),
  );

  if (!all.length) {
    wrap.appendChild(
      h(
        'div',
        { class: 'card' },
        emptyState({
          icon: '🧭',
          title: '还没有决策记录',
          desc: '去学习一关课程，答题和模拟交易的结果都会记录在这里，方便随时复盘。',
          action: { text: '去学习', onClick: () => goTab(ctx, 'learn') },
        }),
      ),
    );
    return wrap;
  }

  const filters = [
    ['all', '全部'],
    ['wrong', '错题'],
    ['retry', '待重练'],
  ];
  const chips = h('div', { class: 'chips review-filter-chips', role: 'group', 'aria-label': '筛选决策记录' });
  for (const [key, label] of filters) {
    chips.appendChild(
      h(
        'button',
        {
          type: 'button',
          class: `chip${activeFilter === key ? ' active' : ''}`,
          'aria-pressed': activeFilter === key ? 'true' : 'false',
          onclick: () => {
            if (activeFilter === key) return;
            activeFilter = key;
            if (ctx && ctx.rerender) ctx.rerender();
          },
        },
        `${label} ${counts[key]}`,
      ),
    );
  }
  wrap.appendChild(chips);

  let list = all.slice().reverse();
  if (activeFilter === 'wrong') list = list.filter((d) => d.correct === false);
  else if (activeFilter === 'retry') list = list.filter((d) => retryIds.has(d.id));

  if (!list.length) {
    wrap.appendChild(
      h(
        'div',
        { class: 'card card-soft review-filter-empty' },
        activeFilter === 'wrong' ? '还没有答错的题目，继续保持！' : '当前没有待重练的记录。',
      ),
    );
    return wrap;
  }

  const listEl = h('div', { class: 'review-list' });
  for (const d of list) listEl.appendChild(renderDecisionItem(d, retryIds.has(d.id)));
  wrap.appendChild(listEl);
  return wrap;
}

function renderAchievementsSection() {
  const list = getAchievements();
  const unlocked = list.filter((a) => a.unlocked).length;
  const wrap = h(
    'section',
    { class: 'review-section' },
    h(
      'div',
      { class: 'section-title' },
      h('span', {}, '成就徽章'),
      h('span', { class: 'more' }, `已解锁 ${unlocked} / ${list.length}`),
    ),
  );
  const grid = h('div', { class: 'review-badges' });
  for (const a of list) {
    grid.appendChild(
      h(
        'div',
        { class: `review-badge${a.unlocked ? ' unlocked' : ' locked'}` },
        h('div', { class: 'review-badge-icon', 'aria-hidden': 'true' }, a.icon),
        h(
          'div',
          { class: 'review-badge-body' },
          h('div', { class: 'review-badge-title' }, a.title),
          h('div', { class: 'review-badge-desc' }, a.desc),
          a.unlocked && a.date ? h('div', { class: 'review-badge-date' }, `${a.date} 解锁`) : null,
        ),
        a.unlocked
          ? h('span', { class: 'review-badge-check', 'aria-label': '已解锁' }, '✓')
          : h('span', { class: 'review-badge-lock', 'aria-label': '未解锁' }, '🔒'),
      ),
    );
  }
  wrap.appendChild(grid);
  return wrap;
}

/**
 * 渲染「复盘」Tab。
 * @param {HTMLElement} root
 * @param {{rerender?:Function, navigate?:Function}} [ctx]
 */
export async function render(root, ctx = {}) {
  if (!root) return;
  const state = getReviewState();
  const stats = getStats();
  const due = getDueRetries();

  const page = h('div', { class: 'review-page' });
  page.appendChild(
    h(
      'div',
      { class: 'page-head' },
      h(
        'div',
        {},
        h('div', { class: 'page-title' }, '复盘'),
        h('div', { class: 'page-sub' }, '温故而知新，把错题变成能力'),
      ),
    ),
  );
  page.appendChild(renderStats(stats));
  page.appendChild(renderRetrySection(due, state, ctx));
  page.appendChild(renderDecisionsSection(state, ctx));
  page.appendChild(renderAchievementsSection());
  page.appendChild(
    h('div', { class: 'disclaimer' }, '复盘记录仅保存在本机浏览器 · 本应用仅供投资教育，不构成任何投资建议'),
  );
  root.appendChild(page);
}
