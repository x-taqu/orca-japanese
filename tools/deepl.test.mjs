import test from 'node:test';
import assert from 'node:assert/strict';
import { maskPlaceholders, preservesFormat, restorePlaceholders, translateMissing } from './deepl.mjs';

const en = 'Open <b>{{file}}</b> in <i>{{app}}</i>';

// 待ち時間はテストで差し替える。実時間を待たずに、やり直しと間隔だけを確かめる。
const noSleep = { sleep: async () => {} };

function fakeResponse(body, { status = 200, statusText = 'OK', retryAfter = null } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    headers: { get: (name) => (String(name).toLowerCase() === 'retry-after' ? retryAfter : null) },
    json: async () => body,
  };
}

async function withDeepLFetch(handler, run) {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPL_AUTH_KEY;
  process.env.DEEPL_AUTH_KEY = 'test-key';
  globalThis.fetch = handler;
  try {
    return await run();
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.DEEPL_AUTH_KEY;
    else process.env.DEEPL_AUTH_KEY = originalKey;
  }
}

test('keeps equal placeholders and tags when the translation reorders them', () => {
  // 日本語では <i> 側が先に来ることがある。順番だけで誤検出しない。
  const ja = '<i>{{app}}</i>で<b>{{file}}</b>を開く';
  assert.equal(preservesFormat(en, ja), true);
});

test('a dropped repeated placeholder is retried with unique placeholders', async () => {
  const source = 'Sign in to {{targetAgent}}, then {{targetAgent}} again; this chat stays on {{agent}}.';
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPL_AUTH_KEY;
  const calls = [];
  const billed = [];
  process.env.DEEPL_AUTH_KEY = 'test-key';
  globalThis.fetch = async (url, options = {}) => {
    calls.push(String(url));
    if (String(url).endsWith('/usage')) {
      return {
        ok: true, status: 200, statusText: 'OK', headers: { get: () => null },
        json: async () => ({ character_count: 0, character_limit: 1_000_000 }),
      };
    }
    const body = JSON.parse(options.body);
    billed.push(body.text.length);
    // First pass drops one of the two identical {{targetAgent}} placeholders.
    const text = calls.length === 2
      ? '<text>Sign in to {{targetAgent}}, then again; this chat stays on {{agent}}.</text>'
      : '<text>{{PH1}} にサインインし、その後 {{PH2}} でもう一度。このチャットは {{PH3}} のままです。</text>';
    return {
      ok: true, status: 200, statusText: 'OK', headers: { get: () => null },
      json: async () => ({ translations: [{ text, billed_characters: body.text.length }] }),
    };
  };
  try {
    const result = await translateMissing([['key', source]], { key: source }, noSleep);
    const value = result.translations.get('key');
    assert.equal(value.includes('{{targetAgent}}'), true);
    assert.equal(value.split('{{targetAgent}}').length - 1, 2);
    assert.equal(value.includes('{{agent}}'), true);
    assert.equal(calls.filter((url) => url.endsWith('/translate')).length, 2);
    assert.equal(result.billedCharacters, billed.reduce((sum, value) => sum + value, 0));
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.DEEPL_AUTH_KEY;
    else process.env.DEEPL_AUTH_KEY = originalKey;
  }
});

test('a retry that still breaks the format leaves the first translation', async () => {
  const source = 'Sign in to {{targetAgent}}, then {{targetAgent}} again.';
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPL_AUTH_KEY;
  let translateCalls = 0;
  process.env.DEEPL_AUTH_KEY = 'test-key';
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/usage')) {
      return { ok: true, status: 200, statusText: 'OK', headers: { get: () => null },
        json: async () => ({ character_count: 0, character_limit: 1_000_000 }) };
    }
    translateCalls += 1;
    return { ok: true, status: 200, statusText: 'OK', headers: { get: () => null },
      json: async () => ({ translations: [{ text: '<text>Sign in to {{targetAgent}}, then again.</text>', billed_characters: 10 }] }) };
  };
  try {
    const result = await translateMissing([['key', source]], { key: source }, noSleep);
    const value = result.translations.get('key');
    assert.equal(value.split('{{targetAgent}}').length - 1, 1);
    assert.equal(preservesFormat(source, value), false);
    assert.equal(translateCalls, 2);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.DEEPL_AUTH_KEY;
    else process.env.DEEPL_AUTH_KEY = originalKey;
  }
});

test('a format failure without placeholders is not retried', async () => {
  const source = 'Line one\nLine two';
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.DEEPL_AUTH_KEY;
  let translateCalls = 0;
  process.env.DEEPL_AUTH_KEY = 'test-key';
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/usage')) {
      return { ok: true, status: 200, statusText: 'OK', headers: { get: () => null },
        json: async () => ({ character_count: 0, character_limit: 1_000_000 }) };
    }
    translateCalls += 1;
    return { ok: true, status: 200, statusText: 'OK', headers: { get: () => null },
      json: async () => ({ translations: [{ text: '<text>Line one Line two</text>', billed_characters: 10 }] }) };
  };
  try {
    const result = await translateMissing([['key', source]], { key: source }, noSleep);
    assert.equal(result.translations.get('key'), 'Line one Line two');
    assert.equal(translateCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.DEEPL_AUTH_KEY;
    else process.env.DEEPL_AUTH_KEY = originalKey;
  }
});

test('masking avoids an existing PH token and handles ten or more placeholders', () => {
  const colliding = maskPlaceholders('Use {{PH1}} and {{x}} and {{x}}');
  assert.equal(colliding.replacements.length, 3);
  assert.equal(colliding.replacements.some(([token]) => token === '{{PH1}}'), false);
  assert.equal(restorePlaceholders(colliding.text, colliding.replacements), 'Use {{PH1}} and {{x}} and {{x}}');

  const many = 'Prefix ' + Array.from({ length: 12 }, (_, i) => '{{p' + i + '}}').join(' ') + ' suffix';
  const masked = maskPlaceholders(many);
  const tokens = masked.text.match(/\{\{PH\d+\}\}/g);
  assert.equal(tokens.length, 12);
  assert.equal(new Set(tokens).size, 12);
  assert.equal(restorePlaceholders(masked.text, masked.replacements), many);
  assert.equal(preservesFormat(many, restorePlaceholders(masked.text, masked.replacements)), true);
});

test('masking repeated placeholders keeps each occurrence distinct and restorable', () => {
  // The 1.4.302 key that stopped check 3 uses {{targetAgent}} twice in one sentence.
  const source = "Couldn't switch to {{targetAgent}}: it isn't signed in here. Sign in to {{targetAgent}}, then send this message again. This chat is still on {{agent}}.";
  const masked = maskPlaceholders(source);
  const tokens = masked.text.match(/\{\{PH\d+\}\}/g);
  assert.equal(tokens.length, 3);
  assert.equal(new Set(tokens).size, 3);
  assert.equal(restorePlaceholders(masked.text, masked.replacements), source);
  assert.equal(preservesFormat(source, restorePlaceholders(masked.text, masked.replacements)), true);
});

test('a translation that drops one repeated placeholder is rejected', () => {
  const source = 'Sign in to {{targetAgent}}, then {{targetAgent}} again.';
  assert.equal(preservesFormat(source, 'Sign in to {{targetAgent}}, then again.'), false);
  const masked = maskPlaceholders(source);
  assert.equal(new Set(masked.text.match(/\{\{PH\d+\}\}/g)).size, 2);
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

// 2026-12-12 の run 48971376771 は、82 リクエストを間をあけずに送って 429 で止まった。
// 429 は待ってやり直し、課金は成功した応答だけで数える。

test('a 429 is waited out with backoff and then succeeds', async () => {
  const sleeps = [];
  let translateCalls = 0;
  await withDeepLFetch(async (url) => {
    if (String(url).endsWith('/usage')) {
      return fakeResponse({ character_count: 0, character_limit: 1_000_000 });
    }
    translateCalls += 1;
    if (translateCalls === 1) return fakeResponse({}, { status: 429, statusText: 'Too Many Requests' });
    return fakeResponse({ translations: [{ text: '<text>こんにちは</text>', billed_characters: 5 }] });
  }, async () => {
    const result = await translateMissing([['key', 'Hello']], { key: 'Hello' }, {
      sleep: async (ms) => { sleeps.push(ms); },
      random: () => 0,
    });
    assert.equal(result.translations.get('key'), 'こんにちは');
    assert.equal(translateCalls, 2);
    // 間隔 0.5 秒、429 のあと 2 秒、成功後の間隔 0.5 秒。
    assert.deepEqual(sleeps, [500, 2000, 500]);
    // 429 は課金されないので、成功した応答の文字数だけを数える。
    assert.equal(result.billedCharacters, 5);
  });
});

test('a 429 that keeps failing stops after five retries', async () => {
  const sleeps = [];
  let translateCalls = 0;
  await withDeepLFetch(async (url) => {
    if (String(url).endsWith('/usage')) {
      return fakeResponse({ character_count: 0, character_limit: 1_000_000 });
    }
    translateCalls += 1;
    return fakeResponse({}, { status: 429, statusText: 'Too Many Requests' });
  }, async () => {
    await assert.rejects(
      translateMissing([['key', 'Hello']], { key: 'Hello' }, {
        sleep: async (ms) => { sleeps.push(ms); },
        random: () => 0,
      }),
      /DeepL HTTP 429/,
    );
    assert.equal(translateCalls, 6, '初回 + 5 回のやり直し');
    assert.deepEqual(sleeps.filter((ms) => ms >= 2000), [2000, 4000, 8000, 16000, 32000]);
  });
});

test('Retry-After is honored before the retry', async () => {
  const sleeps = [];
  let translateCalls = 0;
  await withDeepLFetch(async (url) => {
    if (String(url).endsWith('/usage')) {
      return fakeResponse({ character_count: 0, character_limit: 1_000_000 });
    }
    translateCalls += 1;
    if (translateCalls === 1) return fakeResponse({}, { status: 429, retryAfter: '7' });
    return fakeResponse({ translations: [{ text: '<text>こんにちは</text>', billed_characters: 5 }] });
  }, async () => {
    const result = await translateMissing([['key', 'Hello']], { key: 'Hello' }, {
      sleep: async (ms) => { sleeps.push(ms); },
      random: () => 0,
    });
    assert.equal(result.translations.get('key'), 'こんにちは');
    assert.deepEqual(sleeps, [500, 7000, 500]);
  });
});

test('a 503 is retried as a transient failure', async () => {
  const sleeps = [];
  let translateCalls = 0;
  await withDeepLFetch(async (url) => {
    if (String(url).endsWith('/usage')) {
      return fakeResponse({ character_count: 0, character_limit: 1_000_000 });
    }
    translateCalls += 1;
    if (translateCalls === 1) return fakeResponse({}, { status: 503, statusText: 'Service Unavailable' });
    return fakeResponse({ translations: [{ text: '<text>こんにちは</text>', billed_characters: 5 }] });
  }, async () => {
    const result = await translateMissing([['key', 'Hello']], { key: 'Hello' }, {
      sleep: async (ms) => { sleeps.push(ms); },
      random: () => 0,
    });
    assert.equal(result.translations.get('key'), 'こんにちは');
    assert.deepEqual(sleeps.filter((ms) => ms >= 2000), [2000]);
  });
});

test('456 (quota exceeded) is not retried', async () => {
  const sleeps = [];
  let translateCalls = 0;
  await withDeepLFetch(async (url) => {
    if (String(url).endsWith('/usage')) {
      return fakeResponse({ character_count: 0, character_limit: 1_000_000 });
    }
    translateCalls += 1;
    return fakeResponse({}, { status: 456, statusText: 'Quota Exceeded' });
  }, async () => {
    await assert.rejects(
      translateMissing([['key', 'Hello']], { key: 'Hello' }, {
        sleep: async (ms) => { sleeps.push(ms); },
        random: () => 0,
      }),
      /DeepL HTTP 456/,
    );
    assert.equal(translateCalls, 1);
    assert.deepEqual(sleeps.filter((ms) => ms >= 2000), []);
  });
});

test('the backoff jitter only lengthens the wait', async () => {
  const sleeps = [];
  let translateCalls = 0;
  await withDeepLFetch(async (url) => {
    if (String(url).endsWith('/usage')) {
      return fakeResponse({ character_count: 0, character_limit: 1_000_000 });
    }
    translateCalls += 1;
    if (translateCalls === 1) return fakeResponse({}, { status: 429, statusText: 'Too Many Requests' });
    return fakeResponse({ translations: [{ text: '<text>こんにちは</text>', billed_characters: 5 }] });
  }, async () => {
    await translateMissing([['key', 'Hello']], { key: 'Hello' }, {
      sleep: async (ms) => { sleeps.push(ms); },
      random: () => 0.5,
    });
    // 間隔 0.75 秒、429 のあと 2 秒 + 揺らぎ 0.2 秒。
    assert.deepEqual(sleeps, [750, 2200, 750]);
  });
});
