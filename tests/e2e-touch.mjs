// タッチ操作の確認（長押しドラッグ・スクロール・タップ）。使い方は e2e.mjs と同じ。
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW || 'playwright-core');
const URL_ = process.env.APP_URL || 'http://localhost:8123/index.html';

const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ contentType: 'text/css', body: '' }));
await page.goto(URL_);
await page.waitForSelector('#pad');

// スクロールが必要な長さの文章を用意する
await page.evaluate(() => new Promise((res) => {
  const req = indexedDB.open('handwriting-memo', 1);
  req.onsuccess = () => {
    const t = req.result.transaction('notes', 'readwrite');
    const mk = (id, text) => ({
      id, type: 'text', text, candidates: [text], status: 'done', edited: false,
      strokes: [{ id: `${id}s`, width: 4, color: '#000', points: [[0, 0, 0, 0.5], [40, 40, 5, 0.5]] }],
      bbox: { x: 0, y: 0, w: 40, h: 40 },
    });
    const segments = Array.from({ length: 60 }, (_, i) => mk(`g${i}`, `Word${i} `));
    t.objectStore('notes').put({ id: 'nt', version: 2, title: '', font: 'noto-sans-jp', cloud: false, segments, pad: [], createdAt: 1, updatedAt: Date.now() });
    t.oncomplete = res;
  };
}));
await page.reload();
await page.waitForFunction(() => document.querySelectorAll('#doc .seg').length === 60);

const cdp = await ctx.newCDPSession(page);
const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
const order = () => page.evaluate(() => [...document.querySelectorAll('#doc .seg')].slice(0, 3).map((e) => e.textContent.trim()).join(','));
const scrollTop = () => page.evaluate(() => document.querySelector('#doc-area').scrollTop);

// 1) 素早くなぞる → スクロール（並べ替えない）
let b = await page.locator('#doc .seg').nth(30).boundingBox();
await touch('touchStart', b.x + 5, b.y + 5);
for (let i = 1; i <= 8; i++) await touch('touchMove', b.x + 5, b.y + 5 - i * 15);
await touch('touchEnd');
await page.waitForTimeout(100);
assert.equal(await order(), 'Word0,Word1,Word2');
assert.ok(await page.locator('#fix-pop').isHidden());
assert.ok((await scrollTop()) > 0, 'スクロールする');
console.log('✔ 指で素早く動かすとスクロールになり、並べ替えない');

// 2) 長押し → ドラッグで並べ替え（スクロールしない）
await page.evaluate(() => { document.querySelector('#doc-area').scrollTop = 0; });
b = await page.locator('#doc .seg').first().boundingBox();
const t2 = await page.locator('#doc .seg').nth(2).boundingBox();
await touch('touchStart', b.x + 5, b.y + b.height / 2);
await page.waitForTimeout(450);
for (let i = 1; i <= 10; i++) await touch('touchMove', b.x + 5 + ((t2.x + t2.width - 3 - b.x - 5) * i) / 10, b.y + b.height / 2);
await touch('touchEnd');
await page.waitForTimeout(100);
assert.equal(await order(), 'Word1,Word2,Word0');
assert.equal(await scrollTop(), 0);
console.log('✔ 長押ししてからドラッグすると並べ替えられる');

// 3) タップ → 修正画面
b = await page.locator('#doc .seg').first().boundingBox();
await touch('touchStart', b.x + 5, b.y + 5);
await touch('touchEnd');
await page.waitForTimeout(100);
assert.ok(await page.locator('#fix-pop').isVisible());
console.log('✔ 指でタップすると修正画面が開く');

assert.deepEqual(errors, []);
await browser.close();
