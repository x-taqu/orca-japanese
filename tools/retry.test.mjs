import test from 'node:test';
import assert from 'node:assert/strict';
import { buildArgs, mergeVerify, retryKeys } from './retry.mjs';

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
