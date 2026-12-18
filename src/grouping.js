// 手書きストロークを「行（ブロック）」単位にまとめる純粋関数群。
// DOM に依存しないので Node でテストできる。

export function strokeBBox(stroke) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const [x, y] of stroke.points) {
    if (x < x1) x1 = x;
    if (y < y1) y1 = y;
    if (x > x2) x2 = x;
    if (y > y2) y2 = y;
  }
  const r = (stroke.width || 0) / 2;
  return { x: x1 - r, y: y1 - r, w: x2 - x1 + 2 * r, h: y2 - y1 + 2 * r };
}

export function unionBBox(a, b) {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  const x2 = Math.max(a.x + a.w, b.x + b.w), y2 = Math.max(a.y + a.h, b.y + b.h);
  return { x, y, w: x2 - x, h: y2 - y };
}

// 2 つの領域が同じ行に属するか。
// 縦方向に十分重なり（小さい記号は中心が相手の高さ内にある）、横の隙間が文字高さ程度以内なら同じ行とみなす。
export function sameLine(a, b, opts = {}) {
  const minH = opts.minH ?? 24;
  const gapRatio = opts.gapRatio ?? 1.2;
  const ha = Math.max(a.h, 1), hb = Math.max(b.h, 1);
  const [small, big] = ha < hb ? [a, b] : [b, a];
  const lineH = Math.max(big.h, minH);

  const vOverlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  let vertical = vOverlap >= 0.4 * Math.min(ha, hb);
  if (!vertical && small.h < 0.6 * lineH) {
    const cy = small.y + small.h / 2;
    const pad = 0.25 * lineH;
    vertical = cy >= big.y - pad && cy <= big.y + big.h + pad;
  }
  if (!vertical) return false;

  const xGap = Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w));
  return xGap <= gapRatio * lineH;
}

let seq = 0;
export const newId = (p) => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;

// 既存ブロックと未所属ストロークから新しいブロック構成を作る。
// 戻り値: { blocks, dirtyIds }  dirtyIds は再認識が必要なブロック。
export function regroup(strokes, blocks, opts) {
  const byId = new Map(strokes.map((s) => [s.id, s]));
  const owned = new Set(blocks.flatMap((b) => b.strokeIds));

  const groups = blocks.map((b) => ({
    block: b,
    strokeIds: [...b.strokeIds],
    bbox: b.bbox,
    dirty: false,
  }));
  for (const s of strokes) {
    if (owned.has(s.id)) continue;
    groups.push({ block: null, strokeIds: [s.id], bbox: strokeBBox(s), dirty: true });
  }

  // 新しいストロークを含むグループを起点に、つながるものを繰り返し統合する。
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < groups.length && !merged; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        const a = groups[i], b = groups[j];
        if (!a.dirty && !b.dirty) continue;
        if (!sameLine(a.bbox, b.bbox, opts)) continue;
        a.strokeIds.push(...b.strokeIds);
        a.bbox = unionBBox(a.bbox, b.bbox);
        a.dirty = true;
        a.block = a.block || b.block;
        groups.splice(j, 1);
        merged = true;
        break;
      }
    }
  }

  const dirtyIds = [];
  const out = groups.map((g) => {
    if (!g.dirty) return g.block;
    const ids = g.strokeIds.filter((id) => byId.has(id));
    const bbox = ids.map((id) => strokeBBox(byId.get(id))).reduce(unionBBox);
    const block = {
      ...(g.block || { id: newId('b'), text: '', candidates: [], edited: false }),
      strokeIds: ids,
      bbox,
      status: 'pending',
    };
    dirtyIds.push(block.id);
    return block;
  });
  return { blocks: out, dirtyIds };
}

// ストロークを削除した後のブロック更新。空になったブロックは消す。
export function removeStrokes(strokes, blocks, removedIds) {
  const removed = new Set(removedIds);
  const byId = new Map(strokes.map((s) => [s.id, s]));
  const dirtyIds = [];
  const out = [];
  for (const b of blocks) {
    if (!b.strokeIds.some((id) => removed.has(id))) { out.push(b); continue; }
    const ids = b.strokeIds.filter((id) => !removed.has(id) && byId.has(id));
    if (ids.length === 0) continue;
    const bbox = ids.map((id) => strokeBBox(byId.get(id))).reduce(unionBBox);
    out.push({ ...b, strokeIds: ids, bbox, status: 'pending', edited: false });
    dirtyIds.push(b.id);
  }
  return { blocks: out, dirtyIds };
}

// 読み順（上の行から、同じ行なら左から）に並べたテキスト。
export function noteText(blocks) {
  return [...blocks]
    .sort((a, b) => (Math.abs(a.bbox.y - b.bbox.y) < 0.5 * Math.min(a.bbox.h, b.bbox.h)
      ? a.bbox.x - b.bbox.x
      : a.bbox.y - b.bbox.y))
    .map((b) => b.text)
    .filter(Boolean)
    .join('\n');
}
