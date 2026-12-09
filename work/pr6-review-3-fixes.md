# PR #6 マージ前レビュー2本（claude-opus-5-5 / gemini-4-neon）への対応

対象: https://github.com/x-taqu/orca-japanese/pull/6
ブランチ: `x-taqu/ja-pack-actions`（直前の head `0eb52ff`、PR は draft のまま。マージはしない）

## 重大（すべて直した）

1. **上流の JS を `Function()` / `require()` で実行しない**（build.mjs）
   - `readEnglishFromRendererJs`（`tools/build.mjs:113`）は `readDataDeclaration` +
     `readDataLiteral` + `resolveDataRefs` でデータリテラルとしてだけ読む。式・関数呼び出し・
     インターポレーションが混ざれば「英語カタログがデータリテラルではありません」で止まり、
     実行はしない。
   - `readMainCatalogs`（`tools/build.mjs:486`）から `require()` 経路を削除し、
     `readLocaleCatalogs`（データのみ）へ一本化。1.4.279〜1.4.285 の `en-*.js` / `ja-*.js`
     レイアウトは自動追従の対象外（手作業。docs/automation.md に明記）。
   - `createRequire` / `Function` / `eval` は build.mjs から消えた。上流のコードを実行する
     job は無いので、DeepL・Gemini の鍵と書き込みトークンは上流コードに届かない。
   - テスト: `tools/build.test.mjs`
     - `i18n-*.js` のオブジェクト内に副作用のある IIFE を置くと **止まり、マーカーが作られない**。
     - 旧 `en-*.js` / `ja-*.js`（require で副作用）を置いても実行されず、旧レイアウトとして止まる。
     - build.mjs に `Function(` / `eval(` / `require(` / `createRequire` が無いことを静的検査。
   - 実データでも確認: 1.4.295 の実アプリに副作用入りの `i18n-evil.js` を置くとビルドが
     止まり、マーカーは作られなかった（下の「通し再現」）。

2. **verify 失敗時に push / PR / マージ / タグへ進まない**（workflow）
   - `report` の PR 作成 step の条件を
     `(mode == 'pr' || mode == 'auto') && needs.build.result == 'success' &&
     needs.verify.result == 'success'` に変更（`.github/workflows/ja-pack-update.yml:303`）。
   - `release` job はもともと verify 成功が条件（`:368`）。PR が作られなければ release も走らない。
   - mode は `env.MODE`（job 開始時の再評価）ではなく `needs.detect.outputs.mode` を参照。
   - verify 失敗時は「止まった内容を Issue に書く（pr/auto）」だけが走る（`:345`）。
     その Issue には訳の差分を載せない（`tools/report.mjs:92`、公開前の内容を公開の Issue に
     出さないため）。
   - テスト: `tools/workflow.test.mjs` が workflow の `if:` を簡易評価し、
     verify が `failure` / `cancelled` / `skipped`、build 失敗、mode 不明のとき PR 作成 step が
     偽になること、release が verify 失敗で偽になることを固定。

3. **release のタグ push で認証情報を出さない**（release.mjs / workflow）
   - 認証ヘッダを argv から消し、`GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_0` /
     `GIT_CONFIG_VALUE_0` の環境変数で `git push` に渡す（`tools/release.mjs:59,222`）。
   - push の前に `::add-mask::` を生トークン・Base64・ヘッダの3形で出力（`tools/release.mjs:168`）。
   - 失敗時は `redactSecrets`（`tools/release.mjs:74`）でトークン・Base64・
     `AUTHORIZATION: basic …`・`x-access-token:…`・URL 内の資格情報を除去してから、
     ログと `work/release-report.md`（公開 Issue の元）に書く（`tools/release.mjs:247`）。
   - workflow のブランチ push も同じ方式に変更し、`::add-mask::$AUTH` /
     `::add-mask::$GH_TOKEN` を push 前に出力（workflow `:328-332`）。
   - `git ls-remote` の通信エラー（終了コード 128）を「タグ不在（2）」と取り違えない。
   - テスト: `tools/release.test.mjs`
     - argv に `http.extraheader=` が戻らないこと（release.mjs の静的検査を含む）。
     - 失敗メッセージからトークンと Base64 が消え、`[REDACTED]` になること。
     - 既知トークン無しでも `x-access-token:` と URL 資格情報が伏せられること。

4. **Check #3 が最終 ja.json の欠落・空文字・rendererEn を見る**（check.mjs）
   - `catalogProblems`（`tools/check.mjs:94`）を追加。最終 `locales/ja.json` を、
     英語の全キー（`readOrcaCatalogs` の `en` は rendererEn + main.en。
     `tools/build.mjs:605`）と突き合わせ、保護キー以外について
     「存在しない」「空文字」「`preservesFormat` / `rules.accepts` に合わない」を列挙する。
   - Check #3（`tools/check.mjs:212`）は最終 `translations/build-info.json` の数字ではなく、
     この構造検査を直接使う。DeepL の課金・削除件数を見る Check #4 は
     `--translated-info work/build-info-translated.json`（最初のビルドの記録）に分離
     （workflow `:215,:228`）。
   - ルールが読めないとき（保護キーを判別できないとき）は通さず止める（fail-closed）。
   - テスト: `tools/check.test.mjs`
     - rendererEn のみのキー欠落・空文字・ルール不能を検出。
     - build-info が「missing=0, coverage=100%」でも、最終 ja.json が欠けていれば Check #3 が
       止まることを runChecks で確認。

5. **確かめ役はスキーマ逸脱・キー誤記・en 欠落で止まる**（review.mjs）
   - `readCriticalPayload`（`tools/review.mjs:357`）: `critical` が配列でない、
     バッチに無いキーが混ざる → `status: 'failed'`。
   - `missingChangedKeys`（`tools/review.mjs:352`）: `changed.json` のキーが `ja` / `en` に
     無ければ `noop` ではなく `failed`（`tools/review.mjs:394`）。
   - テスト: `tools/review.test.mjs`（`{"issues":[]}`、`{}`、文字列、キー1文字誤記、
     既知キーの正常系、changed の欠落）。

6. **report.mjs の `--pr-body` 引数名**（report.mjs）
   - `parseArgs`（`tools/report.mjs:13`）で kebab-case を camelCase に変換し、
     `args.prBody` で読めるようにした。workflow の `--pr-body work/pr-body.md` が効く。
   - テスト: `tools/report.test.mjs` が実際に `report.mjs` を起動し、PR 本文の
     「作り直しの結果」が出ることを確認。

## 軽い（直したもの）

- **LLM 出力のエスケープ**（claude 軽2 / gemini 軽1）: `escapeInline`
  （`tools/report.mjs:27`）で `& < > # | \` [ ] @` を実体参照化し、`@mention`・Markdown リンク・
  `Closes #1`・HTML を無効化。`reason` は 300 文字、`problem` は 500 文字で切る。
- **本文 65,536 文字の上限**（claude 軽3）: `BODY_LIMIT = 60_000` と `capBody` / `truncate`
  （`tools/report.mjs:50`）、`renderPrBody` の `maxChars`（`tools/pr-body.mjs:7,54`）。
  長い版でも Issue / PR 作成が失敗しない。テストで 80,000 文字入力が 60,000 文字以下になり、
  チェック節が残ることを確認。
- **detect / verify に Issues・PR の読み取り権限**（claude 軽4）: 両 job に
  `issues: read` / `pull-requests: read` を追加。
- **②の版+1 が「ja.json が変わらない版」で止まる**（claude 軽6 / gemini 軽5）:
  公開物に実差分があるときだけ +1 を要求し、何も変わらない再実行は版据え置きを許す
  （`tools/check.mjs:191`）。workflow の版上げも「実際に変わったとき」だけに変更。
  build-info の `builtAt` だけの差分が出ないよう、内容が同じなら書き換えない
  （`tools/build.mjs:799`）。
- **③の build-info が Gemini 直しの前**（claude 軽7）: Check #3 は最終ファイルと最終
  build-info を直接見るようにして解消（重大4）。
- **retry-after が日付形式**（claude 軽8 / gemini 軽5）: `retryAfterMs`
  （`tools/review.mjs:96`）で秒・HTTP-date・欠落を扱う。テストつき。
- **参考 lint が GEMINI 鍵を継承**（claude 軽9）: Python に渡す env から
  KEY / TOKEN / SECRET / PASSWORD / CREDENTIAL を除く（`tools/review.mjs:222`）。
- **force 再実行で push が失敗**（claude 軽10 / gemini 軽3）: 機械が作るブランチだけ
  `git push --force`。既存 PR はタイトル検索ではなく `gh pr list --head "$BRANCH"` で探す。
- **手動で古い版を指定すると版を下げられる**（claude 軽11）: 記録より新しくない手動版は
  `skip`（`--force` で上書き可）。`tools/detect.mjs`、テスト `tools/detect.test.mjs`。
- **build / report の checkout が base 固定でない**（gemini 軽3）: 両 job に
  `ref: needs.detect.outputs.base` を追加。
- **PR 作成失敗時に失敗 Issue が出ない / 早期停止時の文言**（gemini 軽4）:
  `PR_OUTCOME` / `BUILD_RESULT` / `VERIFY_RESULT` を見て Issue を出す。確かめの記録が無いときは
  「重大な誤りはありません」ではなく「記録がありません」と書く（`tools/report.mjs:120`）。
- **review の細かい堅牢性**（gemini 軽5）: Gemini の fetch に `redirect: 'error'`、
  rules が読めないときは直しを適用しない（fail-closed）、DeepL の鍵が無いのに翻訳対象があるときは
  例外（`tools/deepl.mjs`）、Check #1 で空の sha512 を一致扱いしない、PR 本文の版を
  実際に上げた版にする（`tools/build.mjs:802`、bump を 2 回目の build の前に移動）。
- **Node.js の固定**（gemini 軽6）: `actions/setup-node@8fccf15…`（v7.2.0）+
  `node-version: 24` を全 job に追加。
- **②が構造上いつも通る**（claude 軽5）: 実質の防御は report の `git add` 列挙であることを
  docs/automation.md に明記（コードは変更なし）。

## 軽い（直さないもの・理由）

- **直しが採用されたら auto でもマージしない**（claude 軽1 / gemini 軽1 の案）:
  auto がほぼ常にマージしなくなり、公開運用の判断（どの版から auto にするか）を変えるため、
  今回は条件を変えない。直しはビルド規則・辞書で検証済みで、確かめ役も別呼び出しのまま。
- **artifact は公開リポジトリで誰でも読める**（claude 軽12）: artifact の公開性は仕様。
  `work/` を artifact から外すと verify / report / release が動かないため現状維持。
  鍵が入る経路が無いことはレビュー済みで、こちらでも `work/` に秘密を作らない。
- **shadow でも report job に write 権限と PAT が渡る**（gemini 軽6）: shadow 用の Issue job を
  分離する workflow 再構成は今回の範囲外。push は pr/auto の step だけで、
  `persist-credentials: false` は維持している。
- **gitleaks が `work/` を除外している**（gemini 軽6）: `work/` はコミットも公開もされない。
  むしろ `work/en.json`（上流の英語 2.7 万件）を標準ルールで走査すると誤検知が増えるため、
  `app/` と `work/` の除外は維持。公開される `locales/`・`translations/`・`tools/`・docs は
  すべて走査している。

## 確認したこと

手元（Windows、Node.js 24.22.1、gitleaks 8.30.1、actionlint 1.7.12）:

- `node --test tools/*.test.mjs` → **61件すべて成功**（新規 29件: build 4、check 2、
  detect 2、pr-body 1、release 4、report 7、review 3、workflow 6）。
- actionlint 1.7.12（SHA256 確認済み）→ **エラー 0**。
- gitleaks 8.30.1（worktree、`--no-git`）→ **0件**。

`/home/runner/work` 相当のパス（Windows の `C:\home\runner\work\ja-pack-review\repo`）で通し再現:

- detect: `1.4.295`（`--force`）→ update。
- fetch: 実リリースを取得。`orca-windows-setup.exe` 226,408,152 bytes、sha512 検証 OK、展開成功。
- 上流ファイルに副作用のある JS（`out/main/chunks/en-evil.js` / `ja-evil.js`）を置いて build:
  **実行されず**（マーカー無し）、ビルド成功。renderer の `i18n-evil.js` に式を置くと
  「データリテラルではありません」で停止（マーカー無し）。
  参考: 修正前の `0eb52ff` の build.mjs で同じ app を build すると、置いた `en-evil.js` が
  `require()` 経由で実際に実行され、マーカーへの書き込みが ENOENT で失敗した
  （＝実行されていた）。修正後の `7aa6bf7` では実行されなかった。
- build（1.4.295、控え再利用）: DeepL 0回、カバレッジ 100%（24,169/24,169）、
  `locales/ja.json` 1,921,900 bytes。2回目は build-info の `builtAt` も変わらず、
  同じ版の再実行で余計な版上げが要らないことを確認。
- verify: check 1〜8 すべて OK。Check #3 は最終 ja.json を 27,207 キー（rendererEn 込み）と
  突き合わせ、保護キー 308 件を除いて欠落 0・空文字 0。Check #1 は実 sha512、
  Check #6 はランナー風パスで 0 件、Check #7 は掲載・PR・main OK。
- report: `--pr-body` が読まれ「作り直しの結果」と 0.2.8 の本文が出る。PR staging は
  `orca-plugin.json` と `translations/build-info.json` だけで、`work/` の canary は入らない。
- 同じパスで `node --test` 61件、actionlint 0、gitleaks（`app/`・`work/` 除外）0件。
- 認証情報の伏せ字: 失敗メッセージ中のトークン・Base64 が `[REDACTED]` になり、
  push は argv ではなく `GIT_CONFIG_*` 環境変数で渡ることを確認。
- なお、ベース（main 相当）に `tools/` や `.github/` の差分が残った状態で check を回すと、
  Check #2 がその 2 ファイルを挙げて止まることも確認した（公開物以外はコミットしない側に倒れる）。


## 残り

- 実際の GitHub Actions 実行（Ubuntu、Secrets の実値）は未実施。この PR は draft のまま。
- review 用の worktree（wobbegong）は読み取り専用のまま。
- マージ・タグ・auto の実マージはしていない。
