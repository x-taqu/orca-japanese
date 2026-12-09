import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { catalogProblems, enKeyProblems, findResiduals, removedLimits, removedProblems, runChecks, updatePrVersion } from './check.mjs';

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

test('removed limits grow by patch gap, then stop at 3% / 100', () => {
  assert.deepEqual(removedLimits({ previousVersion: '1.4.295', version: '1.4.296' }),
    { gap: 1, versions: 1, strict: false, ratio: 0.01, absolute: 50 });
  assert.deepEqual(removedLimits({ previousVersion: '1.4.295', version: '1.4.297' }),
    { gap: 2, versions: 2, strict: false, ratio: 0.02, absolute: 100 });
  assert.deepEqual(removedLimits({ previousVersion: '1.4.295', version: '1.4.298' }),
    { gap: 3, versions: 3, strict: false, ratio: 0.03, absolute: 100 });
  const six = removedLimits({ previousVersion: '1.4.295', version: '1.4.301' });
  assert.deepEqual(six, { gap: 6, versions: 3, strict: false, ratio: 0.03, absolute: 100 });
  const long = removedLimits({ previousVersion: '1.4.289', version: '1.4.301' });
  assert.equal(long.gap, 12);
  assert.equal(long.ratio, 0.03);
  assert.equal(long.absolute, 100);
  // A different major/minor, a missing record, or an older manual version: strict side.
  assert.deepEqual(removedLimits({ previousVersion: '1.3.999', version: '1.4.301' }),
    { gap: 1, versions: 1, strict: false, ratio: 0.01, absolute: 50 });
  assert.deepEqual(removedLimits({ version: '1.4.301' }),
    { gap: 1, versions: 1, strict: false, ratio: 0.01, absolute: 50 });
  assert.equal(removedLimits({ previousVersion: '1.4.305', version: '1.4.301' }).gap, 1);
  // A residual key keeps the single-version limits even after a long gap.
  assert.deepEqual(removedLimits({ previousVersion: '1.4.295', version: '1.4.301', strict: true }),
    { gap: 6, versions: 1, strict: true, ratio: 0.01, absolute: 50 });
});

test('removal judgements use the measured cap and the residual gate', () => {
  const one = removedProblems({ removed: 34, previousCount: 1972, previousVersion: '1.4.295', version: '1.4.296' });
  assert.ok(one.problems.some((problem) => /1\.72% > 1%/.test(problem)));

  const six = removedProblems({ removed: 34, previousCount: 1972, previousVersion: '1.4.295', version: '1.4.301' });
  assert.deepEqual(six.problems, []);
  assert.equal(six.limits.ratio, 0.03);
  assert.equal(six.limits.absolute, 100);

  // Exactly at 3% passes; a hair over stops.
  assert.deepEqual(removedProblems({ removed: 30, previousCount: 1000, previousVersion: '1.4.295', version: '1.4.301' }).problems, []);
  assert.ok(removedProblems({ removed: 301, previousCount: 10_000, previousVersion: '1.4.295', version: '1.4.301' })
    .problems.some((problem) => /3\.01% > 3%/.test(problem)));

  // Exactly 100 entries passes; 101 stops even when the ratio is tiny.
  assert.deepEqual(removedProblems({ removed: 100, previousCount: 1_000_000, previousVersion: '1.4.295', version: '1.4.301' }).problems, []);
  assert.deepEqual(removedProblems({ removed: 101, previousCount: 1_000_000, previousVersion: '1.4.295', version: '1.4.301' }).problems,
    ['removed=101 > 100（3版分）']);

  // 2 versions allow 2%; 1.9% passes and 2.1% stops.
  assert.deepEqual(removedProblems({ removed: 19, previousCount: 1000, previousVersion: '1.4.295', version: '1.4.297' }).problems, []);
  assert.ok(removedProblems({ removed: 21, previousCount: 1000, previousVersion: '1.4.295', version: '1.4.297' })
    .problems.some((problem) => /2\.10% > 2%/.test(problem)));

  // A residual key forces the 1-version judgement.
  const residual = removedProblems({ removed: 20, previousCount: 1000, previousVersion: '1.4.295', version: '1.4.301', strict: true });
  assert.ok(residual.problems.some((problem) => /2\.00% > 1%/.test(problem)));
  assert.match(residual.problems.join(' '), /取り出し漏れの疑い/);
});

test('findResiduals finds main sources and renderer keys in the app', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ja-pack-residual-test-'));
  const chunks = path.join(base, 'resources', 'app.asar.unpacked', 'out', 'main', 'chunks');
  const assets = path.join(base, 'resources', 'app.asar.unpacked', 'out', 'renderer', 'assets');
  fs.mkdirSync(chunks, { recursive: true });
  fs.mkdirSync(assets, { recursive: true });
  // Main catalog is nested JSON: the dotted key name never appears, but its English source does.
  fs.writeFileSync(path.join(chunks, 'en-test.json'), JSON.stringify({
    sidebar: {
      agentSummary: {
        agentCount_one: 'Matches 1 workspace now',
        rustTerminal: { terminal: 'terminal' },
      },
    },
  }));
  // Renderer defaults keep the key name in JS.
  fs.writeFileSync(path.join(assets, 'x.js'), 't(`renderer.open`,"Open"); t("ui.save","Save");');
  const entries = [
    { key: 'sidebar.agentSummary.agentCount_one', source: 'Matches 1 workspace now' },
    { key: 'renderer.open', source: 'Open' },
    // A short source is ignored: "terminal" occurs all over the app.
    { key: 'sidebar.agentSummary.rustTerminal.terminal', source: 'terminal' },
    { key: 'ui.sav', source: 'Not present anywhere' },
    { key: 'ui.gone', source: 'Also absent' },
  ];
  try {
    const found = findResiduals(base, entries);
    assert.equal(found.scanned, true);
    assert.equal(found.checked, 5);
    assert.deepEqual([...found.found].sort(), ['renderer.open', 'sidebar.agentSummary.agentCount_one']);
    assert.ok(found.files >= 1);
    assert.equal(findResiduals(path.join(base, 'missing'), entries).scanned, false);
    assert.equal(findResiduals(base, []).scanned, true);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('check 7 recognises old and new update PR titles', () => {
  assert.equal(updatePrVersion('Orca 1.4.302 に合わせて日本語パックを更新'), '1.4.302');
  assert.equal(updatePrVersion('日本語パック 1.4.303'), '1.4.303');
  assert.equal(updatePrVersion('日本語パック v1.4.304'), '1.4.304');
  assert.equal(updatePrVersion('日本語パックの表紙を直す'), '');
});

test('a large drop in enKeys is reported independently of the removed count', () => {
  assert.deepEqual(enKeyProblems({ baseInfo: { enKeys: 1000 }, info: { enKeys: 980 } }), []);
  assert.deepEqual(enKeyProblems({ baseInfo: { enKeys: 1000 }, info: { enKeys: 979 } }),
    ['enKeys 979 < 980（2%超の減少）']);
  assert.deepEqual(enKeyProblems({ baseInfo: null, info: { enKeys: 1 } }), []);
});

async function makeBaseRepo({ machineKeys, version = '1.4.295', enMissing = [] }) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ja-pack-check4-test-'));
  execFileSync('git', ['init', '-q'], { cwd: base });
  fs.mkdirSync(path.join(base, 'translations'), { recursive: true });
  const machine = {};
  for (const key of machineKeys) machine[key] = { source: 'English ' + key, translation: '訳 ' + key };
  const parsedKeys = machineKeys.filter((key) => !enMissing.includes(key));
  fs.writeFileSync(path.join(base, 'translations', 'machine.ja.json'), JSON.stringify(machine));
  fs.writeFileSync(path.join(base, 'translations', 'build-info.json'),
    JSON.stringify({ orcaVersion: version, enKeys: parsedKeys.length }));
  execFileSync('git', ['add', '-A'], { cwd: base });
  execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'base'], { cwd: base });
  const enPath = path.join(base, 'en.json');
  fs.writeFileSync(enPath, JSON.stringify(Object.fromEntries(parsedKeys.map((key) => [key, 'English ' + key]))));
  const writeInfo = (name, orcaVersion) => {
    const file = path.join(base, name);
    fs.writeFileSync(file, JSON.stringify({
      orcaVersion, enKeys: parsedKeys.length, machineCache: { removed: 20 },
      deeplTranslatedKeys: 0, deeplBilledCharacters: 0,
    }));
    return file;
  };
  return {
    base, enPath,
    infoPath: writeInfo('info.json', '1.4.301'),
    infoOne: writeInfo('info-one.json', '1.4.296'),
  };
}

test('runChecks reads the previous version from the base build-info', async () => {
  const repo = await makeBaseRepo({ machineKeys: Array.from({ length: 1000 }, (_, i) => 'ui.' + i) });
  try {
    // 20/1000 = 2%: passes with a 6-version gap, stops when the base is only one version old.
    const six = await runChecks({
      work: repo.base, base: 'HEAD', only: '4', en: repo.enPath,
      finalInfo: repo.infoPath, translatedInfo: repo.infoPath,
    });
    assert.equal(six[0].ok, true, six[0].detail);
    assert.match(six[0].detail, /for 3 versions/);
    assert.match(six[0].detail, /residual none/);
    const one = await runChecks({
      work: repo.base, base: 'HEAD', only: '4', en: repo.enPath,
      finalInfo: repo.infoOne, translatedInfo: repo.infoOne,
    });
    assert.equal(one[0].ok, false);
    assert.match(one[0].detail, /2\.00% > 1%/);
  } finally {
    fs.rmSync(repo.base, { recursive: true, force: true });
  }
});

test('a residual key in the app forces the strict limit in runChecks', async () => {
  const keys = Array.from({ length: 1000 }, (_, i) => 'ui.' + i);
  const repo = await makeBaseRepo({ machineKeys: [...keys, 'legacy.removed'], enMissing: ['legacy.removed'] });
  const app = path.join(repo.base, 'app');
  fs.mkdirSync(path.join(app, 'resources', 'out'), { recursive: true });
  fs.writeFileSync(path.join(app, 'resources', 'out', 'x.js'), 't("legacy.removed","Old text");');
  try {
    const result = await runChecks({
      work: repo.base, base: 'HEAD', only: '4', en: repo.enPath, app,
      finalInfo: repo.infoPath, translatedInfo: repo.infoPath,
    });
    assert.equal(result[0].ok, false);
    assert.match(result[0].detail, /residual 1\/1/);
    assert.match(result[0].detail, /取り出し漏れの疑い/);
  } finally {
    fs.rmSync(repo.base, { recursive: true, force: true });
  }
});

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
