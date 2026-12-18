// オフライン翻訳の実機相当テスト（本物のモデルをダウンロードする。ネット接続が必要）。
// CI（.github/workflows/check.yml）で vendor/ を取得したうえで実行する。
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW || 'playwright-core');
const URL_ = process.env.APP_URL || 'http://localhost:8123/index.html';

const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log(`  [console.${m.type()}] ${m.text()}`); });

await page.goto(URL_);
await page.waitForSelector('#pad');
assert.ok(await page.evaluate(() => fetch('vendor/manifest.json').then((r) => r.json()).then((m) => m.transformers)), 'vendor に Transformers.js がある');

async function prepare(lang) {
  await page.selectOption('#tr-lang', lang);
  await page.waitForSelector('#tr-prep', { state: 'visible' });
  const t0 = Date.now();
  await page.click('#btn-tr-prep');
  let last = '';
  const timer = setInterval(async () => {
    const p = await page.locator('#tr-prog').textContent().catch(() => '');
    if (p && p !== last) { last = p; }
  }, 1000);
  await page.waitForSelector('#tr-prep', { state: 'hidden', timeout: 15 * 60 * 1000 });
  clearInterval(timer);
  console.log(`✔ ${lang}: オフライン翻訳を準備（${((Date.now() - t0) / 1000).toFixed(0)} 秒、最後の表示: ${last || '-'}）`);
}

await page.click('#btn-tr');
await prepare('en');
await prepare('fr');
const cached = await page.evaluate(async () => {
  const c = await caches.open('transformers-cache');
  const keys = await c.keys();
  let total = 0;
  const files = [];
  for (const k of keys) {
    const b = await (await c.match(k)).blob();
    total += b.size;
    files.push(`${k.url.replace('https://huggingface.co/', '')} ${(b.size / 1e6).toFixed(1)}MB`);
  }
  return { total, files };
});
console.log(`  モデルのキャッシュ合計: ${(cached.total / 1e6).toFixed(0)} MB`);
cached.files.forEach((f) => console.log(`   - ${f}`));
await page.click('#btn-tr'); // いったんオフ

// オフラインにして日本語の文章を用意
await ctx.setOffline(true);
await page.evaluate(() => new Promise((res) => {
  const req = indexedDB.open('handwriting-memo', 1);
  req.onsuccess = () => {
    const t = req.result.transaction('notes', 'readwrite');
    const mk = (id, text) => ({ id, type: 'text', text, candidates: [text], status: 'done', edited: false, strokes: [], bbox: { x: 0, y: 0, w: 40, h: 40 } });
    const segments = [mk('a', '今日は天気がいいです。'), { id: 'br', type: 'br' }, mk('b', '明日パリに行きます。')];
    t.objectStore('notes').put({ id: 'off', version: 2, title: '', font: 'noto-sans-jp', cloud: false, segments, pad: [], createdAt: 1, updatedAt: Date.now() + 1e6 });
    t.oncomplete = res;
  };
}));
await page.reload(); // Service Worker から読み込まれる
await ctx.setOffline(false);
await ctx.setOffline(true);
await page.waitForFunction(() => !navigator.onLine);
await page.waitForFunction(() => document.querySelectorAll('#doc .seg').length === 3);

async function translateOffline(lang) {
  const t0 = Date.now();
  if (!(await page.locator('#tr-pane').isVisible())) await page.click('#btn-tr');
  await page.selectOption('#tr-lang', lang);
  await page.waitForFunction(() => document.querySelector('#tr-engine').textContent.includes('端末内')
    && [...document.querySelectorAll('#tr-out p')].every((p) => p.textContent.trim() && p.textContent !== '…'), null, { timeout: 5 * 60 * 1000 });
  const lines = await page.locator('#tr-out p').allTextContents();
  const engine = await page.locator('#tr-engine').textContent();
  console.log(`✔ オフラインで ${lang} に翻訳（${((Date.now() - t0) / 1000).toFixed(1)} 秒, ${engine}）: ${JSON.stringify(lines)}`);
  assert.match(engine, /端末内/);
  for (const l of lines) assert.doesNotMatch(l, /[\u3040-\u30ff\u4e00-\u9fff]/, '日本語が残っていない');
  return lines;
}
const fr = await translateOffline('fr');
const en = await translateOffline('en');
assert.notDeepEqual(fr, en);

assert.deepEqual(errors, []);
console.log('✔ コンソールエラーなし');
await browser.close();
