import test from 'node:test';
import assert from 'node:assert/strict';
import { preservesFormat } from './deepl.mjs';

const en = 'Open <b>{{file}}</b> in <i>{{app}}</i>';

test('keeps equal placeholders and tags when the translation reorders them', () => {
  // 日本語では <i> 側が先に来ることがある。順番だけで誤検出しない。
  const ja = '<i>{{app}}</i>で<b>{{file}}</b>を開く';
  assert.equal(preservesFormat(en, ja), true);
});

test('rejects a missing or an extra placeholder', () => {
  assert.equal(preservesFormat(en, 'Open <b>{{file}}</b> in <i></i>'), false);
  assert.equal(preservesFormat(en, 'Open <b>{{file}}</b> in <i>{{app}}</i> {{app}}'), false);
});

test('rejects a missing, an extra, or a duplicated tag', () => {
  assert.equal(preservesFormat(en, 'Open {{file}} in <i>{{app}}</i>'), false);
  assert.equal(preservesFormat(en, 'Open <b>{{file}}</b> in <i>{{app}}</i> <b>'), false);
  assert.equal(preservesFormat(en, 'Open <b>{{file}}</b> in <i><i>{{app}}</i></i>'), false);
});

test('rejects changed newline counts and non-string translations', () => {
  assert.equal(preservesFormat('one\ntwo', '一\n二'), true);
  assert.equal(preservesFormat('one\ntwo', '一二'), false);
  assert.equal(preservesFormat(en, undefined), false);
  assert.equal(preservesFormat(en, { text: en }), false);
});
