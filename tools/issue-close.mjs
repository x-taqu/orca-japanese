#!/usr/bin/env node
// Decide which old result Issues may be closed. Kept as a tool so the workflow and the tests run
// the same judgement: only GitHub Actions' bot, only exact "日本語パック X.Y.Z" titles, and only
// versions strictly older than this run. Anything else is left alone.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RESULT_TITLE = /^日本語パック (\d+)\.(\d+)\.(\d+)$/;

export function isGithubActionsBot(author) {
  return author?.is_bot === true
    && typeof author.login === 'string'
    && author.login.includes('github-actions');
}

export function resultVersion(title) {
  const match = RESULT_TITLE.exec(String(title ?? ''));
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

export function compareVersions(left, right) {
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  }
  return 0;
}

export function closeCandidates(issues, currentVersion) {
  const current = resultVersion('日本語パック ' + currentVersion);
  if (!current || !Array.isArray(issues)) return [];
  return issues.filter((issue) => isGithubActionsBot(issue?.author)
    && resultVersion(issue?.title) !== null
    && compareVersions(resultVersion(issue.title), current) < 0);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--help' || argv[i] === '-h') {
      console.log('node tools/issue-close.mjs --version <X.Y.Z> --input issues.json');
      process.exit(0);
    }
    if (!argv[i].startsWith('--')) throw new Error('Unknown argument: ' + argv[i]);
    args[argv[i].slice(2)] = argv[++i];
  }
  if (!args.version || !args.input) throw new Error('--version and --input are required');
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const issues = JSON.parse(fs.readFileSync(args.input, 'utf8').replace(/^\uFEFF/, ''));
  for (const issue of closeCandidates(issues, args.version)) {
    process.stdout.write(issue.number + '\t' + issue.title + '\n');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error('Issue close selection failed: ' + error.message);
    process.exitCode = 1;
  }
}
