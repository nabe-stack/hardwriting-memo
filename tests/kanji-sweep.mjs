// パラメータ探索（一時）
import fs from 'node:fs';
import { KanaDict, convertOffline } from '../src/kanji-core.js';
const dict = new KanaDict(fs.readFileSync(new URL('../vendor/kanji/dict.txt', import.meta.url), 'utf8'));
const cases = JSON.parse(fs.readFileSync(new URL('./kanji-cases.json', import.meta.url), 'utf8'));
const res = [];
for (const costScale of [1, 0.7, 0.5, 0.35, 0.25]) for (const segPenalty of [2000, 3000, 4000, 6000, 8000]) for (const unkCost of [6000, 10000]) {
  let ok = 0;
  for (const [input, expect] of cases) { const out = convertOffline(dict, input, { costScale, segPenalty, unkCost }).map((p) => p.candidates[0]).join(''); if (expect.every((w) => out.includes(w))) ok++; }
  res.push({ costScale, segPenalty, unkCost, ok });
}
res.sort((a, b) => b.ok - a.ok);
console.log(res.slice(0, 8).map((r) => JSON.stringify(r)).join('\n'));
const b = res[0];
for (const [input, expect] of cases) { const r = convertOffline(dict, input, b); const out = r.map((p) => p.candidates[0]).join(''); console.log(`${expect.every((w) => out.includes(w)) ? '✔' : '△'} ${input} → [${r.map((p) => p.candidates[0]).join(' | ')}]`); }
