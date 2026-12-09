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

export const expectedRef = (version) => 'refs/tags/' + PACK_REPO + '/' + version;

export function listingEntry(status, repo = PACK_REPO) {
  return status?.repos?.[repo] ?? null;
}

// listed means the exact tag; held/rejected are terminal failures; anything else is pending.
export function classifyListing(entry, version) {
  if (!entry) return { kind: 'pending', state: 'missing' };
  if (entry.state === 'held' || entry.state === 'rejected') {
    return { kind: 'failed', state: entry.state, notes: Array.isArray(entry.notes) ? entry.notes : [] };
  }
  if (entry.state === 'listed' && entry.ref === expectedRef(version)) {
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
      log('listing: ' + classified.state + (lastEntry?.ref ? ' ' + lastEntry.ref : ''));
      if (classified.kind === 'failed') {
        return { ok: false, state: classified.state, ref: lastEntry?.ref ?? null,
          reason: 'listing state is ' + classified.state, notes: classified.notes };
      }
      if (classified.kind === 'listed') {
        try {
          const mirror = await getMirrorSha(expectedRef(version), token);
          if (sameBlob(mirror, blob)) {
            return { ok: true, state: 'listed', ref: lastEntry.ref, blob: mirror };
          }
          lastError = new Error('mirror blob ' + mirror + ' does not match ' + blob);
        } catch (error) {
          lastError = error;
        }
      } else {
        lastError = null;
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
