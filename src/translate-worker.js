// 端末内翻訳（オフライン）。画面の操作が止まらないよう Web Worker で動かす。
// Transformers.js と ONNX Runtime の WASM は vendor/transformers/ に置く（scripts/fetch-vendor.sh）。
// モデルは初回だけ Hugging Face からダウンロードし、ブラウザのキャッシュに保存される。
import { pipeline, env } from '../vendor/transformers/transformers.min.js';

env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.wasmPaths = new URL('../vendor/transformers/', import.meta.url).href;
env.backends.onnx.wasm.numThreads = 1; // GitHub Pages ではマルチスレッド（SharedArrayBuffer）が使えない

const pipes = new Map();

function load(model, onProgress) {
  if (!pipes.has(model)) {
    const p = pipeline('translation', model, { dtype: 'q8', progress_callback: onProgress });
    p.catch(() => pipes.delete(model));
    pipes.set(model, p);
  }
  return pipes.get(model);
}

self.onmessage = async ({ data }) => {
  const { id, type, model, texts } = data;
  try {
    if (type === 'load') {
      await load(model, (p) => self.postMessage({ id, progress: p }));
      self.postMessage({ id, ok: true });
    } else if (type === 'translate') {
      const tr = await load(model);
      const out = await tr(texts, { max_new_tokens: 256 });
      self.postMessage({ id, ok: true, result: out.map((o) => o.translation_text) });
    }
  } catch (e) {
    self.postMessage({ id, error: String(e?.message || e) });
  }
};
