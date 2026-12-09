import test from 'node:test';
import assert from 'node:assert/strict';
import { chunkEntries, validateFix } from './review.mjs';

const base = {
  source: '<b>Save</b>',
  current: '<b>保存</b>',
  allowed: new Set(['key']),
  accepted: new Map(),
  rules: null,
};

test('chunkEntries covers every verifier batch without dropping entries', () => {
  assert.deepEqual(chunkEntries([]), []);
  assert.deepEqual(chunkEntries([1, 2], 300), [[1, 2]]);
  assert.deepEqual(chunkEntries([1, 2, 3], 2), [[1, 2], [3]]);
  const entries = Array.from({ length: 601 }, (_, index) => index);
  const chunks = chunkEntries(entries);
  assert.equal(chunks.length, 3);
  assert.equal(chunks.reduce((sum, chunk) => sum + chunk.length, 0), 601);
});

test('validateFix accepts a normal translation', () => {
  assert.equal(validateFix({ ...base, key: 'key', translation: '<b>保存する</b>' }), null);
});

test('validateFix rejects broken tag structure', () => {
  assert.match(validateFix({ ...base, key: 'key', translation: '</b>保存<b>' }), /placeholders or tags/);
  assert.match(validateFix({ ...base, key: 'key', translation: '<b>保存</i>' }), /placeholders or tags/);
});

test('validateFix rejects unknown, duplicate, empty and overlong proposals', () => {
  assert.match(validateFix({ ...base, key: 'other', translation: '<b>保存</b>' }), /not part of this DeepL batch/);
  assert.match(validateFix({ ...base, key: 'key', accepted: new Map([['key', {}]]), translation: '<b>保存</b>' }),
    /duplicate/);
  assert.match(validateFix({ ...base, key: 'key', translation: '  ' }), /empty/);
  assert.match(validateFix({ ...base, key: 'key', translation: '<b>' + '長'.repeat(100) + '</b>' }), /length ratio/);
});
