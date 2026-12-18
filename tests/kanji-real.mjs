// 本物の辞書（vendor/kanji）でオフライン変換の結果を確かめる。
// 使い方: ./scripts/fetch-vendor.sh のあと node tests/kanji-real.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { KanaDict, convertOffline } from '../src/kanji-core.js';

const d = (f) => (process.env.KANJI_DIR ? `${process.env.KANJI_DIR}/${f}` : new URL(`../vendor/kanji/${f}`, import.meta.url));
let t0 = Date.now();
const dict = new KanaDict(fs.readFileSync(d('dict.txt'), 'utf8'), new Uint8Array(fs.readFileSync(d('conn.bin'))), JSON.parse(fs.readFileSync(d('meta.json'), 'utf8')));
console.log(`辞書の読み込み: ${Date.now() - t0} ms, ${dict.starts.length} 語`);

const cases = JSON.parse(fs.readFileSync(new URL('./kanji-cases.json', import.meta.url), 'utf8'));
let ok = 0;
for (const [input, expect] of cases) {
  t0 = performance.now();
  const r = convertOffline(dict, input);
  const ms = (performance.now() - t0).toFixed(1);
  const out = r.map((p) => p.candidates[0]).join('');
  const hit = expect.every((w) => out.includes(w));
  if (hit) ok++;
  console.log(`${hit ? '✔' : '△'} ${input} → [${r.map((p) => p.candidates[0]).join(' | ')}] ${ms} ms`);
}
console.log(`期待した語をすべて含む: ${ok}/${cases.length}`);
assert.ok(ok >= cases.length * 0.7, '7 割以上は期待どおり');
