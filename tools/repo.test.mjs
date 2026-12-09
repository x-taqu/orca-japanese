import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// work/ is scratch: it holds the downloaded app, run records and review memos. The repository
// is public and gitleaks skips this folder, so a tracked file here would be an unchecked
// publication path (see the pending-review memo that used to be committed).
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });

test('nothing under work/ is tracked', () => {
  const tracked = git('ls-files', '--', 'work').trim();
  assert.equal(tracked, '', 'tracked files under work/: ' + tracked);
});

test('new files under work/ stay ignored', () => {
  const file = 'work/pr6-review-next.md';
  assert.equal(git('check-ignore', '--', file).trim(), file);
});
