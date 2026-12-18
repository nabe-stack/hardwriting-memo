// パラメータ探索（一時）
import fs from 'node:fs';
import { KanaDict, convertOffline } from '../src/kanji-core.js';
const d = (f) => new URL(`../vendor/kanji/${f}`, import.meta.url);
const meta = JSON.parse(fs.readFileSync(d('meta.json'), 'utf8'));
const dict = new KanaDict(fs.readFileSync(d('dict.txt'), 'utf8'), new Uint8Array(fs.readFileSync(d('conn.bin'))), meta);
const cases = JSON.parse(fs.readFileSync(new URL('./kanji-cases.json', import.meta.url), 'utf8'));
const res = [];
for (const transpose of [false, true]) for (const unkCost of [6000, 10000, 15000]) for (const kataPenalty of [0, 1000, 2000, 4000]) {
  dict.transpose = transpose;
  let ok = 0;
  for (const [input, expect] of cases) { const out = convertOffline(dict, input, { unkCost, kataPenalty }).map((p) => p.candidates[0]).join(''); if (expect.every((w) => out.includes(w))) ok++; }
  res.push({ transpose, unkCost, kataPenalty, ok });
}
res.sort((a, b) => b.ok - a.ok);
console.log(res.slice(0, 10).map((r) => JSON.stringify(r)).join('\n'));
console.log('worst', JSON.stringify(res[res.length - 1]));
const b = res[0];
dict.transpose = b.transpose;
for (const [input, expect] of cases) { const r = convertOffline(dict, input, b); const out = r.map((p) => p.candidates[0]).join(''); console.log(`${expect.every((w) => out.includes(w)) ? '✔' : '△'} ${input} → [${r.map((p) => p.candidates[0]).join(' | ')}]`); }
