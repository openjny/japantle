# Japantle（ジャパントル）

[Semantle](https://semantle.com/) にならった、日本語の単語当てゲームです。つづりではなく**意味の近さ**だけを手がかりに、秘密の単語を探します。サーバーは不要で、静的ファイルだけで動きます。原作とは無関係の非公式作品です。

公開先：<https://openjny.github.io/japantle/>（GitHub Pages）

## 遊ぶ

```sh
uv run python -m http.server 8000
```

<http://localhost:8000/> を開きます（`file://` では辞書を読み込めません）。

- 「今日のお題」は日本時間の 0 時に切り替わります。#1 は 2026-12-03 です。
- 過去の日のお題も、メニューの「過去のお題」（直近 30 日）か、URL の `?game=番号` で遊べます。今日より先は開けません。成績には入りません。
- 「フリー」は押すたびに新しいお題になります。お題は URL（`?free=番号`）で決まり、同じ URL なら誰が開いても同じ答えです。リンクを渡せば、同じお題で遊べます。
- 遊んだフリーのお題は、このブラウザ（localStorage）に直近 50 件まで残り、メニューの「フリーの履歴」から結果を見返せます。
- お題の番号と答えの対応は、辞書データ（`data/`）を作り直すと変わります。再ビルド前に共有したリンクは、別のお題になります。
- 推測できるのは名詞・動詞・形容詞・形容動詞です。動詞と形容詞は基本形で入力します。ひらがな・カタカナ表記も使えます。
- 答えが辞書の中にあるため、ページのソースを読めば答えを知ることはできます。ひとり遊び用の割り切りです。
- 見た目は Semantle に合わせたダーク基調です。OS の設定に従い、メニューの「テーマ切り替え」でライトにもできます。フォント（Kanit、M PLUS Rounded 1c）は Google Fonts から読み込み、オフラインでは system フォントで表示します。
- 単語を押すと、その語の Google 検索が新しいタブで開きます（クリックしたときだけ外部に接続し、このページの URL は渡しません）。

## 構成

| パス | 役割 |
| --- | --- |
| `index.html`, `css/`, `js/app.js` | 画面 |
| `js/game.js` | 日付とお題、語の検索、類似度と順位、ヒント（画面に依存しない） |
| `data/words.json`, `data/vectors.bin` | 語彙・別名・出題語と、128 次元 int8 のベクトル（ビルドで生成） |
| `build/build.py` | 語彙とベクトルを作るスクリプト |
| `build/answers.txt` | 出題語の元リスト |
| `tests/game.test.mjs` | `js/game.js` のテスト |

## 開発

```sh
node --test tests/game.test.mjs   # テスト
uv run build/build.py             # data/ を作り直す
```

ビルドは初回に chiVe（約 460MB）と SudachiDict の辞書を `build/.cache/` に取得します。語彙の選び方は [docs/vocabulary.md](docs/vocabulary.md) を参照してください。出題語を足すときは `build/answers.txt` を編集して再ビルドします。語順は固定シードで混ぜているので、再ビルドすると日ごとのお題も変わります。

## ライセンスとクレジット

- ソースコードは [MIT](LICENSE) です。`data/` は chiVe と SudachiDict を加工したもので、[Apache License 2.0](LICENSES/Apache-2.0.txt) です。
- 利用した資源（chiVe、Sudachi / SudachiDict、フォント）の著作権表示と加工の内容は、[NOTICE](NOTICE) と、画面の下部のクレジットにあります。
- 着想元は Semantle（David Turner 氏）です。Japantle は個人による非公式のプロジェクトで、Semantle とは関係がありません。
