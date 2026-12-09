import test from 'node:test';
import assert from 'node:assert/strict';
import { chunkEntries, keepEnglishKeys, missingChangedKeys, readCriticalPayload, retryAfterMs, validateFix } from './review.mjs';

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

test('dictionary keepEnglish keys are excluded from fix and verify', () => {
  const keys = keepEnglishKeys({
    'keywordTrust': { source: 'trust', translation: 'trust', keepEnglish: true },
    'normal': { source: 'Save', translation: '保存' },
  });
  assert.deepEqual([...keys], ['keywordTrust']);
  assert.equal(keepEnglishKeys(null).size, 0);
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

test('a verifier response outside the schema stops the run', () => {
  const keys = new Set(['ui.save']);
  assert.equal(readCriticalPayload({ issues: [] }, keys).ok, false);
  assert.equal(readCriticalPayload({}, keys).ok, false);
  assert.equal(readCriticalPayload({ critical: 'none' }, keys).ok, false);
  assert.equal(readCriticalPayload(null, keys).ok, false);
  assert.equal(readCriticalPayload({ critical: [{ key: 'ui.saev', problem: 'wrong' }] }, keys).ok, false);
  assert.deepEqual(readCriticalPayload({ critical: [] }, keys), { ok: true, critical: [] });
  assert.deepEqual(readCriticalPayload({ critical: [{ key: 'ui.save', problem: 'reversed' }] }, keys),
    { ok: true, critical: [{ key: 'ui.save', problem: 'reversed' }] });
});

test('changed keys absent from the final files are not silently skipped', () => {
  assert.deepEqual(missingChangedKeys(['a', 'b', 'c'], { a: 'あ', b: 'い' }, { a: 'A', c: 'C' }), ['b', 'c']);
  assert.deepEqual(missingChangedKeys([], {}, {}), []);
  assert.deepEqual(missingChangedKeys(null, {}, {}), []);
});

test('retry-after understands seconds, HTTP dates and a missing value', () => {
  assert.equal(retryAfterMs('7'), 7_000);
  assert.equal(retryAfterMs('999'), 30_000);
  const now = Date.parse('2026-12-10T00:00:00Z');
  assert.equal(retryAfterMs('Wed, 10 Dec 2026 00:00:17 GMT', now), 17_000);
  assert.equal(retryAfterMs('Wed, 10 Dec 2026 00:00:00 GMT', now), 0);
  assert.equal(retryAfterMs(null), 20_000);
  assert.equal(retryAfterMs('garbage'), 20_000);
});
