import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { renderPrBody } from './pr-body.mjs';

const entries = Object.values(JSON.parse(fs.readFileSync(new URL('../translations/machine.ja.json', import.meta.url))))
  .filter((entry) => typeof entry.translation === 'string');
const info = JSON.parse(fs.readFileSync(new URL('../translations/build-info.json', import.meta.url)));
const render = (overrides = {}) => renderPrBody({ previousMachine: {}, machine: {},
  previousPack: {}, pack: {}, info, version: '0.2.3', ...overrides });

test('only added/changed accepted machine translations appear, including previous copy', () => {
  const [first, second] = entries;
  const body = render({ previousMachine: { changed: first, reused: first, removed: first },
    machine: { added: second, changed: second, reused: first, rejected: { ...first, translation: null } } });
  assert.match(body, /DeepL で訳した文言（2件）/);
  assert.equal(body.split('| 新規 |').length - 1, 1);
  assert.equal(body.split('| 変更 |').length - 1, 1);
  assert.equal(body.split('| ↑前 |').length - 1, 1);
  assert.match(body, /控えから1件が外れました/);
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
  assert.ok(body.includes('&#91;click&#93;&#40;https://evil.example&#41;'));
  assert.ok(body.includes('Closes &#35;1'));
  assert.ok(body.includes('&#42;b&#42;'));
  assert.ok(body.includes('&#95;i&#95;'));
  assert.ok(body.includes('&#126;&#126;x&#126;&#126;'));
});

test('public body omits billing and retains fallback keys and removed-copy warning', () => {
  const body = render({ info: { ...info, deeplTranslatedKeys: 0, deeplBilledCharacters: 0 },
    previousPack: { removed: 'a', changed: 'a' }, pack: { changed: 'b', added: 'a' },
    previousOrcaVersion: '1.4.279' });
  assert.match(body, /この版で DeepL が訳した文言：0件/);
  assert.doesNotMatch(body, /送信|請求|文字）|送った|使い回し|カバレッジ/);
  assert.match(body, /今回、新規・変更の機械翻訳はありません/);
  assert.match(body, /2 → 2（増 1・減 1・訳が変わった 1）/);
  assert.match(body, new RegExp('Orca ' + info.orcaVersion + ' で消えた1件は、1.4.279 以前の Orca では日本語にならないことがあります'));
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
  assert.match(body, /付属辞書で決めた訳（1件）/);
  assert.match(body, /DeepL で訳した文言（1件）/);
  assert.match(body, /公式リリースのパッケージから作成/);
  assert.match(body, /パックを 0.2.3 に上げます/);
  assert.doesNotMatch(body, /acfb094|比較元|orca-settings|440|送った|請求/);
  const dictionarySection = body.slice(body.indexOf('## 付属辞書'), body.indexOf('## 見てほしい'));
  assert.match(dictionarySection, /\| 変更 \|/);
  assert.match(dictionarySection, /\| ↑前 \|/);
  assert.ok(dictionarySection.includes(second.translation));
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
