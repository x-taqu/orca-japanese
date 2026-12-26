# 日本語パックの更新

このリポジトリは Orca の公式リリースに合わせて日本語パック `locales/ja.json` を作り直す道具と手順をまとめたものです。ふだんは GitHub Actions の `.github/workflows/ja-pack-update.yml` が動きます。手元でも動かせます。

## モード

| モード | 動作 | 鍵 |
|---|---|---|
| `shadow`（既定） | 結果とチェックを Issue に書く。パックは公開しない | DeepL と Gemini |
| `pr` | ブランチと PR を作る。最初の2版はオーナーがマージする | 同上 |
| `auto` | 条件がすべて通ったときだけ、マージ、タグ、掲載確認まで進む | 同上＋書き込み権限 |

`workflow_dispatch` の `mode` で選びます。定期実行はリポジトリ変数 `JA_PACK_MODE` で切り替えます。未設定なら `shadow` です。手動の `mode` が変数より優先されます。

## 流れ

1. **検知**（鍵なし）: 公開 API で最新の正式リリースを探します。プレリリースとドラフトは除きます。`translations/build-info.json` の版より新しければ進みます。同じ版の Issue が開いていれば何もしません。
2. **取得**（鍵なし）: リリースの `latest.yml` を読み、installer の sha512 と大きさを確かめてから app を取り出します。app は次の job に artifact で渡します。
3. **作成**（鍵あり）: 新規・変更分だけ DeepL で訳し、`locales/ja.json` を作ります。そのあと Gemini の修正に渡し、通った訳だけを辞書に足して作り直します。作り直しの前に `orca-plugin.json` の版を1つ上げます。gitleaks を通ったファイルだけを `upload/` に写して artifact にします。`work/` は artifact に載せません。
4. **確かめ**: 英語の一覧を取り出し、機械チェック 1〜7 を先に回します。通ったときだけ Gemini の AI 確認に通し、最後に 1〜8 を回します。訳本文を含む `work/` の記録は、全チェックが通ったときだけ artifact にします。失敗した run はチェック表だけを `ja-pack-checks` に残します。
5. **報告**: `shadow` は Issue、`pr` と `auto` は PR にまとめます。停止したときは Issue にも書きます。止まった run では、失敗した step の名前とその step のエラーの行も Issue に書きます（停止を表すチェック表の行があればそれを優先し、複数あればその数だけ。その行は失敗した step の中だけでなく、同じ job のほかの step や `checks.md` からも探し、無ければ `##[error]` の直前の行。ログ全体は載せず、秘密らしい値を伏せて1行200字に絞ります。GitHub のマスクは当てにしません）。同じ版のやり直しは結果 Issue を書き換え、新しい版の結果 Issue を作ったら古い版の結果 Issue を閉じます。停止 Issue も、新しい版のものを書いたときに古い版のものを閉じます。確かめが通っていない run では、ブランチの push と PR 作成を行いません。Issue だけを書きます。gitleaks が停止したときは、`shadow` を含むどのモードでも訳の差分と修正内容を Issue や PR に載せません。
6. **公開**（`auto` だけ）: 条件がすべて通ったら PR をマージし、`v<パックの版>` のタグを打ちます。コミュニティ一覧と mirror の `locales/ja.json` の blob が一致するまで待ちます。

鍵を使う job と使わない job は分けてあります。検知と取得は秘密を渡しません。書き込み権限は報告と公開の job だけに与え、checkout は `persist-credentials: false` にしています。checkout に書き込みトークンは渡しません。push とマージの step にだけ `JA_PACK_PUSH_TOKEN`、未設定なら `GITHUB_TOKEN` を渡します。報告の job だけは、止まった step とエラーを読むために `actions: read` を持ちます。Node.js は `actions/setup-node` の v7.2.0 を SHA で固定し、24 にしています。

artifact は公開リポジトリでは誰でも読めます。作成の artifact に載せるのは、gitleaks を通った pack のファイルと `upload/` の共有ファイルだけです。確かめの `work/` も全チェック成功時だけ artifact にします。停止した run で共有するのはチェック表 `ja-pack-checks` だけです。ブランチは `--force-with-lease` で更新し、先頭が bot のコミットのときだけ push します。人が積んだコミットは消しません。

`work/` は追跡しません。`.gitignore` の対象です。レビューや調査のメモも `work/` にコミットしないでください。gitleaks の除外対象なので、追跡すると検査を受けずに公開される前例になります。

上流のファイルはどの job でもコードとして実行しません。`app.asar` と JS チャンクはデータリテラルとして読むだけです。`Function()`、`require()`、`eval()` の経路はありません。そのため、DeepL と Gemini の鍵、書き込みトークンを持つ job に上流のコードが届いても実行されません。1.4.279〜1.4.285 の `en-*.js` と `ja-*.js` は実行しないと読めない形なので、自動追従の対象外です。必要なら手作業で作り直します。

取得は Windows 版 `orca-windows-setup.exe` だけです。1.4.295 で macOS 版から取った英語の一覧と比べて一致したためです。`tools/en-catalog.mjs` は本体のカタログに加えて renderer の既定文言 `rendererEn` も出力します。差が出たときは macOS 版でも取得し、`tools/en-catalog.mjs --compare` で確かめます。

## ファイル

| パス | 内容 |
|---|---|
| `locales/ja.json` | 配布する翻訳 |
| `translations/dictionary.ja.json` | 人が決めた訳 |
| `translations/machine.ja.json` | 機械翻訳の控え |
| `tools/` | 取得・作成・確認の道具 |
| `.github/workflows/ja-pack-update.yml` | 毎朝の確認 |

## チェック

`tools/check.mjs` が次を見ます。1つでも停止したら先へ進みません。

1. 取得: 取得物の sha512 と版が `latest.yml` と一致する
2. 対象ファイル: 許すのは `locales/ja.json`、`README.md`、`orca-plugin.json` の版+1、`translations/` だけです。公開物に差分があるのに版が +1 でなければ停止します。何も変わっていない再実行では版を据え置けます。守っているのは報告の `git add` の列挙なので、artifact に混ざった `tools/` などはコミットしません
3. 翻訳: 最終の `locales/ja.json` が正しい JSON で、英語の全キーが非空の日本語として入っていることを確かめます。全キーには renderer の既定文言 `rendererEn` も含みます。`{{…}}` とタグが英語と一致することも確かめます。タグは日本語の語順で前後するので位置は問いませんが、種類、数、属性、開閉の入れ子は原文と同じにします。未訳、空文字、書式不一致は、ビルド時の記録ではなく最終ファイルを直接見て停止します
4. 変化量: 機械翻訳の控えから消えた鍵は 1版あたり 50件までです。前の版から何版離れているかで版数分だけ広げ、最大 100件です（6版を超える遅れも 100件）。割合（%）は見ません。控えは Orca が内蔵の日本語を増やすほど小さくなるので、割合にすると同じ件数でも版ごとに厳しくなり、正常な追従が止まるためです（1.4.308 は 2,210件のうち 1,788件が控えから外れました）。Orca 内蔵の日本語で足りるようになった分は「消えた」に数えず、内訳（内蔵で足りる／保護・英語から消失など）を checks.md と PR 本文に件数で出します。あわせて、内蔵の日本語で足りると判定した値が本当に日本語か（かな・漢字を含むか、英語の文がそのまま残っていないか）を確かめます。`{{…}}` とタグを外し、語の前後の記号を取ってから見るので、`Distro stopped. Start it to connect.` のような句読点つきの文や、`Slack linked.`、`to` や `it` のような2文字の語だけの文も対象です。英文がそのまま残っていても停止せず、その件数をチェック4の行に出し、PR 本文に「英語のまま残っている言葉」の一覧（キー・英語・内蔵の値）を書きます（0件なら「なし」）。一覧には理由つき許容（`allowedEnglish`）は混ぜません。値は公開ページに出るので Markdown を無害化して表に入れ、件数が多く本文の上限に収まらない分は省略した件数を書きます。対象は、機械翻訳の控えから内蔵の日本語を理由に外れた分と、前の版のパックに無い新しいキーで内蔵の日本語が入ったものです（1.4.310 の `UsageMachineSwitcher.filterPlaceholder` / `noMachines` のように、内蔵の値が英語のまま増えると機械翻訳にも回らないためです）。前の版から内蔵が英語だったキーは、このパックの変化ではないので対象外です。日本語でない値の件数は 100件までで、超えたら停止します（英語のまま残った値もこの件数に数え続けます）。製品名・サービス名・入力例・識別子・`{{count}}` だけの書式は英語のままが正しいので止めません（1.4.308 は 1,769件中 54件で、内訳は GitHub Copilot などの製品名、origin・us-east-1 などの入力例、DATABASE_URL などの識別子、書式だけの値）。ほかに、検索用の語（`no route to host`）や製品用語・標準略称（`Agent`、`PR`、`MR`）のように意図して英語・略称のままにする内蔵値は、`tools/build.mjs` の `BUILTIN_ENGLISH_ALLOWED` にキー・期待値・理由を書いたものだけを許容します（`notJapanese` には数え、`englishLeft` からは外して `allowedEnglish` に記録し、チェック4の行に「理由つき許容 N」と出します）。ここに無いキーや値が変わったキーは `englishLeft` として件数と PR 本文の一覧に出ます（停止しません）。1語のラベルやタイトルケース（Close、Open、Done など約285件）は語の形では英文と区別できないため、この上限でまとめて英語に戻ったときに止めます。DeepL の新規・変更は 1,000件、課金は 100,000 文字、修正は 50件までです。課金と削除の数は最初のビルドの記録 `--translated-info` で見ます。消えた鍵の名前か英語の原文が展開した app に残っていれば、取り出し漏れの疑いとして 1版分の 50件に戻します。英語の総数 `enKeys` が前の記録から 2% を超えて減ったときも停止します
5. サイズ: `ja.json` が 2.6MB 以下
6. gitleaks: 0件
7. 掲載: 前の版が掲載済みで、同じ種類の PR がなく、main が動いていない
8. AI 確認: Gemini の AI 確認が重大な誤りを報告していない。応答の形が想定外、バッチに無いキー、`changed.json` にあるのに最終ファイルに無いキーは、`clear` ではなく `failed` として停止します。`critical` のときは、次の節の再確認を1回だけ行います

Issue と PR の本文は 60,000 文字で切ります。GitHub の上限は 65,536 文字です。長い版でも「停止通知」が失敗しないようにするためです。LLM の出力と上流の英語は、Issue の箇条書きでも PR 本文の表でも、Markdown として解釈されないようエスケープしてから載せます。対象は `@` メンション、`[..](..)` のリンク、`Closes #1` などの `#1`・`GH-1` の参照、裸の URL（`https://…`、`www.…`）、表の区切りです。`#1` や URL は見た目を変えずゼロ幅文字で区切って自動リンクを防ぎます。英語のまま残っている一覧も同じく無害化し、本文の上限に収まらない行は省略します。

削除の基準を版数で広げる理由: 自動実行が届かない間に上流の版が進むと、削除がまとめて届きます。2026-12-10 の試し運転では 1.4.295 から 1.4.301 までの6版差で、英語カタログが84件減り、機械翻訳の控えから34件、1,972件の 1.72% が外れました。1版あたりの基準 50件のままだと、正常な追従でも変化量で停止します。広げる上限は 100件です。6% は実測 1.72% の約3.5倍で、取り出しが壊れたまま数版やり過ごすと通ってしまうため、実測の約1.7倍まで下げました。割合の上限は 1.4.308 で廃止しました。この版では Orca 1.4.307 の日本語一括翻訳で機械翻訳の控えが 2,210件から 840件に減り、同じ「外れた 1,788件」が 80.90% になりました。件数だけを見れば、控えが小さくなっても上限は変わりません。削除された84件は 1.4.301 の英語と日本語のカタログ、展開済みファイルのどこにも残っていないことも確認済みです。1.4.308 の 1,788件の内訳は、内蔵の日本語で足りるようになった分 1,769件、保護に変わった分 12件、英語カタログから消えた分 7件です。変化量として数えるのは後ろの 19件だけです。

版の差はパッチ番号の差で数えます。番号が飛ぶと差が少し大きく出ますが、上限は 100件です。消えた鍵の名前を展開した app（`app.asar` と `app.asar.unpacked`）全体で、英語の原文を app の `en-*.json` で調べます。本体のカタログは入れ子の JSON なので、`a.b.c` の形の鍵名は app に出てきません。原文は10文字以上に限ります。`terminal` のような短い語はどこにでも出て、取り出し漏れでなくても当たるためです。1件でも残っていれば取り出し漏れの疑いとして、版の差にかかわらず 1版分の基準に戻します。この判定は main の記録が進まなくても変わらないので、チェック 4 で止まっている間に上流の版が進んでも基準は緩みません。英語の総数 `enKeys` が前の記録から 2% を超えて減ったときは、チェック 3 と同じ壊れた一覧でも気づけるよう別に停止します。内蔵の日本語で足りる分の確認は、build が残した記録（`translations/build-info.json` の `builtinJapanese`）と、取得した app から数え直した結果の両方で行います。件数が食い違えば、古い記録や別の版の build-info を信じずに停止します。

## ⑧で止まったとき

AI 確認が `critical` を返したら、重大と言われた鍵だけを直し役にもう1回だけ渡します。

- 対象は最大 20件。`changed.json` にある鍵だけです
- 直した訳は辞書に足し、ビルドで `locales/ja.json` に反映してから、その鍵だけを AI 確認で再確認します
- 再確認が `clear` なら先へ進みます。`critical` か `failed` なら止めます
- 直し役は、訳の長さが今の訳に対して 0.3〜3 倍の外になる短いラベルを拒否します（原文ではなく、直す前の訳との比です）。直せなかった鍵は辞書に `override: true` で固定します（例: `browser.popup.unknownOrigin` の `unknown` → `不明`）。`override` は内蔵の日本語より辞書を優先する指定で、その版の内蔵に訳が無ければ無くても効きますが、将来 内蔵に訳が入ったときに辞書を勝たせる保険として付けています
- 止まったときは、確かめ役が重大と言った鍵・訳・理由を checks.md の 8 行目と Issue に出します。再確認のあとに止まったときも、鍵・訳・理由を先に出し、そのあとに再確認の理由を足します。checks.md は先頭3件と残り件数、Issue の「訳の確認」は全件で、訳は確かめ役が見た時点の値を記録から使うので、再確認で `ja.json` が作り直されても古くなりません。訳と理由は公開 Issue に入るので Markdown を無害化します。確かめ役の記録 `work/verify-report.json` は 1〜7 が通った後だけできるので、失敗しても artifact にして Issue に載せます
- 代わりのモデルで確認したときも、Issue にモデル名と希望のモデルを出します。代わりのモデルの結果でも公開に進みます
- `shadow` のまま同じ版を毎朝回すと、結果 Issue を閉じるまで DeepL と Gemini の費用が毎回かかります

## auto の条件

`mode=auto` でも、次がすべて通ったときだけマージします。1つでも外れたら PR を残し、Issue に理由を書きます。

1. チェック 1〜7 がすべて OK
2. AI 確認が `clear`。希望のモデルでも代わりのモデルでもよい。変更がなければ `noop`
3. PR があり、作成と確かめの job が成功している
4. マージ直前の main が PR の元のままで、`v<パックの版>` のタグがまだ無い。タグの不在はマージ前に確認し、PR の head SHA を `--match-head-commit` で固定します
5. 掲載確認が `listed` になり、mirror の `locales/ja.json` の blob がタグのものと一致する

タグは `v<パックの版>`、例 `v0.2.8`、を main のマージコミットに付けます。掲載確認の待ち時間は最長 90 分です。10 分ごとに確認します。`held` と `rejected` は即停止です。

掲載一覧（`stablyai/orca-community-plugins` の `status.json`）の `ref` は、2026-12 の v0.2.10 から `v0.2.10` のような短い形になりました（それ以前と、ほかのリポジトリの多くは `refs/tags/<owner>/<repo>/<version>`）。`tools/listing.mjs` はどちらの形も「この版」として扱い、`v0.2.1` と `v0.2.10` のような別の版を取り違えません。mirror（`stablyai/orca-community-mirror`）のタグは旧形の名前（`refs/tags/x-taqu/orca-japanese/<version>`）で残っているので、blob の照合は自分の名前空間つきの候補を最初に引き、食い違ったら次の候補へ進みます（mirror は全プラグイン共有なので、名前空間なしの `v0.2.10` が別プラグインのタグを指すことがあります）。どれも一致しなければ、引いた候補と blob を並べて理由つきで止めます。`tools/check.mjs` の ⑦（前の版が掲載済みか）も同じ判定を使います。

auto に残る危険: 上流の英語に指示を仕込まれると、同じバッチ、最大 50件、の訳の意味を変えられ、AI 確認も同じ英語を見るため通ってしまう余地があります。auto へ上げるかどうかは、この危険を含めて判断してください。直しが採用された版を必ず人手で見たい場合は `pr` を使います。

## 手元で動かす

Node.js 22 以上と、7-Zip または p7zip が要ります。

```sh
node tools/detect.mjs --previous 1.4.295
node tools/fetch.mjs --version v1.4.299 --out app --work work --record work/fetch-record.json
DEEPL_AUTH_KEY=... node tools/build.mjs --orca-dir app --out . --pr-body work/pr-body.md --pr-base origin/main
node tools/changed-keys.mjs --before work/machine-before.json --after translations/machine.ja.json --out work/changed.json
GEMINI_API_KEY=... node tools/review.mjs --mode fix --app app --machine translations/machine.ja.json \
  --base-machine work/machine-before.json --dictionary translations/dictionary.ja.json \
  --changed work/changed.json --report work/fix-report.json
node tools/bump-version.mjs orca-plugin.json
cp translations/build-info.json work/build-info-translated.json
node tools/build.mjs --orca-dir app --out . --no-translate --pr-base origin/main \
  --report-info work/build-info-translated.json --pr-body work/pr-body.md
node tools/en-catalog.mjs --orca-dir app --out work/en.json
GEMINI_API_KEY=... node tools/review.mjs --mode verify --ja locales/ja.json --en work/en.json \
  --changed work/changed.json --report work/verify-report.json
node tools/check.mjs --base origin/main --app app --record work/fetch-record.json \
  --translated-info work/build-info-translated.json --review work/fix-report.json \
  --verify work/verify-report.json --report work/checks.md --json > work/checks.json
# auto の判断だけを手元で確かめる。マージとタグはしない
node tools/release.mjs --pr <PR番号> --orca-version 1.4.299 \
  --checks work/checks.json --verify work/verify-report.json --dry-run
node tools/listing.mjs --version 0.2.8 --tag v0.2.8 --wait-seconds 0
```

版を上げるのは2回目の build の前です。2回目の build は `orca-plugin.json` の版を引き継ぐので、PR 本文と実際に公開する版が一致します。`--translated-info` は DeepL の課金と削除件数を測るための最初のビルドの記録です。チェック 3 は最終の `translations/build-info.json` と最終の `locales/ja.json` を直接見ます。

詳しくは各ファイルの先頭のコメントを見てください。

## 訳の修正

修正のプロンプトには [yomiyasu](https://github.com/nanaism/yomiyasu)（MIT）の `references/calques.md` と `references/lists/katakana-terms.txt` の要点を入れています。意味を変えないこと、翻訳調を避けること、カタカナ語を開くことが中心です。

修正が返した訳は、ビルドと同じ規則、差し込み、タグ、長さ、に通してから辞書に入れます。通らない候補は捨てます。`tools/yomiyasu/scripts/yomiyasu_lint.py` は参考の記録だけで、採用と不採用の条件にはしません。

辞書の `keepEnglish: true` は、上流が英語だけを表示する鍵（`englishOnly` など）にだけ使います。付けるときは、辞書かこの文書に根拠を残してください。この印を付けた鍵は確かめ役の対象から外れます。

AI 確認は 300件ずつ、最大 1,000件までです。1回の呼び出しの結果が `clear` でも、別のバッチが失敗したら `failed` として自動マージを止めます。モデルは `gemini-helium` → `gemini-4-hydrogen` → `gemini-3.8-flash` → `gemini-3.6-flash` の順に試し、前のモデルが 404・429・503・タイムアウトで失敗したときは次のモデルに進みます。代替モデルで呼び出したときは、レポートに使ったモデル名と希望のモデルを記録します。代わりのモデルの結果でも auto の公開に進みます。Gemini が 503（`UNAVAILABLE`、混雑）や 500 番台を返したときは、DeepL の 429 と同じ考え方で 2 秒・4 秒・8 秒と倍々に待って最大 4 回までやり直します（`Retry-After` があればその値に従う）。429（枠切れ）と 401/403（認証）は 1 つのモデルではやり直さずにすぐ次のモデルへ進み、残りのモデルも無ければ止めます。

## 必要な秘密

| 名前 | 用途 |
|---|---|
| `DEEPL_AUTH_KEY` | 新規・変更分の訳 |
| `GEMINI_API_KEY` | 訳の修正と AI 確認。無料枠 |
| `JA_PACK_PUSH_TOKEN`（任意） | `pr` と `auto` のブランチ push、PR 作成、タグの push |

定期実行のモードはリポジトリの Variables に `JA_PACK_MODE` を置いて切り替えます。値は `shadow`、`pr`、`auto` です。未設定なら `shadow` です。

`GITHUB_TOKEN` は Actions が自動で渡します。リポジトリの設定、Settings → Actions → General → Workflow permissions、で「Allow GitHub Actions to create and approve pull requests」が無効だと、`GITHUB_TOKEN` では PR を作れません。その場合はこの設定を有効にするか、対象を `x-taqu/orca-japanese` だけにした fine-grained PAT を `JA_PACK_PUSH_TOKEN` として Secrets に置きます。権限は Contents の Read and write、Pull requests の Read and write、Metadata の Read です。
