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
  assert.equal(docText(n.segments), '左右\n下');
  assert.deepEqual(n.segments[0].strokes.map((s) => s.id), ['s1']);
  assert.deepEqual(n.pad.map((s) => s.id), ['s4'], 'どこにも属さない手書きは手書き欄に戻す');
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
