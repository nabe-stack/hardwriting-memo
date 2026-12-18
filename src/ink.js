// Canvas へのストローク描画。座標は「論理座標」（幅 PAGE_W 固定）で扱い、表示時に拡大縮小する。
export const PAGE_W = 1200;

export class InkCanvas {
  constructor(canvas, { lineGap = 160 } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.scale = 1;
    this.pageH = 600;
    this.lineGap = lineGap;
  }

  // 表示サイズ（CSS px）に合わせる。論理座標の高さは表示の縦横比から決まる。
  resize(displayW, displayH) {
    const dpr = window.devicePixelRatio || 1;
    this.scale = displayW / PAGE_W;
    this.pageH = displayH / this.scale;
    this.canvas.style.width = `${displayW}px`;
    this.canvas.style.height = `${displayH}px`;
    this.canvas.width = Math.round(displayW * dpr);
    this.canvas.height = Math.round(displayH * dpr);
    this.ctx.setTransform(this.scale * dpr, 0, 0, this.scale * dpr, 0, 0);
  }

  toPage(e) {
    const r = this.canvas.getBoundingClientRect();
    return [(e.clientX - r.left) / this.scale, (e.clientY - r.top) / this.scale];
  }

  render(strokes) {
    const { ctx } = this;
    ctx.clearRect(0, 0, PAGE_W, this.pageH);
    ctx.save();
    ctx.strokeStyle = '#e3e7ee';
    ctx.lineWidth = 2;
    for (let y = this.lineGap; y < this.pageH; y += this.lineGap) {
      ctx.beginPath();
      ctx.moveTo(30, y);
      ctx.lineTo(PAGE_W - 30, y);
      ctx.stroke();
    }
    ctx.restore();
    for (const s of strokes) drawStroke(ctx, s);
  }

  drawStroke(s, from = 0) { drawStroke(this.ctx, s, from); }
}

export function drawStroke(ctx, s, from = 0) {
  const pts = s.points;
  ctx.save();
  ctx.strokeStyle = s.color;
  ctx.fillStyle = s.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0][0], pts[0][1], s.width / 2, 0, Math.PI * 2);
    ctx.fill();
  }
  for (let i = Math.max(1, from); i < pts.length; i++) {
    const [x0, y0, , p0] = pts[i - 1];
    const [x1, y1, , p1] = pts[i];
    ctx.lineWidth = s.width * (0.5 + ((p0 + p1) / 2));
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }
  ctx.restore();
}

// 元の手書きを小さな canvas に描く（修正画面で表示する）。
// groups: [{ strokes, bbox }]。漢字変換で複数の書き込みが 1 つになった場合は左から順に並べる。
export function drawThumb(canvas, groups, maxW, maxH) {
  const pad = 10, gap = 30;
  const totalW = groups.reduce((w, g) => w + g.bbox.w, 0) + gap * Math.max(0, groups.length - 1);
  const totalH = Math.max(1, ...groups.map((g) => g.bbox.h));
  const scale = Math.min((maxW - pad * 2) / Math.max(totalW, 1), (maxH - pad * 2) / totalH, 1);
  const dpr = window.devicePixelRatio || 1;
  const w = totalW * scale + pad * 2, h = totalH * scale + pad * 2;
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d');
  let x = 0;
  for (const g of groups) {
    const ox = pad + (x - g.bbox.x) * scale;
    const oy = pad + ((totalH - g.bbox.h) / 2 - g.bbox.y) * scale;
    ctx.setTransform(scale * dpr, 0, 0, scale * dpr, ox * dpr, oy * dpr);
    for (const s of g.strokes) drawStroke(ctx, s);
    x += g.bbox.w + gap;
  }
}

// 点から線分までの距離
function distSeg(px, py, [x0, y0], [x1, y1]) {
  const dx = x1 - x0, dy = y1 - y0;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / len)) : 0;
  return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
}

export function hitStroke(s, x, y, radius) {
  const pts = s.points;
  if (pts.length === 1) return Math.hypot(x - pts[0][0], y - pts[0][1]) <= radius + s.width / 2;
  for (let i = 1; i < pts.length; i++) {
    if (distSeg(x, y, pts[i - 1], pts[i]) <= radius + s.width / 2) return true;
  }
  return false;
}
