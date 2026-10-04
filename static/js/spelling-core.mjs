// Compact, precompiled dictionary. The device never expands Hunspell affixes.
export const SPELLING_TEXT_LIMIT = 12000;
export function spellingDictionaryUrl(workerHref, language) {
  if (!['ru', 'en'].includes(language)) throw new Error('Unsupported dictionary');
  const url = new URL(workerHref);
  // Flask/native keep JS in static/js; the hosted build flattens it into assets.
  url.pathname = url.pathname.replace(/(?:js\/)?spelling-worker\.js$/, `data/spelling/${language}.bin`);
  return url;
}
export function readSpellingDictionary(buffer) {
  const view = new DataView(buffer);
  if (buffer.byteLength < 24 || view.getUint32(0, true) !== 0x50534b54 || view.getUint32(4, true) !== 1) throw new Error('Invalid spelling dictionary');
  const nodes = view.getUint32(8, true), edges = view.getUint32(12, true), root = view.getUint32(16, true);
  const edgeBase = 20 + (nodes + 1) * 4;
  if (!nodes || root >= nodes || buffer.byteLength !== edgeBase + edges * 6) throw new Error('Invalid dictionary bounds');
  return (word) => {
    let node = root;
    for (let i = 0; i < word.length; i++) {
      const code = word.charCodeAt(i);
      let start = view.getUint32(20 + node * 4, true) >>> 1;
      let end = (view.getUint32(24 + node * 4, true) >>> 1) - 1;
      let next = -1;
      while (start <= end) {
        const mid = (start + end) >>> 1;
        const found = view.getUint16(edgeBase + mid * 6, true);
        if (found === code) { next = view.getUint32(edgeBase + mid * 6 + 2, true); break; }
        if (found < code) start = mid + 1; else end = mid - 1;
      }
      if (next < 0 || next >= nodes) return false;
      node = next;
    }
    return Boolean(view.getUint32(20 + node * 4, true) & 1);
  };
}

const known = new Set(['такт', 'aestryon', 'takt', 'gif', 'gifs', 'pinterest', 'discord', 'telegram', 'android', 'windows', 'macos']);
const proseExclusions = text => [...text.matchAll(/https?:\/\/[^\s]+|www\.[^\s]+|[\p{L}\p{N}_.+-]+@[\p{L}\p{N}_.-]+|[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)+(?:\/[^\s]*)?|[@#][\p{L}\p{N}_-]+|```[\s\S]*?(?:```|$)|`[^`\n]*(?:`|$)/gu)].map(m => [m.index, m.index + m[0].length]);
export function spellingWords(value) {
  const text = String(value || '').slice(0, SPELLING_TEXT_LIMIT);
  // URLs, addresses, handles and code are not prose. Keep UTF-16 offsets so they
  // agree with textarea selections, including emoji before a misspelled word.
  const excluded = proseExclusions(text);
  const result = [];
  let excludedIndex = 0;
  for (const match of text.matchAll(/[\p{L}\p{M}]+(?:['’\-\u2010\u2011][\p{L}\p{M}]+)*/gu)) {
    const start = match.index, end = start + match[0].length;
    while (excludedIndex < excluded.length && excluded[excludedIndex][1] <= start) excludedIndex++;
    if (excludedIndex < excluded.length && excluded[excludedIndex][0] < end) continue;
    const word = match[0].normalize('NFC').toLowerCase().replaceAll('’', "'").replace(/[\u2010\u2011]/g, '-');
    if (word.length < 2 || word.length > 64 || known.has(word) || /[\p{N}_]/u.test(text[start - 1] || '') || /[\p{N}_]/u.test(text[end] || '')) continue;
    const language = /^[а-яё-]+$/u.test(word) ? 'ru' : /^[a-z'-]+$/.test(word) ? 'en' : '';
    if (language) result.push({ start, end, word, language });
  }
  return result;
}

export function spellingRanges(text, dictionaries) {
  return spellingWords(text).filter(item => dictionaries[item.language] && !dictionaries[item.language](item.word)).map(({start, end}) => ({start, end}));
}

// Deliberately small local hints, not a general grammar checker. Mark the
// existing space where a comma may belong; never insert text or send it out.
export function punctuationRanges(value) {
  const text = String(value || '').slice(0, SPELLING_TEXT_LIMIT), excluded = proseExclusions(text), result = [];
  const add = (match, phrase, leading) => {
    const contextStart = match.index + leading.length;
    const start = contextStart + phrase.length, end = start + 1;
    const contextEnd = match.index + match[0].length;
    if (excluded.some(([a,b]) => a < contextEnd && b > contextStart)) return;
    result.push({start,end,kind:'punctuation',contextStart,contextEnd});
  };
  for (const match of text.matchAll(/(^|[.!?\n][ \t]*)(во-первых|во-вторых|в-третьих|на мой взгляд|по моему мнению)([ \t]+)([\p{L}\p{M}]+)/gimu)) {
    add(match, match[2], match[1]);
  }
  for (const match of text.matchAll(/(^|[^\p{L}\p{M}\p{N}_@#])((?:я|ты|мы|вы|он|она|они)[ \t]+(?:думаю|думаешь|думает|думаем|думаете|думают|знаю|знаешь|знает|знаем|знаете|знают|надеюсь|надеемся|сказал|сказала|сказали|считаю|считаем))([ \t]+)(?:что|чтобы)[ \t]+([\p{L}\p{M}]+)/giu)) {
    if (['угодно','попало'].includes(match[4].toLowerCase())) continue;
    add(match, match[2], match[1]);
  }
  return result.sort((a,b) => a.start - b.start).filter((mark,index,all) => !index || all[index-1].end <= mark.start);
}
