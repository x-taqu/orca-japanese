import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeMarkdown } from './markdown.mjs';

test('issue references, GH references and bare URLs stay readable but cannot become links', () => {
  const value = escapeMarkdown('Closes #1, GH-12 and gh-3 at https://example.com/a?b=1#2 or www.example.com');
  assert.ok(!value.includes('Closes #1'));
  assert.ok(!value.includes('GH-12'));
  assert.ok(!value.includes('gh-3'));
  assert.ok(!value.includes('://'));
  assert.ok(!value.includes('www.'));
  assert.ok(value.includes('Closes &#35;&#8203;1'));
  assert.ok(value.includes('GH-&#8203;12'));
  assert.ok(value.includes('gh-&#8203;3'));
  assert.ok(value.includes('https:/&#8203;/example.com/a?b=1&#35;&#8203;2'));
  assert.ok(value.includes('www&#8203;.example.com'));
});

test('existing escaping, placeholders and plain text keep their display', () => {
  assert.equal(escapeMarkdown('{{count}} 件の {{host}}'), '{{count}} 件の {{host}}');
  assert.equal(escapeMarkdown('@octocat'), '@&#8203;octocat');
  assert.equal(escapeMarkdown('a | b *c* _d_ ~~e~~ <b>'), 'a &#124; b &#42;c&#42; &#95;d&#95; &#126;&#126;e&#126;&#126; &lt;b&gt;');
  // # followed by a space is neither an issue reference nor a heading after escaping.
  assert.equal(escapeMarkdown('# heading'), '&#35; heading');
  assert.equal(escapeMarkdown('plain text'), 'plain text');
  assert.equal(escapeMarkdown(null), '');
});
