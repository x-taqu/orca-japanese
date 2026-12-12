import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { closeCandidates, compareVersions, isGithubActionsBot } from './issue-close.mjs';

const author = (login, isBot = true) => ({ login, is_bot: isBot });
const issue = (number, version, name, isBot = true) => ({
  number,
  title: '日本語パック ' + version,
  author: author(name, isBot),
});
const stop = (number, version, name, isBot = true) => ({
  number,
  title: '日本語パック ' + version + ' 停止',
  author: author(name, isBot),
});

test('all real GitHub Actions author shapes are accepted only when is_bot is true', () => {
  assert.equal(isGithubActionsBot(author('app/github-actions')), true);
  assert.equal(isGithubActionsBot(author('github-actions')), true);
  assert.equal(isGithubActionsBot(author('github-actions[bot]')), true);
  assert.equal(isGithubActionsBot(author('github-actions', false)), false);
  assert.equal(isGithubActionsBot(author('octocat')), false);
  assert.equal(isGithubActionsBot(null), false);
});

test('only older exact result titles from the bot are selected', () => {
  const issues = [
    issue(1, '1.4.301', 'app/github-actions'),
    issue(2, '1.4.300', 'github-actions'),
    issue(3, '1.4.299', 'github-actions[bot]'),
    issue(4, '1.4.301', 'github-actions', false),
    { number: 5, title: '日本語パック 1.4.301', author: author('octocat', false) },
    issue(6, '1.4.302', 'app/github-actions'),
    issue(7, '1.4.303', 'app/github-actions'),
    { number: 8, title: '日本語パック 1.4.301 停止', author: author('app/github-actions') },
    { number: 9, title: '1.4.301', author: author('app/github-actions') },
    issue(10, '1.4.99', 'app/github-actions'),
  ];
  assert.deepEqual(closeCandidates(issues, '1.4.302').map((item) => item.number), [1, 2, 3, 10]);
  assert.deepEqual(closeCandidates(issues, '1.4.100').map((item) => item.number), [10]);
  assert.deepEqual(closeCandidates(issues, 'bad'), []);
  assert.deepEqual(closeCandidates(null, '1.4.302'), []);
});

test('version comparison is numeric, not lexical', () => {
  assert.equal(compareVersions([1, 4, 99], [1, 4, 100]), -1);
  assert.equal(compareVersions([1, 4, 302], [1, 4, 302]), 0);
  assert.equal(compareVersions([2, 0, 0], [1, 99, 99]), 1);
  assert.equal(closeCandidates([issue(11, '1.4.99', 'app/github-actions')], '1.4.100').length, 1);
});

test('only older exact stop titles from the bot are selected', () => {
  const issues = [
    stop(1, '1.4.301', 'app/github-actions'),
    stop(2, '1.4.300', 'github-actions'),
    stop(3, '1.4.300', 'github-actions', false),
    stop(4, '1.4.302', 'app/github-actions'),
    stop(5, '1.4.303', 'app/github-actions'),
    { number: 6, title: '日本語パック 1.4.301 公開停止', author: author('app/github-actions') },
    { number: 7, title: '日本語パック 1.4.301 停止 ', author: author('app/github-actions') },
    issue(8, '1.4.301', 'app/github-actions'),
  ];
  assert.deepEqual(closeCandidates(issues, '1.4.302', 'stop').map((item) => item.number), [1, 2]);
  assert.deepEqual(closeCandidates(issues, '1.4.302').map((item) => item.number), [8]);
  assert.deepEqual(closeCandidates(issues, '1.4.300', 'stop'), []);
  assert.deepEqual(closeCandidates(issues, 'bad', 'stop'), []);
  assert.deepEqual(closeCandidates(issues, '1.4.302', 'unknown'), []);
});

test('the CLI selects the same issues the workflow will close', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'issue-close-'));
  const file = path.join(dir, 'issues.json');
  fs.writeFileSync(file, JSON.stringify([
    issue(1, '1.4.301', 'app/github-actions'),
    issue(2, '1.4.302', 'app/github-actions'),
    issue(3, '1.4.301', 'github-actions', false),
    stop(4, '1.4.301', 'app/github-actions'),
    stop(5, '1.4.302', 'app/github-actions'),
    stop(6, '1.4.300', 'github-actions', false),
  ]));
  try {
    const output = execFileSync(process.execPath, ['tools/issue-close.mjs',
      '--version', '1.4.302', '--input', file], { encoding: 'utf8' });
    assert.equal(output, '1\t日本語パック 1.4.301\n');
    const stopped = execFileSync(process.execPath, ['tools/issue-close.mjs', '--kind', 'stop',
      '--version', '1.4.302', '--input', file], { encoding: 'utf8' });
    assert.equal(stopped, '4\t日本語パック 1.4.301 停止\n');
    assert.throws(() => execFileSync(process.execPath, ['tools/issue-close.mjs', '--kind', 'other',
      '--version', '1.4.302', '--input', file], { encoding: 'utf8', stdio: 'pipe' }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
