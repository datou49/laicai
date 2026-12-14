/**
 * 轻量 DOM 工具：hyperscript、toast、底部弹出层、确认对话框
 */

/**
 * 创建元素。
 * h('div', { class: 'card', onclick: fn, dataset: { id: 'x' } }, child1, child2)
 * props: class, id, style(字符串或对象), dataset(对象), html(innerHTML), on*(事件)，其余作为 attribute
 */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  if (props && typeof props === 'object') {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class' || k === 'className') {
        el.className = Array.isArray(v) ? v.filter(Boolean).join(' ') : String(v);
      } else if (k === 'id') {
        el.id = v;
      } else if (k === 'style') {
        if (typeof v === 'string') el.style.cssText = v;
        else Object.assign(el.style, v);
      } else if (k === 'dataset') {
        for (const [dk, dv] of Object.entries(v)) {
          if (dv != null) el.dataset[dk] = String(dv);
        }
      } else if (k === 'html') {
        el.innerHTML = v;
      } else if (k.startsWith('on') && typeof v === 'function') {
        el.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (k === 'disabled' || k === 'checked' || k === 'selected' || k === 'multiple') {
        el[k] = Boolean(v);
      } else if (k === 'value') {
        el.value = v;
      } else {
        el.setAttribute(k, v === true ? '' : String(v));
      }
    }
  }
  appendChildren(el, children);
  return el;
}

function appendChildren(el, children) {
  for (const c of children) {
    if (c == null || c === false || c === true) continue;
    if (Array.isArray(c)) {
      appendChildren(el, c);
    } else if (c instanceof Node) {
      el.appendChild(c);
    } else {
      el.appendChild(document.createTextNode(String(c)));
    }
  }
}

function root(id) {
  let el = document.getElementById(id);
  if (!el) {
    el = document.createElement('div');
    el.id = id;
    document.body.appendChild(el);
  }
  return el;
}

/** 轻提示 */
export function toast(message, type = 'info', ms = 2200) {
  const r = root('toast-root');
  const el = h('div', { class: `toast toast-${type}`, role: 'status' }, String(message));
  r.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  const remove = () => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 220);
  };
  const timer = setTimeout(remove, ms);
  el.addEventListener('click', () => {
    clearTimeout(timer);
    remove();
  });
}

/**
 * 底部弹出层。content 为 Node 或 (close) => Node
 * 返回 { close, el }
 */
export function openSheet({ title = '', content, onClose } = {}) {
  const r = root('sheet-root');
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey);
    backdrop.classList.remove('show');
    sheet.classList.remove('show');
    setTimeout(() => {
      wrap.remove();
      if (typeof onClose === 'function') onClose();
    }, 200);
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  const body = h('div', { class: 'sheet-body' });
  const node = typeof content === 'function' ? content(close) : content;
  if (node) body.appendChild(node);
  const sheet = h(
    'div',
    { class: 'sheet', role: 'dialog', 'aria-modal': 'true' },
    h(
      'div',
      { class: 'sheet-head' },
      h('div', { class: 'sheet-title' }, title),
      h('button', { class: 'sheet-close icon-btn', 'aria-label': '关闭', onclick: close }, '✕'),
    ),
    body,
  );
  const backdrop = h('div', { class: 'sheet-backdrop', onclick: close });
  const wrap = h('div', { class: 'sheet-wrap' }, backdrop, sheet);
  r.appendChild(wrap);
  document.addEventListener('keydown', onKey);
  requestAnimationFrame(() => {
    backdrop.classList.add('show');
    sheet.classList.add('show');
  });
  return { close, el: sheet };
}

/** 确认对话框 -> Promise<boolean> */
export function confirmDialog({
  title = '确认操作',
  message = '',
  okText = '确定',
  cancelText = '取消',
  danger = false,
} = {}) {
  return new Promise((resolve) => {
    const r = root('modal-root');
    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      document.removeEventListener('keydown', onKey);
      wrap.classList.remove('show');
      setTimeout(() => wrap.remove(), 180);
      resolve(val);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') finish(false);
    };
    const wrap = h(
      'div',
      { class: 'modal-wrap' },
      h('div', { class: 'modal-backdrop', onclick: () => finish(false) }),
      h(
        'div',
        { class: 'modal', role: 'alertdialog', 'aria-modal': 'true' },
        h('div', { class: 'modal-title' }, title),
        message ? h('div', { class: 'modal-msg' }, message) : null,
        h(
          'div',
          { class: 'modal-actions' },
          h('button', { class: 'btn btn-ghost', onclick: () => finish(false) }, cancelText),
          h('button', { class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, onclick: () => finish(true) }, okText),
        ),
      ),
    );
    r.appendChild(wrap);
    document.addEventListener('keydown', onKey);
    requestAnimationFrame(() => wrap.classList.add('show'));
  });
}

/** 加载中占位 */
export function spinner(label = '加载中…') {
  return h('div', { class: 'spinner-wrap' }, h('span', { class: 'spinner' }), h('span', { class: 'muted' }, label));
}

/** 空状态 */
export function emptyState({ icon = '📭', title = '', desc = '', action = null } = {}) {
  return h(
    'div',
    { class: 'empty' },
    h('div', { class: 'empty-icon' }, icon),
    title ? h('div', { class: 'empty-title' }, title) : null,
    desc ? h('div', { class: 'empty-desc' }, desc) : null,
    action
      ? h('button', { class: 'btn btn-soft btn-sm', onclick: action.onClick }, action.text)
      : null,
  );
}
