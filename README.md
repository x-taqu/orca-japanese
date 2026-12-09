# 日本語（補完） for Orca

![Orca 日本語パックの表紙](assets/cover.png)

Orca の画面を日本語で使うための言語パックです。Orca 1.4.295 の内蔵の日本語訳を収録し、足りない文言を足し、一部の言い回しを直します。プラグインは翻訳データだけを読み込み、コードは実行しません。

対応する Orca は **1.4.246 以降**です。

> **非公式**のコミュニティ翻訳です。

## 入れ方

1. **設定 → プラグイン** を開き、**カタログ**で **日本語（補完）** を探してインストールします。プラグインがオフのときは、**プラグインシステム** をオンにします。
2. **設定 → 外観 → 言語** で **日本語** を選びます。言語の下に「Community translation by x-taqu.」と出ていれば、このパックが使われています。

ターミナルからは `orca plugin install x-taqu/orca-japanese` でも入れられます。

Orca を更新すると、新しく増えた文言はこのパックの次の版が出るまで翻訳されません。

内蔵の日本語にない文言は [DeepL（www.deepl.com）](https://www.deepl.com/) で機械翻訳し、誤訳は一部手直ししています。

## コマンド

```sh
orca plugin install x-taqu/orca-japanese   # GitHub からインストール
orca plugin install x-taqu.japanese        # カタログからインストール
orca plugin update x-taqu.japanese         # 更新
orca plugin uninstall x-taqu.japanese      # 削除
orca plugin validate .                     # 定義と翻訳の検証
```

## ファイル構成

| ファイル | 内容 |
| --- | --- |
| `orca-plugin.json` | プラグイン定義（ID、版、対応 Orca、翻訳ファイル） |
| `locales/ja.json` | 日本語の翻訳データ |
| `assets/icon.png` / `assets/cover.png` | アイコンと表紙 |
| `LICENSE` | MIT ライセンス |

## ライセンス

このパックは MIT ライセンスで配布されています。著作権表示は [LICENSE](LICENSE) にあります。

このパックに含まれる翻訳キー、英語の原文、内蔵の日本語訳は、MIT ライセンスで配布されている [Orca](https://github.com/stablyai/orca) 由来です。その上流の素材には次の著作権表示が適用されます。

Copyright (c) 2026 Lovecast Inc.
