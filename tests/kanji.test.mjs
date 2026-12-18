import test from 'node:test';
import assert from 'node:assert/strict';
import { KanaDict, convertOffline, toKatakana } from '../src/kanji-core.js';

// 小さな辞書。品詞 ID: 0=文頭・文末, 1=名詞, 2=助詞, 3=動詞
const rows = {
  あした: [['明日', 1, 1, 3104], ['あした', 1, 1, 4347]],
  いく: [['行く', 3, 3, 9], ['いく', 3, 3, 900]],
  きょう: [['今日', 1, 1, 121], ['共', 1, 1, 2474]],
  てんき: [['天気', 1, 1, 4140]],
  は: [['は', 2, 2, 0], ['葉', 1, 1, 406]],
  に: [['に', 2, 2, 0], ['二', 1, 1, 3000]],
};
const text = `${Object.keys(rows).sort().map((r) => [r, ...rows[r].flat()].join('\t')).join('\n')}\n`;
// 名詞→名詞のつながりを高くして、名詞の後は助詞が来やすくする
const n = 4;
const conn = new Uint8Array(n * n);
conn[1 * n + 1] = 100; // 名詞→名詞 = 5000
const dict = new KanaDict(text, conn, { n, connStep: 50, nounId: 1, funcIds: [2] });

test('辞書を二分探索で引ける', () => {
  assert.equal(dict.lookup('きょう')[0].surface, '今日');
  assert.deepEqual(dict.lookup('は')[0], { surface: 'は', lid: 2, rid: 2, cost: 0 });
  assert.equal(dict.lookup('きょ'), null);
});

test('品詞のつながりを考えて変換し、付属語は前の語につける', () => {
  const r = convertOffline(dict, 'きょうはてんき');
  assert.deepEqual(r.map((p) => p.candidates[0]), ['今日は', '天気'], '名詞の後の「は」は助詞（葉にしない）');
  assert.ok(r[0].candidates.includes('共は'));
  assert.ok(r[0].candidates.includes('きょうは'));
  assert.ok(r[0].candidates.includes('キョウは'));
});

test('ひらがな以外はそのまま残す', () => {
  const r = convertOffline(dict, 'あしたParisにいく');
  assert.equal(r.map((p) => p.candidates[0]).join(''), '明日Parisに行く');
  assert.deepEqual(r.find((p) => p.reading.startsWith('Paris')).candidates, ['Parisに']);
});

test('辞書にない文字はひらがなのまま', () => {
  assert.equal(convertOffline(dict, 'ぬきょう').map((p) => p.candidates[0]).join(''), 'ぬ今日');
});

test('toKatakana', () => {
  assert.equal(toKatakana('きょうはー'), 'キョウハー');
});
