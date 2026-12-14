/**
 * 生成 sw.js 的预缓存清单（按当前文件内容哈希生成版本号）。
 * 用法：node scripts/gen_precache.mjs
 * CI 部署前会重新运行，保证缓存版本与文件一致。
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const root = decodeURIComponent(ROOT);

const INCLUDE_DIRS = ['css', 'js', 'content', 'icons'];
const INCLUDE_FILES = ['index.html', 'manifest.webmanifest'];
const EXCLUDE_RE = /(^|\/)(node_modules|\.git|scripts|tests)\//;

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, acc);
    else acc.push(full);
  }
  return acc;
}

const files = [];
for (const f of INCLUDE_FILES) {
  try {
    statSync(join(root, f));
    files.push(f);
  } catch {
    /* 文件不存在则跳过 */
  }
}
for (const d of INCLUDE_DIRS) {
  try {
    for (const full of walk(join(root, d))) {
      const rel = relative(root, full).split(sep).join('/');
      if (!EXCLUDE_RE.test(rel)) files.push(rel);
    }
  } catch {
    /* 目录不存在则跳过 */
  }
}
files.sort();

const hash = createHash('sha256');
for (const f of files) {
  hash.update(f);
  hash.update(readFileSync(join(root, f)));
}
const version = 'laicai-' + hash.digest('hex').slice(0, 10);

const precache = ['./', ...files.map((f) => './' + f)];

const sw = `/* 由 scripts/gen_precache.mjs 自动生成，请勿手改 */
const VERSION = ${JSON.stringify(version)};
const PRECACHE = ${JSON.stringify(precache, null, 2)};

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(PRECACHE.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // 只接管同源静态资源；行情接口等跨域请求交给页面自己的数据层缓存
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          const copy = resp.clone();
          caches.open(VERSION).then((c) => c.put('./index.html', copy)).catch(() => {});
          return resp;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;
      return fetch(req)
        .then((resp) => {
          if (resp && resp.ok) {
            const copy = resp.clone();
            caches.open(VERSION).then((c) => c.put(req, copy)).catch(() => {});
          }
          return resp;
        })
        .catch(() => caches.match('./index.html'));
    })
  );
});
`;

writeFileSync(join(root, 'sw.js'), sw, 'utf8');
console.log(`sw.js generated: ${version}, ${files.length} precache entries`);
