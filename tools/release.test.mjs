import test from 'node:test';
import assert from 'node:assert/strict';
import { checkResultsOk, mergeArgs, packTag, tagArgs, verifyOk } from './release.mjs';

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
