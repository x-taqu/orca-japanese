import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { catalogProblems, runChecks } from './check.mjs';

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

const stubRules = {
  isProtected: (key) => key.startsWith('__'),
  accepts: (value, source) => typeof value === 'string' && value.trim().length > 0
    && value.length <= Math.max(10, source.length * 3),
};

test('check 3 compares the final ja.json with every renderer and main key', () => {
  const en = { 'main.save': 'Save', 'renderer.open': 'Open', '__protected': 'Skip' };
  const good = catalogProblems({
    en, rules: stubRules,
    ja: { main: { save: '保存' }, renderer: { open: '開く' } },
  });
  assert.deepEqual(good.problems, []);

  // rendererEn-only key missing: the old check (which iterated ja.json keys only) passed this.
  const missingRenderer = catalogProblems({ en, rules: stubRules, ja: { main: { save: '保存' } } });
  assert.ok(missingRenderer.missing.includes('renderer.open'));
  assert.match(missingRenderer.problems.join(' '), /keys missing from ja\.json/);

  const empty = catalogProblems({
    en, rules: stubRules,
    ja: { main: { save: '保存' }, renderer: { open: '   ' } },
  });
  assert.ok(empty.empty.includes('renderer.open'));
  assert.match(empty.problems.join(' '), /empty translations/);

  // A protected key may stay in English and is not reported.
  assert.equal(catalogProblems({ en, rules: stubRules, ja: {} }).missing.includes('__protected'), false);

  // No rules means the protected/translatable split is unknown; that must stop, not pass.
  const noRules = catalogProblems({ en, rules: null, ja: {} });
  assert.match(noRules.problems.join(' '), /coverage rules unavailable/);
});

test('check 3 fails when the final file is missing or empty even if build-info says 100%', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ja-pack-check3-test-'));
  try {
    fs.mkdirSync(path.join(base, 'locales'), { recursive: true });
    fs.mkdirSync(path.join(base, 'translations'), { recursive: true });
    const enFile = path.join(base, 'en.json');
    fs.writeFileSync(enFile, JSON.stringify({ 'main.save': 'Save', 'renderer.open': 'Open' }));
    // The old build-info is from before the final rebuild and claims everything is fine.
    fs.writeFileSync(path.join(base, 'translations', 'build-info.json'), JSON.stringify({
      orcaVersion: '1.4.299', missing: 0, missingMain: 0, coveragePercent: 100,
      translatedKeys: 2, enKeys: 2, formatRejections: 0,
    }));
    fs.writeFileSync(path.join(base, 'locales', 'ja.json'), JSON.stringify({ main: { save: '保存' } }));
    const results = await runChecks({ work: base, base: 'HEAD', only: '3', en: enFile, rules: stubRules });
    assert.equal(results[0].id, 3);
    assert.equal(results[0].ok, false);
    assert.match(results[0].detail, /renderer\.open/);

    fs.writeFileSync(path.join(base, 'locales', 'ja.json'), '{}');
    const empty = await runChecks({ work: base, base: 'HEAD', only: '3', en: enFile, rules: stubRules });
    assert.equal(empty[0].ok, false);
    assert.match(empty[0].detail, /keys missing/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
