// 訳の読み上げの確認。音声合成と翻訳 API はモックする。使い方は e2e.mjs と同じ。
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW || 'playwright-core');
const URL_ = process.env.APP_URL || 'http://localhost:8123/index.html';

const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, serviceWorkers: 'block' });

// 音声合成のモック: 呼び出しを記録し、1 行 300ms で読み終わったことにする
const mockSpeech = () => {
  window.__spoken = [];
  window.__cancel = 0;
  let queue = [], busy = false, timer = null;
  const next = () => {
    const u = queue.shift();
    if (!u) { busy = false; return; }
    busy = true;
    u.onstart?.({});
    timer = setTimeout(() => { u.onend?.({}); next(); }, 300);
  };
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  const voices = window.__noFrench
    ? [{ lang: 'en-US', name: 'Samantha', localService: true }]
    : [{ lang: 'en-US', name: 'Samantha', localService: true }, { lang: 'fr-FR', name: 'Thomas', localService: true }, { lang: 'fr-CA', name: 'Amélie', localService: false }];
  Object.defineProperty(window, 'speechSynthesis', {
    value: {
      getVoices: () => voices,
      addEventListener() {},
      speak(u) { window.__spoken.push({ text: u.text, lang: u.lang, voice: u.voice?.name, rate: u.rate }); queue.push(u); if (!busy) next(); },
      cancel() {
        window.__cancel++;
        clearTimeout(timer);
        const q = queue; queue = []; busy = false;
        q.forEach((u) => u.onerror?.({ error: 'canceled' }));
      },
      get speaking() { return busy; },
    },
  });
};
await ctx.addInitScript(mockSpeech);
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const DICT = { fr: { 今日は晴れ: 'Il fait beau', パリに行く: 'Aller à Paris' }, en: { 今日は晴れ: "It's sunny", パリに行く: 'Go to Paris' } };
await page.route('https://translate.googleapis.com/**', (r) => {
  const u = new URL(r.request().url());
  const t = DICT[u.searchParams.get('tl')][u.searchParams.get('q')] ?? '?';
  return r.fulfill({ contentType: 'application/json', body: JSON.stringify([[[t, '', null, null]], null, 'ja']) });
});
await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ contentType: 'text/css', body: '' }));

await page.goto(URL_);
await page.waitForSelector('#pad');
await page.evaluate(() => new Promise((res) => {
  const req = indexedDB.open('handwriting-memo', 1);
  req.onsuccess = () => {
    const t = req.result.transaction('notes', 'readwrite');
    const mk = (id, text) => ({ id, type: 'text', text, candidates: [text], status: 'done', edited: false, strokes: [], bbox: { x: 0, y: 0, w: 40, h: 40 } });
    t.objectStore('notes').put({ id: 'sp', version: 2, title: '', font: 'noto-sans-jp', cloud: false, segments: [mk('a', '今日は晴れ'), { id: 'br', type: 'br' }, mk('b', 'パリに行く')], pad: [], createdAt: 1, updatedAt: Date.now() });
    t.oncomplete = res;
  };
}));
await page.reload();
await page.click('#btn-tr');
await page.selectOption('#tr-lang', 'fr');
await page.waitForFunction(() => document.querySelector('#tr-out p')?.textContent === 'Il fait beau');
const spoken = () => page.evaluate(() => window.__spoken);

// 全体を読み上げ: 行ごとに、フランス語の端末内の音声で
await page.click('#btn-speak');
assert.equal(await page.locator('#btn-speak').textContent(), '■ 停止');
await page.waitForFunction(() => document.querySelector('.tr-line.speaking p')?.textContent === 'Il fait beau');
await page.waitForFunction(() => document.querySelector('.tr-line.speaking p')?.textContent === 'Aller à Paris');
if (process.env.SHOT) await page.screenshot({ path: 'tests/screenshot-speech.png' });
await page.waitForFunction(() => document.querySelector('#btn-speak').textContent === '🔊 読み上げ');
assert.equal(await page.locator('.tr-line.speaking').count(), 0);
assert.deepEqual(await spoken(), [
  { text: 'Il fait beau', lang: 'fr-FR', voice: 'Thomas', rate: 1 },
  { text: 'Aller à Paris', lang: 'fr-FR', voice: 'Thomas', rate: 1 },
]);
console.log('✔ 訳を行ごとに読み上げ、読んでいる行に色を付ける（fr-FR の端末内の音声）');

// 途中で停止
await page.evaluate(() => { window.__spoken = []; });
await page.click('#btn-speak');
await page.waitForFunction(() => document.querySelector('.tr-line.speaking'));
await page.click('#btn-speak');
assert.equal(await page.locator('#btn-speak').textContent(), '🔊 読み上げ');
assert.equal(await page.locator('.tr-line.speaking').count(), 0);
assert.ok((await page.evaluate(() => window.__cancel)) > 0);
console.log('✔ 停止ボタンで止められる');

// 1 行だけ・ゆっくり
await page.click('#sidebar summary');
await page.selectOption('#speech-rate', '0.7');
await page.evaluate(() => { window.__spoken = []; });
await page.locator('.tr-line').nth(1).locator('.say').click();
await page.waitForFunction(() => document.querySelector('#btn-speak').textContent === '🔊 読み上げ');
assert.deepEqual(await spoken(), [{ text: 'Aller à Paris', lang: 'fr-FR', voice: 'Thomas', rate: 0.7 }]);
console.log('✔ 行の 🔊 でその行だけ、設定した速さで読み上げる');

// 英語に切り替えると英語の音声
await page.selectOption('#tr-lang', 'en');
await page.waitForFunction(() => document.querySelector('#tr-out p')?.textContent === "It's sunny");
await page.evaluate(() => { window.__spoken = []; });
await page.locator('.tr-line').first().locator('.say').click();
await page.waitForFunction(() => document.querySelector('#btn-speak').textContent === '🔊 読み上げ');
assert.deepEqual((await spoken()).map((s) => [s.lang, s.voice]), [['en-US', 'Samantha']]);
console.log('✔ 英語の訳は英語の音声で読み上げる');

// 訳のコピーに 🔊 が混ざらない
await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(URL_).origin });
await page.click('#btn-tr-copy');
assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "It's sunny\nGo to Paris");
console.log('✔ 訳のコピーには読み上げボタンが入らない');

// フランス語の音声がない端末では案内を出す
const ctx2 = await browser.newContext({ viewport: { width: 1180, height: 820 }, serviceWorkers: 'block' });
await ctx2.addInitScript(() => { window.__noFrench = true; });
await ctx2.addInitScript(mockSpeech);
await ctx2.addInitScript(() => localStorage.setItem('memo-settings', JSON.stringify({ translate: true, trLang: 'fr' })));
const p2 = await ctx2.newPage();
await p2.route('https://translate.googleapis.com/**', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify([[['Bonjour', '', null, null]], null, 'ja']) }));
await p2.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ contentType: 'text/css', body: '' }));
await p2.goto(URL_);
await p2.evaluate(() => new Promise((res) => {
  const req = indexedDB.open('handwriting-memo', 1);
  req.onsuccess = () => {
    const t = req.result.transaction('notes', 'readwrite');
    t.objectStore('notes').put({ id: 'n2', version: 2, title: '', font: 'noto-sans-jp', cloud: false, segments: [{ id: 'a', type: 'text', text: 'こんにちは', status: 'done', strokes: [], bbox: { x: 0, y: 0, w: 1, h: 1 } }], pad: [], createdAt: 1, updatedAt: Date.now() });
    t.oncomplete = res;
  };
}));
await p2.reload();
await p2.waitForFunction(() => document.querySelector('#tr-out p')?.textContent === 'Bonjour');
await p2.click('#btn-speak');
assert.match(await p2.locator('#status').textContent(), /フランス語の音声が見つかりません/);
assert.equal((await p2.evaluate(() => window.__spoken))[0].lang, 'fr-FR', '音声を指定せず言語だけで読み上げを試す');
console.log('✔ その言語の音声がない端末では案内を表示する');
await ctx2.close();

assert.deepEqual(errors, []);
console.log('✔ コンソールエラーなし');
await browser.close();
