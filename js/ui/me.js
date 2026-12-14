/**
 * 「我的」Tab：应用信息、涨跌配色、每日目标、规则说明、数据管理、内容版本。
 */
import { store } from '../core/store.js';
import { h, toast, confirmDialog } from './dom.js';
import { todayStr, fmtMoney, roundTo } from '../core/util.js';
import { DEFAULT_CONFIG } from '../sim/config.js';

const DEFAULT_SETTINGS = { colorMode: 'auto', dailyGoalMin: 12 };
const COLOR_MODES = [
  ['auto', '自动（按市场）'],
  ['cn', '全部红涨绿跌'],
  ['us', '全部绿涨红跌'],
];
const GOAL_OPTIONS = [10, 12, 15, 20];

/* ---------- 配置兜底（sim/config.js 缺字段时不至于渲染失败） ---------- */

const CONFIG = DEFAULT_CONFIG && typeof DEFAULT_CONFIG === 'object' ? DEFAULT_CONFIG : {};
const CN = {
  commissionRate: 0.00025,
  minCommission: 5,
  stampDutyRate: 0.0005,
  transferFeeRate: 0.00001,
  lotSize: 100,
  priceLimits: { main: 0.1, gem: 0.2, star: 0.2, st: 0.05, bj: 0.3 },
  ...(CONFIG.cn || {}),
  priceLimits: {
    main: 0.1,
    gem: 0.2,
    star: 0.2,
    st: 0.05,
    bj: 0.3,
    ...((CONFIG.cn && CONFIG.cn.priceLimits) || {}),
  },
};
const US = { commissionRate: 0, minCommission: 0, lotSize: 1, ...(CONFIG.us || {}) };
const ETF = { commissionRate: 0.00025, minCommission: 5, lotSize: 100, ...(CONFIG.etf || {}) };
const FUND = {
  cutoff: '15:00',
  confirmDays: 1,
  subRateA: 0.0015,
  subRateC: 0,
  redeemTiers: [
    { maxDays: 7, rate: 0.015 },
    { maxDays: 30, rate: 0.0075 },
    { maxDays: 365, rate: 0.005 },
    { maxDays: 730, rate: 0.0025 },
    { maxDays: Infinity, rate: 0 },
  ],
  ...(CONFIG.fund || {}),
};
const INITIAL_CASH = { CNY: 100000, USD: 10000, ...(CONFIG.initialCash || {}) };
const TRADING = {
  cn: { sessions: [['09:30', '11:30'], ['13:00', '15:00']], tz: 'Asia/Shanghai' },
  us: { sessions: [['09:30', '16:00']], tz: 'America/New_York' },
  ...(CONFIG.trading || {}),
};

/* ---------- 设置 ---------- */

function getSettings() {
  const raw = store.get('settings', null);
  const s = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const colorMode = ['auto', 'cn', 'us'].includes(s.colorMode) ? s.colorMode : DEFAULT_SETTINGS.colorMode;
  const goal = Number(s.dailyGoalMin);
  const dailyGoalMin = Number.isFinite(goal) && goal > 0 ? goal : DEFAULT_SETTINGS.dailyGoalMin;
  return { ...s, colorMode, dailyGoalMin };
}

function saveSettings(patch) {
  const next = { ...getSettings(), ...(patch || {}) };
  store.set('settings', next);
  return next;
}

function applyColorMode(mode) {
  if (typeof document !== 'undefined' && document.body) document.body.dataset.updown = mode;
}

/* ---------- 工具 ---------- */

function fmtRate(rate) {
  if (!Number.isFinite(Number(rate))) return '—';
  const pct = roundTo(Number(rate) * 100, 4);
  return `${pct}%`;
}

function sessionsText(market) {
  const conf = TRADING[market] || {};
  const sessions = Array.isArray(conf.sessions) ? conf.sessions : [];
  return sessions.map(([a, b]) => `${a}–${b}`).join('、') || '—';
}

function redeemTierText(tiers) {
  const labels = { 7: '7 天以内', 30: '7–30 天', 365: '30–365 天', 730: '365–730 天' };
  const list = Array.isArray(tiers) ? tiers : [];
  return list
    .map((t) => {
      const label =
        t.maxDays === Infinity || !Number.isFinite(Number(t.maxDays))
          ? '730 天以上'
          : labels[t.maxDays] || `不超过 ${t.maxDays} 天`;
      return `${label} ${fmtRate(t.rate)}`;
    })
    .join('，');
}

async function loadContentVersion() {
  try {
    if (typeof fetch !== 'function') return 1;
    const res = await fetch('./content/manifest.json', { cache: 'no-cache' });
    if (!res || !res.ok) return 1;
    const data = await res.json();
    const v = Number(data && data.version);
    return Number.isFinite(v) && v > 0 ? v : 1;
  } catch {
    return 1;
  }
}

async function readFileText(file) {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
    reader.readAsText(file);
  });
}

/* ---------- 数据管理动作 ---------- */

function clearMarketCache() {
  const keys = store.keys().filter((k) => k.startsWith('cache:'));
  for (const k of keys) store.remove(k);
  toast(keys.length ? `已清除 ${keys.length} 项行情缓存` : '当前没有行情缓存', 'success');
}

async function resetSimAccount(ctx) {
  const ok = await confirmDialog({
    title: '重置模拟账户',
    message: '将清空模拟账户的现金、持仓、委托、成交记录与历史重演进度，学习记录和设置不受影响。',
    okText: '确认重置',
    danger: true,
  });
  if (!ok) return;
  store.remove('sim');
  store.remove('simReplay');
  toast('模拟账户已重置', 'success');
  if (ctx && ctx.rerender) ctx.rerender();
}

function exportData() {
  try {
    const data = store.exportAll();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `laicai-backup-${todayStr().replace(/-/g, '')}.json`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        /* ignore */
      }
    }, 1500);
    toast('备份文件已导出', 'success');
  } catch (e) {
    console.error('[me] export failed', e);
    toast('导出失败，请稍后重试', 'error');
  }
}

async function importDataFromFile(file, ctx) {
  try {
    const text = await readFileText(file);
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('格式不正确');
    const keys = Object.keys(data);
    const ok = await confirmDialog({
      title: '导入数据',
      message: `即将导入备份中的 ${keys.length} 项数据，同键数据会被覆盖。确定继续吗？`,
      okText: '确认导入',
      danger: true,
    });
    if (!ok) return;
    store.importAll(data);
    const settings = getSettings();
    if (!store.get('settings', null)) saveSettings(settings);
    applyColorMode(settings.colorMode);
    toast('数据已导入', 'success');
    if (ctx && ctx.rerender) ctx.rerender();
  } catch (e) {
    console.error('[me] import failed', e);
    toast('导入失败：请选择由「导出数据」生成的 JSON 备份文件', 'error', 3000);
  }
}

async function resetAllData(ctx) {
  const ok = await confirmDialog({
    title: '重置全部数据',
    message: '将清空所有学习进度、复盘记录、成就、设置、模拟账户与行情缓存，并恢复默认设置。此操作无法撤销，建议先导出备份。',
    okText: '确认重置',
    danger: true,
  });
  if (!ok) return;
  store.resetAll();
  // 兜底：逐键清理（避免个别环境下 resetAll 未完全生效）
  for (const k of store.keys()) store.remove(k);
  store.set('settings', { ...DEFAULT_SETTINGS });
  applyColorMode(DEFAULT_SETTINGS.colorMode);
  toast('已重置全部数据', 'success');
  if (ctx && ctx.rerender) ctx.rerender();
}

/* ---------- 渲染片段 ---------- */

function appInfoCard(versionEl) {
  return h(
    'div',
    { class: 'card me-app-card' },
    h(
      'div',
      { class: 'me-app-head' },
      h('div', { class: 'me-logo', 'aria-hidden': 'true' }, '来'),
      h(
        'div',
        { class: 'grow' },
        h('div', { class: 'me-app-name' }, '来财', h('span', { class: 'me-version' }, 'v1.0.0')),
        h('div', { class: 'me-app-slogan muted small' }, '边学边练的投资课'),
      ),
    ),
    h(
      'div',
      { class: 'me-disclaimer-box' },
      h('span', { class: 'me-disclaimer-icon', 'aria-hidden': 'true' }, 'ℹ️'),
      h('span', {}, '本应用仅供投资教育，不构成任何投资建议'),
    ),
    h(
      'div',
      { class: 'me-app-meta' },
      h('div', { class: 'kv' }, h('span', { class: 'k' }, '应用版本'), h('span', { class: 'v' }, 'v1.0.0')),
      h('div', { class: 'kv' }, h('span', { class: 'k' }, '内容版本'), versionEl),
      h(
        'div',
        { class: 'kv' },
        h('span', { class: 'k' }, '虚拟初始资金'),
        h(
          'span',
          { class: 'v' },
          `${fmtMoney(INITIAL_CASH.CNY)} / ${fmtMoney(INITIAL_CASH.USD, { currency: 'USD' })}`,
        ),
      ),
    ),
  );
}

function colorCard(settings, ctx) {
  const seg = h('div', { class: 'seg me-seg', role: 'group', 'aria-label': '涨跌配色' });
  for (const [mode, label] of COLOR_MODES) {
    seg.appendChild(
      h(
        'button',
        {
          type: 'button',
          class: settings.colorMode === mode ? 'active' : '',
          'aria-pressed': settings.colorMode === mode ? 'true' : 'false',
          onclick: () => {
            if (getSettings().colorMode === mode) return;
            saveSettings({ colorMode: mode });
            applyColorMode(mode);
            toast(`涨跌配色已切换：${label}`, 'success');
            if (ctx && ctx.rerender) ctx.rerender();
          },
        },
        label,
      ),
    );
  }

  return h(
    'div',
    { class: 'card card-pad me-card' },
    h('div', { class: 'me-card-title' }, '涨跌配色'),
    h('div', { class: 'small muted me-card-desc' }, '自动模式下按市场区分：A 股 / 基金红涨绿跌，美股绿涨红跌；也可以强制统一配色。'),
    seg,
    h(
      'div',
      { class: 'me-color-preview' },
      h(
        'div',
        { class: 'me-preview-group' },
        h('span', { class: 'tiny muted' }, 'A股/基金'),
        h('span', { class: 'me-preview-pill up' }, '涨 +1.23%'),
        h('span', { class: 'me-preview-pill down' }, '跌 -0.85%'),
      ),
      h(
        'div',
        { class: 'me-preview-group', dataset: { market: 'US' } },
        h('span', { class: 'tiny muted' }, '美股'),
        h('span', { class: 'me-preview-pill up' }, '涨 +1.23%'),
        h('span', { class: 'me-preview-pill down' }, '跌 -0.85%'),
      ),
    ),
  );
}

function goalCard(settings, ctx) {
  const chips = h('div', { class: 'chips me-goal-chips', role: 'group', 'aria-label': '每日学习目标' });
  for (const n of GOAL_OPTIONS) {
    chips.appendChild(
      h(
        'button',
        {
          type: 'button',
          class: `chip${settings.dailyGoalMin === n ? ' active' : ''}`,
          'aria-pressed': settings.dailyGoalMin === n ? 'true' : 'false',
          onclick: () => {
            if (getSettings().dailyGoalMin === n) return;
            saveSettings({ dailyGoalMin: n });
            toast(`每日目标已设为 ${n} 分钟`, 'success');
            if (ctx && ctx.rerender) ctx.rerender();
          },
        },
        `${n} 分钟`,
      ),
    );
  }
  return h(
    'div',
    { class: 'card card-pad me-card' },
    h('div', { class: 'me-card-title' }, '每日学习目标'),
    h('div', { class: 'small muted me-card-desc' }, '每天计划学习多久？学习页会显示今日目标进度。'),
    chips,
  );
}

function ruleGroups() {
  const pl = CN.priceLimits;
  return [
    {
      icon: '💴',
      title: '虚拟资金',
      items: [
        `人民币账户初始资金 ${fmtMoney(INITIAL_CASH.CNY)}，美元账户初始资金 ${fmtMoney(INITIAL_CASH.USD, { currency: 'USD' })}，全部为虚拟资金，不涉及真实交易。`,
      ],
    },
    {
      icon: '🇨🇳',
      title: 'A 股交易规则',
      items: [
        `佣金：成交额 × ${fmtRate(CN.commissionRate)}，最低 ${CN.minCommission} 元，买卖双向收取。`,
        `印花税：仅卖出收取，成交额 × ${fmtRate(CN.stampDutyRate)}。`,
        `过户费：成交额 × ${fmtRate(CN.transferFeeRate)}，买卖双向收取。`,
        `申报数量：${CN.lotSize} 股为一手，买入须为 ${CN.lotSize} 股的整数倍。`,
        'T+1：今日买入的股票，下一个交易日才能卖出。',
        `涨跌停：主板 ±${fmtRate(pl.main)}、创业板 ±${fmtRate(pl.gem)}、科创板 ±${fmtRate(pl.star)}、ST ±${fmtRate(pl.st)}、北交所 ±${fmtRate(pl.bj)}。`,
        `交易时间：${sessionsText('cn')}（北京时间，周一至周五，法定节假日休市）。`,
      ],
    },
    {
      icon: '📦',
      title: 'ETF 交易规则',
      items: [
        `佣金：成交额 × ${fmtRate(ETF.commissionRate)}，最低 ${ETF.minCommission} 元；无印花税、无过户费。`,
        `申报数量：${ETF.lotSize} 份起，须为 ${ETF.lotSize} 份的整数倍。`,
        'T+1 与 T+0：普通股票 ETF 当日买入次日可卖；黄金、跨境、债券等支持 T+0 的 ETF 当日买入即可卖出（以标的为准）。',
      ],
    },
    {
      icon: '🧾',
      title: '场外基金规则',
      items: [
        `申购与赎回：交易日 ${FUND.cutoff} 前（含）提交按当日净值计算，之后顺延至下一交易日；份额 / 资金在 T+${FUND.confirmDays} 确认。`,
        `申购费：A 类 ${fmtRate(FUND.subRateA)}（从申购金额中扣除），C 类 ${fmtRate(FUND.subRateC)}。`,
        `赎回费（按每批份额持有天数）：${redeemTierText(FUND.redeemTiers)}。`,
      ],
    },
    {
      icon: '🇺🇸',
      title: '美股规则',
      items: [
        Number(US.commissionRate) > 0
          ? `佣金：成交额 × ${fmtRate(US.commissionRate)}，最低 ${US.minCommission} 美元。`
          : '佣金：免佣金（0 元）。',
        `申报数量：${US.lotSize} 股起买，无需整手。`,
        'T+1（简化）：当日买入的股票下一个交易日才能卖出；卖出后资金即时可用。',
        '无涨跌停限制，波动可能较大；默认绿涨红跌（可在上方切换配色）。',
        `交易时间：${sessionsText('us')}（美东时间，周一至周五）。`,
      ],
    },
    {
      icon: '⏰',
      title: '非交易时段下单',
      items: [
        'A 股 / 美股：非交易时段的市价单不会立即成交，而是转为「待成交」，在下一交易时段按规则处理；未触及价格的限价单同样保持待成交状态，可随时撤单。',
        `场外基金：${FUND.cutoff} 后提交的申购 / 赎回视为下一交易日申请，按下一交易日净值确认。`,
      ],
    },
  ];
}

function rulesCard() {
  const groups = ruleGroups();
  return h(
    'details',
    { class: 'card me-rules' },
    h(
      'summary',
      { class: 'me-rules-summary' },
      h('span', {}, '📖 规则说明与费率'),
      h('span', { class: 'me-rules-hint tiny muted' }, '点击展开'),
    ),
    h(
      'div',
      { class: 'me-rules-body' },
      groups.map((g) =>
        h(
          'div',
          { class: 'me-rule-group' },
          h('div', { class: 'me-rule-title' }, `${g.icon} ${g.title}`),
          h('ul', { class: 'me-rule-list' }, g.items.map((t) => h('li', {}, t))),
        ),
      ),
      h('div', { class: 'tiny muted me-rules-note' }, '以上为内置默认规则参数，仅用于模拟教学；实际交易以券商与基金合同为准。'),
    ),
  );
}

function actionRow({ title, desc, btnText, btnClass = 'btn-ghost', onClick }) {
  return h(
    'div',
    { class: 'me-action' },
    h(
      'div',
      { class: 'me-action-main' },
      h('div', { class: 'me-action-title' }, title),
      h('div', { class: 'me-action-desc tiny muted' }, desc),
    ),
    h('button', { type: 'button', class: `btn btn-sm ${btnClass}`, onclick: onClick }, btnText),
  );
}

function dataCard(ctx) {
  const fileInput = h('input', {
    type: 'file',
    accept: '.json,application/json',
    class: 'me-file-input',
    tabindex: '-1',
    'aria-hidden': 'true',
  });
  fileInput.addEventListener('change', () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = '';
    if (file) importDataFromFile(file, ctx);
  });

  return h(
    'div',
    { class: 'card card-pad me-card me-data-card' },
    h('div', { class: 'me-card-title' }, '数据管理'),
    actionRow({
      title: '清除行情缓存',
      desc: '删除本地缓存的报价、K 线与基金资料，下次进入页面会重新拉取。',
      btnText: '清除',
      onClick: clearMarketCache,
    }),
    actionRow({
      title: '重置模拟账户',
      desc: '清空模拟账户持仓、现金、委托与历史重演进度，学习记录保留。',
      btnText: '重置',
      onClick: () => resetSimAccount(ctx),
    }),
    actionRow({
      title: '导出数据',
      desc: '将学习记录、设置与模拟账户导出为 JSON 备份文件。',
      btnText: '导出',
      onClick: exportData,
    }),
    actionRow({
      title: '导入数据',
      desc: '从备份 JSON 恢复数据，同键数据将被覆盖。',
      btnText: '导入',
      onClick: () => {
        fileInput.value = '';
        fileInput.click();
      },
    }),
    actionRow({
      title: '重置全部',
      desc: '清空所有数据并恢复初始状态，无法撤销。',
      btnText: '重置',
      btnClass: 'me-btn-danger',
      onClick: () => resetAllData(ctx),
    }),
    fileInput,
  );
}

/* ---------- 渲染入口 ---------- */

/**
 * 渲染「我的」Tab。
 * @param {HTMLElement} root
 * @param {{rerender?:Function, navigate?:Function}} [ctx]
 */
export async function render(root, ctx = {}) {
  if (!root) return;
  const settings = getSettings();

  const versionEl = h('span', { class: 'v me-content-version' }, '读取中…');
  const page = h('div', { class: 'me-page' });
  page.appendChild(
    h(
      'div',
      { class: 'page-head' },
      h(
        'div',
        {},
        h('div', { class: 'page-title' }, '我的'),
        h('div', { class: 'page-sub' }, '偏好设置、规则说明与数据管理'),
      ),
    ),
  );
  page.appendChild(appInfoCard(versionEl));
  page.appendChild(h('div', { class: 'section-title' }, h('span', {}, '偏好设置')));
  page.appendChild(colorCard(settings, ctx));
  page.appendChild(goalCard(settings, ctx));
  page.appendChild(h('div', { class: 'section-title' }, h('span', {}, '规则说明')));
  page.appendChild(rulesCard());
  page.appendChild(h('div', { class: 'section-title' }, h('span', {}, '数据管理')));
  page.appendChild(dataCard(ctx));
  page.appendChild(h('div', { class: 'disclaimer' }, '来财 v1.0.0 · 本应用仅供投资教育，不构成任何投资建议'));
  root.appendChild(page);

  loadContentVersion().then((v) => {
    versionEl.textContent = String(v);
  });
}
