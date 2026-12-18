import test from 'node:test';
import assert from 'node:assert/strict';
import { regroup, removeStrokes, sameLine, noteText } from '../src/grouping.js';

// (x, y) を左上とする w×h の矩形を斜めになぞるストローク
const st = (id, x, y, w = 40, h = 40) => ({ id, width: 4, points: [[x, y, 0, 0.5], [x + w, y + h, 10, 0.5]] });

test('同じ行に並んだ文字は 1 ブロックになる', () => {
  const strokes = [st('a', 100, 100), st('b', 150, 100), st('c', 200, 105)];
  const { blocks, dirtyIds } = regroup(strokes, []);
  assert.equal(blocks.length, 1);
  assert.deepEqual(blocks[0].strokeIds.sort(), ['a', 'b', 'c']);
  assert.equal(dirtyIds.length, 1);
});

test('別の行は別ブロックになる', () => {
  const strokes = [st('a', 100, 100), st('b', 100, 200)];
  assert.equal(regroup(strokes, []).blocks.length, 2);
});

test('横に大きく離れた文字は別ブロックになる', () => {
  const strokes = [st('a', 100, 100), st('b', 600, 100)];
  assert.equal(regroup(strokes, []).blocks.length, 2);
});

test('濁点や長音のような小さい・平たい線も同じ行に入る', () => {
  const kana = st('a', 100, 100, 40, 40);
  const dakuten = st('d', 145, 95, 6, 6);
  const choon = { id: 'c', width: 4, points: [[190, 120, 0, 0.5], [230, 121, 5, 0.5]] };
  const { blocks } = regroup([kana, dakuten, choon], []);
  assert.equal(blocks.length, 1);
});

test('後から書き足した文字は既存ブロックに合流し、既存 ID を引き継ぐ', () => {
  const s1 = [st('a', 100, 100)];
  const first = regroup(s1, []).blocks;
  first[0].status = 'done';
  first[0].text = 'あ';
  const s2 = [...s1, st('b', 150, 100)];
  const { blocks, dirtyIds } = regroup(s2, first);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].id, first[0].id);
  assert.deepEqual(dirtyIds, [first[0].id]);
});

test('変更のないブロックは再認識対象にならない', () => {
  const s1 = [st('a', 100, 100)];
  const first = regroup(s1, []).blocks;
  const { blocks, dirtyIds } = regroup([...s1, st('b', 100, 300)], first);
  assert.equal(blocks.length, 2);
  assert.equal(dirtyIds.length, 1);
  assert.notEqual(dirtyIds[0], first[0].id);
});

test('ストローク削除でブロックが縮み、空なら消える', () => {
  const strokes = [st('a', 100, 100), st('b', 150, 100), st('c', 100, 300)];
  const { blocks } = regroup(strokes, []);
  const left = strokes.filter((s) => s.id !== 'b' && s.id !== 'c');
  const r = removeStrokes(left, blocks, ['b', 'c']);
  assert.equal(r.blocks.length, 1);
  assert.deepEqual(r.blocks[0].strokeIds, ['a']);
  assert.equal(r.dirtyIds.length, 1);
});

test('sameLine: 縦にずれた同じ大きさの文字は別行', () => {
  assert.equal(sameLine({ x: 0, y: 0, w: 40, h: 40 }, { x: 50, y: 35, w: 40, h: 40 }), false);
});

test('noteText は上から、同じ高さなら左から並べる', () => {
  const b = (text, x, y) => ({ text, bbox: { x, y, w: 40, h: 40 } });
  assert.equal(noteText([b('下', 0, 200), b('右', 300, 0), b('左', 0, 5)]), '左\n右\n下');
});
