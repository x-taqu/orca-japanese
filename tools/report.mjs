#!/usr/bin/env node
// Compose the shadow-mode issue (or later a PR body) from the build artifacts.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { escapeMarkdown } from './markdown.mjs';

// GitHub rejects bodies over 65,536 characters. Keep headroom for the wrapper text.
export const BODY_LIMIT = 60_000;
const MAX_REASON = 300;
const TRUNCATION_NOTE = '（長すぎるため省略しました。全体は Actions の artifact を見てください。）';

// --pr-body is stored as prBody; accept both spellings so the workflow and the manual
// instructions keep working with one parser.
export function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith('--')) continue;
    const name = key.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    args[name] = argv[i + 1];
    i += 1;
  }
  return args;
}

// Everything that comes from Gemini (or from the upstream English copy quoted back) is
// rendered as text: no HTML, no Markdown links, no @mentions, no closing keywords.
export function escapeInline(value) {
  return escapeMarkdown(value).replace(/\r?\n/g, ' ');
}

const inlineCode = (value) => '`' + String(value ?? '').replace(/[`\r\n]/g, "'").slice(0, 200) + '`';
const reason = (value) => escapeInline(String(value ?? '').slice(0, MAX_REASON));

export function truncate(text, limit) {
  if (text.length <= limit) return text;
  const cut = Math.max(0, limit - TRUNCATION_NOTE.length - 2);
  return text.slice(0, cut) + '\n\n' + TRUNCATION_NOTE;
}

export function capBody(body, limit = BODY_LIMIT) {
  if (body.length <= limit) return body;
  const note = '\n\n' + TRUNCATION_NOTE + '\n';
  return body.slice(0, Math.max(0, limit - note.length)) + note;
}

export function buildReport(args) {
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
  const stopped = /\|\s*止める\s*\|/.test(checks);
  // Check #6 (gitleaks) is the check whose failure means the pack itself may contain a secret.
  // Then neither the diff nor the LLM fix text goes to a public Issue/PR, in shadow mode too.
  const gitleaksFailed = /\|\s*6\s*\|[^|\n]*\|\s*止める\s*\|/.test(checks);
  const hideDiff = gitleaksFailed || (mode !== 'shadow' && stopped);

  const intro = [
    `# Orca ${version} の日本語パック${mode === 'shadow' ? '（shadow・まだ公開していません）' : ''}`,
    '',
    `- 対象：Orca ${version} の正式リリース（プレリリース・ドラフトを除く）`,
    size ? `- \`locales/ja.json\`：${size.toLocaleString('en-US')} bytes` : '',
    info.orcaVersion ? `- 作り直しの版：${info.orcaVersion}` : '',
    '',
  ];

  // When a check stopped the run, the diff is not published anywhere (the repository is
  // public and gitleaks runs after the build). Only the reason is reported.
  let diff;
  if (!prBody) {
    diff = [];
  } else if (hideDiff) {
    diff = ['## 作り直しの結果', '',
      gitleaksFailed
        ? 'gitleaks（Check #6）が止めたため、訳の差分は載せません（秘密が入っている可能性があるため）。'
        : '確かめで止まったため、訳の差分は載せません（公開前の内容を公開の Issue に出さないため）。', ''];
  } else {
    diff = ['## 作り直しの結果', '', prBody.trim(), ''];
  }

  const rest = [];
  rest.push('## 決定論的チェック', '', checks.trim(), '');

  rest.push('## 訳の直し（Gemini）', '');
  if (!fix.status) rest.push('- 記録がありません（この job まで届いていません）。');
  else if (fix.status === 'skipped') rest.push('- 動きませんでした（' + escapeInline(fix.reason ?? '鍵なし') + '）。直しなしで続けています。');
  else if (fix.status === 'failed') rest.push('- 失敗しました：' + reason(fix.reason) + '。直しなしで続けています。');
  else {
    rest.push(`- 採用：${(fix.accepted ?? []).length}件 / 対象：${fix.requested ?? 0}件 / モデル：${inlineCode(fix.model ?? '?')}${fix.fallback ? '（代替モデル）' : ''}`);
    if (gitleaksFailed) {
      rest.push(`- gitleaks（Check #6）が止めたため、採用した直しの本文は載せません（${(fix.accepted ?? []).length}件）。`);
    } else {
      for (const item of (fix.accepted ?? []).slice(0, 50)) {
        rest.push(`  - ${inlineCode(item.key)}：${escapeInline(item.before)} → ${escapeInline(item.after)}（${reason(item.reason) || '理由なし'}）`);
      }
    }
    if ((fix.rejected ?? []).length) {
      rest.push(`- 捨てた候補：${fix.rejected.length}件（差し込み・長さなどの条件不一致）`);
    }
    if (fix.lint?.available) {
      rest.push(`- yomiyasu lint（参考）：候補 ${fix.lint.candidateCount ?? '?'}件`
        + (fix.lint.error ? '（実行できませんでした）' : ''));
    }
  }
  rest.push('');

  rest.push('## 訳の確かめ（Gemini・別の呼び出し）', '');
  if (!verify.status) {
    rest.push('- 記録がありません（決定論的チェックで止まったか、確かめ役まで届いていません）。');
  } else if (verify.status === 'failed') {
    rest.push('- 動きませんでした：' + reason(verify.reason) + '。自動マージはしません。');
  } else if (verify.status === 'critical') {
    rest.push(`- 重大と判断：${verify.critical.length}件`);
    for (const item of verify.critical) {
      rest.push(`  - ${inlineCode(item.key)}：${reason(item.problem)}`);
    }
  } else if (verify.status === 'noop') {
    rest.push('- 変更された文言がないため、確かめ役は呼んでいません。');
  } else if (verify.status === 'clear') {
    rest.push(`- ${verify.checked ?? 0}件を見て、重大な誤りはありません（モデル：${inlineCode(verify.model ?? '?')}${verify.fallback ? '・代替モデル' : ''}）。`);
  } else {
    rest.push('- 結果：' + escapeInline(verify.status));
  }
  rest.push('');

  rest.push('## 次にすること', '');
  if (gitleaksFailed) {
    rest.push('- gitleaks（Check #6）が止めたため、公開 Issue / PR に訳の差分と直しの本文を載せていません。');
  }
  if (mode !== 'shadow' && (stopped || !verify.status || verify.status === 'failed' || verify.status === 'critical')) {
    rest.push('- 確かめが通っていないため、ブランチの push・PR 作成・マージ・タグには進みません。');
  }
  if (mode === 'shadow') {
    rest.push('- これは影運転です。パックは公開していません。結果を見て、問題なければこの Issue を閉じてください。');
    rest.push('- 公開するときは、同じ版を `mode=pr` で手動実行します（最初の2版はオーナーがマージ）。');
  } else if (mode === 'auto') {
    rest.push('- auto のため、条件がすべて揃えば自動でマージ・タグ・掲載確認まで進みます。');
    rest.push('- 途中で止まったときは PR を残し、Issue に理由を書きます。');
  } else {
    rest.push('- PR のチェックが緑になったら、オーナーが内容を見てマージします。');
  }
  rest.push('');
  rest.push('---', '');
  rest.push('この Issue は `.github/workflows/ja-pack-update.yml` が作りました。');
  rest.push('Orca の版の検知・取得・展開は鍵を使わない job、DeepL と Gemini は鍵を使う job で動きます。');
  if (mode === 'shadow') {
    rest.push('この版を扱い済みにするには、この Issue を閉じるか、次回 `force` で作り直します。');
  }

  // Keep the diff within the body budget first; checks and verifier notes matter more.
  const withoutDiff = [...intro, ...rest].join('\n');
  if (diff.length > 0) {
    const budget = Math.max(2_000, BODY_LIMIT - withoutDiff.length - 200);
    diff[2] = truncate(diff[2], budget);
  }
  return capBody([...intro, ...diff, ...rest].join('\n'));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = parseArgs(process.argv.slice(2));
  const body = buildReport(args);
  if (args.out) fs.writeFileSync(args.out, body);
  else console.log(body);
}
