/**
 * 轻量本地存储（localStorage，命名空间 laicai:），带订阅与导入导出。
 */
const PREFIX = 'laicai:';

const listeners = new Map(); // key -> Set<cb>

function memoryFallback() {
  if (!globalThis.__laicaiMemStore) globalThis.__laicaiMemStore = new Map();
  return globalThis.__laicaiMemStore;
}

function hasLocalStorage() {
  try {
    return typeof window !== 'undefined' && typeof localStorage !== 'undefined' && localStorage !== null;
  } catch {
    return false;
  }
}

function rawGet(k) {
  try {
    return hasLocalStorage() ? localStorage.getItem(k) : memoryFallback().get(k) ?? null;
  } catch {
    return memoryFallback().get(k) ?? null;
  }
}

function rawSet(k, v) {
  try {
    if (hasLocalStorage()) {
      localStorage.setItem(k, v);
      return;
    }
  } catch {
    // 存储满或隐私模式，降级到内存
  }
  memoryFallback().set(k, v);
}

function rawRemove(k) {
  try {
    if (hasLocalStorage()) localStorage.removeItem(k);
  } catch {
    /* ignore */
  }
  memoryFallback().delete(k);
}

function rawKeys() {
  const keys = new Set(memoryFallback().keys());
  try {
    if (hasLocalStorage()) {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k) keys.add(k);
      }
    }
  } catch {
    /* ignore */
  }
  return [...keys];
}

function emit(key, value) {
  for (const set of [listeners.get(key), listeners.get('*')]) {
    if (!set) continue;
    for (const cb of set) {
      try {
        cb(value, key);
      } catch (e) {
        console.error('[store] listener error', e);
      }
    }
  }
}

export const store = {
  get(key, fallback = null) {
    const raw = rawGet(PREFIX + key);
    if (raw == null) return fallback;
    try {
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  },

  set(key, value) {
    rawSet(PREFIX + key, JSON.stringify(value));
    emit(key, value);
    return value;
  },

  update(key, fn, fallback = null) {
    const cur = store.get(key, fallback);
    const next = fn(cur);
    store.set(key, next);
    return next;
  },

  remove(key) {
    rawRemove(PREFIX + key);
    emit(key, null);
  },

  on(key, cb) {
    if (!listeners.has(key)) listeners.set(key, new Set());
    listeners.get(key).add(cb);
    return () => {
      listeners.get(key)?.delete(cb);
    };
  },

  /** 导出所有 laicai: 键值 */
  exportAll() {
    const out = {};
    for (const k of rawKeys()) {
      if (!k.startsWith(PREFIX)) continue;
      const raw = rawGet(k);
      try {
        out[k.slice(PREFIX.length)] = JSON.parse(raw);
      } catch {
        out[k.slice(PREFIX.length)] = raw;
      }
    }
    return out;
  },

  /** 导入（覆盖同键） */
  importAll(obj) {
    if (!obj || typeof obj !== 'object') throw new Error('导入数据格式不正确');
    for (const [k, v] of Object.entries(obj)) {
      if (k === '*') continue;
      rawSet(PREFIX + k, JSON.stringify(v));
      emit(k, v);
    }
  },

  /** 清空所有 laicai: 键 */
  resetAll() {
    for (const k of rawKeys()) {
      if (k.startsWith(PREFIX)) rawRemove(k);
    }
    emit('*', null);
  },

  keys() {
    return rawKeys()
      .filter((k) => k.startsWith(PREFIX))
      .map((k) => k.slice(PREFIX.length));
  },
};
