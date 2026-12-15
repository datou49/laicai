/* 由 scripts/gen_precache.mjs 自动生成，请勿手改 */
const VERSION = "laicai-539befd810";
const PRECACHE = [
  "./",
  "./content/levels/fund-01.md",
  "./content/levels/fund-02.md",
  "./content/levels/fund-03.md",
  "./content/levels/stock-01.md",
  "./content/levels/stock-02.md",
  "./content/levels/stock-03.md",
  "./content/levels/us-01.md",
  "./content/manifest.json",
  "./content/replay/cn-2015-crash.json",
  "./content/replay/cn-2024-924.json",
  "./content/replay/us-2020-covid.json",
  "./css/app.css",
  "./css/learn.css",
  "./css/me.css",
  "./css/review.css",
  "./css/sim.css",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./icons/icon.svg",
  "./index.html",
  "./js/app.js",
  "./js/content/loader.js",
  "./js/content/parser.js",
  "./js/core/nav.js",
  "./js/core/store.js",
  "./js/core/util.js",
  "./js/data/api.js",
  "./js/data/catalog.js",
  "./js/sim/config.js",
  "./js/sim/engine.js",
  "./js/sim/replay.js",
  "./js/ui/chart.js",
  "./js/ui/dom.js",
  "./js/ui/learn.js",
  "./js/ui/me.js",
  "./js/ui/review.js",
  "./js/ui/sim.js",
  "./manifest.webmanifest"
];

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
