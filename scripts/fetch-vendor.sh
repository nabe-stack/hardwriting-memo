#!/usr/bin/env bash
# オフラインで使うためのファイル（Tesseract.js と日本語フォント）を vendor/ に取得する。
# ネットにつながった PC で 1 回だけ実行する。必要なもの: node / npm
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VENDOR="$ROOT/vendor"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

FONTS=(noto-sans-jp noto-serif-jp zen-maru-gothic klee-one yomogi)

# npm パッケージを取得して展開し、展開先のパスを表示する
fetch_pkg() {
  local spec="$1" dir="$TMP/$(echo "$1" | tr '/@' '__')"
  mkdir -p "$dir"
  local tgz
  tgz="$(cd "$TMP" && npm pack "$spec" --silent | tail -n 1)"
  tar -xzf "$TMP/$tgz" -C "$dir" --strip-components=1
  echo "$dir"
}

echo "== Tesseract.js"
mkdir -p "$VENDOR/tesseract/core" "$VENDOR/tesseract/lang"
d="$(fetch_pkg tesseract.js@5)"
cp "$d/dist/tesseract.min.js" "$d/dist/worker.min.js" "$VENDOR/tesseract/"

d="$(fetch_pkg tesseract.js-core@5)"
cp "$d"/tesseract-core*.wasm.js "$VENDOR/tesseract/core/"

for lang in jpn eng; do
  d="$(fetch_pkg "@tesseract.js-data/$lang")"
  f="$(find "$d" -path '*best_int*' -name "$lang.traineddata.gz" | head -n 1)"
  [ -z "$f" ] && f="$(find "$d" -name "$lang.traineddata.gz" | head -n 1)"
  [ -z "$f" ] && { echo "$lang.traineddata.gz が見つかりません" >&2; exit 1; }
  cp "$f" "$VENDOR/tesseract/lang/"
done

echo "== Transformers.js（オフライン翻訳）"
mkdir -p "$VENDOR/transformers"
d="$(fetch_pkg @huggingface/transformers@3.8.1)"
cp "$d/dist/transformers.min.js" "$d"/dist/ort-wasm-simd-threaded.jsep.mjs "$d"/dist/ort-wasm-simd-threaded.jsep.wasm "$VENDOR/transformers/"

echo "== かな漢字変換の辞書（Mozc の辞書から作成）"
MOZC=https://raw.githubusercontent.com/google/mozc/master/src/data/dictionary_oss
mkdir -p "$TMP/mozc" "$VENDOR/kanji"
for i in 00 01 02 03 04 05 06 07 08 09; do
  curl -fsSL "$MOZC/dictionary$i.txt" -o "$TMP/mozc/dictionary$i.txt"
done
curl -fsSL "$MOZC/connection_single_column.txt" -o "$TMP/mozc/connection_single_column.txt"
curl -fsSL "$MOZC/id.def" -o "$TMP/mozc/id.def"
curl -fsSL "$MOZC/README.txt" -o "$VENDOR/kanji/LICENSE-dictionary.txt"
node "$ROOT/scripts/build-kana-dict.mjs" "$TMP/mozc" "$VENDOR/kanji"

echo "== フォント"
for font in "${FONTS[@]}"; do
  d="$(fetch_pkg "@fontsource/$font")"
  mkdir -p "$VENDOR/fonts/$font/files"
  cp "$d/400.css" "$VENDOR/fonts/$font/"
  cp "$d"/files/*-400-normal.woff2 "$VENDOR/fonts/$font/files/"
done

echo "== manifest.json"
node - "$VENDOR" "${FONTS[@]}" <<'EOF'
const fs = require('fs'), path = require('path');
const [vendor, ...fonts] = process.argv.slice(2);
const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name !== 'manifest.json') files.push(path.relative(vendor, p).split(path.sep).join('/'));
  }
})(vendor);
fs.writeFileSync(path.join(vendor, 'manifest.json'),
  JSON.stringify({ tesseract: true, transformers: true, kanji: true, fonts, files }, null, 1));
console.log(`${files.length} files`);
EOF

du -sh "$VENDOR"
echo "完了"
