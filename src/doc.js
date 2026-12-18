// 上部の文章（セグメントの並び）を扱う純粋関数。DOM に依存しない。
//
// セグメント:
//   { id, type: 'text', text, candidates, status: 'pending'|'done'|'error', edited, strokes, bbox }
//   { id, type: 'br' }   改行
// strokes は変換前の手書き（元の筆跡を残すため保持する）。

import { newId } from './grouping.js';

export const DOC_VERSION = 2;

export function textSegment(strokes, bbox) {
  return { id: newId('g'), type: 'text', text: '', candidates: [], status: 'pending', edited: false, strokes, bbox };
}
export const brSegment = () => ({ id: newId('g'), type: 'br' });

// 文章全体のテキスト
export function docText(segments) {
  return segments.map((s) => (s.type === 'br' ? '\n' : s.text || '')).join('');
}

// 翻訳用の行。認識が終わった文字だけを使い、改行で区切る。
export function docLines(segments) {
  return segments
    .map((s) => (s.type === 'br' ? '\n' : s.status === 'done' ? s.text || '' : ''))
    .join('')
    .split('\n');
}

// from 番目のセグメントを、移動前の並びで to 番目の位置（0〜length）に差し込む
export function moveSegment(segments, from, to) {
  if (from === to || from + 1 === to) return segments;
  const out = [...segments];
  const [seg] = out.splice(from, 1);
  out.splice(to > from ? to - 1 : to, 0, seg);
  return out;
}

// 読み順（上の行から、同じ行なら左から）
export function readingOrder(blocks) {
  return [...blocks].sort((a, b) => (sameRow(a, b) ? a.bbox.x - b.bbox.x : a.bbox.y - b.bbox.y));
}
const sameRow = (a, b) => Math.abs(a.bbox.y - b.bbox.y) < 0.5 * Math.min(a.bbox.h, b.bbox.h);

// 旧形式（ページ上に配置した blocks + strokes）のメモを新形式に変換する。
// 行が変わるところには改行を入れる。どのブロックにも属さない手書きは手書き欄に戻す。
export function migrateNote(note) {
  if (note.version >= DOC_VERSION) return note;
  const strokes = note.strokes || [];
  const byId = new Map(strokes.map((s) => [s.id, s]));
  const used = new Set();
  const segments = [];
  let prev = null;
  for (const b of readingOrder(note.blocks || [])) {
    if (prev && !sameRow(prev, b)) segments.push(brSegment());
    const ss = b.strokeIds.map((id) => byId.get(id)).filter(Boolean);
    ss.forEach((s) => used.add(s.id));
    segments.push({
      id: b.id, type: 'text', text: b.text || '', candidates: b.candidates || [],
      status: b.status === 'done' && b.text ? 'done' : 'pending', edited: !!b.edited,
      strokes: ss, bbox: b.bbox,
    });
    prev = b;
  }
  const { strokes: _s, blocks: _b, pageH: _p, ...rest } = note;
  return { ...rest, version: DOC_VERSION, segments, pad: strokes.filter((s) => !used.has(s.id)) };
}
