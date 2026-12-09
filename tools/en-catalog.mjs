#!/usr/bin/env node
// Dump or compare the English interface catalog read from an unpacked Orca app.
// Usage:
//   node tools/en-catalog.mjs --orca-dir <app> --out <file>
//   node tools/en-catalog.mjs --compare <windows.json> <mac.json>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readOrcaCatalogs } from './build.mjs';

function args(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--orca-dir') options.orcaDir = argv[++i];
    else if (argv[i] === '--out') options.out = argv[++i];
    else if (argv[i] === '--compare') { options.a = argv[++i]; options.b = argv[++i]; }
    else throw new Error('Unknown option: ' + argv[i]);
  }
  return options;
}

function sorted(catalog) {
  return Object.fromEntries(Object.keys(catalog).sort().map((key) => [key, catalog[key]]));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = args(process.argv.slice(2));
  try {
    if (options.a && options.b) {
      const a = JSON.parse(fs.readFileSync(options.a, 'utf8'));
      const b = JSON.parse(fs.readFileSync(options.b, 'utf8'));
      const onlyA = Object.keys(a).filter((key) => !(key in b));
      const onlyB = Object.keys(b).filter((key) => !(key in a));
      const changed = Object.keys(a).filter((key) => key in b && a[key] !== b[key]);
      console.log(JSON.stringify({
        a: options.a, b: options.b,
        aKeys: Object.keys(a).length, bKeys: Object.keys(b).length,
        onlyA, onlyB, changed: changed.slice(0, 50), changedCount: changed.length,
      }, null, 2));
      process.exitCode = onlyA.length || onlyB.length || changed.length ? 1 : 0;
    } else {
      const catalogs = readOrcaCatalogs({ orcaDir: options.orcaDir });
      const output = sorted(catalogs.en);
      const file = options.out || 'en-catalog.json';
      fs.writeFileSync(file, JSON.stringify(output, null, 2) + '\n');
      console.log('Orca ' + catalogs.version + ': ' + Object.keys(output).length + ' English strings -> ' + file);
    }
  } catch (error) {
    console.error('Failed: ' + error.message);
    process.exitCode = 1;
  }
}
