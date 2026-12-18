// 音声入力（日本語）。ブラウザ標準の音声認識（Web Speech API）を使う。無料。
// 多くの端末ではネット接続が必要。端末内で認識できる端末ではオフラインでも動く。
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
export const voiceSupported = () => !!SR;

const MESSAGES = {
  network: 'ネットにつながっていないため音声入力を使えません。「⌨ 手入力」でキーボードの 🎤 を試してください',
  'not-allowed': 'マイクの使用が許可されていません。ブラウザの設定でマイクを許可してください',
  'service-not-allowed': 'この端末では音声入力を使えません。「⌨ 手入力」でキーボードの 🎤 を試してください',
  'audio-capture': 'マイクが見つかりません',
  'language-not-supported': 'この端末では日本語の音声入力を使えません',
};
export const voiceErrorMessage = (code) => MESSAGES[code] ?? `音声入力に失敗しました（${code}）`;

// 認識を始める。onInterim(途中の文字)、onFinal(確定した文字)、onEnd(errorCode | null)
export function startVoice({ onInterim, onFinal, onEnd }) {
  const r = new SR();
  r.lang = 'ja-JP';
  r.interimResults = true;
  r.continuous = true;
  let error = null;
  r.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const res = e.results[i];
      if (res.isFinal) onFinal(res[0].transcript.trim());
      else interim += res[0].transcript;
    }
    onInterim(interim);
  };
  r.onerror = (e) => { if (e.error !== 'no-speech' && e.error !== 'aborted') error = e.error; };
  r.onend = () => onEnd(error);
  r.start();
  return { stop: () => r.stop() };
}
