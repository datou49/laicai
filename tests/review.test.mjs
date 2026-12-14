/**
 * 复盘模块纯逻辑测试（node --test tests/review.test.mjs）
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { store } from '../js/core/store.js';
import { todayStr, addDays } from '../js/core/util.js';
import {
  getReviewState,
  recordQuiz,
  recordDecision,
  recordTrade,
  setLevelProgress,
  completeLevel,
  getDueRetries,
  answerRetry,
  getAchievements,
  getStats,
  getStreakInfo,
} from '../js/ui/review.js';

beforeEach(() => {
  // 逐键删除（Node 无 localStorage 时会降级到内存存储，直接清空全部 laicai: 键）
  for (const k of store.keys()) store.remove(k);
});

test('getReviewState 返回默认结构', () => {
  const s = getReviewState();
  assert.deepEqual(s.decisions, []);
  assert.deepEqual(s.retryQueue, []);
  assert.deepEqual(s.progress, {});
  assert.deepEqual(s.streak, { count: 0, lastDate: null });
  assert.deepEqual(s.daily, {});
  assert.deepEqual(s.achievements, {});
});

test('recordQuiz 写入 decision 并更新进度 / 每日步骤 / 连续学习', () => {
  const today = todayStr();
  const d = recordQuiz({
    levelId: 'stock-01',
    blockId: 'q1',
    title: '股票是什么',
    prompt: '股票代表什么？',
    userAnswer: '公司所有权凭证',
    correct: true,
    explain: '股票是股东持有公司股份的凭证。',
    points: ['股票', '股东'],
  });

  assert.match(d.id, /^dec_/);
  assert.equal(d.kind, 'quiz');
  assert.equal(d.levelId, 'stock-01');
  assert.equal(d.blockId, 'q1');
  assert.equal(d.userAnswer, '公司所有权凭证');
  assert.equal(d.correct, true);
  assert.equal(d.outcome, 'info');
  assert.ok(d.createdAt > 0);
  assert.ok(Number.isFinite(d.createdAt));

  const s = getReviewState();
  assert.equal(s.decisions.length, 1);
  assert.deepEqual(s.decisions[0].points, ['股票', '股东']);
  assert.equal(s.progress['stock-01'].correct, 1);
  assert.equal(s.progress['stock-01'].wrong, 0);
  assert.equal(s.progress['stock-01'].stepsDone, 1);
  assert.equal(s.daily[today].steps, 1);
  assert.deepEqual(s.streak, { count: 1, lastDate: today });
  assert.equal(s.retryQueue.length, 0);
});

test('recordDecision 保留 outcome 并计入错题', () => {
  const d = recordDecision({
    levelId: 'stock-03',
    blockId: 'd1',
    title: '该不该追涨',
    prompt: '连续涨停后要不要全仓追入？',
    userAnswer: '全仓追入',
    correct: false,
    outcome: 'wrong',
    explain: '追涨风险高，且没有评估自身风险承受能力。',
    points: ['追涨', '风险'],
  });
  assert.equal(d.kind, 'decision');
  assert.equal(d.outcome, 'wrong');
  const s = getReviewState();
  assert.equal(s.progress['stock-03'].wrong, 1);
  assert.equal(s.decisions[0].correct, false);
});

test('错误入队：次日到期、stage 0；同一关卡同一题去重', () => {
  const today = todayStr();
  recordQuiz({
    levelId: 'stock-01',
    blockId: 'q2',
    title: 'K 线',
    prompt: '题目',
    userAnswer: 'B',
    correct: false,
    explain: '解析',
  });

  let s = getReviewState();
  assert.equal(s.retryQueue.length, 1);
  assert.equal(s.retryQueue[0].dueDate, addDays(today, 1));
  assert.equal(s.retryQueue[0].stage, 0);
  assert.equal(s.retryQueue[0].decisionId, s.decisions[0].id);
  assert.equal(getDueRetries(today).length, 0);
  assert.equal(getDueRetries(addDays(today, 1)).length, 1);

  // 同一题再次答错：不新增队列项，改为指向最新 decision 并重置复习进度
  recordQuiz({ levelId: 'stock-01', blockId: 'q2', userAnswer: 'A', correct: false });
  s = getReviewState();
  assert.equal(s.retryQueue.length, 1);
  assert.equal(s.retryQueue[0].decisionId, s.decisions[1].id);

  // 不同题：新增队列项
  recordDecision({ levelId: 'stock-01', blockId: 'd1', userAnswer: '追涨', correct: false });
  assert.equal(getReviewState().retryQueue.length, 2);
});

test('recordTrade：summary 存入 userAnswer、outcome 生效，被拒/亏损入队', () => {
  const summary = { text: '买入 100 股 沪深300ETF · 被拒绝', side: 'buy', qty: 100, price: 3.9 };
  const d = recordTrade({
    levelId: 'stock-02',
    blockId: 't1',
    title: '模拟买入',
    prompt: '买入 100 股沪深300ETF',
    summary,
    correct: false,
    outcome: 'rejected',
    explain: '涨停无法买入。',
    points: ['涨跌停'],
  });
  assert.equal(d.kind, 'trade');
  assert.deepEqual(d.userAnswer, summary);
  assert.equal(d.outcome, 'rejected');
  assert.equal(getReviewState().retryQueue.length, 1);

  // 成交且无亏损：不入队
  recordTrade({
    levelId: 'stock-02',
    blockId: 't2',
    summary: '卖出 100 股 · 已成交',
    correct: true,
    outcome: 'filled',
  });
  assert.equal(getReviewState().retryQueue.length, 1);

  // 被拒（correct 为 null）同样进入重练
  recordTrade({
    levelId: 'stock-02',
    blockId: 't3',
    summary: '买入 50 股 · 数量不合法',
    correct: null,
    outcome: 'rejected',
  });
  const s = getReviewState();
  assert.equal(s.retryQueue.length, 2);
  assert.equal(s.decisions.length, 3);
  assert.equal(s.decisions[2].correct, null);
});

test('连续学习：同日只计一次、昨天延续、断档重置', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 0, 10, 9, 0, 0) });

  recordQuiz({ levelId: 'stock-01', blockId: 'a', correct: true });
  assert.equal(getReviewState().streak.count, 1);
  recordQuiz({ levelId: 'stock-01', blockId: 'b', correct: true });
  assert.equal(getReviewState().streak.count, 1, '同日不重复计数');

  t.mock.timers.setTime(new Date(2026, 0, 11, 9, 0, 0).getTime());
  recordQuiz({ levelId: 'stock-01', blockId: 'c', correct: true });
  assert.equal(getReviewState().streak.count, 2, '昨天学习过则延续');

  t.mock.timers.setTime(new Date(2026, 0, 13, 9, 0, 0).getTime());
  recordQuiz({ levelId: 'stock-01', blockId: 'd', correct: true });
  assert.deepEqual(getReviewState().streak, { count: 1, lastDate: '2026-01-13' }, '断档重置为 1');

  assert.equal(getStreakInfo('2026-01-13'), 1);
  assert.equal(getStreakInfo('2026-01-14'), 1, '昨天学过仍显示连续');
  assert.equal(getStreakInfo('2026-01-15'), 0, '超过一天未学习显示 0');
});

test('getStreakInfo 依据 lastDate 判断，无记录为 0', () => {
  assert.equal(getStreakInfo(), 0);
  store.set('review', {
    ...getReviewState(),
    streak: { count: 5, lastDate: '2026-01-10' },
  });
  assert.equal(getStreakInfo('2026-01-10'), 5);
  assert.equal(getStreakInfo('2026-01-11'), 5);
  assert.equal(getStreakInfo('2026-01-12'), 0);
});

test('completeLevel 星级计算：无作答 1 星、0.9→3 星、0.6→2 星', () => {
  let res = completeLevel('stock-01', { totalSteps: 5 });
  assert.equal(res.stars, 1);
  let p = getReviewState().progress['stock-01'];
  assert.equal(p.completed, true);
  assert.equal(p.totalSteps, 5);
  assert.ok(p.completedAt);
  assert.equal(getReviewState().daily[todayStr()].minutes, 10);
  assert.ok(res.newAchievements.some((a) => a.id === 'first_level'), '首次闯关成就');

  // 9 对 1 错 = 0.9 → 3 星
  for (let i = 0; i < 9; i++) recordQuiz({ levelId: 'stock-02', blockId: `ok-${i}`, correct: true });
  recordQuiz({ levelId: 'stock-02', blockId: 'bad', correct: false });
  res = completeLevel('stock-02', { totalSteps: 10 });
  assert.equal(res.stars, 3);

  // 3 对 2 错 = 0.6 → 2 星
  for (let i = 0; i < 3; i++) recordQuiz({ levelId: 'fund-01', blockId: `ok-${i}`, correct: true });
  for (let i = 0; i < 2; i++) recordQuiz({ levelId: 'fund-01', blockId: `bad-${i}`, correct: false });
  res = completeLevel('fund-01', { totalSteps: 5 });
  assert.equal(res.stars, 2);

  // 1 对 2 错 ≈ 0.33 → 1 星
  recordQuiz({ levelId: 'fund-02', blockId: 'ok', correct: true });
  recordQuiz({ levelId: 'fund-02', blockId: 'bad-1', correct: false });
  recordQuiz({ levelId: 'fund-02', blockId: 'bad-2', correct: false });
  res = completeLevel('fund-02', { totalSteps: 3 });
  assert.equal(res.stars, 1);

  assert.equal(getReviewState().daily[todayStr()].minutes, 40, '每关累加 10 分钟');
  assert.equal(getStats().completedLevels, 4);
});

test('answerRetry 间隔推进：3 天 → 7 天 → 移出；答错重置为次日', () => {
  const today = todayStr();
  recordQuiz({ levelId: 'stock-01', blockId: 'q1', correct: false });
  const item = getReviewState().retryQueue[0];
  assert.equal(getDueRetries(today).length, 0);
  assert.equal(getDueRetries(addDays(today, 1)).length, 1);

  let res = answerRetry(item.id, true);
  assert.equal(res.ok, true);
  assert.equal(res.removed, false);
  assert.equal(res.item.stage, 1);
  assert.equal(res.item.dueDate, addDays(today, 3));

  res = answerRetry(item.id, true);
  assert.equal(res.item.stage, 2);
  assert.equal(res.item.dueDate, addDays(today, 7));

  res = answerRetry(item.id, false);
  assert.equal(res.item.stage, 0);
  assert.equal(res.item.dueDate, addDays(today, 1), '答错后明天再练');
  assert.equal(getReviewState().retryQueue.length, 1);

  answerRetry(item.id, true);
  answerRetry(item.id, true);
  res = answerRetry(item.id, true);
  assert.equal(res.removed, true);
  assert.equal(res.item.stage, 3);
  assert.equal(getReviewState().retryQueue.length, 0, '连续答对 3 次移出队列');
  assert.equal(answerRetry(item.id, true).ok, false);
});

test('getDueRetries 只返回到期项并按日期排序', () => {
  const today = todayStr();
  store.set('review', {
    ...getReviewState(),
    retryQueue: [
      { id: 'r3', decisionId: 'd3', levelId: 'stock-01', blockId: 'c', dueDate: addDays(today, 1), stage: 0 },
      { id: 'r1', decisionId: 'd1', levelId: 'stock-01', blockId: 'a', dueDate: today, stage: 0 },
      { id: 'r2', decisionId: 'd2', levelId: 'stock-01', blockId: 'b', dueDate: addDays(today, -2), stage: 1 },
    ],
  });
  const due = getDueRetries(today);
  assert.deepEqual(due.map((r) => r.id), ['r2', 'r1']);
});

test('成就：8+ 个，交易 / 5 笔 / 复盘 / 股票线 / 基金线 / 连续天数 / 正确率', () => {
  let list = getAchievements();
  assert.ok(list.length >= 8, '至少 8 个成就');
  for (const a of list) {
    assert.equal(typeof a.id, 'string');
    assert.equal(typeof a.title, 'string');
    assert.equal(typeof a.desc, 'string');
    assert.equal(typeof a.icon, 'string');
    assert.equal(typeof a.unlocked, 'boolean');
    assert.ok(a.date === null || typeof a.date === 'string');
  }
  assert.ok(list.every((a) => a.unlocked === false), '初始均未解锁');

  // 第一笔模拟交易（correct 为 null，不影响正确率）
  recordTrade({ levelId: 'stock-02', blockId: 't1', summary: '买入 · 已成交', correct: null, outcome: 'filled' });
  assert.equal(getAchievements().find((a) => a.id === 'first_trade').unlocked, true);
  assert.equal(getAchievements().find((a) => a.id === 'trades_5').unlocked, false);
  for (let i = 2; i <= 5; i++) {
    recordTrade({ levelId: 'stock-02', blockId: `t${i}`, summary: '买入 · 已成交', correct: null, outcome: 'filled' });
  }
  assert.equal(getAchievements().find((a) => a.id === 'trades_5').unlocked, true);

  // 股票线 / 基金线通关（必须完成该条线的全部关卡）
  setLevelProgress('stock-01', { completed: true });
  setLevelProgress('stock-02', { completed: true });
  assert.equal(getAchievements().find((a) => a.id === 'stock_master').unlocked, false, '只完成两关不算股票线通关');
  setLevelProgress('stock-03', { completed: true });
  assert.equal(getAchievements().find((a) => a.id === 'stock_master').unlocked, true);
  setLevelProgress('fund-01', { completed: true });
  assert.equal(getAchievements().find((a) => a.id === 'fund_master').unlocked, false, '只完成一关不算基金线通关');
  setLevelProgress('fund-02', { completed: true });
  setLevelProgress('fund-03', { completed: true });
  assert.equal(getAchievements().find((a) => a.id === 'fund_master').unlocked, true);
  assert.equal(getAchievements().find((a) => a.id === 'us_master').unlocked, false);
  setLevelProgress('us-01', { completed: true });
  assert.equal(getAchievements().find((a) => a.id === 'us_master').unlocked, true);

  // 正确率 80%：5 题全对
  for (let i = 0; i < 5; i++) recordQuiz({ levelId: 'us-01', blockId: `q${i}`, correct: true });
  assert.equal(getAchievements().find((a) => a.id === 'accuracy_80').unlocked, true);

  // 首次复盘：回答一道重练
  recordQuiz({ levelId: 'us-01', blockId: 'x', correct: false });
  const retry = getReviewState().retryQueue[0];
  const res = answerRetry(retry.id, true);
  assert.ok(res.newAchievements.some((a) => a.id === 'first_retry'));
  const retryBadge = getAchievements().find((a) => a.id === 'first_retry');
  assert.equal(retryBadge.unlocked, true);
  assert.equal(typeof retryBadge.date, 'string');

  // 连续 3 / 7 天
  store.set('review', {
    ...getReviewState(),
    streak: { count: 7, lastDate: todayStr() },
  });
  const afterStreak = getAchievements();
  assert.equal(afterStreak.find((a) => a.id === 'streak_3').unlocked, true);
  assert.equal(afterStreak.find((a) => a.id === 'streak_7').unlocked, true);
});

test('setLevelProgress 合并更新并补齐完成时间', () => {
  setLevelProgress('stock-03', { totalSteps: 8, stepsDone: 2 });
  let p = getReviewState().progress['stock-03'];
  assert.equal(p.totalSteps, 8);
  assert.equal(p.stepsDone, 2);
  assert.equal(p.completed, false);
  assert.equal(p.completedAt, null);

  setLevelProgress('stock-03', { stepsDone: 3, stars: 2 });
  p = getReviewState().progress['stock-03'];
  assert.equal(p.stepsDone, 3);
  assert.equal(p.totalSteps, 8, '未传字段保持原值');
  assert.equal(p.stars, 2);

  setLevelProgress('stock-03', { completed: true });
  p = getReviewState().progress['stock-03'];
  assert.equal(p.completed, true);
  assert.ok(p.completedAt, '完成时自动写入 completedAt');
});

test('getStats 汇总正确率、交易数、通关数与连续天数', () => {
  recordQuiz({ levelId: 'stock-01', blockId: 'q1', correct: true });
  recordQuiz({ levelId: 'stock-01', blockId: 'q2', correct: true });
  recordDecision({ levelId: 'stock-01', blockId: 'd1', correct: false });
  recordTrade({ levelId: 'stock-02', blockId: 't1', summary: '已成交', correct: null, outcome: 'filled' });
  completeLevel('stock-01', { totalSteps: 3 });

  const stats = getStats();
  assert.equal(stats.decisions, 4);
  assert.equal(stats.answered, 3);
  assert.equal(stats.correct, 2);
  assert.equal(stats.wrong, 1);
  assert.equal(stats.trades, 1);
  assert.equal(stats.correctRate, 2 / 3);
  assert.equal(stats.completedLevels, 1);
  assert.equal(stats.totalLevels, 2);
  assert.equal(stats.streak, 1);
});
