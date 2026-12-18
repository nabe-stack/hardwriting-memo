// ブラウザでの動作確認（Playwright）。Google 認識 API はモックする。
// 使い方: python3 -m http.server 8123 を起動した状態で  PW=<playwright-core のパス> node tests/e2e.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW || 'playwright-core');
const URL_ = process.env.APP_URL || 'http://localhost:8123/index.html';

const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
const page = await browser.newPage({ viewport: { width: 1180, height: 820 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

let calls = 0;
let lastBody;
await page.route('https://inputtools.google.com/**', async (route) => {
  calls++;
  lastBody = JSON.parse(route.request().postData());
  const n = lastBody.requests[0].ink.length;
  const cands = n >= 2 ? ['こんにちは', 'こんにちわ', 'Hello'] : ['あ', 'お'];
  await route.fulfill({ contentType: 'application/json', body: JSON.stringify(['SUCCESS', [['id', cands, [], {}]]]) });
});
await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ contentType: 'text/css', body: '' }));

await page.goto(URL_);
await page.waitForSelector('#ink');

async function stroke(x0, y0, x1, y1) {
  const box = await page.locator('#ink').boundingBox();
  await page.mouse.move(box.x + x0, box.y + y0);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(box.x + x0 + ((x1 - x0) * i) / 8, box.y + y0 + ((y1 - y0) * i) / 8);
  await page.mouse.up();
}

// 1 行に 2 画書く → 自動変換
await stroke(100, 60, 130, 90);
await stroke(140, 60, 170, 90);
await page.waitForSelector('.blk.done', { timeout: 5000 });
assert.equal(await page.locator('.blk.done').first().textContent(), 'こんにちは');
assert.equal(calls, 1, '2 画は 1 回の認識にまとめられる');
assert.equal(lastBody.requests[0].language, 'ja');
console.log('✔ 書き終わると自動で変換される');

// 別の行に 1 画
await stroke(100, 200, 130, 230);
await page.waitForFunction(() => document.querySelectorAll('.blk.done').length === 2, null, { timeout: 5000 });
console.log('✔ 別の行は別のブロックとして変換される');

// フォント変更
await page.selectOption('#font', 'klee-one');
assert.match(await page.locator('.blk').first().evaluate((e) => e.style.fontFamily), /Klee One/);
console.log('✔ フォントのプリセットを切り替えられる');

// 修正: 候補から選ぶ
await page.click('[data-tool="fix"]');
await page.locator('.blk').first().click();
await page.locator('#fix-pop .cands button', { hasText: 'Hello' }).click();
assert.equal(await page.locator('.blk').first().textContent(), 'Hello');
console.log('✔ 認識候補から修正できる');

// ドラッグで移動（手書きと文字が一緒に動く）
const blk = page.locator('.blk').first();
const before = await blk.boundingBox();
const inkSum = () => page.evaluate(() => {
  const c = document.querySelector('#ink');
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height / 2).data;
  let sx = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0 && d[i] < 200 && d[i + 2] < 230) { sx += (i / 4) % c.width; n++; }
  return n ? sx / n : 0;
});
const inkX0 = await inkSum();
await page.mouse.move(before.x + 10, before.y + 10);
await page.mouse.down();
for (let i = 1; i <= 10; i++) await page.mouse.move(before.x + 10 + 30 * i, before.y + 10 + 10 * i);
await page.mouse.up();
const after = await blk.boundingBox();
assert.ok(Math.abs(after.x - before.x - 300) < 3 && Math.abs(after.y - before.y - 100) < 3, `文字が移動する ${JSON.stringify([before, after])}`);
assert.ok(await page.locator('#fix-pop').isHidden(), 'ドラッグでは修正画面を開かない');
assert.ok((await inkSum()) > inkX0 + 50, '手書きも一緒に移動する');
console.log('✔ ドラッグで行（手書き＋文字）を移動できる');

await page.click('#btn-undo');
const back = await page.locator('.blk').first().boundingBox();
assert.ok(Math.abs(back.x - before.x) < 1 && Math.abs(back.y - before.y) < 1);
console.log('✔ 移動を元に戻せる');

// 移動して保存 → 再読み込み後も位置が残る
await page.mouse.move(before.x + 10, before.y + 10);
await page.mouse.down();
await page.mouse.move(before.x + 110, before.y + 10, { steps: 5 });
await page.mouse.up();

// 手書きは残る（重ねモードでは薄く表示）
const inkPixels = await page.evaluate(() => {
  const c = document.querySelector('#ink');
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0 && d[i] < 120) n++;
  return n;
});
assert.ok(inkPixels > 0, '手書きのインクが残っている');
console.log('✔ 変換後も手書きが残る');
await page.click('[data-tool="pen"]');
await page.screenshot({ path: 'tests/screenshot.png' });
await page.click('[data-tool="fix"]');

// 保存 → 再読み込み
await page.waitForTimeout(800);
await page.reload();
await page.waitForFunction(() => document.querySelectorAll('.blk').length === 2, null, { timeout: 5000 });
assert.equal(await page.locator('.blk').first().textContent(), 'Hello');
assert.equal(await page.locator('#font').inputValue(), 'klee-one');
assert.ok(Math.abs((await page.locator('.blk').first().boundingBox()).x - before.x - 100) < 3, '移動後の位置が保存される');
assert.equal(await page.locator('#note-list li').count(), 1);
console.log('✔ 端末内（IndexedDB）に保存され、再読み込み後も残る');

// クラウド保存のフラグ
await page.check('#cloud');
await page.waitForTimeout(700);
assert.match(await page.locator('#note-list li .d').first().textContent(), /☁/);
console.log('✔ メモごとにクラウド保存の設定を記録できる');

// オフライン時（vendor なし）は分かりやすいエラーになる
await page.click('[data-tool="pen"]');
await page.context().setOffline(true);
await stroke(100, 400, 130, 430);
await page.waitForSelector('.blk.error', { timeout: 5000 });
assert.match(await page.locator('#status').textContent(), /オフライン/);
console.log('✔ オフラインで認識の準備がないときはエラーを表示する');
await page.context().setOffline(false);

// 元に戻す
await page.click('#btn-undo');
await page.waitForFunction(() => !document.querySelector('.blk.error'));
console.log('✔ 元に戻すで直前の 1 画を消せる');

// 新規メモ
await page.click('#btn-new');
await page.waitForFunction(() => document.querySelectorAll('.blk').length === 0, null, { timeout: 3000 });
assert.equal(await page.locator('#title').inputValue(), '');
console.log('✔ 新規メモを作れる');

assert.deepEqual(errors.filter((e) => !/Failed to load resource|vendor\/manifest/.test(e)), []);
console.log('✔ コンソールエラーなし');
await browser.close();
