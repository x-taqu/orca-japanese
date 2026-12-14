#!/usr/bin/env node
// Compose the shadow-mode issue (or later a PR body) from the build artifacts.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { escapeMarkdown } from './markdown.mjs';

// GitHub rejects bodies over 65,536 characters. Keep headroom for the wrapper text.
export const BODY_LIMIT = 60_000;
const MAX_REASON = 300;
const MAX_TRANSLATION = 300;
const TRUNCATION_NOTE = '（長すぎるため省略。全体は Actions の artifact を参照。）';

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
// Actions の run の URL だけは、そのまま置くと押せる。URL の形をしていないものは
// Markdown として無害化する（リンクや画像に化けないように）。
const safeUrl = (value) => {
  const text = String(value ?? '');
  return /^https:\/\/[^\s<>()[\]`]+$/.test(text) ? text : null;
};
// 訳文も Gemini の指摘と一緒に公開 Issue に出る。長い訳で本文が膨らまないよう切り、
// ほかの Gemini 由来の文と同じく Markdown を無害化する。
const translationText = (value) => escapeInline(String(value ?? '').slice(0, MAX_TRANSLATION));

// ja.json は入れ子なので、確かめ役が指した鍵の訳を引けるように平らにする。
const flatten = (catalog, prefix = '', out = {}) => {
  for (const [key, value] of Object.entries(catalog ?? {})) {
    const dotted = prefix ? prefix + '.' + key : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) flatten(value, dotted, out);
    else out[dotted] = value;
  }
  return out;
};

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
  const checks = readText(args.checks, '（記録なし）');
  const stop = readJson(args.stop, null);
  const prBody = readText(args.prBody);
  const size = (() => {
    try { return fs.statSync(args.ja).size; } catch { return null; }
  })();
  const stopped = /\|\s*停止\s*\|/.test(checks);
  // Check #6 (gitleaks) is the check whose failure means the pack itself may contain a secret.
  // Then neither the diff nor the LLM fix text goes to a public Issue/PR, in shadow mode too.
  const gitleaksFailed = /\|\s*6\s*\|[^|\n]*\|\s*停止\s*\|/.test(checks);
  const hideDiff = gitleaksFailed || (mode !== 'shadow' && stopped);

  const intro = [
    `# 日本語パック ${version}`,
    '',
    `- 版：Orca ${version}`,
    size ? `- 大きさ：${size.toLocaleString('en-US')} bytes` : '',
    mode === 'shadow' ? '- 状態：影運転（未公開）' : '',
    '',
  ].filter((line, index, lines) => line !== '' || lines[index - 1] !== '');

  // When a check stopped the run, the diff is not published anywhere (the repository is
  // public and gitleaks runs after the build). Only the reason is reported.
  let diff;
  if (!prBody) {
    diff = [];
  } else if (hideDiff) {
    diff = ['- 訳の差分：非公開（' + (gitleaksFailed ? 'gitleaks が停止' : 'チェックが停止') + '）', ''];
  } else {
    diff = [prBody.trim(), ''];
  }

  const rest = [];
  rest.push('## チェック', '', checks.trim(), '');

  // 停止した run は「どの step が、何と言って止まったか」を本文に残す。
  // Actions のログを開かなくても原因が分かるようにするためで、ログ全体は載せない。
  if (stop && Array.isArray(stop.failures) && stop.failures.length > 0) {
    const failedSteps = [];
    for (const job of stop.failures.slice(0, 3)) {
      const steps = Array.isArray(job.steps) && job.steps.length > 0 ? job.steps : ['（step 不明）'];
      for (const step of steps) failedSteps.push(`${escapeInline(step)}（job ${escapeInline(job.job)}）`);
    }
    rest.push('## 停止した理由', '');
    rest.push('- 失敗した step：' + failedSteps.slice(0, 5).join('、'));
    // 理由は複数のことがある（③ 翻訳と ④ 変化量のように、機械チェックが同時に止める）。
    const lines = Array.isArray(stop.error?.lines)
      ? stop.error.lines.filter((line) => typeof line === 'string' && line.length > 0)
      : typeof stop.error?.line === 'string' && stop.error.line ? [stop.error.line] : [];
    if (lines.length === 0) rest.push('- エラー：（ログから理由を取り出せませんでした）');
    else if (lines.length === 1) rest.push('- エラー：' + inlineCode(lines[0]));
    else {
      rest.push('- エラー：');
      for (const line of lines.slice(0, 3)) rest.push('  - ' + inlineCode(line));
    }
    if (stop.runUrl) {
      rest.push('- 実行：' + (safeUrl(stop.runUrl) ?? escapeInline(stop.runUrl)));
    }
    rest.push('');
  }

  rest.push('## 訳の修正', '');
  if (!fix.status) rest.push('- 記録なし');
  else if (fix.status === 'skipped') rest.push('- 未実行（' + escapeInline(fix.reason ?? '鍵なし') + '）');
  else if (fix.status === 'failed') rest.push('- 失敗：' + reason(fix.reason) + '。修正なしで続行。');
  else {
    rest.push(`- 採用 ${(fix.accepted ?? []).length}件 / 対象 ${fix.requested ?? 0}件 / モデル ${inlineCode(fix.model ?? '?')}${fix.fallback ? '（代替）' : ''}`);
    if (gitleaksFailed) {
      rest.push(`- 修正内容：非公開（gitleaks が停止、${(fix.accepted ?? []).length}件）`);
    } else {
      for (const item of (fix.accepted ?? []).slice(0, 50)) {
        rest.push(`  - ${inlineCode(item.key)}：${escapeInline(item.before)} → ${escapeInline(item.after)}（${reason(item.reason) || '理由なし'}）`);
      }
    }
    if ((fix.rejected ?? []).length) {
      rest.push(`- 却下 ${fix.rejected.length}件（差し込み・タグ・長さ）`);
    }
    if (fix.lint?.available) {
      rest.push(`- yomiyasu lint 参考：候補 ${fix.lint.candidateCount ?? '?'}件`
        + (fix.lint.error ? '（失敗）' : ''));
    }
  }
  rest.push('');

  rest.push('## 訳の確認', '');
  if (!verify.status) {
    rest.push('- 記録なし');
  } else {
    if (verify.model) {
      const first = verify.firstModel && verify.firstModel !== verify.model
        ? `。初回：${inlineCode(verify.firstModel)}${verify.firstFallback ? '（代替）' : ''}` : '';
      rest.push(`- 確かめ役：${inlineCode(verify.model)}${verify.fallback
        ? `（希望 ${inlineCode(verify.requestedModel ?? '?')} から代替）` : ''}${first}`);
    }
    if (verify.skippedEnglish) rest.push(`- 英語のまま ${verify.skippedEnglish}件（検索キーワード）`);
    if (verify.retried) {
      rest.push(`- 再確認：${verify.retried.keys}件を直し、${verify.retried.accepted}件を採用（${verify.retried.status}）`);
    }
    if (verify.status === 'failed') {
      rest.push('- 失敗：' + reason(verify.reason) + '。自動マージなし。');
    } else if (verify.status === 'critical') {
      rest.push(`- 重大 ${verify.critical.length}件`);
      // What the verifier called critical: key, the translation it actually saw, and why.
      // 再確認（retry）のあとは ja.json が作り直されるので、記録の japanese を優先する。
      // 古い記録に無いときだけ ja.json を引く（再確認前の値になることがある）。
      const ja = (() => {
        try { return flatten(readJson(args.ja)); } catch { return {}; }
      })();
      for (const item of verify.critical) {
        const raw = typeof item.japanese === 'string' ? item.japanese : ja[item.key];
        const translation = typeof raw === 'string' ? `「${translationText(raw)}」` : '';
        rest.push(`  - ${inlineCode(item.key)}${translation}：${reason(item.problem)}`);
      }
    } else if (verify.status === 'noop') {
      rest.push('- 変更なし。確認は未実行。');
    } else if (verify.status === 'clear') {
      rest.push(`- ${verify.checked ?? 0}件を確認。重大な誤りなし。`);
    } else {
      rest.push('- 結果：' + escapeInline(verify.status));
    }
  }
  rest.push('');

  rest.push('## 次の手順', '');
  if (gitleaksFailed) {
    rest.push('- gitleaks が停止。差分と修正内容は非公開。');
  }
  if (mode !== 'shadow' && (stopped || !verify.status || verify.status === 'failed' || verify.status === 'critical')) {
    rest.push('- チェック未通過。push・PR・マージ・タグは未実行。');
  }
  if (mode === 'shadow') {
    rest.push('- 影運転。パックは未公開。問題なければ Issue を閉じる。');
    rest.push('- 公開するときは同じ版を mode=pr で手動実行（最初の2版はオーナーがマージ）。');
  } else if (mode === 'auto') {
    rest.push('- 条件が揃えば自動でマージ・タグ・掲載確認まで進む。');
    rest.push('- 停止時は PR を残し、Issue に理由を書く。');
  } else {
    rest.push('- チェックが緑になったら、オーナーが内容を確認してマージ。');
  }
  rest.push('');
  rest.push('---', '');
  rest.push('作成：`.github/workflows/ja-pack-update.yml`');
  rest.push('検知・取得は鍵なし、作成・確かめは鍵あり。');
  if (mode === 'shadow') {
    rest.push('この版を使い済みにするには、Issue を閉じるか force で作り直す。');
  }

  // Keep the diff within the body budget first; checks and verifier notes matter more.
  const withoutDiff = [...intro, ...rest].join('\n');
  if (diff.length > 0) {
    const budget = Math.max(2_000, BODY_LIMIT - withoutDiff.length - 200);
    diff[0] = truncate(diff[0], budget);
  }
  return capBody([...intro, ...diff, ...rest].join('\n'));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = parseArgs(process.argv.slice(2));
  const body = buildReport(args);
  if (args.out) fs.writeFileSync(args.out, body);
  else console.log(body);
}
