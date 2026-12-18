// Mozc の辞書（dictionary_oss/dictionary*.txt）から、オフラインのかな漢字変換用の辞書を作る。
// 使い方: node scripts/build-kana-dict.mjs <Mozc 辞書のディレクトリ> <出力ファイル>
//
// 出力形式（読みの昇順。JS の文字列比較順）:
//   読み \t 表記1 \t コスト1 \t 表記2 \t コスト2 ...
// - 読みはひらがなと「ー」だけ、最大 10 文字
// - カタカナだけの表記はコストを KATA_PENALTY 上げる（「イイ」などが優先されないように）
// - 読みごとにコストの低い順で最大 8 件
import fs from 'node:fs';
import path from 'node:path';

const [dir, out] = process.argv.slice(2);
const MAX_LEN = 10;
const MAX_CANDS = 8;
const KATA_PENALTY = Number(process.env.KATA_PENALTY ?? 3000);
const isReading = (s) => /^[\u3041-\u3096ー]+$/.test(s);
const isKatakanaOnly = (s) => /^[\u30a1-\u30fa\u30fc\uff66-\uff9f]+$/.test(s);

const map = new Map(); // reading -> Map(surface -> cost)
let lines = 0;
for (const f of fs.readdirSync(dir).filter((n) => /^dictionary\d+\.txt$/.test(n)).sort()) {
  for (const line of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) {
    if (!line) continue;
    lines++;
    const [reading, , , costStr, surface] = line.split('\t');
    if (!surface || reading.length > MAX_LEN || !isReading(reading)) continue;
    const cost = Number(costStr) + (isKatakanaOnly(surface) ? KATA_PENALTY : 0);
    let m = map.get(reading);
    if (!m) map.set(reading, (m = new Map()));
    if (!m.has(surface) || m.get(surface) > cost) m.set(surface, cost);
  }
}

const readings = [...map.keys()].sort();
const rows = readings.map((r) => {
  const cands = [...map.get(r)].sort((a, b) => a[1] - b[1]).slice(0, MAX_CANDS);
  return [r, ...cands.flat()].join('\t');
});
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, `${rows.join('\n')}\n`);
console.log(`${lines} lines -> ${rows.length} readings, ${(fs.statSync(out).size / 1e6).toFixed(1)} MB`);
