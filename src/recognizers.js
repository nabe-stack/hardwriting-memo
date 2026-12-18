// 手書き認識エンジン。すべて無料。
//  - google  : Google 手書き入力（Google 入力ツールが使う非公式の公開エンドポイント）。オンライン専用。高精度。
//  - native  : ブラウザ標準の Handwriting Recognition API（主に ChromeOS の Chrome）。オフライン。
//  - tesseract: Tesseract.js（端末内で動く OCR）。オフライン。手書きの精度は低め。
//
// 共通インターフェース: recognize(strokes, bbox) => Promise<{ text, candidates: string[] }>

const GOOGLE_URL = 'https://inputtools.google.com/request?ime=handwriting&app=memo&dbg=0&cs=1&oe=UTF-8';

export const googleRecognizer = {
  name: 'Google 手書き入力（オンライン）',
  async recognize(strokes, bbox, { language = 'ja', signal } = {}) {
    const ink = strokes.map((s) => {
      const xs = [], ys = [], ts = [];
      const t0 = strokes[0].points[0][2];
      for (const [x, y, t] of s.points) {
        xs.push(Math.round(x - bbox.x));
        ys.push(Math.round(y - bbox.y));
        ts.push(Math.round(t - t0));
      }
      return [xs, ys, ts];
    });
    const body = {
      options: 'enable_pre_space',
      requests: [{
        writing_guide: { writing_area_width: Math.round(bbox.w), writing_area_height: Math.round(bbox.h) },
        ink,
        language,
      }],
    };
    const res = await fetch(GOOGLE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data[0] !== 'SUCCESS') throw new Error(String(data[0]));
    const candidates = data[1]?.[0]?.[1] ?? [];
    return { text: candidates[0] ?? '', candidates: candidates.slice(0, 8) };
  },
};

let nativeRec;
export const nativeRecognizer = {
  name: 'ブラウザ標準（オフライン）',
  async available() {
    if (!('createHandwritingRecognizer' in navigator)) return false;
    try {
      const q = await navigator.queryHandwritingRecognizer?.({ languages: ['ja'] });
      return !!q;
    } catch { return false; }
  },
  async recognize(strokes) {
    nativeRec ??= await navigator.createHandwritingRecognizer({ languages: ['ja'] });
    const drawing = nativeRec.startDrawing({ recognitionType: 'text', alternatives: 5 });
    const t0 = strokes[0].points[0][2];
    for (const s of strokes) {
      const st = new HandwritingStroke();
      for (const [x, y, t] of s.points) st.addPoint({ x, y, t: t - t0 });
      drawing.addStroke(st);
    }
    const preds = await drawing.getPrediction();
    drawing.clear?.();
    const candidates = preds.map((p) => p.text);
    return { text: candidates[0] ?? '', candidates };
  },
};

// ---- Tesseract.js（vendor/tesseract にファイルがある場合のみ） ----
let tessWorker;
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src;
    el.onload = resolve;
    el.onerror = () => reject(new Error(`読み込み失敗: ${src}`));
    document.head.appendChild(el);
  });
}

async function getTesseract() {
  if (tessWorker) return tessWorker;
  tessWorker = (async () => {
    if (!window.Tesseract) await loadScript('vendor/tesseract/tesseract.min.js');
    const abs = (p) => new URL(p, location.href).href;
    const w = await window.Tesseract.createWorker('jpn+eng', 1, {
      workerPath: abs('vendor/tesseract/worker.min.js'),
      corePath: abs('vendor/tesseract/core'),
      langPath: abs('vendor/tesseract/lang'),
      workerBlobURL: false,
    });
    await w.setParameters({ tessedit_pageseg_mode: '7' }); // 1 行として認識
    return w;
  })();
  tessWorker.catch(() => { tessWorker = null; });
  return tessWorker;
}

// ストロークを白地に黒で描き、OCR しやすい大きさにする。
function rasterize(strokes, bbox) {
  const targetH = 64;
  const scale = targetH / Math.max(bbox.h, 24);
  const pad = 24;
  const c = document.createElement('canvas');
  c.width = Math.ceil(bbox.w * scale + pad * 2);
  c.height = Math.ceil(bbox.h * scale + pad * 2);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.strokeStyle = '#000';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(3, targetH / 14);
  for (const s of strokes) {
    ctx.beginPath();
    s.points.forEach(([x, y], i) => {
      const px = (x - bbox.x) * scale + pad, py = (y - bbox.y) * scale + pad;
      i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
    });
    if (s.points.length === 1) ctx.lineTo((s.points[0][0] - bbox.x) * scale + pad + 0.1, (s.points[0][1] - bbox.y) * scale + pad);
    ctx.stroke();
  }
  return c;
}

// Tesseract の日本語出力は文字間に空白が入るので、日本語の文字同士の間の空白を除く。
export function tidyOcrText(t) {
  const jp = '\\u3000-\\u30ff\\u3400-\\u9fff\\uff00-\\uffef';
  return t.replace(/\s*\n\s*/g, ' ')
    .replace(new RegExp(`([${jp}])\\s+(?=[${jp}])`, 'g'), '$1')
    .trim();
}

export const tesseractRecognizer = {
  name: 'Tesseract.js（オフライン）',
  async recognize(strokes, bbox) {
    const w = await getTesseract();
    const { data } = await w.recognize(rasterize(strokes, bbox));
    const text = tidyOcrText(data.text || '');
    return { text, candidates: text ? [text] : [] };
  },
};

// ---- 自動選択 ----
export function createRecognizer({ getMode, vendor, onEngine }) {
  let nativeOk = null;

  async function offlineEngine() {
    nativeOk ??= await nativeRecognizer.available();
    if (nativeOk) return nativeRecognizer;
    if (vendor?.tesseract) return tesseractRecognizer;
    return null;
  }

  return async function recognize(strokes, bbox) {
    const mode = getMode();
    const online = navigator.onLine;
    if (mode !== 'offline' && online) {
      try {
        const r = await googleRecognizer.recognize(strokes, bbox, { signal: AbortSignal.timeout(6000) });
        onEngine(googleRecognizer.name);
        return r;
      } catch (e) {
        if (mode === 'google') throw e;
        console.warn('オンライン認識に失敗。オフラインに切り替えます', e);
      }
    }
    if (mode === 'google') throw new Error('オフラインのためオンライン認識を使えません');
    const eng = await offlineEngine();
    if (!eng) throw new Error('オフライン認識の準備がありません（README の「オフライン用ファイルの取得」を参照）');
    const r = await eng.recognize(strokes, bbox);
    onEngine(eng.name);
    return r;
  };
}
