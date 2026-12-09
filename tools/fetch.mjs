#!/usr/bin/env node
// Download an official Orca release and unpack the app that carries the English catalog.
// No API keys are needed here: this stage only talks to the public release assets.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = 'stablyai/orca';
const PLATFORMS = {
  windows: { asset: 'orca-windows-setup.exe', yml: 'latest.yml' },
  mac: { asset: 'Orca-{version}-arm64-mac.zip', yml: 'latest-mac.yml' },
};

export function parseArgs(argv) {
  const args = {};
  const options = new Map([
    ['--version', 'version'], ['--out', 'out'], ['--platform', 'platform'],
    ['--work', 'work'], ['--record', 'record'],
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log('node tools/fetch.mjs --version v1.4.299 --out <dir> [--platform windows|mac] [--work <dir>] [--record <file>]');
      process.exit(0);
    }
    if (options.has(arg) && argv[i + 1] && !argv[i + 1].startsWith('--')) args[options.get(arg)] = argv[++i];
    else throw new Error('Unknown or incomplete option: ' + arg);
  }
  if (!args.version || !args.out) throw new Error('Specify --version and --out');
  args.platform = args.platform || 'windows';
  if (!PLATFORMS[args.platform]) throw new Error('Unknown platform: ' + args.platform);
  return args;
}

function apiBase() {
  return process.env.GITHUB_API_URL || 'https://api.github.com';
}

async function github(url) {
  const headers = {
    'User-Agent': 'orca-japanese-pack-builder',
    Accept: 'application/vnd.github+json',
  };
  if (process.env.GITHUB_TOKEN) headers.Authorization = 'Bearer ' + process.env.GITHUB_TOKEN;
  const response = await fetch(url.startsWith('http') ? url : apiBase() + url, {
    headers,
    redirect: 'follow',
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error('GitHub HTTP ' + response.status + ' for ' + url);
  return response;
}

async function download(url, file, { size, sha512 } = {}) {
  if (size && fs.existsSync(file) && fs.statSync(file).size === size) {
    if (!sha512 || sha512Base64(file) === sha512) {
      console.log('Reusing verified ' + path.basename(file));
      return size;
    }
  }
  const response = await github(url);
  const body = Buffer.from(await response.arrayBuffer());
  fs.writeFileSync(file, body);
  return body.length;
}

function sha512Base64(file) {
  return createHash('sha512').update(fs.readFileSync(file)).digest('base64');
}

// Latest yml is a small YAML document; only the scalar fields we verify are read.
export function readLatestYml(text) {
  const unquote = (value) => value.trim().replace(/^['"]|['"]$/g, '');
  const version = /^version:\s*(.+)$/m.exec(text)?.[1];
  const pathValue = /^path:\s*(.+)$/m.exec(text)?.[1];
  // latest-mac.yml lists x64 first and arm64 second. The caller may ask for either,
  // so keep every entry instead of only the first.
  const files = [...text.matchAll(/^\s*-\s*url:\s*(.+)\n\s*sha512:\s*(.+)\n\s*size:\s*(\d+)\s*$/gm)]
    .map((match) => ({ asset: unquote(match[1]), sha512: unquote(match[2]), size: Number(match[3]) }));
  const topSha = /^sha512:\s*(.+)$/m.exec(text)?.[1];
  if (!version || files.length === 0) throw new Error('latest.yml does not look like an Orca update file');
  const first = files[0];
  return {
    version: unquote(version),
    path: pathValue ? unquote(pathValue) : first.asset,
    asset: first.asset,
    sha512: first.sha512,
    size: first.size,
    files,
    topSha512: topSha ? unquote(topSha) : null,
  };
}

function find7z() {
  const candidates = [
    process.env.SEVEN_ZIP,
    'C:\\Program Files\\7-Zip\\7z.exe',
    'C:\\Program Files (x86)\\7-Zip\\7z.exe',
    '7z', '7za', '7zz',
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ['i'], { stdio: 'ignore' });
      return candidate;
    } catch { /* try the next one */ }
  }
  throw new Error('7-Zip not found. Install p7zip (7z) and retry.');
}

function run(command, args, options = {}) {
  return execFileSync(command, args, { stdio: 'inherit', ...options });
}

function prune(outDir) {
  // The build reads app.asar, main chunks and renderer assets. Keep those and drop the rest
  // so the CI artifact stays small (the full unpacked app is several hundred MB).
  for (const name of fs.readdirSync(outDir)) {
    if (name !== 'resources') fs.rmSync(path.join(outDir, name), { recursive: true, force: true });
  }
  const resources = path.join(outDir, 'resources');
  const unpacked = path.join(resources, 'app.asar.unpacked');
  if (fs.existsSync(unpacked)) {
    for (const name of fs.readdirSync(unpacked)) {
      if (name !== 'out') fs.rmSync(path.join(unpacked, name), { recursive: true, force: true });
    }
  }
  const unpackedOut = path.join(unpacked, 'out');
  if (fs.existsSync(unpackedOut)) {
    for (const name of fs.readdirSync(unpackedOut)) {
      if (name !== 'main' && name !== 'renderer') {
        fs.rmSync(path.join(unpackedOut, name), { recursive: true, force: true });
      }
    }
  }
  if (fs.existsSync(resources)) {
    for (const name of fs.readdirSync(resources)) {
      if (name !== 'app.asar' && name !== 'app.asar.unpacked') {
        fs.rmSync(path.join(resources, name), { recursive: true, force: true });
      }
    }
  }
}

function extractWindows(setupFile, workDir, outDir) {
  const sevenZip = find7z();
  const nsisDir = path.join(workDir, 'nsis');
  fs.rmSync(nsisDir, { recursive: true, force: true });
  run(sevenZip, ['x', setupFile, '-o' + nsisDir, '-y', '-bso0', '-bsp0']);
  const bundle = fs.readdirSync(nsisDir, { recursive: true })
    .map((name) => path.join(nsisDir, name))
    .find((file) => /app-(?:64|32)\.7z$/.test(file));
  if (!bundle) throw new Error('app-64.7z was not found inside the installer');
  fs.rmSync(outDir, { recursive: true, force: true });
  run(sevenZip, ['x', bundle, '-o' + outDir, '-y', '-bso0', '-bsp0']);
}

function unzip(file, destination) {
  if (process.platform === 'win32') {
    run('tar', ['-xf', file, '-C', destination]);
  } else {
    run('unzip', ['-q', '-o', file, '-d', destination]);
  }
}

function extractMac(zipFile, workDir, outDir) {
  const unpacked = path.join(workDir, 'mac');
  fs.rmSync(unpacked, { recursive: true, force: true });
  fs.mkdirSync(unpacked, { recursive: true });
  unzip(zipFile, unpacked);
  const candidates = fs.readdirSync(unpacked).map((name) => path.join(unpacked, name, 'Contents', 'Resources'))
    .filter((dir) => fs.existsSync(path.join(dir, 'app.asar')));
  if (candidates.length === 0) throw new Error('app.asar was not found inside the macOS archive');
  // Keep the same <app>/resources/app.asar layout as the Windows extraction, because
  // build.mjs, en-catalog.mjs and the workflow all expect it.
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, 'resources'), { recursive: true });
  fs.cpSync(candidates[0], path.join(outDir, 'resources'), { recursive: true });
}

export async function fetchRelease({ version, out, platform = 'windows', work, record }) {
  const tag = version.startsWith('v') ? version : 'v' + version;
  const plain = tag.replace(/^v/, '');
  const workDir = path.resolve(work || path.join(os.tmpdir(), 'orca-pack-fetch-' + plain));
  fs.mkdirSync(workDir, { recursive: true });

  const release = await (await github(`/repos/${REPO}/releases/tags/${tag}`)).json();
  if (release.draft || release.prerelease) throw new Error(tag + ' is not an official release');
  const meta = PLATFORMS[platform];
  const assetName = meta.asset.replace('{version}', plain);
  const assets = new Map(release.assets.map((asset) => [asset.name, asset]));
  if (!assets.has(assetName)) throw new Error('Release ' + tag + ' has no ' + assetName);
  const ymlName = meta.yml;
  if (!assets.has(ymlName)) throw new Error('Release ' + tag + ' has no ' + ymlName);

  const ymlFile = path.join(workDir, ymlName);
  const assetFile = path.join(workDir, assetName);
  await download(assets.get(ymlName).browser_download_url, ymlFile);
  const latest = readLatestYml(fs.readFileSync(ymlFile, 'utf8'));
  if (latest.version !== plain) throw new Error('latest.yml is for ' + latest.version + ', not ' + plain);
  const chosen = latest.files.find((file) => file.asset === assetName);
  if (!chosen) throw new Error('latest.yml has no ' + assetName);

  const bytes = await download(assets.get(assetName).browser_download_url, assetFile,
    { size: chosen.size, sha512: chosen.sha512 });
  if (chosen.size !== bytes) throw new Error('size mismatch: expected ' + chosen.size + ', got ' + bytes);
  const digest = sha512Base64(assetFile);
  // The top-level sha512 belongs to the default file (the first entry), not to every entry.
  if (digest !== chosen.sha512 || (latest.asset === assetName && latest.topSha512 && digest !== latest.topSha512)) {
    throw new Error('sha512 mismatch for ' + assetName);
  }
  console.log('Verified ' + assetName + ': ' + bytes + ' bytes, sha512 ' + digest.slice(0, 12) + '…');

  if (platform === 'windows') extractWindows(assetFile, workDir, out);
  else extractMac(assetFile, workDir, out);
  prune(out);
  if (!fs.existsSync(path.join(out, 'resources', 'app.asar'))) {
    throw new Error('app.asar is missing after unpacking ' + assetName);
  }
  const result = {
    version: plain,
    tag,
    platform,
    platformAsset: assetName,
    size: bytes,
    latestSize: latest.size,
    sha512: digest,
    latestSha512: latest.sha512,
    verified: true,
    extractedAt: new Date().toISOString(),
  };
  const recordFile = path.resolve(record || path.join(workDir, 'fetch-record.json'));
  fs.mkdirSync(path.dirname(recordFile), { recursive: true });
  fs.writeFileSync(recordFile, JSON.stringify(result, null, 2) + '\n');
  console.log('Extracted to ' + path.resolve(out));
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await fetchRelease(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error('Fetch failed: ' + error.message);
    process.exitCode = 1;
  }
}
