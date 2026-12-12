import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, detect, versionFromTitle } from './detect.mjs';

test('a manual dispatch cannot move the pack to an older Orca release', async () => {
  const older = await detect({ version: '1.4.290', previous: '1.4.295' });
  assert.equal(older.action, 'skip');
  assert.match(older.reason, /not newer/);
  const same = await detect({ version: '1.4.295', previous: '1.4.295' });
  assert.equal(same.action, 'skip');
  const newer = await detect({ version: '1.4.299', previous: '1.4.295' });
  assert.equal(newer.action, 'update');
  const forced = await detect({ version: '1.4.295', previous: '1.4.295', force: true });
  assert.equal(forced.action, 'update');
});

test('reads the version from both the old and the short titles', () => {
  assert.equal(versionFromTitle('日本語パック 1.4.301').join('.'), '1.4.301');
  assert.equal(versionFromTitle('日本語パック 1.4.301 停止').join('.'), '1.4.301');
  assert.equal(versionFromTitle('Orca 1.4.299 の日本語パック（shadow）').join('.'), '1.4.299');
  assert.equal(versionFromTitle('日本語パック'), null);
});

test('closing an older stop Issue does not mark the latest release as handled', () => {
  const releases = [
    { tag_name: 'v1.4.304', draft: false, prerelease: false },
    { tag_name: 'v1.4.305', draft: false, prerelease: false },
  ];
  // The stop step closes 1.4.304 after creating the 1.4.305 stop Issue. The closed older
  // Issue only raises `previous`; it is still below the latest release.
  const older = decide({
    releases,
    previous: '1.4.295',
    issues: [{ state: 'closed', title: '日本語パック 1.4.304 停止' }],
  });
  assert.equal(older.action, 'update');
  assert.equal(older.version, '1.4.305');
  assert.equal(older.previous, '1.4.304');
  // Closing the latest version itself would skip the next run, so it must never be selected.
  const same = decide({
    releases,
    previous: '1.4.295',
    issues: [{ state: 'closed', title: '日本語パック 1.4.305 停止' }],
  });
  assert.equal(same.action, 'skip');
});

test('decide still skips an already handled release and picks the newest stable one', () => {
  const releases = [
    { tag_name: 'v1.4.295', draft: false, prerelease: false },
    { tag_name: 'v1.4.299', draft: false, prerelease: false },
    { tag_name: 'v1.4.300-rc1', draft: false, prerelease: true },
    { tag_name: 'v1.4.301', draft: true, prerelease: false },
  ];
  assert.equal(decide({ releases, previous: '1.4.295' }).version, '1.4.299');
  assert.equal(decide({ releases, previous: '1.4.299' }).action, 'skip');
  const sameOpenIssue = decide({
    releases,
    previous: '1.4.295',
    issues: [{ state: 'open', title: 'Orca 1.4.299 の日本語パック（shadow）' }],
  });
  assert.equal(sameOpenIssue.action, 'update');
  const sameOpenPr = decide({
    releases,
    previous: '1.4.295',
    prs: [{ title: '日本語パック 1.4.299' }],
  });
  assert.equal(sameOpenPr.action, 'skip');
});
