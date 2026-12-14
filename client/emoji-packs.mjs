import packs from '../static/packs/takt/catalog.json';

// Bundle the small index with the editor so restoring a draft never waits for a fetch.
// The sheets themselves load on demand, from the app's own static assets.
const byToken = new Map();
const groups = packs.map(({id, ru, en, items}) => {
  const tokens = items.map(([name, label, english, keywords, fallback]) => {
    const token = `:takt_${id}_${name}:`;
    byToken.set(token, {
      token, ru: `${ru} · ${label}`, en: `${en} · ${english}`, keywords, fallback,
      url: `/static/packs/takt/${id}-v1.svg#${name}`,
    });
    return token;
  });
  return {id, ru, en, items: tokens, cover: byToken.get(tokens[0])};
});

export const emojiPacks = {byToken, groups};
