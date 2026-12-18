// 訳の読み上げ。ブラウザ標準の音声合成（Web Speech API）を使う。無料で、端末の音声ならオフラインでも動く。
// 使える音声は端末によって違う（iPad: 設定 > アクセシビリティ > 読み上げコンテンツ > 声 で追加できる）。

const LANG_TAG = { en: 'en-US', fr: 'fr-FR' };
const synth = () => window.speechSynthesis;
export const speechSupported = () => 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;

let voices = [];
function loadVoices() { voices = synth().getVoices(); }
if (speechSupported()) {
  loadVoices();
  synth().addEventListener?.('voiceschanged', loadVoices);
}

const norm = (l) => l.replace('_', '-').toLowerCase();

// 言語に合う音声。地域まで一致（en-US など）・端末内の音声（オフラインで使える）を優先する
export function pickVoice(lang) {
  const tag = norm(LANG_TAG[lang]);
  const list = voices.filter((v) => norm(v.lang).startsWith(lang));
  const score = (v) => (norm(v.lang) === tag ? 2 : 0) + (v.localService ? 1 : 0);
  return list.sort((a, b) => score(b) - score(a))[0] ?? null;
}

// 音声の一覧が読み込まれていて、その言語の音声が 1 つもないとき true
export const missingVoice = (lang) => voices.length > 0 && !pickVoice(lang);

let token = 0;

// items: [{ text, index }] を順に読み上げる。onLine(index) は読み始めたとき、onDone() は終わったか止めたとき
export function speak(items, lang, { rate = 1, onLine, onDone } = {}) {
  stop();
  const my = ++token;
  const voice = pickVoice(lang);
  const list = items.filter((it) => it.text.trim());
  if (!list.length) { onDone?.(); return; }
  list.forEach((it, i) => {
    const u = new SpeechSynthesisUtterance(it.text);
    u.lang = LANG_TAG[lang];
    if (voice) u.voice = voice;
    u.rate = rate;
    u.onstart = () => { if (my === token) onLine?.(it.index); };
    const end = () => { if (my === token && i === list.length - 1) { token++; onDone?.(); } };
    u.onend = end;
    u.onerror = (e) => {
      if (my !== token) return;
      if (e.error !== 'interrupted' && e.error !== 'canceled') console.warn('読み上げに失敗', e.error);
      token++;
      onDone?.();
    };
    synth().speak(u); // 行ごとに分けて渡す（長い文を 1 度に渡すと途中で止まるブラウザがある）
  });
}

export function stop() {
  token++;
  if (speechSupported()) synth().cancel();
}
