import { spellingWords, spellingRanges, punctuationRanges, readSpellingDictionary, spellingDictionaryUrl, SPELLING_TEXT_LIMIT } from './spelling-core.mjs';

const dictionaries = {}, loads = {};
let pending = null, running = false;
async function load(language) {
  if (dictionaries[language]) return;
  if (!loads[language]) loads[language] = (async () => {
    const url = spellingDictionaryUrl(self.location.href, language);
    const response = await fetch(url);
    if (!response.ok) throw new Error('Dictionary unavailable');
    dictionaries[language] = readSpellingDictionary(await response.arrayBuffer());
  })().catch(error => { delete loads[language]; throw error; });
  await loads[language];
}
self.onmessage = async ({data}) => {
  if (!Number.isSafeInteger(data?.id) || typeof data.text !== 'string') return;
  pending = {id: data.id, text: data.text.slice(0, SPELLING_TEXT_LIMIT)};
  if (running) return;
  running = true;
  try {
    while (pending) {
      const current = pending; pending = null;
      try {
        await Promise.all([...new Set(spellingWords(current.text).map(item => item.language))].map(load));
        // A newer draft supersedes any work queued during dictionary loading.
        if (pending) continue;
        self.postMessage({id: current.id, ranges: [...spellingRanges(current.text, dictionaries), ...punctuationRanges(current.text)].sort((a,b) => a.start - b.start)});
      } catch { self.postMessage({id: current.id, unavailable: true, ranges: []}); }
    }
  } finally { running = false; }
};
