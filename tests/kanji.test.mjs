import test from 'node:test';
import assert from 'node:assert/strict';
import { KanaDict, convertOffline, toKatakana } from '../src/kanji-core.js';

// 本物の辞書（Mozc）から抜き出した値に近い、小さな辞書
const rows = {
  あした: [['明日', 3104], ['あした', 4347]],
  いい: [['いい', 1], ['言い', 1], ['良い', 392]],
  いく: [['いく', 0], ['行く', 9]],
  きょう: [['今日', 121], ['共', 2474]],
  です: [['です', 42]],
  てんき: [['天気', 4140]],
  は: [['は', 0], ['葉', 406]],
  ぱり: [['パリ', 5000]],
  に: [['に', 0], ['二', 3000]],
};
const text = `${Object.keys(rows).sort().map((r) => [r, ...rows[r].flat()].join('\t')).join('\n')}\n`;
const dict = new KanaDict(text);

test('辞書を二分探索で引ける', () => {
  assert.deepEqual(dict.lookup('きょう'), [['今日', 121], ['共', 2474]]);
  assert.equal(dict.lookup('きょ'), null);
  assert.equal(dict.lookup('あ'), null);
  assert.deepEqual(dict.lookup('に')[0], ['に', 0]);
});

test('文節に分けて変換し、付属語は前の語につける', () => {
  const r = convertOffline(dict, 'きょうはいいてんきです');
  assert.deepEqual(r.map((p) => p.reading), ['きょうは', 'いい', 'てんきです']);
  assert.deepEqual(r.map((p) => p.candidates[0]), ['今日は', 'いい', '天気です']);
  assert.ok(r[0].candidates.includes('きょうは'), 'ひらがなの候補');
  assert.ok(r[0].candidates.includes('キョウは'), 'カタカナの候補');
});

test('ひらがな以外はそのまま残す', () => {
  const r = convertOffline(dict, 'あしたParisにいく');
  assert.equal(r.map((p) => p.candidates[0]).join(''), '明日Parisにいく');
  assert.deepEqual(r.find((p) => p.reading === 'Paris').candidates, ['Paris']);
});

test('辞書にない文字はひらがなのまま', () => {
  const r = convertOffline(dict, 'ぬきょう');
  assert.equal(r.map((p) => p.candidates[0]).join(''), 'ぬ今日');
});

test('toKatakana', () => {
  assert.equal(toKatakana('きょうはー'), 'キョウハー');
});
