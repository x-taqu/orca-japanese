#!/usr/bin/env node
// Push the machine-made pack branch without discarding commits a person added.
//
// A plain `git push --force` would silently replace any commit the owner pushed to the PR
// branch. Before forcing, this checks that the current remote tip is the bot's own commit, and
// then uses `--force-with-lease` pinned to that exact SHA so a concurrent push still fails.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { authEnv, maskCommands } from './git-auth.mjs';

export const BOT_EMAIL = 'x-taqu@users.noreply.github.com';

const git = (args, options = {}) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe', ...options });

export function remoteHead(cwd, branch) {
  const output = git(['ls-remote', 'origin', 'refs/heads/' + branch], { cwd }).trim();
  return output ? output.split(/\s+/)[0] : '';
}

export function authorEmail(cwd, ref) {
  return git(['log', '-1', '--format=%ae', ref], { cwd }).trim();
}

export function pushArgs(branch, expectedSha = '') {
  if (!expectedSha) return ['push', 'origin', branch];
  return ['push', '--force-with-lease=refs/heads/' + branch + ':' + expectedSha, 'origin', branch];
}

// Returns { expectedSha, forced }. Throws (without pushing) when the remote tip is not the bot's.
export function pushBranch({ cwd = process.cwd(), branch, token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '', allowedEmail = BOT_EMAIL }) {
  if (!branch) throw new Error('Specify the branch to push');
  const expectedSha = remoteHead(cwd, branch);
  if (expectedSha) {
    git(['fetch', '--quiet', 'origin', 'refs/heads/' + branch], { cwd });
    const author = authorEmail(cwd, 'FETCH_HEAD');
    if (author !== allowedEmail) {
      throw new Error('ブランチ ' + branch + ' の先頭は bot のコミットではありません（'
        + author + '）。人のコミットを消さないため force push しません。');
    }
  }
  for (const line of maskCommands(token)) console.log(line);
  const env = token ? { ...process.env, ...authEnv(token) } : process.env;
  git(pushArgs(branch, expectedSha), { cwd, env });
  return { expectedSha, forced: Boolean(expectedSha) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const branch = process.argv[2];
  try {
    const result = pushBranch({ branch });
    console.log('Pushed ' + branch
      + (result.forced ? ' (force-with-lease ' + result.expectedSha.slice(0, 8) + ')' : ' (new branch)'));
  } catch (error) {
    console.error('Push failed: ' + String(error.message || error).slice(0, 600));
    process.exitCode = 1;
  }
}
