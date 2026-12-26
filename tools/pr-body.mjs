// Public review copy: dictionary decisions first, then changed machine translations.
import { escapeMarkdown } from './markdown.mjs';

// A lone CR also ends a table row, so every line-break shape becomes <br>.
const LINE_BREAK = /\r\n?|\n/g;
const cell = (value) => escapeMarkdown(value ?? '（英語のまま）').replace(LINE_BREAK, '<br>');
// 一覧の値は公開ページに出る上流の英語と内蔵値。表を壊さないよう Markdown を無害化し、
// 1セルの長さも抑える（切り詰めてから無害化し、途中で実体参照を割らない）。
const LIST_CELL_LIMIT = 300;
const listCell = (value) => {
  const text = String(value ?? '');
  const cut = text.length > LIST_CELL_LIMIT ? text.slice(0, LIST_CELL_LIMIT) + '…' : text;
  return escapeMarkdown(cut).replace(LINE_BREAK, '<br>');
};

export function renderPrBody({ previousMachine, machine, previousPack, pack, info, version,
  dictionary = {}, previousDictionary, previousOrcaVersion, maxChars = 60_000 }) {
  const dictionaryChanges = previousDictionary && Object.keys(dictionary).filter((key) =>
    !previousDictionary[key] || dictionary[key].source !== previousDictionary[key].source
    || dictionary[key].translation !== previousDictionary[key].translation) || [];
  const changes = Object.entries(machine).filter(([key, entry]) =>
    typeof entry.translation === 'string' && (!previousMachine[key]
      || previousMachine[key].source !== entry.source
      || previousMachine[key].translation !== entry.translation));
  const lines = [
    '## 概要', '',
    `Orca ${info.orcaVersion} の内蔵訳に合わせて、日本語（補完）パックを ${version} に更新します。`, '',
    `- 元：Orca ${info.orcaVersion} の公式リリースパッケージ`,
    `- DeepL の訳：${changes.length}件`,
  ];
  const listIndex = lines.length;
  const builtin = info.builtinJapanese ?? null;
  const listEnabled = Boolean(builtin && Number.isFinite(Number(builtin.checked)));
  const englishLeftItems = builtin && Array.isArray(builtin.englishLeftItems)
    ? builtin.englishLeftItems : [];
  const englishLeftTotal = builtin && Number.isFinite(Number(builtin.englishLeft))
    ? Number(builtin.englishLeft) : englishLeftItems.length;
  lines.push('',
    `## 辞書で決めた訳（${dictionaryChanges.length}件）`, '',
    '| | 英語 | 訳 |', '|---|---|---|');
  for (const key of dictionaryChanges) {
    const entry = dictionary[key], prior = previousDictionary[key];
    lines.push(`| ${prior ? '変更' : '新規'} | ${cell(entry.source)} | ${cell(entry.translation)} |`);
    if (prior) lines.push(`| ↑前 | ${cell(prior.source)} | ${cell(prior.translation)} |`);
  }
  if (!dictionaryChanges.length) lines.push('', '辞書の変更なし。');
  lines.push('', `## 要確認の訳（${changes.length}件）`, '',
    '| | 英語 | 訳 |', '|---|---|---|');
  for (const [key, entry] of changes) {
    const prior = previousMachine[key];
    lines.push(`| ${prior ? '変更' : '新規'} | ${cell(entry.source)} | ${cell(entry.translation)} |`);
    if (prior) lines.push(`| ↑前 | ${cell(prior.source)} | ${cell(prior.translation)} |`);
  }
  if (!changes.length) lines.push('', '機械翻訳の変更なし。');
  const formatKeys = info.rejectedMachine.filter(({ reason }) => reason === 'format').map(({ key }) => key);
  lines.push('', `差し込み（\`{{count}}\` など）が崩れた${formatKeys.length}件は英語のまま表示します${formatKeys.length ? '：' + formatKeys.map((key) => '\`' + key + '\`').join('、') : '。'}`, '',
    '<details><summary>その他の変更（確認不要）</summary>', '');
  if (previousPack) {
    const before = Object.keys(previousPack), after = Object.keys(pack);
    const added = after.filter((key) => !Object.hasOwn(previousPack, key)).length;
    const removed = before.filter((key) => !Object.hasOwn(pack, key)).length;
    const changed = after.filter((key) => Object.hasOwn(previousPack, key) && previousPack[key] !== pack[key]).length;
    lines.push(`- 文言：${before.length.toLocaleString('en-US')} → ${after.length.toLocaleString('en-US')}（増 ${added}・減 ${removed}・変更 ${changed}）`);
    if (removed) lines.push(`- 消えた${removed}件は、${previousOrcaVersion ? 'Orca ' + previousOrcaVersion + ' 以前' : '旧版'}では日本語にならない場合があります。`);
  } else lines.push(`- 文言：${Object.keys(pack).length.toLocaleString('en-US')}（前回の出力なし）`);
  const removedMachine = Object.keys(previousMachine).filter((key) => !Object.hasOwn(machine, key)).length;
  lines.push(`- 機械翻訳の控え：${removedMachine}件削除`);
  // 変化量チェックに渡す removed の内訳。内蔵の日本語で足りるようになった分は数えない。
  const cache = info.machineCache ?? {};
  if (Number.isFinite(Number(cache.builtinCovered)) || Number.isFinite(Number(cache.removed))) {
    const builtinCovered = Number.isFinite(Number(cache.builtinCovered)) ? Number(cache.builtinCovered) : '?';
    const other = Number.isFinite(Number(cache.removed)) ? Number(cache.removed) : '?';
    lines.push(`- 控えから落ちた内訳：Orca 内蔵の日本語で足りるようになった分 ${builtinCovered}件（変化量に数えない）・その他 ${other}件`);
    if (Number.isFinite(Number(cache.removedEnglishGone)) || Number.isFinite(Number(cache.removedProtected))) {
      lines.push(`- その他の内訳：英語カタログから消失 ${Number(cache.removedEnglishGone) || 0}件・翻訳の対象外（保護） ${Number(cache.removedProtected) || 0}件`);
    }
  }
  if (builtin && Number.isFinite(Number(builtin.checked))) {
    const limit = Number(builtin.limit);
    lines.push(`- 内蔵の訳が日本語か：${Number(builtin.checked)}件を確認、日本語でない値 ${Number(builtin.notJapanese) || 0}件（英文が残る ${Number(builtin.englishLeft) || 0}件）`);
    if (Number.isFinite(limit)) {
      lines.push(`- 日本語でない値の上限：${limit}件。製品名・入力例・識別子・書式だけの値は英語のままが正しいので止めず、まとめて英語に戻ったときだけ止める`);
    }
  }
  lines.push(`- 英語のまま：${info.missing}件。うち書式不一致 ${info.formatRejections}件`,
    '', '</details>', '');
  if (listEnabled) {
    const before = lines.slice(0, listIndex);
    const after = lines.slice(listIndex);
    const header = ['', `## 英語のまま残っている言葉（${englishLeftTotal}件）`, ''];
    if (englishLeftTotal === 0) {
      lines.splice(listIndex, 0, ...header, 'なし', '');
    } else {
      const rows = englishLeftItems.map((item) =>
        `| ${listCell(item?.key)} | ${listCell(item?.english)} | ${listCell(item?.value)} |`);
      header.push('| キー | 英語 | 内蔵の値 |', '|---|---|---|');
      // 英語残りの一覧は先に席を確保する。訳の変更が多い版では、後ろの節だけで本文が
      // 上限を超えるため、全体の残りを計算すると一覧が0行になる。一覧は最大で本文の半分
      // まで載せ、後ろの節はこれまでどおり末尾の切り詰めに任せる。
      const prefix = [...before, ...header].join('\n').length;
      const base = [...before, ...header, '', ...after].join('\n').length;
      const reserve = 200;
      const normalBudget = maxChars - base - reserve;
      const priorityBudget = Math.max(0, Math.min(
        maxChars - prefix - reserve, Math.floor(maxChars / 2),
      ));
      const budget = Math.max(normalBudget, priorityBudget);
      let used = 0;
      let shown = 0;
      const kept = [];
      for (const row of rows) {
        if (used + row.length + 1 > budget) break;
        kept.push(row);
        used += row.length + 1;
        shown += 1;
      }
      const omitted = Math.max(0, englishLeftTotal - rows.length) + (rows.length - shown);
      const tail = omitted > 0
        ? [`- ほか ${omitted}件は省略（PR 本文の上限、または記録に内訳なし）。`] : [];
      lines.splice(listIndex, 0, ...header, ...kept, ...tail, '');
    }
  }
  // GitHub rejects bodies over 65,536 characters. Truncating here keeps a large DeepL
  // batch from making both `gh pr create` and the failure Issue fail with no notice.
  const body = lines.join('\n');
  if (body.length <= maxChars) return body;
  const note = '\n\n（長すぎるため省略。全体は Actions の artifact を参照。）\n';
  return body.slice(0, Math.max(0, maxChars - note.length)) + note;
}
