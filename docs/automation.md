# 日本語パックの版追従

このリポジトリは、Orca の公式リリースに合わせて日本語パック（`locales/ja.json`）を作り直す
道具と、その手順をまとめています。ふだんは GitHub Actions の
`.github/workflows/ja-pack-update.yml` が動きます。人が手で動かすこともできます。

## 段階

| 段階 | 何をするか | 鍵 |
|---|---|---|
| shadow（既定） | 最新の正式リリースを見て、作り直した結果と確かめを Issue に書く。パックは公開しない | DeepL と Gemini の鍵が要る |
| pr | 同じ内容をブランチにコミットして PR を作る。最初の2版はオーナーがマージする | 上と同じ |
| auto | PR の条件がすべて通ったときだけ、マージ・タグ・掲載確認まで進む | 上と同じ＋書き込み権限 |

`workflow_dispatch` の `mode` で選びます。既定は `shadow` です。定期実行（schedule）は
リポジトリ変数 `JA_PACK_MODE`（`shadow` / `pr` / `auto`）で切り替えます。未設定なら
`shadow` です。手動実行の `mode` が変数より優先されます。

## 流れ

1. **detect**（鍵なし）— 公開 API で最新の正式リリース（プレリリースとドラフトを除く）を探し、
   `translations/build-info.json` の版より新しければ進む。同じ版の Issue が開いていれば何もしない。
2. **fetch**（鍵なし）— リリースの `latest.yml` を読み、installer の sha512 と大きさを確かめてから
   app を取り出す。取り出した app は次の job に artifact で渡す。
3. **build**（鍵あり）— 新規・変更分だけ DeepL で訳し、`locales/ja.json` を作る。
   そのあと Gemini の直し役に渡し、通った直しだけを辞書に足して作り直す。
   作り直しの前に `orca-plugin.json` の版を1つ上げる。gitleaks を通ったファイルだけを
   `upload/` に写して artifact にする（`work/` は artifact に載せない）。
4. **verify** — 英語の一覧を取り出し、決定論的チェック 1〜7 を先に回す。
   通ったときだけ Gemini の確かめ役（直し役とは別の呼び出し）に通し、最後に 1〜8 を回す。
   訳本文を含む `work/` の記録は、全チェックが通ったときだけ artifact にする。
   失敗した run は検査の表だけ（`ja-pack-checks`）を残す。
5. **report** — shadow は Issue、pr/auto は PR にまとめる。止まったときは Issue にも書く。
   verify が通っていない run では、ブランチの push・PR 作成は行わない（Issue だけ）。
   gitleaks（チェック 6）が止めたときは、shadow を含むどのモードでも訳の差分と直しの本文を
   Issue / PR に載せない。
6. **release**（auto だけ）— 条件がすべて通ったら PR をマージし、`v<パックの版>` のタグを
   打ち、コミュニティ一覧と mirror の `locales/ja.json` の blob が一致するまで待つ。

鍵を使う job と使わない job は分けてあります。detect と fetch は秘密を渡しません。
書き込み権限（`contents` / `pull-requests` / `issues` の write）は report と release の job
だけに与え、checkout は `persist-credentials: false` にしています。checkout には書き込み
トークンを渡さず、push とマージの step にだけ `JA_PACK_PUSH_TOKEN`（未設定なら
`GITHUB_TOKEN`）を渡します。Node.js は `actions/setup-node`（v7.2.0 の SHA 固定）で 24 に
固定しています。

artifact は公開リポジトリでは誰でも読めます。build の artifact は gitleaks を通ったあとに、
pack のファイル（`locales/ja.json` など）と `upload/` の共有ファイルだけを載せ、`work/` は
含めません。verify の `work/` も全チェック成功時だけ artifact にし、止まった run は検査表
（`ja-pack-checks`）だけを共有します。ブランチは `--force-with-lease` で、先頭が bot の
コミットのときだけ更新します（人が積んだコミットは消しません）。

`work/` は追跡しません（`.gitignore`）。レビューや調査のメモも `work/` にコミットしないでください。
gitleaks の除外対象なので、追跡すると検査を受けずに公開される前例になります。

上流（Orca）のファイルは、どの job でもコードとして実行しません。`app.asar` と JS チャンクは
データリテラルとして読むだけで、`Function()` / `require()` / `eval()` の経路は持っていません。
そのため、DeepL・Gemini の鍵と書き込みトークンを持つ job に上流のコードが届いても実行されません。
1.4.279〜1.4.285 の `en-*.js` / `ja-*.js` チャンクは実行しないと読めない形なので、自動追従の
対象外です（必要なら手作業で作り直します）。

いまの取得は Windows 版（`orca-windows-setup.exe`）だけです。1.4.295 で macOS 版
（`--platform mac`）から取った英語の一覧と比べて一致したためです。`tools/en-catalog.mjs` は
本体のカタログに加えて renderer の既定文言（`rendererEn`）も出力します。
差が出たときは fetch を macOS 版でも回し、`tools/en-catalog.mjs --compare` で確かめます。

## 決定論的チェック

`tools/check.mjs` が次を見ます。1つでも落ちたら先へ進みません。

1. 取得物の sha512 と版が `latest.yml` と一致する
2. 変わってよいファイルだけ（`locales/ja.json`、`README.md`、`orca-plugin.json` の版+1、
   `translations/`）。公開物に差分があるのに版が +1 でなければ止める
   （何も変わっていない再実行では版を据え置ける）。守っているのは report の
   `git add` の列挙なので、artifact に混ざった `tools/` などはコミットしない
3. 最終の `locales/ja.json` が正しい JSON で、英語の全キー（renderer の既定文言
   `rendererEn` を含む）が非空の日本語として入っており、`{{…}}` とタグが英語と一致する
   （タグは日本語の語順で前後するので位置は問わないが、種類・数・属性・開閉の入れ子は原文と同じ）。
   未訳・空文字・書式不一致は、ビルド時の記録ではなく最終ファイルを直接見て止める
4. 量が普段どおり（消えた鍵は **1版あたり 50件・1%** まで。前の版から何版（パッチ）離れているかで
   版数分だけ広げ、**最大 100件・3%**。6版を超える遅れも 100件・3% で止める。
   DeepL の新規・変更 ≤1000、課金 ≤100,000 文字、直し ≤50）。
   課金と削除の数は最初のビルドの記録（`--translated-info`）で見る。
   消えた鍵の名前か英語の原文が展開した app に 1件でも残っていれば、取り出し漏れの疑いとして 1版分（50件・1%）に戻す。
   英語の総数（`enKeys`）が前の記録から 2% を超えて減ったときも止める
5. `ja.json` が 2.6MB 以下
6. gitleaks が 0 件
7. 前の版が掲載済みで、同じ種類の PR がなく、main が動いていない
8. Gemini の確かめ役が重大な誤りを報告していない。応答の形が想定外・バッチに無いキー・
   `changed.json` にあるのに最終ファイルに無いキーは、`clear` ではなく `failed` として止める

Issue と PR の本文は 60,000 文字で切ります（GitHub の上限は 65,536 文字）。長い版でも
「止まった内容を Issue に書く」が失敗しないようにするためです。LLM の出力と上流の英語は、
Issue の箇条書きでも PR 本文の表でも、Markdown として解釈されないようエスケープしてから
載せます（`@` メンション、リンク、`Closes #1`、表の区切りなど）。

削除の基準を版数で広げる理由：自動実行が届かない間に上流の版が進むと、削除がまとめて届きます。
2026-12-10 の試し運転では 1.4.295 → 1.4.301（6版差）で、英語カタログが 84件減り、
機械翻訳の控えから 34件（1,972件の 1.72%）が外れました。1版あたりの基準（50件・1%）のままだと、
正常な追従でも「量が普段どおり」で止まります。広げる上限は 100件・3% です。6% は実測 1.72% の
約3.5倍で、取り出しが壊れたまま数版やり過ごすと通ってしまうため、実測の約1.7倍まで下げました。

版の差はパッチ番号の差で数えます。番号が飛んだ場合は差が少し大きく出ますが、上限 3% で抑えます。
消えた鍵の名前を展開した app（`app.asar` と `app.asar.unpacked`）全体で、英語の原文を app の
`en-*.json` で調べます。本体のカタログは入れ子の JSON なので、`a.b.c` の形の鍵名は app に出てきません。
原文は10文字以上に限ります。`terminal` のような短い語はどこにでも出て、取り出し漏れでなくても当たるためです。
1件でも残っていれば取り出し漏れの疑いとして、版の差にかかわらず 1版分の基準に戻します。この判定は
main の記録が進まなくても変わらないので、チェック 4 で止まっている間に上流の版が進んでも基準は緩みません。
英語の総数（`enKeys`）が前の記録から 2% を超えて減ったときは、③と同じ壊れた一覧でも気づけるよう
別に止めます。


## auto の条件

`mode=auto` でも、次がすべて通ったときだけマージします。1つでも外れたら PR を残し、
Issue に理由を書きます。

1. 決定論的チェック 1〜7 がすべて OK
2. 確かめ役（チェック 8）が `clear`（変更がなければ `noop`）
3. PR が作られていて、build と verify の job が成功している
4. マージ直前の main が PR の元のままで、`v<パックの版>` のタグがまだ無い
   （タグの不在はマージ前に確認し、PR の head SHA を `--match-head-commit` で固定する）
5. 掲載確認が `listed` になり、mirror の `locales/ja.json` の blob がタグのものと一致する

タグは `v<パックの版>`（例 `v0.2.8`）を main のマージコミットに付けます。
掲載確認は最長 90 分待ちます（10 分ごと）。`held` / `rejected` はすぐ止めます。

auto に残る危険：上流の英語に指示を仕込まれると、同じバッチ（最大 50 件）の訳の意味を
変えられ、確かめ役も同じ英語を見るため通ってしまう余地があります。auto へ上げるかどうかは、
この危険を含めて判断してください（直しが採用された版を必ず人手で見たい場合は `pr` を使います）。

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
node tools/bump-version.mjs orca-plugin.json
node tools/build.mjs --orca-dir app --out . --no-translate --pr-body work/pr-body.md --pr-base origin/main
node tools/en-catalog.mjs --orca-dir app --out work/en.json
GEMINI_API_KEY=... node tools/review.mjs --mode verify --ja locales/ja.json --en work/en.json \
  --changed work/changed.json --report work/verify-report.json
node tools/check.mjs --base origin/main --app app --record work/fetch-record.json \
  --translated-info work/build-info-translated.json --review work/fix-report.json \
  --verify work/verify-report.json --report work/checks.md --json > work/checks.json
# auto の判断だけを手元で確かめる（マージ・タグはしない）
node tools/release.mjs --pr <PR番号> --orca-version 1.4.299 \
  --checks work/checks.json --verify work/verify-report.json --dry-run
node tools/listing.mjs --version 0.2.8 --tag v0.2.8 --wait-seconds 0
```

版を上げるのは 2 回目の build の前です。2 回目の build は `orca-plugin.json` の版を
引き継ぐので、PR 本文と実際に公開する版が一致します。`--translated-info` は DeepL の課金と
削除件数を測るための最初のビルドの記録で、チェック 3 は最終の `translations/build-info.json`
と最終の `locales/ja.json` を直接見ます。

詳しくは各ファイルの先頭のコメントを見てください。

## 訳を直すときの考え方

直し役のプロンプトには、[yomiyasu](https://github.com/nanaism/yomiyasu)（MIT）の
`references/calques.md` と `references/lists/katakana-terms.txt` の要点を入れています。
意味を変えないこと、翻訳調を避けること、カタカナ語を開くことが中心です。

直し役が返した訳は、ビルドと同じ規則（差し込み・タグ・長さ）に通してから辞書に入れます。
通らない候補は捨てます。`tools/yomiyasu/scripts/yomiyasu_lint.py` は参考の記録だけで、
採用・不採用の条件にはしません。

確かめ役は 300 件ずつに分けて呼び、最大 1,000 件まで見ます。1 回の呼び出しの結果が
`clear` でも、別のバッチが失敗したら `failed` として自動マージを止めます。
Hydrogen が使えず代替モデルに切り替わったときは、レポートにモデル名と「代替」を出します。

## 必要な秘密

| 名前 | 用途 |
|---|---|
| `DEEPL_AUTH_KEY` | 新規・変更分の訳 |
| `GEMINI_API_KEY` | 訳の直し役と確かめ役（無料枠） |
| `JA_PACK_PUSH_TOKEN`（任意） | pr/auto 段階のブランチ push、PR 作成、タグの push |

定期実行の段階は、リポジトリの Variables に `JA_PACK_MODE`（`shadow` / `pr` / `auto`）を
置いて切り替えます。未設定なら `shadow` です。

`GITHUB_TOKEN` は Actions が自動で渡します。ただし、リポジトリの設定
（Settings → Actions → General → Workflow permissions）で
「Allow GitHub Actions to create and approve pull requests」が無効だと、
`GITHUB_TOKEN` では PR を作れません。その場合はこの設定を有効にするか、
対象を `x-taqu/orca-japanese` だけにした fine-grained PAT を
`JA_PACK_PUSH_TOKEN` として Secrets に置きます（Contents: Read and write、
Pull requests: Read and write、Metadata: Read）。
