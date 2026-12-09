const AUTOMATIC_FEEDS = [
  { key: 'news', title: 'Новости', avatar: '📰', accent: 'blue', source_name: 'Коммерсантъ',
    source_url: 'https://www.kommersant.ru/', fetch_url: 'https://www.kommersant.ru/rss/news.xml' },
  { key: 'memes', title: 'Мемы', avatar: '😂', accent: 'coral', source_name: 'Пикабу',
    source_url: 'https://pikabu.ru/tag/Мемы', fetch_url: 'https://pikabu.ru/tag/%D0%9C%D0%B5%D0%BC%D1%8B' },
];
const automaticFeed = (key) => AUTOMATIC_FEEDS.find((feed) => feed.key === key) || null;

const feedText = (value) => String(value || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>|<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, '')
  .replace(/<br\s*\/?\s*>|<\/p\s*>/gi, '\n').replace(/<[^>]*>/g, '')
  .replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (whole, entity) => {
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    if (entity[0] !== '#') return named[entity.toLowerCase()] || whole;
    const point = parseInt(entity.slice(entity[1]?.toLowerCase() === 'x' ? 2 : 1), entity[1]?.toLowerCase() === 'x' ? 16 : 10);
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : '';
  }).replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n/g, '\n\n').trim();
const feedXmlTag = (xml, tag) => xml.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}\\s*>`, 'i'))?.[1] || '';
const feedSourceUrl = (value, feed) => {
  try {
    const url = new URL(feedText(value));
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    if (feed.key === 'news' ? !/^(?:www\.)?kommersant\.ru$/.test(url.hostname)
      : url.hostname !== 'pikabu.ru' || !/^\/story\/[^/]+_\d+\/?$/.test(url.pathname)) return null;
    url.hash = ''; url.search = '';
    return url.href;
  } catch { return null; }
};
const safeFeedImageUrl = (value) => {
  try {
    const url = new URL(String(value || '').replaceAll('&amp;', '&'));
    return url.protocol === 'https:' && !url.username && !url.password && !url.port
      && /^cs\d+\.pikabu\.ru$/.test(url.hostname) && url.pathname.startsWith('/s/') ? url.href : null;
  } catch { return null; }
};

function newestUniqueItems(items, limit) {
  items.sort((a, b) => b.published_at.localeCompare(a.published_at));
  const seen = new Set();
  const results = [];
  for (const item of items) {
    if (seen.has(item.source_url)) continue;
    seen.add(item.source_url);
    results.push(item);
    if (results.length === limit) break;
  }
  return results;
}

function parseFeedRss(xml, key, nowMilliseconds = Date.now()) {
  const feed = automaticFeed(key);
  if (!feed || !/<rss\b/i.test(xml) || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('invalid feed');
  const items = [];
  for (const match of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item\s*>/gi)) {
    const item = match[1], title = feedText(feedXmlTag(item, 'title')).slice(0, 240);
    const sourceUrl = feedSourceUrl(feedXmlTag(item, 'link'), feed);
    if (!title || !sourceUrl) continue;
    const rawDescription = feedXmlTag(item, 'description');
    const published = Date.parse(feedText(feedXmlTag(item, 'pubDate')));
    if (Number.isFinite(published) && (published < nowMilliseconds - 7 * 86400000 || published > nowMilliseconds + 3600000)) continue;
    const images = [...rawDescription.matchAll(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)]
      .map((image) => safeFeedImageUrl(image[1])).filter(Boolean);
    // Photo albums and unrelated screenshots must never be treated as memes just because they have an image.
    if (key === 'memes' && images.length !== 1) continue;
    const excerpt = feedText(rawDescription).slice(0, key === 'news' ? 700 : 300);
    items.push({ title, source_url: sourceUrl, image_url: images[0] || null,
      body: `${title}${excerpt && excerpt !== title ? `\n\n${excerpt}` : ''}\n\nИсточник: ${feed.source_name}\n${sourceUrl}`,
      published_at: new Date(Number.isFinite(published) ? published : nowMilliseconds).toISOString() });
  }
  return newestUniqueItems(items, key === 'news' ? 8 : 24);
}

const feedHtmlAttribute = (attributes, name) => attributes.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*["']([^"']*)["']`, 'i'))?.[1] || '';

function firstMatchingTag(matches, predicate) {
  for (const match of matches) {
    if (predicate(match)) return match;
  }
  return undefined;
}

function parseMemeTagPage(html, nowMilliseconds = Date.now()) {
  const feed = automaticFeed('memes'), items = [];
  for (const article of html.matchAll(/<article\b([^>]*)>([\s\S]*?)<\/article\s*>/gi)) {
    const classes = feedHtmlAttribute(article[1], 'class').split(/\s+/);
    const storyId = feedHtmlAttribute(article[1], 'data-story-id');
    if (!classes.includes('story') || !/^\d+$/.test(storyId)) continue;
    const body = article[2];
    const link = firstMatchingTag(body.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi),
      (anchor) => feedHtmlAttribute(anchor[1], 'class').split(/\s+/).includes('story__title-link'));
    const sourceUrl = feedSourceUrl(feedHtmlAttribute(link?.[1] || '', 'href'), feed);
    if (!sourceUrl || sourceUrl.match(/_(\d+)\/?$/)?.[1] !== storyId) continue;
    const title = feedText(link[2]).slice(0, 240);
    const time = firstMatchingTag(body.matchAll(/<time\b([^>]*)>/gi),
      (entry) => feedHtmlAttribute(entry[1], 'datetime'));
    const published = Date.parse(feedHtmlAttribute(time?.[1] || '', 'datetime'));
    if (!title || !Number.isFinite(published) || published < nowMilliseconds - 7 * 86400000
      || published > nowMilliseconds + 3600000) continue;
    const image = [...body.matchAll(/<img\b([^>]*)>/gi)].filter((entry) =>
      feedHtmlAttribute(entry[1], 'class').split(/\s+/).includes('story-image__image'))
      .map((entry) => ['data-large-image', 'src', 'data-src']
        .map((attribute) => safeFeedImageUrl(feedHtmlAttribute(entry[1], attribute))).find(Boolean))
      .find(Boolean);
    if (!image) continue;
    items.push({ title, source_url: sourceUrl, image_url: image,
      body: `${title}\n\nИсточник: ${feed.source_name}\n${sourceUrl}`,
      published_at: new Date(published).toISOString() });
  }
  return newestUniqueItems(items, 24);
}

function isSafeMemeStory(html, sourceUrl) {
  const expectedId = sourceUrl.match(/_(\d+)\/?$/)?.[1];
  const article = firstMatchingTag(html.matchAll(/<article\b([^>]*)>([\s\S]*?)<\/article\s*>/gi),
    (match) => match[1].match(/\bdata-story-id\s*=\s*["'](\d+)["']/i)?.[1] === expectedId);
  if (!article) return false;
  const tagBlock = article[2].match(/<[^>]+\bclass\s*=\s*["'][^"']*\bstory__tags\b[^"']*["'][^>]*>([\s\S]*?)<\/div\s*>/i)?.[1] || '';
  const tags = [...tagBlock.matchAll(/<a\b[^>]*\bdata-tag\s*=\s*["']([^"']+)["'][^>]*>/gi)].map((tag) => feedText(tag[1]).toLowerCase());
  if (!tags.some((tag) => tag === 'мем' || tag === 'мемы')) return false;
  const configuration = firstMatchingTag(html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi),
    (match) => /\bdata-entry\s*=\s*["']initParams["']/i.test(match[1]));
  try {
    const config = JSON.parse(configuration?.[2] || 'null');
    return config?.pageName === 'story' && String(config?.pageRecordID) === expectedId
      && config?.isNsfwStory === false && config?.isDeleted === false
      && config?.isNsfwRestrictedCountry !== true;
  } catch { return false; }
}

async function boundedFeedFetch(url, maximumBytes, headers = {}) {
  const response = await fetch(url, { headers: { 'user-agent': 'Takt-Feeds/1', ...headers },
    redirect: 'error', signal: AbortSignal.timeout(8000) });
  if (response.status === 304) return { response, bytes: new Uint8Array() };
  if (!response.ok || Number(response.headers.get('content-length') || 0) > maximumBytes) throw new Error('source unavailable');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('empty source');
  const chunks = []; let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximumBytes) throw new Error('source too large');
      chunks.push(value);
    }
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  const bytes = new Uint8Array(size); let offset = 0;
  chunks.forEach((chunk) => { bytes.set(chunk, offset); offset += chunk.length; });
  return { response, bytes };
}

const decodeFeedDocument = (bytes, headers, fallback = 'utf-8') => {
  const declaration = new TextDecoder().decode(bytes.slice(0, 300)).match(/encoding\s*=\s*["']([^"']+)/i)?.[1];
  const charset = declaration || headers.get('content-type')?.match(/charset\s*=\s*([^;\s]+)/i)?.[1] || fallback;
  return new TextDecoder(/^(?:windows-1251|cp1251)$/i.test(charset) ? 'windows-1251' : 'utf-8').decode(bytes);
};

const feedImageType = (bytes) => {
  if (bytes.length < 24) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if ([137,80,78,71,13,10,26,10].every((byte, index) => bytes[index] === byte)) return 'image/png';
  const prefix = new TextDecoder('ascii').decode(bytes.slice(0, 12));
  if (/^GIF8[79]a/.test(prefix)) return 'image/gif';
  return prefix.startsWith('RIFF') && prefix.endsWith('WEBP') ? 'image/webp' : null;
};

export { AUTOMATIC_FEEDS, automaticFeed, parseFeedRss, parseMemeTagPage, isSafeMemeStory, safeFeedImageUrl, boundedFeedFetch, decodeFeedDocument, feedImageType };
