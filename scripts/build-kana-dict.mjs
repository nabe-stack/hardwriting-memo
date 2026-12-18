// Mozc の辞書データ（src/data/dictionary_oss）から、オフラインのかな漢字変換用データを作る。
// 使い方: node scripts/build-kana-dict.mjs <Mozc 辞書のディレクトリ> <出力ディレクトリ>
//
// 入力: dictionary*.txt（読み 左ID 右ID コスト 表記）, connection_single_column.txt（品詞のつながりのコスト）, id.def（品詞名）
// 出力:
//   dict.txt  読み \t 表記 \t 左ID \t 右ID \t コスト ...（5 つ組の繰り返し）。読みの昇順（JS の文字列比較順）
//   conn.bin  品詞のつながりのコスト（N×N、1 バイトに量子化。値×CONN_STEP がコスト）
//   meta.json { n, connStep, nounId, funcIds }
import fs from 'node:fs';
import path from 'node:path';

const [dir, outDir] = process.argv.slice(2);
const MAX_LEN = 10;      // 読みの最大文字数
// 20 文のテストで精度を落とさずに一番小さくなった値（辞書 約 16MB）
const MAX_SURFACES = Number(process.env.MAX_SURFACES ?? 3); // 読みごとの最大表記数
const MAX_COST = Number(process.env.MAX_COST ?? 7000);      // これよりコストの高い（まれな）語は除く
const CONN_STEP = 50;    // つながりのコストの量子化幅（255×50 = 12750 以上は「つながらない」扱い）
const isReading = (s) => /^[\u3041-\u3096ー]+$/.test(s);

// 品詞名（付属語の判定に使う）
const pos = new Map();
for (const line of fs.readFileSync(path.join(dir, 'id.def'), 'utf8').split('\n')) {
  const m = line.match(/^(\d+)\s+(.+)$/);
  if (m) pos.set(Number(m[1]), m[2]);
}
// 助詞・助動詞・非自立・接尾は前の語にくっつける
const funcIds = [...pos].filter(([, p]) => /^(助詞|助動詞)|非自立|接尾/.test(p)).map(([id]) => id);

const map = new Map(); // reading -> Map(`${surface}\t${lid}\t${rid}` -> cost)
let lines = 0;
let nounId = null;
for (const f of fs.readdirSync(dir).filter((n) => /^dictionary\d+\.txt$/.test(n)).sort()) {
  for (const line of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) {
    if (!line) continue;
    lines++;
    const [reading, lid, rid, costStr, surface] = line.split('\t');
    if (!surface || reading.length > MAX_LEN || !isReading(reading)) continue;
    if (nounId == null && surface === '天気' && /^名詞,一般/.test(pos.get(Number(lid)) || '')) nounId = Number(lid);
    const key = `${surface}\t${lid}\t${rid}`;
    const cost = Number(costStr);
    if (cost > MAX_COST) continue;
    let m = map.get(reading);
    if (!m) map.set(reading, (m = new Map()));
    if (!m.has(key) || m.get(key) > cost) m.set(key, cost);
  }
}

// 読みごとに、コストの低い表記を MAX_SURFACES 個まで残す（残した表記の品詞違いはすべて残す）
const rows = [...map.keys()].sort().map((r) => {
  const sorted = [...map.get(r)].sort((a, b) => a[1] - b[1]);
  const keep = new Set();
  for (const [k] of sorted) {
    if (keep.size >= MAX_SURFACES) break;
    keep.add(k.split('\t')[0]);
  }
  const entries = sorted.filter(([k]) => keep.has(k.split('\t')[0]));
  return [r, ...entries.map(([k, c]) => `${k}\t${c}`)].join('\t');
});
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'dict.txt'), `${rows.join('\n')}\n`);

// つながりのコスト: 1 行目が品詞数 N、続いて N×N 個のコスト
const connText = fs.readFileSync(path.join(dir, 'connection_single_column.txt'), 'utf8');
let p = connText.indexOf('\n');
const n = Number(connText.slice(0, p));
const conn = new Uint8Array(n * n);
for (let i = 0; i < n * n; i++) {
  const q = connText.indexOf('\n', p + 1);
  const c = Number(connText.slice(p + 1, q === -1 ? undefined : q));
  conn[i] = c < 0 ? 255 : Math.min(255, Math.round(c / CONN_STEP));
  p = q;
}
fs.writeFileSync(path.join(outDir, 'conn.bin'), conn);
fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify({ n, connStep: CONN_STEP, nounId, funcIds }));

const mb = (f) => (fs.statSync(path.join(outDir, f)).size / 1e6).toFixed(1);
console.log(`${lines} lines -> ${rows.length} readings, dict ${mb('dict.txt')} MB, conn ${n}x${n} ${mb('conn.bin')} MB, nounId=${nounId}, funcIds=${funcIds.length}`);
