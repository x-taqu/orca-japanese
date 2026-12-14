import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyListing, expectedRef, mirrorRefs, refMatchesVersion, sameBlob, waitForListing } from './listing.mjs';

const entry = (state, ref = null, notes = []) => ({ state, ref, notes });
const status = (value) => ({ repos: { 'x-taqu/orca-japanese': value } });

test('expectedRef uses the community mirror tag format', () => {
  assert.equal(expectedRef('0.2.8'), 'refs/tags/x-taqu/orca-japanese/0.2.8');
});

test('the listing ref is accepted in both the old and the new shape', () => {
  // v0.2.10 で確認した実物: status.json の ref は "v0.2.10"、mirror のタグは
  // "refs/tags/x-taqu/orca-japanese/0.2.10" のまま。
  assert.equal(refMatchesVersion('refs/tags/x-taqu/orca-japanese/0.2.10', '0.2.10'), true);
  assert.equal(refMatchesVersion('v0.2.10', '0.2.10'), true);
  assert.equal(refMatchesVersion('0.2.10', '0.2.10'), true);
  assert.equal(refMatchesVersion('refs/tags/v0.2.10', '0.2.10'), true);
  // 別の版は一致にしない（前方一致で v0.2.1 と v0.2.10 を取り違えない）。
  assert.equal(refMatchesVersion('v0.2.1', '0.2.10'), false);
  assert.equal(refMatchesVersion('refs/tags/x-taqu/orca-japanese/0.2.1', '0.2.10'), false);
  assert.equal(refMatchesVersion('v0.2.100', '0.2.10'), false);
  assert.equal(refMatchesVersion('', '0.2.10'), false);
  assert.equal(refMatchesVersion('v0.2.10', ''), false);
});

test('classifies missing, pending, held, rejected and listed states', () => {
  assert.equal(classifyListing(null, '0.2.8').kind, 'pending');
  assert.equal(classifyListing(entry('processing'), '0.2.8').kind, 'pending');
  assert.equal(classifyListing(entry('listed', expectedRef('0.2.7')), '0.2.8').kind, 'pending');
  assert.equal(classifyListing(entry('listed', expectedRef('0.2.8')), '0.2.8').kind, 'listed');
  // 新しい形の ref でも、同じ版なら listed。
  assert.equal(classifyListing(entry('listed', 'v0.2.8'), '0.2.8').kind, 'listed');
  assert.equal(classifyListing(entry('listed', 'v0.2.80'), '0.2.8').kind, 'pending');
  assert.deepEqual(classifyListing(entry('held', null, ['blocked']), '0.2.8'),
    { kind: 'failed', state: 'held', notes: ['blocked'] });
  assert.equal(classifyListing(entry('rejected'), '0.2.8').kind, 'failed');
});

test('the mirror ref candidates try our own namespace first', () => {
  // mirror は全プラグイン共有なので、名前空間なしの v0.2.10（別プラグイン）を先に引かない。
  const refs = mirrorRefs('0.2.10', 'v0.2.10');
  assert.equal(refs[0], 'refs/tags/x-taqu/orca-japanese/0.2.10');
  assert.deepEqual(refs, [
    'refs/tags/x-taqu/orca-japanese/0.2.10',
    'v0.2.10',
    'refs/tags/v0.2.10',
    '0.2.10',
  ]);
  // 別の版を指す掲載 ref は候補に入れない（mirror の照合先を取り違えない）。
  assert.deepEqual(mirrorRefs('0.2.10', 'v0.2.1'), [
    'refs/tags/x-taqu/orca-japanese/0.2.10',
    'refs/tags/v0.2.10',
    'v0.2.10',
    '0.2.10',
  ]);
  assert.deepEqual(mirrorRefs('0.2.10'), [
    'refs/tags/x-taqu/orca-japanese/0.2.10',
    'refs/tags/v0.2.10',
    'v0.2.10',
    '0.2.10',
  ]);
});

test('sameBlob requires a nonempty exact match', () => {
  assert.equal(sameBlob('abc', 'abc'), true);
  assert.equal(sameBlob('', ''), false);
  assert.equal(sameBlob('abc', 'abd'), false);
  assert.equal(sameBlob(null, null), false);
});

test('waitForListing succeeds after a pending poll when the mirror blob matches', async () => {
  const states = [status(entry('processing')), status(entry('listed', expectedRef('0.2.8')))];
  let polls = 0;
  const result = await waitForListing({
    version: '0.2.8', blob: 'abc', waitSeconds: 60, intervalSeconds: 0,
    getStatus: async () => states[Math.min(polls++, states.length - 1)],
    getMirrorSha: async () => 'abc',
    sleep: async () => {}, log: () => {},
  });
  assert.equal(result.ok, true);
  assert.equal(polls, 2);
});

test('a short listing ref still resolves the mirror blob through the old tag name', async () => {
  const asked = [];
  const result = await waitForListing({
    version: '0.2.10', blob: 'blob-v0.2.10', waitSeconds: 0,
    // 実物と同じ: status.json は "v0.2.10"、mirror のタグは "refs/tags/…/0.2.10" だけ。
    getStatus: async () => status(entry('listed', 'v0.2.10')),
    getMirrorSha: async (ref) => {
      asked.push(ref);
      if (ref === 'refs/tags/x-taqu/orca-japanese/0.2.10') return 'blob-v0.2.10';
      throw new Error('mirror file HTTP 404');
    },
    sleep: async () => {}, log: () => {},
  });
  assert.equal(result.ok, true);
  assert.equal(result.ref, 'v0.2.10');
  assert.equal(result.mirrorRef, 'refs/tags/x-taqu/orca-japanese/0.2.10');
  assert.equal(result.blob, 'blob-v0.2.10');
  // 名前空間つきの候補を最初に引き、一致したらそこで止める。
  assert.deepEqual(asked, ['refs/tags/x-taqu/orca-japanese/0.2.10']);
});

test('a namespace-less tag from another plugin does not break the check', async () => {
  // mirror に別プラグインのタグ v0.2.10 ができても、自分の名前空間のタグを先に引く。
  const asked = [];
  const result = await waitForListing({
    version: '0.2.10', blob: 'our-blob', waitSeconds: 0,
    getStatus: async () => status(entry('listed', 'v0.2.10')),
    getMirrorSha: async (ref) => {
      asked.push(ref);
      if (ref === 'refs/tags/x-taqu/orca-japanese/0.2.10') return 'our-blob';
      return 'other-plugin-blob';
    },
    sleep: async () => {}, log: () => {},
  });
  assert.equal(result.ok, true);
  assert.equal(result.mirrorRef, 'refs/tags/x-taqu/orca-japanese/0.2.10');
  assert.deepEqual(asked, ['refs/tags/x-taqu/orca-japanese/0.2.10']);
});

test('a mismatching ref moves on to the next candidate and still succeeds', async () => {
  // 最初の候補が別物でも、次の候補が一致すれば ok（打ち切らない）。
  const asked = [];
  const result = await waitForListing({
    version: '0.2.10', blob: 'our-blob', waitSeconds: 0,
    getStatus: async () => status(entry('listed', 'v0.2.10')),
    getMirrorSha: async (ref) => {
      asked.push(ref);
      if (ref === 'refs/tags/x-taqu/orca-japanese/0.2.10') return 'stale-blob';
      if (ref === 'v0.2.10') return 'our-blob';
      throw new Error('mirror file HTTP 404');
    },
    sleep: async () => {}, log: () => {},
  });
  assert.equal(result.ok, true);
  assert.equal(result.mirrorRef, 'v0.2.10');
  assert.deepEqual(asked, ['refs/tags/x-taqu/orca-japanese/0.2.10', 'v0.2.10']);
});

test('every candidate mismatching fails with a reason that lists them', async () => {
  const result = await waitForListing({
    version: '0.2.10', blob: 'our-blob', waitSeconds: 0,
    getStatus: async () => status(entry('listed', 'v0.2.10')),
    getMirrorSha: async (ref) => 'other-' + ref,
    sleep: async () => {}, log: () => {},
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /mirror blob does not match our-blob for any ref/);
  assert.match(result.reason, /refs\/tags\/x-taqu\/orca-japanese\/0\.2\.10=other-refs\/tags\/x-taqu\/orca-japanese\/0\.2\.10/);
});

test('a different version in the listing is never confirmed, and the mirror is not consulted', async () => {
  let mirrorCalls = 0;
  const result = await waitForListing({
    version: '0.2.10', blob: 'abc', waitSeconds: 0,
    getStatus: async () => status(entry('listed', 'v0.2.1')),
    getMirrorSha: async () => { mirrorCalls += 1; return 'abc'; },
    sleep: async () => {}, log: () => {},
  });
  assert.equal(result.ok, false);
  assert.equal(mirrorCalls, 0);
});

test('waitForListing fails fast on held and does not sleep', async () => {
  let slept = false;
  const result = await waitForListing({
    version: '0.2.8', blob: 'abc', waitSeconds: 60,
    getStatus: async () => status(entry('held', null, ['nope'])),
    getMirrorSha: async () => 'abc',
    sleep: async () => { slept = true; }, log: () => {},
  });
  assert.equal(result.ok, false);
  assert.equal(result.state, 'held');
  assert.equal(slept, false);
});

test('waitForListing times out while pending or when the mirror differs', async () => {
  const pending = await waitForListing({
    version: '0.2.8', blob: 'abc', waitSeconds: 0,
    getStatus: async () => status(entry('processing')),
    getMirrorSha: async () => 'abc',
    sleep: async () => {}, log: () => {},
  });
  assert.equal(pending.ok, false);
  const mismatch = await waitForListing({
    version: '0.2.8', blob: 'abc', waitSeconds: 0,
    getStatus: async () => status(entry('listed', expectedRef('0.2.8'))),
    getMirrorSha: async () => 'old',
    sleep: async () => {}, log: () => {},
  });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.reason, /mirror blob does not match/);
  assert.match(mismatch.reason, /refs\/tags\/x-taqu\/orca-japanese\/0\.2\.8=old/);
});
