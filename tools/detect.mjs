#!/usr/bin/env node
// Decide whether a new official Orca release needs a Japanese pack build.
// Public GitHub API only; no DeepL or Gemini key is used in this stage.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const UPSTREAM = 'stablyai/orca';
const FLOOR = [1, 4, 279];

export function parseVersion(text) {
  const match = String(text).replace(/^v/, '').match(/^(\d+)\.(\d+)\.(\d+)$/);
  return match ? match.slice(1).map(Number) : null;
}

const newer = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const latestOf = (versions) => versions.reduce((max, v) => (newer(v, max) > 0 ? v : max), [0, 0, 0]);

export function versionFromTitle(title) {
  // Old issues/PRs start with "Orca X"; new short ones start with "日本語パック X".
  return parseVersion(String(title).match(/(?:Orca|日本語パック)\s*v?(\d+\.\d+\.\d+)/)?.[1] ?? '');
}

function apiBase() {
  return process.env.GITHUB_API_URL || 'https://api.github.com';
}

async function github(url) {
  const headers = { 'User-Agent': 'orca-japanese-pack-builder', Accept: 'application/vnd.github+json' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = 'Bearer ' + process.env.GITHUB_TOKEN;
  const response = await fetch(apiBase() + url, { headers, signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error('GitHub HTTP ' + response.status + ' for ' + url);
  return response.json();
}

export function decide({ releases, prs = [], issues = [], previous, force }) {
  const stable = releases
    .filter((release) => !release.draft && !release.prerelease && release.tag_name)
    .map((release) => ({ tag: release.tag_name, version: parseVersion(release.tag_name) }))
    .filter((release) => release.version);
  const latest = stable.reduce((best, release) =>
    (!best || newer(release.version, best.version) > 0 ? release : best), null);
  if (!latest) return { action: 'skip', reason: 'no official release found' };

  // A closed issue means that version was already reported in shadow mode.
  const handled = latestOf([
    FLOOR,
    previous ? parseVersion(previous) ?? FLOOR : FLOOR,
    ...prs.map((pr) => versionFromTitle(pr.title)).filter(Boolean),
    ...issues.filter((issue) => issue.state === 'closed')
      .map((issue) => versionFromTitle(issue.title)).filter(Boolean),
  ]);
  if (!force && newer(latest.version, handled) <= 0) {
    return { action: 'skip', reason: 'already handled up to ' + handled.join('.') };
  }
  const version = latest.version.join('.');
  // An open PR for this version means a publish is in flight. An open Issue is only the
  // shadow-mode report; a rerun edits that Issue instead of being blocked by it.
  const same = prs.filter((pr) => versionFromTitle(pr.title)?.join('.') === version);
  if (!force && same.length > 0) {
    return { action: 'skip', reason: 'a pull request for ' + version + ' is already open' };
  }
  return { action: 'update', version, tag: latest.tag, previous: handled.join('.') };
}

export async function detect({ repo, force = false, previous, version } = {}) {
  if (version) {
    const normalized = String(version).replace(/^v/, '');
    const parsed = parseVersion(normalized);
    if (!parsed) throw new Error('Invalid version: ' + version);
    // A manual dispatch must not move the published pack to an older Orca release by accident.
    const recorded = previous ? parseVersion(previous) : null;
    if (!force && recorded && newer(parsed, recorded) <= 0) {
      return {
        action: 'skip', version: normalized, tag: 'v' + normalized, previous: previous ?? '',
        reason: 'requested version ' + normalized + ' is not newer than ' + previous,
      };
    }
    return { action: 'update', version: normalized, tag: 'v' + normalized, previous: previous ?? '' };
  }
  const releases = await github(`/repos/${UPSTREAM}/releases?per_page=100`);
  const prs = repo ? await github(`/repos/${repo}/pulls?state=open&per_page=100`) : [];
  const issues = repo ? await github(`/repos/${repo}/issues?state=all&per_page=100`) : [];
  return decide({ releases, prs, issues, previous, force });
}

function repoFromGit() {
  try {
    const remote = execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim();
    const match = remote.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/);
    return match ? `${match[1]}/${match[2]}` : null;
  } catch {
    return null;
  }
}

export function writeOutput(result, file = process.env.GITHUB_OUTPUT) {
  if (!file) return;
  const lines = Object.entries(result).map(([key, value]) => `${key}=${value}`).join('\n') + '\n';
  fs.appendFileSync(file, lines);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const force = args.includes('--force');
  const previousIndex = args.indexOf('--previous');
  const previous = previousIndex >= 0 ? args[previousIndex + 1] : undefined;
  const versionIndex = args.indexOf('--version');
  const version = versionIndex >= 0 ? args[versionIndex + 1] : undefined;
  try {
    const result = await detect({ repo: repoFromGit(), force, previous, version });
    console.log(JSON.stringify(result));
    writeOutput({ action: result.action, version: result.version ?? '', tag: result.tag ?? '',
      previous: result.previous ?? '', reason: result.reason ?? '' });
    // A skip is not an error; the workflow asks for the action explicitly.
  } catch (error) {
    console.error('Detect failed: ' + error.message);
    process.exitCode = 1;
  }
}
