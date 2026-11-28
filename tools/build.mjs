#!/usr/bin/env node
// Maintainer language-pack build (Node.js 18+).
import { preservesFormat, translateMissing } from './deepl.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLED_PATH = path.join(ROOT, 'translations', 'dictionary.ja.json');
const MACHINE_PATH = path.join(ROOT, 'translations', 'machine.ja.json');
const MISSING_PATH = path.join(ROOT, 'translations', 'missing.json');
const INFO_PATH = path.join(ROOT, 'translations', 'build-info.json');
const MANIFEST_PATH = path.join(ROOT, 'orca-plugin.json');

function parseArgs(argv) {
  const args = {};
  const flags = new Map([
    ['--estimate', 'estimateOnly'],
    ['--retranslate-all', 'retranslateAll'],
  ]);
  const options = new Map([
    ['--orca-dir', 'orcaDir'], ['--assets', 'assets'],
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log('node tools/build.mjs [--orca-dir <dir>] [--assets <dir>] [--estimate] [--retranslate-all]');
      process.exit(0);
    }
    if (flags.has(arg)) args[flags.get(arg)] = true;
    else if (options.has(arg) && argv[i + 1] && !argv[i + 1].startsWith('--')) {
      args[options.get(arg)] = argv[++i];
    } else throw new Error('Unknown or incomplete option: ' + arg);
  }
  return args;
}

function orcaDirCandidates(explicit) {
  const home = os.homedir();
  if (explicit || process.env.ORCA_DIR) return [explicit || process.env.ORCA_DIR];
  return [
    path.join(home, 'AppData', 'Local', 'Programs', 'orca'),
    path.join(home, 'AppData', 'Local', 'Programs', 'Orca'),
    path.join(home, '.local', 'share', 'orca'),
    '/Applications/Orca.app/Contents/Resources',
    path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Orca'),
    path.join(process.env['LOCALAPPDATA'] || '', 'Programs', 'orca'),
  ];
}

function findOrcaInputs(explicitAssets, explicitDir) {
  if (explicitAssets) {
    const assets = path.resolve(explicitAssets);
    if (!fs.existsSync(assets)) throw new Error('Cannot find renderer assets: ' + assets);
    const root = explicitDir || process.env.ORCA_DIR || path.resolve(assets, '..', '..', '..', '..', '..');
    return { assets, orcaDir: path.resolve(root) };
  }
  for (const candidate of orcaDirCandidates(explicitDir)) {
    const orcaDir = path.resolve(candidate);
    const assets = path.join(orcaDir, 'resources', 'app.asar.unpacked', 'out', 'renderer', 'assets');
    if (fs.existsSync(assets)) return { assets, orcaDir };
    const direct = path.join(orcaDir, 'out', 'renderer', 'assets');
    if (fs.existsSync(direct)) return { assets: direct, orcaDir };
  }
  throw new Error('Cannot find Orca renderer assets. Specify --orca-dir or --assets.');
}

function pickLatest(files, mapper) {
  let best = null;
  for (const file of files) {
    const stat = fs.statSync(file);
    if (!best || stat.mtimeMs > best.mtimeMs) best = { file, mtimeMs: stat.mtimeMs, value: mapper(file) };
  }
  return best;
}

function flatten(catalog, prefix = '', out = {}) {
  for (const [key, value] of Object.entries(catalog)) {
    const dot = prefix ? `${prefix}.${key}` : key;
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      flatten(value, dot, out);
    } else {
      out[dot] = value;
    }
  }
  return out;
}

function setPath(target, dotted, value) {
  const parts = dotted.split('.');
  let node = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const part = parts[i];
    if (['__proto__', 'prototype', 'constructor'].includes(part)) throw new Error('Unsafe translation key: ' + dotted);
    if (node[part] === null || typeof node[part] !== 'object' || Array.isArray(node[part])) node[part] = {};
    node = node[part];
  }
  const leaf = parts.at(-1);
  if (['__proto__', 'prototype', 'constructor'].includes(leaf)) throw new Error('Unsafe translation key: ' + dotted);
  node[leaf] = value;
}

// ミニファイされた JS の文字列（バッククォート/シングル/ダブル）を飛ばしながら
// 対応する閉じ波括弧を探し、オブジェクトリテラルを切り出す。
function extractObjectLiteral(source, openBrace) {
  let depth = 0;
  for (let i = openBrace; i < source.length; i += 1) {
    const c = source[i];
    if (c === '`' || c === '"' || c === "'") {
      const quote = c;
      i += 1;
      while (i < source.length) {
        if (source[i] === '\\') { i += 2; continue; }
        if (source[i] === quote) break;
        i += 1;
      }
      continue;
    }
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(openBrace, i + 1);
    }
  }
  throw new Error('英語カタログのオブジェクト終端が見つかりません');
}

// i18n-*.js に埋め込まれた eager 英語カタログ（例: De={...}）を取り出す。
function readEnglishFromRendererJs(file) {
  const source = fs.readFileSync(file, 'utf8');
  const ref = /englishResources\s*:\s*([A-Za-z_$][\w$]*)/.exec(source);
  if (!ref) return null;
  const name = ref[1];
  const def = new RegExp(`(?:^|[^\\w$])${name.replace(/\$/g, '\\$')}\\s*=\\s*\\{`, 'm').exec(source);
  if (!def) return null;
  const open = source.indexOf('{', def.index);
  const literal = extractObjectLiteral(source, open);
  // Orca 自身のバンドルなので、データリテラルとして安全に評価する。
  return Function(`"use strict";return (${literal});`)();
}

// ミニファイされた JS のバッククォート文字列に含まれるエスケープを復元する。
function decodeJsString(text) {
  return text
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\`/g, '`')
    .replace(/\\\$/g, '$')
    .replace(/\\\\/g, '\\');
}

// 遅延読み込みされる JS チャンクの t('key', 'English default') 形式の呼び出しから
// i18n キーと英語デフォルト文言を抽出する（Eager カタログに入っていないキーを拾う）。
const I18N_KEY_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_-]+)+$/;
// 色コードやコマンド ID など、翻訳対象ではないリテラルを除く。
function isTranslatableValue(value, key) {
  if (typeof value !== 'string' || value.length === 0) return false;
  if (/^#[0-9a-fA-F]{3,8}$/.test(value)) return false;
  if (/^https?:\/\//.test(value)) return false;
  if (/^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9_]+)+$/.test(value)) return false;
  return value !== key;
}
function readChunkDefaults(assets) {
  const defaults = {};
  let fileCount = 0;
  for (const file of fs.readdirSync(assets)) {
    if (!file.endsWith('.js')) continue;
    const source = fs.readFileSync(path.join(assets, file), 'utf8');
    const re = /\(\s*`([^`\n]+)`\s*,\s*`([^`]*)`/g;
    let match;
    let found = 0;
    while ((match = re.exec(source))) {
      const key = match[1];
      if (!I18N_KEY_RE.test(key) || key.includes('{{')) continue;
      const value = decodeJsString(match[2]);
      if (!isTranslatableValue(value, key)) continue;
      defaults[key] = value;
      found += 1;
    }
    if (found > 0) fileCount += 1;
  }
  return { defaults, fileCount };
}

function readEnglishCatalog(assets, explicitAssets) {
  // 将来のバージョンで en-*.json が同梱されるようになった場合はそれを優先。
  const jsonEn = fs.readdirSync(assets).filter((f) => /^en-[A-Za-z0-9_-]+\.json$/.test(f));
  let eager = null;
  let eagerSource = null;
  if (jsonEn.length > 0) {
    const best = pickLatest(jsonEn.map((f) => path.join(assets, f)), (f) => JSON.parse(fs.readFileSync(f, 'utf8')));
    eager = best.value;
    eagerSource = path.basename(best.file);
  } else {
    const jsI18n = fs.readdirSync(assets).filter((f) => /^i18n-[A-Za-z0-9_-]+\.js$/.test(f));
    for (const file of jsI18n) {
      const catalog = readEnglishFromRendererJs(path.join(assets, file));
      if (catalog && Object.keys(catalog).length > 0) {
        eager = catalog;
        eagerSource = file;
        break;
      }
    }
  }
  if (!eager) {
    throw new Error(`英語カタログ (en-*.json または i18n-*.js) が見つかりません: ${assets}${explicitAssets ? '' : ' （--assets を指定してください）'}`);
  }
  // eager の文言を優先し、全 JS チャンクから拾ったキーで補う。
  const { defaults, fileCount } = readChunkDefaults(assets);
  const catalog = { ...defaults, ...flatten(eager) };
  return { catalog, source: `${eagerSource} + ${fileCount} JS chunks` };
}

function openOrcaArchive(orcaDir) {
  const archive = path.join(orcaDir, 'resources', 'app.asar');
  const fd = fs.openSync(archive, 'r');
  try {
    function read(size, offset) {
      const bytes = Buffer.alloc(size);
      if (fs.readSync(fd, bytes, 0, size, offset) !== size) {
        throw new Error('app.asar was truncated');
      }
      return bytes.toString('utf8');
    }
    const header = Buffer.alloc(16);
    fs.readSync(fd, header, 0, header.length, 0);
    const dataStart = 8 + header.readUInt32LE(4);
    const tree = JSON.parse(read(header.readUInt32LE(12), 16));
    function readEntry(relativePath) {
      const entry = relativePath.split('/').reduce((node, name) => node?.files?.[name], tree);
      if (!entry) throw new Error('app.asar is missing ' + relativePath);
      return entry.unpacked
        ? fs.readFileSync(path.join(archive + '.unpacked', relativePath), 'utf8')
        : read(entry.size, dataStart + Number(entry.offset));
    }
    return {
      version: JSON.parse(readEntry('package.json')).version,
      main: readEntry('out/main/index.js'),
      chunks: path.join(archive + '.unpacked', 'out/main/chunks'),
    };
  } finally {
    fs.closeSync(fd);
  }
}

function readMainCatalogs(archive) {
  const english = /chunks\/(en-[\w-]+\.js).{0,60}translatablePaths:/.exec(archive.main)?.[1];
  const files = fs.readdirSync(archive.chunks).filter((file) => /^ja-[\w-]+\.js$/.test(file));
  if (!english || files.length !== 1) {
    throw new Error('Cannot locate Orca main translation catalogs');
  }
  return {
    en: flatten(require(path.join(archive.chunks, english)).default),
    ja: flatten(require(path.join(archive.chunks, files[0])).default),
    enFile: english,
  };
}

function readCoverageRules(source) {
  // Read the rule data from the same installed version, without executing the main bundle.
  const protectedCopy = /keys:`(accounts\.managedData\.[^`]+)`\.split\(`,`\),prefixes:\[([^\]]*)\]/.exec(source);
  const settingsExceptions = /new Set\(`(auto\.components\.settings\.PluginsSettingsSection\.[^`]+)`\.split\(`,`\)\)/.exec(source);
  const settings = /\x60(auto\.components\.settings\.)\x60,\w+=\/\^plugin\/i/.exec(source);
  const limits = /=(\d+),\w+=(\d+),\w+=(\d+),\w+=\/_\(\?:zero\|one\|two\|few\|many\|other\)\$\//.exec(source);
  if (!protectedCopy || !settingsExceptions || !settings || !limits) {
    throw new Error('Unrecognized Orca translation coverage rules');
  }
  const protectedKeys = new Set(protectedCopy[1].split(','));
  const prefixes = [...protectedCopy[2].matchAll(/`([^`]+)`/g)].map((match) => match[1]);
  const exceptions = new Set(settingsExceptions[1].split(','));
  const settingsPrefix = settings[1];
  const [, absolute, minimum, multiplier] = limits.map(Number);
  const plural = /_(?:zero|one|two|few|many|other)$/;
  return {
    isProtected(key) {
      if (prefixes.some((prefix) => key.startsWith(prefix))) return true;
      for (let parent = key; parent; parent = parent.includes('.') ? parent.slice(0, parent.lastIndexOf('.')) : '') {
        if (protectedKeys.has(parent) || protectedKeys.has(parent.replace(plural, ''))) return true;
      }
      return key.startsWith(settingsPrefix) && /^plugin/i.test(key.slice(settingsPrefix.length)) && !exceptions.has(key);
    },
    accepts(value, english) {
      return typeof value === 'string' && value.length > 0
        && !/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\ufeff\p{Bidi_Control}]/u.test(value)
        && (!value.includes('\n') || english.includes('\n'))
        && value.length <= Math.min(absolute, Math.max(minimum, multiplier * english.length));
    },
  };
}

const isText = (value) => typeof value === 'string' && value.trim().length > 0;

function readDictionary(file) {
  const dictionary = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (!dictionary || typeof dictionary !== 'object' || Array.isArray(dictionary)
    || Object.entries(dictionary).some(([key, value]) => !isText(key)
      || !isText(value?.source) || !isText(value?.translation))) {
    throw new Error(path.basename(file) + ' must map keys to nonempty source and translation strings');
  }
  return dictionary;
}

function writeJson(file, value) {
  const temporary = file + '.' + process.pid + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n');
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export async function build(args = {}) {
  const { assets, orcaDir } = findOrcaInputs(args.assets, args.orcaDir);
  const archive = openOrcaArchive(orcaDir);
  const main = readMainCatalogs(archive);
  const rules = readCoverageRules(archive.main);

  const jaFiles = fs.readdirSync(assets).filter((f) => /^ja-[A-Za-z0-9_-]+\.json$/.test(f));
  if (jaFiles.length === 0) throw new Error('Cannot find the built-in Japanese catalog: ' + assets);
  const jaBest = pickLatest(jaFiles.map((f) => path.join(assets, f)), (f) => JSON.parse(fs.readFileSync(f, 'utf8')));
  const pack = structuredClone(jaBest.value);
  const rendererJa = flatten(jaBest.value);
  const rendererEn = readEnglishCatalog(assets, args.assets);
  const en = { ...rendererEn.catalog, ...main.en };

  for (const [key, value] of Object.entries(main.ja)) {
    if (!Object.hasOwn(rendererJa, key) && typeof value === 'string' && value.length > 0) {
      setPath(pack, key, value);
    }
  }
  const builtin = flatten(pack);
  const bundled = readDictionary(BUNDLED_PATH);
  const previous = fs.existsSync(MACHINE_PATH) ? JSON.parse(fs.readFileSync(MACHINE_PATH, 'utf8')) : {};
  const cache = { reused: 0, reusedFallbacks: 0, new: 0, changed: 0, removed: 0, retranslated: 0 };
  const candidates = [];
  const machine = {};
  const rejectedMachine = [];
  const pending = [];
  const missing = {};
  const valid = (value, english) => rules.accepts(value, english) && preservesFormat(english, value);

  for (const [key, english] of Object.entries(en)) {
    if (typeof english !== 'string' || english.length === 0 || rules.isProtected(key)) continue;
    if (Object.hasOwn(builtin, key)) continue;
    const entry = Object.hasOwn(bundled, key) ? bundled[key] : undefined;
    const dictionaryMatch = entry?.source === english ? entry.translation : undefined;
    if (dictionaryMatch !== undefined) {
      if (!valid(dictionaryMatch, english)) {
        throw new Error('Invalid dictionary translation for ' + key + ' (length, placeholders, tags or newlines)');
      }
      setPath(pack, key, dictionaryMatch);
    } else {
      candidates.push([key, english]);
      const prior = Object.hasOwn(previous, key) ? previous[key] : undefined;
      if (!prior) cache.new += 1;
      else if (prior.source !== english) cache.changed += 1;
      else if (args.retranslateAll) cache.retranslated += 1;
      else {
        if (prior.translation === null) cache.reusedFallbacks += 1;
        else cache.reused += 1;
        continue;
      }
      pending.push([key, english]);
    }
  }

  const { translations, billedCharacters } = await translateMissing(pending, en, args);
  if (args.estimateOnly) return;

  const candidateKeys = new Set(candidates.map(([key]) => key));
  cache.removed = Object.keys(previous).filter((key) => !candidateKeys.has(key)).length;
  for (const [key, english] of candidates) {
    const prior = Object.hasOwn(previous, key) ? previous[key] : undefined;
    const cached = !args.retranslateAll && prior?.source === english ? prior : undefined;
    const value = cached ? cached.translation : translations.get(key);
    if (valid(value, english)) {
      setPath(pack, key, value);
      machine[key] = { source: english, translation: value };
    } else {
      missing[key] = english;
      if (value === undefined) continue;
      const format = typeof value === 'string' && !preservesFormat(english, value);
      const reason = cached?.rejection ?? (format ? 'format' : 'invalid translation');
      rejectedMachine.push({ key, reason });
      machine[key] = { source: english, translation: null, rejection: reason };
    }
  }

  const packFlat = flatten(pack);
  const mainKeys = Object.keys(main.en).filter((key) =>
    typeof main.en[key] === 'string' && main.en[key].length > 0 && !rules.isProtected(key));
  const missingMain = mainKeys.filter((key) => !rules.accepts(packFlat[key], main.en[key]));
  const translatedCoverage = mainKeys.length - missingMain.length;
  const coverage = mainKeys.length ? Math.floor(translatedCoverage / mainKeys.length * 100) : 0;
  for (const key of missingMain) missing[key] = main.en[key];

  const formatRejections = rejectedMachine.filter(({ reason }) => reason === 'format').length;
  console.log('Machine cache: ' + JSON.stringify(cache) + '; DeepL results: ' + translations.size);
  console.log('DeepL billed characters: ' + billedCharacters);
  for (const { key, reason } of rejectedMachine) console.warn('English fallback (' + reason + '): ' + key);
  console.log('Coverage: ' + coverage + '% (' + translatedCoverage + '/' + mainKeys.length + ')');
  if (coverage < 80) throw new Error('Orca catalog coverage is below 80%');

  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const outPath = path.join(ROOT, manifest.contributes.languagePacks[0].path);
  writeJson(MACHINE_PATH, machine);
  writeJson(MISSING_PATH, missing);
  writeJson(INFO_PATH, {
    orcaVersion: archive.version,
    jaCatalog: path.basename(jaBest.file),
    enCatalog: main.enFile,
    rendererEnCatalog: rendererEn.source,
    builtAt: new Date().toISOString(),
    jaKeys: Object.keys(builtin).length,
    enKeys: mainKeys.length,
    translatedKeys: translatedCoverage,
    machineKeys: Object.keys(machine).length - rejectedMachine.length,
    machineCache: cache,
    deeplTranslatedKeys: translations.size,
    missing: Object.keys(missing).length,
    missingMain: missingMain.length,
    coveragePercent: coverage,
    deeplBilledCharacters: billedCharacters,
    formatRejections,
    rejectedMachine,
  });
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  writeJson(outPath, pack);
  console.log('Orca ' + archive.version + ': ' + path.relative(ROOT, outPath));
  return { orcaVersion: archive.version, coverage, translatedCoverage, total: mainKeys.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await build(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error('Build failed: ' + error.message);
    process.exitCode = 1;
  }
}
