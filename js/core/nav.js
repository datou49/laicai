/**
 * Tab 间跳转与参数传递
 */
let handler = null;
let pending = null; // { tab, params }

export function onNavigate(fn) {
  handler = fn;
}

export function navigate(tab, params = null) {
  pending = { tab, params };
  if (handler) handler(tab, params);
}

/** 目标 Tab 渲染时取走属于它的跳转参数 */
export function takeParams(tab) {
  if (pending && pending.tab === tab) {
    const p = pending.params;
    pending = null;
    return p;
  }
  return null;
}
