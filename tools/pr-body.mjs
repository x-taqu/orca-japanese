// Public review copy: dictionary decisions first, then changed machine translations.
const cell = (value) => String(value ?? '（英語のまま）')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('|', '&#124;').replaceAll('`', '&#96;').replace(/\r?\n/g, '<br>');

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
    `Orca ${info.orcaVersion} の内蔵の日本語訳に合わせて、日本語（補完）パックを ${version} に上げます。`, '',
    `- 元にした Orca：${info.orcaVersion}（公式リリースのパッケージから作成）`,
    `- この版で DeepL が訳した文言：${changes.length}件`, '',
    `## 付属辞書で決めた訳（${dictionaryChanges.length}件）`, '',
    '| | 英語の原文 | 訳 |', '|---|---|---|',
  ];
  for (const key of dictionaryChanges) {
    const entry = dictionary[key], prior = previousDictionary[key];
    lines.push(`| ${prior ? '変更' : '新規'} | ${cell(entry.source)} | ${cell(entry.translation)} |`);
    if (prior) lines.push(`| ↑前 | ${cell(prior.source)} | ${cell(prior.translation)} |`);
  }
  if (!dictionaryChanges.length) lines.push('', '今回、付属辞書の新規・変更はありません。');
  lines.push('', `## 見てほしいところ：DeepL で訳した文言（${changes.length}件）`, '',
    '| | 英語の原文 | 訳 |', '|---|---|---|');
  for (const [key, entry] of changes) {
    const prior = previousMachine[key];
    lines.push(`| ${prior ? '変更' : '新規'} | ${cell(entry.source)} | ${cell(entry.translation)} |`);
    if (prior) lines.push(`| ↑前 | ${cell(prior.source)} | ${cell(prior.translation)} |`);
  }
  if (!changes.length) lines.push('', '今回、新規・変更の機械翻訳はありません。');
  const formatKeys = info.rejectedMachine.filter(({ reason }) => reason === 'format').map(({ key }) => key);
  lines.push('', `差し込み（\`{{count}}\` など）が崩れた${formatKeys.length}件は機械翻訳を使わず、英語のまま表示されます${formatKeys.length ? '：' + formatKeys.map((key) => '\`' + key + '\`').join('、') : '。'}`, '',
    '<details><summary>そのほかの変更（見なくてよいもの）</summary>', '');
  if (previousPack) {
    const before = Object.keys(previousPack), after = Object.keys(pack);
    const added = after.filter((key) => !Object.hasOwn(previousPack, key)).length;
    const removed = before.filter((key) => !Object.hasOwn(pack, key)).length;
    const changed = after.filter((key) => Object.hasOwn(previousPack, key) && previousPack[key] !== pack[key]).length;
    lines.push(`- 文言の数：${before.length.toLocaleString('en-US')} → ${after.length.toLocaleString('en-US')}（増 ${added}・減 ${removed}・訳が変わった ${changed}）`);
    if (removed) lines.push(`- Orca ${info.orcaVersion} で消えた${removed}件は、${previousOrcaVersion ? previousOrcaVersion + ' 以前の Orca' : 'それ以前の Orca'} では日本語にならないことがあります。`);
  } else lines.push(`- 文言の数：${Object.keys(pack).length.toLocaleString('en-US')}（前回の出力がないため増減は比較できません）`);
  const removedMachine = Object.keys(previousMachine).filter((key) => !Object.hasOwn(machine, key)).length;
  lines.push(`- 機械翻訳の控えから${removedMachine}件が外れました。`,
    `- 英語のままの文言：${info.missing}件（うち差し込みの書式不一致 ${info.formatRejections}件）。`,
    '', '</details>', '');
  // GitHub rejects bodies over 65,536 characters. Truncating here keeps a large DeepL
  // batch from making both `gh pr create` and the failure Issue fail with no notice.
  const body = lines.join('\n');
  if (body.length <= maxChars) return body;
  const note = '\n\n（本文が長すぎるため、ここから先は省略しました。全体は Actions の artifact を見てください。）\n';
  return body.slice(0, Math.max(0, maxChars - note.length)) + note;
}
