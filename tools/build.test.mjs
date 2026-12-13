import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  builtinJapaneseAudit, builtinJapaneseProblems, needsJapanese, NOT_JAPANESE_LIMIT, readEnglishCatalog,
  readMainCatalogs, removedBreakdown, renderReadme,
} from './build.mjs';

// Upstream release files are untrusted. Neither the renderer i18n bundle nor the old
// en-*.js / ja-*.js chunks may ever be evaluated next to the DeepL/Gemini keys.
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ja-pack-build-test-'));

test('renderer i18n JS is parsed as data, not evaluated', () => {
  const dir = tempDir();
  try {
    fs.writeFileSync(path.join(dir, 'i18n-x.js'), [
      'var De={"ui.save":"Save","ui.open":"Open"};',
      'const cfg={englishResources:De,other:1};',
    ].join('\n'));
    const { catalog } = readEnglishCatalog(dir, true);
    assert.equal(catalog['ui.save'], 'Save');
    assert.equal(catalog['ui.open'], 'Open');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('README template fills the version and optional counts', () => {
  const values = { orcaVersion: '1.4.301', jaCount: 26899, dictionaryCount: 183, machineCount: 1972 };
  assert.equal(
    renderReadme('# {{ORCA_VERSION}}\n{{JA_COUNT}}/{{DICTIONARY_COUNT}}/{{MACHINE_COUNT}}\n', values),
    '# 1.4.301\n26,899/183/1,972\n',
  );
  assert.equal(
    renderReadme('# {{ORCA_VERSION}}\nno counts\n', values),
    '# 1.4.301\nno counts\n',
  );
  assert.throws(() => renderReadme('# no tokens', values), /exactly one \{\{ORCA_VERSION\}\}/);
  assert.throws(() => renderReadme('{{ORCA_VERSION}}{{JA_COUNT}}{{JA_COUNT}}', values), /at most one \{\{JA_COUNT\}\}/);
});

test('renderer i18n JS keeps reading sections stored as JSON.parse literals', () => {
  const dir = tempDir();
  try {
    // 1.4.304 の i18n-*.js と同じ形。auto / bots などの節は JSON 文字列を JSON.parse して入る。
    fs.writeFileSync(path.join(dir, 'i18n-y.js'), [
      'var Te={"ui.save":"Save","settings":{"ui.open":"Open"},',
      '"local":{"base":{"ref":{"suggestion":{"a.b":"A"}}}},',
      '"alias":RefData,',
      'auto:JSON.parse(`{\\"components\\":{\\"a.b\\":\\"A\\"}}`),',
      'bots:JSON.parse(\'{"c.d":"B"}\')};',
      'var RefData={"c":"C"};',
      'const cfg={englishResources:Te};',
    ].join(''));
    const { catalog } = readEnglishCatalog(dir, true);
    assert.equal(catalog['ui.save'], 'Save');
    assert.equal(catalog['settings.ui.open'], 'Open');
    assert.equal(catalog['auto.components.a.b'], 'A');
    assert.equal(catalog['bots.c.d'], 'B');
    // 1.4.304 の auto にある ref という名前の節はデータで、参照ではない。
    assert.equal(catalog['local.base.ref.suggestion.a.b'], 'A');
    // 文字列を指す参照は従来どおり展開する。
    assert.equal(catalog['alias.c'], 'C');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an expression in the renderer catalog stops the read without running it', () => {
  const dir = tempDir();
  const marker = path.join(dir, 'executed.txt');
  try {
    // If this file were passed to Function()/eval, the IIFE would create the marker.
    const expression = '(' + '(function(){require("node:fs").writeFileSync('
      + JSON.stringify(marker) + ',"executed")})()' + ')';
    fs.writeFileSync(path.join(dir, 'i18n-x.js'),
      'var De={"ui.save":"Save","ui.open":' + expression + '};'
      + 'const cfg={englishResources:De};');
    assert.throws(() => readEnglishCatalog(dir, true), /データリテラル/);
    assert.equal(fs.existsSync(marker), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('legacy en-*.js / ja-*.js chunks are never required', () => {
  const dir = tempDir();
  const chunks = path.join(dir, 'chunks');
  fs.mkdirSync(chunks);
  const marker = path.join(dir, 'required.txt');
  try {
    const sideEffect = 'require("node:fs").writeFileSync(' + JSON.stringify(marker) + ',"required");\n';
    fs.writeFileSync(path.join(chunks, 'en-x.js'), sideEffect + 'module.exports={default:{"a.b":"A"}};');
    fs.writeFileSync(path.join(chunks, 'ja-x.js'), sideEffect + 'module.exports={default:{"a.b":"あ"}};');
    const archive = {
      chunks,
      chunkNames: [],
      chunkFileNames: [],
      main: 'const x={};',
      chunkSource() { throw new Error('no chunk source'); },
    };
    // The old layout is refused (fail closed) instead of loading the chunks.
    assert.throws(() => readMainCatalogs(archive), /Cannot locate the Orca English translation catalog/);
    assert.equal(fs.existsSync(marker), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('build.mjs holds no code-execution path for upstream files', () => {
  const source = fs.readFileSync(fileURLToPath(new URL('./build.mjs', import.meta.url)), 'utf8');
  assert.doesNotMatch(source, /\bFunction\s*\(/, 'Function() must not be used');
  assert.doesNotMatch(source, /\beval\s*\(/, 'eval() must not be used');
  assert.doesNotMatch(source, /createRequire/, 'no require() of upstream files');
  assert.doesNotMatch(source, /\brequire\s*\(/, 'no require() of upstream files');
});

test('removed reasons split built-in Japanese from the rest', () => {
  const rules = { isProtected: (key) => key.startsWith('__') };
  const previous = { 'a.one': 1, 'a.two': 1, 'a.three': 1, 'a.four': 1, '__five': 1, 'a.kept': 1 };
  const breakdown = removedBreakdown({
    previous,
    // `a.kept` stays a candidate; `a.dictionary` moved into the reviewed dictionary and still ships.
    candidateKeys: new Set(['a.kept']),
    en: {
      'a.one': 'One', 'a.two': 'Two', 'a.three': 'Three', '__five': 'Five',
      'a.kept': 'Kept', 'a.dictionary': 'Dict',
    },
    builtin: { 'a.two': '二', 'a.three': '三' },
    dictionary: { 'a.dictionary': { source: 'Dict', translation: '辞書' } },
    rules,
  });
  // `a.two` and `a.three` left the machine cache because Orca's own Japanese covers them.
  assert.deepEqual(breakdown.builtin.sort(), ['a.three', 'a.two']);
  assert.deepEqual(breakdown.englishGone, ['a.four']);
  assert.deepEqual(breakdown.protected, ['__five']);
  assert.deepEqual(breakdown.other, ['a.one']);
  assert.equal(breakdown.total, 5);
});

test('built-in values are checked for real Japanese, not identifiers', () => {
  assert.equal(needsJapanese('Open in bot'), true);
  assert.equal(needsJapanese('{{count}} items'), true);
  assert.equal(needsJapanese('Close'), false);
  assert.equal(needsJapanese('GitHub Copilot'), false);
  assert.equal(needsJapanese('{{agents}} · {{status}}'), false);

  const audit = builtinJapaneseAudit([
    { key: 'a', english: 'Save', value: '保存' },
    { key: 'b', english: 'Close', value: '閉じる' },
    { key: 'c', english: 'copilot', value: 'copilot' },
    { key: 'd', english: 'Open in bot', value: 'Open in bot' },
  ]);
  assert.equal(audit.checked, 4);
  assert.equal(audit.japanese, 2);
  assert.deepEqual(audit.notJapanese, ['c', 'd']);
  assert.deepEqual(audit.englishLeft, ['d']);
  const problems = builtinJapaneseProblems(audit);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /d/);
  assert.deepEqual(builtinJapaneseProblems({ englishLeft: 0 }), []);
  assert.match(builtinJapaneseProblems({}).join(' '), /確認結果がありません/);
});

test('punctuation and two-letter words still make a value English', () => {
  // 直す前は、句読点つきの語（stopped.）と2文字の語（to / it）だけの文が対象外だった。
  assert.equal(needsJapanese('Distro stopped. Start it to connect.'), true);
  assert.equal(needsJapanese('Slack linked.'), true);
  assert.equal(needsJapanese('Connecting to {{hostName}}…'), true);
  assert.equal(needsJapanese('Seen in {{server}}'), true);
  assert.equal(needsJapanese('Got it'), true);
  // 差し込み・タグ・記号だけの書式、製品名・識別子は対象外のまま。
  assert.equal(needsJapanese('{{agents}} · {{status}}'), false);
  assert.equal(needsJapanese('<branch/>：<reason/>'), false);
  assert.equal(needsJapanese('{{count}}'), false);
  assert.equal(needsJapanese('AWS Secrets Manager'), false);
  assert.equal(needsJapanese('1Password'), false);
});

test('an English sentence in a built-in value stops, brand names do not', () => {
  const audit = (...values) => builtinJapaneseAudit(values.map((value, index) =>
    ({ key: 'k' + index, english: value, value })));
  // 1.4.308 で英語のままが正しかった値（製品名・短い応答・書式だけ）は止めない。
  const brand = audit('GitHub Copilot', 'AWS Secrets Manager', 'Okay', '{{action}}、{{name}}');
  assert.deepEqual(brand.englishLeft, []);
  assert.equal(brand.notJapanese.length, 4);
  assert.deepEqual(builtinJapaneseProblems(brand), []);
  // 句読点つきの英文と2文字の語だけの文は、英語に戻れば止める。
  const sentence = audit('Distro stopped. Start it to connect.', 'Slack linked.');
  assert.deepEqual(sentence.englishLeft, ['k0', 'k1']);
  const problems = builtinJapaneseProblems(sentence);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /内蔵の訳が英語のまま 2件/);
});

test('too many built-in values without Japanese stops the check', () => {
  assert.equal(NOT_JAPANESE_LIMIT, 100);
  // 1.4.308 の実測 54件（製品名・識別子・書式だけ）は通る。
  assert.deepEqual(builtinJapaneseProblems({ checked: 1769, notJapanese: 54, englishLeft: 0 }), []);
  const over = { checked: 1769, notJapanese: NOT_JAPANESE_LIMIT + 1, englishLeft: 0 };
  assert.equal(builtinJapaneseProblems(over).length, 1);
  assert.match(builtinJapaneseProblems(over)[0], /上限を超えました（101件 > 上限 100件/);
  // 英語のままの件数は、上限とは別に1件でも止める。
  const both = { checked: 1769, notJapanese: NOT_JAPANESE_LIMIT + 1, englishLeft: ['a'] };
  assert.equal(builtinJapaneseProblems(both).length, 2);
});
