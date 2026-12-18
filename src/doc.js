// 上部の文章（セグメントの並び）を扱う純粋関数。DOM に依存しない。
//
// セグメント:
//   { id, type: 'text', text, candidates, status: 'pending'|'done'|'error', edited, strokes, bbox }
//   { id, type: 'br' }   改行
// strokes は変換前の手書き（元の筆跡を残すため保持する）。

import { newId } from './grouping.js';

export const DOC_VERSION = 3; // 3: ページ（pages）を追加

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
  const v2 = note.version >= 2 ? note : migrateV1(note);
  // 2 → 3: 文章と手書き欄を 1 ページ目にする
  const { segments = [], pad = [], ...rest } = v2;
  return { ...rest, version: DOC_VERSION, pages: [{ id: newId('p'), segments, pad }], page: 0 };
}

export const blankPage = () => ({ id: newId('p'), segments: [], pad: [] });

// メモ一覧に出す見出し（最初に文字があるページの 1 行目）
export function noteHeadline(note) {
  for (const p of note.pages) {
    const line = docText(p.segments).split('\n').find((l) => l.trim());
    if (line) return line;
  }
  return '';
}

// 1 → 2: ページ上に配置した blocks + strokes を、読み順の文章に変換する
function migrateV1(note) {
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
  return { ...rest, version: 2, segments, pad: strokes.filter((s) => !used.has(s.id)) };
}

// ---------- かな漢字変換 ----------
// テキストセグメントの手書き。漢字変換で複数がまとまったものは ink に複数入る。
export function inkGroups(seg) {
  if (seg.ink) return seg.ink;
  return seg.strokes?.length ? [{ strokes: seg.strokes, bbox: seg.bbox }] : [];
}

// 変換の対象: 認識済みで、まだ変換も手修正もしていない文字
const convertible = (s) => s.type === 'text' && s.status === 'done' && !s.converted && !s.edited && !!s.text;

// 対象が続く区間（改行や対象外の文字で区切る）のうち、ひらがなを含むもの。戻り値: [[id, ...], ...]
export function kanaRuns(segments) {
  const runs = [];
  let cur = [];
  const flush = () => {
    if (cur.some((s) => /[\u3041-\u3096]/.test(s.text))) runs.push(cur.map((s) => s.id));
    cur = [];
  };
  for (const s of segments) {
    if (convertible(s)) cur.push(s);
    else flush();
  }
  flush();
  return runs;
}

// 区間 runIds を、変換結果 phrases（文節ごと）のセグメントに置き換えた新しい配列を返す。
// 区間がもう変わっていたら（並べ替え・修正・削除など）null。
export function applyConversion(segments, runIds, texts, phrases) {
  const start = segments.findIndex((s) => s.id === runIds[0]);
  if (start < 0) return null;
  const run = segments.slice(start, start + runIds.length);
  if (run.length !== runIds.length || run.some((s, i) => s.id !== runIds[i] || s.text !== texts[i] || !convertible(s))) return null;
  if (phrases.map((p) => p.reading).join('') !== texts.join('')) return null;

  // 各文節が元のどのセグメントにまたがるかを文字の位置で求め、その手書きを引き継ぐ
  const ranges = [];
  let pos = 0;
  for (const s of run) { ranges.push([pos, pos + s.text.length, s]); pos += s.text.length; }
  let at = 0;
  const out = phrases.map((p) => {
    const a = at, b = at + p.reading.length;
    at = b;
    const ink = ranges.filter(([x, y]) => x < b && y > a).flatMap(([, , s]) => inkGroups(s));
    return {
      id: newId('g'), type: 'text', text: p.candidates[0], candidates: p.candidates, reading: p.reading,
      converted: true, status: 'done', edited: false, ink,
    };
  });
  return [...segments.slice(0, start), ...out, ...segments.slice(start + run.length)];
}
