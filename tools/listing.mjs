#!/usr/bin/env node
// Confirm that the community listing picked up a new pack tag and that the mirror
// carries the same locales/ja.json. Used by the auto release step.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PACK_REPO = 'x-taqu/orca-japanese';
export const LISTING_REPO = 'stablyai/orca-community-plugins';
export const MIRROR_REPO = 'stablyai/orca-community-mirror';

const repoTagRef = (version, repo = PACK_REPO) => 'refs/tags/' + repo + '/' + version;

export const expectedRef = (version) => repoTagRef(version);

// 掲載一覧（status.json）の ref は、2026-12 の v0.2.10 から "v0.2.10" のような短い形になった
// （それ以前は "refs/tags/<owner>/<repo>/<version>"。ほかのリポジトリには両方ある）。
// 版の文字列は完全一致で比べるので、v0.2.1 と v0.2.10 を取り違えない。
export function refMatchesVersion(ref, version, repo = PACK_REPO) {
  const text = String(ref ?? '').trim();
  if (!text || !version) return false;
  return [
    repoTagRef(version, repo),
    'refs/tags/' + version,
    'refs/tags/v' + version,
    'v' + version,
    version,
  ].includes(text);
}

// mirror（掲載側のリポジトリ）で実際に引ける ref の候補。mirror は全プラグインで共有していて、
// 名前空間なしの v0.2.10 が別プラグインのタグを指すことがありうるので、自分のリポジトリの
// 名前空間つきの旧形を最初に試す。掲載一覧の短い形は、同じ版を指しているときだけ後ろに足す。
export function mirrorRefs(version, listingRef = null, repo = PACK_REPO) {
  const refs = [];
  const add = (ref) => {
    if (typeof ref === 'string' && ref.length > 0 && !refs.includes(ref)) refs.push(ref);
  };
  add(repoTagRef(version, repo));
  if (listingRef && refMatchesVersion(listingRef, version, repo)) add(listingRef);
  add('refs/tags/v' + version);
  add('v' + version);
  add(version);
  return refs;
}

export function listingEntry(status, repo = PACK_REPO) {
  return status?.repos?.[repo] ?? null;
}

// listed means the exact tag; held/rejected are terminal failures; anything else is pending.
export function classifyListing(entry, version) {
  if (!entry) return { kind: 'pending', state: 'missing' };
  if (entry.state === 'held' || entry.state === 'rejected') {
    return { kind: 'failed', state: entry.state, notes: Array.isArray(entry.notes) ? entry.notes : [] };
  }
  if (entry.state === 'listed' && refMatchesVersion(entry.ref, version)) {
    return { kind: 'listed', state: 'listed', ref: entry.ref };
  }
  return { kind: 'pending', state: String(entry.state ?? 'unknown'), ref: entry.ref ?? null };
}

export const sameBlob = (a, b) => typeof a === 'string' && a.length > 0 && a === b;

function apiHeaders(token, accept = 'application/vnd.github+json') {
  const headers = { Accept: accept, 'User-Agent': 'orca-japanese-pack-builder' };
  if (token) headers.Authorization = 'Bearer ' + token;
  return headers;
}

export async function fetchStatus(token = '') {
  const response = await fetch(
    'https://api.github.com/repos/' + LISTING_REPO + '/contents/status.json?ref=main',
    { headers: apiHeaders(token, 'application/vnd.github.raw'), signal: AbortSignal.timeout(60_000) },
  );
  if (!response.ok) throw new Error('status.json HTTP ' + response.status);
  return JSON.parse(await response.text());
}

export async function fetchMirrorSha(ref, token = '') {
  const response = await fetch(
    'https://api.github.com/repos/' + MIRROR_REPO + '/contents/locales/ja.json?ref=' + encodeURIComponent(ref),
    { headers: apiHeaders(token), signal: AbortSignal.timeout(60_000) },
  );
  if (!response.ok) throw new Error('mirror file HTTP ' + response.status);
  const body = await response.json();
  if (typeof body?.sha !== 'string') throw new Error('mirror file has no blob sha');
  return body.sha;
}

export async function waitForListing({
  version,
  blob,
  waitSeconds = 5400,
  intervalSeconds = 600,
  token = '',
  getStatus = fetchStatus,
  getMirrorSha = fetchMirrorSha,
  sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  now = Date.now,
  log = console.log,
}) {
  const deadline = now() + Math.max(0, waitSeconds) * 1000;
  let lastEntry = null;
  let lastError = null;
  for (;;) {
    try {
      const status = await getStatus(token);
      lastEntry = listingEntry(status);
      const classified = classifyListing(lastEntry, version);
      log('listing: ' + classified.kind
        + (classified.state && classified.state !== classified.kind ? ' state=' + classified.state : '')
        + (lastEntry?.ref ? ' ' + lastEntry.ref : ''));
      if (classified.kind === 'failed') {
        return { ok: false, state: classified.state, ref: lastEntry?.ref ?? null,
          reason: 'listing state is ' + classified.state, notes: classified.notes };
      }
      if (classified.kind === 'listed') {
        // 掲載一覧の ref は短い形（v0.2.10）で、mirror のタグは旧形の名前のことがある。
        // 名前空間つきの候補から順に引き、blob が食い違ったら次の候補へ進む。どれか一致すれば
        // ok、全部食い違えば理由つきで失敗する（名前空間なしのタグが別プラグインを指していても、
        // そこで打ち切らない）。
        const mismatched = [];
        for (const ref of mirrorRefs(version, lastEntry?.ref)) {
          let sha;
          try {
            sha = await getMirrorSha(ref, token);
          } catch (error) {
            lastError = error;
            continue;
          }
          if (sameBlob(sha, blob)) {
            return { ok: true, state: 'listed', ref: lastEntry.ref, mirrorRef: ref, blob: sha };
          }
          mismatched.push({ ref, sha });
        }
        if (mismatched.length > 0) {
          lastError = new Error('mirror blob does not match ' + blob + ' for any ref ('
            + mismatched.map((item) => item.ref + '=' + item.sha).join(', ') + ')');
        }
      } else {
        // 掲載一覧が listed でも、指しているのが別の版なら「この版」ではない。
        lastError = lastEntry?.state === 'listed' && lastEntry.ref
          ? new Error('listed ref ' + lastEntry.ref + ' is not version ' + version)
          : null;
      }
    } catch (error) {
      lastError = error;
    }
    if (now() >= deadline) {
      return { ok: false, state: lastEntry?.state ?? 'timeout', ref: lastEntry?.ref ?? null,
        reason: lastError ? String(lastError.message || lastError) : 'listing was not confirmed before the timeout' };
    }
    await sleep(Math.min(intervalSeconds * 1000, Math.max(0, deadline - now())));
  }
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log('node tools/listing.mjs --version <pack version> [--tag v<version>] [--blob <sha>] '
        + '[--wait-seconds 5400] [--interval-seconds 600] [--report <file>]');
      process.exit(0);
    }
    if (!arg.startsWith('--')) throw new Error('Unknown argument: ' + arg);
    const value = argv[++i];
    if (value === undefined) throw new Error('Missing value for ' + arg);
    args[arg.slice(2)] = value;
  }
  return args;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (!args.version) throw new Error('Specify --version');
    const tag = args.tag || 'v' + args.version;
    const blob = args.blob || execFileSync('git', ['rev-parse', tag + ':locales/ja.json'],
      { encoding: 'utf8' }).trim();
    const result = await waitForListing({
      version: args.version,
      blob,
      waitSeconds: Number(args['wait-seconds'] ?? 5400),
      intervalSeconds: Number(args['interval-seconds'] ?? 600),
      token: process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '',
    });
    const lines = [
      '## 掲載確認', '',
      `- 結果：${result.ok ? '掲載済み' : '確認できませんでした'}`,
      `- state：${result.state}`,
      result.ref ? `- ref：${result.ref}` : '',
      result.mirrorRef ? `- mirror の ref：${result.mirrorRef}` : '',
      result.blob ? `- mirror の blob：${result.blob}` : '',
      result.reason ? `- 理由：${result.reason}` : '',
      ...(result.notes ?? []).map((note) => `- note：${note}`),
      '',
    ].filter((line) => line !== '');
    const markdown = lines.join('\n') + '\n';
    if (args.report) {
      fs.mkdirSync(path.dirname(path.resolve(args.report)), { recursive: true });
      fs.writeFileSync(args.report, markdown);
    }
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    console.error('Listing check failed: ' + error.message);
    process.exitCode = 2;
  }
}
