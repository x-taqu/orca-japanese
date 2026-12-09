import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runChecks } from './check.mjs';

const gitleaks = process.env.GITLEAKS || 'gitleaks';
let available = true;
try {
  execFileSync(gitleaks, ['version'], { stdio: 'ignore' });
} catch {
  available = false;
}

// Actions runs the workspace under /home/runner/work/<repo>/<repo>. A broad /work/ allowlist
// used to hide the entire repository there, so this test keeps the runner-shaped path.
test('gitleaks still detects a root secret under a /work/ runner path', { skip: !available }, async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ja-pack-gitleaks-test-'));
  const repo = path.join(base, 'runner', 'work', 'x', 'y', 'repo');
  fs.mkdirSync(path.join(repo, 'app'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'work'), { recursive: true });
  // Build the fake token at runtime so this test file itself is not a gitleaks finding.
  const fake = (suffix) => 'ghp_' + suffix;
  fs.writeFileSync(path.join(repo, 'leak.txt'), 'token = ' + fake('A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8') + '\n');
  fs.writeFileSync(path.join(repo, 'app', 'leak.txt'), 'token = ' + fake('Z1y2X3w4V5u6T7s8R9q0P1o2N3m4L5k6J7i8') + '\n');
  fs.writeFileSync(path.join(repo, 'work', 'leak.txt'), 'token = ' + fake('Q1w2E3r4T5y6U7i8O9p0A1s2D3f4G5h6J7k8') + '\n');
  try {
    const results = await runChecks({ work: repo, base: 'HEAD', only: '6', gitleaks });
    assert.equal(results.length, 1);
    assert.equal(results[0].id, 6);
    assert.equal(results[0].ok, false);
    assert.match(results[0].detail, /^1 findings: github-pat/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
