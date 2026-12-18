// かな漢字変換の確認（手書き認識と変換の API はモック）。使い方は e2e.mjs と同じ。
// OFFLINE_KANJI=1 のときは、本物の辞書（vendor/kanji）でオフライン変換も確かめる。
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW || 'playwright-core');
const URL_ = process.env.APP_URL || 'http://localhost:8123/index.html';

const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
// オフライン確認では Service Worker（vendor のキャッシュ）を使う
const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, serviceWorkers: process.env.OFFLINE_KANJI ? 'allow' : 'block' });
await ctx.addInitScript(() => {
  if (!localStorage.getItem('memo-settings')) localStorage.setItem('memo-settings', JSON.stringify({ kanjiDelay: 400 }));
});
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

// 手書き: 2 画 →「きょうは」、1 画 →「いいてんき」
await page.route('https://inputtools.google.com/**', async (route) => {
  const n = JSON.parse(route.request().postData()).requests[0].ink.length;
  const cands = n >= 2 ? ['きょうは', 'きようは'] : ['いいてんき'];
  await route.fulfill({ contentType: 'application/json', body: JSON.stringify(['SUCCESS', [['id', cands, [], {}]]]) });
});
const conversions = [];
await page.route('https://www.google.com/transliterate**', async (route) => {
  const text = new URL(route.request().url()).searchParams.get('text');
  conversions.push(text);
  const table = {
    きょうはいいてんき: [['きょうは', ['今日は', '強は']], ['いいてんき', ['いい天気', '良い天気']]],
    きょうは: [['きょうは', ['今日は', '強は']]],
    いいてんき: [['いいてんき', ['いい天気', '良い天気']]],
  };
  await route.fulfill({ contentType: 'text/javascript; charset=UTF-8', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(table[text] ?? [[text, [text]]]) });
});
await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ contentType: 'text/css', body: '' }));

await page.goto(URL_);
await page.waitForSelector('#pad');
if (process.env.OFFLINE_KANJI) {
  await page.evaluate(() => navigator.serviceWorker.ready); // vendor のキャッシュが終わるまで待つ
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
}
const segTexts = () => page.locator('#doc .seg').allTextContents();
async function stroke(x0, y0, x1, y1) {
  const box = await page.locator('#pad').boundingBox();
  await page.mouse.move(box.x + x0, box.y + y0);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(box.x + x0 + ((x1 - x0) * i) / 6, box.y + y0 + ((y1 - y0) * i) / 6);
  await page.mouse.up();
}
async function writeKana() {
  await stroke(100, 60, 140, 110);
  await stroke(150, 60, 190, 110);
  await page.waitForFunction(() => document.querySelectorAll('#doc .seg.done').length >= 1);
  await page.click('#btn-convert'); // 次の 1 画を別の書き込みにする
  await stroke(100, 60, 140, 110);
  await page.click('#btn-convert');
}

// --- 自動: 書くのを止めると、続けて書いたひらがなをまとめて変換 ---
await writeKana();
await page.waitForFunction(() => [...document.querySelectorAll('#doc .seg')].map((e) => e.textContent).join('|') === '今日は|いい天気', null, { timeout: 5000 });
assert.ok(conversions.includes('きょうはいいてんき'), '2 つの書き込みを 1 つの流れとして変換');
console.log('✔ 書くのを止めると、ひらがなを前後の流れごと漢字に変換する');

// --- 文節をタップ → 読み・候補・元の手書き ---
await page.locator('#doc .seg').nth(1).click();
assert.equal(await page.locator('#fix-reading').textContent(), '読み: いいてんき');
assert.ok(await page.locator('#fix-ink').isVisible(), '元の手書きを表示');
assert.ok(await page.locator('#fix-retry').isHidden(), '変換後は再認識ボタンを出さない');
const cands = await page.locator('#fix-pop .cands button').allTextContents();
assert.deepEqual(cands.slice(0, 2), ['いい天気', '良い天気']);
assert.ok(cands.includes('いいてんき') && cands.includes('イイテンキ'), 'ひらがな・カタカナの候補');
await page.locator('#fix-pop .cands button', { hasText: '良い天気' }).click();
assert.deepEqual(await segTexts(), ['今日は', '良い天気']);
console.log('✔ タップで読み・候補・元の手書きを表示し、別の候補に直せる');

// --- 元に戻す: 修正 → 変換 の順に戻る ---
await page.click('#btn-undo');
assert.deepEqual(await segTexts(), ['今日は', 'いい天気']);
await page.click('#btn-undo');
assert.deepEqual(await segTexts(), ['きょうは', 'いいてんき']);
console.log('✔ 元に戻すで漢字変換を取り消せる');

// 取り消した後に自動で再変換されないよう手動モードにして確認
await page.click('#sidebar summary');
await page.selectOption('#kanji', 'manual');
await page.waitForTimeout(800);
assert.deepEqual(await segTexts(), ['きょうは', 'いいてんき']);
await page.click('#btn-kanji');
await page.waitForFunction(() => document.querySelector('#doc .seg')?.textContent === '今日は');
console.log('✔ 手動モードでは「漢字に変換」を押したときだけ変換する');

// --- 手修正した文字は変換しない / 改行で区切る ---
await page.click('#btn-new');
await page.waitForFunction(() => document.querySelectorAll('#doc .seg').length === 0);
await stroke(100, 60, 140, 110);
await stroke(150, 60, 190, 110);
await page.waitForFunction(() => document.querySelector('#doc .seg.done'));
await page.locator('#doc .seg').first().click();
await page.fill('#fix-input', 'きょうわ');
await page.click('#fix-ok');
await page.click('#btn-kanji');
await page.waitForTimeout(500);
assert.deepEqual(await segTexts(), ['きょうわ'], '手で直した文字はそのまま');
assert.ok(!conversions.includes('きょうわ'), '変換に送らない');
console.log('✔ 手で直した文字は漢字変換しない');

// --- オフラインで辞書がないとき ---
await page.click('#btn-new');
await page.waitForFunction(() => document.querySelectorAll('#doc .seg').length === 0);
await stroke(100, 60, 140, 110);
await stroke(150, 60, 190, 110);
await page.waitForFunction(() => document.querySelector('#doc .seg.done'));
await ctx.setOffline(true);
await page.waitForFunction(() => !navigator.onLine);
await page.click('#btn-kanji');
if (process.env.OFFLINE_KANJI) {
  await page.waitForFunction(() => document.querySelector('#doc .seg')?.textContent === '今日は', null, { timeout: 20000 });
  assert.match(await page.locator('#status').textContent(), /端末内/);
  console.log(`✔ オフラインでは端末内の辞書で変換する: ${(await segTexts()).join('|')}`);
} else {
  await page.waitForFunction(() => /漢字に変換できませんでした/.test(document.querySelector('#status').textContent));
  assert.deepEqual(await segTexts(), ['きょうは']);
  console.log('✔ オフラインで辞書がないときは、ひらがなのまま残して知らせる');
}
await ctx.setOffline(false);

assert.deepEqual(errors, []);
console.log('✔ コンソールエラーなし');
await browser.close();
