# Orca 1.4.308 で「変化量」チェックが停止した原因（removed=1788）

調査日: 2026-12-12
対象 run: [48983127772](https://github.com/x-taqu/orca-japanese/actions/runs/48983127772)（2026-12-12 14:03Z, `workflow_dispatch`, mode=pr, main `a219072`）
停止 Issue: #20

## 結論

**Orca 側の本当の変更（内蔵日本語の大幅な追加）で、build / check の読み違いではない。**
Orca 1.4.307 で日本語ローカライズが一括で完成し（[stablyai/orca@940c6a72](https://github.com/stablyai/orca/commit/940c6a72) "fix(i18n): complete Japanese (ja) desktop and mobile translations"、`src/renderer/src/i18n/locales/ja.json` +2,602/−332）、1.4.308 にそれが入った。このため、当パックが機械翻訳で補っていた 2,210 件のうち **1,769 件が Orca 内蔵の日本語で足りるようになり**、machine キャッシュから外れた。`build.mjs` の `cache.removed`（機械翻訳キャッシュから落ちた件数）が 1,788 になり、`check.mjs` の変化量上限（3 版分でも 100 件 / 3%）を超えて停止した。

- 消えた翻訳はない。最終 `locales/ja.json` は 25,154/25,154 keys・被覆率 100%（run のログ）。
- 英語カタログ自体は減っていない（27,840 → 28,464 strings、main の enKeys 24,668 → 25,154）。
- 英語カタログに無いキーは 7 件だけ（うち 1.4.305→1.4.308 で消えたのは 2 件、残り 5 件は 1.4.305 時点で既に無い古い残り）。その 7 件はアプリ内にも見つからない（run の `residual 0/7`）。つまり取り出し漏れではない。

しきい値は変更していない。PR も出していない（直すべき読み違いではないため）。この版だけ通す手順の案は「[この版だけ通す安全な手順（案）](#この版だけ通す安全な手順案)」。

## 根拠（数字）

| | 1.4.302（main のパック） | 1.4.305（前回 OK） | 1.4.308（停止） |
|---|---|---|---|
| 英語 strings（renderer + main） | — | 27,840 | 28,464 |
| main の enKeys（check #3 の分母） | 24,438 | 24,668 | 25,154 |
| Orca 内蔵の日本語（ja-*.json + main.ja） | 24,811 | 24,931 | **27,499** |
| machine.ja.json の件数 | 2,210 | 2,210 | 840（422 再利用 + 418 新規） |
| `cache.removed` | 0 | 15 | **1,788** |

出典:
- run 48983127772 のログ: 作成 job `Machine cache: {"reused":422,"reusedFallbacks":0,"new":418,"changed":0,"removed":1788,...}; DeepL results: 418`、`Coverage: 100% (25154/25154)`
- run 48775847909（1.4.305）のログ: `Machine cache: {"reused":2195,...,"removed":15,...}; DeepL results: 133`
- 内蔵日本語の件数は、run の取得 job と同じ `tools/fetch.mjs` で 1.4.305 / 1.4.308 の正式リリースを取得し、`tools/build.mjs` の `readOrcaCatalogs()` で読み出して比較（展開先: `tmp/app-1.4.305`, `tmp/app-1.4.308`）。

同じ分類を 1.4.305 に当てると candidate 2,195 / removed 15 となり、1.4.305 の run の値（reused 2,195, removed 15）と一致する。1.4.308 では candidate 422 / removed 1,788 で run と一致する。分類ロジックの再現はできている。

## 1,788 件の内訳

直前の machine.ja.json 2,210 件を 1.4.308 のカタログ・規則で分類した結果:

| 理由 | 件数 | 意味 |
|---|---|---|
| candidate（パックが訳す） | 422 | 従来どおり機械翻訳を再利用（run の `reused: 422`） |
| Orca 内蔵の日本語で足りる | **1,769** | `build.mjs` が `Object.hasOwn(builtin, key)` で訳を付けない（+ 10 件は規則で保護にも該当、合計 1,779 件が内蔵日本語あり） |
| 規則で保護（内蔵日本語なし） | 2 | 1.4.308 の被覆規則で翻訳対象外に |
| 英語カタログから消えた | 7 | 5 件は 1.4.305 時点ですでに無い古い残り、2 件は 1.4.305→1.4.308 で消えた |
| 合計 | **1,788** | 2,210 − 422 |

1,788 = 2,210 − 422（candidate）で、run の `removed` と完全に一致する。

内蔵日本語は 24,931 → 27,499（+2,607）。増えた 2,607 件のうち 2,395 件は 1.4.305 時点で既に英語にあったキー（＝未訳だった分の一括翻訳）、212 件は 1.4.306〜308 で新しく増えた英語キー。値は当パックの機械翻訳のコピーではなく Orca 独自の訳（1,779 件中 388 件だけ偶然一致）。

出典（コード）:
- `tools/build.mjs:741-742` — 内蔵日本語があるキーは候補にしない
- `tools/build.mjs:767-768` — `cache.removed` = 前回 machine のうち候補でも辞書でもない件数
- `tools/check.mjs:119-151` — 版差に応じた上限（1 版 50 件/1%、最大 3 版で 100 件/3%）
- `tools/check.mjs:390-442` — 変化量チェック本体
- `.github/workflows/ja-pack-update.yml:239-247` — 確かめ job の機械チェック（`--base "$BASE"` で main の build-info と machine.ja.json を比較）

## 例のキー（10 件）

いずれも 1.4.305 では内蔵日本語が無く、パックの機械翻訳が使われていた。1.4.308 では Orca 内蔵の訳が優先される。

| key | 英語 | パックの機械訳（1.4.305 まで） | Orca 内蔵の日本語（1.4.308） |
|---|---|---|---|
| `common.close` | Close | 閉じる | 閉じる |
| `bots.offline` | Offline | オフライン | オフライン |
| `activityInbox.openInBot` | Open in bot | ボットで開く | ボットで開く |
| `activityInbox.statusAttention` | Needs you | あなたの対応が必要です | 要確認 |
| `activityInbox.openInBotMacHint` | Open in bot (⌘-click) | ボットで開く (⌘クリック) | ボットで開く（⌘+クリック） |
| `agentCliUpdate.openInstructions` | Open update instructions | 更新手順を開く | 更新手順を開く |
| `settings.agents.defaultAgentTitle` | Default agent | デフォルトのエージェント | デフォルトの Agent |
| `settings.agents.cliUpdateCheck.description` | Periodically check whether installed coding agent CLIs have newer releases available. | インストール済みのコーディングエージェント CLI に新しいリリースが利用可能かどうかを定期的に確認します。 | インストール済みのコーディング Agent CLI に新しいリリースがあるか定期的に確認します。 |
| `settings.browser.passwords.importFromBrowser` | From another browser… | 別のブラウザから… | 別のブラウザーから… |
| `accounts.claude.switchSessions.reasonHooksOff` | Claude status hooks are off | Claudeのステータスフックは無効になっています | Claude のステータスフックがオフです |
| `terminal.codexRestart.sharedWindowsHistory` | Orca can’t safely restart Codex with shared history on Windows. Try Restart again, or open a new Codex pane on the selected account. | Windows では、Orca は共有履歴がある状態で Codex を安全に再起動できません。再起動をもう一度試すか、選択したアカウントで新しい Codex ペインを開いてください。 | Windows では履歴を共有している Codex を安全に再起動できません。もう一度「再起動」を選ぶか、選択中のアカウントで新しい Codex ペインを開いてください。 |

## 英語から消えた 7 件

| key | 状況 |
|---|---|
| `perfNotices.orcaChatHistory.description` | 1.4.305 にはあった。1.4.308 で同名の英語が無い（改名/削除） |
| `components.native-chat.harnessSwitch.updateHostToSwitch` | 同上 |
| `components.settings.mobile.pairingLocalOnlyNotice` | 1.4.305 時点ですでに英語に無い古い残り |
| `components.settings.mobile.localOnlyNotice` | 同上 |
| `browser.import.closeBrowserHint` | 同上 |
| `browser.import.remoteCookiesOnlyHint` | 同上 |
| `browser.import.sshDestinationHint` | 同上 |

1.4.305 の run の `removed: 15` は「内蔵日本語 3 + 保護 7 + 英語に無い 5」で、この 5 件を含む。run の `residual 0/7` は、この 7 件（のうち英語に無いもの）をアプリ全体から探して 1 件も見つからなかった、という意味で、取り出し漏れではないことの裏付け。

## なぜ止まったか（チェックの意味）

`check.mjs` の変化量チェックは `translations/build-info.json` の `machineCache.removed`（＝機械翻訳キャッシュから落ちた件数）を見る。これは「取り出しが壊れて訳が大量に消えた」ことを検出するための代理指標で、今回のように「Orca が内蔵日本語を増やして、補う必要がなくなった」場合も同じ `removed` に数えられる。

- 今回は strict 判定にならず、3 版分に緩和された上限（100 件 / 3%）が適用された（`previousVersion` 1.4.302 → gap 6 → 3 版に丸め）。それでも 1,788 件 / 80.90%。
- 取り出し漏れの疑い（残存検出）は 0/7 で、英語からの消失も 7 件だけ。カタログ読み取りは正しい。
- ただし「内蔵日本語で足りるようになった分」を `removed` から区別する仕組みが無いため、今後 Orca が内蔵訳をまとめて増やすたびに同じ停止が起きる。

## この版だけ通す安全な手順（案）

しきい値（`MAX_REMOVED_*`）は変えない。**1 回の手動実行に限り、理由付きで変化量の上限だけを明示的に許可する**入力を足す。

1. `.github/workflows/ja-pack-update.yml` の `workflow_dispatch.inputs` に追加:

   ```yaml
   allow_removed:
     description: 'この版だけ、変化量の removed 上限をここまで許す（0 は通常どおり）'
     type: number
     default: 0
   ```

   `detect` の出力（または `verify` が直接 `inputs.allow_removed`）で `機械チェック` と `最終チェック` の `node tools/check.mjs` に `--allow-removed "$ALLOW"` を渡す。定時実行（schedule）では未指定＝0。

2. `tools/check.mjs` に `--allow-removed <n>`（既定 0）を追加。変化量チェックで:
   - `allow > 0 && removed <= allow` かつ **`residual.found.length === 0` かつ `residual.scanned === true`**（取り出し漏れの疑いが無い）のときだけ、`removed` の 2 条件を除外する。
   - 除外したことは必ず `detail` に残す（例: `removed 1788/2210 (override 1788, この版だけ)`）。`checks.md` はそのまま Issue 本文になるので、許可値と版が記録に残る。
   - `enKeys` の 2% 超減少、`coverage` 100%、DeepL 上限、修正数、サイズなどの他の条件は一切変えない。
   - 取り出し漏れの疑い（residual で見つかった / 走査できなかった）ときは `allow` を無視して従来どおり停止。
   - 定数 `MAX_REMOVED_PER_VERSION` / `MAX_REMOVED_RATIO_PER_VERSION` / `*_CAP` は変更しない。

3. この版の実行: 上の仕組みを入れたあと、`workflow_dispatch` で `version=1.4.308`, `mode=pr`, `allow_removed=1788`（または 1800）で 1 回だけ実行する。次の版からは、マージ後の `translations/machine.ja.json`（840 件）が base になるので通常の上限で足りる。
   - なお再実行すると新規 418 件の DeepL 訳が発生する。前回 run の `ja-pack` artifact が残っていれば流用もできる（保持 2 日）。

将来の選択肢（今回は実装しない。チェックの意味を変えるので別途判断）:
- `build.mjs` が「なぜ machine から外れたか」（内蔵日本語 / 保護 / 英語から消失）を記録し、`check.mjs` は内蔵日本語を理由とする分だけ、アプリ内の ja カタログに実際にそのキーがあることを確認したうえで除外する。検証付きなので盲目的な緩和ではないが、取り出し壊れの検出方法を変える設計判断になる。テストを付けて別 PR にするのが妥当。

## 参考

- Orca 1.4.307 の変更（1.4.308 に含まれる）: `940c6a72 fix(i18n): complete Japanese (ja) desktop and mobile translations (#64090)` — `src/renderer/src/i18n/locales/ja.json` +2,602 / −332、`mobile/src/i18n/locales/ja.json` +383 / −69
- 同じ 1.4.307 に `2dee553d`（WSL 移動プロンプトの日本語調整）、`e01065e0`（timeout・チャット再試行・使用量などの日本語調整）も含まれる
- 展開したアプリ: `tmp/app-1.4.305` / `tmp/app-1.4.308`（`tools/fetch.mjs` で取得・検証済み）
- 分類の生データ: `tmp/removed-rows.json`
