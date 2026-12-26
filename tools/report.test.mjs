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

const checksOk = '| # | チェック | 結果 | 内容 |\n|---|---|---|---|\n| 1 | 取得 | OK | ok |\n';
const checksStopped = '| # | チェック | 結果 | 内容 |\n|---|---|---|---|\n| 6 | gitleaks | 停止 | 1 findings |\n';
const checksGitleaks = '| # | チェック | 結果 | 内容 |\n|---|---|---|---|\n'
  + '| 1 | 取得 | OK | ok |\n| 6 | gitleaks | 停止 | 1 findings: github-pat |\n';
const checksOtherStop = '| # | チェック | 結果 | 内容 |\n|---|---|---|---|\n| 3 | 翻訳 | 停止 | 1 key missing |\n';

function runReport(dir, extra = [], mode = 'pr') {
  return execFileSync(process.execPath, [REPORT,
    '--version', '1.4.299', '--mode', mode,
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
    'pr-body.md': '## 概要\n\nPR_BODY_MARKER\n',
    'checks.md': checksOk,
    'fix.json': JSON.stringify({ status: 'no-fixes', accepted: [], rejected: [] }),
    'verify.json': JSON.stringify({ status: 'clear', checked: 3, model: 'm' }),
    'info.json': JSON.stringify({ orcaVersion: '1.4.299' }),
    'ja.json': '{}',
  });
  try {
    assert.equal(parseArgs(['--pr-body', 'x.md']).prBody, 'x.md');
    const output = runReport(dir);
    assert.match(output, /^# 日本語パック 1\.4\.299$/m);
    assert.match(output, /PR_BODY_MARKER/);
    assert.match(output, /## 概要/);
    assert.match(output, /## チェック/);
    assert.match(output, /## 訳の修正/);
    assert.match(output, /## 訳の確認/);
    assert.match(output, /## 次の手順/);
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
    assert.match(output, /長すぎるため省略/);
    // Checks still survive the truncation.
    assert.match(output, /## チェック/);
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
    assert.match(output, /訳の差分：非公開（gitleaks が停止）/);
    assert.match(output, /push・PR・マージ・タグは未実行/);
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
  assert.match(body, /訳の修正/);
  assert.match(body, /記録なし/);
  assert.doesNotMatch(body, /重大な誤りなし/);
});

test('the verifier model and fallback appear for critical results', () => {
  const dir = fixture({
    'pr-body.md': '',
    'checks.md': checksOk,
    'verify.json': JSON.stringify({
      status: 'critical', checked: 332, model: 'gemini-3.8-flash',
      requestedModel: 'gemini-4-hydrogen', fallback: true,
      critical: [{ key: 'wslMove.repair.confirmAction', problem: 'reversed', japanese: 'やり直す' }],
    }),
    'info.json': '{}',
    'ja.json': JSON.stringify({ wslMove: { repair: { confirmAction: '再試行' } } }),
  });
  try {
    const body = buildReport({
      mode: 'pr', version: '1.4.302',
      prBody: path.join(dir, 'pr-body.md'), checks: path.join(dir, 'checks.md'),
      verify: path.join(dir, 'verify.json'), info: path.join(dir, 'info.json'),
      ja: path.join(dir, 'ja.json'),
    });
    assert.match(body, /確かめ役：`gemini-3\.8-flash`（希望 `gemini-4-hydrogen` から代替）/);
    assert.match(body, /重大 1件/);
    // 何が重大だったか。鍵だけでなく、その時点の訳と理由まで出す。
    // 再確認で ja.json は作り直されているので、記録の japanese（確かめ役が見た値）を使う。
    assert.match(body, /`wslMove\.repair\.confirmAction`「やり直す」：reversed/);
    assert.doesNotMatch(body, /「再試行」/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the verifier translation in the Issue is escaped and has a length cap', () => {
  const dir = fixture({
    'pr-body.md': '',
    'checks.md': checksOk,
    'verify.json': JSON.stringify({
      status: 'critical',
      critical: [
        { key: 'ui.long', problem: 'long translation', japanese: 'あ'.repeat(400) },
        { key: 'ui.mention', problem: 'mention in the translation', japanese: '@team <b>開く</b>' },
      ],
    }),
    'info.json': '{}',
    'ja.json': '{}',
  });
  try {
    const body = buildReport({
      mode: 'pr', version: '1.4.302',
      prBody: path.join(dir, 'pr-body.md'), checks: path.join(dir, 'checks.md'),
      verify: path.join(dir, 'verify.json'), info: path.join(dir, 'info.json'),
      ja: path.join(dir, 'ja.json'),
    });
    // 長い訳は 300 字で切る（理由と同じ上限）。
    assert.match(body, /あ{300}/);
    assert.doesNotMatch(body, /あ{301}/);
    // 訳も Gemini の文と同じく無害化する。
    assert.doesNotMatch(body, /@team/);
    assert.doesNotMatch(body, /<b>/);
    assert.match(body, /@&#8203;team/);
    assert.match(body, /&lt;b&gt;開く&lt;\/b&gt;/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('escapeInline neutralises Markdown structure and mentions', () => {
  const escaped = escapeInline('<b>@user</b> [x](https://y) #1 `code`');
  assert.equal(escaped, '&lt;b&gt;@&#8203;user&lt;/b&gt; &#91;x&#93;&#40;https:/&#8203;/y&#41; &#35;&#8203;1 &#96;code&#96;');
});

test('a gitleaks failure hides the diff and the LLM fix text in every mode', () => {
  for (const mode of ['shadow', 'pr', 'auto']) {
    const dir = fixture({
      'pr-body.md': 'SECRET_DIFF_MARKER',
      'checks.md': checksGitleaks,
      'fix.json': JSON.stringify({
        status: 'fixed', requested: 1, model: 'm',
        accepted: [{ key: 'ui.save', before: 'BEFORE_MARKER', after: 'AFTER_MARKER', reason: 'r' }],
      }),
      'verify.json': JSON.stringify({ status: 'clear', checked: 1, model: 'm' }),
      'info.json': '{}',
      'ja.json': '{}',
    });
    try {
      const output = runReport(dir, [], mode);
      assert.doesNotMatch(output, /SECRET_DIFF_MARKER/, mode + ' leaked the diff');
      assert.doesNotMatch(output, /BEFORE_MARKER|AFTER_MARKER/, mode + ' leaked the fix text');
      assert.match(output, /gitleaks が停止/);
      assert.match(output, /修正内容：非公開/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('other stopped checks keep the shadow diff so the owner can review it', () => {
  const dir = fixture({
    'pr-body.md': 'SHADOW_DIFF_MARKER',
    'checks.md': checksOtherStop,
    'fix.json': '{}',
    'verify.json': '{}',
    'info.json': '{}',
    'ja.json': '{}',
  });
  try {
    const output = runReport(dir, [], 'shadow');
    assert.match(output, /SHADOW_DIFF_MARKER/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a stopped run shows the failed step and the error line in the Issue', () => {
  const dir = fixture({
    'pr-body.md': '',
    'checks.md': '| # | チェック | 結果 | 内容 |\n|---|---|---|---|\n| - | 実行 | 停止 | job が完了していません。 |\n',
    'fix.json': '{}',
    'verify.json': '{}',
    'info.json': '{}',
    'ja.json': '{}',
    'stop.json': JSON.stringify({
      runUrl: 'https://github.com/x-taqu/orca-japanese/actions/runs/49261839141',
      failures: [{ job: '作成', steps: ['作成'] }],
      error: { job: '作成', step: '作成', line: 'Build failed: Cannot locate the Orca Japanese translation catalog' },
    }),
  });
  try {
    const output = runReport(dir, ['--stop', path.join(dir, 'stop.json')]);
    assert.match(output, /## 停止した理由/);
    assert.match(output, /- 失敗した step：作成（job 作成）/);
    assert.match(output, /- エラー：`Build failed: Cannot locate the Orca Japanese translation catalog`/);
    assert.match(output, /- 実行：https:\/\/github\.com\/x-taqu\/orca-japanese\/actions\/runs\/49261839141/);
    // チェック表のすぐ後ろに置く（ログを開かなくても原因が分かる）。
    assert.ok(output.indexOf('## 停止した理由') > output.indexOf('## チェック'));
    assert.ok(output.indexOf('## 停止した理由') < output.indexOf('## 訳の修正'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the copied error line stays one line and cannot turn into Markdown', () => {
  const line = '@octocat [x](https://evil.example) `code` 1 ` 2 ' + 'y'.repeat(400);
  const dir = fixture({
    'pr-body.md': '',
    'checks.md': checksOk,
    'fix.json': '{}',
    'verify.json': '{}',
    'info.json': '{}',
    'ja.json': '{}',
    'stop.json': JSON.stringify({
      runUrl: 'javascript:alert(1)',
      failures: [{ job: '作成', steps: ['作成', '差分'] }],
      error: { job: '作成', step: '作成', line: line + '\nsecond line' },
    }),
  });
  try {
    const output = runReport(dir, ['--stop', path.join(dir, 'stop.json')]);
    // 1行だけをコードとして載せる。改行・バッククォートは持ち込まない。
    const match = /- エラー：`([^`]*)`/.exec(output);
    assert.ok(match, 'error section missing');
    assert.ok(!match[1].includes('\n'));
    assert.ok(!match[1].includes('`code`'));
    assert.ok(match[1].length <= 200, 'line is ' + match[1].length);
    assert.match(match[1], /^@octocat/);
    assert.match(output, /- 失敗した step：作成（job 作成）、差分（job 作成）/);
    // URL の形でないものは Markdown として無害化する。
    assert.doesNotMatch(output, /\]\(javascript:/);
    assert.match(output, /javascript:alert&#40;1&#41;/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('several stopped checks are listed one per line', () => {
  const dir = fixture({
    'pr-body.md': '',
    'checks.md': checksStopped,
    'fix.json': '{}',
    'verify.json': '{}',
    'info.json': '{}',
    'ja.json': '{}',
    'stop.json': JSON.stringify({
      runUrl: 'https://github.com/x-taqu/orca-japanese/actions/runs/49301697256',
      failures: [{ job: '確かめ', steps: ['機械チェック'] }],
      error: {
        job: '確かめ',
        step: '機械チェック',
        line: '| 3 | 翻訳 | 停止 | 1 invalid translations (e.g. components.native-chat.sideChat.argumentHint) |',
        lines: [
          '| 3 | 翻訳 | 停止 | 1 invalid translations (e.g. components.native-chat.sideChat.argumentHint) |',
          '| 4 | 変化量 | 停止 | 内蔵の訳が英語のまま 3件 |',
        ],
      },
    }),
  });
  try {
    const output = runReport(dir, ['--stop', path.join(dir, 'stop.json')], 'pr');
    assert.match(output, /## 停止した理由/);
    assert.match(output, /- エラー：\n {2}- `\| 3 \| 翻訳 \| 停止 \| 1 invalid translations/);
    assert.match(output, /\n {2}- `\| 4 \| 変化量 \| 停止 \| 内蔵の訳が英語のまま 3件 \|`/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a run without a stop reason keeps the Issue free of that section', () => {
  const dir = fixture({
    'pr-body.md': '',
    'checks.md': checksOk,
    'fix.json': '{}',
    'verify.json': '{}',
    'info.json': '{}',
    'ja.json': '{}',
  });
  try {
    assert.doesNotMatch(runReport(dir), /停止した理由/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('capBody never exceeds the configured limit', () => {
  const body = 'a'.repeat(70_000);
  const capped = capBody(body);
  assert.equal(capped.length, BODY_LIMIT);
  assert.match(capped, /長すぎるため省略/);
});
