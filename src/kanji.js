// かな漢字変換。すべて無料。
//  オンライン: Google の変換（transliterate、キー不要）。文節ごとに候補を返す。
//  オフライン: Mozc の辞書で端末内変換（kanji-core.js）。辞書は vendor/kanji/（scripts/fetch-vendor.sh）。
import { KanaDict, convertOffline, toKatakana } from './kanji-core.js';

export const hasHiragana = (s) => /[\u3041-\u3096]/.test(s);

async function google(text, signal) {
  const url = `https://www.google.com/transliterate?langpair=ja-Hira%7Cja&text=${encodeURIComponent(text)}`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  // 文節の読みをつなげると元の文になることを確かめる（「,」などで区切られた場合に備える）
  if (data.map((d) => d[0]).join('') !== text) throw new Error('変換結果が入力と合いません');
  return data.map(([reading, cands]) => ({ reading, candidates: [...new Set([...cands, reading, toKatakana(reading)])] }));
}

let dictPromise = null;
function loadDict() {
  dictPromise ??= (async () => {
    const get = async (f, type) => {
      const r = await fetch(`vendor/kanji/${f}`);
      if (!r.ok) throw new Error(`辞書を読み込めません（${f}）`);
      return r[type]();
    };
    const [text, conn, meta] = await Promise.all([get('dict.txt', 'text'), get('conn.bin', 'arrayBuffer'), get('meta.json', 'json')]);
    return new KanaDict(text, new Uint8Array(conn), meta);
  })();
  dictPromise.catch(() => { dictPromise = null; });
  return dictPromise;
}

// text を文節ごとに変換する。戻り値: { phrases: [{ reading, candidates }], engine }
export async function convertKana(text, { offlineAvailable }) {
  if (navigator.onLine) {
    try {
      return { phrases: await google(text, AbortSignal.timeout(5000)), engine: 'Google（オンライン）' };
    } catch (e) {
      console.warn('オンラインの漢字変換に失敗', e);
    }
  }
  if (!offlineAvailable) throw new Error('オフラインの漢字変換の辞書がありません');
  return { phrases: convertOffline(await loadDict(), text), engine: '端末内の辞書（オフライン）' };
}
