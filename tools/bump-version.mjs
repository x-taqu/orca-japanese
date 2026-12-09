#!/usr/bin/env node
// Raise the patch number of a published manifest once per Orca release.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = process.argv[2] && !process.argv[2].startsWith('--')
  ? process.argv[2] : path.join('orca-plugin.json');

try {
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  const match = String(manifest.version).match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) throw new Error('manifest version is not x.y.z: ' + manifest.version);
  manifest.version = [match[1], match[2], Number(match[3]) + 1].join('.');
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
  console.log(manifest.version);
} catch (error) {
  console.error('Bump failed: ' + error.message);
  process.exitCode = 1;
}
