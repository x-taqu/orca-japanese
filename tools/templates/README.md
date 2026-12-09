# 日本語（補完） for Orca

![Orca 日本語パックの表紙](assets/cover.png)

Orca の画面を日本語で使うための非公式の言語パックです。Orca {{ORCA_VERSION}} の内蔵日本語訳を収録し、足りない文言を DeepL の機械翻訳で補います。プラグインは翻訳データだけを読み込み、コードは実行しません。`orca-plugin.json` の `execution` は `data` です。

## インストール

1. 設定 → プラグイン のマーケットプレイスで「日本語（補完）」を選び、インストールします。
2. 設定 → 外観 → 言語 で「日本語（補完）」を選びます。
3. 言語の一覧に「日本語（補完）」があれば、このパックが入っています。

ターミナルからは `orca plugin install x-taqu/orca-japanese` でも入れられます。翻訳データだけのプラグインです。

Orca を更新した直後は、新しい文言が英語か Orca の内蔵訳で表示されます。次のパックが出るまで待つか、手元で作り直してください。手順は [docs/automation.md](docs/automation.md) にあります。

## 仕組み

- 毎朝 7:30 JST に GitHub Actions が Orca の最新の正式リリースを確認します。
- 新規・変更分だけ DeepL で訳し、Gemini が訳を直します。直した訳は `translations/dictionary.ja.json` に残ります。
- 別の Gemini 呼び出しが重大な誤りを確認します。gitleaks を含む 8 種類のチェックを通ったものだけを先へ進めます。
- 動作モードは 3 つです。`shadow` は Issue に結果を書くだけで公開しません。`pr` は PR まで作ります。`auto` は条件が揃えばマージ・タグ・掲載確認まで進みます。
- 定期実行のモードはリポジトリ変数 `JA_PACK_MODE` で切り替えます。既定は `shadow` です。手動実行では `mode` を選べます。

条件と手順の詳細は [docs/automation.md](docs/automation.md) にあります。

## ファイル

| パス | 内容 |
|---|---|
| `locales/ja.json` | 配布する翻訳。{{JA_COUNT}}件 |
| `translations/dictionary.ja.json` | 人が決めた訳。{{DICTIONARY_COUNT}}件 |
| `translations/machine.ja.json` | 機械翻訳の控え。{{MACHINE_COUNT}}件 |
| `tools/` | 取得・作成・確認の道具 |
| `.github/workflows/ja-pack-update.yml` | 毎朝の確認 |

## 訳の作り方

1. Orca の公式リリースから英語と日本語のカタログを取り出します。上流のファイルはデータとして読み、コードは実行しません。
2. 内蔵の日本語訳を元にします。足りない文言だけ DeepL で訳します。
3. Gemini が訳を直します。ビルドの規則に通った訳だけを辞書に入れます。規則は差し込み、タグ、長さです。
4. 別の Gemini 呼び出しが訳を確認します。重大な誤りがあれば公開しません。
5. gitleaks を含む 8 種類のチェックを通ったら、モードに応じて Issue、PR、公開へ進みます。

## ライセンス

MIT ライセンスです。著作権表示は [LICENSE](LICENSE) にあります。

翻訳キー、英語の原文、内蔵の日本語訳は、MIT ライセンスで配布されている [Orca](https://github.com/stablyai/orca) 由来です。上流の素材には次の著作権表示が適用されます。

Copyright (c) 2026 Lovecast Inc.
