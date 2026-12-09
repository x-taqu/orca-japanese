# 日本語（補完） for Orca

![Orca 日本語パックの表紙](assets/cover.png)

Orca の画面を日本語で使うための非公式の言語パックです。Orca {{ORCA_VERSION}} に対応し、内蔵の日本語訳を収録しています。足りない文言は DeepL の機械翻訳で補っています。翻訳データだけを読み込み、コードは実行しません。

## インストール

1. 設定 → プラグイン のマーケットプレイスで「日本語（補完）」を選び、インストールします。
2. 設定 → 外観 → 言語 で「日本語（補完）」を選びます。
3. 言語の一覧に「日本語（補完）」があれば、このパックが入っています。

ターミナルからは `orca plugin install x-taqu/orca-japanese` でも入れられます。英語に戻すときは、設定 → 外観 → 言語 で別の言語を選びます。

## 更新

Orca の新しいバージョンに合わせて、順次パックを更新します。公開まで時間がかかることがあり、Orca を更新した直後は、新しい文言が英語か Orca の内蔵訳で表示されます。更新の条件と詳しい手順は [docs/automation.md](docs/automation.md) を参照してください。

## 訳について

Orca の内蔵日本語訳を元に、足りない文言を DeepL で機械翻訳し、AI が訳を直しています。誤訳や不自然な訳を見つけたら、[Issues](https://github.com/x-taqu/orca-japanese/issues) で知らせてください。

## ライセンス

MIT ライセンスです。著作権表示は [LICENSE](LICENSE) にあります。

翻訳キー、英語の原文、内蔵の日本語訳は、MIT ライセンスで配布されている [Orca](https://github.com/stablyai/orca) 由来です。上流の素材には次の著作権表示が適用されます。

Copyright (c) 2026 Lovecast Inc.
