// Neutralise GitHub-flavoured Markdown in text that came from upstream English copy, DeepL,
// Gemini, or a checker. The result still displays the same characters, but it cannot become a
// link, an image, an @mention, an issue reference (`Closes #1`, `GH-1`), a table separator, or
// emphasis. HTML entities are used instead of backslash escapes so the escaping also holds
// inside table cells and inline code-free contexts. A zero-width space breaks #1 / GH-1 / URLs
// without changing how the text looks (GitHub decodes &#35; before autolinking).
export function escapeMarkdown(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('#', '&#35;')
    .replaceAll('|', '&#124;')
    .replaceAll('`', '&#96;')
    .replaceAll('[', '&#91;')
    .replaceAll(']', '&#93;')
    .replaceAll('(', '&#40;')
    .replaceAll(')', '&#41;')
    .replaceAll('*', '&#42;')
    .replaceAll('_', '&#95;')
    .replaceAll('~', '&#126;')
    .replaceAll('\\', '&#92;')
    .replaceAll('@', '@&#8203;')
    // GitHub autolinks issue references and bare URLs even through entities such as &#35;.
    // Keep the visible text readable by separating the recognisable pieces with U+200B.
    .replace(/&#35;(\d+)/g, '&#35;&#8203;$1')
    .replace(/\b(GH)-(\d+)/gi, '$1-&#8203;$2')
    .replaceAll('://', ':/&#8203;/')
    .replace(/\bwww\./gi, 'www&#8203;.');
}
