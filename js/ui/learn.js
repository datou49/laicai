/**
 * 来财 · 学习 Tab
 * 主线路径（按 manifest.tracks 分组）+ 关卡播放器（quiz / decision / trade）。
 * 依赖契约见 SPEC.md 第 2、3、4、5、6、7 节。
 */
import { h, toast, spinner, emptyState } from './dom.js';
import {
  todayStr,
  nowTimeStr,
  escapeHtml,
  clamp,
  fmtMoney,
  fmtNum,
  fmtShares,
  debounce,
} from '../core/util.js';
import { store } from '../core/store.js';
import { loadManifest, loadLevel } from '../content/loader.js';
import {
  getReviewState,
  recordQuiz,
  recordDecision,
  recordTrade,
  completeLevel,
  getStreakInfo,
} from './review.js';
import { createAccountState, placeOrder, subscribeFund } from '../sim/engine.js';
import { loadReplayDataset, getReplayQuote, getReplayBars } from '../sim/replay.js';
import { getFundProfile } from '../data/api.js';
import { renderCandleChart } from './chart.js';

/* ------------------------------------------------------------------ */
/* 模块状态                                                            */
/* ------------------------------------------------------------------ */

let runId = 0; // 路径渲染令牌
let playerToken = 0; // 播放器令牌
let activeRoot = null;
let activeCtx = null;
let manifestCache = null;
let player = null; // { el, disposers, token, levelId, settled }

const MD_TYPES = new Set(['heading', 'paragraph', 'list', 'quote', 'table', 'hr']);

const STATUS_LABELS = {
  filled: { label: '已成交', icon: '✅', cls: 'is-filled' },
  done: { label: '已成交', icon: '✅', cls: 'is-filled' },
  pending: { label: '待成交', icon: '⏳', cls: 'is-pending' },
  rejected: { label: '被拒绝', icon: '🚫', cls: 'is-rejected' },
  cancelled: { label: '已撤单', icon: '✖️', cls: 'is-rejected' },
  info: { label: '已完成', icon: 'ℹ️', cls: 'is-pending' },
};

/* ------------------------------------------------------------------ */
/* 入口：render / unmount                                              */
/* ------------------------------------------------------------------ */

export async function render(root, ctx) {
  const myRun = ++runId;
  activeRoot = root;
  activeCtx = ctx;
  disposePlayer();
  root.innerHTML = '';
  const wrap = h('div', { class: 'learn-path' }, spinner('正在加载学习路径…'));
  root.appendChild(wrap);
  try {
    const manifest = await loadManifest();
    if (myRun !== runId || !root.isConnected) return;
    manifestCache = manifest;
    renderPath(root, manifest, ctx);
  } catch (e) {
    if (myRun !== runId || !root.isConnected) return;
    console.error('[learn] manifest 加载失败', e);
    root.innerHTML = '';
    root.appendChild(
      h(
        'div',
        { class: 'learn-path' },
        errorCard('学习路径加载失败', e?.message || '请检查网络后重试', () => render(root, ctx)),
      ),
    );
  }
}

export function unmount() {
  runId++;
  activeRoot = null;
  activeCtx = null;
  disposePlayer();
}

/* ------------------------------------------------------------------ */
/* 路径页                                                              */
/* ------------------------------------------------------------------ */

function renderPath(root, manifest, ctx) {
  root.innerHTML = '';
  const wrap = h('div', { class: 'learn-path' });
  root.appendChild(wrap);

  const review = readReview();
  const progress = review.progress && typeof review.progress === 'object' ? review.progress : {};
  const daily = review.daily && typeof review.daily === 'object' ? review.daily : {};
  const today = todayStr();
  const todayRec = daily[today] && typeof daily[today] === 'object' ? daily[today] : {};
  const minutes = Math.max(0, Number(todayRec.minutes) || 0);
  const settings = store.get('settings', { dailyGoalMin: 12 }) || {};
  const goal = clamp(Number(settings.dailyGoalMin) || 12, 1, 240);
  const pct = clamp(Math.round((minutes / goal) * 100), 0, 100);
  const goalDone = minutes >= goal;
  const streak = readStreakCount();

  const tracks = Array.isArray(manifest?.tracks) ? manifest.tracks : [];
  const levels = (Array.isArray(manifest?.levels) ? manifest.levels : [])
    .filter((l) => l && l.id)
    .slice()
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
  const isDone = (id) => Boolean(progress[id] && progress[id].completed);
  const doneCount = levels.filter((l) => isDone(l.id)).length;
  const nextLevel = levels.find((l) => !isDone(l.id)) || null;

  /* 顶部问候 + 今日目标 + 连胜 */
  const hour = new Date().getHours();
  const greet = hour < 5 ? '夜深了' : hour < 11 ? '早上好' : hour < 13 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
  const hero = h(
    'section',
    { class: 'learn-hero card card-brand' },
    h(
      'div',
      { class: 'learn-hero-top' },
      h(
        'div',
        { class: 'learn-hero-copy' },
        h('div', { class: 'learn-greet' }, `${greet} 👋`),
        h('div', { class: 'learn-hero-sub' }, `每天 ${goal} 分钟，把投资规则学明白`),
      ),
      h(
        'div',
        { class: `learn-streak${streak > 0 ? ' is-active' : ''}`, 'aria-label': `连续学习 ${streak} 天` },
        h('span', { class: 'learn-streak-fire' }, streak > 0 ? '🔥' : '🌱'),
        h('span', { class: 'learn-streak-num' }, String(streak)),
        h('span', { class: 'learn-streak-unit' }, '天连胜'),
      ),
    ),
    h(
      'div',
      { class: 'learn-goal' },
      h(
        'div',
        { class: 'learn-goal-row' },
        h('span', {}, goalDone ? '今日目标已达成 🎉' : '今日学习目标'),
        h('span', { class: 'num' }, `${fmtMinutes(minutes)} / ${goal} 分钟`),
      ),
      h('div', { class: `learn-goal-bar${goalDone ? ' is-done' : ''}` }, h('i', { style: `width:${pct}%` })),
    ),
    h(
      'button',
      {
        class: 'learn-sim-entry',
        type: 'button',
        onclick: () => {
          try {
            ctx.navigate('sim');
          } catch (e) {
            console.warn('[learn] 跳转模拟盘失败', e);
          }
        },
      },
      h('span', {}, '去模拟盘练手'),
      h('span', { class: 'learn-sim-arrow' }, '→'),
    ),
  );
  wrap.appendChild(hero);

  if (!levels.length) {
    wrap.appendChild(
      emptyState({ icon: '📚', title: '课程内容准备中', desc: '暂时没有可学习的关卡，请稍后再来。' }),
    );
    wrap.appendChild(h('div', { class: 'disclaimer' }, '课程内容仅供投资教育，不构成投资建议。'));
    return;
  }

  if (!nextLevel) {
    wrap.appendChild(h('div', { class: 'learn-all-done banner' }, '🎉 主线关卡已全部通关！去复盘巩固，或到模拟盘实战练手。'));
  }

  wrap.appendChild(
    h(
      'div',
      { class: 'section-title' },
      h('span', {}, '学习路径'),
      h('span', { class: 'more' }, `已通关 ${doneCount}/${levels.length}`),
    ),
  );

  const nodeFor = (level, index) => {
    const p = progress[level.id] || {};
    const completed = Boolean(p.completed);
    const stars = clamp(Math.round(Number(p.stars) || 0), 0, 3);
    const reco = Boolean(nextLevel && level.id === nextLevel.id);
    const seq = Number(level.order) || index + 1;
    return h(
      'button',
      {
        class: `learn-node${completed ? ' is-done' : ''}${reco ? ' is-reco' : ''}`,
        type: 'button',
        'aria-label': `${level.title || level.id}${completed ? '，已完成' : reco ? '，推荐下一关' : ''}`,
        onclick: () => openLevel(level.id),
      },
      h('span', { class: 'learn-node-rail' }, h('span', { class: 'learn-node-dot' }, completed ? '✓' : String(seq))),
      h(
        'span',
        { class: 'learn-node-card' },
        h(
          'span',
          { class: 'learn-node-head' },
          h('span', { class: 'learn-node-title' }, String(level.title || level.id)),
          reco ? h('span', { class: 'learn-node-reco-tag' }, '推荐') : null,
          completed ? starsNode(stars) : null,
        ),
        level.subtitle ? h('span', { class: 'learn-node-sub' }, String(level.subtitle)) : null,
        h(
          'span',
          { class: 'learn-node-meta' },
          h('span', { class: 'learn-node-min' }, `⏱ ${Number(level.minutes) || 0} 分钟`),
          completed ? h('span', { class: 'learn-node-done' }, stars >= 3 ? '满分通关' : '已完成') : null,
          reco ? h('span', { class: 'learn-node-go' }, '继续学习 →') : null,
        ),
      ),
    );
  };

  const groups = tracks.filter((t) => t && t.id);
  const groupedIds = new Set();
  const buildGroup = (track, groupLevels) => {
    if (!groupLevels.length) return;
    const tDone = groupLevels.filter((l) => isDone(l.id)).length;
    wrap.appendChild(
      h(
        'section',
        { class: 'learn-track card' },
        h(
          'div',
          { class: 'learn-track-head' },
          h('div', { class: 'learn-track-icon' }, String(track.icon || '📘')),
          h(
            'div',
            { class: 'grow' },
            h('div', { class: 'learn-track-title' }, String(track.title || '学习路径')),
            track.subtitle ? h('div', { class: 'learn-track-sub' }, String(track.subtitle)) : null,
          ),
          h('div', { class: 'learn-track-count num' }, `${tDone}/${groupLevels.length}`),
        ),
        h('div', { class: 'learn-nodes' }, groupLevels.map((l, i) => nodeFor(l, i))),
      ),
    );
  };

  for (const track of groups) {
    const groupLevels = levels.filter((l) => l.track === track.id);
    groupLevels.forEach((l) => groupedIds.add(l.id));
    buildGroup(track, groupLevels);
  }
  const rest = levels.filter((l) => !groupedIds.has(l.id));
  if (rest.length) buildGroup({ title: '其他课程', subtitle: '', icon: '📎' }, rest);

  wrap.appendChild(h('div', { class: 'disclaimer' }, '课程内容仅供投资教育，不构成投资建议。'));
}

/** 星级展示 */
function starsNode(stars) {
  const n = clamp(Math.round(Number(stars) || 0), 0, 3);
  return h(
    'span',
    { class: 'learn-stars', 'aria-label': `${n} 星` },
    [0, 1, 2].map((i) => h('span', { class: `learn-star${i < n ? ' is-on' : ''}` }, '★')),
  );
}

function fmtMinutes(n) {
  const v = Math.max(0, Number(n) || 0);
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

function readReview() {
  try {
    const r = getReviewState();
    return r && typeof r === 'object' ? r : {};
  } catch (e) {
    console.warn('[learn] getReviewState 失败', e);
    return {};
  }
}

function readStreakCount() {
  try {
    const info = getStreakInfo();
    if (typeof info === 'number') return Math.max(0, Math.round(info));
    if (typeof info === 'string' && /^\d+$/.test(info)) return Number(info);
    if (info && typeof info === 'object') {
      const raw = info.count ?? info.streak ?? info.days ?? info.current ?? info.value;
      return Math.max(0, Math.round(Number(raw) || 0));
    }
  } catch (e) {
    console.warn('[learn] getStreakInfo 失败', e);
  }
  return 0;
}

/* ------------------------------------------------------------------ */
/* 关卡播放器                                                          */
/* ------------------------------------------------------------------ */

function openLevel(levelId) {
  if (!activeCtx || !activeRoot) return;
  const meta = (manifestCache?.levels || []).find((l) => l && l.id === levelId) || { id: levelId };
  disposePlayer();
  const token = ++playerToken;
  const savedScroll = typeof window !== 'undefined' ? window.scrollY || 0 : 0;

  const titleEl = h('div', { class: 'level-topbar-title ellipsis' }, String(meta.title || levelId));
  const fill = h('i', { style: 'width:0%' });
  const bar = h('div', { class: 'level-topbar-bar', role: 'progressbar', 'aria-label': '本关互动进度' }, fill);
  const countEl = h('span', { class: 'level-topbar-count num' }, '0/0');
  const backBtn = h('button', { class: 'level-back icon-btn', type: 'button', 'aria-label': '返回学习路径' }, '←');
  const topbar = h('header', { class: 'level-topbar' }, backBtn, h('div', { class: 'level-topbar-main' }, titleEl, bar), countEl);
  const scrollEl = h('div', { class: 'level-scroll' });
  const el = h(
    'div',
    { class: 'level-player', role: 'dialog', 'aria-modal': 'true', 'aria-label': String(meta.title || '关卡') },
    topbar,
    scrollEl,
  );

  const playerState = { el, disposers: [], token, levelId, settled: false };
  player = playerState;
  const isAlive = () => player === playerState && playerToken === token && el.isConnected;

  const close = () => {
    if (!isAlive()) return;
    disposePlayer();
    if (activeRoot && manifestCache && activeCtx) {
      renderPath(activeRoot, manifestCache, activeCtx);
      try {
        if (typeof window !== 'undefined' && savedScroll > 0) window.scrollTo(0, savedScroll);
      } catch {
        /* ignore */
      }
    }
  };

  const finish = () => {
    if (activeCtx) activeCtx.rerender();
    else close();
  };

  backBtn.addEventListener('click', () => {
    if (playerState.settled) finish();
    else close();
  });

  if (typeof document !== 'undefined') {
    document.body.appendChild(el);
    document.body.classList.add('learn-player-open');
  }
  scrollEl.appendChild(spinner('正在加载本关内容…'));

  (async () => {
    let parsed;
    try {
      parsed = await loadLevel(levelId);
    } catch (e) {
      if (!isAlive()) return;
      console.error('[learn] 关卡加载失败', e);
      scrollEl.innerHTML = '';
      scrollEl.appendChild(
        h('div', { class: 'level-state-pad' }, errorCard('关卡加载失败', e?.message || '请检查网络后重试', () => openLevel(levelId))),
      );
      return;
    }
    if (!isAlive()) return;
    try {
      mountLevel({ parsed, meta, isAlive, scrollEl, fill, countEl, finish, titleEl, playerState });
    } catch (e) {
      if (!isAlive()) return;
      console.error('[learn] 关卡渲染失败', e);
      scrollEl.innerHTML = '';
      scrollEl.appendChild(
        h('div', { class: 'level-state-pad' }, errorCard('关卡渲染失败', e?.message || '内容格式可能有误', () => openLevel(levelId))),
      );
    }
  })();
}

function disposePlayer() {
  playerToken++;
  if (player) {
    for (const fn of player.disposers) {
      try {
        fn();
      } catch {
        /* ignore */
      }
    }
    if (player.el && player.el.parentNode) player.el.parentNode.removeChild(player.el);
    player = null;
  }
  if (typeof document !== 'undefined') document.body.classList.remove('learn-player-open');
}

function mountLevel({ parsed, meta, isAlive, scrollEl, fill, countEl, finish, titleEl, playerState }) {
  const levelId = playerState.levelId;
  // 兼容 loader 返回 { parsed: { frontmatter, blocks }, ... } 的形态
  const levelData = parsed?.parsed && typeof parsed.parsed === 'object' ? parsed.parsed : parsed;
  const blocks = Array.isArray(levelData?.blocks) ? levelData.blocks : [];
  const fm = levelData?.frontmatter && typeof levelData.frontmatter === 'object' ? levelData.frontmatter : {};
  const nestedMeta =
    parsed?.meta && typeof parsed.meta === 'object'
      ? parsed.meta
      : parsed?.level && typeof parsed.level === 'object'
        ? parsed.level
        : {};
  const title = pickText(parsed?.title, levelData?.title, meta.title, nestedMeta.title, fm.title, levelId);
  const subtitle = pickText(parsed?.subtitle, levelData?.subtitle, meta.subtitle, nestedMeta.subtitle, fm.subtitle);
  const minutes =
    Number(pickText(parsed?.minutes, levelData?.minutes, meta.minutes, nestedMeta.minutes, fm.minutes, '0')) || 0;
  const order = Number(pickText(parsed?.order, levelData?.order, meta.order, nestedMeta.order, fm.order, '0')) || 0;
  const trackId = pickText(parsed?.track, levelData?.track, meta.track, nestedMeta.track, fm.track);
  const track = (manifestCache?.tracks || []).find((t) => t && t.id === trackId) || null;
  titleEl.textContent = title;

  /* 复盘记录 -> 已完成的互动块 / 上次作答 */
  const review = readReview();
  const decisions = Array.isArray(review.decisions) ? review.decisions : [];
  const prior = new Map();
  const completed = new Set();
  for (const d of decisions) {
    if (!d || d.levelId !== levelId) continue;
    const bid = d.blockId != null ? String(d.blockId) : '';
    if (!bid) continue;
    prior.set(bid, d);
    completed.add(bid);
  }

  const interactive = [];
  blocks.forEach((b, i) => {
    const type = String(b?.type || '').toLowerCase();
    if (type === 'quiz' || type === 'decision' || type === 'trade') {
      interactive.push({ block: b, idx: i, blockId: blockIdOf(b, i) });
    }
  });

  const account = { state: null };
  const getAccount = () => {
    if (!account.state) account.state = createAccountState();
    return account;
  };
  const env = {
    levelId,
    prior,
    completed,
    recorded: new Set(completed),
    interactive,
    isAlive,
    getAccount,
    addDisposer(fn) {
      if (isAlive()) playerState.disposers.push(fn);
    },
    markCompleted(blockId) {
      completed.add(blockId);
      updateProgress();
    },
  };

  /* 页面骨架 */
  const eyebrowParts = [];
  if (track?.title) eyebrowParts.push(String(track.title));
  if (order > 0) eyebrowParts.push(`第 ${order} 关`);
  const header = h(
    'div',
    { class: 'level-header' },
    eyebrowParts.length ? h('div', { class: 'level-eyebrow' }, eyebrowParts.join(' · ')) : null,
    h('h1', { class: 'level-title' }, title),
    subtitle ? h('div', { class: 'level-sub' }, subtitle) : null,
    h(
      'div',
      { class: 'level-meta' },
      minutes ? h('span', {}, `⏱ 约 ${minutes} 分钟`) : null,
      h('span', {}, `${interactive.length} 个互动练习`),
    ),
  );
  const contentEl = h('article', { class: 'level-content' });
  const footerEl = h('div', { class: 'level-footer' });
  scrollEl.innerHTML = '';
  scrollEl.appendChild(header);
  scrollEl.appendChild(contentEl);
  scrollEl.appendChild(footerEl);

  function updateProgress() {
    const total = interactive.length;
    const done = interactive.filter((it) => completed.has(it.blockId)).length;
    const pct = total ? Math.round((done / total) * 100) : 100;
    fill.style.width = `${pct}%`;
    const barEl = fill.parentElement;
    if (barEl) barEl.setAttribute('aria-valuenow', String(pct));
    countEl.textContent = `${done}/${total}`;
    refreshFooter();
  }

  function refreshFooter() {
    const total = interactive.length;
    const done = interactive.filter((it) => completed.has(it.blockId)).length;
    footerEl.innerHTML = '';
    if (total === 0 || done >= total) {
      footerEl.appendChild(
        h(
          'button',
          { class: 'btn btn-primary btn-lg btn-block level-complete-btn', type: 'button', onclick: onComplete },
          total > 0 ? '🎉 完成本关' : '完成本关',
        ),
      );
      footerEl.appendChild(
        h('div', { class: 'level-footer-hint' }, total > 0 ? '全部互动练习已完成，点击结算本关' : '本关没有互动练习，点击完成'),
      );
    } else {
      footerEl.appendChild(
        h(
          'div',
          { class: 'level-footer-lock' },
          h('div', { class: 'level-footer-lock-text' }, `完成全部互动练习后即可通关（还差 ${total - done} 步）`),
          h(
            'div',
            { class: 'progress gold level-footer-bar' },
            h('i', { style: `width:${Math.round((done / total) * 100)}%` }),
          ),
        ),
      );
    }
  }

  function onComplete() {
    let res;
    try {
      res = completeLevel(levelId, { totalSteps: interactive.length });
    } catch (e) {
      console.error('[learn] completeLevel 失败', e);
      toast('结算失败，请稍后重试', 'error');
      return;
    }
    playerState.settled = true;
    const after = readReview();
    const prog = after.progress && after.progress[levelId] ? after.progress[levelId] : {};
    let correct = Math.max(0, Number(prog.correct) || 0);
    let wrong = Math.max(0, Number(prog.wrong) || 0);
    if (correct + wrong === 0) {
      const ds = (Array.isArray(after.decisions) ? after.decisions : []).filter((d) => d && d.levelId === levelId);
      correct = ds.filter((d) => d.correct === true).length;
      wrong = ds.filter((d) => d.correct === false).length;
    }
    const acc = correct + wrong > 0 ? Math.round((correct / (correct + wrong)) * 100) : null;
    const stars = clamp(Math.round(Number(res?.stars) || Number(prog.stars) || 1), 1, 3);
    const newAch = Array.isArray(res?.newAchievements) ? res.newAchievements : [];
    showSettlement({ stars, acc, correct, wrong, newAch, levelTitle: title, scrollEl, fill, countEl, finish });
  }

  /* 内容块 */
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i] || {};
    const type = String(block.type || '').toLowerCase();
    try {
      if (MD_TYPES.has(type)) {
        const html = blockHtml(block);
        if (html) contentEl.appendChild(h('div', { class: `level-block level-md level-md-${type}`, html }));
      } else if (type === 'callout') {
        contentEl.appendChild(renderCallout(block));
      } else if (type === 'quiz') {
        contentEl.appendChild(createQuiz(block, i, env));
      } else if (type === 'decision') {
        contentEl.appendChild(createDecision(block, i, env));
      } else if (type === 'trade') {
        contentEl.appendChild(createTrade(block, i, env));
      }
    } catch (e) {
      console.error('[learn] 内容块渲染失败', type, e);
      const bid = blockIdOf(block, i);
      contentEl.appendChild(
        errorCard('这段内容加载有误', e?.message || '格式错误', () => {
          env.completed.add(bid);
          updateProgress();
        }, '跳过此步'),
      );
    }
  }

  updateProgress();
}

/* ------------------------------------------------------------------ */
/* 结算                                                                */
/* ------------------------------------------------------------------ */

function showSettlement({ stars, acc, correct, wrong, newAch, levelTitle, scrollEl, fill, countEl, finish }) {
  fill.style.width = '100%';
  countEl.textContent = '✓';
  scrollEl.innerHTML = '';
  scrollEl.scrollTop = 0;
  const starsRow = h(
    'div',
    { class: 'level-settle-stars', role: 'img', 'aria-label': `获得 ${stars} 颗星` },
    [0, 1, 2].map((i) =>
      h(
        'span',
        { class: `level-settle-star${i < stars ? ' is-on' : ''}`, style: `animation-delay:${(0.08 + i * 0.12).toFixed(2)}s` },
        '★',
      ),
    ),
  );
  const panel = h(
    'div',
    { class: 'level-settle' },
    h('div', { class: 'level-settle-badge' }, '🎉'),
    h('div', { class: 'level-settle-title' }, '本关完成！'),
    levelTitle ? h('div', { class: 'level-settle-sub' }, levelTitle) : null,
    starsRow,
    h(
      'div',
      { class: 'level-settle-stats card' },
      statItem('正确率', acc == null ? '—' : `${acc}%`),
      statItem('答对', `${correct} 题`),
      statItem('答错', `${wrong} 题`),
    ),
    newAch.length
      ? h(
          'div',
          { class: 'level-settle-ach' },
          h('div', { class: 'level-settle-ach-title' }, '🏅 新成就'),
          newAch.map(achItem).filter(Boolean),
        )
      : null,
    h(
      'div',
      { class: 'level-settle-actions' },
      h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'button', onclick: finish }, '返回学习路径'),
      activeCtx
        ? h(
            'button',
            { class: 'btn btn-ghost btn-block mt-8', type: 'button', onclick: () => activeCtx.navigate('sim') },
            '去模拟盘练手',
          )
        : null,
    ),
    h('div', { class: 'disclaimer' }, '学习内容仅供投资教育，不构成投资建议。'),
  );
  scrollEl.appendChild(panel);
}

function statItem(label, value) {
  return h(
    'div',
    { class: 'level-settle-stat' },
    h('div', { class: 'level-settle-stat-v num' }, value),
    h('div', { class: 'level-settle-stat-l' }, label),
  );
}

function achItem(a) {
  if (a == null) return null;
  if (typeof a === 'string') {
    return h(
      'div',
      { class: 'level-ach-item' },
      h('span', { class: 'level-ach-icon' }, '🏆'),
      h('div', { class: 'level-ach-main' }, h('div', { class: 'level-ach-title' }, `解锁徽章：${a}`)),
    );
  }
  const title = pickText(a.title, a.name, a.label, a.id, '新成就');
  return h(
    'div',
    { class: 'level-ach-item' },
    h('span', { class: 'level-ach-icon' }, String(a.icon || '🏆')),
    h(
      'div',
      { class: 'level-ach-main' },
      h('div', { class: 'level-ach-title' }, `解锁徽章：${title}`),
      a.desc ? h('div', { class: 'level-ach-desc small' }, String(a.desc)) : null,
    ),
  );
}

/* ------------------------------------------------------------------ */
/* 测验                                                                */
/* ------------------------------------------------------------------ */

function createQuiz(block, idx, env) {
  const data = block?.data && typeof block.data === 'object' ? block.data : {};
  const blockId = blockIdOf(block, idx);
  const options = Array.isArray(data.options) ? data.options.map((o) => String(o)) : [];
  const answerArr = Array.isArray(data.answer) ? data.answer : [data.answer];
  const correctSet = new Set(answerArr.map((v) => Number(v)).filter((n) => Number.isInteger(n)));
  const multiple = Boolean(data.multiple) || Array.isArray(data.answer);
  const points = pointsOf(data);
  const prior = env.prior.get(blockId) || null;
  const priorSel = prior ? priorSelectedSet(prior.userAnswer, options) : new Set();

  if (!options.length || !correctSet.size) {
    return errorCard('测验数据有误', '缺少选项或答案，这道题暂时无法作答。');
  }

  const card = h('section', { class: 'level-block level-quiz card', dataset: { blockId } });
  card.appendChild(
    h(
      'div',
      { class: 'level-quiz-head' },
      h('span', { class: 'tag tag-brand level-kind-tag' }, '随堂测验'),
      multiple ? h('span', { class: 'level-kind-hint' }, '多选题 · 选出所有正确选项') : null,
    ),
  );
  if (data.title) card.appendChild(h('div', { class: 'level-quiz-title' }, String(data.title)));
  card.appendChild(h('div', { class: 'level-quiz-q' }, String(data.question || '')));
  const optsWrap = h('div', { class: 'level-options', role: multiple ? 'group' : 'radiogroup', 'aria-label': '选项' });
  const foot = h('div', { class: 'level-quiz-foot' });
  const feedback = h('div', { class: 'level-feedback-slot' });
  card.appendChild(optsWrap);
  card.appendChild(foot);
  card.appendChild(feedback);

  let mode = prior ? 'prior' : 'answer';
  let selected = new Set();
  let lastCorrect = false;

  function paint() {
    optsWrap.innerHTML = '';
    const locked = mode !== 'answer';
    const shown = mode === 'prior' ? priorSel : selected;
    options.forEach((text, i) => {
      const isCorrect = correctSet.has(i);
      const isPicked = shown.has(i);
      const cls = ['level-option'];
      if (!locked && isPicked) cls.push('is-selected');
      if (locked && isCorrect) cls.push('is-correct');
      if (locked && isPicked && !isCorrect) cls.push('is-wrong');
      const badge = locked ? (isCorrect ? '✓' : isPicked ? '✕' : letter(i)) : letter(i);
      optsWrap.appendChild(
        h(
          'button',
          {
            class: cls.join(' '),
            type: 'button',
            disabled: locked,
            'aria-pressed': String(isPicked),
            'data-index': String(i),
            onclick: locked ? null : () => toggle(i),
          },
          h('span', { class: 'level-option-letter' }, badge),
          h('span', { class: 'level-option-text' }, text),
        ),
      );
    });

    foot.innerHTML = '';
    feedback.innerHTML = '';
    if (mode === 'answer') {
      foot.appendChild(
        h(
          'button',
          { class: 'btn btn-primary btn-block level-submit', type: 'button', disabled: selected.size === 0, onclick: submit },
          '提交答案',
        ),
      );
    } else {
      if (mode === 'prior') {
        const ok = prior && prior.correct === true;
        feedback.appendChild(
          feedbackNode(ok, prior?.explain || data.explain, points, `上次回答${ok ? '正确' : '有误'}`),
        );
      } else {
        feedback.appendChild(feedbackNode(lastCorrect, data.explain, points, lastCorrect ? '回答正确' : '回答错误'));
      }
      foot.appendChild(h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: redo }, '再练一次'));
    }
  }

  function toggle(i) {
    if (multiple) {
      if (selected.has(i)) selected.delete(i);
      else selected.add(i);
    } else {
      selected = new Set([i]);
    }
    paint();
  }

  function submit() {
    if (!selected.size) return;
    const picked = [...selected].sort((a, b) => a - b);
    const correct = multiple
      ? picked.length === correctSet.size && picked.every((i) => correctSet.has(i))
      : picked.length === 1 && correctSet.has(picked[0]);
    lastCorrect = correct;
    mode = 'feedback';
    const userAnswer = picked.map((i) => options[i]).join('、');
    if (!env.recorded.has(blockId)) {
      try {
        recordQuiz({
          levelId: env.levelId,
          blockId,
          title: data.title ? String(data.title) : '随堂测验',
          prompt: String(data.question || ''),
          userAnswer,
          correct,
          explain: String(data.explain || ''),
          points,
        });
        env.recorded.add(blockId);
        env.markCompleted(blockId);
      } catch (e) {
        console.error('[learn] recordQuiz 失败', e);
        toast('记录答题结果失败，请稍后重试', 'error');
      }
    }
    paint();
  }

  function redo() {
    mode = 'answer';
    selected = new Set();
    paint();
  }

  paint();
  return card;
}

/* ------------------------------------------------------------------ */
/* 决策                                                                */
/* ------------------------------------------------------------------ */

function createDecision(block, idx, env) {
  const data = block?.data && typeof block.data === 'object' ? block.data : {};
  const blockId = blockIdOf(block, idx);
  const options = Array.isArray(data.options) ? data.options.map((o) => String(o)) : [];
  const best = Number(data.best);
  const points = pointsOf(data);
  const prior = env.prior.get(blockId) || null;

  if (!options.length || !Number.isInteger(best) || best < 0 || best >= options.length) {
    return errorCard('决策数据有误', '缺少选项或最佳答案，这个情景暂时无法作答。');
  }

  const priorIdx = prior ? priorPickedIndex(prior, options, best) : -1;
  const card = h('section', { class: 'level-block level-decision card', dataset: { blockId } });
  card.appendChild(
    h(
      'div',
      { class: 'level-quiz-head' },
      h('span', { class: 'tag tag-gold level-kind-tag' }, '情景决策'),
    ),
  );
  if (data.title) card.appendChild(h('div', { class: 'level-decision-title' }, String(data.title)));
  if (data.prompt) card.appendChild(h('div', { class: 'level-prompt' }, String(data.prompt)));
  const optsWrap = h('div', { class: 'level-options', role: 'radiogroup', 'aria-label': '决策选项' });
  const foot = h('div', { class: 'level-quiz-foot' });
  const feedback = h('div', { class: 'level-feedback-slot' });
  card.appendChild(optsWrap);
  card.appendChild(foot);
  card.appendChild(feedback);

  let mode = prior ? 'prior' : 'answer';
  let picked = prior ? priorIdx : -1;

  function paint() {
    optsWrap.innerHTML = '';
    const locked = mode !== 'answer';
    options.forEach((text, i) => {
      const isBest = i === best;
      const isPicked = i === picked;
      const cls = ['level-option'];
      if (!locked && isPicked) cls.push('is-selected');
      if (locked && isBest) cls.push('is-correct');
      if (locked && isPicked && !isBest) cls.push('is-wrong');
      const badge = locked ? (isBest ? '✓' : isPicked ? '✕' : letter(i)) : letter(i);
      optsWrap.appendChild(
        h(
          'button',
          {
            class: cls.join(' '),
            type: 'button',
            disabled: locked,
            'aria-pressed': String(isPicked),
            'data-index': String(i),
            onclick: locked ? null : () => choose(i),
          },
          h('span', { class: 'level-option-letter' }, badge),
          h('span', { class: 'level-option-text' }, text),
        ),
      );
    });
    foot.innerHTML = '';
    feedback.innerHTML = '';
    if (mode === 'answer') {
      foot.appendChild(h('div', { class: 'level-quiz-tip tiny muted' }, '点击你认为最合适的选项'));
    } else {
      const ok = picked === best;
      if (mode === 'prior') {
        const wasOk = prior && prior.correct === true;
        feedback.appendChild(
          feedbackNode(wasOk, prior?.explain || data.explain, points, wasOk ? '上次决策正确' : '上次决策有误'),
        );
      } else {
        feedback.appendChild(
          feedbackNode(
            ok,
            data.explain,
            points,
            ok ? '好决策！' : `再想想：最佳选择是「${options[best]}」`,
          ),
        );
      }
      foot.appendChild(h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: redo }, '再练一次'));
    }
  }

  function choose(i) {
    picked = i;
    mode = 'feedback';
    const correct = i === best;
    if (!env.recorded.has(blockId)) {
      try {
        recordDecision({
          levelId: env.levelId,
          blockId,
          title: data.title ? String(data.title) : '情景决策',
          prompt: String(data.prompt || ''),
          userAnswer: options[i],
          correct,
          outcome: 'info',
          explain: String(data.explain || ''),
          points,
        });
        env.recorded.add(blockId);
        env.markCompleted(blockId);
      } catch (e) {
        console.error('[learn] recordDecision 失败', e);
        toast('记录决策结果失败，请稍后重试', 'error');
      }
    }
    paint();
  }

  function redo() {
    mode = 'answer';
    picked = -1;
    paint();
  }

  paint();
  return card;
}

/* ------------------------------------------------------------------ */
/* 交易                                                                */
/* ------------------------------------------------------------------ */

function createTrade(block, idx, env) {
  const data = block?.data && typeof block.data === 'object' ? block.data : {};
  const blockId = blockIdOf(block, idx);
  const kind = String(data.kind || (data.fund ? 'fund' : 'order')).toLowerCase();

  const section = h('section', { class: 'level-block level-trade card', dataset: { blockId } });
  section.appendChild(
    h(
      'div',
      { class: 'level-trade-head' },
      h('span', { class: 'tag tag-blue level-kind-tag' }, kind === 'fund' ? '基金申购' : '模拟交易'),
      data.title ? h('span', { class: 'level-trade-title' }, String(data.title)) : null,
    ),
  );
  if (data.prompt) section.appendChild(h('div', { class: 'level-prompt' }, String(data.prompt)));
  const prior = env.prior.get(blockId);
  if (prior) section.appendChild(priorNote(prior));
  section.appendChild(kind === 'fund' ? buildFundTrade(data, blockId, env) : buildOrderTrade(data, blockId, env));
  return section;
}

function priorNote(prior) {
  const key = normalizeOutcome(prior.outcome);
  const sm = statusMeta(key);
  const verdict =
    prior.correct === true ? '符合预期' : prior.correct === false ? '与预期不同' : '已练习';
  return h(
    'div',
    { class: `level-prior-note ${sm.cls}` },
    h('span', { class: 'level-prior-icon' }, sm.icon),
    h('span', {}, `上次练习：${sm.label} · ${verdict}`),
  );
}

function buildOrderTrade(data, blockId, env) {
  const refAsset = data.asset && typeof data.asset === 'object' ? data.asset : {};
  const wrap = h('div', { class: 'level-trade-body' });
  const chartBox = h('div', { class: 'level-chart-box' }, spinner('正在加载历史行情…'));
  wrap.appendChild(chartBox);

  const errEl = h('div', { class: 'level-ticket-err error-text', style: 'display:none' });
  const sideSel = h(
    'select',
    { class: 'select level-ticket-select', 'aria-label': '买卖方向' },
    h('option', { value: 'buy' }, '买入'),
    h('option', { value: 'sell' }, '卖出'),
  );
  sideSel.value = data.side === 'sell' ? 'sell' : 'buy';
  const typeSel = h(
    'select',
    { class: 'select level-ticket-select', 'aria-label': '委托方式' },
    h('option', { value: 'market' }, '市价委托'),
    h('option', { value: 'limit' }, '限价委托'),
  );
  typeSel.value = data.orderType === 'limit' ? 'limit' : 'market';
  const qtyInput = h('input', {
    class: 'input level-ticket-input num',
    type: 'number',
    inputmode: 'decimal',
    min: '1',
    step: '1',
    value: String(data.qty ?? 100),
    'aria-label': '数量',
  });
  const limitInput = h('input', {
    class: 'input level-ticket-input num',
    type: 'number',
    inputmode: 'decimal',
    min: '0',
    step: '0.01',
    value: data.limitPrice != null ? String(data.limitPrice) : '',
    placeholder: '委托价',
    'aria-label': '委托价',
  });
  const limitField = ticketField('委托价', limitInput);
  const syncLimit = () => {
    limitField.style.display = typeSel.value === 'limit' ? '' : 'none';
  };
  typeSel.addEventListener('change', syncLimit);
  syncLimit();

  const submitBtn = h(
    'button',
    { class: 'btn btn-primary btn-block level-submit', type: 'button', disabled: true },
    '提交模拟下单',
  );
  const resultSlot = h('div', { class: 'level-result-slot' });
  const ticket = h(
    'div',
    { class: 'level-ticket' },
    h(
      'div',
      { class: 'level-ticket-title' },
      h('span', {}, '模拟下单'),
      h('span', { class: 'muted small ellipsis' }, `${refAsset.name || ''} ${refAsset.code || ''}`.trim()),
    ),
    h(
      'div',
      { class: 'level-ticket-grid' },
      ticketField('方向', sideSel),
      ticketField('委托方式', typeSel),
      ticketField('数量', qtyInput),
      limitField,
    ),
    errEl,
    submitBtn,
  );
  wrap.appendChild(ticket);
  wrap.appendChild(resultSlot);

  let market = null;
  let loading = false;
  const showErr = (msg) => {
    errEl.textContent = String(msg);
    errEl.style.display = '';
  };

  function drawChart() {
    if (!market || !env.isAlive()) return;
    chartBox.innerHTML = '';
    const canvasWrap = h('div', { class: 'level-chart-wrap' });
    const canvas = h('canvas', {
      class: 'level-chart-canvas',
      role: 'img',
      'aria-label': `${market.asset.name || ''} 日 K 线图`,
    });
    if (String(market.asset.market || '').toUpperCase() === 'US') canvas.dataset.market = 'US';
    canvasWrap.appendChild(canvas);
    chartBox.appendChild(canvasWrap);
    chartBox.appendChild(
      h(
        'div',
        { class: 'level-chart-cap' },
        h('span', { class: 'ellipsis' }, `${market.asset.name || ''} ${market.asset.code || ''}`.trim()),
        h('span', { class: 'muted' }, `${data.date} · 日K`),
      ),
    );
    chartBox.appendChild(
      h(
        'div',
        { class: 'level-quote-line' },
        h('span', {}, `当日价 ${fmtPrice(market.price)}`),
        h('span', {}, `昨收 ${fmtPrice(market.prevClose)}`),
        h('span', { class: 'gold' }, '历史模拟行情'),
      ),
    );
    try {
      renderCandleChart(canvas, market.bars, { height: 188, highlightDate: data.date });
    } catch (e) {
      console.warn('[learn] K 线渲染失败', e);
    }
  }

  async function loadMarket() {
    if (loading) return;
    loading = true;
    submitBtn.disabled = true;
    chartBox.innerHTML = '';
    chartBox.appendChild(spinner('正在加载历史行情…'));
    try {
      if (!data.dataset) throw new Error('缺少历史数据集');
      const dataset = await loadReplayDataset(data.dataset);
      if (!env.isAlive()) return;
      const hit = findReplayAsset(dataset, refAsset);
      if (!hit || !hit.key) throw new Error('数据集中没有该标的');
      const key = hit.key;
      const asset = { ...refAsset, ...hit };
      const quote = getReplayQuote(dataset, key, data.date);
      if (!quote) throw new Error('所选日期的行情不存在（可能为非交易日）');
      const price = Number(quote.price ?? quote.close);
      const prevRaw = Number(quote.prevClose ?? quote.pc);
      if (!Number.isFinite(price) || price <= 0) throw new Error('所选日期行情价格无效');
      const prevClose = Number.isFinite(prevRaw) && prevRaw > 0 ? prevRaw : price;
      const bars = getReplayBars(dataset, key, data.date);
      market = { dataset, assetKey: key, asset, quote, price, prevClose, bars: Array.isArray(bars) ? bars : [] };
      drawChart();
      submitBtn.disabled = false;
    } catch (e) {
      if (!env.isAlive()) return;
      console.error('[learn] 行情加载失败', e);
      market = null;
      chartBox.innerHTML = '';
      chartBox.appendChild(errorCard('行情加载失败', e?.message || '请检查网络后重试', loadMarket));
    } finally {
      loading = false;
    }
  }
  loadMarket();

  const onResize = debounce(() => {
    if (env.isAlive() && market) drawChart();
  }, 180);
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', onResize);
    env.addDisposer(() => window.removeEventListener('resize', onResize));
  }

  submitBtn.addEventListener('click', () => {
    errEl.style.display = 'none';
    if (!market) {
      showErr('行情尚未就绪，请稍候');
      return;
    }
    const side = sideSel.value === 'sell' ? 'sell' : 'buy';
    const orderType = typeSel.value === 'limit' ? 'limit' : 'market';
    const qty = Number(qtyInput.value);
    const limitPrice = orderType === 'limit' ? Number(limitInput.value) : undefined;
    if (!Number.isFinite(qty) || qty <= 0) {
      showErr('请输入大于 0 的数量');
      return;
    }
    if (orderType === 'limit' && !(Number.isFinite(limitPrice) && limitPrice > 0)) {
      showErr('请输入有效的委托价');
      return;
    }
    let account;
    try {
      account = env.getAccount();
    } catch (e) {
      console.error('[learn] 临时账户初始化失败', e);
      showErr('模拟账户初始化失败：' + (e?.message || '未知错误'));
      return;
    }
    const asset = market.asset;
    const input = {
      market: String(asset.market || '').toUpperCase(),
      secid: asset.secid,
      code: asset.code,
      name: asset.name,
      type: asset.type || 'stock',
      board: asset.board,
      t0: asset.t0,
      side,
      orderType,
      qty,
    };
    if (orderType === 'limit') input.limitPrice = limitPrice;
    const engineCtx = {
      date: data.date,
      time: '10:00',
      inSession: true,
      quote: { price: market.price, prevClose: market.prevClose },
    };
    let out;
    try {
      out = placeOrder(account.state, input, engineCtx);
    } catch (e) {
      console.error('[learn] placeOrder 失败', e);
      showErr('模拟下单失败：' + (e?.message || '未知错误'));
      return;
    }
    if (out && out.state) account.state = out.state;
    const result = out && out.result ? out.result : {};
    const order = result.order && typeof result.order === 'object' ? result.order : {};
    const rawStatus = String(order.status || result.status || 'rejected');
    const outcome = normalizeOutcome(rawStatus);
    const correct = data.expect === 'any' || rawStatus === data.expect;
    const unit = asset.type === 'etf' ? '份' : '股';
    const summary = `${side === 'buy' ? '买入' : '卖出'} ${asset.name || asset.code || ''} ${fmtShares(qty)} ${unit} · ${
      orderType === 'limit' ? `限价 ${fmtNum(limitPrice, 2)}` : '市价'
    } · ${data.date}`;
    resultSlot.innerHTML = '';
    resultSlot.appendChild(renderOrderResult(result, { rawStatus, correct, expect: data.expect, asset, data }));
    recordTradeOnce(env, blockId, {
      levelId: env.levelId,
      blockId,
      title: data.title ? String(data.title) : '模拟交易',
      prompt: String(data.prompt || ''),
      summary,
      correct,
      outcome,
      explain: String(data.explain || ''),
      points: pointsOf(data),
    });
  });

  return wrap;
}

function buildFundTrade(data, blockId, env) {
  const fund = data.fund && typeof data.fund === 'object' ? data.fund : {};
  const wrap = h('div', { class: 'level-trade-body' });
  const infoBox = h('div', { class: 'level-fund-info' }, spinner('正在获取基金净值…'));
  wrap.appendChild(infoBox);

  const amountInput = h('input', {
    class: 'input level-ticket-input num',
    type: 'number',
    inputmode: 'decimal',
    min: '1',
    step: '100',
    value: String(data.amount ?? 1000),
    'aria-label': '申购金额',
  });
  const errEl = h('div', { class: 'level-ticket-err error-text', style: 'display:none' });
  const submitBtn = h(
    'button',
    { class: 'btn btn-primary btn-block level-submit', type: 'button', disabled: true },
    '提交模拟申购',
  );
  const resultSlot = h('div', { class: 'level-result-slot' });
  const ticket = h(
    'div',
    { class: 'level-ticket' },
    h(
      'div',
      { class: 'level-ticket-title' },
      h('span', {}, '模拟申购'),
      h(
        'span',
        { class: 'muted small ellipsis' },
        `${fund.name || ''} ${fund.code || ''} ${fund.shareClass ? `${fund.shareClass}类` : ''}`.trim(),
      ),
    ),
    h(
      'div',
      { class: 'level-ticket-grid' },
      h(
        'div',
        { class: 'level-ticket-field level-ticket-field-wide' },
        h('span', { class: 'level-ticket-label' }, '申购金额（元）'),
        amountInput,
      ),
    ),
    errEl,
    submitBtn,
  );
  wrap.appendChild(ticket);
  wrap.appendChild(resultSlot);

  let profile = null;
  let loading = false;
  const showErr = (msg) => {
    errEl.textContent = String(msg);
    errEl.style.display = '';
  };

  async function loadProfile() {
    if (loading) return;
    loading = true;
    submitBtn.disabled = true;
    infoBox.innerHTML = '';
    infoBox.appendChild(spinner('正在获取基金净值…'));
    try {
      if (!fund.code) throw new Error('缺少基金代码');
      const p = await getFundProfile(String(fund.code));
      if (!env.isAlive()) return;
      const nav = Number(p?.nav);
      if (!Number.isFinite(nav) || nav <= 0) throw new Error('基金净值暂不可用');
      profile = p;
      infoBox.innerHTML = '';
      infoBox.appendChild(
        h(
          'div',
          { class: 'level-fund-row' },
          h('span', { class: 'level-fund-name' }, String(fund.name || p.name || '')),
          h('span', { class: 'tag tag-gold' }, `${fund.shareClass || 'A'} 类`),
        ),
      );
      infoBox.appendChild(
        h(
          'div',
          { class: 'level-fund-row level-fund-sub small muted' },
          h('span', {}, `代码 ${fund.code}`),
          h('span', { class: 'num' }, `最新净值 ${fmtNum(nav, 4)}`),
          p.navDate ? h('span', {}, `净值日期 ${p.navDate}`) : null,
        ),
      );
      submitBtn.disabled = false;
    } catch (e) {
      if (!env.isAlive()) return;
      console.error('[learn] 基金资料加载失败', e);
      profile = null;
      infoBox.innerHTML = '';
      infoBox.appendChild(errorCard('基金数据加载失败', e?.message || '请稍后重试', loadProfile));
    } finally {
      loading = false;
    }
  }
  loadProfile();

  submitBtn.addEventListener('click', () => {
    errEl.style.display = 'none';
    if (!profile) {
      showErr('基金净值尚未加载完成');
      return;
    }
    const amount = Number(amountInput.value);
    if (!Number.isFinite(amount) || amount <= 0) {
      showErr('请输入大于 0 的申购金额');
      return;
    }
    let account;
    try {
      account = env.getAccount();
    } catch (e) {
      console.error('[learn] 临时账户初始化失败', e);
      showErr('模拟账户初始化失败：' + (e?.message || '未知错误'));
      return;
    }
    const nav = Number(profile.nav);
    const input = {
      code: String(fund.code),
      name: String(fund.name || profile.name || ''),
      shareClass: fund.shareClass || 'A',
      amount,
    };
    const engineCtx = {
      today: todayStr(),
      time: nowTimeStr(),
      nav,
      navDate: profile.navDate || todayStr(),
    };
    let out;
    try {
      out = subscribeFund(account.state, input, engineCtx);
    } catch (e) {
      console.error('[learn] subscribeFund 失败', e);
      showErr('模拟申购失败：' + (e?.message || '未知错误'));
      return;
    }
    if (out && out.state) account.state = out.state;
    const result = out && out.result ? out.result : {};
    const order = result.order && typeof result.order === 'object' ? result.order : {};
    const rawStatus = String(order.status || (result.ok ? 'pending' : 'rejected'));
    const outcome = normalizeOutcome(rawStatus);
    const correct = data.expect === 'any' || rawStatus === data.expect;
    const navDate = String(order.navDate || profile.navDate || '');
    const summary = `申购 ${fund.name || profile.name || fund.code || ''} ${fmtMoney(amount, { currency: 'CNY' })} · 净值 ${fmtNum(
      nav,
      4,
    )}${navDate ? `（${navDate}）` : ''}`;
    resultSlot.innerHTML = '';
    resultSlot.appendChild(renderFundResult(result, { rawStatus, correct, data, fund, profile }));
    recordTradeOnce(env, blockId, {
      levelId: env.levelId,
      blockId,
      title: data.title ? String(data.title) : '基金申购',
      prompt: String(data.prompt || ''),
      summary,
      correct,
      outcome,
      explain: String(data.explain || ''),
      points: pointsOf(data),
    });
  });

  return wrap;
}

function recordTradeOnce(env, blockId, payload) {
  if (env.recorded.has(blockId)) return false;
  try {
    recordTrade(payload);
    env.recorded.add(blockId);
    env.markCompleted(blockId);
    return true;
  } catch (e) {
    console.error('[learn] recordTrade 失败', e);
    toast('记录模拟交易失败，请稍后重试', 'error');
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* 交易结果渲染                                                        */
/* ------------------------------------------------------------------ */

function renderOrderResult(result, { rawStatus, correct, expect, asset, data }) {
  const order = result?.order && typeof result.order === 'object' ? result.order : {};
  const currency = asset?.currency || (String(asset?.market || '').toUpperCase() === 'US' ? 'USD' : 'CNY');
  const sm = statusMeta(rawStatus);
  const box = h('div', { class: `level-result ${sm.cls}` });
  box.appendChild(
    h(
      'div',
      { class: 'level-result-head' },
      h('span', { class: 'level-result-status' }, `${sm.icon} ${sm.label}`),
      expect && expect !== 'any'
        ? h('span', { class: `level-result-verdict ${correct ? 'is-ok' : 'is-bad'}` }, correct ? '符合预期' : '与预期不同')
        : null,
    ),
  );
  const message = String(result?.message || order.message || '').trim();
  if (message) box.appendChild(h('div', { class: 'level-result-msg' }, message));

  const rows = [];
  const side = String(order.side || data.side || 'buy');
  rows.push(['方向', side === 'sell' ? '卖出' : '买入']);
  const orderType = String(order.orderType || data.orderType || 'market');
  rows.push(['委托方式', orderType === 'limit' ? '限价委托' : '市价委托']);
  const limitPrice =
    order.limitPrice != null ? Number(order.limitPrice) : data.limitPrice != null ? Number(data.limitPrice) : null;
  if (orderType === 'limit' && Number.isFinite(limitPrice)) rows.push(['委托价', fmtMoney(limitPrice, { currency })]);
  if (rawStatus === 'filled' && Number.isFinite(Number(order.fillPrice))) {
    rows.push(['成交价', fmtMoney(Number(order.fillPrice), { currency })]);
  }
  const qty = Number(order.qty != null ? order.qty : data.qty);
  if (Number.isFinite(qty)) rows.push(['数量', `${fmtShares(qty)} ${asset?.type === 'etf' ? '份' : '股'}`]);
  const amountNum = Number(order.amount);
  const hideZeroOnReject = rawStatus === 'rejected' && amountNum === 0;
  if (Number.isFinite(amountNum) && !hideZeroOnReject) {
    rows.push([rawStatus === 'filled' ? '成交金额' : '委托金额', fmtMoney(amountNum, { currency })]);
  }
  const fees = order.fees && typeof order.fees === 'object' ? order.fees : null;
  if (rawStatus === 'filled' && fees) {
    const commission = Number(fees.commission);
    const stampDuty = Number(fees.stampDuty);
    const transferFee = Number(fees.transferFee);
    if (Number.isFinite(commission)) rows.push(['佣金', fmtMoney(commission, { currency })]);
    if (Number.isFinite(stampDuty) && stampDuty > 0) rows.push(['印花税', fmtMoney(stampDuty, { currency })]);
    if (Number.isFinite(transferFee) && transferFee > 0) rows.push(['过户费', fmtMoney(transferFee, { currency })]);
    const total = Number.isFinite(Number(fees.total))
      ? Number(fees.total)
      : (Number.isFinite(commission) ? commission : 0) +
        (Number.isFinite(stampDuty) ? stampDuty : 0) +
        (Number.isFinite(transferFee) ? transferFee : 0);
    rows.push(['费用合计', fmtMoney(total, { currency })]);
  }
  if (rows.length) {
    box.appendChild(
      h(
        'div',
        { class: 'level-result-kv' },
        rows.map(([k, v]) => h('div', { class: 'kv' }, h('span', { class: 'k' }, k), h('span', { class: 'v' }, v))),
      ),
    );
  }
  const notes = collectNotes(result, order);
  if (notes.length) box.appendChild(ruleNotesNode(notes));
  if (data.explain) box.appendChild(explainNode(data.explain));
  return box;
}

function renderFundResult(result, { rawStatus, correct, data, fund, profile }) {
  const order = result?.order && typeof result.order === 'object' ? result.order : {};
  const sm = statusMeta(rawStatus);
  const box = h('div', { class: `level-result ${sm.cls}` });
  box.appendChild(
    h(
      'div',
      { class: 'level-result-head' },
      h('span', { class: 'level-result-status' }, `${sm.icon} ${sm.label}`),
      data.expect && data.expect !== 'any'
        ? h('span', { class: `level-result-verdict ${correct ? 'is-ok' : 'is-bad'}` }, correct ? '符合预期' : '与预期不同')
        : null,
    ),
  );
  const message = String(result?.message || order.message || '').trim();
  if (message) box.appendChild(h('div', { class: 'level-result-msg' }, message));

  const rows = [];
  rows.push(['基金', `${order.name || fund.name || profile?.name || ''}（${order.code || fund.code || ''}）`.trim()]);
  if (order.shareClass || fund.shareClass) rows.push(['类别', `${order.shareClass || fund.shareClass} 类`]);
  const amount = Number(order.amount != null ? order.amount : data.amount);
  if (Number.isFinite(amount)) rows.push(['申购金额', fmtMoney(amount, { currency: 'CNY' })]);
  const nav = Number(order.nav != null ? order.nav : profile?.nav);
  const navDate = String(order.navDate || profile?.navDate || '');
  if (Number.isFinite(nav)) rows.push(['成交净值', navDate ? `${fmtNum(nav, 4)}（${navDate}）` : fmtNum(nav, 4)]);
  if (Number.isFinite(Number(order.fee))) rows.push(['申购费', fmtMoney(Number(order.fee), { currency: 'CNY' })]);
  if (Number.isFinite(Number(order.shares))) rows.push(['预计确认份额', `${fmtShares(Number(order.shares))} 份`]);
  if (order.tradeDate) rows.push(['预计交易日', String(order.tradeDate)]);
  if (order.confirmDate) rows.push(['预计确认日', String(order.confirmDate)]);
  if (rows.length) {
    box.appendChild(
      h(
        'div',
        { class: 'level-result-kv' },
        rows.map(([k, v]) => h('div', { class: 'kv' }, h('span', { class: 'k' }, k), h('span', { class: 'v' }, v))),
      ),
    );
  }
  const notes = collectNotes(result, order);
  if (notes.length) box.appendChild(ruleNotesNode(notes));
  if (data.explain) box.appendChild(explainNode(data.explain));
  return box;
}

function collectNotes(result, order) {
  const out = [];
  const push = (n) => {
    const t = noteText(n);
    if (t && !out.includes(t)) out.push(t);
  };
  if (Array.isArray(result?.ruleNotes)) result.ruleNotes.forEach(push);
  if (Array.isArray(order?.ruleNotes)) order.ruleNotes.forEach(push);
  return out;
}

function noteText(n) {
  if (n == null) return '';
  if (typeof n === 'string') return n;
  if (typeof n === 'object') return String(n.text ?? n.message ?? '');
  return String(n);
}

function ruleNotesNode(notes) {
  return h(
    'div',
    { class: 'level-rulenotes' },
    h('div', { class: 'level-rulenotes-title' }, '📋 规则说明'),
    h(
      'ul',
      { class: 'level-rulenotes-list' },
      notes.map((n) => h('li', {}, noteText(n))),
    ),
  );
}

function explainNode(text) {
  return h(
    'div',
    { class: 'level-explain-box' },
    h('div', { class: 'level-explain-title' }, '💡 解析'),
    h('div', { class: 'level-explain', html: textToHtml(text) }),
  );
}

function statusMeta(status) {
  return STATUS_LABELS[status] || { label: status ? String(status) : '未知', icon: 'ℹ️', cls: 'is-pending' };
}

function normalizeOutcome(status) {
  const s = String(status || '');
  if (s === 'filled' || s === 'done') return 'filled';
  if (s === 'pending') return 'pending';
  if (s === 'rejected' || s === 'cancelled') return 'rejected';
  return 'info';
}

/* ------------------------------------------------------------------ */
/* 通用小工具                                                          */
/* ------------------------------------------------------------------ */

function errorCard(title, message, onAction, actionText = '重试') {
  return h(
    'div',
    { class: 'learn-error card' },
    h('div', { class: 'learn-error-icon' }, '⚠️'),
    h('div', { class: 'learn-error-title' }, String(title || '加载失败')),
    message ? h('div', { class: 'learn-error-msg small muted' }, String(message)) : null,
    onAction
      ? h('button', { class: 'btn btn-soft btn-sm mt-12', type: 'button', onclick: onAction }, String(actionText))
      : null,
  );
}

function ticketField(label, control) {
  return h('div', { class: 'level-ticket-field' }, h('span', { class: 'level-ticket-label' }, String(label)), control);
}

function feedbackNode(correct, explain, points, headText) {
  const box = h('div', { class: `level-feedback ${correct ? 'is-correct' : 'is-wrong'}` });
  box.appendChild(
    h('div', { class: 'level-feedback-head' }, `${correct ? '✅' : '❌'} ${String(headText || (correct ? '回答正确' : '回答错误'))}`),
  );
  if (explain) box.appendChild(h('div', { class: 'level-explain', html: textToHtml(explain) }));
  if (points && points.length) {
    box.appendChild(
      h(
        'div',
        { class: 'level-points' },
        points.map((p) => h('span', { class: 'tag tag-gold' }, String(p))),
      ),
    );
  }
  return box;
}

function renderCallout(block) {
  const body = block.html != null ? String(block.html) : escapeHtml(String(block.text ?? ''));
  return h(
    'div',
    { class: 'level-block level-callout callout' },
    block.title ? h('div', { class: 'callout-title' }, `💡 ${String(block.title)}`) : null,
    h('div', { class: 'level-callout-body', html: body }),
  );
}

/** Markdown 类内容块 -> HTML（parser 已产出安全 HTML） */
function blockHtml(block) {
  const type = String(block.type || '').toLowerCase();
  const rawHtml = block.html != null ? String(block.html) : '';
  // 段落块 html 为行内片段（不含 <p>），这里统一包一层 <p>
  if (type === 'paragraph' && rawHtml.trim() !== '') {
    const trimmed = rawHtml.trim();
    const hasBlockTag = /^<(?:p|div|h[1-6]|ul|ol|blockquote|table|pre)\b/i.test(trimmed);
    return hasBlockTag ? rawHtml : `<p>${rawHtml}</p>`;
  }
  if (rawHtml.trim() !== '') return rawHtml;
  const raw = block.text != null ? String(block.text) : '';
  const text = escapeHtml(raw);
  switch (type) {
    case 'heading': {
      const lv = clamp(Number(block.level) || 2, 1, 6);
      return text ? `<h${lv}>${text}</h${lv}>` : '';
    }
    case 'paragraph':
      return text ? `<p>${text}</p>` : '';
    case 'list': {
      const tag = block.ordered ? 'ol' : 'ul';
      const items = Array.isArray(block.items) ? block.items : [];
      const inner = items
        .map((it) => {
          if (it == null) return '';
          if (typeof it === 'string') return `<li>${it}</li>`;
          if (it.html != null) return `<li>${String(it.html)}</li>`;
          return `<li>${escapeHtml(String(it.text ?? ''))}</li>`;
        })
        .join('');
      return inner ? `<${tag}>${inner}</${tag}>` : '';
    }
    case 'quote':
      return text ? `<blockquote>${text}</blockquote>` : '';
    case 'table': {
      const rows = Array.isArray(block.rows) ? block.rows : [];
      const headers = Array.isArray(block.headers) ? block.headers : null;
      const headCells = headers || (rows.length ? rows[0] : []);
      const bodyRows = headers ? rows : rows.slice(1);
      if (!headCells.length && !bodyRows.length) return '';
      const head = headCells.length
        ? `<thead><tr>${headCells.map((c) => `<th>${escapeHtml(String(c))}</th>`).join('')}</tr></thead>`
        : '';
      const body = bodyRows
        .map((r) => `<tr>${(Array.isArray(r) ? r : []).map((c) => `<td>${escapeHtml(String(c))}</td>`).join('')}</tr>`)
        .join('');
      return `<table>${head}<tbody>${body}</tbody></table>`;
    }
    case 'hr':
      return '<hr>';
    default:
      return text ? `<p>${text}</p>` : '';
  }
}

function textToHtml(text) {
  return escapeHtml(String(text ?? '')).replace(/\n/g, '<br>');
}

function pickText(...vals) {
  for (const v of vals) {
    if (v != null && String(v).trim() !== '') return String(v);
  }
  return '';
}

function blockIdOf(block, idx) {
  const data = block?.data && typeof block.data === 'object' ? block.data : {};
  return String(data.id ?? block?.id ?? `block-${idx}`);
}

function pointsOf(data) {
  return Array.isArray(data?.points) ? data.points.map((p) => String(p)).filter(Boolean) : [];
}

function letter(i) {
  return String.fromCharCode(65 + i);
}

function priorSelectedSet(userAnswer, options) {
  const set = new Set();
  const push = (v) => {
    if (typeof v === 'number' && Number.isInteger(v)) {
      if (v >= 0 && v < options.length) set.add(v);
      return;
    }
    const text = String(v ?? '').trim();
    if (!text) return;
    let idx = options.indexOf(text);
    if (idx < 0) idx = options.findIndex((o) => String(o).trim() === text);
    if (idx >= 0) set.add(idx);
  };
  if (Array.isArray(userAnswer)) userAnswer.forEach(push);
  else if (typeof userAnswer === 'string') {
    const whole = options.indexOf(userAnswer);
    if (whole >= 0) set.add(whole);
    else
      userAnswer
        .split(/[、,，/|]/)
        .map((s) => s.trim())
        .filter(Boolean)
        .forEach(push);
  }
  return set;
}

function priorPickedIndex(prior, options, best) {
  const set = priorSelectedSet(prior?.userAnswer, options);
  const first = [...set][0];
  if (first != null) return first;
  return prior && prior.correct === true ? best : -1;
}

function findReplayAsset(dataset, ref) {
  const assets = Array.isArray(dataset?.assets) ? dataset.assets : [];
  const code = String(ref?.code ?? '');
  const market = String(ref?.market ?? '').toUpperCase();
  const secid = String(ref?.secid ?? '');
  let hit = assets.find(
    (a) => String(a?.code) === code && String(a?.market || '').toUpperCase() === market,
  );
  if (!hit && code) hit = assets.find((a) => String(a?.code) === code);
  if (!hit && secid) hit = assets.find((a) => String(a?.secid) === secid);
  return hit || null;
}

function fmtPrice(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '—';
  return fmtNum(v, Math.abs(v) >= 10 ? 2 : 3);
}
