// 本物の辞書（vendor/kanji/dict.txt）でオフライン変換の結果を確かめる。
// 使い方: ./scripts/fetch-vendor.sh のあと node tests/kanji-real.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { KanaDict, convertOffline } from '../src/kanji-core.js';

let t0 = Date.now();
const dict = new KanaDict(fs.readFileSync(new URL('../vendor/kanji/dict.txt', import.meta.url), 'utf8'));
console.log(`辞書の読み込み: ${Date.now() - t0} ms, ${dict.starts.length} 語`);

const cases = [
  ['きょうはいいてんきです', ['今日', '天気']],
  ['あしたぱりにいきます', ['明日', '行き']],
  ['かいぎはごごさんじから', ['会議', '午後']],
  ['ぎゅうにゅうとたまごをかう', ['牛乳', '卵']],
  ['えきまえのかふぇでまちあわせ', ['駅前', '待ち合わせ']],
  ['しゅくだいをわすれないように', ['宿題', '忘れ']],
  ['でんしゃがおくれています', ['電車', '遅れ']],
  ['びょういんのよやくをする', ['病院', '予約']],
];
let ok = 0;
for (const [input, expect] of cases) {
  t0 = performance.now();
  const r = convertOffline(dict, input);
  const ms = (performance.now() - t0).toFixed(1);
  const out = r.map((p) => p.candidates[0]).join('');
  const hit = expect.every((w) => out.includes(w));
  if (hit) ok++;
  console.log(`${hit ? '✔' : '△'} ${input} → ${out}  [${r.map((p) => p.candidates[0]).join(' | ')}] ${ms} ms`);
}
console.log(`期待した語を含む: ${ok}/${cases.length}`);
assert.ok(ok >= cases.length / 2, '半分以上は期待どおり');
