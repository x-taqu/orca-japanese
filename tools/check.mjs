#!/usr/bin/env node
// Deterministic checks for a Japanese pack update. All of them must pass before a merge.
// The checks run without DeepL or Gemini keys; only the public GitHub API is read.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBuiltinJapanese, readOrcaCatalogs, readPackRules, removedBreakdown, builtinAuditKeys, builtinJapaneseAudit, builtinJapaneseProblems, NOT_JAPANESE_LIMIT } from './build.mjs';
import { preservesFormat } from './deepl.mjs';
import { escapeMarkdown } from './markdown.mjs';
import { expectedRef, refMatchesVersion } from './listing.mjs';

const MAX_JA_BYTES = 2_600_000;
const MAX_FIXES = 50;
// Measured on 1.4.295 -> 1.4.301: 34 of 1,972 machine entries (1.72%) over 6 releases. A single
// patch may churn 50 entries; the allowance grows by patch gap and stops at 100 entries. The
// judge is the count only: the machine cache shrinks as Orca ships its own Japanese, so the
// same absolute churn is a growing share of a smaller cache. A ratio limit would tighten by
// itself and stop a normal release (owner decision, 1.4.308: 1,788 removals of 2,210 = 80.9%).
const MAX_REMOVED_PER_VERSION = 50;
const MAX_REMOVED_ABSOLUTE_CAP = 100;
const MAX_REMOVED_VERSIONS = 3;
const MAX_ENKEY_DROP_RATIO = 0.02;
const MAX_DEEPL_KEYS = 1000;
const MAX_DEEPL_CHARS = 100_000;

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.icns', '.bmp', '.tiff',
  '.woff', '.woff2', '.ttf', '.otf', '.eot', '.mp3', '.mp4', '.webm', '.wav', '.ogg',
  '.pdf', '.zip', '.gz', '.7z', '.bz2', '.xz', '.dll', '.exe', '.node', '.wasm',
  '.pak', '.bin', '.dat', '.db', '.so', '.dylib', '.pfx', '.p12', '.jar', '.class',
  '.o', '.a', '.lib', '.msi', '.dmg', '.crx', '.blob', '.snapshot',
]);
const KEY_CHAR = /[A-Za-z0-9_.$-]/;
// Short sources ("terminal", "host") occur all over the app and would always look residual.
// The main catalog is searched for the English source; longer strings identify a missed entry.
const MIN_RESIDUAL_SOURCE_LENGTH = 10;

function parseArgs(argv) {
  const args = { only: null };
  const options = new Map([
    ['--work', 'work'], ['--base', 'base'], ['--version', 'version'], ['--app', 'app'], ['--en', 'en'],
    ['--record', 'record'], ['--review', 'review'], ['--verify', 'verify'], ['--repo', 'repo'],
    ['--status-file', 'statusFile'], ['--prs-file', 'prsFile'], ['--current-pr', 'currentPr'],
    ['--gitleaks', 'gitleaks'], ['--report', 'report'], ['--only', 'only'],
    ['--expect-main', 'expectMain'], ['--info', 'info'],
    ['--translated-info', 'translatedInfo'], ['--final-info', 'finalInfo'],
  ]);
  const flags = new Set(['--skip-network', '--skip-gitleaks', '--json']);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log('node tools/check.mjs --base origin/main [--only 1,2,3] [--json]');
      process.exit(0);
    }
    if (flags.has(arg)) args[arg.slice(2)] = true;
    else if (options.has(arg) && argv[i + 1] !== undefined) args[options.get(arg)] = argv[++i];
    else throw new Error('Unknown option: ' + arg);
  }
  args.work = path.resolve(args.work || process.cwd());
  args.base = args.base || 'origin/main';
  return args;
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const flatten = (catalog, prefix = '', out = {}) => {
  for (const [key, value] of Object.entries(catalog)) {
    const dotted = prefix ? prefix + '.' + key : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) flatten(value, dotted, out);
    else out[dotted] = value;
  }
  return out;
};
const git = (work, args) => execFileSync('git', args, { cwd: work, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });

// 確かめ役が「重大」と言った項目を、checks.md の1行に収まる「キー・訳・理由」にする。
// 訳は確かめ役が見た値（item.japanese）を優先し、無ければ work/locales/ja.json から引く。
// 訳と理由は Gemini と公開アプリ由来の自由文で、checks.md はそのまま公開 Issue に入るので、
// report.mjs と同じく Markdown を無害化してから載せる（キーは変更しない）。
export function describeCritical(items, ja) {
  const oneLine = (value, limit) => escapeMarkdown(String(value ?? '').replace(/\s+/g, ' ').slice(0, limit));
  const shown = (Array.isArray(items) ? items : []).slice(0, 3).map((item) => {
    const raw = typeof item.japanese === 'string' ? item.japanese : ja?.[item.key];
    const translation = typeof raw === 'string' ? '「' + oneLine(raw, 40) + '」' : '';
    const problem = oneLine(item.problem, 120);
    return String(item.key) + translation + (problem ? '：' + problem : '');
  });
  if (Array.isArray(items) && items.length > shown.length) shown.push('ほか' + (items.length - shown.length) + '件');
  return shown.join(' / ');
}

// 掲載一覧の ref が「前の版」を指しているか。旧形（refs/tags/<owner>/<repo>/<version>）と
// 新形（v<version>）のどちらでも同じ版として扱う。別の版（v0.2.1 と v0.2.10 など）は一致にしない。
export function listedRefProblems(entry, previous) {
  const problems = [];
  if (entry?.state !== 'listed') problems.push('previous state=' + entry?.state);
  const ref = String(entry?.ref ?? '');
  if (previous && !refMatchesVersion(ref, previous)) {
    problems.push('listed ref is ' + (ref || 'missing') + ', expected ' + previous
      + ' (v' + previous + ' or ' + expectedRef(previous) + ')');
  }
  return problems;
}

function apiBase() {
  return process.env.GITHUB_API_URL || 'https://api.github.com';
}

async function github(url) {
  const headers = { 'User-Agent': 'orca-japanese-pack-builder', Accept: 'application/vnd.github+json' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = 'Bearer ' + process.env.GITHUB_TOKEN;
  const response = await fetch(url.startsWith('http') ? url : apiBase() + url, {
    headers, signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error('GitHub HTTP ' + response.status + ' for ' + url);
  return response;
}

function changedPaths(work, base) {
  const tracked = git(work, ['diff', '--name-only', base]).split('\n').filter(Boolean);
  const untracked = git(work, ['ls-files', '--others', '--exclude-standard']).split('\n').filter(Boolean);
  // Scratch folders hold the downloaded app and run records; they are never part of the pack.
  const scratch = (file) => file === 'work' || file.startsWith('work/')
    || file === 'app' || file.startsWith('app/');
  return [...new Set([...tracked, ...untracked])].filter((file) => !scratch(file)).sort();
}

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function parseVersion(text) {
  const match = String(text).match(/^(\d+)\.(\d+)\.(\d+)$/);
  return match ? match.slice(1).map(Number) : null;
}

// Update PRs used to start with "Orca X"; the short name is now "日本語パック X".
// Keep both so an old PR still blocks a newer run.
export function updatePrVersion(title) {
  return String(title).match(/(?:Orca|日本語パック)\s*v?(\d+\.\d+\.\d+)/)?.[1] ?? '';
}

// How many patch releases were skipped between the recorded pack (base) and this build.
// Only same major.minor versions are compared; anything else (or a missing record) is
// treated as a single-version change, which keeps the strict 50 limit.
// `strict` is used when a removed key can still be found in the extracted app; that looks like
// an extraction miss, so the widened allowance is not applied no matter how old the base is.
export function removedLimits({ previousVersion, version, strict = false } = {}) {
  const previous = parseVersion(previousVersion ?? '');
  const current = parseVersion(version ?? '');
  let gap = 1;
  if (previous && current && previous[0] === current[0] && previous[1] === current[1]) {
    gap = Math.max(1, current[2] - previous[2]);
  }
  const versions = strict ? 1 : Math.min(gap, MAX_REMOVED_VERSIONS);
  return {
    gap,
    versions,
    strict,
    absolute: strict ? MAX_REMOVED_PER_VERSION
      : Math.min(MAX_REMOVED_PER_VERSION * versions, MAX_REMOVED_ABSOLUTE_CAP),
  };
}

// 件数だけで判定する。割合は見ない（キャッシュが小さくなっても上限を変えないため）。
// previousCount は記録用で、判定には使わない。
export function removedProblems({ removed, previousCount, previousVersion, version, strict = false }) {
  const limits = removedLimits({ previousVersion, version, strict });
  const problems = [];
  const scale = limits.strict ? '（取り出し漏れの疑い・1版基準）'
    : limits.versions > 1 ? '（' + limits.versions + '版分）' : '';
  if (removed > limits.absolute) {
    problems.push('removed=' + removed + ' > ' + limits.absolute + scale);
  }
  return { problems, limits };
}

function isScannable(file) {
  return !BINARY_EXTENSIONS.has(path.extname(file).toLowerCase());
}

function containsBounded(text, key) {
  let at = text.indexOf(key);
  while (at !== -1) {
    const before = at === 0 ? '' : text[at - 1];
    const after = at + key.length >= text.length ? '' : text[at + key.length];
    if (!KEY_CHAR.test(before) && !KEY_CHAR.test(after)) return true;
    at = text.indexOf(key, at + 1);
  }
  return false;
}

function containsSource(text, source) {
  if (typeof source !== 'string' || source.length < MIN_RESIDUAL_SOURCE_LENGTH) return false;
  return text.includes(JSON.stringify(source));
}

function isMainCatalogFile(file) {
  return /^en-.*\.json$/i.test(path.basename(file));
}

// A key that vanished from the parsed catalog but is still present in the extracted app points
// to an extraction miss. Renderer defaults keep the key name in JS, while the main catalog is
// nested JSON, so its keys never appear as "a.b.c". Search the key name everywhere and the
// English source in the raw en-*.json catalogs; a source found under another key is a rename,
// and treating it as strict is safe. Reading a file can fail; then `scanned` stays false and the
// caller keeps the strict limit.
export function findResiduals(appDir, entries) {
  const wanted = (Array.isArray(entries) ? entries : [])
    .filter((entry) => entry && typeof entry.key === 'string' && entry.key.length > 0)
    .map((entry) => ({ key: entry.key, source: typeof entry.source === 'string' ? entry.source : '' }));
  const result = { checked: wanted.length, found: [], files: 0, scanned: wanted.length === 0 };
  if (!appDir || wanted.length === 0 || !fs.existsSync(appDir)) return result;
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      let stat;
      try { stat = fs.statSync(full); } catch { result.scanned = false; continue; }
      if (stat.isDirectory()) walk(full);
      else if (stat.isFile() && isScannable(full)) files.push(full);
    }
  };
  try { walk(path.resolve(appDir)); } catch { result.scanned = false; return result; }
  if (files.length === 0) { result.scanned = false; return result; }
  result.scanned = true;
  result.files = files.length;
  const found = new Set();
  for (const file of files) {
    let text;
    try { text = fs.readFileSync(file).toString('latin1'); } catch { result.scanned = false; continue; }
    const sourceFile = isMainCatalogFile(file);
    for (const entry of wanted) {
      if (found.has(entry.key)) continue;
      if (containsBounded(text, entry.key) || (sourceFile && containsSource(text, entry.source))) {
        found.add(entry.key);
      }
    }
    if (found.size === wanted.length) break;
  }
  result.found = [...found];
  return result;
}

// Extraction can also fail in a way that drops English strings that were never machine
// translated. A large drop in the main catalog count is a second signal, independent of #3
// (which compares against the same parsed catalog).
export function enKeyProblems({ baseInfo, info } = {}) {
  const base = Number(baseInfo?.enKeys);
  const now = Number(info?.enKeys);
  if (!Number.isFinite(base) || base <= 0 || !Number.isFinite(now)) return [];
  const floor = Math.floor(base * (1 - MAX_ENKEY_DROP_RATIO));
  if (now < floor) return ['enKeys ' + now + ' < ' + floor + '（2%超の減少）'];
  return [];
}

// Check #3 against the final locales/ja.json itself, not only against the build numbers.
// Every English string (renderer defaults + main catalog) that is not protected must exist
// as a non-empty, format-preserving Japanese string. A missing, empty or English-only pack
// is therefore stopped instead of being reported as complete by stale counters.
export function catalogProblems({ en, ja, rules }) {
  const problems = [];
  const missing = [];
  const empty = [];
  const invalid = [];
  if (!rules || typeof rules.isProtected !== 'function' || typeof rules.accepts !== 'function') {
    return {
      problems: ['coverage rules unavailable; cannot tell protected keys from translatable keys'],
      missing, empty, invalid,
    };
  }
  const flat = flatten(ja);
  for (const [key, source] of Object.entries(en ?? {})) {
    if (typeof source !== 'string' || source.length === 0) continue;
    if (rules.isProtected(key)) continue;
    const value = flat[key];
    if (value === undefined) { missing.push(key); continue; }
    if (typeof value !== 'string' || value.trim().length === 0) { empty.push(key); continue; }
    if (!preservesFormat(source, value) || !rules.accepts(value, source)) invalid.push(key);
  }
  const examples = (keys) => keys.slice(0, 3).join(', ');
  if (missing.length > 0) problems.push(missing.length + ' keys missing from ja.json (e.g. ' + examples(missing) + ')');
  if (empty.length > 0) problems.push(empty.length + ' empty translations (e.g. ' + examples(empty) + ')');
  if (invalid.length > 0) problems.push(invalid.length + ' invalid translations (e.g. ' + examples(invalid) + ')');
  return { problems, missing, empty, invalid };
}

// 「内蔵の日本語で足りる」ようになった分を、build の記録と取得物の両方から確かめる。
// 値が英語のまま残っていれば止める。件数が記録と取得物で食い違うときも止める
// （古い記録や別の版の build-info を、そのまま信じないため）。
function builtinJapaneseCheck({ work, info, baseMachine, en, rules, builtin, cache, basePack = null }) {
  const problems = [];
  const recorded = info?.builtinJapanese ?? null;
  let recomputed = null;
  if (baseMachine && en && rules && builtin) {
    let currentMachine = null;
    try { currentMachine = readJson(path.join(work, 'translations', 'machine.ja.json')); } catch { /* 記録だけでも判定する */ }
    if (currentMachine) {
      const dictionary = (() => {
        try { return readJson(path.join(work, 'translations', 'dictionary.ja.json')); } catch { return {}; }
      })();
      const { breakdown, keys } = builtinAuditKeys({
        previous: baseMachine, candidateKeys: new Set(Object.keys(currentMachine)), en, builtin, dictionary, rules,
        // build と同じく、前の版のパックに無い新しいキーも監査する。
        basePack,
      });
      recomputed = {
        breakdown,
        audit: builtinJapaneseAudit(keys.map((key) => ({ key, english: en[key], value: builtin[key] }))),
      };
    }
  }
  const audit = recomputed?.audit ?? (recorded
    ? { checked: Number(recorded.checked), japanese: Number(recorded.japanese),
      notJapanese: Number(recorded.notJapanese), englishLeft: Number(recorded.englishLeft),
      englishLeftSample: recorded.englishLeftSample }
    : null);
  if (!recorded && !recomputed) problems.push('内蔵の日本語の確認記録がありません');
  problems.push(...builtinJapaneseProblems(audit));
  if (recomputed && Number.isFinite(Number(recorded?.checked))
    && Number(recorded.checked) !== recomputed.audit.checked) {
    problems.push('内蔵で足りる件数が記録と取得物で違います（記録 ' + recorded.checked
      + ' / 取得物 ' + recomputed.audit.checked + '）');
  }
  if (recomputed && Number.isFinite(Number(recorded?.englishLeft))
    && Number(recorded.englishLeft) !== recomputed.audit.englishLeft.length) {
    problems.push('内蔵の訳が英語のままの件数が記録と取得物で違います（記録 ' + recorded.englishLeft
      + ' / 取得物 ' + recomputed.audit.englishLeft.length + '）');
  }
  if (recomputed && Number.isFinite(Number(recorded?.allowedEnglish))
    && Number(recorded.allowedEnglish) !== recomputed.audit.allowedEnglish.length) {
    problems.push('内蔵の英語許容件数が記録と取得物で違います（記録 ' + recorded.allowedEnglish
      + ' / 取得物 ' + recomputed.audit.allowedEnglish.length + '）');
  }
  // 上限は、この数で判定する。記録と取得物で食い違えば、そのまま信じない。
  if (recomputed && Number.isFinite(Number(recorded?.notJapanese))
    && Number(recorded.notJapanese) !== recomputed.audit.notJapanese.length) {
    problems.push('内蔵の値が日本語でない件数が記録と取得物で違います（記録 ' + recorded.notJapanese
      + ' / 取得物 ' + recomputed.audit.notJapanese.length + '）');
  }
  const count = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
  const checked = recomputed ? recomputed.audit.checked : count(recorded?.checked, null);
  const notJapanese = recomputed ? recomputed.audit.notJapanese.length : count(recorded?.notJapanese, null);
  const englishLeft = recomputed ? recomputed.audit.englishLeft.length : count(recorded?.englishLeft, null);
  const allowedEnglish = recomputed ? recomputed.audit.allowedEnglish.length : count(recorded?.allowedEnglish, 0);
  const breakdown = recomputed?.breakdown ?? null;
  const supported = breakdown ? breakdown.builtin.length : count(cache?.builtinCovered, null);
  const protectedCount = breakdown ? breakdown.protected.length : count(cache?.removedProtected, null);
  const englishGoneCount = breakdown ? breakdown.englishGone.length : count(cache?.removedEnglishGone, null);
  return {
    problems,
    detail: (checked === null ? '内蔵の日本語：記録なし' : '内蔵の値が日本語でない '
      + (notJapanese ?? '?') + '/' + checked + '（上限 ' + NOT_JAPANESE_LIMIT + '、英文が残る '
      + (englishLeft ?? '?') + '、理由つき許容 ' + (allowedEnglish ?? 0) + '）'),
    counts: supported === null ? null : '内蔵で足りる ' + supported
      + (protectedCount === null ? '' : '・保護 ' + protectedCount)
      + (englishGoneCount === null ? '' : '・英語に無い ' + englishGoneCount),
  };
}

export async function runChecks(args) {
  const work = args.work;
  const results = [];
  const only = args.only ? new Set(args.only.split(',').map((value) => value.trim())) : null;
  const enabled = (id) => !only || only.has(String(id));
  const readInfo = (file) => {
    try { return readJson(file); } catch { return null; }
  };
  // Check #3 must judge the final product (after the Gemini fixes and the second build),
  // while check #4 measures what DeepL did in the first build. Keep the two records apart.
  const finalInfo = readInfo(args.finalInfo || path.join(work, 'translations', 'build-info.json'));
  const info = readInfo(args.translatedInfo || args.info) || finalInfo;
  const manifest = (() => {
    try { return readJson(path.join(work, 'orca-plugin.json')); } catch { return null; }
  })();
  const version = (args.version || finalInfo?.orcaVersion || info?.orcaVersion || '').replace(/^v/, '');
  // Check 6 is also used on its own; do not require git metadata for unrelated checks.
  const changed = enabled(2) ? changedPaths(work, args.base) : [];
  const en = (() => {
    try {
      if (args.en) return flatten(readJson(args.en));
      if (args.app) return flatten(readOrcaCatalogs({ orcaDir: args.app }).en);
    } catch { /* reported by the relevant check */ }
    return null;
  })();
  const rules = args.rules ?? (() => {
    if (!args.app) return null;
    try { return readPackRules({ orcaDir: args.app }); } catch { return null; }
  })();
  // `--app` があれば内蔵の日本語カタログも読む。読めない (undefined) は止める材料にする。
  const builtin = (() => {
    if (args.builtin && typeof args.builtin === 'object') return args.builtin;
    if (!args.app) return null;
    try { return readBuiltinJapanese({ orcaDir: args.app }).builtin; } catch { return undefined; }
  })();

  // 1. The downloaded package matches latest.yml and the release version.
  if (enabled(1)) {
    let ok = false;
    let detail = 'fetch record missing';
    try {
      const record = readJson(args.record || path.join(work, 'work', 'fetch-record.json'));
      detail = 'version ' + record.version + ', sha512 ' + String(record.sha512).slice(0, 12) + '…';
      ok = record.verified === true && record.version === version
        && typeof record.sha512 === 'string' && record.sha512.length > 0
        && record.sha512 === record.latestSha512
        && Number.isSafeInteger(record.size) && record.size > 0 && record.size === record.latestSize;
      if (!ok) detail += ' (does not match latest.yml)';
    } catch (error) {
      detail = String(error.message || error).slice(0, 200);
    }
    results.push({ id: 1, title: '取得', ok, detail });
  }

  // 2. Only locales/ja.json, README.md, orca-plugin.json and translations/ may change.
  if (enabled(2)) {
    let ok = true;
    const problems = [];
    for (const file of changed) {
      const allowed = file === 'locales/ja.json' || file === 'README.md' || file === 'orca-plugin.json'
        || file.startsWith('translations/');
      if (!allowed) { ok = false; problems.push(file); }
    }
    let versionOk = true;
    if (manifest) {
      try {
        const before = JSON.parse(git(work, ['show', args.base + ':orca-plugin.json']));
        const after = JSON.parse(JSON.stringify(manifest));
        const beforeVersion = parseVersion(before.version);
        const afterVersion = parseVersion(after.version);
        const { version: _a, ...afterRest } = after;
        const { version: _b, ...beforeRest } = before;
        const sameManifest = deepEqual(afterRest, beforeRest);
        // A pack that ships new content must bump the version by one. A version-only
        // manifest change (nothing published changed, e.g. a force re-run) may keep it.
        // build-info.json changes on every build, so it does not by itself count as content.
        const packTouched = changed.some((file) => file === 'locales/ja.json'
          || file === 'README.md'
          || (file.startsWith('translations/') && file !== 'translations/build-info.json'));
        versionOk = Boolean(beforeVersion && afterVersion) && sameManifest
          && ((afterVersion[0] === beforeVersion[0] && afterVersion[1] === beforeVersion[1]
            && afterVersion[2] === beforeVersion[2] + 1)
          || (!packTouched && deepEqual(beforeVersion, afterVersion)));
        if (!versionOk) problems.push('orca-plugin.json version is not +1');
      } catch (error) {
        versionOk = false;
        problems.push('orca-plugin.json unreadable: ' + String(error.message || error).slice(0, 120));
      }
    } else {
      versionOk = false;
      problems.push('orca-plugin.json missing');
    }
    results.push({ id: 2, title: '対象ファイル', ok: ok && versionOk,
      detail: problems.length ? problems.join(', ') : changed.length + ' files' });
  }

  // 3. The final ja.json is valid, complete, and keeps every placeholder and tag.
  if (enabled(3)) {
    let ok = true;
    const problems = [];
    let ja = null;
    try {
      ja = readJson(path.join(work, 'locales', 'ja.json'));
    } catch (error) {
      problems.push('ja.json is not valid JSON: ' + String(error.message || error).slice(0, 120));
    }
    if (ja) {
      const meta = finalInfo ?? info;
      if (meta?.missing !== 0) problems.push('missing=' + meta?.missing);
      if (meta?.missingMain !== 0) problems.push('missingMain=' + meta?.missingMain);
      if (meta?.coveragePercent !== 100) problems.push('coverage=' + meta?.coveragePercent);
      if (!en) {
        ok = false;
        problems.push('English catalog unavailable; cannot compare placeholders');
      } else {
        // The final file is compared key by key against every English string, including the
        // renderer defaults (rendererEn). This catches a truncated/empty final ja.json even
        // when the build-info counters were measured before the last rebuild.
        const structural = catalogProblems({ en, ja, rules });
        if (structural.problems.length > 0) {
          ok = false;
          problems.push(...structural.problems);
        }
      }
      if ((meta?.formatRejections ?? 0) > 5) problems.push('formatRejections=' + meta.formatRejections);
    } else {
      ok = false;
    }
    results.push({ id: 3, title: '翻訳', ok: ok && problems.length === 0,
      detail: problems.join(', ') || (finalInfo || info
        ? (finalInfo ?? info).translatedKeys + '/' + (finalInfo ?? info).enKeys + ' keys' : '') });
  }

  // 4. The amount of change stays close to an ordinary release.
  if (enabled(4)) {
    let ok = true;
    const problems = [];
    let detail = '';
    if (!info) {
      ok = false;
      problems.push('build-info.json missing');
    } else {
      const cache = info.machineCache ?? {};
      let previousCount = 0;
      let previousVersion = '';
      let baseInfo = null;
      let baseMachine = null;
      try {
        baseInfo = JSON.parse(git(work, ['show', args.base + ':translations/build-info.json']));
        previousVersion = baseInfo.orcaVersion ?? '';
      } catch { /* first build */ }
      try {
        baseMachine = JSON.parse(git(work, ['show', args.base + ':translations/machine.ja.json']));
        previousCount = Object.keys(baseMachine).length;
      } catch { /* first build */ }
      const removed = cache.removed ?? 0;
      // A machine key that is no longer in the parsed catalog but is still in the app points to
      // an extraction miss. Do not trust the version-gap allowance in that case.
      const vanished = baseMachine && en ? Object.keys(baseMachine).filter((key) => !Object.hasOwn(en, key)) : [];
      const residual = vanished.length > 0
        ? findResiduals(args.app, vanished.map((key) => ({ key, source: baseMachine[key]?.source })))
        : { checked: 0, found: [], files: 0, scanned: true };
      const strict = removed > 0 && (Boolean(baseMachine && en) === false
        || residual.found.length > 0 || residual.scanned === false);
      const removal = removedProblems({ removed, previousCount, previousVersion, version, strict });
      problems.push(...removal.problems);
      const enInfo = Number.isFinite(Number(finalInfo?.enKeys)) ? finalInfo : info;
      problems.push(...enKeyProblems({ baseInfo, info: enInfo }));
      const residualText = vanished.length === 0 ? 'residual none'
        : residual.found.length > 0 ? 'residual ' + residual.found.length + '/' + residual.checked
          + ' (e.g. ' + residual.found[0] + ')'
          : residual.scanned ? 'residual 0/' + residual.checked : 'residual unchecked';
      // 内蔵の日本語で足りる分を removed に数えない代わりに、その値が日本語か確かめる。
      if (builtin === undefined) problems.push('内蔵の日本語カタログを読めません');
      const builtinCheck = builtinJapaneseCheck({
        work, info, baseMachine, en, rules, builtin: builtin === undefined ? null : builtin, cache,
        basePack: (() => {
          try { return JSON.parse(git(work, ['show', args.base + ':locales/ja.json'])); } catch { return null; }
        })(),
      });
      problems.push(...builtinCheck.problems);
      if ((info.deeplTranslatedKeys ?? 0) > MAX_DEEPL_KEYS) problems.push('DeepL keys=' + info.deeplTranslatedKeys);
      if ((info.deeplBilledCharacters ?? 0) > MAX_DEEPL_CHARS) problems.push('DeepL chars=' + info.deeplBilledCharacters);
      let fixes = 0;
      try { fixes = readJson(args.review).accepted.length; } catch { /* no fix run */ }
      if (fixes > MAX_FIXES) problems.push('fixes=' + fixes);
      const limitsText = removal.limits.absolute + ' 件'
        + (removal.limits.versions > 1 ? ' for ' + removal.limits.versions + ' versions' : ' per version')
        + (removal.limits.strict ? ', strict' : '');
      detail = (problems.length > 0 ? problems.join(', ') + '; ' : '')
        + 'removed ' + removed + '/' + previousCount + ' (limit ' + limitsText + ')'
        + (builtinCheck.counts ? '; ' + builtinCheck.counts : '')
        + '; ' + builtinCheck.detail + '; ' + residualText;
    }
    results.push({ id: 4, title: '変化量', ok: ok && problems.length === 0,
      detail: detail || problems.join(', ') });
  }

  // 5. The published translation stays under the listing size that has worked.
  if (enabled(5)) {
    let ok = false;
    let detail = 'ja.json missing';
    try {
      const bytes = fs.statSync(path.join(work, 'locales', 'ja.json')).size;
      ok = bytes <= MAX_JA_BYTES;
      detail = bytes.toLocaleString('en-US') + ' bytes (limit ' + MAX_JA_BYTES.toLocaleString('en-US') + ')';
    } catch { /* keep missing */ }
    results.push({ id: 5, title: 'サイズ', ok, detail });
  }

  // 6. gitleaks finds nothing.
  if (enabled(6)) {
    let ok = false;
    let detail = '';
    if (args.skipGitleaks) {
      ok = true;
      detail = 'skipped on purpose';
    } else {
      const report = path.join(os.tmpdir(), 'ja-pack-gitleaks-' + process.pid + '.json');
      // app/ is the unpacked Orca app and work/ holds run artifacts; neither is published.
      // Scan from the repository root with a relative --source so gitleaks reports paths like
      // `app/...`, not `/home/runner/work/<repo>/<repo>/app/...`. An absolute path contains a
      // `work` segment on Actions runners, which made a broad allowlist hide every file.
      const config = path.join(os.tmpdir(), 'ja-pack-gitleaks-' + process.pid + '.toml');
      fs.writeFileSync(config, [
        '[extend]',
        'useDefault = true',
        '',
        '[allowlist]',
        "description = 'unpublished scratch folders'",
        'paths = [',
        "  '''^(?:\\./)?(?:app|work)/''',",
        ']',
        '',
      ].join('\n'));
      try {
        execFileSync(args.gitleaks || 'gitleaks',
          ['detect', '--source', '.', '--config', config, '--no-git',
            '--report-format', 'json', '--report-path', report, '--exit-code', '0'],
          { cwd: path.resolve(work), encoding: 'utf8', timeout: 300_000, stdio: 'pipe' });
        const findings = fs.existsSync(report) ? JSON.parse(fs.readFileSync(report, 'utf8')) : [];
        const count = Array.isArray(findings) ? findings.length : 0;
        ok = count === 0;
        detail = count + ' findings' + (count ? ': ' + findings.map((item) => item.RuleID).slice(0, 3).join(', ') : '');
      } catch (error) {
        detail = 'gitleaks could not run: ' + String(error.message || error).slice(0, 160);
      } finally {
        fs.rmSync(report, { force: true });
        fs.rmSync(config, { force: true });
      }
    }
    results.push({ id: 6, title: 'gitleaks', ok, detail });
  }

  // 7. The previous version is listed, no same-kind PR is open, main has not moved.
  if (enabled(7)) {
    let ok = true;
    const problems = [];
    try {
      let status;
      if (args.statusFile) status = readJson(args.statusFile);
      else if (args.skipNetwork) throw new Error('status check skipped');
      else status = await (await github('https://raw.githubusercontent.com/stablyai/orca-community-plugins/main/status.json')).json();
      const entry = status.repos?.['x-taqu/orca-japanese'];
      const previous = (() => {
        try { return JSON.parse(git(work, ['show', args.base + ':orca-plugin.json'])).version; } catch { return null; }
      })();
      problems.push(...listedRefProblems(entry, previous));
    } catch (error) {
      ok = false;
      problems.push(String(error.message || error).slice(0, 160));
    }
    try {
      let prs;
      if (args.prsFile) prs = readJson(args.prsFile);
      else if (args.skipNetwork) throw new Error('pull request check skipped');
      else prs = await (await github('/repos/' + (args.repo || 'x-taqu/orca-japanese') + '/pulls?state=open&per_page=100')).json();
      const others = prs.filter((pr) => updatePrVersion(pr.title) !== ''
        && String(pr.number) !== String(args.currentPr ?? ''));
      if (others.length > 0) problems.push('other update PR: #' + others[0].number);
    } catch (error) {
      ok = false;
      problems.push(String(error.message || error).slice(0, 160));
    }
    try {
      if (args.expectMain) {
        const head = git(work, ['rev-parse', 'origin/main']).trim();
        if (head !== args.expectMain) problems.push('main moved: ' + head.slice(0, 8) + ' != ' + args.expectMain.slice(0, 8));
      }
    } catch (error) {
      ok = false;
      problems.push(String(error.message || error).slice(0, 120));
    }
    results.push({ id: 7, title: '掲載', ok: ok && problems.length === 0, detail: problems.join(', ') || 'ok' });
  }

  // 8. The separate Gemini verifier ran and reported no critical error.
  if (enabled(8)) {
    let ok = false;
    let detail = 'verifier report missing';
    try {
      const report = readJson(args.verify);
      if (report.status === 'clear') {
        ok = true;
        detail = report.checked + ' entries, model ' + report.model
          + (report.fallback ? ' (fallback from ' + (report.requestedModel ?? 'requested model') + ')' : '');
      } else if (report.status === 'noop') {
        ok = true;
        detail = 'no changed entries to verify';
      } else {
        const model = report.model
          ? '; model ' + report.model + (report.fallback ? ' (fallback from ' + (report.requestedModel ?? 'requested model') + ')' : '')
          : '';
        const critical = Array.isArray(report.critical) ? report.critical : [];
        const ja = (() => {
          try { return flatten(readJson(path.join(work, 'locales', 'ja.json'))); } catch { return {}; }
        })();
        // 何が重大と見られたか（キー・訳・理由）をいつも全部出す。再確認（retry.mjs）は
        // critical のまま終わるときに reason を入れるので、reason があるからといって
        // critical の項目を落とさない。reason も Gemini 由来になりうるので無害化する。
        const parts = [];
        if (critical.length > 0) parts.push(describeCritical(critical, ja));
        if (report.reason) parts.push(escapeMarkdown(String(report.reason).replace(/\s+/g, ' ').slice(0, 300)));
        detail = report.status + ': ' + (parts.join(' / ') || '（内容なし）').slice(0, 900) + model;
      }
    } catch (error) {
      detail = String(error.message || error).slice(0, 200);
    }
    results.push({ id: 8, title: 'AI 確認', ok, detail });
  }

  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const results = await runChecks(args);
    const failed = results.filter((result) => !result.ok);
    const lines = [
      '| # | チェック | 結果 | 内容 |',
      '|---|---|---|---|',
      ...results.map((result) => `| ${result.id} | ${result.title} | ${result.ok ? 'OK' : '停止'} | ${String(result.detail).replace(/\|/g, '\\|')} |`),
    ];
    const markdown = lines.join('\n');
    // --json is used by the workflow as a machine-readable file: keep stdout pure JSON.
    if (!args.json) console.log(markdown);
    if (args.report) {
      fs.mkdirSync(path.dirname(path.resolve(args.report)), { recursive: true });
      fs.writeFileSync(args.report, markdown + '\n');
    }
    if (args.json) console.log(JSON.stringify(results, null, 2));
    if (failed.length > 0) process.exitCode = 1;
  } catch (error) {
    console.error('Check failed: ' + error.message);
    process.exitCode = 2;
  }
}
