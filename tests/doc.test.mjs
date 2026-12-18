import test from 'node:test';
import assert from 'node:assert/strict';
import { docText, docLines, moveSegment, migrateNote, brSegment, DOC_VERSION } from '../src/doc.js';

const seg = (id, text) => ({ id, type: 'text', text });

test('docText は改行セグメントを \\n にする', () => {
  assert.equal(docText([seg('a', '今日は'), seg('b', '晴れ'), brSegment(), seg('c', 'Memo')]), '今日は晴れ\nMemo');
});

test('moveSegment: 後ろへ・前へ・末尾へ・同じ位置', () => {
  const s = ['a', 'b', 'c', 'd'].map((x) => seg(x, x));
  const ids = (arr) => arr.map((x) => x.id).join('');
  assert.equal(ids(moveSegment(s, 0, 3)), 'bcad');
  assert.equal(ids(moveSegment(s, 3, 1)), 'adbc');
  assert.equal(ids(moveSegment(s, 1, 4)), 'acdb');
  assert.equal(ids(moveSegment(s, 1, 1)), 'abcd');
  assert.equal(ids(moveSegment(s, 1, 2)), 'abcd');
  assert.equal(ids(s), 'abcd', '元の配列は変更しない');
});

test('migrateNote: 旧形式を読み順のセグメントに変換し、行替えに改行を入れる', () => {
  const st = (id) => ({ id, width: 4, points: [[0, 0, 0, 0.5]] });
  const old = {
    id: 'n1', title: 't', font: 'yomogi', cloud: true, pageH: 1700,
    strokes: [st('s1'), st('s2'), st('s3'), st('s4')],
    blocks: [
      { id: 'b2', strokeIds: ['s2'], bbox: { x: 300, y: 100, w: 50, h: 40 }, text: '右', status: 'done' },
      { id: 'b3', strokeIds: ['s3'], bbox: { x: 0, y: 300, w: 50, h: 40 }, text: '下', status: 'done' },
      { id: 'b1', strokeIds: ['s1'], bbox: { x: 0, y: 105, w: 50, h: 40 }, text: '左', status: 'done' },
    ],
  };
  const n = migrateNote(old);
  assert.equal(n.version, DOC_VERSION);
  assert.equal(n.pages.length, 1);
  assert.equal(n.page, 0);
  const [pg] = n.pages;
  assert.equal(docText(pg.segments), '左右\n下');
  assert.deepEqual(pg.segments[0].strokes.map((s) => s.id), ['s1']);
  assert.deepEqual(pg.pad.map((s) => s.id), ['s4'], 'どこにも属さない手書きは手書き欄に戻す');
  assert.equal(n.segments, undefined);
  assert.equal(n.font, 'yomogi');
  assert.equal(n.cloud, true);
  assert.equal(n.blocks, undefined);
  assert.equal(migrateNote(n), n, '新形式はそのまま');
});

test('docLines は認識済みの文字だけを行ごとに返す', () => {
  const segs = [
    { id: 'a', type: 'text', text: '今日は', status: 'done' },
    { id: 'b', type: 'text', text: '', status: 'pending' },
    { id: 'c', type: 'text', text: '晴れ', status: 'done' },
    brSegment(),
    { id: 'd', type: 'text', text: '古い', status: 'error' },
    { id: 'e', type: 'text', text: 'です', status: 'done' },
  ];
  assert.deepEqual(docLines(segs), ['今日は晴れ', 'です']);
});

import { kanaRuns, applyConversion, inkGroups } from '../src/doc.js';

const t = (id, text, extra = {}) => ({ id, type: 'text', text, status: 'done', strokes: [{ id: `${id}s` }], bbox: { x: 0, y: 0, w: 10, h: 10 }, ...extra });

test('kanaRuns: 改行・変換済み・手修正・認識中で区切り、ひらがなを含む区間だけ返す', () => {
  const segs = [
    t('a', 'きょう'), t('b', 'は'), brSegment(),
    t('c', 'Paris'),
    t('d', 'に'), t('e', '行く', { converted: true }), t('f', 'あした'),
    t('g', 'て', { edited: true }), t('h', 'ん', { status: 'pending' }), t('i', 'ABC'),
  ];
  assert.deepEqual(kanaRuns(segs), [['a', 'b'], ['c', 'd'], ['f']]);
});

test('applyConversion: 文節ごとのセグメントに置き換え、元の手書きを引き継ぐ', () => {
  const segs = [t('x', '前'), t('a', 'きょう'), t('b', 'はいい'), t('c', 'てんき'), t('y', '後', { converted: true })];
  const phrases = [
    { reading: 'きょうは', candidates: ['今日は', 'きょうは'] },
    { reading: 'いいてんき', candidates: ['いい天気', '良い天気'] },
  ];
  const out = applyConversion(segs, ['a', 'b', 'c'], ['きょう', 'はいい', 'てんき'], phrases);
  assert.deepEqual(out.map((s) => s.text), ['前', '今日は', 'いい天気', '後']);
  assert.equal(out[1].reading, 'きょうは');
  assert.ok(out[1].converted);
  assert.deepEqual(out[1].ink.map((g) => g.strokes[0].id), ['as', 'bs'], '「きょう」と「はいい」の手書き');
  assert.deepEqual(out[2].ink.map((g) => g.strokes[0].id), ['bs', 'cs'], '「はいい」と「てんき」の手書き');
  assert.deepEqual(inkGroups(out[2]), out[2].ink);
  assert.equal(out[0], segs[0], '区間の外はそのまま');
});

test('applyConversion: 区間が変わっていたら null', () => {
  const segs = [t('a', 'きょう'), t('b', 'は')];
  const p = [{ reading: 'きょうは', candidates: ['今日は'] }];
  assert.equal(applyConversion([segs[1], segs[0]], ['a', 'b'], ['きょう', 'は'], p), null, '並べ替え');
  assert.equal(applyConversion([t('a', 'きよう'), segs[1]], ['a', 'b'], ['きょう', 'は'], p), null, '修正');
  assert.equal(applyConversion(segs, ['a', 'b'], ['きょう', 'は'], [{ reading: 'きょ', candidates: ['x'] }]), null, '読みが合わない');
  assert.notEqual(applyConversion(segs, ['a', 'b'], ['きょう', 'は'], p), null);
});

import { noteHeadline } from '../src/doc.js';

test('migrateNote: 版 2（ページなし）を 1 ページ目に移す', () => {
  const segs = [{ id: 'a', type: 'text', text: 'こんにちは', status: 'done' }];
  const n = migrateNote({ id: 'n', version: 2, title: '', segments: segs, pad: [{ id: 's' }], tr: { en: { x: 'y' } } });
  assert.equal(n.version, DOC_VERSION);
  assert.deepEqual(n.pages[0].segments, segs);
  assert.deepEqual(n.pages[0].pad, [{ id: 's' }]);
  assert.deepEqual(n.tr, { en: { x: 'y' } }, '訳のキャッシュは残す');
});

test('noteHeadline: 最初に文字があるページの 1 行目', () => {
  const t = (text) => ({ id: text, type: 'text', text, status: 'done' });
  assert.equal(noteHeadline({ pages: [{ segments: [] }, { segments: [brSegment(), t('二枚目'), brSegment(), t('x')] }] }), '二枚目');
  assert.equal(noteHeadline({ pages: [{ segments: [] }] }), '');
});
