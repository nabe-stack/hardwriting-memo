// 公開サイトでの動作確認（本物の API を使う）。使い方: APP_URL=<公開 URL> node tests/live-check.mjs
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium, webkit, devices } = require(process.env.PW || 'playwright-core');
const URL_ = process.env.APP_URL || 'https://nabe-stack.github.io/hardwriting-memo/';

// オフライン用ファイルがすべて取得できるか
const base = new URL('vendor/', URL_);
const manifest = await (await fetch(new URL('manifest.json', base))).json();
const bad = [];
for (const f of manifest.files) {
  const r = await fetch(new URL(f, base), { method: 'HEAD' });
  if (!r.ok) bad.push(`${r.status} ${f}`);
}
console.log(`vendor: ${manifest.files.length} files, failed ${bad.length}`);
bad.slice(0, 20).forEach((b) => console.log('  ', b));

for (const [name, engine, opts] of [['iPad (WebKit)', webkit, { ...devices['iPad (gen 7) landscape'] }], ['Desktop Chrome', chromium, { viewport: { width: 1180, height: 820 } }]]) {
  console.log(`===== ${name}`);
  const browser = await engine.launch();
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message));
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) console.log(`  [console.${m.type()}]`, m.text().slice(0, 300)); });
  page.on('requestfailed', (r) => console.log('  [requestfailed]', r.url().slice(0, 120), r.failure()?.errorText));
  page.on('response', (r) => { if (/transliterate|inputtools|translate/.test(r.url())) console.log(`  [response] ${r.status()} ${r.url().slice(0, 100)}`); });
  await page.goto(URL_);
  await page.waitForSelector('#pad');
  console.log('  btn-kanji:', await page.locator('#btn-kanji').count(), ' setting:', await page.locator('#kanji').count());
  // 認識済みのひらがなを用意して変換
  await page.evaluate(() => new Promise((res) => {
    const req = indexedDB.open('handwriting-memo', 1);
    req.onsuccess = () => {
      const t = req.result.transaction('notes', 'readwrite');
      const mk = (id, text) => ({ id, type: 'text', text, candidates: [text], status: 'done', edited: false, strokes: [{ id: id + 's', width: 4, color: '#000', points: [[0, 0, 0, .5], [40, 40, 5, .5]] }], bbox: { x: 0, y: 0, w: 40, h: 40 } });
      t.objectStore('notes').put({ id: 'live', version: 2, title: '', font: 'noto-sans-jp', cloud: false, segments: [mk('a', 'きょうは'), mk('b', 'いいてんき')], pad: [], createdAt: 1, updatedAt: Date.now() + 1e9 });
      t.oncomplete = res;
    };
  }));
  await page.reload();
  await page.waitForSelector('#doc .seg');
  await page.click('#btn-kanji');
  await page.waitForTimeout(4000);
  console.log('  doc:', JSON.stringify(await page.locator('#doc .seg').allTextContents()), ' status:', await page.locator('#status').textContent());
  // 自動変換（3 秒）
  await page.evaluate(() => new Promise((res) => {
    const req = indexedDB.open('handwriting-memo', 1);
    req.onsuccess = () => {
      const t = req.result.transaction('notes', 'readwrite');
      const mk = (id, text) => ({ id, type: 'text', text, candidates: [text], status: 'pending', edited: false, strokes: [{ id: id + 's', width: 4, color: '#000', points: [[0, 0, 0, .5], [40, 40, 5, .5], [80, 0, 9, .5]] }], bbox: { x: 0, y: 0, w: 80, h: 40 } });
      t.objectStore('notes').put({ id: 'live2', version: 2, title: '', font: 'noto-sans-jp', cloud: false, segments: [mk('c', '')], pad: [], createdAt: 1, updatedAt: Date.now() + 2e9 });
      t.oncomplete = res;
    };
  }));
  await page.reload();
  await page.waitForTimeout(8000);
  console.log('  auto (pending→認識→変換):', JSON.stringify(await page.locator('#doc .seg').allTextContents()), ' status:', await page.locator('#status').textContent());
  await browser.close();
}
