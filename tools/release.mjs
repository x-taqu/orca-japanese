#!/usr/bin/env node
// Auto mode: merge the pack PR, tag main, and confirm the community listing.
// It refuses to merge unless deterministic checks 1-7 and the verifier both passed.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { waitForListing } from './listing.mjs';

export const REQUIRED_CHECKS = [1, 2, 3, 4, 5, 6, 7];

export function checkResultsOk(results, ids = REQUIRED_CHECKS) {
  if (!Array.isArray(results)) return { ok: false, reason: 'checks.json is not an array' };
  const byId = new Map(results.map((result) => [result?.id, result]));
  const missing = ids.filter((id) => !byId.has(id));
  const failed = ids.filter((id) => byId.has(id) && byId.get(id).ok !== true);
  if (missing.length > 0) return { ok: false, reason: 'missing checks: ' + missing.join(',') };
  if (failed.length > 0) return { ok: false, reason: 'failed checks: ' + failed.join(',') };
  return { ok: true };
}

export function verifyOk(report) {
  if (!report) return { ok: false, reason: 'verify report missing' };
  if (report.status !== 'clear' && report.status !== 'noop') {
    return { ok: false, reason: 'verify status is ' + report.status };
  }
  if (Array.isArray(report.critical) && report.critical.length > 0) {
    return { ok: false, reason: 'verifier reported ' + report.critical.length + ' critical item(s)' };
  }
  return { ok: true };
}

export const packTag = (version) => 'v' + version;

export function mergeArgs(pr, repo, headSha = '') {
  const args = ['pr', 'merge', String(pr), '--repo', repo, '--squash', '--delete-branch'];
  if (headSha) args.push('--match-head-commit', headSha);
  return args;
}

export function tagArgs(tag, message, sha) {
  return ['-c', 'user.name=x-taqu', '-c', 'user.email=x-taqu@users.noreply.github.com',
    'tag', '-a', tag, '-m', message, sha];
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const git = (args, options = {}) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe', ...options });
const gh = (args, token) => execFileSync('gh', args, {
  encoding: 'utf8', stdio: 'pipe', env: { ...process.env, GH_TOKEN: token, GITHUB_TOKEN: token },
});

function authHeader(token) {
  return 'AUTHORIZATION: basic ' + Buffer.from('x-access-token:' + token).toString('base64');
}

// The token must never appear in a command line: execFileSync puts the whole argument list
// into error.message when the command fails, and that message goes to the log and the Issue.
// Pass the header through git's environment-based config instead.
export function authEnv(token) {
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.extraheader',
    GIT_CONFIG_VALUE_0: authHeader(token),
  };
}

// Everything that may be remembered from the authentication, for ::add-mask:: and redaction.
export function secretValues(token) {
  if (!token) return [];
  const header = authHeader(token);
  return [...new Set([token, header, header.slice('AUTHORIZATION: basic '.length)])].filter(Boolean);
}

export function redactSecrets(text, secrets = []) {
  let out = String(text ?? '');
  for (const secret of [...secrets].filter(Boolean).sort((a, b) => b.length - a.length)) {
    out = out.split(secret).join('[REDACTED]');
  }
  return out
    .replace(/AUTHORIZATION:\s*basic\s+\S+/gi, 'AUTHORIZATION: basic [REDACTED]')
    .replace(/x-access-token:\S+/gi, 'x-access-token:[REDACTED]')
    .replace(/https?:\/\/[^\s/@]+:[^\s/@]+@/g, 'https://[REDACTED]@')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[REDACTED]');
}

function parseArgs(argv) {
  const args = {};
  const flags = new Set(['--dry-run', '--no-listing']);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log('node tools/release.mjs --pr <number> --orca-version <version> '
        + '[--base <sha>] [--head-sha <sha>] [--pack-version <version>] '
        + '[--checks work/checks.json] [--verify work/verify-report.json] '
        + '[--repo x-taqu/orca-japanese] [--wait-seconds 5400] [--interval-seconds 600] '
        + '[--dry-run] [--no-listing] [--report <file>]');
      process.exit(0);
    }
    if (flags.has(arg)) { args[arg.slice(2)] = true; continue; }
    if (!arg.startsWith('--')) throw new Error('Unknown argument: ' + arg);
    const value = argv[++i];
    if (value === undefined) throw new Error('Missing value for ' + arg);
    args[arg.slice(2)] = value;
  }
  return args;
}

function reportLines({ ok, reason, steps, prUrl, tag, blob, listing }) {
  return [
    '# 自動リリース', '',
    '- 結果：' + (ok ? '完了' : '止まりました'),
    reason ? '- 理由：' + reason : '',
    prUrl ? '- PR：' + prUrl : '',
    tag ? '- タグ：' + tag : '',
    blob ? '- ja.json の blob：' + blob : '',
    listing?.state ? '- 掲載：' + listing.state + (listing.ref ? '（' + listing.ref + '）' : '') : '',
    '',
    '## 手順', '',
    ...(steps.length ? steps.map((step) => '- ' + step) : ['- なし']),
    '',
  ].filter((line) => line !== '');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const repo = args.repo || 'x-taqu/orca-japanese';
  const checks = readJson(args.checks || 'work/checks.json');
  const verify = readJson(args.verify || 'work/verify-report.json');
  const manifest = readJson('orca-plugin.json');
  const packVersion = args['pack-version'] || manifest.version;
  const info = readJson(path.join('translations', 'build-info.json'));
  const orcaVersion = args['orca-version'] || info.orcaVersion;
  const pr = args.pr;
  if (!pr) throw new Error('Specify --pr');
  if (!packVersion) throw new Error('Cannot determine the pack version');
  if (!orcaVersion) throw new Error('Specify --orca-version');

  const checksResult = checkResultsOk(checks);
  const verifyResult = verifyOk(verify);
  const steps = [];
  let prUrl = '';
  let tag = '';
  let blob = '';
  let listing = null;
  const finish = (ok, reason) => {
    const markdown = reportLines({ ok, reason, steps, prUrl, tag, blob, listing }).join('\n') + '\n';
    if (args.report) {
      fs.mkdirSync(path.dirname(path.resolve(args.report)), { recursive: true });
      fs.writeFileSync(args.report, markdown);
    }
    console.log(markdown);
    process.exitCode = ok ? 0 : 1;
  };

  if (!checksResult.ok) return finish(false, checksResult.reason);
  if (!verifyResult.ok) return finish(false, verifyResult.reason);
  steps.push('決定論チェック 1〜7 と確かめ役の条件を確認');

  if (args['dry-run']) {
    steps.push('dry-run のためマージ・タグ・掲載確認は実行していません');
    return finish(true);
  }

  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
  if (!token) throw new Error('GH_TOKEN or GITHUB_TOKEN is required');
  const secrets = secretValues(token);
  // Register both the raw token and its Base64 form, so an accidental echo is masked too.
  for (const secret of secrets) console.log('::add-mask::' + secret);
  const headSha = args['head-sha'] || '';
  if (!headSha) throw new Error('Specify --head-sha (the verified PR head commit)');

  // The PR was prepared on this main. If main moved, re-run rather than merge a stale pack.
  git(['fetch', 'origin', 'main', '--tags', '--force']);
  const currentMain = git(['rev-parse', 'origin/main']).trim();
  if (args.base && currentMain !== args.base) {
    throw new Error('main moved before merge: ' + currentMain.slice(0, 8) + ' != ' + String(args.base).slice(0, 8));
  }
  tag = packTag(packVersion);
  // Check the tag before merging: if it exists, stop while the PR is still unmerged.
  let remoteTag = '';
  try {
    remoteTag = git(['ls-remote', '--exit-code', '--tags', 'origin', 'refs/tags/' + tag]).trim();
  } catch (error) {
    // `--exit-code` returns 2 when no ref matches. A network/authentication failure (128)
    // must not be mistaken for "tag does not exist yet".
    const status = Number(error?.status ?? error?.exitCode);
    if (status !== 2) {
      throw new Error('タグの確認に失敗しました（git ls-remote の終了コード ' + status + '）');
    }
  }
  if (remoteTag) throw new Error('tag ' + tag + ' already exists before merge');

  let view = JSON.parse(gh(['pr', 'view', String(pr), '--repo', repo,
    '--json', 'state,mergeCommit,url,headRefOid'], token));
  prUrl = view.url || '';
  if (view.headRefOid !== headSha) {
    throw new Error('PR head changed: ' + String(view.headRefOid).slice(0, 8) + ' != ' + headSha.slice(0, 8));
  }
  if (view.state === 'OPEN') {
    gh(mergeArgs(pr, repo, headSha), token);
    steps.push('PR #' + pr + ' を検証済み head ' + headSha.slice(0, 8) + ' で squash マージ');
    for (let attempt = 0; attempt < 12 && view.state !== 'MERGED'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      view = JSON.parse(gh(['pr', 'view', String(pr), '--repo', repo,
        '--json', 'state,mergeCommit,url,headRefOid'], token));
    }
    if (view.state !== 'MERGED') throw new Error('PR #' + pr + ' did not become MERGED');
  } else if (view.state === 'MERGED') {
    steps.push('PR #' + pr + ' は検証済み head でマージ済み');
  } else {
    throw new Error('PR #' + pr + ' is ' + view.state);
  }

  git(['fetch', 'origin', 'main', '--tags', '--force']);
  const sha = git(['rev-parse', 'origin/main']).trim();
  if (view.mergeCommit?.oid && sha !== view.mergeCommit.oid) {
    throw new Error('main moved after the merge: ' + sha.slice(0, 8) + ' != ' + view.mergeCommit.oid.slice(0, 8));
  }
  try { git(['tag', '-d', tag]); } catch { /* no local tag */ }
  git(tagArgs(tag, 'Orca ' + orcaVersion, sha));
  // No credential on the command line: a failing push otherwise prints the Base64 header.
  git(['push', 'origin', 'refs/tags/' + tag], { env: { ...process.env, ...authEnv(token) } });
  blob = git(['rev-parse', tag + ':locales/ja.json']).trim();
  steps.push('main の ' + sha.slice(0, 8) + ' に ' + tag + ' を付けて push');

  if (!args['no-listing']) {
    listing = await waitForListing({
      version: packVersion,
      blob,
      waitSeconds: Number(args['wait-seconds'] ?? 5400),
      intervalSeconds: Number(args['interval-seconds'] ?? 600),
      token: process.env.GITHUB_TOKEN || token,
    });
    if (!listing.ok) return finish(false, '掲載確認: ' + (listing.reason || listing.state));
    steps.push('掲載確認（' + listing.ref + '、mirror blob 一致）');
  } else {
    steps.push('掲載確認は --no-listing のため省略');
  }
  return finish(true);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
    // Strip anything that looks like the token or its Base64 form before it reaches the
    // public log or the public Issue. execFileSync embeds failed command arguments here.
    const message = redactSecrets(String(error.message || error), secretValues(token)).slice(0, 1200);
    console.error('Release failed: ' + message);
    // A failed auto run leaves the PR/Issue for the owner; write a short report when possible.
    const report = process.argv.includes('--report')
      ? process.argv[process.argv.indexOf('--report') + 1] : null;
    if (report) {
      try {
        fs.mkdirSync(path.dirname(path.resolve(report)), { recursive: true });
        fs.writeFileSync(report, '# 自動リリース\n\n- 結果：止まりました\n- 理由：' + message + '\n');
      } catch { /* ignore report write failure */ }
    }
    process.exitCode = 1;
  });
}
