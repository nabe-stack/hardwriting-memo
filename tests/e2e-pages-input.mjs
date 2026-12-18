// ページ・全消去・手入力・音声入力の確認（音声認識と手書き認識はモック）。使い方は e2e.mjs と同じ。
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW || 'playwright-core');
const URL_ = process.env.APP_URL || 'http://localhost:8123/index.html';

const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, serviceWorkers: 'block' });
await ctx.addInitScript(() => {
  localStorage.setItem('memo-settings', JSON.stringify({ kanji: 'manual' }));
  // 音声認識のモック: window.__say(text) で話したことにする。window.__voiceError で失敗させる
  window.__voiceStarted = 0;
  window.SpeechRecognition = window.webkitSpeechRecognition = class {
    start() {
      window.__voiceStarted++;
      window.__rec = this;
      if (window.__voiceError) setTimeout(() => { this.onerror?.({ error: window.__voiceError }); this.onend?.(); }, 50);
    }
    stop() { setTimeout(() => this.onend?.(), 10); }
  };
  window.__say = (text) => {
    const r = window.__rec;
    r.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: text.slice(0, 2) }], { isFinal: false })] });
    r.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal: true })] });
  };
});
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('dialog', (d) => d.accept());
await page.route('https://inputtools.google.com/**', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(['SUCCESS', [['id', ['てがき'], [], {}]]]) }));
await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ contentType: 'text/css', body: '' }));

await page.goto(URL_);
await page.waitForSelector('#pad');
const docText = () => page.evaluate(() => [...document.querySelectorAll('#doc .seg')].map((e) => (e.classList.contains('br') ? '\n' : e.textContent)).join(''));
const label = () => page.locator('#pg-label').textContent();
async function stroke() {
  const box = await page.locator('#pad').boundingBox();
  await page.mouse.move(box.x + 100, box.y + 60);
  await page.mouse.down();
  await page.mouse.move(box.x + 140, box.y + 110, { steps: 6 });
  await page.mouse.up();
}

// --- 手入力 ---
assert.ok(await page.locator('#type-bar').isHidden());
await page.click('#btn-type');
assert.ok(await page.locator('#type-input').evaluate((e) => e === document.activeElement), '入力欄にフォーカス');
await page.fill('#type-input', '東京駅で');
await page.press('#type-input', 'Enter');
await page.fill('#type-input', '待ち合わせ');
await page.click('#type-add');
assert.equal(await docText(), '東京駅で待ち合わせ');
assert.equal(await page.locator('#type-input').inputValue(), '');
console.log('✔ 手入力で文章の末尾に追加できる');

// 手入力した文字は漢字変換しない・タップで直せる（手書きはないので再認識なし）
await page.click('#btn-kanji');
await page.waitForTimeout(300);
assert.equal(await docText(), '東京駅で待ち合わせ');
await page.locator('#doc .seg').first().click();
assert.ok(await page.locator('#fix-ink').isHidden());
assert.ok(await page.locator('#fix-retry').isHidden());
await page.click('#fix-close');
console.log('✔ 手入力した文字は漢字変換せず、タップで修正できる');
await page.click('#type-close');

// --- 音声入力 ---
await page.click('#btn-voice');
assert.equal(await page.locator('#btn-voice').textContent(), '■ 停止');
await page.evaluate(() => window.__say('明日は晴れ'));
assert.equal(await docText(), '東京駅で待ち合わせ明日は晴れ');
await page.click('#btn-voice');
await page.waitForFunction(() => document.querySelector('#btn-voice').textContent === '🎤 音声入力');
console.log('✔ 音声入力で話した内容が末尾に入り、停止できる');

await page.evaluate(() => { window.__voiceError = 'network'; });
await page.click('#btn-voice');
await page.waitForFunction(() => /ネットにつながっていない/.test(document.querySelector('#status').textContent));
assert.equal(await page.locator('#btn-voice').textContent(), '🎤 音声入力');
await page.evaluate(() => { window.__voiceError = null; });
console.log('✔ 音声入力が使えないときは案内を表示する');

// --- ページ ---
assert.equal(await label(), '1 / 1');
assert.ok(await page.locator('#pg-prev').isDisabled());
assert.ok(await page.locator('#pg-del').isDisabled());
await page.click('#pg-add');
assert.equal(await label(), '2 / 2');
assert.equal(await docText(), '');
await page.click('#btn-type');
await page.fill('#type-input', '二ページ目');
await page.press('#type-input', 'Enter');
await stroke(); // 未変換の線を残したまま切り替える
await page.click('#pg-prev');
assert.equal(await label(), '1 / 2');
assert.equal(await docText(), '東京駅で待ち合わせ明日は晴れ');
await page.click('#pg-next');
await page.waitForFunction(() => document.querySelectorAll('#doc .seg').length === 2);
await page.waitForFunction(() => [...document.querySelectorAll('#doc .seg')].map((e) => e.textContent).join('') === '二ページ目てがき');
console.log('✔ ページを追加・切り替えでき、書きかけの手書きも切り替え前のページで文字になる');

// 再読み込み後もページが残る
await page.waitForTimeout(700);
await page.reload();
await page.waitForFunction(() => document.querySelector('#pg-label').textContent === '2 / 2');
assert.equal(await docText(), '二ページ目てがき');
assert.match(await page.locator('#note-list li .d').first().textContent(), /2 ページ/);
assert.equal(await page.locator('#note-list li .t').first().textContent(), '東京駅で待ち合わせ明日は晴れ');
console.log('✔ ページは保存され、再読み込み後も開いていたページを表示する');

// --- 全消去と元に戻す ---
await page.click('#btn-clear-all');
assert.equal(await docText(), '');
await page.click('#btn-undo');
assert.equal(await docText(), '二ページ目てがき');
await stroke();
await page.click('#btn-clear-all');
assert.equal(await docText(), '');
const inkLeft = await page.evaluate(() => {
  const c = document.querySelector('#pad');
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0 && d[i] < 100) n++;
  return n;
});
assert.equal(inkLeft, 0, '手書き欄の未変換の線も消える');
await page.click('#pg-prev');
assert.equal(await docText(), '東京駅で待ち合わせ明日は晴れ', 'ほかのページは消えない');
console.log('✔ 全消去でページの文章と手書きを消し、元に戻せる（ほかのページは残る）');

// --- ページ削除 ---
await page.click('#pg-del');
assert.equal(await label(), '1 / 1');
assert.equal(await docText(), '');
console.log('✔ ページを削除できる');

assert.deepEqual(errors, []);
console.log('✔ コンソールエラーなし');
await browser.close();
