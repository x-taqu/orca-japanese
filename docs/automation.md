# 日本語パックの版追従

このリポジトリは、Orca の公式リリースに合わせて日本語パック（`locales/ja.json`）を作り直す
道具と、その手順をまとめています。ふだんは GitHub Actions の
`.github/workflows/ja-pack-update.yml` が動きます。人が手で動かすこともできます。

## 段階

| 段階 | 何をするか | 鍵 |
|---|---|---|
| shadow（いま） | 最新の正式リリースを見て、作り直した結果と確かめを Issue に書く。パックは公開しない | DeepL と Gemini の鍵が要る |
| pr | 同じ内容をブランチにコミットして PR を作る。最初の2版はオーナーがマージする | 上と同じ |
| auto（あとで） | PR のチェックが緑なら自動でマージする | 上と同じ＋マージ用の権限 |

`workflow_dispatch` の `mode` で選びます。既定は `shadow` です。

## 流れ

1. **detect**（鍵なし）— 公開 API で最新の正式リリース（プレリリースとドラフトを除く）を探し、
   `translations/build-info.json` の版より新しければ進む。同じ版の Issue が開いていれば何もしない。
2. **fetch**（鍵なし）— リリースの `latest.yml` を読み、installer の sha512 と大きさを確かめてから
   app を取り出す。取り出した app は次の job に artifact で渡す。
3. **build**（鍵あり）— 新規・変更分だけ DeepL で訳し、`locales/ja.json` を作る。
   そのあと Gemini の直し役に渡し、通った直しだけを辞書に足して作り直す。
   `orca-plugin.json` の版を1つ上げる。
4. **verify** — 英語の一覧を取り出し、Gemini の確かめ役（直し役とは別の呼び出し）に通す。
   そのあと決定論的チェックを全部回す。
5. **report** — shadow は Issue、pr は PR にまとめる。

鍵を使う job と使わない job は分けてあります。detect と fetch は秘密を渡しません。

いまの取得は Windows 版（`orca-windows-setup.exe`）だけです。1.4.295 で macOS 版
（`--platform mac`）から取った英語の一覧と比べ、26,707件がすべて一致したためです。
差が出たときは fetch を macOS 版でも回し、`tools/en-catalog.mjs --compare` で確かめます。

## 決定論的チェック

`tools/check.mjs` が次を見ます。1つでも落ちたら先へ進みません。

1. 取得物の sha512 と版が `latest.yml` と一致する
2. 変わってよいファイルだけ（`locales/ja.json`、`README.md`、`orca-plugin.json` の版+1、
   `translations/`）。`tools/` や `.github/` が変わったら止める
3. `ja.json` が正しい JSON で、欠けが 0、`{{…}}` とタグが英語と一致する
   （タグは日本語の語順で前後するので、順番ではなく種類と数を比べる）
4. 量が普段どおり（消えた鍵 ≤50 かつ ≤1%、DeepL の新規・変更 ≤1000、課金 ≤100,000 文字、直し ≤50）
5. `ja.json` が 2.6MB 以下
6. gitleaks が 0 件
7. 前の版が掲載済みで、同じ種類の PR がなく、main が動いていない
8. Gemini の確かめ役が重大な誤りを報告していない

## 手元で動かす

Node.js 22 以上と、7-Zip（Windows）または p7zip（Linux）が要ります。

```sh
node tools/detect.mjs --previous 1.4.295
node tools/fetch.mjs --version v1.4.299 --out app --work work --record work/fetch-record.json
DEEPL_AUTH_KEY=... node tools/build.mjs --orca-dir app --out . --pr-body work/pr-body.md --pr-base origin/main
node tools/changed-keys.mjs --before work/machine-before.json --after translations/machine.ja.json --out work/changed.json
GEMINI_API_KEY=... node tools/review.mjs --mode fix --app app --machine translations/machine.ja.json \
  --base-machine work/machine-before.json --dictionary translations/dictionary.ja.json \
  --changed work/changed.json --report work/fix-report.json
node tools/build.mjs --orca-dir app --out . --no-translate --pr-body work/pr-body.md --pr-base origin/main
node tools/bump-version.mjs orca-plugin.json
node tools/en-catalog.mjs --orca-dir app --out work/en.json
GEMINI_API_KEY=... node tools/review.mjs --mode verify --ja locales/ja.json --en work/en.json \
  --changed work/changed.json --report work/verify-report.json
node tools/check.mjs --base origin/main --app app --record work/fetch-record.json \
  --info translations/build-info.json --review work/fix-report.json --verify work/verify-report.json \
  --report work/checks.md
```

詳しくは各ファイルの先頭のコメントを見てください。

## 訳を直すときの考え方

直し役のプロンプトには、[yomiyasu](https://github.com/nanaism/yomiyasu)（MIT）の
`references/calques.md` と `references/lists/katakana-terms.txt` の要点を入れています。
意味を変えないこと、翻訳調を避けること、カタカナ語を開くことが中心です。

直し役が返した訳は、ビルドと同じ規則（差し込み・タグ・長さ）に通してから辞書に入れます。
通らない候補は捨てます。`tools/yomiyasu/scripts/yomiyasu_lint.py` は参考の記録だけで、
採用・不採用の条件にはしません。

## 必要な秘密

| 名前 | 用途 |
|---|---|
| `DEEPL_AUTH_KEY` | 新規・変更分の訳 |
| `GEMINI_API_KEY` | 訳の直し役と確かめ役（無料枠） |
| `JA_PACK_PUSH_TOKEN`（任意） | pr 段階のブランチ push と PR 作成 |

`GITHUB_TOKEN` は Actions が自動で渡します。ただし、リポジトリの設定
（Settings → Actions → General → Workflow permissions）で
「Allow GitHub Actions to create and approve pull requests」が無効だと、
`GITHUB_TOKEN` では PR を作れません。その場合はこの設定を有効にするか、
対象を `x-taqu/orca-japanese` だけにした fine-grained PAT を
`JA_PACK_PUSH_TOKEN` として Secrets に置きます（Contents: Read and write、
Pull requests: Read and write、Metadata: Read）。
