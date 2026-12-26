import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BUILTIN_ENGLISH_ALLOWED, builtinAuditKeys, builtinJapaneseAudit, builtinJapaneseProblems,
  isLanguageChunk, needsJapanese,
  NOT_JAPANESE_LIMIT, readEnglishCatalog, readMainCatalogs, removedBreakdown, renderReadme,
} from './build.mjs';
import { prepareToolRoot, writeOrcaFixture } from './test-fixture.mjs';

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

// カタログの読み取りは app.asar を開かずに試せるよう、チャンクの中身だけを差し替える。
const fakeArchive = (chunkNames, sources, en) => ({
  chunks: '',
  chunkNames,
  chunkFileNames: ['en-x.json'],
  main: sources['main-startup.js'] ?? 'const x={};',
  chunkSource(name) {
    if (name === 'en-x.json') return JSON.stringify(en);
    if (Object.hasOwn(sources, name)) return sources[name];
    throw new Error('no chunk ' + name);
  },
});

test('1.4.310 keeps each language in its own chunk and reads the default export', () => {
  const archive = fakeArchive(
    ['main-startup.js', 'ja-Ab12Cd.js', 'de-Q1.js'],
    {
      // 1.4.310 のロケール対応表は名前付き書き出しを指さない（`.then(e=>e.X)` が無い）。
      'main-startup.js': 'const m=new Map(Object.entries({de:()=>Promise.resolve().then(()=>require("./de-Q1.js")),'
        + 'ja:()=>Promise.resolve().then(()=>require("./ja-Ab12Cd.js"))}));',
      'de-Q1.js': 'exports.default={ui:{save:`Speichern`}};',
      // 日本語は節ごとのデータリテラルを参照で束ね、default に置く。
      'ja-Ab12Cd.js': 'var e={ui:{save:`保存`}},H={settings:e,menu:t};'
        + 'var t={help:{open:`開く`}};exports.default=H,exports.settings=e;',
    },
    { 'ui.save': 'Save' },
  );
  const catalogs = readMainCatalogs(archive);
  assert.equal(catalogs.ja['settings.ui.save'], '保存');
  assert.equal(catalogs.ja['menu.help.open'], '開く');
});

test('the 1.4.290-1.4.308 named-export layout still reads', () => {
  const archive = fakeArchive(
    ['main-startup.js', 'misc.js'],
    {
      'main-startup.js': 'const m=new Map(Object.entries({ja:()=>Promise.resolve()'
        + '.then(()=>require("./misc.js")).then(e=>e.c)}));',
      'misc.js': 'var Y={ui:{save:`保存`}},X;X=e.r(7);X._={default:()=>Y},'
        + 'exports,"c",{enumerable:!0,get:function(){return X}};',
    },
    { 'ui.save': 'Save' },
  );
  assert.equal(readMainCatalogs(archive).ja['ui.save'], '保存');
});

test('a lazy-misc chunk is never read through its default export', () => {
  // 1.4.290〜1.4.308 の読み（名前付き書き出し）に失敗したとき、同じチャンクの
  // default 書き出しを黙って読まない。読むのは 1.4.310 の言語専用チャンクだけ。
  assert.equal(isLanguageChunk('ja-BJ8M9fo6.js'), true);
  assert.equal(isLanguageChunk('main-lazy-misc-D0NWMrPQ.js'), false);
  assert.equal(isLanguageChunk('ja'), false);
  const archive = fakeArchive(
    ['main-startup.js', 'misc.js'],
    {
      // 対応表は名前付き書き出し（c）を指すが、チャンク側にその書き出しが無い。
      'main-startup.js': 'const m=new Map(Object.entries({ja:()=>Promise.resolve()'
        + '.then(()=>require("./misc.js")).then(e=>e.c)}));',
      'misc.js': 'var A={ui:{save:`保存`}};exports.default=A;',
    },
    { 'ui.save': 'Save' },
  );
  assert.throws(() => readMainCatalogs(archive),
    /Cannot read the Orca Japanese translation catalog: misc\.js/);
});

test('a ja-*.js chunk is found even when the locale map cannot be read', () => {
  const archive = fakeArchive(
    ['ja-Zz99.js'],
    { 'ja-Zz99.js': 'var A={ui:{save:`保存`}};exports.default=A;' },
    { 'ui.save': 'Save' },
  );
  assert.equal(readMainCatalogs(archive).ja['ui.save'], '保存');
});

test('no Japanese catalog still stops without running anything', () => {
  const archive = fakeArchive(['main-startup.js'], { 'main-startup.js': 'const x={};' }, { 'ui.save': 'Save' });
  assert.throws(() => readMainCatalogs(archive), /Cannot locate the Orca Japanese translation catalog/);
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

test('a newly added built-in value that is still English is audited', () => {
  const basePack = { 'old.key': '古い' };
  const en = {
    'old.key': 'Old',
    'new.english': 'Filter machines…',
    'new.brand': 'GitHub Copilot',
    'fixed.key': 'No matching machines',
  };
  const builtin = {
    'old.key': '古い',
    'new.english': 'Filter machines…',
    'new.brand': 'GitHub Copilot',
    'fixed.key': 'No matching machines',
  };
  const dictionary = {
    'fixed.key': { source: 'No matching machines', translation: '一致するマシンがありません', override: true },
  };
  const { keys } = builtinAuditKeys({
    previous: { 'old.key': { source: 'Old', translation: '古い' } },
    candidateKeys: new Set(),
    en,
    builtin,
    dictionary,
    basePack,
  });
  // 前の版からあるキーは 1 回だけ、新しいキーは加わり、辞書で固定したキーは外れる。
  assert.deepEqual(keys, ['old.key', 'new.english', 'new.brand']);
  const audit = builtinJapaneseAudit(keys.map((key) => ({ key, english: en[key], value: builtin[key] })));
  assert.deepEqual(audit.englishLeft, ['new.english']);
  assert.deepEqual(audit.notJapanese, ['new.english', 'new.brand']);
  // 前の版のパックが分からないときは、従来どおり控えから抜けた分だけを見る。
  const withoutBase = builtinAuditKeys({
    previous: { 'old.key': { source: 'Old', translation: '古い' } }, candidateKeys: new Set(), en, builtin, dictionary,
  });
  assert.deepEqual(withoutBase.keys, ['old.key']);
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
  assert.deepEqual(audit.englishLeftItems, [
    { key: 'd', english: 'Open in bot', value: 'Open in bot' },
  ]);
  assert.deepEqual(audit.allowedEnglish, []);
  const problems = builtinJapaneseProblems(audit);
  // 英語のまま残った値は止めず、一覧に出すための材料を残す。
  assert.deepEqual(problems, []);
  assert.deepEqual(builtinJapaneseProblems({ englishLeft: 0 }), []);
  assert.match(builtinJapaneseProblems({}).join(' '), /確認結果がありません/);
});

test('intentional English and abbreviations are allowed only by key, value and reason', () => {
  const entries = [
    {
      key: 'settings.experimental.macTerminalHostIdentity.kw.noRoute',
      english: 'no route to host', value: 'no route to host',
    },
    {
      key: 'components.native-chat.workerDock.workflowAgentCount',
      english: '{{done}}/{{total}} agents', value: 'Agent {{done}}/{{total}}',
    },
    {
      key: 'sidebar.hoverCard.pullRequest',
      english: 'Pull request {{reference}}', value: 'PR {{reference}}',
    },
    {
      key: 'sidebar.hoverCard.mergeRequest',
      english: 'Merge request {{reference}}', value: 'MR {{reference}}',
    },
  ];
  // Every exception carries the exact built-in value and a nonempty reason.
  for (const { key, value } of entries) {
    const exception = BUILTIN_ENGLISH_ALLOWED.get(key);
    assert.equal(exception?.value, value);
    assert.ok(exception.reason.trim().length > 0);
  }
  const audit = builtinJapaneseAudit(entries);
  assert.deepEqual(audit.englishLeft, []);
  assert.deepEqual(audit.englishLeftItems, []);
  assert.deepEqual(audit.allowedEnglish.map(({ key }) => key), entries.map(({ key }) => key));
  assert.equal(audit.notJapanese.length, 4);
  assert.deepEqual(builtinJapaneseProblems(audit), []);

  // The same keys fall into englishLeft (not allowedEnglish) when the built-in value
  // changes or an English sentence appears under a key that is not on the exception list.
  const changed = builtinJapaneseAudit([
    {
      key: 'sidebar.hoverCard.pullRequest',
      english: 'Pull request {{reference}}', value: 'Pull request {{reference}}',
    },
    { key: 'unlisted.key', english: 'Pull request {{reference}}', value: 'PR {{reference}}' },
    { key: 'sidebar.hoverCard.mergeRequest', english: 'Merge request {{reference}}', value: 'MR {{reference}}' },
  ], { allowed: new Map([['sidebar.hoverCard.mergeRequest', { value: 'MR {{reference}}', reason: ' ' }]]) });
  assert.deepEqual(changed.englishLeft, [
    'sidebar.hoverCard.pullRequest', 'unlisted.key', 'sidebar.hoverCard.mergeRequest',
  ]);
  assert.deepEqual(changed.englishLeftItems.map(({ key }) => key), changed.englishLeft);
  assert.equal(changed.englishLeftItems[0].english, 'Pull request {{reference}}');
  assert.equal(changed.englishLeftItems[0].value, 'Pull request {{reference}}');
  assert.equal(changed.allowedEnglish.length, 0);
  assert.deepEqual(builtinJapaneseProblems(changed), []);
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

test('an English sentence in a built-in value is listed, brand names are not', () => {
  const audit = (...values) => builtinJapaneseAudit(values.map((value, index) =>
    ({ key: 'k' + index, english: value, value })));
  // 1.4.308 で英語のままが正しかった値（製品名・短い応答・書式だけ）は止めない。
  const brand = audit('GitHub Copilot', 'AWS Secrets Manager', 'Okay', '{{action}}、{{name}}');
  assert.deepEqual(brand.englishLeft, []);
  assert.deepEqual(brand.englishLeftItems, []);
  assert.equal(brand.notJapanese.length, 4);
  assert.deepEqual(builtinJapaneseProblems(brand), []);
  // 句読点つきの英文と2文字の語だけの文は、英語に戻れば一覧に出す（停止はしない）。
  const sentence = audit('Distro stopped. Start it to connect.', 'Slack linked.');
  assert.deepEqual(sentence.englishLeft, ['k0', 'k1']);
  assert.deepEqual(sentence.englishLeftItems, [
    { key: 'k0', english: 'Distro stopped. Start it to connect.', value: 'Distro stopped. Start it to connect.' },
    { key: 'k1', english: 'Slack linked.', value: 'Slack linked.' },
  ]);
  assert.deepEqual(builtinJapaneseProblems(sentence), []);
});

test('too many built-in values without Japanese stops the check', () => {
  assert.equal(NOT_JAPANESE_LIMIT, 100);
  // 1.4.308 の実測 54件（製品名・識別子・書式だけ）は通る。
  assert.deepEqual(builtinJapaneseProblems({ checked: 1769, notJapanese: 54, englishLeft: 0 }), []);
  const over = { checked: 1769, notJapanese: NOT_JAPANESE_LIMIT + 1, englishLeft: 0 };
  assert.equal(builtinJapaneseProblems(over).length, 1);
  assert.match(builtinJapaneseProblems(over)[0], /上限を超えました（101件 > 上限 100件/);
  // 英語のまま残った値も上限の件数に数え、超えた分だけで止める。
  const both = { checked: 1769, notJapanese: NOT_JAPANESE_LIMIT + 1, englishLeft: ['a'] };
  assert.equal(builtinJapaneseProblems(both).length, 1);
  assert.match(builtinJapaneseProblems(both)[0], /101件 > 上限 100件/);
  assert.deepEqual(builtinJapaneseProblems({ checked: 10, notJapanese: 5, englishLeft: ['a', 'b'] }), []);
});

test('build records englishLeftItems and a later build takes its PR body numbers from --report-info', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ja-pack-build-info-test-'));
  try {
    prepareToolRoot(root);
    const app = writeOrcaFixture(root, {
      en: { 'k.left': 'Open in bot' },
      ja: { 'k.left': 'Open in bot' },
    });
    fs.mkdirSync(path.join(root, 'translations'), { recursive: true });
    fs.mkdirSync(path.join(root, 'work'), { recursive: true });
    fs.writeFileSync(path.join(root, 'translations', 'dictionary.ja.json'), '{}\n');
    fs.writeFileSync(path.join(root, 'translations', 'machine.ja.json'), JSON.stringify({
      'k.left': { source: 'Open in bot', translation: '開く' },
    }));
    const run = (args) => execFileSync(process.execPath, args, {
      cwd: root, encoding: 'utf8', env: { ...process.env, DEEPL_AUTH_KEY: '', GEMINI_API_KEY: '' },
    });
    run(['tools/build.mjs', '--orca-dir', app, '--out', '.', '--no-translate', '--pr-body', 'work/pr-body.md']);
    const first = JSON.parse(fs.readFileSync(path.join(root, 'translations', 'build-info.json'), 'utf8'));
    assert.equal(first.builtinJapanese.englishLeft, 1);
    assert.deepEqual(first.builtinJapanese.englishLeftItems, [
      { key: 'k.left', english: 'Open in bot', value: 'Open in bot' },
    ]);
    fs.copyFileSync(path.join(root, 'translations', 'build-info.json'),
      path.join(root, 'work', 'first-info.json'));

    // After the first build the English-left key has left the machine cache, so this rebuild's
    // own record has no English-left entries. The PR body must still use the first build's record.
    run(['tools/build.mjs', '--orca-dir', app, '--out', '.', '--no-translate',
      '--report-info', 'work/first-info.json', '--pr-body', 'work/pr-body.md']);
    const second = JSON.parse(fs.readFileSync(path.join(root, 'translations', 'build-info.json'), 'utf8'));
    assert.equal(second.builtinJapanese.englishLeft, 0);
    assert.deepEqual(second.builtinJapanese.englishLeftItems, []);
    const body = fs.readFileSync(path.join(root, 'work', 'pr-body.md'), 'utf8');
    assert.match(body, /## 英語のまま残っている言葉（1件）/);
    assert.match(body, /\| k\.left \| Open in bot \| Open in bot \|/);
    assert.match(body, /内蔵の日本語で足りるようになった分 1件/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
