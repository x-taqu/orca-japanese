#!/usr/bin/env node
// When the verifier reports critical translations, give the fixer one more chance on just those
// keys, rebuild the pack with the updated dictionary, and re-verify only those keys. One retry,
// a small key cap, and no text in logs. If the retry is not clear, the report stays critical and
// the final check stops the run as before.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const MAX_RETRY_KEYS = 20;

const readJson = (file, fallback = null) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return fallback; }
};
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
};

export function retryKeys(report, changed, max = MAX_RETRY_KEYS) {
  const changedSet = new Set(Array.isArray(changed) ? changed : []);
  const keys = [...new Set((Array.isArray(report?.critical) ? report.critical : [])
    .map((item) => item?.key).filter((key) => typeof key === 'string' && changedSet.has(key)))];
  return { keys: keys.slice(0, max), total: keys.length, tooMany: keys.length > max };
}

export function mergeVerify(original, retry, { keys, accepted }) {
  const merged = {
    ...original,
    firstModel: original.model ?? null,
    firstRequestedModel: original.requestedModel ?? null,
    firstFallback: original.fallback === true,
    retried: {
      keys: keys.length, accepted, status: retry.status,
      model: retry.model ?? null, fallback: retry.fallback === true,
    },
  };
  if (retry.status === 'clear') {
    merged.status = 'clear';
    merged.critical = [];
    delete merged.reason;
    merged.checked = original.checked;
    merged.retryChecked = retry.checked;
    merged.model = retry.model ?? original.model;
    merged.requestedModel = retry.requestedModel ?? original.requestedModel;
    merged.fallback = retry.fallback === true;
  } else {
    merged.status = retry.status === 'failed' ? 'failed' : 'critical';
    merged.critical = Array.isArray(retry.critical) ? retry.critical : [];
    merged.reason = retry.status === 'noop' ? '再確認の対象が0件' : retry.reason;
    merged.checked = original.checked;
    merged.retryChecked = retry.checked;
    merged.model = retry.model ?? original.model;
    merged.requestedModel = retry.requestedModel ?? original.requestedModel;
    merged.fallback = retry.fallback === true;
  }
  return merged;
}

export function buildArgs({ app, prBase, prBody }) {
  const args = [
    'tools/build.mjs', '--orca-dir', app, '--out', '.', '--no-translate', '--pr-body', prBody,
    // The retry rebuilds only to apply dictionary fixes. Without the first build's record,
    // PR body numbers and the English-left list silently switch to the post-retry counts and
    // stop matching check 4 (which uses --translated-info).
    '--report-info', 'work/build-info-translated.json',
  ];
  if (prBase) args.push('--pr-base', prBase);
  return args;
}

function run(args) {
  execFileSync(process.execPath, args, { cwd: process.cwd(), stdio: 'inherit', env: process.env });
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log('node tools/retry.mjs --app app --verify work/verify-report.json '
        + '--changed work/changed.json --ja locales/ja.json --en work/en.json '
        + '[--machine translations/machine.ja.json] [--dictionary translations/dictionary.ja.json] '
        + '[--pr-body work/pr-body.md] [--pr-base <sha>] [--fix work/fix-report.json] '
        + '[--out work/verify-report.json] [--max-keys 20]');
      process.exit(0);
    }
    if (!arg.startsWith('--')) throw new Error('Unknown argument: ' + arg);
    const value = argv[++i];
    if (value === undefined) throw new Error('Missing value for ' + arg);
    args[arg.slice(2)] = value;
  }
  args.verify = args.verify || 'work/verify-report.json';
  args.changed = args.changed || 'work/changed.json';
  args.ja = args.ja || 'locales/ja.json';
  args.en = args.en || 'work/en.json';
  args.machine = args.machine || 'translations/machine.ja.json';
  args.dictionary = args.dictionary || 'translations/dictionary.ja.json';
  args.fix = args.fix || 'work/fix-report.json';
  args.out = args.out || args.verify;
  args.prBody = args['pr-body'] || 'work/pr-body.md';
  args.prBase = args['pr-base'] || '';
  args.maxKeys = Number(args['max-keys'] || MAX_RETRY_KEYS);
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const report = readJson(args.verify, null);
  if (!report || report.status !== 'critical') return;
  const changed = readJson(args.changed, []);
  const { keys, total, tooMany } = retryKeys(report, changed, args.maxKeys);
  if (keys.length === 0 || tooMany) {
    const merged = {
      ...report,
      retried: { keys: tooMany ? total : keys.length, accepted: 0, status: 'critical', model: null, fallback: false },
      reason: tooMany
        ? 'critical keys ' + total + ' exceed the retry limit of ' + args.maxKeys
        : 'no critical key is in changed.json',
    };
    writeJson(args.out, merged);
    console.log('Retry skipped: ' + merged.reason);
    return;
  }
  if (!args.app) throw new Error('Specify --app');

  const keysFile = 'work/retry-keys.json';
  writeJson(keysFile, keys);
  let retryFix;
  try {
    run(['tools/review.mjs', '--mode', 'fix', '--app', args.app,
      '--machine', args.machine, '--dictionary', args.dictionary,
      '--current-ja', args.ja, '--changed', keysFile, '--keys', keysFile,
      '--critical', args.verify, '--report', 'work/fix-retry.json']);
    retryFix = readJson('work/fix-retry.json', { accepted: [], rejected: [], requested: 0 });
  } catch (error) {
    const merged = { ...report, status: 'failed', reason: 'retry fix failed: ' + String(error.message || error).slice(0, 180) };
    writeJson(args.out, merged);
    console.log('Retry fix failed');
    return;
  }
  if ((retryFix.accepted ?? []).length === 0) {
    const merged = mergeVerify(report, { status: 'critical', critical: report.critical, reason: 'no retry fix was accepted' },
      { keys, accepted: 0 });
    writeJson(args.out, merged);
    console.log('Retry made no accepted fixes');
    return;
  }

  try {
    run(buildArgs({ app: args.app, prBase: args.prBase, prBody: args.prBody }));
  } catch (error) {
    const merged = { ...report, status: 'failed', reason: 'retry build failed: ' + String(error.message || error).slice(0, 180) };
    writeJson(args.out, merged);
    console.log('Retry build failed');
    return;
  }

  let retryVerify;
  try {
    run(['tools/review.mjs', '--mode', 'verify', '--ja', args.ja, '--en', args.en,
      '--changed', keysFile, '--keys', keysFile, '--dictionary', args.dictionary,
      '--report', 'work/verify-retry.json']);
    retryVerify = readJson('work/verify-retry.json', { status: 'failed', reason: 'retry verify report missing' });
  } catch (error) {
    retryVerify = { status: 'failed', reason: String(error.message || error).slice(0, 180) };
  }

  const merged = mergeVerify(report, retryVerify, { keys, accepted: retryFix.accepted.length });
  writeJson(args.out, merged);

  const originalFix = readJson(args.fix, { accepted: [], rejected: [], requested: 0 });
  const accepted = new Map();
  for (const item of [...(originalFix.accepted ?? []), ...(retryFix.accepted ?? [])]) {
    if (item && typeof item.key === 'string') accepted.set(item.key, item);
  }
  writeJson(args.fix, {
    ...originalFix,
    accepted: [...accepted.values()],
    rejected: [...(originalFix.rejected ?? []), ...(retryFix.rejected ?? [])],
    requested: (originalFix.requested ?? 0) + (retryFix.requested ?? 0),
    model: retryFix.model ?? originalFix.model,
    fallback: retryFix.fallback === true,
    retried: { keys: keys.length, accepted: retryFix.accepted.length, status: retryVerify.status },
  });
  console.log('Retry: ' + keys.length + ' critical key(s), ' + retryFix.accepted.length
    + ' fix(es), verify ' + retryVerify.status);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error('Retry failed: ' + error.message);
    process.exitCode = 1;
  }
}
