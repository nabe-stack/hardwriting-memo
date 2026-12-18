// ブラウザでの動作確認（Playwright）。Google 認識 API はモックする。
// 使い方: python3 -m http.server 8123 を起動した状態で  PW=<playwright-core のパス> node tests/e2e.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW || 'playwright-core');
const URL_ = process.env.APP_URL || 'http://localhost:8123/index.html';

const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
// オフライン用ファイルが無い状態で確かめる（Service Worker を止め、manifest を 404 にする）
const context = await browser.newContext({ viewport: { width: 1180, height: 820 }, serviceWorkers: 'block' });
await context.route('**/vendor/manifest.json', (r) => r.fulfill({ status: 404, body: '' }));
await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(URL_).origin });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

let calls = 0;
await page.route('https://inputtools.google.com/**', async (route) => {
  calls++;
  const n = JSON.parse(route.request().postData()).requests[0].ink.length;
  const cands = n >= 2 ? ['Hello', 'Hallo', 'Hell0'] : ['World', 'Word'];
  await route.fulfill({ contentType: 'application/json', body: JSON.stringify(['SUCCESS', [['id', cands, [], {}]]]) });
});
await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ contentType: 'text/css', body: '' }));

const segTexts = () => page.locator('#doc .seg').allTextContents();
const docText = () => page.evaluate(() => [...document.querySelectorAll('#doc .seg')].map((e) => (e.classList.contains('br') ? '\n' : e.textContent)).join(''));
const padInk = () => page.evaluate(() => {
  const c = document.querySelector('#pad');
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0 && d[i] < 100) n++;
  return n;
});
async function stroke(x0, y0, x1, y1) {
  const box = await page.locator('#pad').boundingBox();
  await page.mouse.move(box.x + x0, box.y + y0);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(box.x + x0 + ((x1 - x0) * i) / 8, box.y + y0 + ((y1 - y0) * i) / 8);
  await page.mouse.up();
}
async function dragEl(locator, toX, toY) {
  const b = await locator.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(toX, toY, { steps: 10 });
  await page.mouse.up();
}

// --- 旧形式（ページ配置型）のメモが新しいレイアウトで開ける ---
await page.goto(URL_);
await page.waitForSelector('#pad');
await page.evaluate(() => new Promise((res, rej) => {
  const req = indexedDB.open('handwriting-memo', 1);
  req.onsuccess = () => {
    const t = req.result.transaction('notes', 'readwrite');
    const st = (id) => ({ id, width: 4, color: '#000', points: [[10, 10, 0, 0.5], [30, 30, 5, 0.5]] });
    t.objectStore('notes').put({
      id: 'old1', title: '', font: 'noto-sans-jp', cloud: false, pageH: 1700, createdAt: 1, updatedAt: Date.now(),
      strokes: [st('s1'), st('s2'), st('s3')],
      blocks: [
        { id: 'b2', strokeIds: ['s2'], bbox: { x: 0, y: 300, w: 50, h: 40 }, text: 'second', candidates: [], status: 'done' },
        { id: 'b1', strokeIds: ['s1'], bbox: { x: 0, y: 100, w: 50, h: 40 }, text: 'first', candidates: [], status: 'done' },
      ],
    });
    t.oncomplete = res; t.onerror = rej;
  };
}));
await page.reload();
await page.waitForFunction(() => document.querySelectorAll('#doc .seg').length === 3);
assert.equal(await docText(), 'first\nsecond');
assert.ok((await padInk()) > 0, 'どこにも属さない手書きは手書き欄に戻る');
console.log('✔ 旧形式のメモを新しいレイアウトで開ける');

await page.click('#btn-new');
await page.waitForFunction(() => document.querySelectorAll('#doc .seg').length === 0);

// --- 上下のレイアウト ---
const docBox = await page.locator('#doc-area').boundingBox();
const padBox = await page.locator('#pad-area').boundingBox();
assert.ok(docBox.y < padBox.y, '文章が上、手書き欄が下');
assert.ok(Math.abs(docBox.height / (docBox.height + padBox.height) - 0.4) < 0.03, '高さは 4:6');
console.log('✔ 上に文章、下に手書き欄（4:6）');

// --- 書く → 自動変換で文章に追加、手書き欄は空になる ---
await stroke(100, 60, 140, 110);
await stroke(150, 60, 190, 110);
await page.waitForFunction(() => document.querySelector('#doc .seg.done'), null, { timeout: 5000 });
assert.deepEqual(await segTexts(), ['Hello']);
assert.equal(calls, 1);
assert.equal(await padInk(), 0, '変換後、手書き欄は空になる');
console.log('✔ 書き終わると自動で変換され、文章の末尾に追加される');

await stroke(100, 60, 140, 110);
await page.waitForFunction(() => document.querySelectorAll('#doc .seg.done').length === 2, null, { timeout: 5000 });
await page.click('#btn-br');
await stroke(100, 60, 140, 110);
await page.waitForFunction(() => document.querySelectorAll('#doc .seg.done').length === 3, null, { timeout: 5000 });
assert.equal(await docText(), 'HelloWorld\nWorld');
console.log('✔ 続けて書くと後ろにつながり、改行ボタンで行を変えられる');

// --- タップ → 元の手書きと候補を表示、候補で修正 ---
await page.locator('#doc .seg').first().click();
assert.ok(await page.locator('#fix-pop').isVisible());
const thumb = await page.locator('#fix-ink').boundingBox();
assert.ok(thumb.width > 20 && thumb.height > 20, '元の手書きを表示');
await page.locator('#fix-pop .cands button', { hasText: 'Hallo' }).click();
assert.equal(await docText(), 'HalloWorld\nWorld');
await page.click('#btn-undo');
assert.equal(await docText(), 'HelloWorld\nWorld');
console.log('✔ タップで元の手書きと候補を表示して修正でき、元に戻せる');

// --- ドラッグで並べ替え ---
const last = await page.locator('#doc .seg').nth(3).boundingBox();
await dragEl(page.locator('#doc .seg').first(), last.x + last.width - 2, last.y + last.height / 2);
assert.equal(await docText(), 'World\nWorldHello');
assert.ok(await page.locator('#fix-pop').isHidden(), 'ドラッグでは修正画面を開かない');
await page.click('#btn-undo');
assert.equal(await docText(), 'HelloWorld\nWorld');
console.log('✔ ドラッグで並べ替えでき、元に戻せる');

// --- 変換の取り消しで手書き欄に戻る ---
await page.click('#btn-undo'); // 3 つ目の World の変換
assert.equal(await docText(), 'HelloWorld\n');
assert.ok((await padInk()) > 0);
await page.click('#btn-clear');
assert.equal(await padInk(), 0);
console.log('✔ 元に戻すで変換前の手書きに戻せる。クリアで手書き欄を消せる');

// --- コピー ---
await page.click('#btn-copy');
assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'HelloWorld\n');
console.log('✔ 文章をコピーできる');

// --- 境界線で比率変更（保存される） ---
const div = await page.locator('#divider').boundingBox();
await page.mouse.move(div.x + div.width / 2, div.y + div.height / 2);
await page.mouse.down();
await page.mouse.move(div.x + div.width / 2, div.y + 150, { steps: 5 });
await page.mouse.up();
const docH2 = (await page.locator('#doc-area').boundingBox()).height;
assert.ok(docH2 > docBox.height + 100, '文章欄が広がる');
console.log('✔ 境界線をドラッグして高さを変えられる');

await page.selectOption('#font', 'yomogi');
assert.match(await page.locator('#doc').evaluate((e) => e.style.fontFamily), /Yomogi/);
console.log('✔ フォントを切り替えられる');

// --- 保存 → 再読み込み ---
await page.waitForTimeout(700);
await page.screenshot({ path: 'tests/screenshot.png' });
await page.reload();
await page.waitForFunction(() => document.querySelectorAll('#doc .seg').length === 3);
assert.equal(await docText(), 'HelloWorld\n');
assert.equal(await page.locator('#font').inputValue(), 'yomogi');
assert.ok(Math.abs((await page.locator('#doc-area').boundingBox()).height - docH2) < 3, '比率も保持');
assert.equal(await page.locator('#note-list li').count(), 2);
console.log('✔ 端末内に保存され、再読み込み後も残る');

// --- オフラインで準備がないときはエラー表示 ---
await context.setOffline(true);
await stroke(100, 60, 140, 110);
await page.waitForSelector('#doc .seg.error', { timeout: 5000 });
assert.match(await page.locator('#status').textContent(), /オフライン/);
await context.setOffline(false);
console.log('✔ オフラインで認識の準備がないときはエラーを表示する');

assert.deepEqual(errors.filter((e) => !/Failed to load resource|vendor\/manifest/.test(e)), []);
console.log('✔ コンソールエラーなし');
await browser.close();
