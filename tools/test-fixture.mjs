// Shared fixtures for CLI tests. Not used by the published pack.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOLS = path.dirname(fileURLToPath(import.meta.url));
const RULE_MAIN = [
  'const rules={keys:`__protected`.split(`,`),prefixes:[`__`]};',
  'const exceptions=new Set(`auto.components.settings.PluginsSettingsSection.a`.split(`,`));',
  'const settings=`auto.components.settings.`,x=/^plugin/i;',
  'const limits=100000,a=1,b=3,c=/_(?:zero|one|two|few|many|other)$/;',
].join('\n');

// Write a minimal Orca app whose archive carries the coverage rules and the main catalogs.
// The renderer assets carry the English and Japanese defaults the build reads.
export function writeOrcaFixture(root, {
  version = '1.4.323', en = {}, ja = {}, mainEn = en, mainJa = {},
} = {}) {
  const app = path.join(root, 'app');
  const resources = path.join(app, 'resources');
  const unpacked = path.join(resources, 'app.asar.unpacked');
  const chunks = path.join(unpacked, 'out', 'main', 'chunks');
  const assets = path.join(unpacked, 'out', 'renderer', 'assets');
  fs.mkdirSync(chunks, { recursive: true });
  fs.mkdirSync(assets, { recursive: true });

  const packageJson = Buffer.from(JSON.stringify({ version }));
  const main = Buffer.from(RULE_MAIN);
  const tree = {
    files: {
      'package.json': { size: packageJson.length, offset: '0' },
      out: { files: { main: { files: {
        'index.js': { size: main.length, offset: String(packageJson.length) },
      } } } },
    },
  };
  const json = Buffer.from(JSON.stringify(tree));
  const header = Buffer.alloc(16);
  header.writeUInt32LE(4, 0);
  header.writeUInt32LE(8 + json.length, 4);
  header.writeUInt32LE(4 + json.length, 8);
  header.writeUInt32LE(json.length, 12);
  fs.writeFileSync(path.join(resources, 'app.asar'), Buffer.concat([header, json, packageJson, main]));

  fs.writeFileSync(path.join(chunks, 'en-main.json'), JSON.stringify(mainEn));
  fs.writeFileSync(path.join(chunks, 'ja-main.js'),
    'var jaMain=' + JSON.stringify(mainJa) + ';exports.default=jaMain;');
  fs.writeFileSync(path.join(assets, 'en-renderer.json'), JSON.stringify(en));
  fs.writeFileSync(path.join(assets, 'ja-local.json'), JSON.stringify(ja));
  return app;
}

// Copy the tools the CLI runs need into a scratch root, so tests never touch the real repo.
export function prepareToolRoot(root) {
  const target = path.join(root, 'tools');
  fs.mkdirSync(target, { recursive: true });
  for (const name of fs.readdirSync(TOOLS)) {
    if (name === 'templates') continue;
    if (!name.endsWith('.mjs') || name.endsWith('.test.mjs')) continue;
    fs.copyFileSync(path.join(TOOLS, name), path.join(target, name));
  }
  fs.cpSync(path.join(TOOLS, 'templates'), path.join(target, 'templates'), { recursive: true });
  return target;
}
