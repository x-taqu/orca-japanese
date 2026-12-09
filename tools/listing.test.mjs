import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyListing, expectedRef, sameBlob, waitForListing } from './listing.mjs';

const entry = (state, ref = null, notes = []) => ({ state, ref, notes });
const status = (value) => ({ repos: { 'x-taqu/orca-japanese': value } });

test('expectedRef uses the community mirror tag format', () => {
  assert.equal(expectedRef('0.2.8'), 'refs/tags/x-taqu/orca-japanese/0.2.8');
});

test('classifies missing, pending, held, rejected and listed states', () => {
  assert.equal(classifyListing(null, '0.2.8').kind, 'pending');
  assert.equal(classifyListing(entry('processing'), '0.2.8').kind, 'pending');
  assert.equal(classifyListing(entry('listed', expectedRef('0.2.7')), '0.2.8').kind, 'pending');
  assert.equal(classifyListing(entry('listed', expectedRef('0.2.8')), '0.2.8').kind, 'listed');
  assert.deepEqual(classifyListing(entry('held', null, ['blocked']), '0.2.8'),
    { kind: 'failed', state: 'held', notes: ['blocked'] });
  assert.equal(classifyListing(entry('rejected'), '0.2.8').kind, 'failed');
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
  assert.match(mismatch.reason, /mirror blob/);
});
