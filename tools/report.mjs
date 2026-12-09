#!/usr/bin/env node
// Compose the shadow-mode issue (or later a PR body) from the build artifacts.
import fs from 'node:fs';

const args = {};
for (let i = 2; i < process.argv.length; i += 1) {
  const key = process.argv[i];
  if (!key.startsWith('--')) continue;
  args[key.slice(2)] = process.argv[i + 1];
  i += 1;
}

const readText = (file, fallback = '') => {
  try { return fs.readFileSync(file, 'utf8'); } catch { return fallback; }
};
const readJson = (file, fallback = null) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
};

const version = args.version || '?';
const mode = args.mode || 'shadow';
const fix = readJson(args.fix, {});
const verify = readJson(args.verify, {});
const info = readJson(args.info, {});
const checks = readText(args.checks, '（確かめの記録がありません）');
const prBody = readText(args.prBody);
const size = (() => {
  try { return fs.statSync(args.ja).size; } catch { return null; }
})();

const lines = [
  `# Orca ${version} の日本語パック${mode === 'shadow' ? '（shadow・まだ公開していません）' : ''}`,
  '',
  `- 対象：Orca ${version} の正式リリース（プレリリース・ドラフトを除く）`,
  size ? `- \`locales/ja.json\`：${size.toLocaleString('en-US')} bytes` : '',
  info.orcaVersion ? `- 作り直しの版：${info.orcaVersion}` : '',
  '',
];

if (prBody) {
  lines.push('## 作り直しの結果', '', prBody.trim(), '');
}

lines.push('## 決定論的チェック', '', checks.trim(), '');

lines.push('## 訳の直し（Gemini）', '');
if (fix.status === 'skipped') lines.push('- 動きませんでした（' + (fix.reason ?? '鍵なし') + '）。直しなしで続けています。');
else if (fix.status === 'failed') lines.push('- 失敗しました：' + (fix.reason ?? '').slice(0, 400) + '。直しなしで続けています。');
else {
  lines.push(`- 採用：${(fix.accepted ?? []).length}件 / 対象：${fix.requested ?? 0}件 / モデル：${fix.model ?? '?'}${fix.fallback ? '（代替モデル）' : ''}`);
  for (const item of (fix.accepted ?? []).slice(0, 50)) {
    lines.push(`  - \`${item.key}\`：${item.before} → ${item.after}（${item.reason || '理由なし'}）`);
  }
  if ((fix.rejected ?? []).length) {
    lines.push(`- 捨てた候補：${fix.rejected.length}件（差し込み・長さなどの条件不一致）`);
  }
  if (fix.lint?.available) {
    lines.push(`- yomiyasu lint（参考）：候補 ${fix.lint.candidateCount ?? '?'}件`
      + (fix.lint.error ? '（実行できませんでした）' : ''));
  }
}
lines.push('');

lines.push('## 訳の確かめ（Gemini・別の呼び出し）', '');
if (verify.status === 'failed') lines.push('- 動きませんでした：' + (verify.reason ?? '').slice(0, 400) + '。自動マージはしません。');
else if (verify.status === 'critical') {
  lines.push(`- 重大と判断：${verify.critical.length}件`);
  for (const item of verify.critical) lines.push(`  - \`${item.key}\`：${item.problem}`);
} else lines.push(`- ${verify.checked ?? 0}件を見て、重大な誤りはありません（モデル：${verify.model ?? '?'}${verify.fallback ? '・代替モデル' : ''}）。`);
lines.push('');

lines.push('## 次にすること', '');
if (mode === 'shadow') {
  lines.push('- これは影運転です。パックは公開していません。結果を見て、問題なければこの Issue を閉じてください。');
  lines.push('- 公開するときは、同じ版を `mode=pr` で手動実行します（最初の2版はオーナーがマージ）。');
} else if (mode === 'auto') {
  lines.push('- auto のため、条件がすべて揃えば自動でマージ・タグ・掲載確認まで進みます。');
  lines.push('- 途中で止まったときは PR を残し、Issue に理由を書きます。');
} else {
  lines.push('- PR のチェックが緑になったら、オーナーが内容を見てマージします。');
}
lines.push('');
lines.push('---', '');
lines.push('この Issue は `.github/workflows/ja-pack-update.yml` が作りました。');
lines.push('Orca の版の検知・取得・展開は鍵を使わない job、DeepL と Gemini は鍵を使う job で動きます。');
if (mode === 'shadow') {
  lines.push('この版を扱い済みにするには、この Issue を閉じるか、次回 `force` で作り直します。');
}

const body = lines.filter((line) => line !== null).join('\n');
if (args.out) fs.writeFileSync(args.out, body);
else console.log(body);
