// オフライン対応用の Service Worker。
// アプリ本体はネット優先（更新をすぐ反映）、vendor とフォントはキャッシュ優先。
const VERSION = 'v6';
const APP_CACHE = `app-${VERSION}`;
const ASSET_CACHE = 'assets-v1';

const APP_FILES = [
  './', 'index.html', 'manifest.webmanifest',
  'src/style.css', 'src/app.js', 'src/ink.js', 'src/grouping.js', 'src/store.js',
  'src/cloud.js', 'src/fonts.js', 'src/recognizers.js', 'src/doc.js',
  'src/translate.js', 'src/translate-worker.js', 'src/kanji.js', 'src/kanji-core.js', 'src/speech.js', 'src/voice-input.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const app = await caches.open(APP_CACHE);
    await app.addAll(APP_FILES);
    // オフライン用ファイル（scripts/fetch-vendor.sh で取得したもの）をまとめてキャッシュ
    try {
      const res = await fetch('vendor/manifest.json', { cache: 'no-store' });
      if (res.ok) {
        const manifest = await res.clone().json();
        const assets = await caches.open(ASSET_CACHE);
        await assets.put('vendor/manifest.json', res);
        const files = manifest.files.map((f) => `vendor/${f}`);
        // 一部が失敗しても残りは保存する（失敗したまとまりは 1 つずつ 2 回まで試す）
        const failed = [];
        for (let i = 0; i < files.length; i += 40) {
          const batch = files.slice(i, i + 40);
          try {
            await assets.addAll(batch);
          } catch {
            for (const f of batch) {
              if (await assets.match(f)) continue;
              try { await assets.add(f); } catch {
                try { await assets.add(f); } catch { failed.push(f); }
              }
            }
          }
        }
        if (failed.length) console.warn(`vendor のキャッシュに失敗: ${failed.length} 件`, failed.slice(0, 5));
      }
    } catch (e) {
      console.warn('vendor のキャッシュに失敗', e);
    }
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('app-') && key !== APP_CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

const isAsset = (url) =>
  (url.origin === location.origin && url.pathname.includes('/vendor/')) ||
  url.hostname === 'fonts.googleapis.com' ||
  url.hostname === 'fonts.gstatic.com';

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return; // 認識 API（POST）はそのまま通す
  const url = new URL(req.url);

  if (isAsset(url)) {
    event.respondWith((async () => {
      const cache = await caches.open(ASSET_CACHE);
      const hit = await cache.match(req, { ignoreSearch: url.origin === location.origin });
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
      return res;
    })());
    return;
  }

  if (url.origin === location.origin) {
    event.respondWith((async () => {
      const cache = await caches.open(APP_CACHE);
      try {
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      } catch {
        return (await cache.match(req, { ignoreSearch: true })) ||
          (req.mode === 'navigate' ? cache.match('index.html') : Response.error());
      }
    })());
  }
});
