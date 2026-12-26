import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { renderPrBody } from './pr-body.mjs';
import { escapeMarkdown } from './markdown.mjs';
const cell = (value) => escapeMarkdown(value).replace(/\r?\n/g, '<br>');

const entries = Object.values(JSON.parse(fs.readFileSync(new URL('../translations/machine.ja.json', import.meta.url))))
  .filter((entry) => typeof entry.translation === 'string');
const info = JSON.parse(fs.readFileSync(new URL('../translations/build-info.json', import.meta.url)));
const render = (overrides = {}) => renderPrBody({ previousMachine: {}, machine: {},
  previousPack: {}, pack: {}, info, version: '0.2.3', ...overrides });

test('only added/changed accepted machine translations appear, including previous copy', () => {
  const [first, second] = entries;
  const body = render({ previousMachine: { changed: first, reused: first, removed: first },
    machine: { added: second, changed: second, reused: first, rejected: { ...first, translation: null } } });
  assert.match(body, /要確認の訳（2件）/);
  assert.equal(body.split('| 新規 |').length - 1, 1);
  assert.equal(body.split('| 変更 |').length - 1, 1);
  assert.equal(body.split('| ↑前 |').length - 1, 1);
  assert.match(body, /機械翻訳の控え：1件削除/);
});

test('table escapes HTML, pipes and newlines while preserving placeholder text', () => {
  const body = render({ machine: { added: { source: '<code> {{host}} | `x`\nnext', translation: entries[0].translation } } });
  assert.ok(body.includes('&lt;code&gt; {{host}} &#124; &#96;x&#96;<br>next'));
  assert.ok(!body.includes('<code>'));
});

test('table neutralises mentions, links, issue references and emphasis', () => {
  const body = render({
    machine: {
      added: {
        source: '@octocat [click](https://evil.example) Closes #1 *b* _i_ ~~x~~ <b>',
        translation: entries[0].translation,
      },
    },
  });
  assert.doesNotMatch(body, /@octocat/);
  assert.doesNotMatch(body, /\]\(https/);
  assert.doesNotMatch(body, /Closes #1/);
  assert.doesNotMatch(body, /<b>/);
  assert.ok(body.includes('@&#8203;octocat'));
  assert.ok(body.includes('&#91;click&#93;&#40;https:/&#8203;/evil.example&#41;'));
  assert.ok(body.includes('Closes &#35;&#8203;1'));
  assert.ok(body.includes('&#42;b&#42;'));
  assert.ok(body.includes('&#95;i&#95;'));
  assert.ok(body.includes('&#126;&#126;x&#126;&#126;'));
});

test('public body omits billing and retains fallback keys and removed-copy warning', () => {
  const body = render({ info: { ...info, deeplTranslatedKeys: 0, deeplBilledCharacters: 0 },
    previousPack: { removed: 'a', changed: 'a' }, pack: { changed: 'b', added: 'a' },
    previousOrcaVersion: '1.4.279' });
  assert.match(body, /- DeepL の訳：0件/);
  assert.doesNotMatch(body, /送信|請求|文字）|送った|使い回し|カバレッジ/);
  assert.match(body, /機械翻訳の変更なし/);
  assert.match(body, /2 → 2（増 1・減 1・変更 1）/);
  assert.match(body, new RegExp('消えた1件は、Orca 1.4.279 以前では日本語にならない場合があります'));
  for (const { key, reason } of info.rejectedMachine) {
    if (reason === 'format') assert.ok(body.indexOf(key) < body.indexOf('<details>'));
  }
});

test('dictionary table precedes DeepL table and hides internal comparison metadata', () => {
  const [first, second] = entries;
  const body = render({ previousMachine: { corrected: first }, machine: { added: second },
    dictionary: { corrected: second }, previousDictionary: { corrected: first }, baseRef: 'acfb094^',
    info: { ...info, deeplTranslatedKeys: 0, deeplBilledCharacters: 0 },
    priorDeeplInfo: { ...info, deeplTranslatedKeys: 20, deeplBilledCharacters: 440 } });
  assert.match(body, /辞書で決めた訳（1件）/);
  assert.match(body, /要確認の訳（1件）/);
  assert.match(body, /公式リリース/);
  assert.match(body, /パックを 0.2.3 に更新します/);
  assert.doesNotMatch(body, /acfb094|比較元|orca-settings|440|送った|請求/);
  const dictionarySection = body.slice(body.indexOf('## 辞書で決めた訳'), body.indexOf('## 要確認の訳'));
  assert.match(dictionarySection, /\| 変更 \|/);
  assert.match(dictionarySection, /\| ↑前 \|/);
  assert.ok(dictionarySection.includes(cell(second.translation)));
});

test('a large DeepL batch is cut below the GitHub body limit with a note', () => {
  const many = {};
  for (let index = 0; index < 12_000; index += 1) {
    many['key.' + index] = { source: 'Source text number ' + index, translation: '訳文のテキスト ' + index };
  }
  const body = render({ machine: many });
  assert.ok(body.length <= 60_000, 'body is ' + body.length);
  assert.ok(body.length < 65_536);
  assert.match(body, /長すぎるため/);
});

test('the change-amount breakdown and the built-in Japanese audit are printed', () => {
  const body = render({
    previousMachine: { 'a.one': { source: 'One', translation: '一' }, 'a.two': { source: 'Two', translation: '二' } },
    machine: { 'a.one': { source: 'One', translation: '一' } },
    info: {
      ...info,
      machineCache: {
        removed: 19, removedTotal: 1788, builtinCovered: 1769,
        removedProtected: 12, removedEnglishGone: 7,
      },
      builtinJapanese: { checked: 1769, japanese: 1715, notJapanese: 54, englishLeft: 0, limit: 100 },
    },
  });
  assert.match(body, /機械翻訳の控え：1件削除/);
  assert.match(body, /Orca 内蔵の日本語で足りるようになった分 1769件（変化量に数えない）・その他 19件/);
  assert.match(body, /英語カタログから消失 7件・翻訳の対象外（保護） 12件/);
  assert.match(body, /1769件を確認、日本語でない値 54件（英文が残る 0件）/);
  // 上限と、その根拠（英語のままで正しい値は止めない）を本文に残す。
  assert.match(body, /日本語でない値の上限：100件/);
  assert.match(body, /製品名・入力例・識別子・書式だけの値は英語のままが正しい/);
  // A build-info without the new fields (older record) still renders.
  const older = render({ info: { ...info, machineCache: undefined, builtinJapanese: undefined } });
  assert.doesNotMatch(older, /控えから落ちた内訳/);
});

const withBuiltin = (builtin, overrides = {}) => render({
  ...overrides,
  info: {
    ...info,
    builtinJapanese: {
      checked: 10, japanese: 8, notJapanese: 2, englishLeft: 0, allowedEnglish: 0,
      englishLeftItems: [], limit: 100, ...builtin,
    },
  },
});
const englishLeftSection = (body) => body.slice(
  body.indexOf('## 英語のまま残っている言葉'),
  body.indexOf('## 辞書で決めた訳'),
);

test('the English-left list shows key, English and built-in value, or なし at zero', () => {
  const zero = englishLeftSection(withBuiltin({}));
  assert.match(zero, /## 英語のまま残っている言葉（0件）/);
  assert.match(zero, /\nなし\n/);
  assert.doesNotMatch(zero, /\| キー \| 英語 \| 内蔵の値 \|/);

  const two = englishLeftSection(withBuiltin({
    notJapanese: 4, englishLeft: 2, allowedEnglish: 2,
    allowedEnglishSample: ['sidebar.hoverCard.pullRequest'],
    englishLeftItems: [
      { key: 'ui.open', english: 'Open in bot', value: 'Open in bot' },
      { key: 'settings.noRoute', english: 'no route to host', value: 'no route to host' },
    ],
  }));
  assert.match(two, /## 英語のまま残っている言葉（2件）/);
  assert.match(two, /\| キー \| 英語 \| 内蔵の値 \|/);
  assert.match(two, /\| ui\.open \| Open in bot \| Open in bot \|/);
  assert.match(two, /\| settings\.noRoute \| no route to host \| no route to host \|/);
  // 理由つき許容（#47）は一覧に混ぜない。
  assert.doesNotMatch(two, /sidebar\.hoverCard\.pullRequest|Pull request|\| PR /);
});

test('the English-left list neutralises Markdown and mentions from every column', () => {
  const section = englishLeftSection(withBuiltin({
    notJapanese: 1, englishLeft: 1,
    englishLeftItems: [{
      key: 'ui.|open`x',
      english: '@octocat [click](https://evil.example) | <b>\nnext',
      value: 'Closes #1 *b* _i_ ~~x~~',
    }],
  }));
  assert.doesNotMatch(section, /@octocat/);
  assert.doesNotMatch(section, /\]\(https/);
  assert.doesNotMatch(section, /Closes #1/);
  assert.doesNotMatch(section, /<b>/);
  assert.ok(section.includes('@&#8203;octocat'));
  assert.ok(section.includes('&#124;'));
  assert.ok(section.includes('&#91;click&#93;&#40;https:/&#8203;/evil.example&#41;'));
  assert.ok(section.includes('&#35;&#8203;1'));
  assert.ok(section.includes('&#42;b&#42;'));
  assert.ok(section.includes('&#95;i&#95;'));
  assert.ok(section.includes('&#126;&#126;x&#126;&#126;'));
  assert.ok(section.includes('ui.&#124;open&#96;x'));
  assert.ok(section.includes('<br>next'));
});

test('a long English-left list is trimmed so the PR body stays under its limit', () => {
  const items = Array.from({ length: 2000 }, (_, index) => ({
    key: 'ui.key.' + index,
    english: `English source text number ${index} @user`,
    value: `内蔵の値 ${index} | extra`,
  }));
  const body = withBuiltin({ checked: 2000, notJapanese: 2000, englishLeft: 2000, englishLeftItems: items });
  assert.ok(body.length <= 60_000, 'body is ' + body.length);
  assert.ok(body.length < 65_536);
  assert.match(body, /英語のまま残っている言葉（2000件）/);
  assert.match(body, /ほか \d+件は省略（PR 本文の上限、または記録に内訳なし）/);
  // The list is trimmed before the following sections are lost.
  assert.match(body, /## 辞書で決めた訳/);
  assert.doesNotMatch(body, /@user/);
});

test('the English-left list keeps its rows even when the translation table alone fills the body', () => {
  const machine = {};
  for (let index = 0; index < 780; index += 1) {
    machine['ui.changed.' + index] = {
      source: `English source sentence number ${index} ${'with more words '.repeat(3)}`,
      translation: `訳文のテキスト ${index} ${'と説明文'.repeat(10)}`,
    };
  }
  const items = [
    { key: 'a.one', english: 'Open in bot', value: 'Open in bot' },
    { key: 'a.two', english: 'no route to host', value: 'no route to host' },
    { key: 'a.three', english: 'Closes #1 GH-2', value: 'PR {{reference}}' },
    { key: 'a.four', english: 'https://example.com www.example.com', value: 'MR {{reference}}' },
  ];
  const body = withBuiltin(
    { checked: 4, notJapanese: 4, englishLeft: 4, englishLeftItems: items },
    { machine },
  );
  assert.ok(body.length <= 60_000, 'body is ' + body.length);
  assert.ok(body.length < 65_536);
  const section = englishLeftSection(body);
  assert.match(section, /## 英語のまま残っている言葉（4件）/);
  for (const item of items) {
    assert.ok(section.includes('| ' + item.key + ' |'), item.key);
  }
  assert.ok(section.includes('| a.one | Open in bot | Open in bot |'));
  assert.ok(section.includes('| a.two | no route to host | no route to host |'));
  assert.doesNotMatch(section, /ほか \d+件は省略/);
  // The huge translation table still follows the list; the body cut hits the tail, not the list.
  assert.match(body, /## 要確認の訳（780件）/);
});

test('lone CR and CRLF in table cells become <br> instead of splitting rows', () => {
  const body = withBuiltin(
    {
      checked: 1, notJapanese: 1, englishLeft: 1,
      englishLeftItems: [{ key: 'k.cr', english: 'A\rB\r\nC', value: '内\r蔵' }],
    },
    {
      previousMachine: {},
      machine: { 'k.machine': { source: 'Line1\rLine2\r\nLine3\nLine4', translation: '行1\r行2' } },
    },
  );
  assert.equal(body.includes('\r'), false);
  assert.ok(body.includes('| 新規 | Line1<br>Line2<br>Line3<br>Line4 | 行1<br>行2 |'));
  const section = englishLeftSection(body);
  assert.ok(section.includes('| k.cr | A<br>B<br>C | 内<br>蔵 |'));
});
