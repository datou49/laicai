/**
 * 来财 · 应用外壳：底部 Tab 导航、路由、错误边界、PWA 注册
 */
import { store } from './core/store.js';
import { onNavigate, takeParams } from './core/nav.js';
import { h, toast } from './ui/dom.js';

const TABS = [
  { id: 'learn', label: '学习', icon: 'learn' },
  { id: 'sim', label: '模拟', icon: 'sim' },
  { id: 'review', label: '复盘', icon: 'review' },
  { id: 'me', label: '我的', icon: 'me' },
];

const MODULES = {
  learn: () => import('./ui/learn.js'),
  sim: () => import('./ui/sim.js'),
  review: () => import('./ui/review.js'),
  me: () => import('./ui/me.js'),
};

const ICONS = {
  learn: '<svg viewBox="0 0 24 24"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5"/><path d="M8 7.5h8M8 11h5"/></svg>',
  sim: '<svg viewBox="0 0 24 24"><path d="M4 19V5"/><path d="M4 19h16"/><path d="M8 15l3.5-4 3 2.5L19 8"/><path d="M19 8v4M19 8h-4"/></svg>',
  review: '<svg viewBox="0 0 24 24"><path d="M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v16l-4-3-4 3-4-3-4 3z"/><path d="M8.5 8h7M8.5 12h5"/></svg>',
  me: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c1.2-3.6 4-5.5 7.5-5.5s6.3 1.9 7.5 5.5"/></svg>',
};

const view = document.getElementById('view');
const tabbar = document.getElementById('tabbar');

let currentTab = null;
let currentMod = null;
let renderToken = 0;

function applySettings() {
  const settings = store.get('settings', { colorMode: 'auto', dailyGoalMin: 12 }) || {};
  const mode = ['auto', 'cn', 'us'].includes(settings.colorMode) ? settings.colorMode : 'auto';
  document.body.dataset.updown = mode;
}

function buildTabbar() {
  tabbar.innerHTML = '';
  for (const t of TABS) {
    const btn = h(
      'button',
      {
        class: 'tabbar-item',
        type: 'button',
        'aria-label': t.label,
        dataset: { tab: t.id },
        onclick: () => navigate(t.id),
      },
      h('span', { html: ICONS[t.icon], style: 'display:inline-flex' }),
      h('span', {}, t.label),
    );
    tabbar.appendChild(btn);
  }
}

function markActive(tab) {
  for (const el of tabbar.querySelectorAll('.tabbar-item')) {
    el.classList.toggle('active', el.dataset.tab === tab);
  }
}

async function unmountCurrent() {
  if (currentMod && typeof currentMod.unmount === 'function') {
    try {
      currentMod.unmount();
    } catch (e) {
      console.warn('[app] unmount error', e);
    }
  }
  currentMod = null;
}

async function navigate(tab, params = null) {
  if (!MODULES[tab]) tab = 'learn';
  currentTab = tab;
  markActive(tab);
  try {
    history.replaceState(null, '', `#/${tab}`);
  } catch {
    /* ignore */
  }
  const token = ++renderToken;
  await unmountCurrent();
  view.innerHTML = '';
  const ctx = {
    navigate,
    rerender: () => renderTab(tab),
  };
  try {
    const mod = await MODULES[tab]();
    if (token !== renderToken) return;
    currentMod = mod;
    if (typeof mod.render !== 'function') throw new Error('视图模块缺少 render()');
    await mod.render(view, ctx);
  } catch (e) {
    if (token !== renderToken) return;
    console.error('[app] render error', e);
    view.innerHTML = '';
    view.appendChild(
      h(
        'div',
        { class: 'card card-pad mt-16 text-center' },
        h('div', { style: 'font-size:34px' }, '🛠️'),
        h('div', { class: 'bold mt-8' }, '页面加载出错了'),
        h('div', { class: 'small muted mt-4' }, String(e?.message || e)),
        h(
          'button',
          { class: 'btn btn-primary btn-sm mt-12', onclick: () => renderTab(tab) },
          '重试',
        ),
      ),
    );
  }
}

async function renderTab(tab) {
  const token = ++renderToken;
  markActive(tab);
  await unmountCurrent();
  view.innerHTML = '';
  const ctx = {
    navigate,
    rerender: () => renderTab(tab),
  };
  try {
    const mod = await MODULES[tab]();
    if (token !== renderToken) return;
    currentMod = mod;
    await mod.render(view, ctx);
  } catch (e) {
    if (token !== renderToken) return;
    console.error('[app] render error', e);
    toast('页面加载出错了', 'error');
    view.innerHTML = '';
    view.appendChild(
      h(
        'div',
        { class: 'card card-pad mt-16 text-center' },
        h('div', { style: 'font-size:34px' }, '🛠️'),
        h('div', { class: 'bold mt-8' }, '页面加载出错了'),
        h('div', { class: 'small muted mt-4' }, String(e?.message || e)),
        h('button', { class: 'btn btn-primary btn-sm mt-12', onclick: () => renderTab(tab) }, '重试'),
      ),
    );
  }
}

function boot() {
  applySettings();
  buildTabbar();
  store.on('settings', () => applySettings());
  onNavigate((tab, params) => navigate(tab, params));
  window.addEventListener('hashchange', () => {
    const t = (location.hash || '').replace(/^#\/?/, '');
    if (TABS.some((x) => x.id === t) && t !== currentTab) navigate(t);
  });
  const hashTab = (location.hash || '').replace(/^#\/?/, '');
  const initial = TABS.some((t) => t.id === hashTab) ? hashTab : 'learn';
  navigate(initial);
}

boot();

// 给 Android 外壳用的系统返回键处理：优先关闭弹层/关卡，其次回到学习页，返回 false 表示交给系统退出应用
if (typeof window !== 'undefined') {
  window.__laicaiBack = function () {
    try {
      const modals = document.querySelectorAll('.modal-wrap');
      if (modals.length) {
        modals[modals.length - 1].querySelector('.modal-actions .btn')?.click();
        return true;
      }
      const sheets = document.querySelectorAll('.sheet-wrap');
      if (sheets.length) {
        sheets[sheets.length - 1].querySelector('.sheet-backdrop')?.click();
        return true;
      }
      if (document.querySelector('.level-player')) {
        document.querySelector('.level-player .level-back')?.click();
        return true;
      }
      if (currentTab && currentTab !== 'learn') {
        navigate('learn');
        return true;
      }
    } catch (e) {
      console.warn('[app] back handler error', e);
    }
    return false;
  };
}

// PWA Service Worker 注册（仅 https / localhost）
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('[sw] register failed', e));
  });
}
