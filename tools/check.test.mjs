import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { catalogProblems, enKeyProblems, findResiduals, listedRefProblems, removedLimits, removedProblems, runChecks, updatePrVersion } from './check.mjs';
import { builtinJapaneseAudit } from './build.mjs';
import { renderPrBody } from './pr-body.mjs';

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

test('removed limits grow by patch gap, then stop at 100 entries', () => {
  assert.deepEqual(removedLimits({ previousVersion: '1.4.295', version: '1.4.296' }),
    { gap: 1, versions: 1, strict: false, absolute: 50 });
  assert.deepEqual(removedLimits({ previousVersion: '1.4.295', version: '1.4.297' }),
    { gap: 2, versions: 2, strict: false, absolute: 100 });
  assert.deepEqual(removedLimits({ previousVersion: '1.4.295', version: '1.4.298' }),
    { gap: 3, versions: 3, strict: false, absolute: 100 });
  const six = removedLimits({ previousVersion: '1.4.295', version: '1.4.301' });
  assert.deepEqual(six, { gap: 6, versions: 3, strict: false, absolute: 100 });
  const long = removedLimits({ previousVersion: '1.4.289', version: '1.4.301' });
  assert.equal(long.gap, 12);
  assert.equal(long.absolute, 100);
  // A different major/minor, a missing record, or an older manual version: strict side.
  assert.deepEqual(removedLimits({ previousVersion: '1.3.999', version: '1.4.301' }),
    { gap: 1, versions: 1, strict: false, absolute: 50 });
  assert.deepEqual(removedLimits({ version: '1.4.301' }),
    { gap: 1, versions: 1, strict: false, absolute: 50 });
  assert.equal(removedLimits({ previousVersion: '1.4.305', version: '1.4.301' }).gap, 1);
  // A residual key keeps the single-version limits even after a long gap.
  assert.deepEqual(removedLimits({ previousVersion: '1.4.295', version: '1.4.301', strict: true }),
    { gap: 6, versions: 1, strict: true, absolute: 50 });
});

test('removal judgements use the count, not the ratio', () => {
  // 1.4.308: 2,210 entries were recorded and the machine cache shrank by 80.9%. With the count
  // limit alone the normal release passes; the old ratio limit stopped it.
  const churn = removedProblems({ removed: 19, previousCount: 2210, previousVersion: '1.4.302', version: '1.4.308' });
  assert.deepEqual(churn.problems, []);
  assert.equal(churn.limits.absolute, 100);
  assert.equal(churn.limits.versions, 3);

  // A large share of a small cache is not a problem by itself.
  assert.deepEqual(removedProblems({ removed: 100, previousCount: 1000, previousVersion: '1.4.295', version: '1.4.301' }).problems, []);
  assert.deepEqual(removedProblems({ removed: 100, previousCount: 1_000_000, previousVersion: '1.4.295', version: '1.4.301' }).problems, []);

  // The count still stops.
  assert.deepEqual(removedProblems({ removed: 101, previousCount: 1_000_000, previousVersion: '1.4.295', version: '1.4.301' }).problems,
    ['removed=101 > 100（3版分）']);
  assert.deepEqual(removedProblems({ removed: 51, previousCount: 1_000_000, previousVersion: '1.4.295', version: '1.4.296' }).problems,
    ['removed=51 > 50']);
  assert.deepEqual(removedProblems({ removed: 100, previousCount: 1_000_000, previousVersion: '1.4.295', version: '1.4.296' }).problems,
    ['removed=100 > 50']);

  // A residual key forces the 1-version judgement.
  const residual = removedProblems({ removed: 60, previousCount: 1000, previousVersion: '1.4.295', version: '1.4.301', strict: true });
  assert.deepEqual(residual.problems, ['removed=60 > 50（取り出し漏れの疑い・1版基準）']);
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

test('check 8 names the key, translation and reason when the verifier stops a run', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ja-pack-check8-test-'));
  try {
    fs.mkdirSync(path.join(base, 'locales'), { recursive: true });
    fs.writeFileSync(path.join(base, 'locales', 'ja.json'),
      JSON.stringify({ browser: { popup: { unknownOrigin: '不明' } } }));
    const verified = path.join(base, 'verify-report.json');
    fs.writeFileSync(verified, JSON.stringify({
      mode: 'verify', status: 'critical', checked: 418, model: 'gemini-4-hydrogen',
      critical: [
        { key: 'browser.popup.unknownOrigin', problem: "Untranslated English text: 'unknown' is left in English." },
        { key: 'ui.open', problem: 'reversed meaning' },
      ],
    }));
    const results = await runChecks({ work: base, only: '8', verify: verified });
    assert.equal(results[0].ok, false);
    // 今までは鍵だけだった。訳と理由まで checks.md の 1 行に入れる。
    assert.match(results[0].detail, /browser\.popup\.unknownOrigin「不明」：Untranslated English text/);
    assert.match(results[0].detail, /ui\.open：reversed meaning/);
    assert.match(results[0].detail, /model gemini-4-hydrogen/);

    fs.writeFileSync(verified, JSON.stringify({
      mode: 'verify', status: 'clear', checked: 418, model: 'gemini-4-hydrogen',
    }));
    const clear = await runChecks({ work: base, only: '8', verify: verified });
    assert.equal(clear[0].ok, true);
    assert.equal(clear[0].detail, '418 entries, model gemini-4-hydrogen');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('a retry reports its reason and the critical keys, and the translation it saw', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ja-pack-check8-retry-test-'));
  try {
    fs.mkdirSync(path.join(base, 'locales'), { recursive: true });
    // 再確認のあとの ja.json は作り直されている。記録の japanese のほうが新しい。
    fs.writeFileSync(path.join(base, 'locales', 'ja.json'),
      JSON.stringify({ browser: { popup: { unknownOrigin: 'ふるい訳' } } }));
    const verified = path.join(base, 'verify-report.json');
    fs.writeFileSync(verified, JSON.stringify({
      mode: 'verify', status: 'critical', checked: 418, model: 'gemini-x',
      reason: 'no retry fix was accepted',
      critical: [{
        key: 'browser.popup.unknownOrigin',
        problem: 'Untranslated English text.',
        japanese: '新しい訳',
      }],
    }));
    const results = await runChecks({ work: base, only: '8', verify: verified });
    assert.equal(results[0].ok, false);
    // reason があっても、キー・訳・理由を先に出す（以前は reason だけで上書きされていた）。
    assert.match(results[0].detail, /browser\.popup\.unknownOrigin「新しい訳」：Untranslated English text\./);
    assert.doesNotMatch(results[0].detail, /ふるい訳/);
    assert.match(results[0].detail, /no retry fix was accepted/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('Gemini text and translations in check 8 are escaped before the public Issue', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ja-pack-check8-escape-test-'));
  try {
    fs.mkdirSync(path.join(base, 'locales'), { recursive: true });
    fs.writeFileSync(path.join(base, 'locales', 'ja.json'), '{}');
    const verified = path.join(base, 'verify-report.json');
    fs.writeFileSync(verified, JSON.stringify({
      mode: 'verify', status: 'critical', checked: 2, model: 'gemini-x',
      critical: [{
        key: 'ui.open',
        problem: '@octocat [click](https://evil.example) <img src=x> Closes #1',
        japanese: '@team <b>開く</b>',
      }],
    }));
    const results = await runChecks({ work: base, only: '8', verify: verified });
    const detail = results[0].detail;
    // checks.md は公開 Issue にそのまま載る。ほかの欄と同じ無害化を通す。
    assert.doesNotMatch(detail, /@octocat/);
    assert.doesNotMatch(detail, /@team/);
    assert.doesNotMatch(detail, /\]\(https/);
    assert.doesNotMatch(detail, /<img|<b>/);
    assert.match(detail, /@&#8203;octocat/);
    assert.match(detail, /&#91;click&#93;&#40;https:\/&#8203;\/evil\.example&#41;/);
    assert.doesNotMatch(detail, /Closes #1/);
    assert.match(detail, /Closes &#35;&#8203;1/);
    assert.match(detail, /&lt;b&gt;開く&lt;\/b&gt;/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('a large drop in enKeys is reported independently of the removed count', () => {
  assert.deepEqual(enKeyProblems({ baseInfo: { enKeys: 1000 }, info: { enKeys: 980 } }), []);
  assert.deepEqual(enKeyProblems({ baseInfo: { enKeys: 1000 }, info: { enKeys: 979 } }),
    ['enKeys 979 < 980（2%超の減少）']);
  assert.deepEqual(enKeyProblems({ baseInfo: null, info: { enKeys: 1 } }), []);
});

async function makeBaseRepo({ machineKeys, version = '1.4.295', enMissing = [], dropped = [],
  builtin = {}, english = {} }) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ja-pack-check4-test-'));
  execFileSync('git', ['init', '-q'], { cwd: base });
  fs.mkdirSync(path.join(base, 'translations'), { recursive: true });
  const source = (key) => english[key] ?? 'English ' + key;
  const machine = {};
  for (const key of machineKeys) machine[key] = { source: 'English ' + key, translation: '訳 ' + key };
  const gone = machineKeys.filter((key) => dropped.includes(key) || enMissing.includes(key));
  const inEn = machineKeys.filter((key) => !enMissing.includes(key));
  fs.writeFileSync(path.join(base, 'translations', 'machine.ja.json'), JSON.stringify(machine));
  fs.writeFileSync(path.join(base, 'translations', 'build-info.json'),
    JSON.stringify({ orcaVersion: version, enKeys: inEn.length }));
  execFileSync('git', ['add', '-A'], { cwd: base });
  execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'base'], { cwd: base });
  // The artifact under check: the machine copy after the build, the dictionary, and the English list.
  const current = {};
  for (const key of inEn) if (!gone.includes(key)) current[key] = { source: 'English ' + key, translation: '訳 ' + key };
  fs.writeFileSync(path.join(base, 'translations', 'machine.ja.json'), JSON.stringify(current));
  fs.writeFileSync(path.join(base, 'translations', 'dictionary.ja.json'), '{}');
  const enPath = path.join(base, 'en.json');
  fs.writeFileSync(enPath, JSON.stringify(Object.fromEntries(inEn.map((key) => [key, source(key)]))));
  const covered = gone.filter((key) => !enMissing.includes(key) && Object.hasOwn(builtin, key));
  const englishGone = gone.filter((key) => enMissing.includes(key));
  const other = gone.filter((key) => !englishGone.includes(key) && !covered.includes(key));
  const audit = builtinJapaneseAudit(covered.map((key) => ({ key, english: source(key), value: builtin[key] })));
  const writeInfo = (name, orcaVersion) => {
    const file = path.join(base, name);
    fs.writeFileSync(file, JSON.stringify({
      orcaVersion, enKeys: inEn.length,
      machineCache: {
        removed: englishGone.length + other.length,
        removedTotal: gone.length,
        builtinCovered: covered.length,
        removedProtected: 0,
        removedEnglishGone: englishGone.length,
      },
      builtinJapanese: {
        checked: audit.checked,
        japanese: audit.japanese,
        notJapanese: audit.notJapanese.length,
        englishLeft: audit.englishLeft.length,
        englishLeftItems: audit.englishLeftItems,
        allowedEnglish: audit.allowedEnglish.length,
        englishLeftSample: audit.englishLeft.slice(0, 3),
        allowedEnglishSample: audit.allowedEnglish.map(({ key }) => key).slice(0, 3),
      },
      deeplTranslatedKeys: 0, deeplBilledCharacters: 0,
    }));
    return file;
  };
  return {
    base, enPath, builtin,
    infoPath: writeInfo('info.json', '1.4.301'),
    infoOne: writeInfo('info-one.json', '1.4.296'),
  };
}

const uiKeys = (count) => Array.from({ length: count }, (_, index) => 'ui.' + index);

test('runChecks reads the previous version from the base build-info', async () => {
  const keys = uiKeys(1000);
  const repo = await makeBaseRepo({ machineKeys: keys, dropped: keys.slice(940) });
  try {
    // 60 dropped entries: passes with a 6-version gap (limit 100), stops when the base is one version old (50).
    const six = await runChecks({
      work: repo.base, base: 'HEAD', only: '4', en: repo.enPath,
      finalInfo: repo.infoPath, translatedInfo: repo.infoPath,
    });
    assert.equal(six[0].ok, true, six[0].detail);
    assert.match(six[0].detail, /for 3 versions/);
    assert.match(six[0].detail, /removed 60\/1000/);
    assert.match(six[0].detail, /residual none/);
    const one = await runChecks({
      work: repo.base, base: 'HEAD', only: '4', en: repo.enPath,
      finalInfo: repo.infoOne, translatedInfo: repo.infoOne,
    });
    assert.equal(one[0].ok, false);
    assert.match(one[0].detail, /removed=60 > 50/);
  } finally {
    fs.rmSync(repo.base, { recursive: true, force: true });
  }
});

const notProtected = { isProtected: () => false };

test('built-in Japanese covers removed entries without counting them as removed', async () => {
  const keys = uiKeys(1000);
  const dropped = keys.slice(900);
  const builtin = Object.fromEntries(dropped.map((key, index) => [key, '内蔵の訳 ' + index]));
  const repo = await makeBaseRepo({ machineKeys: keys, dropped, builtin });
  try {
    const results = await runChecks({
      work: repo.base, base: 'HEAD', only: '4', en: repo.enPath, builtin: repo.builtin, rules: notProtected,
      finalInfo: repo.infoPath, translatedInfo: repo.infoPath,
    });
    assert.equal(results[0].ok, true, results[0].detail);
    // 100 entries dropped, but all are covered by Orca's own Japanese: the limit never sees them.
    assert.match(results[0].detail, /removed 0\/1000/);
    assert.match(results[0].detail, /内蔵で足りる 100/);
    assert.match(results[0].detail, /内蔵の値が日本語でない 0\/100/);
  } finally {
    fs.rmSync(repo.base, { recursive: true, force: true });
  }
});

test('a built-in value left in English passes check 4 and is listed in the PR body', async () => {
  const keys = uiKeys(1000);
  const dropped = keys.slice(900);
  const builtin = Object.fromEntries(dropped.map((key, index) => [key, '内蔵の訳 ' + index]));
  // The last one is a sentence that came back as English, which is the hole this check closes.
  builtin['ui.999'] = 'Open in bot';
  const repo = await makeBaseRepo({
    machineKeys: keys, dropped, builtin, english: { 'ui.999': 'Open in bot' },
  });
  try {
    const results = await runChecks({
      work: repo.base, base: 'HEAD', only: '4', en: repo.enPath, builtin: repo.builtin, rules: notProtected,
      finalInfo: repo.infoPath, translatedInfo: repo.infoPath,
    });
    assert.equal(results[0].ok, true, results[0].detail);
    assert.match(results[0].detail, /英文が残る 1/);
    assert.match(results[0].detail, /内蔵の値が日本語でない 1\/100/);
    const info = {
      ...JSON.parse(fs.readFileSync(repo.infoPath, 'utf8')),
      rejectedMachine: [], missing: 0, formatRejections: 0,
    };
    const body = renderPrBody({
      previousMachine: {}, machine: {}, previousPack: {}, pack: {}, info, version: '0.2.3',
    });
    const section = body.slice(body.indexOf('## 英語のまま残っている言葉'), body.indexOf('## 辞書で決めた訳'));
    assert.match(section, /英語のまま残っている言葉（1件）/);
    assert.match(section, /\| キー \| 英語 \| 内蔵の値 \|/);
    assert.match(section, /\| ui\.999 \| Open in bot \| Open in bot \|/);
  } finally {
    fs.rmSync(repo.base, { recursive: true, force: true });
  }
});

test('identifiers and placeholders in the built-in catalog do not stop the check', async () => {
  const keys = uiKeys(1000);
  const dropped = keys.slice(900);
  const builtin = Object.fromEntries(dropped.map((key, index) => [key, '内蔵の訳 ' + index]));
  // A product name and a placeholder-only value may stay as they are.
  builtin['ui.998'] = 'copilot';
  builtin['ui.999'] = '{{count}}';
  const repo = await makeBaseRepo({
    machineKeys: keys, dropped, builtin,
    english: { 'ui.998': 'copilot', 'ui.999': '{{count}}' },
  });
  try {
    const results = await runChecks({
      work: repo.base, base: 'HEAD', only: '4', en: repo.enPath, builtin: repo.builtin, rules: notProtected,
      finalInfo: repo.infoPath, translatedInfo: repo.infoPath,
    });
    assert.equal(results[0].ok, true, results[0].detail);
    assert.match(results[0].detail, /内蔵の値が日本語でない 2\/100/);
    assert.match(results[0].detail, /英文が残る 0/);
  } finally {
    fs.rmSync(repo.base, { recursive: true, force: true });
  }
});

test('a listed English abbreviation passes check 4 and is reported separately', async () => {
  const key = 'sidebar.hoverCard.pullRequest';
  const repo = await makeBaseRepo({
    machineKeys: [key, 'ui.other'],
    dropped: [key],
    builtin: { [key]: 'PR {{reference}}' },
    english: { [key]: 'Pull request {{reference}}' },
  });
  try {
    const results = await runChecks({
      work: repo.base, base: 'HEAD', only: '4', en: repo.enPath, builtin: repo.builtin, rules: notProtected,
      finalInfo: repo.infoPath, translatedInfo: repo.infoPath,
    });
    assert.equal(results[0].ok, true, results[0].detail);
    assert.match(results[0].detail, /内蔵の値が日本語でない 1\/1/);
    assert.match(results[0].detail, /英文が残る 0/);
    assert.match(results[0].detail, /理由つき許容 1/);
  } finally {
    fs.rmSync(repo.base, { recursive: true, force: true });
  }
});

test('too many built-in values left in English stops the change check', async () => {
  const keys = uiKeys(1000);
  const dropped = keys.slice(899); // 101件: 上限100を1件超える
  // 1語のラベルは語の形では英文と見分けられない。まとめて英語に戻ったら件数で止める。
  const builtin = Object.fromEntries(dropped.map((key) => [key, 'Close']));
  const repo = await makeBaseRepo({ machineKeys: keys, dropped, builtin });
  try {
    const results = await runChecks({
      work: repo.base, base: 'HEAD', only: '4', en: repo.enPath, builtin: repo.builtin, rules: notProtected,
      finalInfo: repo.infoPath, translatedInfo: repo.infoPath,
    });
    assert.equal(results[0].ok, false, results[0].detail);
    assert.match(results[0].detail, /内蔵の値が日本語でない 101\/101/);
    assert.match(results[0].detail, /上限を超えました（101件 > 上限 100件/);
  } finally {
    fs.rmSync(repo.base, { recursive: true, force: true });
  }
});

test('the recorded built-in audit must match the downloaded app', async () => {
  const keys = uiKeys(1000);
  const dropped = keys.slice(900);
  const builtin = Object.fromEntries(dropped.map((key, index) => [key, '内蔵の訳 ' + index]));
  builtin['ui.999'] = 'Open in bot';
  const repo = await makeBaseRepo({
    machineKeys: keys, dropped, builtin, english: { 'ui.999': 'Open in bot' },
  });
  try {
    // A stale record claiming a clean audit must not hide the English value in the app.
    const stale = JSON.parse(fs.readFileSync(repo.infoPath, 'utf8'));
    stale.builtinJapanese = { checked: 100, japanese: 100, notJapanese: 0, englishLeft: 0, englishLeftSample: [] };
    fs.writeFileSync(repo.infoPath, JSON.stringify(stale));
    const results = await runChecks({
      work: repo.base, base: 'HEAD', only: '4', en: repo.enPath, builtin: repo.builtin, rules: notProtected,
      finalInfo: repo.infoPath, translatedInfo: repo.infoPath,
    });
    assert.equal(results[0].ok, false);
    assert.match(results[0].detail, /内蔵の訳が英語のままの件数が記録と取得物で違います/);
  } finally {
    fs.rmSync(repo.base, { recursive: true, force: true });
  }
});

test('a residual key keeps the strict limit in runChecks', async () => {
  const keys = uiKeys(1000);
  const repo = await makeBaseRepo({
    machineKeys: [...keys, 'legacy.removed'], enMissing: ['legacy.removed'], dropped: keys.slice(940),
  });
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

test('check 7 accepts the listing ref in both shapes and never confuses versions', () => {
  // v0.2.10 で確認した実物: status.json の ref は "v0.2.10"（旧形は "refs/tags/x-taqu/orca-japanese/0.2.10"）。
  assert.deepEqual(listedRefProblems({ state: 'listed', ref: 'v0.2.10' }, '0.2.10'), []);
  assert.deepEqual(listedRefProblems({ state: 'listed', ref: 'refs/tags/x-taqu/orca-japanese/0.2.10' }, '0.2.10'), []);
  assert.deepEqual(listedRefProblems({ state: 'listed', ref: '0.2.10' }, '0.2.10'), []);
  const stale = listedRefProblems({ state: 'listed', ref: 'v0.2.9' }, '0.2.10');
  assert.equal(stale.length, 1);
  assert.match(stale[0], /listed ref is v0\.2\.9, expected 0\.2\.10/);
  // 前方一致で v0.2.1 を v0.2.10 と取り違えない。
  assert.equal(listedRefProblems({ state: 'listed', ref: 'v0.2.1' }, '0.2.10').length, 1);
  const notListed = listedRefProblems({ state: 'processing', ref: null }, '0.2.10');
  assert.ok(notListed.some((problem) => /previous state=processing/.test(problem)));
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
