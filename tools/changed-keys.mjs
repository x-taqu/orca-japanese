#!/usr/bin/env node
// List the machine-translated keys that changed since the snapshot taken before the build.
import fs from 'node:fs';

const args = {};
for (let i = 2; i < process.argv.length; i += 1) {
  if (process.argv[i] === '--before') args.before = process.argv[++i];
  else if (process.argv[i] === '--after') args.after = process.argv[++i];
  else if (process.argv[i] === '--out') args.out = process.argv[++i];
}
if (!args.before || !args.after) throw new Error('Specify --before and --after');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const before = read(args.before);
const after = read(args.after);
const keys = Object.keys(after).filter((key) => {
  const entry = after[key];
  if (typeof entry?.translation !== 'string') return false;
  const prior = before[key];
  return !prior || prior.source !== entry.source || prior.translation !== entry.translation;
});
if (args.out) fs.writeFileSync(args.out, JSON.stringify(keys, null, 2) + '\n');
console.log(keys.length + ' changed keys');
