import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MAX_LINE, buildStopReason, findFailures, parseArgs, pickErrorLine, scrubSecrets, stripTimestamp,
  truncateLine,
} from './stop-reason.mjs';

const TOOL = fileURLToPath(new URL('./stop-reason.mjs', import.meta.url));

// 1.4.310 の停止（run 49261839141）のログと同じ形。時刻のあとに、失敗した行と ##[error] が来る。
const realLog = [
  '2026-12-14T10:09:57.7062195Z   BASE: 0797297b1e7378bb9a43650a229150677f92dddb',
  '2026-12-14T10:09:57.7062496Z ##[endgroup]',
  '2026-12-14T10:09:57.9850053Z Build failed: Cannot locate the Orca Japanese translation catalog',
  '2026-12-14T10:09:58.0004855Z ##[error]Process completed with exit code 1.',
  '2026-12-14T10:09:58.0208205Z Post job cleanup.',
].join('\n');

const jobsFixture = (jobs) => ({ jobs });

test('the failed line before ##[error] becomes the reason', () => {
  assert.equal(stripTimestamp('2026-12-14T10:09:57.9850053Z Build failed: x'),
    'Build failed: x');
  assert.equal(pickErrorLine(realLog),
    'Build failed: Cannot locate the Orca Japanese translation catalog');
});

test('an annotated ##[error] line keeps only its text', () => {
  const log = '2026-12-14T10:09:57Z ##[error]Check failed: 8 critical translations\n';
  assert.equal(pickErrorLine(log), 'Check failed: 8 critical translations');
});

// 偽の鍵はファイル上で1つの文字列にしない（gitleaks の generic-api-key を踏まないため）。
const FAKE_DEEPL = 'abcdef' + '0123456789:fx';
const FAKE_GEMINI = 'AIza' + 'SyDUMMY0123456789';
const FAKE_GITHUB = 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123';

test('secrets are redacted before the line is shortened', () => {
  const cases = [
    ['DEEPL_AUTH_KEY=' + FAKE_DEEPL + ' failed', 'DEEPL_AUTH_KEY=*** failed'],
    ['Authorization: Bearer abcdefghijklmnop', 'Authorization: Bearer ***'],
    ['curl https://user:supersecret@example.com/x failed', 'curl https://***@example.com/x failed'],
    ['token ' + FAKE_GITHUB + ' was rejected', 'token *** was rejected'],
    ['GEMINI_API_KEY: ' + FAKE_GEMINI + ' rejected', 'GEMINI_API_KEY=*** rejected'],
  ];
  for (const [input, expected] of cases) assert.equal(scrubSecrets(input), expected);
  // 普通のエラー文は変えない。
  assert.equal(scrubSecrets('Build failed: Cannot locate the Orca Japanese translation catalog'),
    'Build failed: Cannot locate the Orca Japanese translation catalog');
});

test('a long line is cut, including a secret that sits past the limit', () => {
  const long = 'x'.repeat(500) + ' DEEPL_AUTH_KEY=' + FAKE_DEEPL;
  const line = truncateLine(scrubSecrets(long));
  assert.equal(line.length, MAX_LINE);
  assert.ok(line.endsWith('…'));
  assert.doesNotMatch(line, /DEEPL_AUTH_KEY/);
});

test('the line before ##[error] skips the env dump but keeps an ERROR line', () => {
  const log = [
    '2026-12-14T10:00:00Z   BASE: 0797297b1e7378bb9a43650a229150677f92dddb',
    '2026-12-14T10:00:00Z   DEEPL_AUTH_KEY: ***',
    '2026-12-14T10:00:01Z ERROR: catalog missing',
    '2026-12-14T10:00:02Z ##[error]Process completed with exit code 1.',
  ].join('\n');
  assert.equal(pickErrorLine(log), 'ERROR: catalog missing');
});

test('failed jobs and their steps are taken in run order', () => {
  const failures = findFailures([
    { id: 3, name: '報告', conclusion: 'success', started_at: '2026-12-14T10:10:00Z', steps: [] },
    { id: 2, name: '確かめ', conclusion: 'failure', started_at: '2026-12-14T10:11:00Z', steps: [
      { name: 'Set up job', conclusion: 'success' },
      { name: '最終チェック', conclusion: 'failure' },
      { name: '停止理由', conclusion: 'skipped' },
    ] },
    { id: 1, name: '作成', conclusion: 'failure', started_at: '2026-12-14T10:09:00Z', steps: [
      { name: '控え', conclusion: 'success' },
      { name: '作成', conclusion: 'failure' },
    ] },
    { id: 4, name: '公開', conclusion: 'skipped' },
  ]);
  assert.deepEqual(failures.map((entry) => entry.job), ['作成', '確かめ']);
  assert.deepEqual(failures[0].steps, ['作成']);
  assert.equal(failures[0].firstStep, '作成');
  // 3 job までに絞る。
  const many = findFailures(Array.from({ length: 5 }, (_, index) => ({
    id: index, name: 'job' + index, conclusion: 'failure', started_at: '2026-12-14T10:0' + index + ':00Z',
  })));
  assert.equal(many.length, 3);
});

test('a run without a failed job produces no stop reason', () => {
  assert.equal(buildStopReason({ jobs: [
    { id: 1, name: '作成', conclusion: 'success', steps: [{ name: '作成', conclusion: 'success' }] },
    { id: 2, name: '公開', conclusion: 'skipped', steps: [] },
  ], log: realLog, runUrl: 'https://example.test/run' }), null);
});

test('the offline CLI writes the step, the error line and the run URL', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ja-pack-stop-test-'));
  try {
    const jobsFile = path.join(dir, 'jobs.json');
    const logFile = path.join(dir, 'log.txt');
    const outFile = path.join(dir, 'stop.json');
    fs.writeFileSync(jobsFile, JSON.stringify(jobsFixture([
      { id: 11, name: '作成', conclusion: 'failure', started_at: '2026-12-14T10:09:00Z', steps: [
        { name: '控え', conclusion: 'success' },
        { name: '作成', conclusion: 'failure' },
      ] },
    ])));
    fs.writeFileSync(logFile, realLog.replace('Build failed:', 'DEEPL_AUTH_KEY=' + FAKE_DEEPL + ' Build failed:'));
    const output = execFileSync(process.execPath, [TOOL, '--jobs', jobsFile, '--log', logFile,
      '--run-url', 'https://github.com/x-taqu/orca-japanese/actions/runs/49261839141', '--out', outFile],
    { encoding: 'utf8' });
    const stop = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    assert.deepEqual(stop.failures, [{ job: '作成', steps: ['作成'] }]);
    assert.equal(stop.error.step, '作成');
    assert.match(stop.error.line, /^DEEPL_AUTH_KEY=\*\*\* Build failed: Cannot locate/);
    assert.doesNotMatch(fs.readFileSync(outFile, 'utf8'), /abcdef0123456789/);
    assert.equal(stop.runUrl, 'https://github.com/x-taqu/orca-japanese/actions/runs/49261839141');
    assert.match(output, /stop-reason: 作成 \/ 作成/);

    // 失敗が無い run では何も書かない（Issue に空の節を出さない）。
    fs.writeFileSync(jobsFile, JSON.stringify(jobsFixture([
      { id: 11, name: '作成', conclusion: 'success', steps: [{ name: '作成', conclusion: 'success' }] },
    ])));
    execFileSync(process.execPath, [TOOL, '--jobs', jobsFile, '--log', logFile, '--out', outFile], { encoding: 'utf8' });
    assert.equal(fs.existsSync(outFile), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('parseArgs reads the flags the workflow uses', () => {
  const args = parseArgs(['--run', '123', '--repo', 'x-taqu/orca-japanese', '--out', 'work/stop-reason.json']);
  assert.deepEqual(args, { run: '123', repo: 'x-taqu/orca-japanese', out: 'work/stop-reason.json' });
});
