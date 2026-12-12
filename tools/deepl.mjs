import { execFileSync } from 'node:child_process';

const PLACEHOLDER = /\{\{[\s\S]*?\}\}|\$\{[\s\S]*?\}/g;
const TAG = /<\/?([A-Za-z][\w:.-]*)(?:"[^"]*"|'[^']*'|[^'"<>])*>/g;
const PROTECTED_TOKEN = new RegExp([PLACEHOLDER.source, TAG.source, '\n'].join('|'), 'g');
const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };

// 日本語は語順が英語と変わるため、<b>…</b> と <i>…</i> の前後が入れ替わることがある。
// 守るべきは「同じ差し込み・同じタグが同じ数だけある」ことなので、順番を無視して比べる。
// 集合ではなく多重集合（並べ替えた配列）で比べるので、タグの重複や欠落は検出できる。
const sortedMatches = (text, pattern) => JSON.stringify((text.match(pattern) ?? []).sort());

// 位置の入れ替えは許しても、閉じる前に開く・交差する・属性が入れ替わるのは壊れた書式。
// タグ名ごとの並び（属性込み）と、開いているタグの親子関係を原文と比べる。
const tagTokens = (text) => [...text.matchAll(TAG)].map((match) => ({
  raw: match[0],
  name: match[1],
  closing: match[0].startsWith('</'),
  selfClosing: match[0].endsWith('/>'),
}));

function pairedTagNames(tokens) {
  const opens = new Set(tokens.filter((tag) => !tag.closing && !tag.selfClosing).map((tag) => tag.name));
  const closes = new Set(tokens.filter((tag) => tag.closing).map((tag) => tag.name));
  return new Set([...opens].filter((name) => closes.has(name)));
}

function tagStructure(text) {
  const tokens = tagTokens(text);
  const paired = pairedTagNames(tokens);
  const stack = [];
  const parents = {};
  const seen = {};
  for (const tag of tokens) {
    if (tag.selfClosing || !paired.has(tag.name)) continue;
    if (tag.closing) {
      if (stack.at(-1) !== tag.name) return null;
      stack.pop();
    } else {
      const index = seen[tag.name] = (seen[tag.name] ?? -1) + 1;
      parents[tag.name + '#' + index] = stack.at(-1) ?? '';
      stack.push(tag.name);
    }
  }
  if (stack.length > 0) return null;
  return parents;
}

function sameParents(a, b) {
  const keys = Object.keys(a).sort();
  const other = Object.keys(b).sort();
  return keys.length === other.length
    && keys.every((key, index) => key === other[index] && a[key] === b[key]);
}

// Keep each {{placeholder}} in the same tag context (the nearest enclosing paired tag).
// Moving it outside the tag, or into another tag, changes the rendered text even when the
// tag multiset itself is unchanged.
function placeholderContexts(text) {
  const tokens = [...text.matchAll(PROTECTED_TOKEN)].map((match) => match[0]);
  const tags = tokens.filter((raw) => /^<\/?[A-Za-z]/.test(raw)).map((raw) => ({
    raw,
    name: /^<\/?([A-Za-z][\w:.-]*)/.exec(raw)?.[1] ?? '',
    closing: raw.startsWith('</'),
    selfClosing: raw.endsWith('/>'),
  }));
  const paired = pairedTagNames(tags);
  const stack = [];
  const seen = {};
  const contexts = {};
  for (const raw of tokens) {
    if (raw.startsWith('{{') || raw.startsWith('${')) {
      (contexts[raw] ??= []).push(stack.at(-1)?.key ?? '');
      continue;
    }
    if (!/^<\/?[A-Za-z]/.test(raw)) continue;
    const tag = tags.find((item) => item.raw === raw);
    if (!tag || tag.selfClosing || !paired.has(tag.name)) continue;
    if (tag.closing) {
      if (stack.at(-1)?.name !== tag.name) return null;
      stack.pop();
    } else {
      const index = seen[tag.name] = (seen[tag.name] ?? -1) + 1;
      stack.push({ name: tag.name, key: tag.name + '#' + index });
    }
  }
  if (stack.length > 0) return null;
  return contexts;
}

function samePlaceholderContexts(a, b) {
  const keys = Object.keys(a).sort();
  const other = Object.keys(b).sort();
  return keys.length === other.length
    && keys.every((key, index) => key === other[index]
      && JSON.stringify([...a[key]].sort()) === JSON.stringify([...b[key]].sort()));
}

function preservesTagStructure(source, value) {
  const sourceTags = tagTokens(source);
  const valueTags = tagTokens(value);
  const names = new Set([...sourceTags, ...valueTags].map((tag) => tag.name));
  for (const name of names) {
    const ordered = (tags) => JSON.stringify(tags.filter((tag) => tag.name === name).map((tag) => tag.raw));
    if (ordered(sourceTags) !== ordered(valueTags)) return false;
  }
  const sourceParents = tagStructure(source);
  const valueParents = tagStructure(value);
  if (!sourceParents || !valueParents || !sameParents(sourceParents, valueParents)) return false;
  const sourcePlaceholders = placeholderContexts(source);
  const valuePlaceholders = placeholderContexts(value);
  return Boolean(sourcePlaceholders && valuePlaceholders
    && samePlaceholderContexts(sourcePlaceholders, valuePlaceholders));
}

export function preservesFormat(source, value) {
  if (typeof source !== 'string' || typeof value !== 'string') return false;
  return sortedMatches(source, PLACEHOLDER) === sortedMatches(value, PLACEHOLDER)
    && sortedMatches(source, TAG) === sortedMatches(value, TAG)
    && preservesTagStructure(source, value)
    && (source.match(/\n/g)?.length ?? 0) === (value.match(/\n/g)?.length ?? 0);
}

// DeepL sometimes drops one of two identical placeholders in a sentence. Retrying with
// unique placeholders ({{PH1}}, {{PH2}}, …) keeps each occurrence separate; the originals are
// restored after translation. The text is still sent through toXml, so the tokens are protected.
export function maskPlaceholders(source) {
  const text = String(source);
  const replacements = [];
  let index = 0;
  const masked = text.replace(PLACEHOLDER, (match) => {
    let token;
    do {
      index += 1;
      token = '{{PH' + index + '}}';
    } while (text.includes(token));
    replacements.push([token, match]);
    return token;
  });
  return { text: masked, replacements };
}

export function restorePlaceholders(text, replacements) {
  let out = String(text);
  for (const [token, value] of replacements) out = out.split(token).join(value);
  return out;
}

function toXml(source) {
  const escape = (text) => text.replace(/[&<>]/g, (character) => ESCAPES[character]);
  let xml = '';
  let offset = 0;
  for (const match of source.matchAll(PROTECTED_TOKEN)) {
    xml += escape(source.slice(offset, match.index)) + '<ph>' + escape(match[0]) + '</ph>';
    offset = match.index + match[0].length;
  }
  return '<text>' + xml + escape(source.slice(offset)) + '</text>';
}

function fromXml(xml) {
  if (!xml.startsWith('<text>') || !xml.endsWith('</text>')) return '';
  const body = xml.slice(6, -7).replace(/<ph>([^<]*)<\/ph>/g, '$1');
  if (/[<>]/.test(body)) return '';
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return body.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, entity) => {
    if (!entity.startsWith('#')) return entities[entity] ?? '';
    const n = entity.startsWith('#x') ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return n <= 0x10ffff ? String.fromCodePoint(n) : '';
  });
}

function readAuthKey() {
  if (process.env.DEEPL_AUTH_KEY) return process.env.DEEPL_AUTH_KEY.trim();
  if (process.platform !== 'win32') return '';
  return execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    "[Environment]::GetEnvironmentVariable('DEEPL_AUTH_KEY', 'User')",
  ], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

// 429（レート制限）と 5xx の一部は一時的なものとして待ってやり直す。
// 456（枠切れ）とその他の 4xx はやり直しても直らないので、そのまま止める。
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const MAX_RETRIES = 5;
const RETRY_BASE_MS = 2_000;
// 揺らぎは待ち時間を短くしない方向だけに足す（Retry-After を下回らない）。
const RETRY_JITTER = 0.2;
// 連続で投げると 429 になるので、リクエストの間は 0.5〜1 秒あける。
const REQUEST_GAP_MIN_MS = 500;
const REQUEST_GAP_MAX_MS = 1_000;

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

function retryAfterMs(response) {
  const header = response.headers?.get?.('retry-after')?.trim();
  if (!header) return null;
  // 秒数のほか、HTTP 日付で返ることもある。
  if (/^\d+$/.test(header)) return Number(header) * 1000;
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

function retryDelayMs(response, attempt, random) {
  const base = retryAfterMs(response) ?? RETRY_BASE_MS * 2 ** attempt;
  return Math.round(base + base * RETRY_JITTER * random());
}

function deepLError(response) {
  const retry = response.headers?.get?.('retry-after');
  const retryDate = retry && (/^\d+$/.test(retry)
    ? new Date(Date.now() + Number(retry) * 1000) : new Date(retry));
  const reset = retryDate && Number.isFinite(retryDate.getTime()) ? retryDate.toISOString() : null;
  return new Error('DeepL HTTP ' + response.status + ' ' + response.statusText
    + ([429, 456].includes(response.status) ? ' (解除時刻: ' + (reset ?? 'API 応答に記載なし') + ')' : ''));
}

// 待ち時間はテストから差し替えられるようにしておく（テストを遅くしない）。
async function request(client, endpoint, body) {
  for (let attempt = 0; ; attempt += 1) {
    // 通信エラーはやり直さない。POST がサーバー側で処理されていた場合、投げ直すと
    // 請求が二重になり得るため。
    const response = await fetch('https://' + client.host + '/v2/' + endpoint, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'DeepL-Auth-Key ' + client.key, 'Content-Type': 'application/json' },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
    });
    if (response.ok) {
      const result = await response.json();
      await client.sleep(REQUEST_GAP_MIN_MS
        + (REQUEST_GAP_MAX_MS - REQUEST_GAP_MIN_MS) * client.random());
      return result;
    }
    if (!RETRYABLE_STATUS.has(response.status) || attempt >= MAX_RETRIES) throw deepLError(response);
    const wait = retryDelayMs(response, attempt, client.random);
    // 失敗した応答は課金されない。請求文字数は成功した応答だけから数える。
    console.log('DeepL HTTP ' + response.status + '。' + wait + ' ms 待ってやり直します（'
      + (attempt + 1) + '/' + MAX_RETRIES + '）');
    await client.sleep(wait);
  }
}

function requestBody(text, context) {
  return JSON.stringify({
    text, context, source_lang: 'EN', target_lang: 'JA', tag_handling: 'xml',
    ignore_tags: ['ph'], preserve_formatting: true, show_billed_characters: true,
  });
}

function screenPrefix(key) {
  const parts = key.split('.');
  const depth = parts[0] === 'auto' ? 4 : 3;
  return parts.slice(0, Math.min(depth, parts.length - 1)).join('.');
}

function batchesFor(entries, catalog) {
  const screens = new Map();
  for (const [key, source] of entries) {
    const prefix = screenPrefix(key);
    if (!screens.has(prefix)) screens.set(prefix, []);
    screens.get(prefix).push({ key, source, xml: toXml(source) });
  }

  const catalogEntries = Object.entries(catalog);
  const batches = [];
  for (const [prefix, items] of screens) {
    const nearby = catalogEntries.filter(([key, source]) =>
      prefix && key.startsWith(prefix + '.') && typeof source === 'string' && source.trim());
    const bodyFor = (batch) => {
      const keys = new Set(batch.map(({ key }) => key));
      const neighbors = nearby.filter(([key]) => !keys.has(key)).slice(0, 5);
      const context = [
        'These are software UI strings for Orca, a development tool for AI agents.',
        'Screen section: ' + (prefix || 'general'),
        'Translation keys and their English UI strings:',
        ...batch.map(({ key, source }) => key + ': ' + source.slice(0, 180)),
        'Nearby English UI strings in the same section:',
        ...neighbors.map(([key, source]) => key + ': ' + source.slice(0, 180)),
      ].join('\n');
      return requestBody(batch.map(({ xml }) => xml), context);
    };

    let batch = [];
    for (const item of items) {
      if (batch.length === 50 || Buffer.byteLength(bodyFor([...batch, item])) > 128 * 1024) {
        if (batch.length === 0) throw new Error('DeepL request exceeds 128 KiB: ' + item.key);
        batches.push({ items: batch, body: bodyFor(batch) });
        batch = [];
      }
      batch.push(item);
    }
    if (batch.length > 0) {
      const body = bodyFor(batch);
      if (Buffer.byteLength(body) > 128 * 1024) throw new Error('DeepL request exceeds 128 KiB: ' + batch[0].key);
      batches.push({ items: batch, body });
    }
  }
  return batches;
}

async function retryMaskedTranslation(client, item) {
  const masked = maskPlaceholders(item.source);
  if (masked.replacements.length === 0) return { value: '', billedCharacters: 0 };
  const body = requestBody([toXml(masked.text)],
    'Translate this software UI string. Keep every <ph> marker exactly as it is.');
  const { translations: results } = await request(client, 'translate', body);
  const result = results?.[0];
  if (typeof result?.text !== 'string' || !Number.isSafeInteger(result.billed_characters)
    || result.billed_characters < 0) {
    return { value: '', billedCharacters: 0 };
  }
  return {
    value: restorePlaceholders(fromXml(result.text), masked.replacements),
    billedCharacters: result.billed_characters,
  };
}

export async function translateMissing(entries, catalog, options = {}) {
  const estimateOnly = options.estimateOnly ?? false;
  const batches = batchesFor(entries, catalog);
  const baseEstimate = batches.reduce((sum, batch) =>
    sum + batch.items.reduce((size, { xml }) => size + [...xml].length, 0), 0);
  // 予約するのは「初回 + 形が崩れたときの 1 回だけの作り直し」の 2 回分。
  // 429/5xx のやり直しは課金されないので、ここをレート制限の回数で増やさない。
  const estimate = baseEstimate * 2;
  const translations = new Map();
  const key = entries.length ? readAuthKey() : '';
  if (!key) {
    // 空のまま進むと、未訳のカタログを「成功」として後段へ渡してしまう。鍵が要る場面では止める。
    if (entries.length > 0 && !estimateOnly) {
      throw new Error('DEEPL_AUTH_KEY is not set; cannot translate ' + entries.length + ' entries');
    }
    if (estimateOnly) console.log('DeepL: key unavailable; estimated maximum ' + estimate + ' characters');
    return { translations, billedCharacters: 0 };
  }

  const host = key.endsWith(':fx') ? 'api-free.deepl.com' : 'api.deepl.com';
  const client = {
    host,
    key,
    sleep: options.sleep ?? defaultSleep,
    random: options.random ?? Math.random,
  };
  const usage = await request(client, 'usage');
  const used = usage.api_key_character_count ?? usage.character_count;
  const limit = Math.min(1_000_000, usage.api_key_character_limit ?? usage.character_limit);
  const remaining = Math.min(limit - used, usage.character_limit - usage.character_count);
  if (!Number.isSafeInteger(remaining)) throw new Error('DeepL の使用枠を確認できません');
  console.log('DeepL: estimated maximum ' + estimate + ' characters; remaining ' + remaining + '; requests ' + batches.length);
  // Keep a margin because the usage endpoint can lag behind recent translations.
  if (estimate > 0 && remaining - estimate < limit * 0.05) {
    throw new Error('DeepL の使用枠が上限に近いため翻訳を開始しません');
  }
  if (estimateOnly) return { translations, billedCharacters: 0 };

  let billedCharacters = 0;
  for (const { items, body } of batches) {
    const { translations: results } = await request(client, 'translate', body);
    if (!Array.isArray(results) || results.length !== items.length
      || results.some((result) => typeof result?.text !== 'string'
        || !Number.isSafeInteger(result.billed_characters) || result.billed_characters < 0)) {
      throw new Error('DeepL の翻訳結果または請求文字数が取得できません');
    }
    for (const [index, result] of results.entries()) {
      let value = fromXml(result.text);
      let billed = result.billed_characters;
      if (!preservesFormat(items[index].source, value)) {
        const retry = await retryMaskedTranslation(client, items[index]);
        billed += retry.billedCharacters;
        if (preservesFormat(items[index].source, retry.value)) {
          console.log('DeepL format retry: ' + items[index].key);
          value = retry.value;
        }
      }
      translations.set(items[index].key, value);
      billedCharacters += billed;
    }
  }
  return { translations, billedCharacters };
}
