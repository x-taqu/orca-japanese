import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BOT_EMAIL, pushArgs, pushBranch, remoteHead } from './push.mjs';

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8' });

function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ja-pack-push-test-'));
  const remote = path.join(base, 'remote.git');
  const work = path.join(base, 'work');
  git(base, ['init', '--bare', remote]);
  git(base, ['clone', '--quiet', remote, work]);
  git(work, ['config', 'user.email', BOT_EMAIL]);
  git(work, ['config', 'user.name', 'x-taqu']);
  git(work, ['checkout', '-q', '-b', 'pack']);
  fs.writeFileSync(path.join(work, 'a.txt'), '1\n');
  git(work, ['add', '.']);
  git(work, ['commit', '-q', '-m', 'bot 1']);
  git(work, ['push', '-q', 'origin', 'pack']);
  return { base, remote, work };
}

test('force push is pinned with --force-with-lease to the observed remote tip', () => {
  assert.deepEqual(pushArgs('pack', 'abc123'),
    ['push', '--force-with-lease=refs/heads/pack:abc123', 'origin', 'pack']);
  assert.deepEqual(pushArgs('pack'), ['push', 'origin', 'pack']);
});

test('a bot-owned branch is force-pushed with the expected SHA', () => {
  const { base, work } = setup();
  try {
    const before = remoteHead(work, 'pack');
    fs.writeFileSync(path.join(work, 'a.txt'), '2\n');
    git(work, ['commit', '-q', '-am', 'bot 2']);
    const local = git(work, ['rev-parse', 'HEAD']).trim();
    const result = pushBranch({ cwd: work, branch: 'pack', token: '' });
    assert.equal(result.forced, true);
    assert.equal(result.expectedSha, before);
    assert.equal(remoteHead(work, 'pack'), local);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('a commit a person added to the branch is never overwritten', () => {
  const { base, remote, work } = setup();
  try {
    const human = path.join(base, 'human');
    git(base, ['clone', '--quiet', remote, human]);
    git(human, ['config', 'user.email', 'owner@example.com']);
    git(human, ['config', 'user.name', 'owner']);
    git(human, ['checkout', '-q', 'pack']);
    fs.writeFileSync(path.join(human, 'human.txt'), 'fix\n');
    git(human, ['add', '.']);
    git(human, ['commit', '-q', '-m', 'human fix']);
    const humanSha = git(human, ['rev-parse', 'HEAD']).trim();
    git(human, ['push', '-q', 'origin', 'pack']);

    fs.writeFileSync(path.join(work, 'a.txt'), '3\n');
    git(work, ['commit', '-q', '-am', 'bot 3']);
    assert.throws(() => pushBranch({ cwd: work, branch: 'pack', token: '' }),
      /bot のコミットではありません/);
    // The human commit is still the remote tip.
    assert.equal(remoteHead(work, 'pack'), humanSha);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('a new branch is pushed without force', () => {
  const { base, work } = setup();
  try {
    git(work, ['checkout', '-q', '-b', 'fresh']);
    fs.writeFileSync(path.join(work, 'b.txt'), 'x\n');
    git(work, ['add', '.']);
    git(work, ['commit', '-q', '-m', 'first']);
    const result = pushBranch({ cwd: work, branch: 'fresh', token: '' });
    assert.equal(result.forced, false);
    assert.ok(remoteHead(work, 'fresh'));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
