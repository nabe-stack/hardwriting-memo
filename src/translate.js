// 日本語 → 英語・フランス語の翻訳。すべて無料。
//  オンライン: Google 翻訳（非公式の公開エンドポイント）→ だめなら MyMemory（無料枠: 1 日 5000 文字）
//  オフライン: 端末内モデル（Transformers.js + opus-mt）。フランス語は日本語→英語→フランス語の 2 段階。
// 訳した結果は行ごとに cache（メモに保存される）に入れ、同じ行は訳し直さない。

export const LANGS = {
  en: { label: 'English', name: '英語', models: ['Xenova/opus-mt-ja-en'], sizeMB: 115 },
  fr: { label: 'Français', name: 'フランス語', models: ['Xenova/opus-mt-ja-en', 'Xenova/opus-mt-en-fr'], sizeMB: 228 }, // 英語分を含む
};

// ---------- オンライン ----------
async function google(text, lang, signal) {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=ja&tl=${lang}&dt=t&q=${encodeURIComponent(text)}`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Google HTTP ${res.status}`);
  const data = await res.json();
  return data[0].map((x) => x[0]).join('');
}

async function myMemory(text, lang, signal) {
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=ja|${lang}`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`MyMemory HTTP ${res.status}`);
  const data = await res.json();
  if (data.responseStatus !== 200 || data.quotaFinished) throw new Error(`MyMemory: ${data.responseDetails || data.responseStatus}`);
  return data.responseData.translatedText;
}

const ONLINE = [
  { name: 'Google 翻訳（オンライン）', fn: google },
  { name: 'MyMemory（オンライン）', fn: myMemory },
];

// ---------- オフライン（Web Worker） ----------
let worker = null;
let seq = 0;
const waiting = new Map();

function call(msg, onProgress) {
  worker ??= (() => {
    const w = new Worker(new URL('./translate-worker.js', import.meta.url), { type: 'module' });
    w.onmessage = ({ data }) => {
      const p = waiting.get(data.id);
      if (!p) return;
      if (data.progress) { p.onProgress?.(data.progress); return; }
      waiting.delete(data.id);
      data.error ? p.reject(new Error(data.error)) : p.resolve(data.result);
    };
    w.onerror = (e) => {
      for (const p of waiting.values()) p.reject(new Error(e.message || '翻訳モデルを起動できません'));
      waiting.clear();
      worker = null;
    };
    return w;
  })();
  const id = ++seq;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject, onProgress });
    worker.postMessage({ id, ...msg });
  });
}

const READY_KEY = 'memo-tr-models';
const readyModels = () => new Set(JSON.parse(localStorage.getItem(READY_KEY) || '[]'));
export const offlineReady = (lang) => LANGS[lang].models.every((m) => readyModels().has(m));

// モデルをダウンロードしてキャッシュに入れる。onProgress({ loaded, total }) はバイト数。
export async function prepareOffline(lang, onProgress) {
  const files = new Map();
  for (const model of LANGS[lang].models) {
    await call({ type: 'load', model }, (p) => {
      if (p.status !== 'progress' && p.status !== 'done') return;
      const key = `${model}/${p.file}`;
      const prev = files.get(key) || { loaded: 0, total: 0 };
      files.set(key, { loaded: p.loaded ?? prev.total, total: p.total ?? prev.total });
      let loaded = 0, total = 0;
      for (const f of files.values()) { loaded += f.loaded; total += f.total; }
      onProgress?.({ loaded, total });
    });
    const s = readyModels();
    s.add(model);
    localStorage.setItem(READY_KEY, JSON.stringify([...s]));
  }
}

async function offline(texts, lang) {
  let out = texts;
  for (const model of LANGS[lang].models) out = await call({ type: 'translate', model, texts: out });
  return out;
}

// ---------- まとめ ----------
// lines: 日本語の行。cache: { 日本語の行: 訳 }（書き換える）
// 戻り値: { lines: 訳の配列, engine: 使ったエンジン名 | null（すべてキャッシュ） }
export async function translateLines(lines, lang, cache) {
  const todo = [...new Set(lines.filter((l) => l.trim() && !(l in cache)))];
  let engine = null;
  if (todo.length) {
    let done = false;
    let lastError = null;
    if (navigator.onLine) {
      for (const e of ONLINE) {
        try {
          const signal = AbortSignal.timeout(8000);
          const res = await Promise.all(todo.map((t) => e.fn(t, lang, signal)));
          todo.forEach((t, i) => { cache[t] = res[i]; });
          engine = e.name;
          done = true;
          break;
        } catch (err) {
          lastError = err;
          console.warn(`${e.name} に失敗`, err);
        }
      }
    }
    if (!done) {
      if (!offlineReady(lang)) {
        throw new Error(navigator.onLine
          ? `オンライン翻訳に失敗しました（${lastError?.message}）。オフライン翻訳を準備すると端末内で訳せます。`
          : 'オフライン翻訳が未準備です。ネットにつないで「オフライン翻訳を準備」を押してください。');
      }
      const res = await offline(todo, lang);
      todo.forEach((t, i) => { cache[t] = res[i]; });
      engine = '端末内モデル（オフライン）';
    }
  }
  return { lines: lines.map((l) => (l.trim() ? cache[l] ?? '' : '')), engine };
}
