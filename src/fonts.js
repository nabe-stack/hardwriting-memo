// 変換後テキストのフォントのプリセット（すべて SIL Open Font License）。
export const FONTS = [
  { id: 'noto-sans-jp', family: 'Noto Sans JP', label: 'ゴシック（Noto Sans JP）' },
  { id: 'noto-serif-jp', family: 'Noto Serif JP', label: '明朝（Noto Serif JP）' },
  { id: 'zen-maru-gothic', family: 'Zen Maru Gothic', label: '丸ゴシック（Zen Maru Gothic）' },
  { id: 'klee-one', family: 'Klee One', label: '教科書体風（Klee One）' },
  { id: 'yomogi', family: 'Yomogi', label: '手書き風（Yomogi）' },
  { id: 'system', family: 'system-ui', label: '端末の標準フォント' },
];

export const fontById = (id) => FONTS.find((f) => f.id === id) ?? FONTS[0];
export const cssFamily = (id) => {
  const f = fontById(id);
  return f.id === 'system' ? 'system-ui, sans-serif' : `"${f.family}", system-ui, sans-serif`;
};

// vendor/ にフォントがあればそれを読む（オフライン可）。なければ Google Fonts から読む。
export function loadFonts(vendor) {
  const local = new Set(vendor?.fonts ?? []);
  for (const f of FONTS) {
    if (f.id === 'system') continue;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = local.has(f.id)
      ? `vendor/fonts/${f.id}/400.css`
      : `https://fonts.googleapis.com/css2?family=${encodeURIComponent(f.family)}&display=swap`;
    document.head.appendChild(link);
  }
  return FONTS.filter((f) => f.id !== 'system' && !local.has(f.id)).map((f) => f.id);
}
