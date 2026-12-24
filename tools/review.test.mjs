import test from 'node:test';
import assert from 'node:assert/strict';
import { MODELS, callGemini, callWithFallback, chunkEntries, keepEnglishKeys, missingChangedKeys, readCriticalPayload, retryAfterMs, retryDelayMs, validateFix } from './review.mjs';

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

test('a Gemini 503 is retried with doubling waits; 429 and auth errors are not', () => {
  // run 49306450663 attempt 1 の 503 (UNAVAILABLE) と同じ扱い。
  assert.equal(retryDelayMs({ status: 503, attempt: 0 }), 2_000);
  assert.equal(retryDelayMs({ status: 503, attempt: 1 }), 4_000);
  assert.equal(retryDelayMs({ status: 503, attempt: 2 }), 8_000);
  assert.equal(retryDelayMs({ status: 503, attempt: 3 }), null); // 4 回目で打ち切り
  assert.equal(retryDelayMs({ status: 500, attempt: 0 }), 2_000);
  // 枠切れ（429）と認証（401/403）は DeepL の 456 と同じく、やり直さずに止める。
  assert.equal(retryDelayMs({ status: 429, attempt: 0 }), null);
  assert.equal(retryDelayMs({ status: 401, attempt: 0 }), null);
  assert.equal(retryDelayMs({ status: 403, attempt: 0 }), null);
  // Retry-After があればその値に従う（上限 30 秒）。
  assert.equal(retryDelayMs({ status: 503, attempt: 0, retryAfter: '7' }), 7_000);
  assert.equal(retryDelayMs({ status: 503, attempt: 0, retryAfter: '999' }), 30_000);
});

test('callGemini retries the real 503 body and returns the next successful answer', async () => {
  const original = globalThis.fetch;
  const sleeps = [];
  let calls = 0;
  const body503 = JSON.stringify({
    error: {
      code: 503,
      message: 'This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.',
      status: 'UNAVAILABLE',
    },
  });
  globalThis.fetch = async () => {
    calls += 1;
    if (calls < 3) return new Response(body503, { status: 503, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"entries":[]}' }] } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const result = await callGemini({
      key: 'test-key', model: 'gemini-3.6-flash', prompt: 'p', schemaHint: 's',
      sleep: async (ms) => { sleeps.push(ms); },
    });
    assert.equal(result.text, '{"entries":[]}');
    assert.equal(calls, 3);
    assert.deepEqual(sleeps, [2_000, 4_000]);
  } finally {
    globalThis.fetch = original;
  }
});

test('callGemini stops at once when the quota is exhausted (429)', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  const sleeps = [];
  globalThis.fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED' } }),
      { status: 429, headers: { 'content-type': 'application/json' } });
  };
  try {
    await assert.rejects(() => callGemini({
      key: 'test-key', model: 'gemini-3.6-flash', prompt: 'p', schemaHint: 's',
      sleep: async (ms) => { sleeps.push(ms); },
    }), /Gemini HTTP 429/);
    assert.equal(calls, 1);
    assert.deepEqual(sleeps, []);
  } finally {
    globalThis.fetch = original;
  }
});

test('the default Gemini models start with gemini-helium and keep the fallback order', () => {
  assert.deepEqual(MODELS, ['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.6-flash']);
});

const fallbackCases = [
  {
    label: '404',
    fail: () => Promise.resolve(new Response(
      JSON.stringify({ error: { code: 404, status: 'NOT_FOUND' } }),
      { status: 404, headers: { 'content-type': 'application/json' } })),
    firstAttempts: 1,
    sleeps: [],
  },
  {
    label: '429',
    fail: () => Promise.resolve(new Response(
      JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED' } }),
      { status: 429, headers: { 'content-type': 'application/json' } })),
    firstAttempts: 1,
    sleeps: [],
  },
  {
    label: '503',
    fail: () => Promise.resolve(new Response(
      JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE' } }),
      { status: 503, headers: { 'content-type': 'application/json' } })),
    firstAttempts: 4,
    sleeps: [2_000, 4_000, 8_000],
  },
  {
    label: 'timeout',
    fail: () => Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError')),
    firstAttempts: 1,
    sleeps: [],
  },
];

for (const { label, fail, firstAttempts, sleeps } of fallbackCases) {
  test('callWithFallback moves to the next model after ' + label, async () => {
    const original = globalThis.fetch;
    const models = ['gemini-helium', 'gemini-4-hydrogen'];
    const calls = [];
    const waited = [];
    globalThis.fetch = async (url) => {
      calls.push(String(url));
      if (String(url).includes('/models/gemini-helium:')) return fail();
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"fixes":[]}' }] } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } });
    };
    try {
      const result = await callWithFallback({
        key: 'test-key', models, prompt: 'p', schemaHint: 's',
        sleep: async (ms) => { waited.push(ms); },
      });
      assert.equal(result.model, 'gemini-4-hydrogen');
      assert.equal(result.requestedModel, 'gemini-helium');
      assert.equal(result.fallback, true);
      assert.equal(result.text, '{"fixes":[]}');
      assert.equal(calls.filter((url) => url.includes('/models/gemini-helium:')).length, firstAttempts);
      assert.equal(calls[calls.length - 1].includes('/models/gemini-4-hydrogen:'), true);
      assert.deepEqual(waited, sleeps);
    } finally {
      globalThis.fetch = original;
    }
  });
}
