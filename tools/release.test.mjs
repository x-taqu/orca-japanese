import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { authEnv, checkResultsOk, mergeArgs, packTag, redactSecrets, secretValues, tagArgs, verifyOk } from './release.mjs';
import { maskCommands } from './git-auth.mjs';

const checks = (ids = [1, 2, 3, 4, 5, 6, 7], ok = true) => ids.map((id) => ({ id, ok, title: String(id) }));

test('requires checks 1 through 7 to be present and OK', () => {
  assert.equal(checkResultsOk(checks()).ok, true);
  assert.match(checkResultsOk(checks([1, 2, 3, 4, 5, 6])).reason, /missing checks: 7/);
  assert.match(checkResultsOk(checks([1, 2, 3, 4, 5, 6, 7]).map((item) =>
    item.id === 4 ? { ...item, ok: false } : item)).reason, /failed checks: 4/);
  assert.equal(checkResultsOk(null).ok, false);
});

test('requires a clear or noop verifier and no critical items', () => {
  assert.equal(verifyOk({ status: 'clear', critical: [] }).ok, true);
  assert.equal(verifyOk({ status: 'noop', critical: [] }).ok, true);
  assert.equal(verifyOk({ status: 'critical', critical: [{ key: 'x' }] }).ok, false);
  assert.equal(verifyOk({ status: 'failed', reason: 'api down' }).ok, false);
  assert.equal(verifyOk({ status: 'clear', critical: [], fallback: true, requestedModel: 'm1', model: 'm2' }).ok, true);
  assert.equal(verifyOk(null).ok, false);
});

test('builds the tag, merge and git tag arguments', () => {
  assert.equal(packTag('0.2.8'), 'v0.2.8');
  assert.deepEqual(mergeArgs(12, 'x-taqu/orca-japanese'),
    ['pr', 'merge', '12', '--repo', 'x-taqu/orca-japanese', '--squash', '--delete-branch']);
  assert.deepEqual(mergeArgs(12, 'x-taqu/orca-japanese', 'abc123'),
    ['pr', 'merge', '12', '--repo', 'x-taqu/orca-japanese', '--squash', '--delete-branch',
      '--match-head-commit', 'abc123']);
  const args = tagArgs('v0.2.8', 'Orca 1.4.299', 'abc123');
  assert.deepEqual(args.slice(0, 3), ['-c', 'user.name=x-taqu', '-c']);
  assert.ok(args.includes('user.email=x-taqu@users.noreply.github.com'));
  assert.deepEqual(args.slice(-6), ['tag', '-a', 'v0.2.8', '-m', 'Orca 1.4.299', 'abc123']);
  assert.equal(args.at(-1), 'abc123');
});

// Built at runtime so this test file itself is not a gitleaks finding.
const token = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_');
const base64 = Buffer.from('x-access-token:' + token).toString('base64');

test('tag push credentials are passed through env, never on the command line', () => {
  const env = authEnv(token);
  assert.equal(env.GIT_CONFIG_COUNT, '1');
  assert.equal(env.GIT_CONFIG_KEY_0, 'http.https://github.com/.extraheader');
  assert.equal(env.GIT_CONFIG_VALUE_0, 'AUTHORIZATION: basic ' + base64);
  const source = fs.readFileSync(fileURLToPath(new URL('./release.mjs', import.meta.url)), 'utf8');
  // execFileSync embeds argv in error.message; the old 'http.extraheader=' argument is gone.
  assert.doesNotMatch(source, /'http\.extraheader='/);
  assert.doesNotMatch(source, /git\(\['-c', 'http\.extraheader/);
});

test('masking covers the raw token and its Base64 form', () => {
  const values = secretValues(token);
  assert.ok(values.includes(token));
  assert.ok(values.includes(base64));
  assert.ok(values.some((value) => value.startsWith('AUTHORIZATION: basic ')));
});

test('::add-mask:: is only printed inside GitHub Actions', () => {
  const previous = process.env.GITHUB_ACTIONS;
  try {
    delete process.env.GITHUB_ACTIONS;
    assert.deepEqual(maskCommands(token), []);
    process.env.GITHUB_ACTIONS = 'true';
    const lines = maskCommands(token);
    assert.equal(lines.length, 3);
    for (const line of lines) assert.match(line, /^::add-mask::/);
  } finally {
    if (previous === undefined) delete process.env.GITHUB_ACTIONS;
    else process.env.GITHUB_ACTIONS = previous;
  }
});

test('a failing push message cannot leak the token or its Base64 form', () => {
  const message = 'Command failed: git push origin refs/tags/v0.2.8\n'
    + 'fatal: unable to access https://x-access-token:' + token + '@github.com/x-taqu/orca-japanese/\n'
    + 'AUTHORIZATION: basic ' + base64 + '\n'
    + 'http.extraheader=AUTHORIZATION: basic ' + base64;
  const redacted = redactSecrets(message, secretValues(token));
  assert.ok(!redacted.includes(token));
  assert.ok(!redacted.includes(base64));
  assert.match(redacted, /\[REDACTED\]/);
});

test('generic credential shapes are redacted even without the known token', () => {
  const message = ['x-access-token:', 'abcdef'].join('') + '\n'
    + ['https://user', 'pass@example.com/repo'].join(':');
  const redacted = redactSecrets(message);
  assert.doesNotMatch(redacted, /abcdef/);
  assert.doesNotMatch(redacted, /user:pass/);
});

