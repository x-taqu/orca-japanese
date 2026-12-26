import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile as execFileCallback, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { buildArgs, mergeVerify, retryKeys } from './retry.mjs';
import { prepareToolRoot, writeOrcaFixture } from './test-fixture.mjs';

const execFile = promisify(execFileCallback);

const original = {
  status: 'critical',
  checked: 332,
  critical: [
    { key: 'a', problem: 'wrong' },
    { key: 'b', problem: 'wrong' },
    { key: 'c', problem: 'wrong' },
  ],
  model: 'gemini-4-hydrogen',
  requestedModel: 'gemini-4-hydrogen',
  fallback: false,
};

test('the retry build uses the same PR base as the first build', () => {
  const args = buildArgs({ app: 'app', prBase: 'abc123', prBody: 'work/pr-body.md' });
  assert.ok(args.includes('--pr-base'));
  assert.equal(args[args.indexOf('--pr-base') + 1], 'abc123');
  assert.ok(args.includes('--pr-body'));
  assert.ok(args.includes('--report-info'));
  assert.equal(args[args.indexOf('--report-info') + 1], 'work/build-info-translated.json');
  assert.ok(args.includes('--no-translate'));
  assert.equal(buildArgs({ app: 'app', prBody: 'work/pr-body.md' }).includes('--pr-base'), false);
});

test('retryKeys keeps only critical keys that are in changed.json, up to the cap', () => {
  const first = retryKeys(original, ['a', 'c']);
  assert.deepEqual(first.keys, ['a', 'c']);
  assert.equal(first.total, 2);
  assert.equal(first.tooMany, false);
  const capped = retryKeys(original, ['a', 'b', 'c'], 2);
  assert.deepEqual(capped.keys, ['a', 'b']);
  assert.equal(capped.total, 3);
  assert.equal(capped.tooMany, true);
  assert.deepEqual(retryKeys({ critical: [{ key: 'x' }] }, []).keys, []);
});

test('a clear retry replaces the critical status but keeps the original count', () => {
  const merged = mergeVerify(original, {
    status: 'clear', checked: 3, model: 'gemini-4-hydrogen', fallback: false,
  }, { keys: ['a', 'b'], accepted: 2 });
  assert.equal(merged.status, 'clear');
  assert.deepEqual(merged.critical, []);
  assert.equal(merged.checked, 332);
  assert.equal(merged.retryChecked, 3);
  assert.equal(merged.retried.keys, 2);
  assert.equal(merged.retried.accepted, 2);
  assert.equal(merged.fallback, false);
  assert.equal(merged.firstModel, 'gemini-4-hydrogen');
});

test('a retry that stays critical keeps the new critical list and model', () => {
  const merged = mergeVerify(original, {
    status: 'critical', checked: 2, critical: [{ key: 'a', problem: 'still wrong' }],
    model: 'gemini-3.8-flash', requestedModel: 'gemini-4-hydrogen', fallback: true,
  }, { keys: ['a'], accepted: 1 });
  assert.equal(merged.status, 'critical');
  assert.deepEqual(merged.critical, [{ key: 'a', problem: 'still wrong' }]);
  assert.equal(merged.model, 'gemini-3.8-flash');
  assert.equal(merged.fallback, true);
  assert.equal(merged.retried.status, 'critical');
});

test('a noop retry verify gets an explicit reason', () => {
  const merged = mergeVerify(original, { status: 'noop', checked: 0 },
    { keys: ['a'], accepted: 0 });
  assert.equal(merged.status, 'critical');
  assert.equal(merged.reason, '再確認の対象が0件');
});

test('a failed retry verify is reported as failed', () => {
  const merged = mergeVerify(original, { status: 'failed', reason: 'api down' },
    { keys: ['a'], accepted: 1 });
  assert.equal(merged.status, 'failed');
  assert.equal(merged.reason, 'api down');
});

test('a retry rebuild keeps the English-left list matching check 4 with fake Gemini responses', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ja-pack-retry-flow-test-'));
  const prompts = [];
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      try {
        const parsed = JSON.parse(body);
        const prompt = parsed.contents?.[0]?.parts?.[0]?.text ?? '';
        let payload;
        if (prompt.includes('You are editing Japanese interface copy')) {
          prompts.push('fix');
          payload = { fixes: [{ key: 'k.fix', translation: 'ファイルを保存', reason: 'natural' }] };
        } else if (prompt.includes('You are reviewing Japanese interface translations')) {
          prompts.push('verify');
          payload = { critical: [] };
        } else {
          throw new Error('unexpected Gemini prompt');
        }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
        }));
      } catch (error) {
        response.writeHead(500, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: String(error.message || error) } }));
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  try {
    prepareToolRoot(root);
    const app = writeOrcaFixture(root, {
      en: { 'k.left': 'Open in bot', 'k.fix': 'Save file' },
      ja: { 'k.left': 'Open in bot' },
      mainEn: { 'k.left': 'Open in bot', 'k.fix': 'Save file' },
    });
    fs.mkdirSync(path.join(root, 'translations'), { recursive: true });
    fs.mkdirSync(path.join(root, 'locales'), { recursive: true });
    fs.mkdirSync(path.join(root, 'work'), { recursive: true });
    // Base state: k.left is also in the base pack, so a rebuild whose machine cache already
    // dropped it will not rediscover it as a new built-in key.
    fs.writeFileSync(path.join(root, 'locales', 'ja.json'), JSON.stringify({ k: { left: '古い訳' } }));
    fs.writeFileSync(path.join(root, 'translations', 'dictionary.ja.json'), '{}\n');
    fs.writeFileSync(path.join(root, 'translations', 'machine.ja.json'), JSON.stringify({
      'k.left': { source: 'Open in bot', translation: '開く' },
      'k.fix': { source: 'Save file', translation: '保存して' },
    }));
    fs.writeFileSync(path.join(root, 'translations', 'build-info.json'), JSON.stringify({
      orcaVersion: '1.4.300', enKeys: 2,
    }));
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', 'translations', 'locales'], { cwd: root });
    execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com',
      'commit', '-q', '-m', 'base'], { cwd: root });

    const env = {
      ...process.env,
      DEEPL_AUTH_KEY: '',
      GEMINI_API_KEY: 'test-key',
      GEMINI_API_BASE: `http://127.0.0.1:${port}`,
      GEMINI_MODELS: 'gemini-test',
    };
    await execFile(process.execPath, ['tools/build.mjs', '--orca-dir', app, '--out', '.',
      '--no-translate', '--pr-base', 'HEAD', '--pr-body', 'work/pr-body.md'], { cwd: root, env });
    const first = JSON.parse(fs.readFileSync(path.join(root, 'translations', 'build-info.json'), 'utf8'));
    assert.equal(first.builtinJapanese.englishLeft, 1);
    assert.deepEqual(first.builtinJapanese.englishLeftItems, [
      { key: 'k.left', english: 'Open in bot', value: 'Open in bot' },
    ]);
    fs.copyFileSync(path.join(root, 'translations', 'build-info.json'),
      path.join(root, 'work', 'build-info-translated.json'));
    fs.writeFileSync(path.join(root, 'work', 'changed.json'), JSON.stringify(['k.fix']));
    fs.writeFileSync(path.join(root, 'work', 'en.json'), JSON.stringify({
      'k.left': 'Open in bot', 'k.fix': 'Save file',
    }));
    fs.writeFileSync(path.join(root, 'work', 'verify-report.json'), JSON.stringify({
      mode: 'verify', status: 'critical', checked: 2, model: 'gemini-test',
      critical: [{ key: 'k.fix', problem: 'wrong meaning' }],
    }));
    fs.writeFileSync(path.join(root, 'work', 'fix-report.json'), JSON.stringify({
      accepted: [], rejected: [], requested: 0,
    }));

    await execFile(process.execPath, ['tools/retry.mjs', '--app', app,
      '--verify', 'work/verify-report.json', '--changed', 'work/changed.json',
      '--ja', 'locales/ja.json', '--en', 'work/en.json',
      '--machine', 'translations/machine.ja.json', '--dictionary', 'translations/dictionary.ja.json',
      '--pr-body', 'work/pr-body.md', '--pr-base', 'HEAD',
      '--fix', 'work/fix-report.json', '--out', 'work/verify-report.json'], { cwd: root, env });

    assert.deepEqual(prompts, ['fix', 'verify']);
    const merged = JSON.parse(fs.readFileSync(path.join(root, 'work', 'verify-report.json'), 'utf8'));
    assert.equal(merged.status, 'clear');
    const dictionary = JSON.parse(fs.readFileSync(path.join(root, 'translations', 'dictionary.ja.json'), 'utf8'));
    assert.equal(dictionary['k.fix'].translation, 'ファイルを保存');

    const body = fs.readFileSync(path.join(root, 'work', 'pr-body.md'), 'utf8');
    const heading = /## 英語のまま残っている言葉（(\d+)件）/.exec(body);
    assert.ok(heading, body.slice(0, 1000));
    assert.equal(Number(heading[1]), 1);
    assert.match(body, /\| k\.left \| Open in bot \| Open in bot \|/);
    assert.match(body, /\| 新規 \| Save file \| ファイルを保存 \|/);
    assert.match(body, /内蔵の日本語で足りるようになった分 1件/);

    const check = await execFile(process.execPath, ['tools/check.mjs', '--work', root,
      '--base', 'HEAD', '--only', '4', '--app', app,
      '--translated-info', 'work/build-info-translated.json', '--json'], { cwd: root, env });
    const results = JSON.parse(check.stdout);
    assert.equal(results[0].id, 4);
    assert.equal(results[0].ok, true, results[0].detail);
    const checkCount = Number(/英文が残る (\d+)/.exec(results[0].detail)?.[1]);
    assert.equal(checkCount, Number(heading[1]));
    assert.match(results[0].detail, /英文が残る 1/);
  } finally {
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
