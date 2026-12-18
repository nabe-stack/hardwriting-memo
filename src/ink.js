// Canvas へのストローク描画。座標はすべて「ページ座標」（幅 PAGE_W 固定）で扱い、表示時に拡大縮小する。
export const PAGE_W = 1200;
export const LINE_GAP = 80;

export class InkCanvas {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.scale = 1;
    this.pageH = 1700;
  }

  resize(displayW, pageH) {
    const dpr = window.devicePixelRatio || 1;
    this.scale = displayW / PAGE_W;
    this.pageH = pageH;
    const cssH = pageH * this.scale;
    this.canvas.style.width = `${displayW}px`;
    this.canvas.style.height = `${cssH}px`;
    this.canvas.width = Math.round(displayW * dpr);
    this.canvas.height = Math.round(cssH * dpr);
    this.ctx.setTransform(this.scale * dpr, 0, 0, this.scale * dpr, 0, 0);
  }

  toPage(e) {
    const r = this.canvas.getBoundingClientRect();
    return [(e.clientX - r.left) / this.scale, (e.clientY - r.top) / this.scale];
  }

  // alphaOf(stroke) が 0 のストロークは描かない
  render(strokes, alphaOf) {
    const { ctx } = this;
    ctx.clearRect(0, 0, PAGE_W, this.pageH);
    ctx.save();
    ctx.strokeStyle = '#e3e7ee';
    ctx.lineWidth = 1.5;
    for (let y = LINE_GAP; y < this.pageH; y += LINE_GAP) {
      ctx.beginPath();
      ctx.moveTo(40, y);
      ctx.lineTo(PAGE_W - 40, y);
      ctx.stroke();
    }
    ctx.restore();
    for (const s of strokes) {
      const a = alphaOf(s);
      if (a > 0) this.drawStroke(s, a);
    }
  }

  drawStroke(s, alpha = 1, from = 0) {
    const { ctx } = this;
    const pts = s.points;
    ctx.save();
    ctx.globalAlpha = alpha;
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
