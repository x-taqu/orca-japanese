# yomiyasu の一部（MIT）

このフォルダーは [yomiyasu](https://github.com/nanaism/yomiyasu)（MIT、Copyright (c) 2026 nanaism）から、
UI 文言の推敲に使える部分だけを持ってきたものです。

- `references/calques.md` — 翻訳調になりやすい言い回しの一覧
- `references/lists/katakana-terms.txt` — 意味が伝わりにくいカタカナ語の一覧
- `scripts/yomiyasu_lint.py`, `scripts/markdown_visibility.py` — 文章の点検（版 3.2.3）
- `LICENSE` — yomiyasu の MIT ライセンス

使い方：

- `tools/review.mjs --mode fix` は、直し役のプロンプトに `calques.md` と `katakana-terms.txt` の要点
  （意味を変えない、翻訳調を避ける、カタカナ語を開く）を入れる。
- 直し役が返した訳は、`scripts/yomiyasu_lint.py` に通して候補の件数だけを記録する。
  これは参考の記録で、採用・不採用の条件にはしない（点数や候補の有無で止めない）。

yomiyasu 本体の更新に追従するときは、このフォルダーを丸ごと差し替え、`LICENSE` とこの出典も一緒に残す。
