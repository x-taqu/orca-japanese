#!/usr/bin/env node
// Maintainer language-pack build (Node.js 18+).
import { preservesFormat, translateMissing } from './deepl.mjs';
import { renderPrBody } from './pr-body.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLED_PATH = path.join(ROOT, 'translations', 'dictionary.ja.json');
const MACHINE_PATH = path.join(ROOT, 'translations', 'machine.ja.json');
const MISSING_PATH = path.join(ROOT, 'translations', 'missing.json');
const INFO_PATH = path.join(ROOT, 'translations', 'build-info.json');
const TEMPLATES = path.join(ROOT, 'tools', 'templates');
const MANIFEST_PATH = path.join(TEMPLATES, 'orca-plugin.json');
const README_PATH = path.join(TEMPLATES, 'README.md');

function parseArgs(argv) {
  const args = {};
  const flags = new Map([
    ['--estimate', 'estimateOnly'],
    ['--retranslate-all', 'retranslateAll'],
    ['--no-translate', 'noTranslate'],
  ]);
  const options = new Map([
    ['--orca-dir', 'orcaDir'], ['--assets', 'assets'], ['--out', 'out'], ['--pr-body', 'prBody'],
    ['--pr-base', 'prBase'], ['--version', 'version'], ['--report-info', 'reportInfo'],
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log('node tools/build.mjs --out <dir> [--pr-body <file>] [--pr-base <git-ref>] [--report-info <file>] [--no-translate] [--orca-dir <dir>] [--assets <dir>] [--estimate] [--retranslate-all]');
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

// i18n-*.js に埋め込まれた eager 英語カタログ（例: De={...}）を取り出す。
// 上流のファイルはデータとしてだけ読み、JavaScript として評価しない。式や関数呼び出しが
// 混ざっていたら読めないものとして止める（実行はしない）。
export function readEnglishFromRendererJs(file) {
  const source = fs.readFileSync(file, 'utf8');
  const ref = /englishResources\s*:\s*([A-Za-z_$][\w$]*)/.exec(source);
  if (!ref) return null;
  const declaration = readDataDeclaration(source, ref[1]);
  if (declaration === null || typeof declaration !== 'object' || Array.isArray(declaration)) {
    throw new Error('英語カタログがデータリテラルではありません: ' + path.basename(file));
  }
  return assertStringCatalog(resolveDataRefs(declaration, source), 'Renderer English catalog');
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

export function readEnglishCatalog(assets, explicitAssets) {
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
  // eager の文言を優先し、全 JS チャンクから拾ったキーで補う。
  const { defaults, fileCount } = readChunkDefaults(assets);
  if (!eager) {
    // 1.4.295 以降は renderer に英語カタログを同梱しない（英語は本体のカタログが持つ）。
    // 既定文言だけでも拾えれば続け、何も拾えないときだけ止める。
    if (Object.keys(defaults).length === 0) {
      throw new Error(`英語カタログ (en-*.json または i18n-*.js) が見つかりません: ${assets}${explicitAssets ? '' : ' （--assets を指定してください）'}`);
    }
    return { catalog: defaults, source: `${fileCount} JS chunks` };
  }
  const catalog = { ...defaults, ...flatten(eager) };
  return { catalog, source: `${eagerSource} + ${fileCount} JS chunks` };
}

function openOrcaArchive(orcaDir) {
  const archive = path.join(orcaDir, 'resources', 'app.asar');
  // 読み取りのたびに開き直す。呼び出し側が後からチャンクを読むので、開いたままにしない。
  function open() {
    const fd = fs.openSync(archive, 'r');
    const bytes = Buffer.alloc(16);
    try {
      fs.readSync(fd, bytes, 0, bytes.length, 0);
    } catch (error) {
      // ヘッダーを読めないまま抜けると fd が残るので、ここで閉じてから投げ直す。
      fs.closeSync(fd);
      throw error;
    }
    return { fd, header: bytes };
  }
  const { fd, header } = open();
  try {
    const dataStart = 8 + header.readUInt32LE(4);
    const read = (handle, size, offset) => {
      const bytes = Buffer.alloc(size);
      if (fs.readSync(handle, bytes, 0, size, offset) !== size) {
        throw new Error('app.asar was truncated');
      }
      return bytes.toString('utf8');
    };
    const tree = JSON.parse(read(fd, header.readUInt32LE(12), 16));
    const entryOf = (relativePath) => relativePath.split('/').reduce((node, name) => node?.files?.[name], tree);
    const readEntry = (relativePath) => {
      const entry = entryOf(relativePath);
      if (!entry) throw new Error('app.asar is missing ' + relativePath);
      return entry.unpacked
        ? fs.readFileSync(path.join(archive + '.unpacked', relativePath), 'utf8')
        : read(fd, entry.size, dataStart + Number(entry.offset));
    };
    // Orca 1.4.280 以降は本体が out/main/main-runtime.js に移り、index.js は小さな入口だけになる。
    // どちらの配置でも同じように読めるよう、存在する main のファイルをすべて連結する。
    const mainFiles = ['out/main/index.js', 'out/main/main-runtime.js'].filter(entryOf);
    if (mainFiles.length === 0) throw new Error('app.asar is missing the Orca main bundle');
    const chunks = path.join(archive + '.unpacked', 'out/main/chunks');
    // 1.4.290 では翻訳カタログの入ったチャンクが app.asar の中（未展開）に置かれる。
    // 展開済みのディレクトリと asar の中身の両方から同じように読める名前にそろえる。
    const unpackedFiles = fs.existsSync(chunks) ? fs.readdirSync(chunks) : [];
    const unpacked = unpackedFiles.filter((name) => name.endsWith('.js'));
    const packedFiles = Object.keys(entryOf('out/main/chunks')?.files ?? {});
    const packed = packedFiles.filter((name) => name.endsWith('.js'));
    return {
      version: JSON.parse(readEntry('package.json')).version,
      main: mainFiles.map(readEntry).join('\n'),
      chunks,
      chunkNames: [...new Set([...unpacked, ...packed])],
      // 1.4.295 以降は英語カタログが out/main/chunks のデータファイル（en-*.json）になる。
      chunkFileNames: [...new Set([...unpackedFiles, ...packedFiles])],
      chunkSource(name) {
        const local = path.join(chunks, name);
        if (fs.existsSync(local)) return fs.readFileSync(local, 'utf8');
        const entry = entryOf('out/main/chunks/' + name);
        if (!entry?.size) throw new Error('app.asar is missing out/main/chunks/' + name);
        const packedArchive = open();
        try {
          return read(packedArchive.fd, entry.size, dataStart + Number(entry.offset));
        } finally {
          fs.closeSync(packedArchive.fd);
        }
      },
    };
  } finally {
    fs.closeSync(fd);
  }
}

// ミニファイされた本体のデータリテラル（文字列・数値・真偽・null・配列・オブジェクト）を読み取る。
// Orca のコードは実行せず、宣言された値だけを取り出す。
function decodeDataString(text) {
  return text.replace(/\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g, (match, escape) => {
    if (escape[0] === 'u') return String.fromCharCode(parseInt(escape.slice(1), 16));
    if (escape[0] === 'x') return String.fromCharCode(parseInt(escape.slice(1), 16));
    const known = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' };
    return Object.hasOwn(known, escape) ? known[escape] : escape;
  });
}

function readDataLiteral(source, start) {
  let at = start;
  const fail = () => { throw new Error('not a data literal at ' + at); };
  const skipSpace = () => { while (at < source.length && /\s/.test(source[at])) at += 1; };
  const quoted = () => {
    const quote = source[at];
    at += 1;
    let raw = '';
    while (at < source.length) {
      if (source[at] === '\\') { raw += source[at] + source[at + 1]; at += 2; continue; }
      if (source[at] === quote) { at += 1; return decodeDataString(raw); }
      if (quote === '`' && source[at] === '$' && source[at + 1] === '{') fail();
      raw += source[at];
      at += 1;
    }
    return fail();
  };
  const value = () => {
    skipSpace();
    const char = source[at];
    if (char === undefined) fail();
    if (char === '{') {
      at += 1;
      const object = {};
      for (;;) {
        skipSpace();
        if (source[at] === '}') { at += 1; return object; }
        let key;
        if ('"\'`'.includes(source[at])) key = quoted();
        else {
          const match = /^[A-Za-z_$][\w$]*|^\d+/.exec(source.slice(at));
          if (!match) fail();
          key = match[0];
          at += key.length;
        }
        skipSpace();
        if (source[at] !== ':') fail();
        at += 1;
        object[key] = value();
        skipSpace();
        if (source[at] === ',') { at += 1; continue; }
        if (source[at] === '}') { at += 1; return object; }
        fail();
      }
    }
    if (char === '[') {
      at += 1;
      const array = [];
      for (;;) {
        skipSpace();
        if (source[at] === ']') { at += 1; return array; }
        array.push(value());
        skipSpace();
        if (source[at] === ',') { at += 1; continue; }
        if (source[at] === ']') { at += 1; return array; }
        fail();
      }
    }
    if (char === '"' || char === "'" || char === '`') return quoted();
    const primitive = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)/.exec(source.slice(at));
    if (primitive) {
      at += primitive[0].length;
      if (primitive[0] === 'true') return true;
      if (primitive[0] === 'false') return false;
      if (primitive[0] === 'null') return null;
      return Number(primitive[0]);
    }
    // 値の位置に置かれた JSON.parse(`...`)（1.4.304 の auto / bots などの節）をデータとして読む。
    // 文字列リテラルを JSON として読むだけで、上流の JavaScript は実行しない。
    const jsonParse = /^JSON\.parse\(\s*[`'"]/.exec(source.slice(at));
    if (jsonParse) {
      at += jsonParse[0].length - 1;
      const raw = quoted();
      skipSpace();
      if (source[at] !== ')') fail();
      at += 1;
      try { return JSON.parse(raw); } catch { return fail(); }
    }
    // 別の定数を指す参照（1.4.290 の auto / bots セクションなど）。呼び出し側で差し替える。
    const identifier = /^[A-Za-z_$][\w$]*/.exec(source.slice(at));
    if (identifier) { at += identifier[0].length; return { ref: identifier[0] }; }
    return fail();
  };
  return value();
}

function readQuoted(source, quoteStart) {
  const quote = source[quoteStart];
  let at = quoteStart + 1;
  let raw = '';
  while (at < source.length) {
    if (source[at] === '\\') { raw += source[at] + source[at + 1]; at += 2; continue; }
    if (source[at] === quote) return raw;
    raw += source[at];
    at += 1;
  }
  return null;
}

// `NAME={...}` または `NAME=JSON.parse(`...`)` の宣言を読む。データでなければ null。
function readDataDeclaration(source, name) {
  const escaped = name.replace(/\$/g, '\\$');
  const parsed = new RegExp('(?:^|[^\\w$.])' + escaped + '\\s*=\\s*JSON\\.parse\\(\\s*([`\'"])')
    .exec(source);
  if (parsed) {
    const raw = readQuoted(source, parsed.index + parsed[0].length - 1);
    if (raw === null) return null;
    try { return JSON.parse(decodeDataString(raw)); } catch { return null; }
  }
  const object = new RegExp('(?:^|[^\\w$.])' + escaped + '\\s*=\\s*\\{').exec(source);
  if (!object) return null;
  const open = source.indexOf('{', object.index + object[0].length - 1);
  try { return readDataLiteral(source, open); } catch { return null; }
}

function resolveDataRefs(value, source, seen = new Set()) {
  if (Array.isArray(value)) return value.map((item) => resolveDataRefs(item, source, seen));
  if (value && typeof value === 'object') {
    // 参照は識別子（文字列）のときだけ。1.4.304 の auto には ref という名前の節
    // （auto.components.sidebar.local.base.ref）があり、これはデータとして読む。
    if (Object.hasOwn(value, 'ref') && typeof value.ref === 'string' && Object.keys(value).length === 1) {
      const name = value.ref;
      if (seen.has(name)) throw new Error('Orca のカタログ参照が循環しています: ' + name);
      const declaration = readDataDeclaration(source, name);
      if (declaration === null) throw new Error('Orca のカタログ参照を読み取れません: ' + name);
      return resolveDataRefs(declaration, source, new Set([...seen, name]));
    }
    return Object.fromEntries(Object.entries(value)
      .map(([key, item]) => [key, resolveDataRefs(item, source, seen)]));
  }
  return value;
}

function assertStringCatalog(catalog, label) {
  const invalid = Object.entries(flatten(catalog)).filter(([, value]) => typeof value !== 'string');
  if (invalid.length > 0) {
    throw new Error(label + ' is not a string catalog (examples: '
      + invalid.slice(0, 3).map(([key]) => key).join(', ') + ')');
  }
  return catalog;
}

// 1.4.290 以降は言語ごとのカタログが遅延読み込みのチャンクにデータとして埋め込まれる。
// 英語は本体が translatablePaths を組み立てる先頭のチャンク、日本語は起動チャンクの
// ロケール対応表（ja:()=>…）から探す。
function readExportCatalog(source, letter) {
  const getter = new RegExp('exports,"' + letter.replace(/\$/g, '\\$')
    + '",\\{enumerable:!0,get:function\\(\\)\\{return ([\\w$]+)\\}').exec(source);
  if (!getter) return null;
  const namespace = getter[1];
  const namespaceAt = source.indexOf(namespace + '=e.r(');
  if (namespaceAt < 0) return null;
  const namespaceBody = source.slice(namespaceAt, namespaceAt + 12000).split('}),')[0];
  const fallback = /default:\(\)=>([\w$]+)/.exec(namespaceBody);
  if (!fallback) return null;
  const catalog = resolveDataRefs({ ref: fallback[1] }, source);
  return catalog && typeof catalog === 'object' ? catalog : null;
}

// 1.4.310 の形：言語ごとのチャンク（ja-BJ8M9fo6.js など）が exports.default に
// カタログ全体をそのまま持つ。値の位置の識別子は同じチャンク内の宣言を指すので、
// 参照として展開する。上流のコードは実行せず、データリテラルとしてだけ読む。
function readDefaultExportCatalog(source) {
  const named = /exports\.default=([A-Za-z_$][\w$]*)/.exec(source)
    ?? /module\.exports\s*=\s*\{\s*default\s*:\s*([A-Za-z_$][\w$]*)/.exec(source);
  if (!named) return null;
  const declaration = readDataDeclaration(source, named[1]);
  if (declaration === null || typeof declaration !== 'object' || Array.isArray(declaration)) return null;
  const catalog = resolveDataRefs(declaration, source);
  return catalog && typeof catalog === 'object' && !Array.isArray(catalog) ? catalog : null;
}

// 1.4.310 のように言語ごとの専用チャンク（ja-*.js）にだけ default 書き出しがある。
// 1.4.290〜1.4.308 の lazy-misc チャンクで名前付きの読みに失敗したときに、同じ
// チャンクの別の書き出しを黙って読まないよう、対象を名前で限る。
export function isLanguageChunk(name) {
  return /^ja-[\w.-]+\.js$/.test(String(name ?? ''));
}

// 旧構成（名前付き書き出し）と新構成（default 書き出し）のどちらでも同じように読む。
function readLanguageCatalog(source, { chunk = null, letter = null } = {}) {
  const named = letter ? readExportCatalog(source, letter) : null;
  if (named) return named;
  return isLanguageChunk(chunk) ? readDefaultExportCatalog(source) : null;
}

// 1.4.290 の形：本体が英語カタログのチャンクを組み立てる Promise.all の並びから読む。
function readEnglishFromMainAnchor(archive) {
  const anchor = /Promise\.all\(\[([\s\S]{0,900}?)\]\)\.then\(\(\s*\[[^\]]*translatableCatalogPaths/
    .exec(archive.main);
  if (!anchor) return null;
  const chained = [...anchor[1].matchAll(/require\("\.\/chunks\/([\w.-]+\.js)"\)\)\.then\(e=>e\.([\w$]+)\)/g)];
  if (chained.length === 0) return null;
  const [, englishChunk, englishLetter] = chained[0];
  const enCatalog = readExportCatalog(archive.chunkSource(englishChunk), englishLetter);
  if (!enCatalog) throw new Error('Cannot read the Orca English translation catalog: ' + englishChunk);
  return { catalog: enCatalog, file: englishChunk + ' (locale catalogs)' };
}

// 1.4.295 の形：英語カタログは遅延読み込みのチャンクの隣に en-*.json として置かれる。
// 本体はそのパスを読んで JSON にするだけなので、ファイルをそのまま読む。
function readEnglishFromChunkJson(archive) {
  const names = archive.chunkFileNames.filter((name) => /^en-[\w-]+\.json$/.test(name));
  if (names.length === 0) return null;
  const unpacked = names.filter((name) => fs.existsSync(path.join(archive.chunks, name)));
  const newest = unpacked
    .map((name) => ({ name, mtimeMs: fs.statSync(path.join(archive.chunks, name)).mtimeMs }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)[0]?.name;
  const name = newest ?? names[0];
  return { catalog: JSON.parse(archive.chunkSource(name)), file: name };
}

function readLocaleCatalogs(archive) {
  const english = readEnglishFromMainAnchor(archive) ?? readEnglishFromChunkJson(archive);
  if (!english) throw new Error('Cannot locate the Orca English translation catalog');
  const enCatalog = english.catalog;

  const localeMap = {};
  for (const name of archive.chunkNames) {
    let source;
    try { source = archive.chunkSource(name); } catch { continue; }
    if (!source.includes('new Map(Object.entries({')) continue;
    const mapBody = /new Map\(Object\.entries\(\{([\s\S]{0,6000}?)\}\)\)/.exec(source)?.[1];
    if (!mapBody || !/(?:^|[,{])ja:/.test(mapBody.replace(/\s/g, ''))) continue;
    // 1.4.308 までは `.then(e=>e.c)` で言語チャンクの名前付き書き出しを指す。
    // 1.4.310 からはその連鎖が無く、チャンクの default 書き出しがカタログになる。
    for (const entry of mapBody.matchAll(/(?:"([\w-]+)"|([A-Za-z]+)):\(\)=>Promise\.resolve\(\)\.then\(\(\)=>require\("\.\/(?:chunks\/)?([\w.\-]+\.js)"\)\)(?:\.then\(e=>e\.([\w$]+)\))?/g)) {
      localeMap[entry[1] ?? entry[2]] = { chunk: entry[3], letter: entry[4] ?? null };
    }
    if (Object.keys(localeMap).length > 0) break;
  }
  // 地図が読めない版でも、言語名のチャンク（ja-*.js）から直接たどれるようにしておく。
  const jaCandidates = localeMap.ja
    ? [localeMap.ja]
    : archive.chunkNames
      .filter(isLanguageChunk)
      .map((chunk) => ({ chunk, letter: null }));
  if (jaCandidates.length === 0) throw new Error('Cannot locate the Orca Japanese translation catalog');
  let jaCatalog = null;
  let jaChunk = jaCandidates[0].chunk;
  for (const candidate of jaCandidates) {
    let source;
    try { source = archive.chunkSource(candidate.chunk); } catch { continue; }
    jaCatalog = readLanguageCatalog(source, candidate);
    jaChunk = candidate.chunk;
    if (jaCatalog) break;
  }
  if (!jaCatalog) throw new Error('Cannot read the Orca Japanese translation catalog: ' + jaChunk);
  assertStringCatalog(enCatalog, 'Orca English catalog');
  assertStringCatalog(jaCatalog, 'Orca Japanese catalog');
  return {
    en: flatten(enCatalog),
    ja: flatten(jaCatalog),
    enFile: english.file,
  };
}

export function readMainCatalogs(archive) {
  // 1.4.290 以降は言語ごとのカタログが遅延読み込みのチャンクにデータとして埋め込まれる。
  // 1.4.279〜1.4.285 の en-*.js / ja-*.js チャンクは require でしか読めず、上流のコードを
  // DeepL/Gemini の鍵と同じ job で実行することになる。その経路は持たない。
  // 該当する古い版は手作業で作り直す（docs/automation.md）。
  return readLocaleCatalogs(archive);
}

function chunkSources(archive) {
  // 1.4.285 以降、翻訳の対象範囲を決める規則は遅延読み込みのチャンク（plugin-language-pack-*）へ
  // 移った。本体と同じ版のファイルから探し、見つからない分だけ全チャンクを見る。
  // 1.4.290 では規則の入ったチャンクが app.asar の中にあるので、そちらも読む。
  if (archive.chunkNames.length === 0) return [];
  const preferred = archive.chunkNames.filter((file) => /^plugin-(?:language-pack-|translation-string-)/.test(file));
  const ordered = [...preferred, ...archive.chunkNames.filter((file) => !preferred.includes(file))];
  const sources = [];
  for (const file of ordered) {
    try { sources.push(archive.chunkSource(file)); } catch { /* 読めないチャンクは飛ばす */ }
  }
  return sources;
}

function readCoverageRules(archive) {
  // Read the rule data from the same installed version, without executing anything.
  const patterns = {
    protectedCopy: /keys:`([^`]+)`\.split\(`,`\),prefixes:\[([^\]]*)\]/,
    settingsExceptions: /new Set\(`(auto\.components\.settings\.PluginsSettingsSection\.[^`]+)`\.split\(`,`\)\)/,
    settings: /\x60(auto\.components\.settings\.)\x60,\w+=\/\^plugin\/i/,
    limits: /=(\d+),\w+=(\d+),\w+=(\d+),\w+=\/_\(\?:zero\|one\|two\|few\|many\|other\)\$\//,
  };
  const found = {};
  const search = (sources) => {
    for (const source of sources) {
      for (const [name, pattern] of Object.entries(patterns)) {
        if (!found[name]) found[name] = pattern.exec(source);
      }
      if (Object.keys(patterns).every((name) => found[name])) return;
    }
  };
  search([archive.main]);
  if (!Object.keys(patterns).every((name) => found[name])) search(chunkSources(archive));
  const { protectedCopy, settingsExceptions, settings, limits } = found;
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
      || !isText(value?.source) || !isText(value?.translation)
      || (value.override !== undefined && typeof value.override !== 'boolean'))) {
    throw new Error(path.basename(file) + ' must map keys to nonempty source and translation strings (override is optional boolean)');
  }
  return dictionary;
}

function writeJson(file, value, { compact = false } = {}) {
  const temporary = file + '.' + process.pid + '.tmp';
  try {
    fs.writeFileSync(temporary, compact ? JSON.stringify(value) : JSON.stringify(value, null, 2) + '\n');
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

// Package templates are build inputs; finished files live only in --out.
// The root README is generated from this template every build, so the template must carry
// every section the published README needs. Counts are filled from the build, not hardcoded.
export function renderReadme(template, { orcaVersion, jaCount, dictionaryCount, machineCount } = {}) {
  let readme = String(template);
  if (readme.split('{{ORCA_VERSION}}').length !== 2) {
    throw new Error('README template must contain exactly one {{ORCA_VERSION}}');
  }
  readme = readme.replace('{{ORCA_VERSION}}', String(orcaVersion));
  const optional = [
    ['{{JA_COUNT}}', Number(jaCount).toLocaleString('en-US')],
    ['{{DICTIONARY_COUNT}}', Number(dictionaryCount).toLocaleString('en-US')],
    ['{{MACHINE_COUNT}}', Number(machineCount).toLocaleString('en-US')],
  ];
  for (const [token, value] of optional) {
    const count = readme.split(token).length - 1;
    if (count > 1) throw new Error('README template must contain at most one ' + token);
    if (count === 1) readme = readme.replace(token, String(value));
  }
  return readme;
}

function writePackageFiles(outDir, orcaVersion, versionOverride, counts) {
  const updated = renderReadme(fs.readFileSync(README_PATH, 'utf8'), { orcaVersion, ...counts });
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'README.md'), updated);
  fs.copyFileSync(path.join(TEMPLATES, 'LICENSE'), path.join(outDir, 'LICENSE'));
  // Keep the published manifest version across rebuilds; the release step bumps it once.
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const published = path.join(outDir, 'orca-plugin.json');
  if (!versionOverride && fs.existsSync(published)) {
    try {
      const prior = JSON.parse(fs.readFileSync(published, 'utf8'));
      if (typeof prior.version === 'string') manifest.version = prior.version;
    } catch { /* 壊れた前回値はテンプレートの版で置き換える */ }
  }
  if (versionOverride) manifest.version = versionOverride;
  fs.writeFileSync(published, JSON.stringify(manifest, null, 2) + '\n');
  fs.cpSync(path.join(TEMPLATES, 'assets'), path.join(outDir, 'assets'), { recursive: true });
  return manifest.version;
}

// Read the catalogs without building, for the comparison and verification tools.
export function readOrcaCatalogs({ orcaDir, assets: explicitAssets } = {}) {
  const inputs = findOrcaInputs(explicitAssets, orcaDir);
  const archive = openOrcaArchive(inputs.orcaDir);
  const main = readMainCatalogs(archive);
  // The build translates the renderer defaults as well as the main catalog, so the
  // verification tools must see the same set. Keep the renderer keys separately too.
  const renderer = readEnglishCatalog(inputs.assets, explicitAssets);
  const rendererEn = flatten(renderer.catalog);
  return {
    version: archive.version,
    en: { ...rendererEn, ...main.en },
    rendererEn,
    ja: main.ja,
    enFile: main.enFile,
    assets: inputs.assets,
    orcaDir: inputs.orcaDir,
  };
}

// The same acceptance rules the build applies, so a reviewer can drop a fix before it
// reaches the dictionary instead of failing the rebuild.
export function readPackRules({ orcaDir, assets: explicitAssets } = {}) {
  const inputs = findOrcaInputs(explicitAssets, orcaDir);
  return readCoverageRules(openOrcaArchive(inputs.orcaDir));
}

// Orca 本体に同梱された日本語（renderer の ja-*.json と本体カタログ）を、build と同じ形にまとめる。
// 「内蔵の日本語で足りる」かの判定を、build と check が同じ取得物から数え直せるようにする。
export function readBuiltinJapanese({ orcaDir, assets: explicitAssets } = {}) {
  const inputs = findOrcaInputs(explicitAssets, orcaDir);
  const main = readMainCatalogs(openOrcaArchive(inputs.orcaDir));
  const jaFiles = fs.readdirSync(inputs.assets).filter((file) => /^ja-[A-Za-z0-9_-]+\.json$/.test(file));
  if (jaFiles.length === 0) throw new Error('Cannot find the built-in Japanese catalog: ' + inputs.assets);
  const jaBest = pickLatest(jaFiles.map((file) => path.join(inputs.assets, file)),
    (file) => JSON.parse(fs.readFileSync(file, 'utf8')));
  const rendererJa = flatten(jaBest.value);
  const builtin = { ...rendererJa };
  for (const [key, value] of Object.entries(main.ja)) {
    if (!Object.hasOwn(builtin, key) && typeof value === 'string' && value.length > 0) builtin[key] = value;
  }
  return { builtin, rendererJa, file: path.basename(jaBest.file) };
}

// 機械翻訳の控えから落ちた訳を理由ごとに分ける。build と check が同じ分類を使う。
// 「Orca 内蔵の日本語で足りる」ようになった分は builtin に入れ、変化量の removed には数えない。
// 数えるのは、英語キーが消えた・保護に変わったなど、それ以外の理由で落ちた分だけ。
export function removedBreakdown({ previous = {}, candidateKeys = new Set(), en = {}, builtin = {},
  dictionary = {}, rules = null } = {}) {
  const result = { total: 0, builtin: [], protected: [], englishGone: [], other: [] };
  const keptByDictionary = (key) => Object.hasOwn(dictionary, key) && Object.hasOwn(en, key);
  for (const key of Object.keys(previous)) {
    if (candidateKeys.has(key) || keptByDictionary(key)) continue;
    result.total += 1;
    const english = en[key];
    const translatable = typeof english === 'string' && english.length > 0;
    if (!translatable) result.englishGone.push(key);
    else if (rules?.isProtected(key)) result.protected.push(key);
    else if (Object.hasOwn(builtin, key)) result.builtin.push(key);
    else result.other.push(key);
  }
  return result;
}

// 内蔵の日本語として監査するキーを集める。build と check が同じ集合を見るための関数。
// 機械訳の控えから抜けた分（removedBreakdown）に加えて、前の版のパックに無い新しいキーで
// Orca 内蔵の日本語が入っているものも入れる。内蔵の値が英語のまま追加されると、機械訳の
// 控えからも外れるので、これまでは ④ の対象にならなかった（1.4.310 の
// UsageMachineSwitcher.filterPlaceholder / noMachines がこの形）。
export function builtinAuditKeys({ previous = {}, candidateKeys = new Set(), en = {}, builtin = {},
  dictionary = {}, rules = null, basePack = null } = {}) {
  const breakdown = removedBreakdown({ previous, candidateKeys, en, builtin, dictionary, rules });
  const keys = [...breakdown.builtin];
  if (basePack) {
    const base = flatten(basePack);
    const seen = new Set(keys);
    for (const key of Object.keys(builtin)) {
      if (seen.has(key) || !Object.hasOwn(en, key) || Object.hasOwn(base, key)) continue;
      // 辞書で固定した訳は、build が内蔵より優先して入れるので監査の対象から外す。
      if (Object.hasOwn(dictionary, key)) continue;
      seen.add(key);
      keys.push(key);
    }
  }
  return { breakdown, keys };
}

// 内蔵の日本語が日本語の文字（かな・漢字）を含むか。値が英語のまま残っていないかを見る。
const JAPANESE_SCRIPT = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

// `{{count}}` のような差し込みと `<tag>` は語として数えない。
// 句読点つきの語（`stopped.`）と2文字の語（`to`）も、記号を取れば英文の語として数える。
const PLACEHOLDER_OR_TAG = /\{\{[^{}]*\}\}|<\/?[A-Za-z][^<>]*>/g;

// 訳す必要のある英文か。1語のラベルや識別子、`{{count}}` だけの書式は、
// 固有名詞・プレースホルダーとして英語のまま置かれることがあるので対象外にする。
export function needsJapanese(english) {
  if (typeof english !== 'string') return false;
  // 語数は見た目のままで数える（`{{count}} items` は2語）。英文かどうかは、
  // 差し込みとタグを外し、語の前後の記号を取った形で見る。
  const words = english.split(/\s+/).filter(Boolean);
  const letters = words.map((word) => word.replace(PLACEHOLDER_OR_TAG, ' ')
    .replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '')).filter(Boolean);
  return words.length >= 2 && letters.some((word) => /^[a-z]{2,}$/.test(word));
}

// 内蔵の訳が日本語の文字を含まなくても、意図して英語・略称のままにする値。
// キーごとに、期待する内蔵値と理由を書く。ここに無い英文や、値が変わったものは
// englishLeft に入り、チェック4の行と PR 本文の一覧に出る（停止はしない）。
export const BUILTIN_ENGLISH_ALLOWED = new Map([
  ['settings.experimental.macTerminalHostIdentity.kw.noRoute', {
    value: 'no route to host',
    reason: '設定検索のキーワード。OS のエラー文言 "no route to host" をそのまま検索語にする（表示本文は日本語）',
  }],
  ['components.native-chat.workerDock.workflowAgentCount', {
    value: 'Agent {{done}}/{{total}}',
    reason: 'Agent は Orca の日本語 UI でもそのまま使う製品用語（1.4.323 で追加）',
  }],
  ['sidebar.hoverCard.pullRequest', {
    value: 'PR {{reference}}',
    reason: 'PR は日本語 UI でも使う GitHub の標準略称（他の内蔵訳・辞書の "GitHub PR" と同じ）',
  }],
  ['sidebar.hoverCard.mergeRequest', {
    value: 'MR {{reference}}',
    reason: 'MR は日本語 UI でも使う GitLab の標準略称（他の内蔵訳・辞書の "GitLab MR" と同じ）',
  }],
]);

// 内蔵の日本語で足りるようになった訳を、値が本当に日本語か確かめる。
// notJapanese は英語のままの値（識別子などを含む）で、件数の上限はここで数える。
// englishLeft はそのうち理由つき許容にも当たらない英文で、止めずに一覧へ出す。
// 意図して英語・略称のままにする値は、キー・期待値・理由が一致するときだけ
// allowedEnglish に分ける（notJapanese には残す）。
export function builtinJapaneseAudit(entries = [], { allowed = BUILTIN_ENGLISH_ALLOWED } = {}) {
  const audit = {
    checked: 0, japanese: 0, notJapanese: [], englishLeft: [], englishLeftItems: [],
    allowedEnglish: [],
  };
  for (const { key, english, value } of Array.isArray(entries) ? entries : []) {
    if (typeof key !== 'string' || key.length === 0) continue;
    audit.checked += 1;
    if (typeof value === 'string' && JAPANESE_SCRIPT.test(value)) {
      audit.japanese += 1;
      continue;
    }
    audit.notJapanese.push(key);
    if (!needsJapanese(english)) continue;
    const exception = allowed instanceof Map ? allowed.get(key) : null;
    if (exception && typeof exception.reason === 'string' && exception.reason.trim().length > 0
      && exception.value === value) {
      audit.allowedEnglish.push({ key, reason: exception.reason });
    } else {
      audit.englishLeft.push(key);
      audit.englishLeftItems.push({
        key,
        english: typeof english === 'string' ? english : '',
        value: typeof value === 'string' ? value : '',
      });
    }
  }
  return audit;
}

// 内蔵の値を英語のまま置いてよいのは、製品名・サービス名・入力例・識別子・書式だけの値
// （1.4.308 では 1,769件中 54件）。1語のラベルやタイトルケースは語の形では英文と
// 見分けられないので、まとめて英語に戻ったときに止めるための上限をここに置く。
// 実測の 54件に対しては余裕があり、カタログが英語に戻れば数百件規模になるので止まる。
export const NOT_JAPANESE_LIMIT = 100;

export function builtinJapaneseProblems(audit, { limit = NOT_JAPANESE_LIMIT } = {}) {
  const countOf = (value) => (Array.isArray(value) ? value.length : Number(value));
  const count = countOf(audit?.englishLeft);
  if (!Number.isFinite(count)) return ['内蔵の日本語の確認結果がありません'];
  const problems = [];
  const notJapanese = countOf(audit?.notJapanese);
  if (Number.isFinite(notJapanese) && notJapanese > limit) {
    problems.push('内蔵の値が日本語でない件数が上限を超えました（' + notJapanese + '件 > 上限 '
      + limit + '件。内蔵の訳が英語に戻った疑い）');
  }
  return problems;
}

export async function build(args = {}) {
  if (!args.out && !args.estimateOnly) throw new Error('Specify --out <orca-japanese worktree>');
  const outDir = args.out ? path.resolve(args.out) : null;
  // The build tools live in tools/; never let a run write the package over them.
  const relativeOut = outDir && path.relative(path.join(ROOT, 'tools'), outDir);
  if (outDir && !relativeOut.startsWith('..' + path.sep) && relativeOut !== '..' && !path.isAbsolute(relativeOut)) {
    throw new Error('--out must be outside tools/');
  }
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const outPath = outDir && path.join(outDir, manifest.contributes.languagePacks[0].path);
  const prBodyPath = path.resolve(args.prBody || path.join(ROOT, 'translations', 'pr-body.md'));
  // The PR body may live anywhere except where it would overwrite the published package.
  if (outDir && (prBodyPath === outPath
    || [path.join(outDir, 'README.md'), path.join(outDir, 'LICENSE'), path.join(outDir, 'orca-plugin.json')]
      .includes(prBodyPath))) {
    throw new Error('--pr-body must not overwrite a package file');
  }
  const previousPack = outPath && fs.existsSync(outPath)
    ? flatten(JSON.parse(fs.readFileSync(outPath, 'utf8'))) : null;
  // 比較元のコミットに locales/ja.json が無いことがある。
  // そのときは --out の前回値（previousPack）を配布物の比較元にする。
  const baseFile = (name, { optional = false } = {}) => {
    try {
      return JSON.parse(execFileSync('git',
        ['show', `${args.prBase}:${name}`],
        { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
    } catch (error) {
      if (optional) return null;
      throw error;
    }
  };
  let reportBase = null;
  if (args.prBase) {
    const basePack = baseFile('locales/ja.json', { optional: true });
    reportBase = {
      machine: baseFile('translations/machine.ja.json'),
      dictionary: baseFile('translations/dictionary.ja.json'),
      pack: basePack ? flatten(basePack) : null,
      orcaVersion: baseFile('translations/build-info.json').orcaVersion,
    };
  }
  const { assets, orcaDir } = findOrcaInputs(args.assets, args.orcaDir);
  const archive = openOrcaArchive(orcaDir);
  const main = readMainCatalogs(archive);
  const rules = readCoverageRules(archive);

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
  const cache = {
    reused: 0, reusedFallbacks: 0, new: 0, changed: 0, removed: 0,
    removedTotal: 0, builtinCovered: 0, removedProtected: 0, removedEnglishGone: 0, retranslated: 0,
  };
  const candidates = [];
  const machine = {};
  const rejectedMachine = [];
  const pending = [];
  const missing = {};
  const valid = (value, english) => rules.accepts(value, english) && preservesFormat(english, value);

  for (const [key, english] of Object.entries(en)) {
    if (typeof english !== 'string' || english.length === 0 || rules.isProtected(key)) continue;
    const entry = Object.hasOwn(bundled, key) ? bundled[key] : undefined;
    const dictionaryMatch = entry?.source === english ? entry.translation : undefined;
    // 辞書の訳は、`override: true` が付いていれば内蔵の日本語訳より優先する。
    // オーナーが決めた訳を、内蔵訳がある文言にもそのまま反映するため。
    // 印のない辞書の訳はこれまでどおり、内蔵訳がない文言にだけ使う。
    if (dictionaryMatch !== undefined && (entry.override === true || !Object.hasOwn(builtin, key))) {
      if (!valid(dictionaryMatch, english)) {
        throw new Error('Invalid dictionary translation for ' + key + ' (length, placeholders, tags or newlines)');
      }
      setPath(pack, key, dictionaryMatch);
    } else if (Object.hasOwn(builtin, key)) {
      continue;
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

  if (args.noTranslate && pending.length) {
    throw new Error(`DeepL would receive ${pending.length} entries; stopped by --no-translate`);
  }
  const { translations, billedCharacters } = await translateMissing(pending, en, args);
  if (args.estimateOnly) return;

  const candidateKeys = new Set(candidates.map(([key]) => key));
  // A key that moved into the reviewed dictionary still ships, so it is not "removed".
  // 「内蔵の日本語で足りる」ようになった分も、訳が消えたわけではないので removed に数えない。
  // 数えるのは、英語キーが消えた・保護に変わったなど、それ以外の理由で機械訳の控えから落ちた分だけ。
  const { breakdown, keys: builtinAuditKeysList } = builtinAuditKeys({
    previous, candidateKeys, en, builtin, dictionary: bundled, rules,
    // 前の版のパックに無いキー（＝この版で新しく増えたキー）も監査する。
    basePack: reportBase?.pack ?? previousPack,
  });
  cache.removedTotal = breakdown.total;
  cache.builtinCovered = breakdown.builtin.length;
  cache.removedProtected = breakdown.protected.length;
  cache.removedEnglishGone = breakdown.englishGone.length;
  cache.removed = cache.removedProtected + cache.removedEnglishGone + breakdown.other.length;
  // 内蔵の日本語を理由に控えから外した訳と、新しく増えた内蔵訳は、値が本当に日本語か確かめる。
  // 英語のまま残っていても止めず、件数と一覧（キー・英語・内蔵の値）を build-info に残す。
  const builtinAudit = builtinJapaneseAudit(builtinAuditKeysList.map((key) => ({
    key, english: en[key], value: builtin[key],
  })));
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
  console.log('Built-in Japanese: ' + builtinAudit.checked + ' removed keys; not Japanese '
    + builtinAudit.notJapanese.length + '; English left ' + builtinAudit.englishLeft.length);
  for (const key of builtinAudit.englishLeft.slice(0, 10)) {
    console.warn('Built-in Japanese is still English: ' + key);
  }
  console.log('DeepL billed characters: ' + billedCharacters);
  for (const { key, reason } of rejectedMachine) console.warn('English fallback (' + reason + '): ' + key);
  console.log('Coverage: ' + coverage + '% (' + translatedCoverage + '/' + mainKeys.length + ')');
  if (coverage < 80) throw new Error('Orca catalog coverage is below 80%');

  writeJson(MACHINE_PATH, machine);
  writeJson(MISSING_PATH, missing);
  const nextInfo = {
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
    // 「内蔵の日本語で足りる」と判定した訳の数と、その値が日本語だったか。
    // 少数の識別子・固有名詞・書式だけの値は notJapanese に入る（止めない）。
    // 2語以上の英文がそのまま残った englishLeft は止めず、PR 本文に一覧で出す。
    // 英語のままの値も notJapanese に含まれ、その件数が上限を超えれば check 4 が止める。
    builtinJapanese: {
      checked: builtinAudit.checked,
      japanese: builtinAudit.japanese,
      notJapanese: builtinAudit.notJapanese.length,
      englishLeft: builtinAudit.englishLeft.length,
      englishLeftItems: builtinAudit.englishLeftItems,
      allowedEnglish: builtinAudit.allowedEnglish.length,
      // 日本語でない値をこの件数まで許す（超えたら check 4 が止める）。PR 本文にも出す。
      limit: NOT_JAPANESE_LIMIT,
      notJapaneseSample: builtinAudit.notJapanese.slice(0, 20),
      englishLeftSample: builtinAudit.englishLeft.slice(0, 10),
      allowedEnglishSample: builtinAudit.allowedEnglish.map(({ key }) => key).slice(0, 10),
    },
    deeplTranslatedKeys: translations.size,
    missing: Object.keys(missing).length,
    missingMain: missingMain.length,
    coveragePercent: coverage,
    deeplBilledCharacters: billedCharacters,
    formatRejections,
    rejectedMachine,
  };
  // A rebuild that produced the same record must not dirty the file just to change builtAt;
  // otherwise a force re-run of the same version would need a version bump for nothing.
  const previousInfo = (() => {
    try { return JSON.parse(fs.readFileSync(INFO_PATH, 'utf8')); } catch { return null; }
  })();
  const unchanged = previousInfo
    && JSON.stringify({ ...nextInfo, builtAt: previousInfo.builtAt }) === JSON.stringify(previousInfo);
  writeJson(INFO_PATH, unchanged ? previousInfo : nextInfo);
  const packVersion = writePackageFiles(outDir, archive.version, args.version, {
    jaCount: Object.keys(packFlat).length,
    dictionaryCount: Object.keys(bundled).length,
    machineCount: Object.keys(machine).length,
  });
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  writeJson(outPath, pack, { compact: true });
  const info = JSON.parse(fs.readFileSync(INFO_PATH, 'utf8'));
  // 2 回目の build（--no-translate）は、1 回目が DeepL で埋めた控えをそのまま使うので
  // 変化量は 0 になる。PR 本文に出す数字は 1 回目の記録（--report-info）から取る。
  const reportInfo = args.reportInfo
    ? JSON.parse(fs.readFileSync(path.resolve(args.reportInfo), 'utf8')) : info;
  fs.mkdirSync(path.dirname(prBodyPath), { recursive: true });
  fs.writeFileSync(prBodyPath, renderPrBody({ previousMachine: reportBase?.machine ?? previous, machine,
    previousPack: reportBase?.pack ?? previousPack, pack: packFlat, info: reportInfo, version: packVersion,
    dictionary: bundled, previousDictionary: reportBase?.dictionary,
    previousOrcaVersion: reportBase?.orcaVersion }));
  console.log('PR body: ' + prBodyPath);
  console.log('Orca ' + archive.version + ': ' + outPath);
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
