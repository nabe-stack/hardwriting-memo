// オフラインのかな漢字変換。Mozc の辞書と品詞のつながりのコストを使い、
// 合計コストが最小になる単語の並びを探す（Viterbi）。DOM に依存しないので Node でも動く。
// データは scripts/build-kana-dict.mjs で作る。

export const isHiragana = (c) => /[\u3041-\u3096ー]/.test(c);
export const toKatakana = (s) => s.replace(/[\u3041-\u3096]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
const isKatakanaOnly = (s) => /^[\u30a1-\u30fa\u30fc]+$/.test(s);

export class KanaDict {
  // text: dict.txt、conn: conn.bin（Uint8Array）、meta: meta.json
  constructor(text, conn, meta) {
    this.text = text;
    this.conn = conn;
    this.meta = meta;
    this.func = new Set(meta.funcIds);
    this.transpose = !!meta.transpose; // つながりの表の向き
    const starts = [0];
    for (let i = text.indexOf('\n'); i !== -1 && i < text.length - 1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
    this.starts = Int32Array.from(starts);
  }

  keyAt(i) {
    const s = this.starts[i];
    return this.text.slice(s, this.text.indexOf('\t', s));
  }

  // 読みに一致する [{ surface, lid, rid, cost }]（コストの低い順）。なければ null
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
        for (let j = 1; j + 3 < parts.length; j += 4) {
          out.push({ surface: parts[j], lid: Number(parts[j + 1]), rid: Number(parts[j + 2]), cost: Number(parts[j + 3]) });
        }
        return out;
      }
      if (k < reading) lo = mid + 1; else hi = mid - 1;
    }
    return null;
  }

  // 前の語の右 ID → 次の語の左 ID のつながりのコスト（ID 0 は文頭・文末）
  connCost(rid, lid) {
    const { n, connStep } = this.meta;
    return this.conn[this.transpose ? lid * n + rid : rid * n + lid] * connStep;
  }
}

// 20 文のテスト（tests/kanji-cases.json）で 19 文が期待どおりになる値
export const DEFAULTS = { unkCost: 10000, kataPenalty: 1000 };

// input を文節に分けて変換する。戻り値: [{ reading, candidates }]（candidates[0] が第一候補）
export function convertOffline(dict, input, opts = {}) {
  const { unkCost, kataPenalty } = { ...DEFAULTS, ...opts };
  const noun = dict.meta.nounId;
  const n = input.length;

  // 位置 i から始まる語（ノード）の一覧
  const startsAt = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) {
    if (!isHiragana(input[i])) {
      // ひらがな以外（漢字・英数字・カタカナなど）はそのまま 1 つの名詞として扱う
      let j = i + 1;
      while (j < n && !isHiragana(input[j])) j++;
      startsAt[i].push({ end: j, reading: input.slice(i, j), surface: input.slice(i, j), lid: noun, rid: noun, cost: 0, fixed: true });
      continue;
    }
    startsAt[i].push({ end: i + 1, reading: input[i], surface: input[i], lid: noun, rid: noun, cost: unkCost });
    for (let len = 1; len <= 10 && i + len <= n; len++) {
      const r = input.slice(i, i + len);
      if (!isHiragana(r[len - 1])) break;
      for (const e of dict.lookup(r) ?? []) {
        startsAt[i].push({ end: i + len, reading: r, ...e, cost: e.cost + (isKatakanaOnly(e.surface) ? kataPenalty : 0) });
      }
    }
  }

  // endsAt[j]: 位置 j で終わるノード（best: 文頭からの最小コスト、prev: 1 つ前のノード）
  const bos = { rid: 0, best: 0 };
  const endsAt = Array.from({ length: n + 1 }, () => []);
  endsAt[0].push(bos);
  for (let i = 0; i < n; i++) {
    if (!endsAt[i].length) continue;
    for (const node of startsAt[i]) {
      let best = Infinity, prev = null;
      for (const p of endsAt[i]) {
        const c = p.best + dict.connCost(p.rid, node.lid);
        if (c < best) { best = c; prev = p; }
      }
      endsAt[node.end].push({ ...node, best: best + node.cost, prev });
    }
  }
  let last = null, bestEnd = Infinity;
  for (const p of endsAt[n]) {
    const c = p.best + dict.connCost(p.rid, 0);
    if (c < bestEnd) { bestEnd = c; last = p; }
  }
  const tokens = [];
  for (let t = last; t && t !== bos; t = t.prev) tokens.unshift(t);

  // 付属語（助詞・助動詞など）は前の語にくっつけて文節にする
  const phrases = [];
  for (const t of tokens) {
    const cur = phrases[phrases.length - 1];
    if (cur && !t.fixed && dict.func.has(t.lid)) cur.tail.push(t);
    else phrases.push({ head: t, tail: [] });
  }
  return phrases.map(({ head, tail }) => {
    const tailSurface = tail.map((t) => t.surface).join('');
    const tailReading = tail.map((t) => t.reading).join('');
    const reading = head.reading + tailReading;
    if (head.fixed) return { reading, candidates: [head.surface + tailSurface] };
    // 第一候補は探索結果。続けて同じ読みの別の表記、ひらがな、カタカナ
    const alts = (dict.lookup(head.reading) ?? []).map((e) => e.surface);
    const cands = [head.surface, ...alts].slice(0, 7).map((s) => s + tailSurface);
    cands.push(reading, toKatakana(head.reading) + tailReading);
    return { reading, candidates: [...new Set(cands)] };
  });
}
