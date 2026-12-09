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

test('allows reordering whole independent tag pairs', () => {
  const source = '<tool>{{tool}}</tool> for <task>{{task}}</task>';
  const ja = '<task>{{task}}</task> の <tool>{{tool}}</tool>';
  assert.equal(preservesFormat(source, ja), true);
});

test('rejects a closing tag before its opening tag', () => {
  assert.equal(preservesFormat('<b>保存</b>', '</b>保存<b>'), false);
});

test('rejects crossed opening and closing tags', () => {
  assert.equal(preservesFormat('<b>A</b> <i>B</i>', '<b>A</i> <i>B</b>'), false);
});

test('rejects swapped attribute values on same-name tags', () => {
  const source = '<a href="x">A</a> <a href="y">B</a>';
  const ja = '<a href="y">A</a> <a href="x">B</a>';
  assert.equal(preservesFormat(source, ja), false);
  assert.equal(preservesFormat('<a href="x" title="t">A</a>', '<a title="t" href="x">A</a>'), false);
});

test('rejects swapping nested blocks even when each tag is balanced', () => {
  assert.equal(preservesFormat('<b><i>A</i></b>', '<i><b>A</b></i>'), false);
});

test('allows reordering standalone and self-closing tags', () => {
  assert.equal(preservesFormat('<actor/> <count>', '<count> <actor/>'), true);
  assert.equal(preservesFormat('op://<vault>/x <count>', '<count> op://<vault>/x'), true);
});

test('rejects moving a placeholder outside its tag or into another tag', () => {
  assert.equal(preservesFormat('<b>{{count}}</b>', '{{count}}<b></b>'), false);
  assert.equal(preservesFormat('<b>{{count}}</b>', '<b></b>{{count}}'), false);
  assert.equal(preservesFormat('<b>{{count}}</b><i>x</i>', '<b></b><i>{{count}}</i>'), false);
  assert.equal(preservesFormat('<b>{{count}}</b>', '<b>{{count}}</b>'), true);
});

test('allows moving whole independent tag pairs with their placeholders', () => {
  const source = '<b>{{a}}</b> and <i>{{b}}</i>';
  const ja = '<i>{{b}}</i>と<b>{{a}}</b>';
  assert.equal(preservesFormat(source, ja), true);
});

test('rejects changed newline counts and non-string translations', () => {
  assert.equal(preservesFormat('one\ntwo', '一\n二'), true);
  assert.equal(preservesFormat('one\ntwo', '一二'), false);
  assert.equal(preservesFormat(en, undefined), false);
  assert.equal(preservesFormat(en, { text: en }), false);
});
