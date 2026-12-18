# 手書きメモ（試作）

タブレットのブラウザで使う手書きメモです。書き終わってペンが止まると、手書きを自動で認識します。認識した文字は、選んだフォントで表示します。元の手書きも残ります。

## 機能

- 手書き（ペン、マウス、指に対応。ペンを使うと指の入力は無視して誤入力を防ぎます）
- ペンが止まって約 1.2 秒後に自動変換します。行ごとにまとめて認識します。
- 表示は「手書き」「重ね（手書きを薄く表示し、上に文字を重ねる）」「変換後」の 3 種類から選べます。
- 「修正」ツールで行をタップすると、認識候補から選び直したり、手入力で直したりできます。
- フォントのプリセット: Noto Sans JP、Noto Serif JP、Zen Maru Gothic、Klee One、Yomogi、端末の標準フォント
- 端末内（IndexedDB）に保存します。メモごとに「クラウド保存」の設定を記録します。連携先は未実装で、`src/cloud.js` に差し込み口があります。
- 消しゴム（1 画単位）、元に戻す、メモ一覧、削除

## 認識エンジン（すべて無料）

| エンジン | 通信 | 精度 | 備考 |
|---|---|---|---|
| Google 手書き入力 | オンライン | 高い | Google 入力ツールの非公式エンドポイントです。キーは不要です。筆跡データが Google に送られます。 |
| ブラウザ標準 Handwriting API | オフライン | 高い | 主に ChromeOS で使えます。iPad や Android では多くの場合使えません。 |
| Tesseract.js | オフライン | 低い | 印刷文字向けの OCR なので、手書きの日本語は誤りが多くなります。 |

設定「自動」では、オンラインのときに Google を使います。オフラインのときと失敗したときは、端末内のエンジンに切り替えます。

## 起動方法

```bash
# オフライン用ファイル（Tesseract.js とフォント）を取得する。ネット接続が必要で、1 回だけ実行する。
./scripts/fetch-vendor.sh

# ローカルで起動する
python3 -m http.server 8000
# → http://localhost:8000
```

タブレットで試すときは HTTPS で配信してください（例: GitHub Pages、Netlify）。オフライン動作に使う Service Worker は、HTTPS か localhost でしか動きません。一度オンラインで開くと、それ以降はオフラインでも起動します。

## テスト

```bash
node --test tests/grouping.test.mjs   # 行まとめのロジック
python3 -m http.server 8123 & node tests/e2e.mjs   # ブラウザ操作（playwright-core が必要。認識 API はモック）
```

## 構成

- `src/app.js`: 画面と操作
- `src/ink.js`: Canvas への描画
- `src/grouping.js`: ストロークを行にまとめる処理
- `src/recognizers.js`: 認識エンジン
- `src/store.js`: IndexedDB への保存
- `src/cloud.js`: クラウド連携の差し込み口
- `src/fonts.js`: フォントのプリセット
- `sw.js`: オフライン用のキャッシュ
