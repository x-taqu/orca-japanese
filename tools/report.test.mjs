import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BODY_LIMIT, buildReport, capBody, escapeInline, parseArgs } from './report.mjs';

const REPORT = fileURLToPath(new URL('./report.mjs', import.meta.url));

function fixture(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ja-pack-report-test-'));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

const checksOk = '| # | 確かめ | 結果 | 内容 |\n|---|---|---|---|\n| 1 | 取得物 | OK | ok |\n';
const checksStopped = '| # | 確かめ | 結果 | 内容 |\n|---|---|---|---|\n| 6 | gitleaks | 止める | 1 findings |\n';

function runReport(dir, extra = []) {
  return execFileSync(process.execPath, [REPORT,
    '--version', '1.4.299', '--mode', 'pr',
    '--pr-body', path.join(dir, 'pr-body.md'),
    '--checks', path.join(dir, 'checks.md'),
    '--fix', path.join(dir, 'fix.json'),
    '--verify', path.join(dir, 'verify.json'),
    '--info', path.join(dir, 'info.json'),
    '--ja', path.join(dir, 'ja.json'),
    ...extra,
  ], { encoding: 'utf8' });
}

test('--pr-body is read and its diff section appears', () => {
  const dir = fixture({
    'pr-body.md': '## 作り直しの結果\n\nPR_BODY_MARKER\n',
    'checks.md': checksOk,
    'fix.json': JSON.stringify({ status: 'no-fixes', accepted: [], rejected: [] }),
    'verify.json': JSON.stringify({ status: 'clear', checked: 3, model: 'm' }),
    'info.json': JSON.stringify({ orcaVersion: '1.4.299' }),
    'ja.json': '{}',
  });
  try {
    assert.equal(parseArgs(['--pr-body', 'x.md']).prBody, 'x.md');
    const output = runReport(dir);
    assert.match(output, /PR_BODY_MARKER/);
    assert.match(output, /## 作り直しの結果/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Gemini output is escaped before it is rendered in a public Issue/PR', () => {
  const dir = fixture({
    'pr-body.md': 'body',
    'checks.md': checksOk,
    'fix.json': JSON.stringify({
      status: 'fixed', model: 'm', requested: 1, accepted: [{
        key: 'ui.save',
        before: '<b>Save</b>',
        after: '@octocat [click](https://evil.example) Closes #1',
        reason: 'r'.repeat(400),
      }], rejected: [],
    }),
    'verify.json': JSON.stringify({
      status: 'critical', critical: [{ key: 'ui.open', problem: '@bad <img src=x> ![](https://evil)' }],
    }),
    'info.json': '{}',
    'ja.json': '{}',
  });
  try {
    const output = runReport(dir);
    assert.doesNotMatch(output, /<b>/);
    assert.doesNotMatch(output, /<img/);
    assert.doesNotMatch(output, /\]\(https/);
    assert.doesNotMatch(output, /@octocat/);
    assert.doesNotMatch(output, /@bad/);
    assert.match(output, /&lt;b&gt;Save&lt;\/b&gt;/);
    assert.match(output, /@&#8203;octocat/);
    // The unbounded reason is capped.
    assert.ok(!output.includes('r'.repeat(400)));
    assert.ok(output.includes('r'.repeat(300)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an oversized body is cut below the 65,536 character limit', () => {
  const dir = fixture({
    'pr-body.md': 'x'.repeat(80_000),
    'checks.md': checksOk,
    'fix.json': '{}',
    'verify.json': JSON.stringify({ status: 'clear', checked: 1, model: 'm' }),
    'info.json': '{}',
    'ja.json': '{}',
  });
  try {
    const output = runReport(dir);
    assert.ok(output.length <= BODY_LIMIT, 'body is ' + output.length);
    assert.ok(output.length < 65_536);
    assert.match(output, /長すぎるため省略しました/);
    // Checks still survive the truncation.
    assert.match(output, /## 決定論的チェック/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a stopped run does not publish the diff in the pr/auto Issue', () => {
  const dir = fixture({
    'pr-body.md': 'SECRET_DIFF_MARKER',
    'checks.md': checksStopped,
    'fix.json': '{}',
    'verify.json': '{}',
    'info.json': '{}',
    'ja.json': '{}',
  });
  try {
    const output = runReport(dir);
    assert.doesNotMatch(output, /SECRET_DIFF_MARKER/);
    assert.match(output, /訳の差分は載せません/);
    assert.match(output, /push・PR 作成・マージ・タグには進みません/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('missing verifier/fix records are reported as missing, not as a clear result', () => {
  const body = buildReport({
    mode: 'pr',
    version: '1.4.299',
    prBody: '',
    checks: checksOk,
    ja: '',
  });
  assert.match(body, /訳の直し（Gemini）/);
  assert.match(body, /記録がありません/);
  assert.doesNotMatch(body, /重大な誤りはありません/);
});

test('escapeInline neutralises Markdown structure and mentions', () => {
  const escaped = escapeInline('<b>@user</b> [x](https://y) #1 `code`');
  assert.equal(escaped, '&lt;b&gt;@&#8203;user&lt;/b&gt; &#91;x&#93;(https://y) &#35;1 &#96;code&#96;');
});

test('capBody never exceeds the configured limit', () => {
  const body = 'a'.repeat(70_000);
  const capped = capBody(body);
  assert.equal(capped.length, BODY_LIMIT);
  assert.match(capped, /長すぎるため省略しました/);
});
