// 翻訳表示の確認（オンライン翻訳はモック）。使い方は e2e.mjs と同じ。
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

const DICT = { en: { 今日は晴れ: "It's sunny today", パリに行く: 'Go to Paris' }, fr: { 今日は晴れ: 'Il fait beau', パリに行く: 'Aller à Paris' } };
let googleOk = true;
const calls = { google: 0, mymemory: 0 };
await page.route('https://translate.googleapis.com/**', (r) => {
  calls.google++;
  const u = new URL(r.request().url());
  if (!googleOk) return r.fulfill({ status: 429, body: 'Too Many Requests' });
  const t = DICT[u.searchParams.get('tl')][u.searchParams.get('q')] ?? '?';
  return r.fulfill({ contentType: 'application/json', body: JSON.stringify([[[t, u.searchParams.get('q'), null, null]], null, 'ja']) });
});
await page.route('https://api.mymemory.translated.net/**', (r) => {
  calls.mymemory++;
  const u = new URL(r.request().url());
  const lang = u.searchParams.get('langpair').split('|')[1];
  const t = `${DICT[lang][u.searchParams.get('q')]} (MM)`;
  return r.fulfill({ contentType: 'application/json', body: JSON.stringify({ responseData: { translatedText: t }, responseStatus: 200 }) });
});
await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ contentType: 'text/css', body: '' }));

await page.goto(URL_);
await page.waitForSelector('#pad');
await page.evaluate(() => new Promise((res) => {
  const req = indexedDB.open('handwriting-memo', 1);
  req.onsuccess = () => {
    const t = req.result.transaction('notes', 'readwrite');
    const mk = (id, text) => ({
      id, type: 'text', text, candidates: [text], status: 'done', edited: false,
      strokes: [{ id: `${id}s`, width: 4, color: '#000', points: [[0, 0, 0, 0.5], [40, 40, 5, 0.5]] }],
      bbox: { x: 0, y: 0, w: 40, h: 40 },
    });
    const segments = [mk('a', '今日は'), mk('b', '晴れ'), { id: 'br', type: 'br' }, mk('c', 'パリに行く')];
    t.objectStore('notes').put({ id: 'nt', version: 2, title: '', font: 'noto-sans-jp', cloud: false, segments, pad: [], createdAt: 1, updatedAt: Date.now() });
    t.oncomplete = res;
  };
}));
await page.reload();
await page.waitForFunction(() => document.querySelectorAll('#doc .seg').length === 4);
const trLines = () => page.locator('#tr-out p').allTextContents();

// 初期状態はオフ
assert.ok(await page.locator('#tr-pane').isHidden());
assert.ok(await page.locator('#tr-lang').isHidden());
console.log('✔ 初期状態は翻訳オフ');

// オン → 右側に英訳
await page.click('#btn-tr');
await page.waitForFunction(() => document.querySelectorAll('#tr-out p').length === 2);
assert.deepEqual(await trLines(), ["It's sunny today", 'Go to Paris']);
const jp = await page.locator('#jp-pane').boundingBox();
const tr = await page.locator('#tr-pane').boundingBox();
assert.ok(tr.x > jp.x + jp.width - 2 && Math.abs(tr.y - jp.y) < 2, '日本語の右に訳');
assert.match(await page.locator('#tr-engine').textContent(), /Google/);
console.log('✔ オンにすると、日本語（清書）の右に英訳を表示');

// フランス語
await page.selectOption('#tr-lang', 'fr');
await page.waitForFunction(() => document.querySelector('#tr-out p')?.textContent === 'Il fait beau');
assert.equal(await page.locator('#tr-title').textContent(), 'Français');
console.log('✔ フランス語に切り替えられる');

// 文章を直すと自動で訳し直す（変わった行だけ）
const before = calls.google;
await page.locator('#doc .seg').nth(1).click();
await page.fill('#fix-input', '晴れ!');
await page.click('#fix-ok');
await page.waitForFunction(() => document.querySelector('#tr-out p')?.textContent === '?');
assert.equal(calls.google - before, 1, '変わった 1 行だけ訳す');
await page.click('#btn-undo');
await page.waitForFunction(() => document.querySelector('#tr-out p')?.textContent === 'Il fait beau');
assert.equal(calls.google - before, 1, '一度訳した行はキャッシュを使う');
console.log('✔ 文章を変えると自動で訳し直し、訳済みの行は再利用する');

// Google が失敗したら MyMemory
googleOk = false;
await page.selectOption('#tr-lang', 'en');
await page.locator('#doc .seg').nth(2).click(); // 改行を削除して行を変える
await page.click('#fix-del');
await page.waitForFunction(() => document.querySelector('#tr-out p')?.textContent?.includes('(MM)'));
assert.match(await page.locator('#tr-engine').textContent(), /MyMemory/);
console.log('✔ Google 翻訳が使えないときは MyMemory を使う');
googleOk = true;

// 再読み込み後もオン・言語・訳が残る。オフラインでもキャッシュ済みの訳は表示できる
await page.waitForTimeout(700);
await ctx.setOffline(true);
await page.reload();
await page.waitForFunction(() => document.querySelectorAll('#tr-out p').length >= 1);
assert.ok(await page.locator('#tr-pane').isVisible());
assert.equal(await page.locator('#tr-lang').inputValue(), 'en');
assert.match((await trLines())[0], /\(MM\)/);
console.log('✔ 設定と訳が保存され、オフラインでも訳済みの文は表示できる');

// オフラインで未訳の行 → 準備を促すメッセージ
// （再読み込み後は navigator.onLine が戻ることがあるので、オフラインにし直す）
await ctx.setOffline(false);
await ctx.setOffline(true);
await page.waitForFunction(() => !navigator.onLine);
await page.selectOption('#tr-lang', 'fr');
await page.waitForSelector('.tr-error');
assert.match(await page.locator('.tr-error').textContent(), /オフライン翻訳が未準備/);
assert.ok(await page.locator('#tr-prep').isVisible());
console.log('✔ オフラインでモデル未準備のときは案内を表示する');
await ctx.setOffline(false);

// 狭い画面ではタブ
await page.setViewportSize({ width: 600, height: 820 });
await page.waitForFunction(() => document.querySelector('#doc-area').classList.contains('narrow'));
assert.ok(await page.locator('#tr-tabs').isVisible());
assert.ok(await page.locator('#jp-pane').isVisible());
assert.ok(await page.locator('#tr-pane').isHidden());
await page.click('#tr-tabs [data-pane="tr"]');
assert.ok(await page.locator('#tr-pane').isVisible());
assert.ok(await page.locator('#jp-pane').isHidden());
console.log('✔ 狭い画面ではタブで日本語と訳を切り替える');
await page.setViewportSize({ width: 1180, height: 820 });

// オフ
await page.click('#btn-tr');
assert.ok(await page.locator('#tr-pane').isHidden());
assert.ok(await page.locator('#jp-pane').isVisible());
console.log('✔ ボタンで翻訳をオフにできる');

await page.click('#btn-tr');
await page.waitForTimeout(500);
await page.screenshot({ path: 'tests/screenshot-translate.png' });
assert.deepEqual(errors, []);
console.log('✔ コンソールエラーなし');
await browser.close();
