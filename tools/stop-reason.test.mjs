import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MAX_LINE, buildStopReason, findFailures, parseArgs, pickErrorLine, pickErrorLines, scrubSecrets,
  stripTimestamp, truncateLine,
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

// 実 run 49301697256（1.4.310 / pr モード）の「機械チェック」step のログから、
// 時刻と ANSI 色を落とした抜粋。①〜⑦ の表を出したあとに ##[error] が来る。
const machineCheckLog = [
  '##[group]Run git fetch --no-tags origin main',
  'git fetch --no-tags origin main',
  'node tools/check.mjs --base "$BASE" --only 1,2,3,4,5,6,7 --app app \\',
  '  --record work/fetch-record.json --translated-info work/build-info-translated.json \\',
  '  --review work/fix-report.json --expect-main "$BASE" --report work/checks.md',
  'shell: /usr/bin/bash -e {0}',
  'env:',
  '  GITHUB_TOKEN: ***',
  '  BASE: d7406532765a0365819a979f002bf39987a8e725',
  '##[endgroup]',
  'From https://github.com/x-taqu/orca-japanese',
  ' * branch            main       -> FETCH_HEAD',
  ' * [new branch]      main       -> origin/main',
  '| # | チェック | 結果 | 内容 |',
  '|---|---|---|---|',
  '| 1 | 取得 | OK | version 1.4.310, sha512 aSC7d7M7uecM… |',
  '| 2 | 対象ファイル | OK | 6 files |',
  '| 3 | 翻訳 | 停止 | 1 invalid translations (e.g. components.native-chat.sideChat.argumentHint) |',
  '| 4 | 変化量 | 停止 | 内蔵の訳が英語のまま 3件（例: auto.components.settings.AppearancePane.leftSidebarAppearance.tintOpacityRange, worktreeJumpPalette.taskUrl.githubPr, worktreeJumpPalette.taskUrl.gitlabMr）; removed 3/808 (limit 100 件 for 2 versions); 内蔵で足りる 374・保護 0・英語に無い 3; 内蔵の値が日本語でない 4/374（上限 100、英文が残る 3）; residual 0/3 |',
  '| 5 | サイズ | OK | 2,107,930 bytes (limit 2,600,000) |',
  '| 6 | gitleaks | OK | 0 findings |',
  '| 7 | 掲載 | OK | ok |',
  '##[error]Process completed with exit code 1.',
].join('\n');

test('the machine check rows that stopped are chosen, not the last OK row (run 49301697256)', () => {
  const lines = pickErrorLines(machineCheckLog, { blockIndex: 0 });
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^\| 3 \| 翻訳 \| 停止 \| 1 invalid translations/);
  assert.match(lines[1], /^\| 4 \| 変化量 \| 停止 \| 内蔵の訳が英語のまま 3件/);
  assert.ok(!lines.some((line) => line.includes('| 7 | 掲載 | OK |')));
  // 1行だけ使う呼び側（と従来の Issue 本文）でも ③ の行を返す。
  assert.match(pickErrorLine(machineCheckLog, { blockIndex: 0 }), /^\| 3 \| 翻訳 \| 停止 \|/);
});

// 実 run 49306450663 attempt 1 の「最終チェック」step のログから、時刻と色を落とした抜粋。
// この step は表を出さない（--json をファイルに書く）ので、##[error] の直前は git fetch の行。
const finalCheckLog = [
  '##[group]Run git fetch --no-tags origin main',
  'git fetch --no-tags origin main',
  'node tools/check.mjs --base "$BASE" --app app --record work/fetch-record.json \\',
  '  --translated-info work/build-info-translated.json \\',
  '  --review work/fix-report.json --verify work/verify-report.json \\',
  '  --expect-main "$BASE" --report work/checks.md --json > work/checks.json',
  'shell: /usr/bin/bash -e {0}',
  'env:',
  '  GITHUB_TOKEN: ***',
  '  BASE: 022e7621bbad62e9a6c952033e4a68b3d33530fe',
  '##[endgroup]',
  'From https://github.com/x-taqu/orca-japanese',
  ' * branch            main       -> FETCH_HEAD',
  '##[error]Process completed with exit code 1.',
].join('\n');

// 同じ run の checks.md（最終チェックが書いた 8 行）。⑧ が停止している。
const attempt1Checks = [
  '| # | チェック | 結果 | 内容 |',
  '|---|---|---|---|',
  '| 1 | 取得 | OK | version 1.4.310, sha512 aSC7d7M7uecM… |',
  '| 2 | 対象ファイル | OK | 6 files |',
  '| 3 | 翻訳 | OK | 25501/25501 keys |',
  '| 4 | 変化量 | OK | removed 3/808 (limit 100 件 for 2 versions); 内蔵で足りる 371・保護 0・英語に無い 3; 内蔵の値が日本語でない 1/371（上限 100、英文が残る 0）; residual 0/3 |',
  '| 5 | サイズ | OK | 2,107,943 bytes (limit 2,600,000) |',
  '| 6 | gitleaks | OK | 0 findings |',
  '| 7 | 掲載 | OK | ok |',
  '| 8 | AI 確認 | 停止 | failed: batch 1/1: Gemini HTTP 503 (gemini-3.6-flash): { "error": { "code": 503, "message": "This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.", "status": "UNAVAILABLE" } } ; model gemini-3.8-flash |',
].join('\n');

test('the ⑧ row in checks.md is the reason when the failed step printed no table (run 49306450663 attempt 1)', () => {
  const lines = pickErrorLines(finalCheckLog, { blockIndex: 0, checks: attempt1Checks });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^\| 8 \| AI 確認 \| 停止 \| failed: batch 1\/1: Gemini HTTP 503 \(gemini-3\.6-flash\)/);
  // checks.md が無ければ、従来どおり ##[error] の直前（git fetch の行）しか取れない。
  assert.match(pickErrorLine(finalCheckLog, { blockIndex: 0 }), /\* branch\s+main\s+-> FETCH_HEAD/);
});

test('a stop row in another step of the same job is picked, OK rows are not', () => {
  const step = (command, output) => [
    '##[group]Run ' + command, command, 'shell: bash -e {0}', '##[endgroup]', ...output,
  ].join('\n');
  const log = [
    step('node tools/check.mjs --base main --only 1,2,3,4,5,6,7', [
      '| # | チェック | 結果 | 内容 |',
      '| 1 | 取得 | OK | ok |',
      '| 3 | 翻訳 | 停止 | 1 invalid translations |',
      '| 7 | 掲載 | OK | ok |',
    ]),
    // 表を出さない step（git fetch だけ）が失敗した。理由は前の step の表にある。
    step('git fetch --no-tags origin main', [
      'From https://github.com/x-taqu/orca-japanese',
      ' * branch            main       -> FETCH_HEAD',
      '##[error]Process completed with exit code 1.',
    ]),
  ].join('\n');
  assert.deepEqual(pickErrorLines(log, { blockIndex: 1 }), ['| 3 | 翻訳 | 停止 | 1 invalid translations |']);
  assert.ok(!pickErrorLines(log, { blockIndex: 1 }).some((line) => line.includes('| OK |')));
});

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

test('key shapes are redacted even when the variable name is not in the log', () => {
  // この step の env にあるのは GITHUB_TOKEN だけなので、DeepL/Gemini の鍵は形で捕まえる。
  const fakeDeepLKey = ['12345678', 'abcd', 'ef01', '2345', '6789abcdef01'].join('-') + ':fx';
  const bareGemini = 'AIza' + 'SyDUMMY0123456789abcdefg';
  const cases = [
    ['DeepL refused the key ' + fakeDeepLKey + ' (401)', 'DeepL refused the key *** (401)'],
    ['curl -H "Authorization: DeepL-Auth-Key ' + fakeDeepLKey + '" failed',
      'curl -H "Authorization: DeepL-Auth-Key ***" failed'],
    ['gemini said no: ' + bareGemini, 'gemini said no: ***'],
    ['Authorization: Basic dXNlcjpwYXNzd29yZA==', 'Authorization: Basic ***'],
    ['Proxy-Authorization: Basic dXNlcjpwYXNz', 'Proxy-Authorization: Basic ***'],
  ];
  for (const [input, expected] of cases) assert.equal(scrubSecrets(input), expected);
  // UUID 形だけでも伏せる（迷う形は伏せる側に倒す）。
  assert.equal(scrubSecrets('worker 08ba4794-52d9-448f-8a16-edc393f95085 died'), 'worker *** died');
});

test('an error line is taken from the failed step only, not from a later always step', () => {
  const step = (command, output) => [
    '##[group]Run ' + command,
    command,
    'shell: bash -e {0}',
    '##[endgroup]',
    ...output,
  ].join('\n');
  const log = [
    step('node tools/build.mjs --orca-dir app', [
      'Build failed: Cannot locate the Orca Japanese translation catalog',
      '##[error]Process completed with exit code 1.',
    ]),
    // continue-on-error / if: always() の後続 step。ここに目立つエラーを置いても拾わない。
    step('cat work/report.md', [
      'Error: much later step failed loudly',
      '##[error]Process completed with exit code 1.',
    ]),
  ].join('\n');
  assert.equal(pickErrorLine(log, { blockIndex: 0 }),
    'Build failed: Cannot locate the Orca Japanese translation catalog');
  // 位置が分からないときも、最初に失敗した step の範囲から選ぶ。
  assert.equal(pickErrorLine(log),
    'Build failed: Cannot locate the Orca Japanese translation catalog');
});

test('the block index follows the jobs API steps, skipping synthesized steps', () => {
  const step = (command, output) => [
    '##[group]Run ' + command,
    command,
    'shell: bash -e {0}',
    '##[endgroup]',
    ...output,
  ].join('\n');
  const log = [
    step('mkdir -p work', []),
    step('node tools/build.mjs --orca-dir app', [
      'Build failed: Cannot locate the Orca Japanese translation catalog',
      '##[error]Process completed with exit code 1.',
    ]),
    step('cat work/report.md', ['Error: later step', '##[error]Process completed with exit code 1.']),
  ].join('\n');
  const stop = buildStopReason({
    jobs: [{
      id: 9, name: '作成', conclusion: 'failure', started_at: '2026-12-14T10:09:00Z',
      steps: [
        { name: 'Set up job', conclusion: 'success' },
        { name: '控え', conclusion: 'success' },
        { name: '作成', conclusion: 'failure' },
        { name: '記録', conclusion: 'skipped' },
        { name: '共有', conclusion: 'skipped' },
        { name: 'Post Run actions/checkout@x', conclusion: 'success' },
        { name: 'Complete job', conclusion: 'success' },
      ],
    }],
    log,
    runUrl: 'https://example.test/run',
  });
  // 控え（1番目の範囲）ではなく、作成（2番目の範囲）の行を選ぶ。
  assert.equal(stop.error.step, '作成');
  assert.equal(stop.error.line, 'Build failed: Cannot locate the Orca Japanese translation catalog');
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

test('the offline CLI takes the stop row from --checks when the log has no table', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ja-pack-stop-checks-'));
  try {
    const jobsFile = path.join(dir, 'jobs.json');
    const logFile = path.join(dir, 'log.txt');
    const checksFile = path.join(dir, 'checks.md');
    const outFile = path.join(dir, 'stop.json');
    fs.writeFileSync(jobsFile, JSON.stringify(jobsFixture([
      { id: 12, name: '確かめ', conclusion: 'failure', started_at: '2026-12-14T14:20:00Z', steps: [
        { name: 'Set up job', conclusion: 'success' },
        { name: '最終チェック', conclusion: 'failure' },
      ] },
    ])));
    fs.writeFileSync(logFile, finalCheckLog);
    fs.writeFileSync(checksFile, attempt1Checks + '\n');
    execFileSync(process.execPath, [TOOL, '--jobs', jobsFile, '--log', logFile, '--checks', checksFile,
      '--run-url', 'https://github.com/x-taqu/orca-japanese/actions/runs/49306450663', '--out', outFile],
    { encoding: 'utf8' });
    const stop = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    assert.equal(stop.error.step, '最終チェック');
    assert.match(stop.error.lines[0], /^\| 8 \| AI 確認 \| 停止 \|/);
    assert.ok(!stop.error.lines.some((line) => line.includes('FETCH_HEAD')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('parseArgs reads the flags the workflow uses', () => {
  const args = parseArgs(['--run', '123', '--repo', 'x-taqu/orca-japanese', '--out', 'work/stop-reason.json']);
  assert.deepEqual(args, { run: '123', repo: 'x-taqu/orca-japanese', out: 'work/stop-reason.json' });
});
