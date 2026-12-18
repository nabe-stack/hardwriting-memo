// オフラインのかな漢字変換（辞書 + 最小コスト探索）。DOM に依存しないので Node でも動く。
// 辞書は scripts/build-kana-dict.mjs で作る（読み \t 表記 \t コスト ...、読みの昇順）。

export const isHiragana = (c) => /[\u3041-\u3096ー]/.test(c);
export const toKatakana = (s) => s.replace(/[\u3041-\u3096]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));

export class KanaDict {
  constructor(text) {
    this.text = text;
    const starts = [0];
    for (let i = text.indexOf('\n'); i !== -1 && i < text.length - 1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
    this.starts = Int32Array.from(starts);
  }

  keyAt(i) {
    const s = this.starts[i];
    return this.text.slice(s, this.text.indexOf('\t', s));
  }

  // 読みに一致する [[表記, コスト], ...]（コストの低い順）。なければ null
  lookup(reading) {
    let lo = 0, hi = this.starts.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const k = this.keyAt(mid);
      if (k === reading) {
        const s = this.starts[mid];
        const e = this.text.indexOf('\n', s);
        const parts = this.text.slice(s, e === -1 ? undefined : e).split('\t');
        const out = [];
        for (let j = 1; j + 1 < parts.length; j += 2) out.push([parts[j], Number(parts[j + 1])]);
        return out;
      }
      if (k < reading) lo = mid + 1; else hi = mid - 1;
    }
    return null;
  }
}

// 文節の後ろにつける付属語（助詞・助動詞など）。これらは前の語とまとめて 1 文節にする。
const FUNCTION_WORDS = new Set([
  'は', 'が', 'を', 'に', 'で', 'と', 'も', 'の', 'へ', 'や', 'か', 'ね', 'よ', 'な', 'わ', 'さ', 'ぞ', 'て', 'た', 'だ',
  'から', 'まで', 'より', 'など', 'だけ', 'しか', 'ほど', 'くらい', 'ぐらい', 'には', 'では', 'とは', 'へは', 'でも', 'にも',
  'です', 'ます', 'でした', 'ました', 'ません', 'でしょう', 'ましょう', 'だった', 'たい', 'ない', 'なかった', 'ので', 'のに', 'けど', 'けれど',
]);

// 語のコスト = 辞書のコスト × costScale + segPenalty（語の数が少ない＝長い語を優先）
export const DEFAULTS = { segPenalty: 2000, costScale: 1, unkCost: 6000 };

// input を文節に分けて変換する。戻り値: [{ reading, candidates }]（candidates[0] が第一候補）
export function convertOffline(dict, input, opts = {}) {
  const { segPenalty, costScale, unkCost } = { ...DEFAULTS, ...opts };
  const n = input.length;
  const best = new Array(n + 1).fill(Infinity);
  const back = new Array(n + 1);
  best[0] = 0;
  for (let i = 0; i < n; i++) {
    if (best[i] === Infinity) continue;
    // ひらがな以外（漢字・英数字・カタカナなど）はそのまま 1 つの塊にする
    if (!isHiragana(input[i])) {
      let j = i + 1;
      while (j < n && !isHiragana(input[j])) j++;
      relax(i, j, { reading: input.slice(i, j), surfaces: [input.slice(i, j)], fixed: true }, 0);
      continue;
    }
    relax(i, i + 1, { reading: input[i], surfaces: [input[i]] }, unkCost);
    for (let len = 1; len <= 10 && i + len <= n; len++) {
      const r = input.slice(i, i + len);
      if (!isHiragana(r[len - 1])) break;
      const hit = dict.lookup(r);
      if (!hit) continue;
      relax(i, i + len, { reading: r, surfaces: hit.map((h) => h[0]) }, hit[0][1] * costScale);
    }
  }

  function relax(i, j, token, cost) {
    const c = best[i] + cost + segPenalty;
    if (c < best[j]) { best[j] = c; back[j] = { i, token }; }
  }

  const tokens = [];
  for (let j = n; j > 0; j = back[j].i) tokens.unshift(back[j].token);

  // 付属語は前の語にくっつけて文節にする
  const phrases = [];
  for (const t of tokens) {
    const last = phrases[phrases.length - 1];
    if (last && !t.fixed && !last.fixed && FUNCTION_WORDS.has(t.reading)) last.tail += t.reading;
    else phrases.push({ head: t, tail: '', fixed: t.fixed });
  }
  return phrases.map(({ head, tail, fixed }) => {
    const reading = head.reading + tail;
    if (fixed) return { reading, candidates: [reading] };
    const cands = head.surfaces.slice(0, 6).map((s) => s + tail);
    cands.push(reading, toKatakana(head.reading) + tail);
    return { reading, candidates: [...new Set(cands)] };
  });
}
