import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

// Static checks of the workflow conditions, kept as executable assertions: a step that
// pushes to a public branch must be impossible to reach when verify failed.
const workflow = fs.readFileSync(
  fileURLToPath(new URL('../.github/workflows/ja-pack-update.yml', import.meta.url)), 'utf8');

function lineBlock(startPattern, endPattern) {
  const lines = workflow.split('\n');
  const start = lines.findIndex((line) => startPattern.test(line));
  assert.ok(start >= 0, 'block not found: ' + startPattern);
  let end = start + 1;
  while (end < lines.length && !endPattern.test(lines[end])) end += 1;
  return lines.slice(start, end).join('\n');
}

function stepBlock(name) {
  return lineBlock(new RegExp('^      - name: ' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'),
    /^      - |^  \S/);
}

function jobBlock(name) {
  return lineBlock(new RegExp('^  ' + name + ':$'), /^  \S/);
}

function jobIf(name) {
  const block = jobBlock(name);
  const match = /^\s+if:\s*(.+)$/m.exec(block);
  assert.ok(match, 'job ' + name + ' has no if:');
  return match[1].trim();
}

function stepIf(name) {
  const block = stepBlock(name);
  const match = /^\s+if:\s*(.+)$/m.exec(block);
  assert.ok(match, 'step ' + name + ' has no if:');
  return match[1].trim();
}

function stripOuter(text) {
  let value = text.trim();
  for (;;) {
    if (!value.startsWith('(') || !value.endsWith(')')) return value;
    let depth = 0;
    let quote = null;
    let closesAtEnd = false;
    for (let i = 0; i < value.length; i += 1) {
      const char = value[i];
      if (quote) { if (char === quote) quote = null; continue; }
      if (char === "'") { quote = char; continue; }
      if (char === '(') depth += 1;
      else if (char === ')') {
        depth -= 1;
        if (depth === 0) { closesAtEnd = i === value.length - 1; break; }
      }
    }
    if (!closesAtEnd) return value;
    value = value.slice(1, -1).trim();
  }
}

function splitTop(expression, operator) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < expression.length; i += 1) {
    const char = expression[i];
    if (quote) { if (char === quote) quote = null; continue; }
    if (char === "'") { quote = char; continue; }
    if (char === '(') depth += 1;
    else if (char === ')') depth -= 1;
    else if (depth === 0 && expression.startsWith(operator, i)) {
      parts.push(expression.slice(start, i));
      i += operator.length - 1;
      start = i + 1;
    }
  }
  parts.push(expression.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

function evaluateTerm(term, needs) {
  const value = stripOuter(term);
  if (value === 'always()') return true;
  if (value === 'success()') return true;
  if (value === 'failure()') return false;
  let match = /^needs\.([\w-]+)\.result\s*([!=]=)\s*'([^']*)'$/.exec(value);
  if (match) {
    const actual = needs[match[1]]?.result;
    return match[2] === '==' ? actual === match[3] : actual !== match[3];
  }
  match = /^needs\.([\w-]+)\.outputs\.([\w-]+)\s*([!=]=)\s*'([^']*)'$/.exec(value);
  if (match) {
    const actual = needs[match[1]]?.outputs?.[match[2]];
    return match[3] === '==' ? actual === match[4] : actual !== match[4];
  }
  match = /^steps\.([\w-]+)\.outcome\s*([!=]=)\s*'([^']*)'$/.exec(value);
  if (match) {
    const actual = needs.steps?.[match[1]]?.outcome;
    return match[2] === '==' ? actual === match[3] : actual !== match[3];
  }
  throw new Error('unsupported workflow condition term: ' + value);
}

function evaluate(expression, needs) {
  const text = stripOuter(expression);
  const ors = splitTop(text, '||');
  if (ors.length > 1) return ors.some((part) => evaluate(part, needs));
  const ands = splitTop(text, '&&');
  if (ands.length > 1) return ands.every((part) => evaluate(part, needs));
  return evaluateTerm(text, needs);
}

const allOk = () => ({
  detect: { result: 'success', outputs: { action: 'update', mode: 'pr', base: 'abc' } },
  fetch: { result: 'success' },
  build: { result: 'success' },
  verify: { result: 'success' },
  report: { result: 'success', outputs: { pr: '12', pr_sha: 'deadbeef' } },
  steps: { pr: { outcome: 'success' } },
});

test('the push/PR step cannot run when verify failed', () => {
  const condition = stepIf('PR');
  const needs = allOk();
  assert.equal(evaluate(condition, needs), true);
  needs.verify.result = 'failure';
  assert.equal(evaluate(condition, needs), false);
  needs.verify.result = 'cancelled';
  assert.equal(evaluate(condition, needs), false);
  needs.verify.result = 'skipped';
  assert.equal(evaluate(condition, needs), false);
});

test('the push/PR step is also stopped by a failed build or an unknown mode', () => {
  const condition = stepIf('PR');
  const buildFailed = allOk();
  buildFailed.build.result = 'failure';
  assert.equal(evaluate(condition, buildFailed), false);
  const auto = allOk();
  auto.detect.outputs.mode = 'auto';
  assert.equal(evaluate(condition, auto), true);
  const shadow = allOk();
  shadow.detect.outputs.mode = 'shadow';
  assert.equal(evaluate(condition, shadow), false);
  const unexpected = allOk();
  unexpected.detect.outputs.mode = '';
  assert.equal(evaluate(condition, unexpected), false);
});

test('the release job requires a successful verify before merge/tag', () => {
  const condition = jobIf('release');
  const needs = allOk();
  needs.detect.outputs.mode = 'auto';
  assert.equal(evaluate(condition, needs), true);
  needs.verify.result = 'failure';
  assert.equal(evaluate(condition, needs), false);
  needs.verify.result = 'success';
  needs.report.outputs.pr = '';
  assert.equal(evaluate(condition, needs), false);
});

test('the stopped-run Issue is written for pr/auto after a failed verify', () => {
  const condition = stepIf('停止通知');
  const needs = allOk();
  needs.verify.result = 'failure';
  assert.equal(evaluate(condition, needs), true);
  needs.detect.outputs.mode = 'shadow';
  assert.equal(evaluate(condition, needs), false);
  assert.match(stepBlock('停止通知'), /PR_OUTCOME: \$\{\{ steps\.pr\.outcome \}\}/);
});

test('the branch push is guarded instead of a blind force', () => {
  const block = stepBlock('PR');
  assert.match(block, /node tools\/push\.mjs "\$BRANCH"/);
  assert.doesNotMatch(block, /git push --force/);
  assert.doesNotMatch(block, /http\.extraheader/);
  assert.doesNotMatch(block, /--search "\$TITLE in:title"/);
});

test('the write token is only in the steps that push or merge', () => {
  for (const job of ['report', 'release']) {
    const block = jobBlock(job);
    const checkout = block.slice(0, block.indexOf('setup-node'));
    assert.doesNotMatch(checkout, /JA_PACK_PUSH_TOKEN/, job + ' checkout must not get the PAT');
  }
  assert.match(stepBlock('PR'), /JA_PACK_PUSH_TOKEN/);
  assert.match(stepBlock('公開'), /JA_PACK_PUSH_TOKEN/);
});

test('the pack artifact is uploaded only after gitleaks and without work/', () => {
  const build = jobBlock('build');
  const scanAt = build.indexOf('秘密検査');
  const uploadAt = build.indexOf('- uses: actions/upload-artifact');
  assert.ok(scanAt > 0, 'build has no pre-upload gitleaks step');
  assert.ok(uploadAt > scanAt, 'artifact upload must come after the gitleaks step');
  const upload = build.slice(uploadAt);
  assert.doesNotMatch(upload, /\bwork\//, 'work/ must not be in the pack artifact');
  assert.match(upload, /upload\//, 'only the scanned upload/ folder is attached');
});

test('a stopped run shares the stop reason and what the verifier called critical', () => {
  const verify = jobBlock('verify');
  const checksStart = verify.indexOf('停止理由');
  const verifiedStart = verify.indexOf('確認記録');
  assert.ok(checksStart > 0 && verifiedStart > checksStart);
  const checks = verify.slice(checksStart, verifiedStart);
  assert.match(checks, /if: always\(\)/);
  assert.match(checks, /work\/checks\.md/);
  assert.doesNotMatch(checks, /verify-report/);
  // ⑧で止まった Issue に「何が重大だったか」を出すため、確かめ役の記録も失敗時に共有する。
  // 記録ができるのは gitleaks を含む 1〜7 が通った後だけ。無ければ何も上げない。
  const verified = verify.slice(verifiedStart);
  assert.match(verified, /if: always\(\)/);
  assert.match(verified, /work\/verify-report\.json/);
  assert.match(verified, /if-no-files-found: ignore/);
  assert.doesNotMatch(verified, /work\/$/m);
});

test('report and release download the checks artifact for the failed-run Issue', () => {
  assert.match(jobBlock('report'), /name: ja-pack-checks/);
  assert.match(jobBlock('release'), /name: ja-pack-checks/);
});

test('report and release steps use the detected mode, not a re-evaluated env.MODE', () => {
  assert.doesNotMatch(workflow, /env\.MODE/, 'env.MODE must not gate publish steps');
  assert.match(stepBlock('報告'), /MODE: \$\{\{ needs\.detect\.outputs\.mode \}\}/);
});

test('issue lookups require an exact title match', () => {
  assert.equal([...workflow.matchAll(/export TITLE/g)].length, 3);
  assert.equal([...workflow.matchAll(/select\(\.title == env\.TITLE\)/g)].length, 3);
});

test('same-version result issues are edited and old bot issues are closed', () => {
  assert.ok(workflow.includes('gh issue edit "$NUMBER" --body-file work/report.md'));
  assert.ok(workflow.includes('gh issue close "$OLD_NUMBER" --reason completed'));
  assert.ok(workflow.includes('node tools/issue-close.mjs --version "$VERSION" --input work/close-issues.json'));
  assert.ok(workflow.includes('--json number,title,author'));
  assert.ok(workflow.includes('に置き換え（#${NUMBER}）'));
});

test('a new stop Issue closes older bot stop Issues with its number', () => {
  const block = stepBlock('停止通知');
  assert.match(block, /URL=\$\(gh issue create --title "\$TITLE"/);
  assert.match(block, /NUMBER=\$\{URL##\*\/\}/);
  assert.match(block, /node tools\/issue-close\.mjs --kind stop --version "\$VERSION"/);
  assert.match(block, /gh issue close "\$OLD_NUMBER" --reason completed/);
  assert.match(block, /に置き換え（#\$\{NUMBER\}）/);
});

test('critical verification gets one retry step with the PR base', () => {
  const retry = workflow.slice(workflow.indexOf('訳の再確認'), workflow.indexOf('最終チェック'));
  assert.ok(retry.includes('node tools/retry.mjs --app app'));
  assert.ok(retry.includes('--pr-base "$BASE"'));
  assert.ok(retry.includes('BASE: ${{ needs.detect.outputs.base }}'));
  assert.ok(retry.includes("grep -q '\"status\": \"critical\"' work/verify-report.json"));
  assert.ok(workflow.includes('cp work/pr-body.md upload/pr-body.md'));
  assert.ok(workflow.includes('upload/pr-body.md'));
});

test('workflow and jobs use short Japanese names', () => {
  assert.match(workflow, /^name: 日本語パック$/m);
  const jobs = { detect: '検知', fetch: '取得', build: '作成', verify: '確かめ', report: '報告', release: '公開' };
  for (const [id, name] of Object.entries(jobs)) {
    assert.match(jobBlock(id), new RegExp('^    name: ' + name + '$', 'm'), id);
  }
});

test('a stopped run leaves the failed step and its error line in the Issue', () => {
  // 報告の job だけが、同じ run の job とログを読む（actions: read）。
  assert.match(jobBlock('report'), /^\s+actions: read$/m);
  const record = stepBlock('停止の記録');
  assert.match(record, /if: always\(\)/);
  assert.match(record, /node tools\/stop-reason\.mjs --run "\$RUN_ID" --repo "\$REPO" --checks work\/checks\.md --out work\/stop-reason\.json/);
  assert.match(record, /GITHUB_TOKEN: \$\{\{ secrets\.GITHUB_TOKEN \}\}/);
  // 読み取りだけ。書き込みトークンは渡さない。
  assert.doesNotMatch(record, /JA_PACK_PUSH_TOKEN/);
  // Issue 本文（shadow の結果 Issue と pr/auto の停止 Issue の両方）が同じ控えを使う。
  assert.match(stepBlock('報告'), /--stop work\/stop-reason\.json/);
  assert.match(stepBlock('停止通知'), /--body-file work\/report\.md/);
  assert.match(stepBlock('Issue'), /--body-file work\/report\.md/);
});

test('step names are short nouns without parentheses', () => {
  const names = [...workflow.matchAll(/^      - name: (.+)$/gm)].map((match) => match[1]);
  assert.ok(names.length >= 20, 'only ' + names.length + ' named steps');
  for (const name of names) {
    assert.ok(name.length <= 12, name + ' is too long');
    assert.doesNotMatch(name, /[（(]/, name + ' has a parenthetical');
  }
});

test('issue and PR titles are short', () => {
  assert.match(workflow, /TITLE="日本語パック \$\{VERSION\}"/);
  assert.match(workflow, /TITLE="日本語パック \$\{VERSION\} 停止"/);
  assert.match(workflow, /TITLE="日本語パック \$\{VERSION\} 公開停止"/);
});
