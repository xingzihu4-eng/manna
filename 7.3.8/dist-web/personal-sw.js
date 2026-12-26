/**
 * 同行读经个人版 PWA Service Worker (v7.3.8)
 * - 圣经分卷 JSON (./data/bible/*.json) 采用 Cache-First 永久缓存策略，弱网/离线秒开
 * - 霞鹜文楷与思源宋体 WebFont 分片采用 Cache-First 离线持久化缓存
 * - 核心应用壳资源 (HTML/CSS/JS) 采用 Network-First + 忽略查询参数缓存兜底策略，兼顾及时更新与离线可用
 */
const SHELL_CACHE = 'tongxing-personal-shell-738';
const BIBLE_CACHE = 'tongxing-personal-bible-v17';
const FONT_CACHE = 'tongxing-personal-fonts-v1';

const PRECACHE_SHELL = [
  './',
  './index.html',
  './personal.html',
  './personal.manifest.json',
  './personal/apple-touch-icon.png',
  './personal/personal.css',
  './personal/personal-app.js',
  './personal/books-meta.js',
  './personal/books-id-migration.js',
  './personal/text-annotator.js',
  './personal/immersive-bar.js',
  './personal/scroll-lock.js',
  './personal/books-library.js',
  './personal/books-view.js',
  './personal/storage.js',
  './personal/bible-db.js',
  './personal/plan-catalog.js',
  './personal/preset-plans-data.js',
  './personal/plan-methods.js',
  './personal/plan-engine.js',
  './personal/reader-view.js',
  './personal/schedule-viewer.js',
  './personal/share-card.js',
  './personal/qr-share.js',
  './personal/excel-plan-importer.js',
  './personal/report-exporter.js',
  './personal/vendor/mini-xlsx.js',
  './personal/vendor/qrcode.js',
  './personal/vendor/jsqr.js',
  './personal/vendor/lz-string.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    Promise.all([
      caches.open(SHELL_CACHE).then((cache) => cache.addAll(PRECACHE_SHELL).catch(() => {})),
      caches
        .open(BIBLE_CACHE)
        .then((cache) => cache.addAll(['./data/bible/nt-ot-quotes.json', './data/bible/index.json']).catch(() => {}))
    ]).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (k) =>
                k.startsWith('tongxing-personal-') &&
                k !== SHELL_CACHE &&
                k !== BIBLE_CACHE &&
                k !== FONT_CACHE
            )
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // 跨源字体缓存：霞鹜文楷 + 思源宋体(Noto Serif SC / Noto Serif CJK) 双国内源 WebFont 分片，首次加载后离线可用
  if (
    (url.hostname === 'cdn.jsdelivr.net' && url.pathname.includes('lxgw-wenkai-screen-webfont')) ||
    url.hostname === 'fonts.loli.net' ||
    url.hostname === 'gstatic.loli.net' ||
    url.hostname === 'fontsapi.zeoseven.com'
  ) {
    event.respondWith(
      caches.open(FONT_CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        try {
          const resp = await fetch(req);
          if (resp && (resp.ok || resp.type === 'opaque')) {
            cache.put(req, resp.clone());
          }
          return resp;
        } catch (err) {
          return hit || Response.error();
        }
      })
    );
    return;
  }

  if (url.origin !== self.location.origin) return;

  // 圣经经文数据分卷 JSON：优先读缓存，无缓存再拉取并存入缓存，弱网失败回退忽略参数的旧缓存
  if (url.pathname.includes('/data/bible/') || url.pathname.includes('/data/books/')) {
    event.respondWith(
      caches.open(BIBLE_CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        try {
          const resp = await fetch(req);
          if (resp.ok) cache.put(req, resp.clone());
          return resp;
        } catch (err) {
          const fallback = await cache.match(req, { ignoreSearch: true });
          if (fallback) return fallback;
          throw err;
        }
      })
    );
    return;
  }

  // 个人版页面与模块脚本：优先走网络，断网时无感切换缓存（支持 ignoreSearch 兜底）
  if (
    url.pathname === '/' ||
    url.pathname.endsWith('/index.html') ||
    url.pathname.endsWith('/personal.html') ||
    url.pathname.endsWith('/personal.manifest.json') ||
    url.pathname.includes('/personal/')
  ) {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          if (resp.ok) {
            const copy = resp.clone();
            caches.open(SHELL_CACHE).then((c) => c.put(req, copy));
          }
          return resp;
        })
        .catch(() => caches.match(req, { ignoreSearch: true }))
    );
  }
});
