const page = __PAGE_JSON__;
const visibleMessageText = __FORMATTED_MESSAGE_PLAIN__;
const replyQuoteMatches = (source, quote) => source.includes(quote) || Boolean(visibleMessageText(quote) && visibleMessageText(source).includes(visibleMessageText(quote)));
const pageHeaders = __HEADERS_JSON__;
const stylesheet = __STYLESHEET_JSON__;
const clientScript = __CLIENT_SCRIPT_JSON__;
const spellingAssets = __SPELLING_ASSETS_JSON__;
const hotsAssets = __HOTS_ASSETS_JSON__;
const hotsCatalog = __HOTS_CATALOG_JSON__;
const unicodeEmojis = new Set(__UNICODE_EMOJIS_JSON__);
const bootScript = __BOOT_SCRIPT_JSON__;
const serviceWorker = __SERVICE_WORKER_JSON__;
const favicon = __FAVICON_JSON__;
const manifest = __MANIFEST_JSON__;
const appIcon180 = __APP_ICON_180_JSON__;
const appIcon192 = __APP_ICON_192_JSON__;
const appIcon512 = __APP_ICON_512_JSON__;
const appIconDeep192 = __APP_ICON_DEEP_192_JSON__;
const appIconAiry192 = __APP_ICON_AIRY_192_JSON__;
const cosmosSky = __COSMOS_SKY_JSON__;
const cosmosDetails = __COSMOS_DETAILS_JSON__;
const cosmosMobile = __COSMOS_MOBILE_JSON__;
const socialPreview = __SOCIAL_PREVIEW_JSON__;
const gaiaStars = __GAIA_STARS_JSON__;
const onestCyrillicExt = __ONEST_CYRILLIC_EXT_FONT_JSON__;
const onestCyrillic = __ONEST_CYRILLIC_FONT_JSON__;
const onestLatin = __ONEST_LATIN_FONT_JSON__;

const concealMessageSpoilers = value => String(value || '').replace(/```[\s\S]*?```|`[^`]*`|\\[\s\S]|https?:\/\/[^\s<>]+|\|\|[\s\S]+?\|\|/g,
  match => match.startsWith('||') ? 'Скрытый текст' : match);
const messagePreviewSlice = (value, limit=240) => {
  const body = String(value || '');
  return (body.length > limit ? concealMessageSpoilers(body) : body).slice(0, limit);
};

const ERROR_CODE_BY_STATUS = new Map([
  [400, 'BAD_REQUEST'], [401, 'AUTH_REQUIRED'], [403, 'FORBIDDEN'], [404, 'NOT_FOUND'],
  [405, 'METHOD_NOT_ALLOWED'], [409, 'CONFLICT'], [413, 'PAYLOAD_TOO_LARGE'], [415, 'UNSUPPORTED_MEDIA_TYPE'],
  [429, 'RATE_LIMITED'], [500, 'INTERNAL_ERROR'], [502, 'UPSTREAM_ERROR'],
  [503, 'SERVICE_UNAVAILABLE'], [504, 'UPSTREAM_TIMEOUT'],
]);
const json = (data, status = 200, extraHeaders = {}) => {
  const payload = status >= 400 && data?.error && !data.code
    ? { ...data, code: ERROR_CODE_BY_STATUS.get(status) || 'REQUEST_FAILED' }
    : data;
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extraHeaders }
  });
};

const png = (base64) => new Response(Uint8Array.from(atob(base64), (character) => character.charCodeAt(0)), {
  headers: {
    'content-type': 'image/png',
    'cache-control': 'public, max-age=86400',
    'x-content-type-options': 'nosniff',
  }
});

const jpeg = (base64) => new Response(Uint8Array.from(atob(base64), (character) => character.charCodeAt(0)), {
  headers: {
    'content-type': 'image/jpeg',
    'cache-control': 'public, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
  }
});

const woff2 = (base64) => new Response(Uint8Array.from(atob(base64), (character) => character.charCodeAt(0)), {
  headers: {
    'content-type': 'font/woff2',
    'cache-control': 'public, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
  }
});

const youtubeEmbedDocument = (url, videoId) => {
  if (!/^[A-Za-z0-9_-]{6,15}$/.test(videoId)) return new Response('', { status: 404 });
  const rawStart = url.searchParams.get('start') || '';
  const start = /^\d+$/.test(rawStart) && Number(rawStart) > 0 && Number(rawStart) <= 2147483647
    ? String(Number(rawStart)) : '';
  const player = new URL(`https://www.youtube.com/embed/${videoId}`);
  for (const [key, value] of Object.entries({
    playsinline: '1', autoplay: '1', controls: '1', fs: '1',
    origin: url.origin, widget_referrer: 'https://chat.meguneri.takt',
  })) player.searchParams.set(key, value);
  if (start) player.searchParams.set('start', start);
  const html = '<!doctype html><html><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">'
    + '<meta name="referrer" content="strict-origin-when-cross-origin">'
    + '<style>html,body,iframe{width:100%;height:100%;margin:0;border:0;background:#000;overflow:hidden}iframe{display:block}</style>'
    + `</head><body><iframe title="YouTube video player" src="${player.href}" referrerpolicy="strict-origin-when-cross-origin" `
    + 'allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowfullscreen></iframe></body></html>';
  return new Response(html, { headers: {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'public, max-age=3600',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-src https://www.youtube.com; frame-ancestors http://tauri.localhost https://tauri.localhost tauri:; base-uri 'none'; form-action 'none'",
    'permissions-policy': 'autoplay=(self "https://www.youtube.com"), fullscreen=(self "https://www.youtube.com")',
    'x-content-type-options': 'nosniff',
  } });
};

const avatarFor = (name) => name.trim().split(/\s+/).slice(0, 2).map((word) => word[0]?.toUpperCase()).join('') || 'Т';
const normalizeUsername = (value) => String(value || '').trim().toLowerCase().replace(/^@/, '');
const validUsername = (value) => /^[\p{L}\p{N}_]{3,32}$/u.test(value);
const NEXT_SESSION_REMINDER_PREFIX = 'next-session:';
const RELEASE_VERSION = '__RELEASE_VERSION__';
const ALERT_THROTTLE_MS = 5 * 60 * 1000;
const lastServerAlertAt = new Map();
const CALL_EVENT_PREFIX = '__TAKT_CALL__:';
const BLOCK_EVENT_PREFIX = '__TAKT_BLOCK__:';
const TEST_COMPANION_PLATFORM_ID = 'takt:test-companion';
const TEST_COMPANION_USERNAME = 'takt_test_companion';
const TEST_COMPANION_NAME = 'Мира · тест';
const TEST_COMPANION_GREETING = 'Привет! Я Мира, тестовый собеседник Такта. Напиши мне — я прочитаю сообщение и сразу отвечу.';
const ALLOWED_REACTIONS = new Set(['👍', '❤️', '😂', '😮', '😢', '🙏']);
const APPEARANCE_THEMES = new Set(['dark', 'graphite', 'cosmos', 'kda-firestar', 'light']);
const MESSAGE_COLORS = new Set(['auto', 'blue', 'violet', 'teal', 'green', 'coral', 'graphite', 'rose', 'amber', 'cyan', 'indigo', 'mint', 'raspberry', 'plum']);
const PROVIDER_MEDIA_PREFIX = '__TAKT_GIPHY__:1:';
const PROVIDER_MEDIA_V2_PREFIX = '__TAKT_GIPHY__:2:';
const STICKER_PREFIX = '__TAKT_STICKER__:1:';
const heroStickers = new Map(hotsCatalog.heroes.map(hero => [`hots-${hero.id}`, hero]));
const heroStickerSql = `m.body IN (${[...heroStickers.keys()].map(id => `'${STICKER_PREFIX}${id}'`).join(',')})`;
const heroStickerMedia = (providerId) => {
  const hero = heroStickers.get(providerId);
  if (!hero) return null;
  const url = `/api/packs/hots/${hero.stickerPack || 'stickers-v1.svg'}#${hero.id}`;
  return {provider: 'takt', provider_id: providerId, kind: 'sticker', url, preview_url: url,
    title: `${hero.ru} · ${hero.emotion}`, width: 512, height: 512};
};
const MLS_CIPHER_SUITE = 'MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519';
const AUTOMATIC_FEEDS = [
  { key: 'news', title: 'Новости', avatar: '📰', accent: 'blue', source_name: 'Коммерсантъ',
    source_url: 'https://www.kommersant.ru/', fetch_url: 'https://www.kommersant.ru/rss/news.xml' },
  { key: 'memes', title: 'Мемы', avatar: '😂', accent: 'coral', source_name: 'Пикабу',
    source_url: 'https://pikabu.ru/tag/Мемы', fetch_url: 'https://pikabu.ru/tag/%D0%9C%D0%B5%D0%BC%D1%8B' },
];
const automaticFeed = (key) => AUTOMATIC_FEEDS.find((feed) => feed.key === key) || null;
const supportsFeeds = (request) => String(request.headers.get('x-takt-features') || '')
  .split(',').some((feature) => feature.trim().toLowerCase() === 'feeds-v1');
const FEED_POLL_SECONDS = 900;

// Feeds use ordinary groups and attachments, preserving the existing history, search and viewer.
async function ensureFeedChats(db) {
  const existing = await db.prepare('SELECT feed_key FROM chats WHERE feed_key IS NOT NULL').all();
  if (AUTOMATIC_FEEDS.every((feed) => existing.results.some((chat) => chat.feed_key === feed.key))) return;
  const now = new Date().toISOString();
  for (const feed of AUTOMATIC_FEEDS) {
    const platformId = `takt:feed:${feed.key}`;
    await db.prepare(`INSERT OR IGNORE INTO users
      (username, display_name, avatar, platform_user_id, bio, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`).bind(`takt_feed_${feed.key}`, feed.source_name, feed.avatar,
      platformId, 'Автоматическая лента', now).run();
    let bot = await db.prepare('SELECT id FROM users WHERE platform_user_id = ?').bind(platformId).first();
    if (!bot) {
      await db.prepare(`INSERT OR IGNORE INTO users
        (username, display_name, avatar, platform_user_id, bio, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`).bind(`takt_feed_${feed.key}_${crypto.randomUUID().slice(0, 6)}`,
          feed.source_name, feed.avatar, platformId, 'Автоматическая лента', now).run();
      bot = await db.prepare('SELECT id FROM users WHERE platform_user_id = ?').bind(platformId).first();
    }
    if (!bot) throw new Error('feed publisher unavailable');
    await db.prepare(`INSERT OR IGNORE INTO chats (title, kind, avatar, accent, muted, feed_key, created_at)
      VALUES (?, 'group', ?, ?, 1, ?, ?)`).bind(feed.title, feed.avatar, feed.accent, feed.key, now).run();
    const chat = await db.prepare('SELECT id FROM chats WHERE feed_key = ?').bind(feed.key).first();
    await db.batch([
      db.prepare(`INSERT OR IGNORE INTO chat_members (chat_id, user_id, role, joined_at)
        VALUES (?, ?, 'admin', ?)`).bind(chat.id, bot.id, now),
      db.prepare('INSERT OR IGNORE INTO feed_poll_state(feed_key) VALUES (?)').bind(feed.key),
    ]);
  }
}

async function feedCatalog(db, userId) {
  const rows = await db.prepare(`SELECT c.id, c.feed_key, cm.trashed_at, cm.removed_at, cm.user_id
    FROM chats c LEFT JOIN chat_members cm ON cm.chat_id = c.id AND cm.user_id = ?
    WHERE c.feed_key IS NOT NULL`).bind(userId).all();
  return AUTOMATIC_FEEDS.map(({ fetch_url, ...feed }) => {
    const row = rows.results.find((item) => item.feed_key === feed.key);
    return { ...feed, chat_id: row?.id || null,
      subscribed: Boolean(row?.user_id && !row.trashed_at && !row.removed_at) };
  });
}

async function subscribeFeed(db, key, user) {
  if (!automaticFeed(key)) return json({ error: 'Лента не найдена' }, 404);
  await ensureFeedChats(db);
  const chat = await db.prepare('SELECT * FROM chats WHERE feed_key = ?').bind(key).first();
  const now = new Date().toISOString();
  await db.batch([
    db.prepare(`INSERT INTO chat_members (chat_id, user_id, role, joined_at, trashed_at, removed_at)
      VALUES (?, ?, 'member', ?, NULL, NULL)
      ON CONFLICT(chat_id, user_id) DO UPDATE SET trashed_at = NULL, removed_at = NULL`)
      .bind(chat.id, user.id, now),
    db.prepare(`INSERT OR IGNORE INTO chat_notification_settings(user_id, chat_id, mode, updated_at)
      VALUES (?, ?, 'muted', ?)`).bind(user.id, chat.id, now),
    db.prepare(`INSERT OR IGNORE INTO chat_read_state(user_id,chat_id,last_read_message_id,updated_at)
      VALUES (?, ?, (SELECT COALESCE(MAX(id),0) FROM messages WHERE chat_id = ?), ?)`)
      .bind(user.id, chat.id, chat.id, now),
  ]);
  await emitChatEvent(db, chat.id, 'chat', { action: 'feed-subscribed' }, null);
  return json({ chat: await chatForUser(db, chat, user.id) });
}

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
  return items.sort((a, b) => b.published_at.localeCompare(a.published_at))
    .filter((item, index, all) => all.findIndex((other) => other.source_url === item.source_url) === index)
    .slice(0, key === 'news' ? 8 : 24);
}

const feedHtmlAttribute = (attributes, name) => attributes.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*["']([^"']*)["']`, 'i'))?.[1] || '';

function parseMemeTagPage(html, nowMilliseconds = Date.now()) {
  const feed = automaticFeed('memes'), items = [];
  for (const article of html.matchAll(/<article\b([^>]*)>([\s\S]*?)<\/article\s*>/gi)) {
    const classes = feedHtmlAttribute(article[1], 'class').split(/\s+/);
    const storyId = feedHtmlAttribute(article[1], 'data-story-id');
    if (!classes.includes('story') || !/^\d+$/.test(storyId)) continue;
    const body = article[2];
    const link = [...body.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)]
      .find((anchor) => feedHtmlAttribute(anchor[1], 'class').split(/\s+/).includes('story__title-link'));
    const sourceUrl = feedSourceUrl(feedHtmlAttribute(link?.[1] || '', 'href'), feed);
    if (!sourceUrl || sourceUrl.match(/_(\d+)\/?$/)?.[1] !== storyId) continue;
    const title = feedText(link[2]).slice(0, 240);
    const time = [...body.matchAll(/<time\b([^>]*)>/gi)]
      .find((entry) => feedHtmlAttribute(entry[1], 'datetime'));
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
  return items.sort((a, b) => b.published_at.localeCompare(a.published_at))
    .filter((item, index, all) => all.findIndex((other) => other.source_url === item.source_url) === index)
    .slice(0, 24);
}

function isSafeMemeStory(html, sourceUrl) {
  const expectedId = sourceUrl.match(/_(\d+)\/?$/)?.[1];
  const article = [...html.matchAll(/<article\b([^>]*)>([\s\S]*?)<\/article\s*>/gi)]
    .find((match) => match[1].match(/\bdata-story-id\s*=\s*["'](\d+)["']/i)?.[1] === expectedId);
  if (!article) return false;
  const tagBlock = article[2].match(/<[^>]+\bclass\s*=\s*["'][^"']*\bstory__tags\b[^"']*["'][^>]*>([\s\S]*?)<\/div\s*>/i)?.[1] || '';
  const tags = [...tagBlock.matchAll(/<a\b[^>]*\bdata-tag\s*=\s*["']([^"']+)["'][^>]*>/gi)].map((tag) => feedText(tag[1]).toLowerCase());
  if (!tags.some((tag) => tag === 'мем' || tag === 'мемы')) return false;
  const configuration = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)]
    .find((match) => /\bdata-entry\s*=\s*["']initParams["']/i.test(match[1]));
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

function sniffRasterAttachmentType(bytes) {
  const common = feedImageType(bytes);
  if (common) return common;
  const tag = (offset, length) => String.fromCharCode(...bytes.subarray(offset, offset + length));
  if (bytes.length < 12) return null;
  if (tag(0, 2) === 'BM') return 'image/bmp';
  if (['II*\0', 'MM\0*', 'II+\0', 'MM\0+'].includes(tag(0, 4))) return 'image/tiff';
  if (tag(0, 4) === '\0\0\x01\0' || tag(0, 4) === '\0\0\x02\0') return 'image/vnd.microsoft.icon';
  if (tag(0, 4) === 'qoif') return 'image/qoi';
  if (tag(0, 4) === 'DDS ') return 'image/vnd-ms.dds';
  if (tag(0, 4) === '8BPS') return 'image/vnd.adobe.photoshop';
  if ((bytes[0] === 0xff && bytes[1] === 0x4f && bytes[2] === 0xff && bytes[3] === 0x51)
      || tag(0, 12) === '\0\0\0\x0cjP  \r\n\x87\n') return 'image/jp2';
  if (/^P[1-6]\s/.test(tag(0, 3))) return 'image/x-portable-pixmap';
  if (tag(4, 4) === 'ftyp' && bytes.length >= 16) {
    const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
    if (size < 16 || size % 4) return null;
    const brands = [tag(8, 4)];
    for (let offset = 16; offset + 4 <= Math.min(size, bytes.length); offset += 4) brands.push(tag(offset, 4));
    if (brands.some(brand => ['avif', 'avis'].includes(brand))) return 'image/avif';
    if (brands.some(brand => ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs'].includes(brand))) return 'image/heic';
  }
  return null;
}

async function storeFeedImage(env, chatId, botId, item, itemKey) {
  if (!env.FILES || !safeFeedImageUrl(item.image_url)) throw new Error('meme image unavailable');
  const storageKey = `feeds/memes/${itemKey}`;
  const existing = await env.DB.prepare('SELECT id FROM attachments WHERE storage_key = ?').bind(storageKey).first();
  if (existing) return existing.id;
  const { bytes } = await boundedFeedFetch(item.image_url, 5 * 1024 * 1024);
  const contentType = feedImageType(bytes);
  if (!contentType) throw new Error('invalid meme image');
  const now = new Date().toISOString();
  await env.DB.prepare(`INSERT OR IGNORE INTO attachment_storage_reservations(storage_key,user_id,size,created_at)
    VALUES (?, ?, ?, ?)`).bind(storageKey, botId, bytes.length, now).run();
  await env.FILES.put(storageKey, bytes, { httpMetadata: { contentType } });
  await env.DB.prepare(`INSERT OR IGNORE INTO attachments
    (chat_id,uploader_id,storage_key,original_name,content_type,size,kind,client_id,created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'file', ?, ?)`).bind(chatId, botId, storageKey, `${item.title.slice(0, 180)}.${contentType.split('/')[1]}`,
      contentType, bytes.length, `feed-image:${itemKey}`, now).run();
  return (await env.DB.prepare('SELECT id FROM attachments WHERE storage_key = ?').bind(storageKey).first()).id;
}

async function refreshAutomaticFeed(env, key) {
  const feed = automaticFeed(key), db = env.DB;
  if (!feed || !db) return false;
  const nowSeconds = Math.floor(Date.now() / 1000), token = crypto.randomUUID();
  const lease = await db.prepare(`UPDATE feed_poll_state SET lease_until = ?, lease_token = ?
    WHERE feed_key = ? AND next_poll_at <= ? AND lease_until <= ? RETURNING *`)
    .bind(nowSeconds + 120, token, key, nowSeconds, nowSeconds).first();
  if (!lease) return false;
  try {
    const chat = await db.prepare('SELECT id FROM chats WHERE feed_key = ?').bind(key).first();
    const bot = await db.prepare('SELECT id FROM users WHERE platform_user_id = ?').bind(`takt:feed:${key}`).first();
    const headers = {};
    if (lease.etag) headers['if-none-match'] = lease.etag;
    if (lease.last_modified) headers['if-modified-since'] = lease.last_modified;
    const { response, bytes } = await boundedFeedFetch(feed.fetch_url, 2 * 1024 * 1024, headers);
    if (response.status !== 304) {
      const document = decodeFeedDocument(bytes, response.headers);
      const items = key === 'memes' ? parseMemeTagPage(document) : parseFeedRss(document, key);
      const candidates = [];
      const processingStarted = Date.now();
      for (const item of items) {
        if (Date.now() - processingStarted >= 75000) break;
        const known = await db.prepare('SELECT message_id FROM feed_items WHERE feed_key = ? AND source_url = ?').bind(key, item.source_url).first();
        if (known) {
          if (known.message_id) await repairPendingMessageFanout(db, { id: known.message_id, chat_id: chat.id, sender_id: bot.id });
          continue;
        }
        const itemKey = await sha256Hex(textEncoder.encode(item.source_url));
        if (key === 'memes') {
          let story;
          try { story = await boundedFeedFetch(item.source_url, 2 * 1024 * 1024); } catch { continue; }
          if (!isSafeMemeStory(decodeFeedDocument(story.bytes, story.response.headers), item.source_url)) {
            await db.prepare(`INSERT OR IGNORE INTO feed_items(feed_key,item_key,source_url,published_at,created_at)
              VALUES (?, ?, ?, ?, ?)`).bind(key, itemKey, item.source_url, item.published_at, new Date().toISOString()).run();
            continue;
          }
        }
        candidates.push({ ...item, item_key: itemKey });
        if (candidates.length === 8) break;
      }
      // Fetch accepted images together so the complete import stays inside the database lease.
      const prepared = await Promise.all(candidates.reverse().map(async (item) => ({ ...item,
        attachment_id: key === 'memes' ? await storeFeedImage(env, chat.id, bot.id, item, item.item_key) : null })));
      for (const item of prepared) {
        const attachmentId = item.attachment_id;
        const clientId = `feed:${key}:${item.item_key}`, createdAt = new Date().toISOString();
        // Message identity and source identity are committed together. The existing fanout trigger handles retries.
        await db.batch([
          db.prepare(`INSERT OR IGNORE INTO messages(chat_id,sender_id,body,kind,attachment_id,client_id,created_at)
            VALUES (?, ?, ?, 'text', ?, ?, ?)`).bind(chat.id, bot.id, item.body, attachmentId, clientId, item.published_at),
          db.prepare(`INSERT OR IGNORE INTO feed_items(feed_key,item_key,source_url,message_id,published_at,created_at)
            SELECT ?, ?, ?, id, ?, ? FROM messages WHERE sender_id = ? AND client_id = ?`)
            .bind(key, item.item_key, item.source_url, item.published_at, createdAt, bot.id, clientId),
          ...(attachmentId ? [db.prepare(`INSERT OR IGNORE INTO message_attachments(message_id,attachment_id,position)
            SELECT id, ?, 0 FROM messages WHERE sender_id = ? AND client_id = ?`).bind(attachmentId, bot.id, clientId)] : []),
        ]);
        const stored = await db.prepare('SELECT id FROM messages WHERE sender_id = ? AND client_id = ?').bind(bot.id, clientId).first();
        await repairPendingMessageFanout(db, { ...stored, chat_id: chat.id, sender_id: bot.id });
      }
    }
    await db.prepare(`UPDATE feed_poll_state SET next_poll_at = ?, lease_until = 0, lease_token = NULL,
      etag = COALESCE(?,etag), last_modified = COALESCE(?,last_modified), last_success_at = ?, last_error = NULL
      WHERE feed_key = ? AND lease_token = ?`).bind(Math.floor(Date.now() / 1000) + FEED_POLL_SECONDS,
        response.headers.get('etag'), response.headers.get('last-modified'), new Date().toISOString(), key, token).run();
    return true;
  } catch {
    await db.prepare(`UPDATE feed_poll_state SET next_poll_at = ?, lease_until = 0, lease_token = NULL,
      last_error = 'Источник временно недоступен' WHERE feed_key = ? AND lease_token = ?`)
      .bind(Math.floor(Date.now() / 1000) + 300, key, token).run();
    return false;
  }
}

async function refreshAutomaticFeeds(env) {
  if (!env.DB) return;
  await ensureFeedChats(env.DB);
  await Promise.allSettled(AUTOMATIC_FEEDS.map((feed) => refreshAutomaticFeed(env, feed.key)));
}

async function feedMutationGuard(request, db, user, url) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return null;
  let chatId = Number(url.pathname.match(/^\/api\/chats\/(\d+)\/(?:messages|media|typing|draft|attachments|calls|members(?:\/\d+)?|invites(?:\/[^/]+)?)$/)?.[1] || 0);
  // Leaving a subscription and clearing a private draft do not modify the source's posts.
  if (request.method === 'DELETE' && (url.pathname.endsWith(`/members/${user.id}`) || url.pathname.endsWith('/draft'))) return null;
  if (/^\/api\/messages\/\d+\/forward$/.test(url.pathname)) {
    const payload = await request.clone().json().catch(() => ({}));
    chatId = Number(payload.chat_id || 0);
  } else if (/^\/api\/messages\/\d+(?:\/pin)?$/.test(url.pathname)) {
    const messageId = Number(url.pathname.match(/\/messages\/(\d+)/)[1]);
    const message = await db.prepare('SELECT chat_id FROM messages WHERE id = ?').bind(messageId).first();
    chatId = Number(message?.chat_id || 0);
  }
  if (!Number.isSafeInteger(chatId) || chatId <= 0) return null;
  const chat = await db.prepare(`SELECT c.feed_key FROM chats c JOIN chat_members cm ON cm.chat_id = c.id
    WHERE c.id = ? AND cm.user_id = ? AND cm.trashed_at IS NULL AND cm.removed_at IS NULL`).bind(chatId, user.id).first();
  return automaticFeed(chat?.feed_key) ? json({ error: 'В автоматическую ленту публикует только источник', code: 'FEED_READ_ONLY' }, 403) : null;
}

const callEventLabel = (body) => String(body || '').startsWith(CALL_EVENT_PREFIX)
  ? (String(body).endsWith(':video') ? 'Пропущенный видеозвонок' : 'Пропущенный звонок')
  : null;
const blockEventLabel = (body, userId = null) => {
  const value = String(body || '');
  if (!value.startsWith(BLOCK_EVENT_PREFIX)) return null;
  const [, rawBlockerId, action] = value.split(':');
  const mine = userId !== null && Number(rawBlockerId) === Number(userId);
  if (action === 'unblocked') return mine ? 'Вы разблокировали пользователя' : 'Пользователь разблокировал вас';
  return mine ? 'Вы заблокировали пользователя' : 'Пользователь заблокировал вас';
};
const systemEventLabel = (body, userId = null) => callEventLabel(body) || blockEventLabel(body, userId);
const presenceNow = () => Math.floor(Date.now() / 1000);

const normalizeRequestId = (value) => {
  const candidate = String(value || '').trim();
  return /^(?:[A-Fa-f0-9]{16,64}|[A-Fa-f0-9]{8}(?:-[A-Fa-f0-9]{4}){3}-[A-Fa-f0-9]{12})$/.test(candidate)
    ? candidate : crypto.randomUUID().replaceAll('-', '');
};
const safeRouteLabel = (pathname) => pathname.split('/').map((segment) => {
  if (/^\d+$/.test(segment) || /^[a-f0-9-]{24,}$/i.test(segment) || /^[A-Za-z0-9_-]{12,}$/.test(segment)) return ':id';
  return segment;
}).join('/') || '/';
const safeServerEvent = (error, requestId, request) => ({
  event: 'server_error',
  severity: 'error',
  request_id: requestId,
  release: RELEASE_VERSION,
  method: request.method,
  route: safeRouteLabel(new URL(request.url).pathname),
  error_type: error?.constructor?.name || 'Error',
  occurred_at: new Date().toISOString(),
});
const sendServerAlert = async (env, event) => {
  const webhookUrl = String(env.TAKT_ALERT_WEBHOOK_URL || '').trim();
  if (!webhookUrl) return false;
  let parsed;
  try { parsed = new URL(webhookUrl); } catch { return false; }
  if (parsed.protocol !== 'https:') return false;
  const key = `${event.method}:${event.route}:${event.error_type}`;
  const now = Date.now();
  if (now - (lastServerAlertAt.get(key) || 0) < ALERT_THROTTLE_MS) return false;
  lastServerAlertAt.set(key, now);
  const headers = { 'content-type': 'application/json', 'user-agent': 'Takt-Server-Alert/1' };
  const token = String(env.TAKT_ALERT_WEBHOOK_TOKEN || '').trim();
  if (token) headers.authorization = `Bearer ${token}`;
  try {
    const response = await fetch(webhookUrl, { method: 'POST', headers, body: JSON.stringify(event) });
    return response.ok;
  } catch { return false; }
};

const textEncoder = new TextEncoder();
const base64UrlToBytes = (value) => {
  const source = String(value || '').replaceAll('-', '+').replaceAll('_', '/');
  const padded = source + '='.repeat((4 - source.length % 4) % 4);
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
};
const bytesToBase64Url = (value) => {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
};
const canonicalBase64Url = (value, minimum, maximum) => {
  const encoded = String(value || '').trim();
  if (!/^[a-zA-Z0-9_-]+={0,2}$/.test(encoded)) return null;
  try {
    const bytes = base64UrlToBytes(encoded.replace(/=+$/, ''));
    if (bytes.length < minimum || bytes.length > maximum) return null;
    return { encoded: bytesToBase64Url(bytes), bytes };
  } catch { return null; }
};
const mlsKeyPackageExpiry = (value) => {
  const now = Date.now();
  const expires = value ? Date.parse(String(value)) : now + 7 * 86400000;
  if (!Number.isFinite(expires) || expires < now + 5 * 60000 || expires > now + 30 * 86400000) return null;
  return new Date(expires).toISOString();
};
const sha256Hex = async (value) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', value))]
  .map((byte) => byte.toString(16).padStart(2, '0')).join('');

async function consumeRateLimit(db, scope, subject, limit, windowSeconds, nowMilliseconds = Date.now()) {
  const now = Math.floor(nowMilliseconds / 1000);
  const bucketStart = now - now % windowSeconds;
  const subjectHash = await sha256Hex(textEncoder.encode(`${scope}\0${subject}`));
  const row = await db.prepare(`
    INSERT INTO api_rate_limits (scope, subject_hash, bucket_start, count)
    VALUES (?, ?, ?, 1)
    ON CONFLICT(scope, subject_hash, bucket_start)
    DO UPDATE SET count = api_rate_limits.count + 1
    RETURNING count
  `).bind(scope, subjectHash, bucketStart).first();
  const count = Number(row?.count || 1);
  if (count === 1) {
    await db.prepare('DELETE FROM api_rate_limits WHERE scope = ? AND subject_hash = ? AND bucket_start < ?')
      .bind(scope, subjectHash, bucketStart - windowSeconds).run();
  }
  return {
    allowed: count <= limit,
    limit,
    remaining: Math.max(0, limit - count),
    retryAfter: Math.max(1, bucketStart + windowSeconds - now),
  };
}

const OPERATIONAL_METRIC_DIMENSIONS = {
  delivery_latency_ms: new Set(['realtime']),
  realtime_reconnect: new Set(['events']),
  upload_error: new Set(['network', '4xx', '5xx', 'unknown']),
  push_failure: new Set(['expired', 'rejected', 'network']),
  ui_render_ms: new Set(['mobile', 'desktop']),
  ui_long_task_ms: new Set(['mobile', 'desktop']),
  chat_open_ms: new Set(['warm', 'cold', 'history']),
  media_preview_ms: new Set(['image', 'video']),
};
const CLIENT_OPERATIONAL_METRICS = new Set(['realtime_reconnect', 'upload_error', 'ui_render_ms', 'ui_long_task_ms', 'chat_open_ms', 'media_preview_ms']);
const OPERATIONAL_METRIC_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
let lastOperationalMetricCleanupBucket = -1;

function normalizeOperationalMetric(sample, clientOnly = false) {
  if (!sample || typeof sample !== 'object' || Array.isArray(sample)) return null;
  const metric = String(sample.metric || '');
  if (!OPERATIONAL_METRIC_DIMENSIONS[metric] || (clientOnly && !CLIENT_OPERATIONAL_METRICS.has(metric))) return null;
  const dimension = String(sample.dimension || 'none');
  if (!OPERATIONAL_METRIC_DIMENSIONS[metric].has(dimension)) return null;
  const numericValue = Number(sample.value ?? 1);
  if (!Number.isFinite(numericValue)) return null;
  const maximum = metric === 'delivery_latency_ms' ? 24 * 60 * 60 * 1000 : metric.endsWith('_ms') ? 60000 : 1;
  return { metric, dimension, value: Math.max(0, Math.min(maximum, Math.round(numericValue))) };
}

async function recordOperationalMetric(db, metric, dimension, value = 1, nowMilliseconds = Date.now()) {
  const sample = normalizeOperationalMetric({ metric, dimension, value });
  if (!sample) return false;
  const bucketStart = Math.floor(nowMilliseconds / 3600000) * 3600;
  if (lastOperationalMetricCleanupBucket !== bucketStart) {
    await db.prepare('DELETE FROM operational_metrics WHERE bucket_start < ?')
      .bind(Math.floor((nowMilliseconds - OPERATIONAL_METRIC_RETENTION_MS) / 1000)).run();
    lastOperationalMetricCleanupBucket = bucketStart;
  }
  await db.prepare(`
    INSERT INTO operational_metrics (bucket_start, metric, dimension, sample_count, value_total, value_max)
    VALUES (?, ?, ?, 1, ?, ?)
    ON CONFLICT(bucket_start, metric, dimension) DO UPDATE SET
      sample_count = operational_metrics.sample_count + 1,
      value_total = operational_metrics.value_total + excluded.value_total,
      value_max = MAX(operational_metrics.value_max, excluded.value_max)
  `).bind(bucketStart, sample.metric, sample.dimension, sample.value, sample.value).run();
  return true;
}

async function collectOperationalMetrics(request, db) {
  const payload = await request.json().catch(() => ({}));
  const rawSamples = payload.samples;
  if (!Array.isArray(rawSamples) || !rawSamples.length || rawSamples.length > 20) {
    return json({ error: 'Ожидается от 1 до 20 технических метрик' }, 400);
  }
  const samples = rawSamples.map((sample) => normalizeOperationalMetric(sample, true));
  if (samples.some((sample) => !sample)) return json({ error: 'Неизвестная техническая метрика' }, 400);
  for (const sample of samples) await recordOperationalMetric(db, sample.metric, sample.dimension, sample.value);
  return json({ accepted: samples.length });
}

async function recordDeliveryLatency(db, createdAt, deliveredAt) {
  const latency = Date.parse(deliveredAt) - Date.parse(String(createdAt || ''));
  if (!Number.isFinite(latency)) return;
  try { await recordOperationalMetric(db, 'delivery_latency_ms', 'realtime', Math.max(0, latency)); }
  catch { /* observability must never interrupt message delivery */ }
}

async function recordDeliveryLatencyBatch(db, rows, deliveredAt) {
  const deliveredMilliseconds = Date.parse(deliveredAt);
  if (!Number.isFinite(deliveredMilliseconds)) return 0;
  let count = 0;
  let total = 0;
  let maximum = 0;
  for (const row of rows) {
    const createdMilliseconds = Date.parse(String(row.created_at || ''));
    if (!Number.isFinite(createdMilliseconds)) continue;
    const latency = Math.max(0, Math.min(24 * 60 * 60 * 1000, Math.round(deliveredMilliseconds - createdMilliseconds)));
    count += 1;
    total += latency;
    maximum = Math.max(maximum, latency);
  }
  if (!count) return 0;
  const bucketStart = Math.floor(Date.now() / 3600000) * 3600;
  try {
    await db.prepare(`
      INSERT INTO operational_metrics (bucket_start, metric, dimension, sample_count, value_total, value_max)
      VALUES (?, 'delivery_latency_ms', 'realtime', ?, ?, ?)
      ON CONFLICT(bucket_start, metric, dimension) DO UPDATE SET
        sample_count = operational_metrics.sample_count + excluded.sample_count,
        value_total = operational_metrics.value_total + excluded.value_total,
        value_max = MAX(operational_metrics.value_max, excluded.value_max)
    `).bind(bucketStart, count, total, maximum).run();
  } catch { /* observability must never interrupt message delivery */ }
  return count;
}

async function safelyRecordOperationalMetric(db, metric, dimension, value = 1) {
  try { return await recordOperationalMetric(db, metric, dimension, value); }
  catch { return false; }
}

const rateLimitResponse = ({ limit, remaining, retryAfter }) => json({
  error: 'Слишком много запросов. Попробуйте чуть позже',
  code: 'RATE_LIMITED',
  retry_after: retryAfter,
}, 429, {
  'retry-after': String(retryAfter),
  'ratelimit-limit': String(limit),
  'ratelimit-remaining': String(remaining),
  'ratelimit-reset': String(retryAfter),
});

async function enforceMutationRateLimit(db, request, url, user) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return null;
  let scope = 'mutation';
  let limit = 180;
  let windowSeconds = 60;
  if (/^\/api\/chats\/\d+\/attachments$/.test(url.pathname)) {
    scope = 'upload'; limit = 20; windowSeconds = 600;
  } else if (url.pathname === '/api/profile/avatar') {
    scope = 'upload'; limit = 20; windowSeconds = 600;
  } else if (url.pathname === '/api/metrics') {
    scope = 'metrics'; limit = 30; windowSeconds = 60;
  } else if (/^\/api\/chats\/\d+\/invites$/.test(url.pathname)) {
    scope = 'invite'; limit = 20; windowSeconds = 3600;
  } else if (/^\/api\/messages\/\d+\/reports$/.test(url.pathname)) {
    scope = 'report'; limit = 12; windowSeconds = 3600;
  } else if (url.pathname === '/api/push/test') {
    scope = 'push-test'; limit = 5; windowSeconds = 600;
  }
  const result = await consumeRateLimit(db, scope, `user:${user.id}`, limit, windowSeconds);
  return result.allowed ? null : rateLimitResponse(result);
}
const joinBytes = (...parts) => {
  const arrays = parts.map((part) => part instanceof Uint8Array ? part : new Uint8Array(part));
  const joined = new Uint8Array(arrays.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  arrays.forEach((part) => { joined.set(part, offset); offset += part.length; });
  return joined;
};
const hmacSha256 = async (keyBytes, data) => {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, data));
};
const hkdfExpand = async (prk, info, length) => (await hmacSha256(prk, joinBytes(info, new Uint8Array([1])))).slice(0, length);

async function encryptWebPushPayload(subscription, payload) {
  const receiverPublic = base64UrlToBytes(subscription.p256dh);
  const authSecret = base64UrlToBytes(subscription.auth);
  if (receiverPublic.length !== 65 || receiverPublic[0] !== 4 || authSecret.length !== 16) {
    throw new Error('Invalid push subscription keys');
  }
  const receiverKey = await crypto.subtle.importKey('raw', receiverPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const senderKeys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const senderPublic = new Uint8Array(await crypto.subtle.exportKey('raw', senderKeys.publicKey));
  const sharedSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: receiverKey }, senderKeys.privateKey, 256));
  const authPrk = await hmacSha256(authSecret, sharedSecret);
  const keyInfo = joinBytes(textEncoder.encode('WebPush: info\0'), receiverPublic, senderPublic);
  const ikm = await hkdfExpand(authPrk, keyInfo, 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const contentPrk = await hmacSha256(salt, ikm);
  const contentKey = await hkdfExpand(contentPrk, textEncoder.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdfExpand(contentPrk, textEncoder.encode('Content-Encoding: nonce\0'), 12);
  const aesKey = await crypto.subtle.importKey('raw', contentKey, 'AES-GCM', false, ['encrypt']);
  const plaintext = joinBytes(textEncoder.encode(JSON.stringify(payload)), new Uint8Array([2]));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, plaintext));
  const recordHeader = new Uint8Array(5);
  new DataView(recordHeader.buffer).setUint32(0, 4096);
  recordHeader[4] = senderPublic.length;
  return joinBytes(salt, recordHeader, senderPublic, ciphertext);
}

async function vapidAuthorization(env, endpoint) {
  const publicBytes = base64UrlToBytes(env.VAPID_PUBLIC_KEY);
  const privateBytes = base64UrlToBytes(env.VAPID_PRIVATE_KEY);
  if (publicBytes.length !== 65 || publicBytes[0] !== 4 || privateBytes.length !== 32) throw new Error('Invalid VAPID key pair');
  const key = await crypto.subtle.importKey('jwk', {
    kty: 'EC', crv: 'P-256',
    x: bytesToBase64Url(publicBytes.slice(1, 33)),
    y: bytesToBase64Url(publicBytes.slice(33, 65)),
    d: bytesToBase64Url(privateBytes),
    ext: true,
  }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const header = bytesToBase64Url(textEncoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const audience = new URL(endpoint).origin;
  const claims = bytesToBase64Url(textEncoder.encode(JSON.stringify({
    aud: audience,
    exp: Math.floor(Date.now() / 1000) + 43200,
    sub: String(env.VAPID_SUBJECT || 'mailto:notifications@aestryon.com'),
  })));
  const unsigned = header + '.' + claims;
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, textEncoder.encode(unsigned));
  return 'vapid t=' + unsigned + '.' + bytesToBase64Url(signature) + ', k=' + env.VAPID_PUBLIC_KEY;
}

function validPushEndpoint(value) {
  try {
    const url = new URL(value), host = url.hostname.toLowerCase();
    return value.length <= 2000 && url.protocol === 'https:' && !url.username && !url.password
      && (!url.port || url.port === '443')
      && (['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com'].includes(host)
        || host.endsWith('.notify.windows.com') || host.endsWith('.push.apple.com'));
  } catch { return false; }
}

async function sendWebPush(env, subscription, payload) {
  if (!validPushEndpoint(subscription.endpoint)) return new Response(null, {status: 410});
  const body = await encryptWebPushPayload(subscription, payload);
  const authorization = await vapidAuthorization(env, subscription.endpoint);
  return fetch(subscription.endpoint, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: {
      authorization,
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      ttl: '60',
      urgency: 'high',
    },
    body,
  });
}

const validGiphyUrl = (value) => {
  const mediaUrl = String(value || '').trim();
  if (!mediaUrl || mediaUrl.length > 3000) return null;
  let parsed;
  try { parsed = new URL(mediaUrl); } catch { return null; }
  const hostname = parsed.hostname.toLowerCase();
  if (parsed.protocol !== 'https:' || !(hostname === 'giphy.com' || hostname.endsWith('.giphy.com'))) return null;
  return mediaUrl;
};

const providerMediaFromBody = (body) => {
  const value = String(body || '');
  if (value.startsWith(STICKER_PREFIX)) return heroStickerMedia(value.slice(STICKER_PREFIX.length));
  let kind;
  let providerId;
  let mediaUrl;
  let previewUrl = null;
  let title = '';
  let width = null;
  let height = null;
  if (value.startsWith(PROVIDER_MEDIA_V2_PREFIX)) {
    let payload;
    try { payload = JSON.parse(value.slice(PROVIDER_MEDIA_V2_PREFIX.length)); } catch { return null; }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    kind = String(payload.kind || '');
    providerId = String(payload.provider_id || '');
    mediaUrl = String(payload.url || '');
    previewUrl = validGiphyUrl(payload.preview_url);
    if (payload.preview_url && !previewUrl) return null;
    title = String(payload.title || '').trim().slice(0, 160);
    const normalizeDimension = (input) => {
      if (input === null || input === undefined || input === '') return null;
      const number = Number(input);
      return Number.isInteger(number) && number >= 1 && number <= 8192 ? number : NaN;
    };
    width = normalizeDimension(payload.width);
    height = normalizeDimension(payload.height);
    if (Number.isNaN(width) || Number.isNaN(height)) return null;
  } else if (value.startsWith(PROVIDER_MEDIA_PREFIX)) {
    const remainder = value.slice(PROVIDER_MEDIA_PREFIX.length);
    const firstSeparator = remainder.indexOf(':');
    const secondSeparator = remainder.indexOf(':', firstSeparator + 1);
    if (firstSeparator < 1 || secondSeparator < 2) return null;
    kind = remainder.slice(0, firstSeparator);
    providerId = remainder.slice(firstSeparator + 1, secondSeparator);
    mediaUrl = remainder.slice(secondSeparator + 1);
  } else return null;
  if (!['gif', 'sticker'].includes(kind) || !/^[A-Za-z0-9_-]{1,80}$/.test(providerId)) return null;
  const validatedUrl = validGiphyUrl(mediaUrl);
  return validatedUrl ? {
    provider: 'giphy', provider_id: providerId, kind, url: validatedUrl,
    preview_url: previewUrl || validatedUrl, title, width, height,
  } : null;
};

const providerMediaBody = (kind, providerId, mediaUrl, previewUrl = null, title = '', width = null, height = null) => {
  const body = `${PROVIDER_MEDIA_V2_PREFIX}${JSON.stringify({
    kind, provider_id: providerId, url: mediaUrl, preview_url: previewUrl || mediaUrl,
    title: String(title || '').trim().slice(0, 160), width, height,
  })}`;
  return providerMediaFromBody(body) ? body : null;
};

const normalizeReminder = (value) => {
  const raw = String(value || '').trim();
  if (raw.startsWith(NEXT_SESSION_REMINDER_PREFIX)) return raw.slice(0, 100);
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

function identityFrom(request) {
  const platformId = request.headers.get('oai-authenticated-user-id');
  const email = request.headers.get('oai-authenticated-user-email') || '';
  let fullName = request.headers.get('oai-authenticated-user-full-name') || '';
  const encoding = request.headers.get('oai-authenticated-user-full-name-encoding') || '';
  if (fullName && encoding.toLowerCase().includes('percent')) {
    try { fullName = decodeURIComponent(fullName); } catch { /* keep the source value */ }
  }
  if (!platformId) return null;
  return { platformId, email, fullName: fullName.trim() || email.split('@')[0] || 'Пользователь Такта' };
}

async function currentUser(request, db) {
  const identity = identityFrom(request);
  if (!identity) return null;
  let user = await db.prepare('SELECT id, username, display_name, avatar, bio FROM users WHERE platform_user_id = ?').bind(identity.platformId).first();
  if (user) return user;
  const emailBase = identity.email.split('@')[0].toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 20) || 'user';
  const suffix = identity.platformId.replace(/[^a-zA-Z0-9]/g, '').slice(-7).toLowerCase();
  let username = emailBase;
  const collision = await db.prepare('SELECT 1 AS ok FROM users WHERE username = ?').bind(username).first();
  if (collision) username = `${emailBase}_${suffix || crypto.randomUUID().slice(0, 6)}`;
  const now = new Date().toISOString();
  const result = await db.prepare('INSERT INTO users (username, display_name, avatar, platform_user_id, last_seen, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(username, identity.fullName, avatarFor(identity.fullName), identity.platformId, now, now).run();
  return { id: result.meta.last_row_id, username, display_name: identity.fullName, avatar: avatarFor(identity.fullName), bio: '' };
}

const profileAvatarPath = (userId) => `/api/users/${userId}/avatar`;
const hasProfileAvatar = (avatar, userId) => String(avatar || '').startsWith(profileAvatarPath(userId));

async function updateProfile(request, db, user) {
  const payload = await request.json().catch(() => ({}));
  const displayName = String(payload.display_name || '').trim().replace(/\s+/g, ' ');
  const bio = String(payload.bio || '').trim();
  if (displayName.length < 2 || displayName.length > 60) return json({ error: 'Имя должно содержать от 2 до 60 символов' }, 400);
  if (bio.length > 160) return json({ error: 'Описание длиннее 160 символов' }, 400);
  const avatar = hasProfileAvatar(user.avatar, user.id) ? user.avatar : avatarFor(displayName);
  await db.prepare('UPDATE users SET display_name = ?, bio = ?, avatar = ? WHERE id = ?')
    .bind(displayName, bio, avatar, user.id).run();
  return json({ user: { ...user, display_name: displayName, bio, avatar } });
}

const AVATAR_MAX_DIMENSION = 8192;
const AVATAR_MAX_PIXELS = 16 * 1024 * 1024;
const AVATAR_MAX_GIF_FRAMES = 512;
const AVATAR_MAX_GIF_PIXELS = 64 * 1024 * 1024;
const avatarSizeIsSafe = (width, height) => width > 0 && height > 0
  && width <= AVATAR_MAX_DIMENSION && height <= AVATAR_MAX_DIMENSION
  && width * height <= AVATAR_MAX_PIXELS;

const avatarImageDimensions = (bytes, type) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset, length) => offset + length <= bytes.length
    ? String.fromCharCode(...bytes.subarray(offset, offset + length)) : '';
  if (type === 'image/gif') {
    if (bytes.length < 14 || !['GIF87a', 'GIF89a'].includes(tag(0, 6))) return null;
    const width = view.getUint16(6, true), height = view.getUint16(8, true);
    if (!avatarSizeIsSafe(width, height)) return null;
    let offset = 13 + ((bytes[10] & 0x80) ? 3 * (1 << ((bytes[10] & 7) + 1)) : 0);
    let frames = 0;
    // Walk every frame, colour table and length-prefixed data block, not just the header.
    const skipBlocks = () => {
      let total = 0;
      while (offset < bytes.length) {
        const length = bytes[offset++];
        if (!length) return total;
        if (offset + length > bytes.length) return -1;
        offset += length; total += length;
      }
      return -1;
    };
    while (offset < bytes.length) {
      const kind = bytes[offset++];
      if (kind === 0x3b) return frames > 0 && offset === bytes.length ? { width, height } : null;
      if (kind === 0x21) {
        if (offset >= bytes.length) return null;
        offset += 1; // Extension label; payload follows as sub-blocks.
        if (skipBlocks() < 0) return null;
      } else if (kind === 0x2c) {
        if (offset + 9 > bytes.length) return null;
        const left = view.getUint16(offset, true), top = view.getUint16(offset + 2, true);
        const frameWidth = view.getUint16(offset + 4, true), frameHeight = view.getUint16(offset + 6, true);
        const packed = bytes[offset + 8];
        if (!frameWidth || !frameHeight || left + frameWidth > width || top + frameHeight > height) return null;
        if (++frames > AVATAR_MAX_GIF_FRAMES || frames * width * height > AVATAR_MAX_GIF_PIXELS) return null;
        offset += 9 + ((packed & 0x80) ? 3 * (1 << ((packed & 7) + 1)) : 0);
        if (offset >= bytes.length || bytes[offset] < 2 || bytes[offset] > 8) return null;
        offset += 1; // LZW minimum code size.
        if (skipBlocks() <= 0) return null;
      } else return null;
    }
    return null;
  }
  if (type === 'image/png') {
    if (bytes.length < 57 || tag(0, 8) !== '\x89PNG\r\n\x1a\n' || view.getUint32(8) !== 13 || tag(12, 4) !== 'IHDR') return null;
    const width = view.getUint32(16), height = view.getUint32(20);
    let offset = 8, hasImageData = false, hasEnd = false;
    while (offset + 12 <= bytes.length) {
      const size = view.getUint32(offset), kind = tag(offset + 4, 4);
      const next = offset + 12 + size;
      if (next > bytes.length) return null;
      if (kind === 'IDAT' && size > 0) hasImageData = true;
      if (kind === 'IEND') { hasEnd = size === 0 && next === bytes.length; break; }
      offset = next;
    }
    return hasImageData && hasEnd && avatarSizeIsSafe(width, height) ? { width, height } : null;
  }
  if (type === 'image/webp') {
    if (bytes.length < 30 || tag(0, 4) !== 'RIFF' || tag(8, 4) !== 'WEBP' || view.getUint32(4, true) + 8 !== bytes.length) return null;
    let width = 0, height = 0, offset = 12, hasImageData = false;
    while (offset + 8 <= bytes.length) {
      const kind = tag(offset, 4), size = view.getUint32(offset + 4, true), dataOffset = offset + 8;
      if (dataOffset + size > bytes.length) return null;
      if (kind === 'VP8X' && size >= 10) {
        width = 1 + bytes[dataOffset + 4] + (bytes[dataOffset + 5] << 8) + (bytes[dataOffset + 6] << 16);
        height = 1 + bytes[dataOffset + 7] + (bytes[dataOffset + 8] << 8) + (bytes[dataOffset + 9] << 16);
        hasImageData = true;
      } else if (kind === 'VP8 ' && size >= 10 && tag(dataOffset + 3, 3) === '\x9d\x01\x2a') {
        width = view.getUint16(dataOffset + 6, true) & 0x3fff; height = view.getUint16(dataOffset + 8, true) & 0x3fff;
        hasImageData = true;
      } else if (kind === 'VP8L' && size >= 5 && bytes[dataOffset] === 0x2f) {
        const packed = view.getUint32(dataOffset + 1, true);
        width = 1 + (packed & 0x3fff); height = 1 + ((packed >>> 14) & 0x3fff);
        hasImageData = true;
      }
      offset = dataOffset + size + (size % 2);
    }
    return offset === bytes.length && hasImageData && avatarSizeIsSafe(width, height) ? { width, height } : null;
  }
  if (type === 'image/jpeg') {
    if (bytes.length < 16 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) return null;
    let offset = 2, width = 0, height = 0, reachedScan = false;
    while (offset + 3 < bytes.length - 2) {
      if (bytes[offset] !== 0xff) return null;
      while (bytes[offset] === 0xff) offset += 1;
      const marker = bytes[offset++];
      if (marker === 0xda) { reachedScan = true; break; }
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue;
      if (offset + 2 > bytes.length) return null;
      const size = view.getUint16(offset);
      if (size < 2 || offset + size > bytes.length) return null;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker) && size >= 7) {
        height = view.getUint16(offset + 3); width = view.getUint16(offset + 5);
      }
      offset += size;
    }
    return reachedScan && avatarSizeIsSafe(width, height) ? { width, height } : null;
  }
  return null;
};

export async function validateAvatarImage(file) {
  if (!(file instanceof File)) return false;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const dimensions = avatarImageDimensions(bytes, file.type);
  if (!dimensions) return false;
  if (typeof globalThis.createImageBitmap === 'function') {
    try {
      const bitmap = await globalThis.createImageBitmap(file);
      const decoded = bitmap.width === dimensions.width && bitmap.height === dimensions.height;
      bitmap.close?.();
      return decoded;
    } catch (_) {
      return false;
    }
  }
  return true;
}

async function saveProfileAvatar(request, env, user) {
  if (!env.FILES) return json({ error: 'Хранилище изображений не подключено' }, 503);
  const form = await request.formData();
  const file = form.get('file');
  if (!(file instanceof File) || !file.name) return json({ error: 'Выберите изображение' }, 400);
  const extensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
  if (!extensions[file.type]) return json({ error: 'Подойдут JPG, PNG, WebP или GIF' }, 415);
  if (file.size > 4 * 1024 * 1024) return json({ error: 'Изображение больше 4 МБ' }, 413);
  if (!await validateAvatarImage(file)) return json({ error: 'Файл повреждён или не соответствует выбранному формату' }, 415);
  const key = `profile-avatars/${user.id}/${crypto.randomUUID()}.${extensions[file.type]}`;
  await env.FILES.put(key, file.stream(), { httpMetadata: { contentType: file.type } });
  const previous = await env.DB.prepare('SELECT storage_key FROM profile_avatars WHERE user_id = ?').bind(user.id).first();
  const now = new Date().toISOString();
  const avatar = `${profileAvatarPath(user.id)}?v=${encodeURIComponent(now)}`;
  try {
    await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO profile_avatars (user_id, storage_key, content_type, size, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET storage_key = excluded.storage_key,
          content_type = excluded.content_type, size = excluded.size, updated_at = excluded.updated_at
      `).bind(user.id, key, file.type, file.size, now),
      env.DB.prepare('UPDATE users SET avatar = ? WHERE id = ?').bind(avatar, user.id),
      env.DB.prepare("INSERT INTO profile_avatar_events (user_id, action, content_type, size, created_at) VALUES (?, 'uploaded', ?, ?, ?)")
        .bind(user.id, file.type, file.size, now),
    ]);
  } catch (error) {
    await env.FILES.delete(key);
    throw error;
  }
  if (previous?.storage_key && previous.storage_key !== key) await env.FILES.delete(previous.storage_key);
  return json({ user: { ...user, avatar } });
}

async function deleteProfileAvatar(env, user) {
  const previous = await env.DB.prepare('SELECT storage_key FROM profile_avatars WHERE user_id = ?').bind(user.id).first();
  const avatar = avatarFor(user.display_name);
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM profile_avatars WHERE user_id = ?').bind(user.id),
    env.DB.prepare('UPDATE users SET avatar = ? WHERE id = ?').bind(avatar, user.id),
    env.DB.prepare("INSERT INTO profile_avatar_events (user_id, action, content_type, size, created_at) VALUES (?, 'deleted', NULL, NULL, ?)")
      .bind(user.id, now),
  ]);
  if (previous?.storage_key && env.FILES) await env.FILES.delete(previous.storage_key);
  return json({ user: { ...user, avatar } });
}

async function getProfileAvatar(env, userId) {
  if (!env.FILES) return json({ error: 'Хранилище изображений не подключено' }, 503);
  const row = await env.DB.prepare('SELECT storage_key, content_type, size FROM profile_avatars WHERE user_id = ?').bind(userId).first();
  if (!row) return json({ error: 'Аватар не найден' }, 404);
  const object = await env.FILES.get(row.storage_key);
  if (!object) return json({ error: 'Аватар недоступен' }, 404);
  return new Response(object.body, { headers: {
    'content-type': row.content_type,
    'content-length': String(row.size),
    'cache-control': 'private, no-cache, max-age=0, must-revalidate',
    ...(object.httpEtag ? { etag: object.httpEtag } : {}),
    'x-content-type-options': 'nosniff',
  } });
}

// Dispute analysis gateway: no chat lookup or provider key in this process.
const DISPUTE_MAX_BYTES = 65536;
const DISPUTE_PRIVACY_NOTICE = 'В OpenAI уйдёт только проверенный вами текст. Имена заменяются на устройстве; фото и история не передаются. Обезличивание не гарантирует анонимность. store:false отключает сохранение ответа, но не журналы безопасности провайдера: обычно до 30 дней, с исключениями. ИИ может ошибаться.';
const disputeExact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const disputeScalarText = value => typeof value === 'string' && !/[\uD800-\uDFFF]/u.test(value);
const disputeText = (value, maximum) => disputeScalarText(value) && value.trim().length > 0 && [...value].length <= maximum;
function validateDisputePacket(packet) {
  if (!disputeExact(packet, ['version', 'confirmed', 'question', 'quotes']) || packet.version !== 1 || packet.confirmed !== true
      || !disputeScalarText(packet.question) || [...packet.question].length > 1500 || !Array.isArray(packet.quotes) || packet.quotes.length < 1 || packet.quotes.length > 40) return false;
  let total = 0;
  for (let index = 0; index < packet.quotes.length; index++) {
    const quote = packet.quotes[index];
    if (!disputeExact(quote, ['number', 'participant', 'text']) || quote.number !== index + 1 || typeof quote.participant !== 'string'
        || !/^[A-H]$/.test(quote.participant) || !disputeText(quote.text, 3000)) return false;
    total += [...quote.text].length;
  }
  return total <= 24000;
}
function validateDisputeAnalysis(analysis, packet) {
  const names = new Set(packet.quotes.map(quote => quote.participant));
  const evidence = value => Array.isArray(value) && value.length <= 40 && new Set(value).size === value.length
    && value.every(number => Number.isInteger(number) && number >= 1 && number <= packet.quotes.length);
  if (!disputeExact(analysis, ['summary', 'positions', 'assessment', 'uncertainties', 'next_step']) || !disputeText(analysis.summary, 2000)
      || !disputeText(analysis.next_step, 2000) || !Array.isArray(analysis.positions) || analysis.positions.length < 1 || analysis.positions.length > names.size
      || !Array.isArray(analysis.uncertainties) || analysis.uncertainties.length > 10 || !analysis.uncertainties.every(value => disputeText(value, 1000))) return false;
  const seen = new Set();
  for (const position of analysis.positions) {
    if (!disputeExact(position, ['participant', 'position', 'evidence']) || !names.has(position.participant) || seen.has(position.participant)
        || !disputeText(position.position, 2000) || !evidence(position.evidence)) return false;
    seen.add(position.participant);
  }
  const assessment = analysis.assessment;
  return disputeExact(assessment, ['conclusion', 'better_supported', 'evidence']) && disputeText(assessment.conclusion, 3000)
    && (names.has(assessment.better_supported) || ['neither', 'unclear'].includes(assessment.better_supported))
    && evidence(assessment.evidence) && [...JSON.stringify(analysis)].length <= 16000;
}
function disputeServiceUrl(env) {
  const raw = String(env.TAKT_AI_SERVICE_URL || '').trim();
  if (String(env.TAKT_AI_SERVICE_TOKEN || '').trim().length < 32) return null;
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.search || url.hash || !['', '/'].includes(url.pathname)) return null;
    const allowed = String(env.TAKT_AI_SERVICE_ALLOWED_HOSTS || '').split(',').map(host => host.trim().toLowerCase());
    if (!(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
        && !(url.protocol === 'https:' && (!url.port || url.port === '443') && allowed.includes(url.hostname))) return null;
    return raw.replace(/\/$/, '');
  } catch { return null; }
}
async function readDisputeJson(message) {
  if (Number(message.headers.get('content-length') || 0) > DISPUTE_MAX_BYTES) throw new Error('AI_PAYLOAD_TOO_LARGE');
  const reader = message.body?.getReader();
  if (!reader) throw new Error('AI_BAD_PACKET');
  let length = 0; const chunks = [];
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      length += value.byteLength;
      if (length > DISPUTE_MAX_BYTES) { await reader.cancel(); throw new Error('AI_PAYLOAD_TOO_LARGE'); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(length); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } finally { reader.releaseLock(); }
}
async function disputeRelay(env, path, packet = null) {
  const base = disputeServiceUrl(env);
  if (!base || !['/status', '/analyze'].includes(path)) throw new Error('AI_UNAVAILABLE');
  const response = await fetch(base + path, {
    method: packet ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(packet ? 50000 : 3000),
    headers: { authorization: `Bearer ${String(env.TAKT_AI_SERVICE_TOKEN).trim()}`, 'content-type': 'application/json' },
    ...(packet ? { body: JSON.stringify(packet) } : {}),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(({ 422: 'AI_REFUSED', 429: 'AI_BUSY', 503: 'AI_UNAVAILABLE', 504: 'AI_TIMEOUT' })[response.status] || 'AI_UPSTREAM_ERROR');
  }
  let result;
  try { result = await readDisputeJson(response); } catch { throw new Error('AI_INVALID_RESPONSE'); }
  if (!packet) return result?.available === true && result?.provider === 'OpenAI';
  if (!disputeExact(result, ['provider', 'analysis']) || result.provider !== 'OpenAI' || !validateDisputeAnalysis(result.analysis, packet)) throw new Error('AI_INVALID_RESPONSE');
  return result;
}
async function disputeConfig(request, env, user) {
  const limit = await consumeRateLimit(env.DB, 'dispute-config', `user:${user.id}`, 20, 60);
  if (!limit.allowed) return rateLimitResponse(limit);
  let available = false;
  if (disputeServiceUrl(env)) { try { available = await disputeRelay(env, '/status'); } catch { /* Configuration check never leaks upstream details. */ } }
  return json({ available, provider: 'OpenAI', max_quotes: 40, privacy_notice: DISPUTE_PRIVACY_NOTICE });
}
async function disputeAnalysis(request, env, user) {
  // Hosted auth is injected by the trusted platform rather than cookie auth.
  // Require JSON and reject cross-site requests, in addition to requireUser above.
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) return json({ code: 'CSRF', error: 'Недопустимый источник запроса' }, 403);
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) return json({ code: 'AI_BAD_PACKET', error: 'Проверьте выбранные реплики и подтверждение отправки.' }, 400);
  try {
    const packet = await readDisputeJson(request);
    if (!validateDisputePacket(packet)) throw new Error('AI_BAD_PACKET');
    if (!disputeServiceUrl(env)) throw new Error('AI_UNAVAILABLE');
    for (const [scope, count, window] of [['dispute-minute', 3, 60], ['dispute-hour', 12, 3600]]) {
      const limit = await consumeRateLimit(env.DB, scope, `user:${user.id}`, count, window);
      if (!limit.allowed) return rateLimitResponse(limit);
    }
    return json(await disputeRelay(env, '/analyze', packet));
  } catch (error) {
    const codes = {
      AI_BAD_PACKET: [400, 'Проверьте выбранные реплики и подтверждение отправки.'], AI_PAYLOAD_TOO_LARGE: [413, 'Выбранный фрагмент слишком большой.'],
      AI_UNAVAILABLE: [503, 'Облачный разбор ещё не подключён.'], AI_REFUSED: [422, 'Модель не смогла разобрать эту ситуацию.'],
      AI_BUSY: [429, 'Разбор занят. Попробуйте чуть позже.'], AI_TIMEOUT: [504, 'Разбор не успел завершиться. Повторите вручную.'],
      AI_INVALID_RESPONSE: [502, 'Модель вернула неполный разбор. Повторите вручную.'],
    };
    const code = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'AI_TIMEOUT'
      : codes[error?.message] ? error.message : error instanceof SyntaxError ? 'AI_BAD_PACKET' : 'AI_UPSTREAM_ERROR';
    const [status, message] = codes[code] || [502, 'Сервис разбора временно недоступен.'];
    return json({ code, error: message }, status);
  }
}
// End dispute analysis gateway.

async function requireUser(request, db) {
  const user = await currentUser(request, db);
  if (!user) return json({ error: 'Войдите, чтобы открыть Такт', code: 'AUTH_REQUIRED', hosted_auth: true }, 401);
  const deviceId = String(request.headers.get('x-takt-device-id') || '');
  if (deviceId) {
    const session = await db.prepare('SELECT revoked_at FROM app_sessions WHERE id = ? AND user_id = ?').bind(deviceId, user.id).first();
    if (session?.revoked_at) return json({ error: 'Этот сеанс завершён', code: 'SESSION_REVOKED', hosted_auth: true }, 401);
    await touchSession(request, db, user);
  }
  return user;
}

const validDeviceId = (value) => /^[a-zA-Z0-9_-]{16,80}$/.test(value);

async function touchSession(request, db, user, renew = false) {
  const id = String(request.headers.get('x-takt-device-id') || '');
  if (!validDeviceId(id)) return null;
  const now = new Date().toISOString();
  const label = String(request.headers.get('x-takt-device-label') || 'Браузер').trim().slice(0, 80) || 'Браузер';
  const publicKey = String(request.headers.get('x-takt-device-key') || '').trim().slice(0, 2000);
  const existing = await db.prepare('SELECT revoked_at FROM app_sessions WHERE id = ? AND user_id = ?').bind(id, user.id).first();
  if (existing?.revoked_at && !renew) return { id, revoked: true };
  await db.prepare(`
    INSERT INTO app_sessions (id, user_id, label, public_key, created_at, last_seen, revoked_at)
    VALUES (?, ?, ?, ?, ?, ?, NULL)
    ON CONFLICT(id) DO UPDATE SET label = excluded.label, public_key = excluded.public_key,
      last_seen = excluded.last_seen, revoked_at = NULL
  `).bind(id, user.id, label, publicKey, now, now).run();
  return { id, revoked: false };
}

async function chatSummaryBatch(db, chats, userId) {
  const result = { attachments: new Map(), peers: new Map(), online: new Map(), notification_modes: new Map() };
  // Stay below D1's parameter limit, including the presence/block bindings.
  for (let offset = 0; offset < chats.length; offset += 80) {
    const batch = chats.slice(offset, offset + 80), ids = batch.map((chat) => chat.id);
    const placeholders = ids.map(() => '?').join(',');
    const messageIds = batch.map((chat) => chat.last_message_id).filter(Boolean);
    if (messageIds.length) {
      const attachments = await db.prepare(`SELECT * FROM (
        SELECT link.message_id, a.*, COUNT(*) OVER (PARTITION BY link.message_id) AS attachment_count,
          ROW_NUMBER() OVER (PARTITION BY link.message_id ORDER BY link.position, a.id) AS position_rank
        FROM message_attachments link JOIN attachments a ON a.id=link.attachment_id
        WHERE link.message_id IN (${messageIds.map(() => '?').join(',')})
      ) WHERE position_rank=1`).bind(...messageIds).all();
      attachments.results.forEach((row) => result.attachments.set(Number(row.message_id), row));
    }
    const peers = await db.prepare(`SELECT cm.chat_id, u.*,
      EXISTS(SELECT 1 FROM user_presence_sessions p WHERE p.user_id=u.id AND p.active_until>?) AS online,
      EXISTS(SELECT 1 FROM user_blocks b WHERE b.blocker_id=? AND b.blocked_id=u.id) AS blocked_by_me,
      EXISTS(SELECT 1 FROM user_blocks b WHERE b.blocker_id=u.id AND b.blocked_id=?) AS blocked_me
      FROM chat_members cm JOIN chats c ON c.id=cm.chat_id AND c.kind='direct' JOIN users u ON u.id=cm.user_id
      WHERE cm.chat_id IN (${placeholders}) AND u.id != ? ORDER BY cm.chat_id,u.id`
    ).bind(presenceNow(), userId, userId, ...ids, userId).all();
    peers.results.forEach((row) => { if (!result.peers.has(Number(row.chat_id))) result.peers.set(Number(row.chat_id), row); });
    const online = await db.prepare(`SELECT c.id AS chat_id, preference.mode AS notification_mode,
      (SELECT COUNT(DISTINCT cm.user_id) FROM chat_members cm
        WHERE cm.chat_id=c.id AND cm.removed_at IS NULL AND EXISTS (
          SELECT 1 FROM user_presence_sessions p WHERE p.user_id=cm.user_id AND p.active_until>?
        )) AS total FROM chats c
      LEFT JOIN chat_notification_settings preference ON preference.chat_id=c.id AND preference.user_id=?
      WHERE c.id IN (${placeholders})`).bind(presenceNow(), userId, ...ids).all();
    online.results.forEach((row) => {
      result.online.set(Number(row.chat_id), row);
      result.notification_modes.set(Number(row.chat_id), row.notification_mode);
    });
  }
  return result;
}

async function chatForUser(db, row, userId, summaries = null) {
  const result = { ...row, test_companion: false };
  const feed = automaticFeed(row.feed_key);
  result.feed_key = feed?.key || null;
  result.read_only = Boolean(feed);
  result.source_name = feed?.source_name || null;
  result.source_url = feed?.source_url || null;
  const defaultNotificationMode = feed ? 'muted' : 'all';
  result.notification_mode = summaries
    ? summaries.notification_modes.get(Number(row.id)) || defaultNotificationMode
    : (await db.prepare('SELECT mode FROM chat_notification_settings WHERE user_id = ? AND chat_id = ?')
      .bind(userId, row.id).first())?.mode || defaultNotificationMode;
  result.saved = Number(result.saved_owner_id || 0) === Number(userId);
  result.last_attachment = null;
  result.last_attachment_count = 0;
  if (result.last_message_id) {
    const attachment = summaries ? summaries.attachments.get(Number(result.last_message_id)) : await db.prepare(`
      SELECT attachment.id, attachment.original_name, attachment.content_type,
             attachment.size, attachment.kind, attachment.width, attachment.height, attachment.spoiler,
             (SELECT COUNT(*) FROM message_attachments WHERE message_id = ?) AS attachment_count
      FROM message_attachments link
      JOIN attachments attachment ON attachment.id = link.attachment_id
      WHERE link.message_id = ?
      ORDER BY link.position, attachment.id LIMIT 1
    `).bind(result.last_message_id, result.last_message_id).first();
    if (attachment) {
      result.last_attachment = {
        id: attachment.id,
        name: attachment.original_name,
        content_type: attachment.content_type,
        size: attachment.size,
        kind: attachment.kind,
        width: attachment.width || null,
        height: attachment.height || null, spoiler: Boolean(attachment.spoiler),
        url: `/api/attachments/${attachment.id}`,
      };
      result.last_attachment_count = Number(attachment.attachment_count || 1);
    }
  }
  const previewLabel = systemEventLabel(result.last_message, userId);
  const previewMedia = providerMediaFromBody(result.last_message);
  result.last_media = previewMedia;
  if (previewLabel) result.last_message = previewLabel;
  else if (previewMedia) result.last_message = previewMedia.kind === 'sticker' ? 'Стикер' : 'GIF';
  if (result.saved) {
    result.title = 'Избранное';
    result.avatar = '★';
    result.online = false;
    result.member_count = 1;
  } else if (result.kind === 'direct') {
    const other = summaries ? summaries.peers.get(Number(result.id)) : await db.prepare('SELECT u.id, u.username, u.display_name, u.avatar, u.bio, u.platform_user_id, u.last_seen FROM users u JOIN chat_members cm ON cm.user_id = u.id WHERE cm.chat_id = ? AND u.id != ? LIMIT 1').bind(result.id, userId).first();
    if (other) {
      result.title = other.display_name;
      result.avatar = other.avatar;
      result.test_companion = other.platform_user_id === TEST_COMPANION_PLATFORM_ID;
      result.peer_user_id = other.id;
      result.peer_username = other.username;
      result.peer_bio = other.bio || '';
      result.last_seen = other.last_seen || null;
      const presence = summaries ? other.online : await db.prepare('SELECT 1 AS ok FROM user_presence_sessions WHERE user_id = ? AND active_until > ? LIMIT 1')
        .bind(other.id, presenceNow()).first();
      result.online = result.test_companion || Boolean(presence);
      Object.assign(result, summaries ? { blocked_by_me: Boolean(other.blocked_by_me), blocked_me: Boolean(other.blocked_me) } : await blockState(db, userId, other.id));
      if (result.blocked_by_me || result.blocked_me) { result.online = false; result.last_seen = null; }
    }
  } else {
    const online = summaries ? summaries.online.get(Number(result.id)) : await db.prepare(`SELECT COUNT(DISTINCT cm.user_id) AS total FROM chat_members cm
      WHERE cm.chat_id = ? AND cm.removed_at IS NULL AND EXISTS (
        SELECT 1 FROM user_presence_sessions presence
        WHERE presence.user_id = cm.user_id AND presence.active_until > ?
      )`).bind(result.id, presenceNow()).first();
    result.online_count = Number(online?.total || 0);
  }
  return result;
}

const messageSql = (where) => `
  SELECT m.*, u.username, u.display_name, u.avatar, u.bio, u.last_seen, u.platform_user_id AS sender_platform_user_id,
         EXISTS(SELECT 1 FROM user_presence_sessions presence WHERE presence.user_id = u.id AND presence.active_until > CAST(strftime('%s', 'now') AS INTEGER)) AS sender_online,
         a.original_name, a.content_type,
         a.size AS attachment_size, a.kind AS attachment_kind,
         a.width AS attachment_width, a.height AS attachment_height, a.spoiler AS attachment_spoiler,
         quoted.body AS reply_body, quoted.deleted_at AS reply_deleted_at,
         quoted_sender.display_name AS reply_sender,
         quoted.attachment_id AS reply_attachment_id,
         quoted_attachment.original_name AS reply_original_name,
         quoted_attachment.content_type AS reply_content_type,
         quoted_attachment.size AS reply_attachment_size,
         quoted_attachment.kind AS reply_attachment_kind,
         quoted_attachment.width AS reply_attachment_width,
         quoted_attachment.height AS reply_attachment_height, quoted_attachment.spoiler AS reply_attachment_spoiler,
         forwarded_sender.display_name AS forwarded_sender,
         COALESCE((
           SELECT json_group_array(json_object(
             'id', grouped.id, 'name', grouped.original_name,
             'content_type', grouped.content_type, 'size', grouped.size,
             'kind', grouped.kind, 'width', grouped.width, 'height', grouped.height, 'spoiler', grouped.spoiler
           ))
           FROM (
             SELECT grouped_attachment.*
             FROM message_attachments grouped_link
             JOIN attachments grouped_attachment ON grouped_attachment.id = grouped_link.attachment_id
             WHERE grouped_link.message_id = m.id
             ORDER BY grouped_link.position, grouped_attachment.id
           ) AS grouped
         ), '[]') AS attachments_json,
         COALESCE((
           SELECT json_group_array(json_object(
             'id', grouped.id, 'name', grouped.original_name,
             'content_type', grouped.content_type, 'size', grouped.size,
             'kind', grouped.kind, 'width', grouped.width, 'height', grouped.height, 'spoiler', grouped.spoiler
           ))
           FROM (
             SELECT grouped_attachment.*
             FROM message_attachments grouped_link
             JOIN attachments grouped_attachment ON grouped_attachment.id = grouped_link.attachment_id
             WHERE grouped_link.message_id = quoted.id
             ORDER BY grouped_link.position, grouped_attachment.id
           ) AS grouped
         ), '[]') AS reply_attachments_json,
         COALESCE((SELECT json_group_array(json_object('emoji', r.emoji, 'user_id', r.user_id, 'display_name', reactor.display_name, 'avatar', reactor.avatar))
                   FROM message_reactions r JOIN users reactor ON reactor.id = r.user_id WHERE r.message_id = m.id), '[]') AS reactions_json
  FROM messages m JOIN users u ON u.id = m.sender_id
  LEFT JOIN attachments a ON a.id = m.attachment_id
  LEFT JOIN messages quoted ON quoted.id = m.reply_to_id
  LEFT JOIN users quoted_sender ON quoted_sender.id = quoted.sender_id
  LEFT JOIN attachments quoted_attachment ON quoted_attachment.id = quoted.attachment_id
  LEFT JOIN messages forwarded ON forwarded.id = m.forwarded_from_id
  LEFT JOIN users forwarded_sender ON forwarded_sender.id = forwarded.sender_id
  WHERE ${where}`;

const messageJson = (row, userId) => {
  let rawReactions = [];
  try { rawReactions = JSON.parse(row.reactions_json || '[]'); } catch { rawReactions = []; }
  let rawAttachments = [];
  try { rawAttachments = JSON.parse(row.attachments_json || '[]'); } catch { rawAttachments = []; }
  let rawReplyAttachments = [];
  try { rawReplyAttachments = JSON.parse(row.reply_attachments_json || '[]'); } catch { rawReplyAttachments = []; }
  const reactionMap = new Map();
  rawReactions.forEach((reaction) => {
    const current = reactionMap.get(reaction.emoji) || { emoji: reaction.emoji, count: 0, mine: false, users: [] };
    current.users.push({ id: Number(reaction.user_id), display_name: reaction.display_name || '', avatar: reaction.avatar || '' });
    current.count += 1;
    current.mine ||= reaction.user_id === userId;
    reactionMap.set(reaction.emoji, current);
  });
  const media = row.deleted_at ? null : providerMediaFromBody(row.body);
  const replyMedia = row.reply_to_id && !row.reply_deleted_at ? providerMediaFromBody(row.reply_body) : null;
  const attachments = row.deleted_at ? [] : rawAttachments
    .filter((attachment) => attachment && attachment.id)
    .map((attachment) => ({
      id: attachment.id,
      name: attachment.name || 'Вложение',
      content_type: attachment.content_type || 'application/octet-stream',
      size: attachment.size || 0,
      kind: attachment.kind || 'file',
      width: attachment.width || null,
      height: attachment.height || null, spoiler: Boolean(attachment.spoiler),
      url: `/api/attachments/${attachment.id}`,
    }));
  if (!row.deleted_at && !attachments.length && row.attachment_id) attachments.push({
    id: row.attachment_id,
    name: row.original_name,
    content_type: row.content_type,
    size: row.attachment_size,
    kind: row.attachment_kind,
    width: row.attachment_width || null,
    height: row.attachment_height || null, spoiler: Boolean(row.attachment_spoiler),
    url: `/api/attachments/${row.attachment_id}`,
  });
  const replyAttachments = row.reply_to_id && !row.reply_deleted_at ? rawReplyAttachments
    .filter((attachment) => attachment && attachment.id)
    .map((attachment) => ({
      id: attachment.id,
      name: attachment.name || 'Вложение',
      content_type: attachment.content_type || 'application/octet-stream',
      size: attachment.size || 0,
      kind: attachment.kind || 'file',
      width: attachment.width || null,
      height: attachment.height || null, spoiler: Boolean(attachment.spoiler),
      url: `/api/attachments/${attachment.id}`,
    })) : [];
  if (row.reply_to_id && !row.reply_deleted_at && !replyAttachments.length && row.reply_attachment_id) replyAttachments.push({
    id: row.reply_attachment_id,
    name: row.reply_original_name || 'Вложение',
    content_type: row.reply_content_type || 'application/octet-stream',
    size: row.reply_attachment_size || 0,
    kind: row.reply_attachment_kind || 'file',
    width: row.reply_attachment_width || null,
    height: row.reply_attachment_height || null, spoiler: Boolean(row.reply_attachment_spoiler),
    url: `/api/attachments/${row.reply_attachment_id}`,
  });
  return ({
  id: row.id,
  chat_id: row.chat_id,
  body: row.deleted_at ? '' : (media ? (media.kind === 'sticker' ? 'Стикер' : 'GIF') : row.body),
  kind: row.kind,
  reply_to_id: row.reply_to_id,
  created_at: row.created_at,
  delivered_at: row.delivered_at,
  read_at: row.read_at,
  edited_at: row.edited_at,
  deleted_at: row.deleted_at,
  deleted: Boolean(row.deleted_at),
  transcript: row.deleted_at ? '' : (row.transcript || ''),
  mine: row.sender_id === userId,
  sender_id: row.sender_id,
  sender: row.display_name,
  username: row.username,
  bio: row.bio || '',
  last_seen: row.last_seen || null,
  online: row.sender_platform_user_id === TEST_COMPANION_PLATFORM_ID || Boolean(row.sender_online),
  avatar: row.avatar,
  client_id: row.client_id || null,
  forward: row.forwarded_from_id ? { id: row.forwarded_from_id, sender: row.forwarded_sender } : null,
  reply: row.reply_to_id && !row.reply_deleted_at ? {
    id: row.reply_to_id,
    ...(row.reply_quote ? {quote: row.reply_quote} : {}),
    body: replyMedia ? (replyMedia.kind === 'sticker' ? 'Стикер' : 'GIF') : row.reply_body,
    sender: row.reply_sender,
    attachment: replyAttachments[0] || null,
    attachments: replyAttachments,
    media: replyMedia,
  } : null,
  media,
  attachment: attachments[0] || null,
  attachments,
  reactions: [...reactionMap.values()],
  });
};

async function pinnedMessagesForChat(db, chatId, userId) {
  const pins = await db.prepare(`
    SELECT pinned.message_id, pinned.pinned_by, pinned.pinned_at
    FROM chat_pinned_messages pinned
    JOIN messages ON messages.id = pinned.message_id AND messages.chat_id = pinned.chat_id
    WHERE pinned.chat_id = ? AND messages.deleted_at IS NULL
    ORDER BY pinned.pinned_at DESC, pinned.message_id DESC LIMIT 50
  `).bind(chatId).all();
  if (!pins.results.length) return [];
  const placeholders = pins.results.map(() => '?').join(',');
  const rows = await db.prepare(messageSql(`m.id IN (${placeholders})`))
    .bind(...pins.results.map((pin) => pin.message_id)).all();
  const byId = new Map(rows.results.map((row) => [Number(row.id), messageJson(row, userId)]));
  return pins.results.flatMap((pin) => {
    const message = byId.get(Number(pin.message_id));
    return message ? [{ ...message, pinned_by: pin.pinned_by, pinned_at: pin.pinned_at }] : [];
  });
}

async function isMember(db, chatId, userId) {
  return Boolean(await db.prepare('SELECT 1 AS ok FROM chat_members WHERE chat_id = ? AND user_id = ? AND trashed_at IS NULL AND removed_at IS NULL').bind(chatId, userId).first());
}

async function blockState(db, userId, peerId) {
  const rows = await db.prepare(`
    SELECT blocker_id, blocked_id FROM user_blocks
    WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)
  `).bind(userId, peerId, peerId, userId).all();
  return {
    blocked_by_me: rows.results.some((row) => Number(row.blocker_id) === Number(userId)),
    blocked_me: rows.results.some((row) => Number(row.blocker_id) === Number(peerId)),
  };
}

async function directChatBlock(db, chatId, userId) {
  const chat = await db.prepare('SELECT kind FROM chats WHERE id = ?').bind(chatId).first();
  if (!chat || chat.kind !== 'direct') return null;
  const peer = await db.prepare('SELECT user_id FROM chat_members WHERE chat_id = ? AND user_id != ? AND removed_at IS NULL LIMIT 1').bind(chatId, userId).first();
  return peer ? blockState(db, userId, peer.user_id) : null;
}

async function blockedResponse(db, chatId, userId) {
  const state = await directChatBlock(db, chatId, userId);
  return state && (state.blocked_by_me || state.blocked_me)
    ? json({ error: 'Переписка недоступна из-за блокировки', code: 'USER_BLOCKED', ...state }, 409)
    : null;
}

async function memberRole(db, chatId, userId) {
  return db.prepare('SELECT role FROM chat_members WHERE chat_id = ? AND user_id = ? AND trashed_at IS NULL AND removed_at IS NULL').bind(chatId, userId).first();
}

async function isGroupAdmin(db, chatId, userId) {
  return Boolean(await db.prepare(`
    SELECT 1 AS ok FROM chat_members members JOIN chats ON chats.id = members.chat_id
    WHERE members.chat_id = ? AND members.user_id = ? AND members.role = 'admin'
      AND members.trashed_at IS NULL AND members.removed_at IS NULL AND chats.kind = 'group'
  `).bind(chatId, userId).first());
}

const eventPayload = (value) => {
  const serialized = JSON.stringify(value || {});
  if (serialized.length <= 12000) return serialized;
  if (value.action === 'draft-changed') return JSON.stringify({action:'draft-changed',requires_history:true,
    reply_to_id:value.reply_to_id ?? null,updated_at:value.updated_at});
  const compact = { requires_history: true };
  const textFields = new Set(['sender', 'body', 'kind', 'avatar_url', 'action', 'call_id', 'status', 'mode', 'client_id']);
  for (const key of ['message_id', 'sender_id', 'user_id', 'reply_to_id', ...textFields,
    'attachments_updated', 'initiator_id', 'signal_id', 'mentioned']) {
    const field = value[key];
    if (typeof field === 'string' && textFields.has(key)) compact[key] = field.slice(0, key === 'client_id' ? 80 : 200);
    else if (typeof field === 'number' || typeof field === 'boolean' || field === null) compact[key] = field;
  }
  return JSON.stringify(compact);
};

async function chatEventStatements(db, chatId, kind, payload = {}, excludedUserId = null, pendingMessageId = null, mentionsBody = null) {
  const members = await db.prepare(mentionsBody === null
    ? 'SELECT user_id FROM chat_members WHERE chat_id = ? AND trashed_at IS NULL AND removed_at IS NULL'
    : `SELECT cm.user_id, u.username FROM chat_members cm JOIN users u ON u.id=cm.user_id
      WHERE cm.chat_id = ? AND cm.trashed_at IS NULL AND cm.removed_at IS NULL`).bind(chatId).all();
  const now = new Date().toISOString();
  const targets = members.results.filter((member) => excludedUserId === null || member.user_id !== excludedUserId);
  return targets.map((member) => {
    const serialized = eventPayload(mentionsBody === null ? payload : { ...payload, mentioned: mentionsUsername(mentionsBody, member.username) });
    return pendingMessageId === null
    ? db.prepare('INSERT INTO realtime_events (user_id, chat_id, kind, payload, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(member.user_id, chatId, kind, serialized, now)
    : db.prepare(`INSERT INTO realtime_events (user_id, chat_id, kind, payload, created_at)
      SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM message_fanout_pending WHERE message_id = ?)`)
      .bind(member.user_id, chatId, kind, serialized, now, pendingMessageId);
  });
}

async function pinnedMessages(db, chatId, user) {
  if (!await isMember(db, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
  return json({ pinned_messages: await pinnedMessagesForChat(db, chatId, user.id) });
}

async function emitChatEvent(db, chatId, kind, payload = {}, excludedUserId = null) {
  const statements = await chatEventStatements(db, chatId, kind, payload, excludedUserId);
  if (statements.length) await db.batch(statements);
}

async function emitDraftEvent(db, chatId, userId, body = '', replyToId = null, replyQuote = '') {
  const now = new Date().toISOString();
  const result = await db.prepare("INSERT INTO realtime_events (user_id, chat_id, kind, payload, created_at) VALUES (?, ?, 'chat', ?, ?)")
    .bind(userId, chatId, eventPayload({ action: 'draft-changed', body, reply_to_id: replyToId, reply_quote: replyQuote, updated_at: now }), now).run();
  return Number(result.meta.last_row_id);
}

async function emitPresenceEvent(db, user, online = true) {
  const memberships = await db.prepare(`
    SELECT other.user_id, other.chat_id FROM chat_members mine
    JOIN chat_members other ON other.chat_id = mine.chat_id AND other.user_id != mine.user_id
    WHERE mine.user_id = ? AND mine.trashed_at IS NULL AND mine.removed_at IS NULL
      AND other.trashed_at IS NULL AND other.removed_at IS NULL AND NOT EXISTS (SELECT 1 FROM user_blocks b
        WHERE (b.blocker_id = mine.user_id AND b.blocked_id = other.user_id)
           OR (b.blocked_id = mine.user_id AND b.blocker_id = other.user_id))
  `).bind(user.id).all();
  if (!memberships.results.length) return;
  const now = new Date().toISOString();
  const payload = eventPayload({ user_id: user.id, name: user.display_name, online, last_seen: now });
  await db.batch(memberships.results.map((membership) => db.prepare(
    'INSERT INTO realtime_events (user_id, chat_id, kind, payload, created_at) VALUES (?, ?, ?, ?, ?)'
  ).bind(membership.user_id, membership.chat_id, 'presence', payload, now)));
}

async function boundedRealtimeEvents(db, url, user, feedsEnabled = false) {
  const budget = await consumeRateLimit(db, 'events-start', `user:${user.id}`, 480, 60);
  if (!budget.allowed) return rateLimitResponse(budget);
  const now = Date.now(), id = crypto.randomUUID();
  await db.prepare('DELETE FROM realtime_poll_leases WHERE user_id = ? AND expires_at <= ?').bind(user.id, now).run();
  const lease = await db.prepare(`INSERT INTO realtime_poll_leases(id, user_id, expires_at)
    SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM realtime_poll_leases WHERE user_id = ? AND expires_at > ?) < 16`)
    .bind(id, user.id, now + 30000, user.id, now).run();
  if (!lease.meta.changes) return json({error: 'Слишком много одновременных подключений', code: 'RATE_LIMITED'}, 429, {'retry-after': '2'});
  try { return await realtimeEvents(db, url, user, feedsEnabled); }
  finally { await db.prepare('DELETE FROM realtime_poll_leases WHERE id = ?').bind(id).run(); }
}

async function realtimeEvents(db, url, user, feedsEnabled = false) {
  const after = Math.max(0, Number.parseInt(url.searchParams.get('after') || '0', 10) || 0);
  const waitMs = Math.min(25000, Math.max(0, Number.parseInt(url.searchParams.get('wait') || '20000', 10) || 0));
  const deadline = Date.now() + waitMs;
  let rows;
  do {
    rows = await db.prepare(`
      SELECT e.id, e.chat_id, e.kind, e.payload, e.created_at,
        (SELECT c.feed_key FROM chats c WHERE c.id = e.chat_id) AS feed_key,
        EXISTS(SELECT 1 FROM chat_members cm WHERE cm.chat_id = e.chat_id AND cm.user_id = e.user_id
          AND cm.trashed_at IS NULL AND cm.removed_at IS NULL) AS chat_access
      FROM realtime_events e WHERE e.user_id = ? AND e.id > ? ORDER BY e.id LIMIT 100
    `).bind(user.id, after).all();
    if (rows.results.length || Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  } while (true);
  const events = rows.results.filter((row) => feedsEnabled || row.feed_key == null).map((row) => {
    if (row.chat_id != null && row.chat_access === 0) return {
      id: row.id, chat_id: row.chat_id, kind: 'chat', payload: { action: 'access-revoked' }, created_at: row.created_at,
    };
    let payload = {};
    try {
      payload = JSON.parse(row.payload || '{}');
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Invalid event payload');
    } catch {
      return { id: row.id, chat_id: row.chat_id, kind: 'chat',
        payload: { action: 'resync', requires_history: true }, created_at: row.created_at };
    }
    return { id: row.id, chat_id: row.chat_id, kind: row.kind, payload, created_at: row.created_at };
  });
  const deliveredAt = new Date().toISOString();
  const messageIds = [...new Set(events
    .filter((event) => event.kind === 'message' && Number.isInteger(event.payload?.message_id))
    .map((event) => event.payload.message_id))];
  const messageRows = messageIds.length
    ? await db.prepare(`SELECT id, sender_id, chat_id, created_at FROM messages
      WHERE id IN (${messageIds.map(() => '?').join(',')})`).bind(...messageIds).all()
    : { results: [] };
  const messagesById = new Map(messageRows.results.map((row) => [Number(row.id), row]));
  const newlyDelivered = [];
  for (const event of events) {
    if (event.kind !== 'message' || !Number.isInteger(event.payload?.message_id)) continue;
    const sender = messagesById.get(event.payload.message_id);
    if (!sender) continue;
    const updated = await db.prepare('UPDATE messages SET delivered_at = ? WHERE id = ? AND sender_id != ? AND delivered_at IS NULL')
      .bind(deliveredAt, event.payload.message_id, user.id).run();
    if (updated.meta.changes) {
      await db.prepare("INSERT INTO realtime_events (user_id, chat_id, kind, payload, created_at) VALUES (?, ?, 'delivery', ?, ?)")
        .bind(sender.sender_id, sender.chat_id, eventPayload({ message_id: event.payload.message_id, delivered_at: deliveredAt }), deliveredAt).run();
      newlyDelivered.push(sender);
    }
  }
  if (newlyDelivered.length) await recordDeliveryLatencyBatch(db, newlyDelivered, deliveredAt);
  const latest = await db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM realtime_events WHERE user_id = ?').bind(user.id).first();
  return json({ events, cursor: rows.results.at(-1)?.id || after, latest_cursor: Number(latest?.id || 0), connected: true });
}

async function updatePresence(request, db, user) {
  const payload = await request.json().catch(() => ({}));
  const active = payload.active !== false;
  const rawPresenceId = String(payload.presence_id || request.headers.get('x-takt-device-id') || 'legacy').trim().slice(0, 96);
  if (!/^[A-Za-z0-9._:-]{1,96}$/.test(rawPresenceId)) return json({ error: 'Некорректный идентификатор присутствия' }, 400);
  const nowEpoch = presenceNow();
  await db.prepare('DELETE FROM user_presence_sessions WHERE active_until <= ?').bind(nowEpoch).run();
  const previous = await db.prepare('SELECT 1 AS ok FROM user_presence_sessions WHERE user_id = ? AND active_until > ? LIMIT 1')
    .bind(user.id, nowEpoch).first();
  const now = new Date().toISOString();
  await db.prepare('UPDATE users SET last_seen = ? WHERE id = ?').bind(now, user.id).run();
  if (active) {
    await db.prepare(`INSERT INTO user_presence_sessions (user_id, presence_id, active_until, last_seen) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id, presence_id) DO UPDATE SET active_until = excluded.active_until, last_seen = excluded.last_seen`)
      .bind(user.id, rawPresenceId, nowEpoch + 45, now).run();
  } else {
    await db.prepare('DELETE FROM user_presence_sessions WHERE user_id = ? AND presence_id = ?').bind(user.id, rawPresenceId).run();
  }
  const current = await db.prepare('SELECT 1 AS ok FROM user_presence_sessions WHERE user_id = ? AND active_until > ? LIMIT 1')
    .bind(user.id, nowEpoch).first();
  const online = Boolean(current);
  if (online !== Boolean(previous)) await emitPresenceEvent(db, user, online);
  return json({ ok: true, online, last_seen: now });
}

async function updateTyping(request, db, chatId, user) {
  if (!await isMember(db, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
  const blocked = await blockedResponse(db, chatId, user.id);
  if (blocked) return blocked;
  const payload = await request.json().catch(() => ({}));
  const typing = Boolean(payload.typing);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 6500).toISOString();
  if (typing) {
    await db.prepare(`
      INSERT INTO chat_typing_state (chat_id, user_id, expires_at) VALUES (?, ?, ?)
      ON CONFLICT(chat_id, user_id) DO UPDATE SET expires_at = excluded.expires_at
    `).bind(chatId, user.id, expiresAt).run();
  } else {
    await db.prepare('DELETE FROM chat_typing_state WHERE chat_id = ? AND user_id = ?').bind(chatId, user.id).run();
  }
  await emitChatEvent(db, chatId, 'typing', {
    user_id: user.id, name: user.display_name, typing, expires_at: typing ? expiresAt : now.toISOString(),
  }, user.id);
  return json({ ok: true, typing, expires_at: typing ? expiresAt : null });
}

async function notifyMembers(db, chatId, messageId, senderId, createdAt) {
  const inboxStatement = db.prepare(`
    INSERT INTO inbox_items (user_id, chat_id, message_id, kind, status, created_at)
    SELECT cm.user_id, ?, ?, 'reply', 'active', ?
    FROM chat_members cm
    JOIN chats c ON c.id = cm.chat_id
    JOIN users recipient ON recipient.id = cm.user_id
    JOIN messages incoming ON incoming.id = ?
    LEFT JOIN messages quoted ON quoted.id = incoming.reply_to_id
    WHERE cm.chat_id = ? AND cm.user_id != ? AND cm.trashed_at IS NULL AND cm.removed_at IS NULL
      AND EXISTS (SELECT 1 FROM message_fanout_pending WHERE message_id = ?)
      AND NOT EXISTS (
        SELECT 1 FROM chat_read_state read_state
        WHERE read_state.chat_id = cm.chat_id AND read_state.user_id = cm.user_id
          AND read_state.last_read_message_id >= ?
      )
      AND (
        c.feed_key IS NULL AND (c.kind = 'direct'
          OR quoted.sender_id = cm.user_id
          OR instr(lower(incoming.body), '@' || lower(recipient.username)) > 0)
      )
    ON CONFLICT(user_id, chat_id) WHERE status = 'active'
    DO UPDATE SET message_id = excluded.message_id, kind = excluded.kind,
                  created_at = excluded.created_at, remind_at = NULL, note = ''
  `).bind(chatId, messageId, createdAt, messageId, chatId, senderId, messageId, messageId);
  const sender = await db.prepare('SELECT display_name FROM users WHERE id = ?').bind(senderId).first();
  const message = await db.prepare(messageSql('m.id = ?')).bind(messageId).first();
  const serialized = message ? messageJson(message, senderId) : null;
  const media = providerMediaFromBody(message?.body || '');
  const messageLabel = systemEventLabel(message?.body || '');
  const events = await chatEventStatements(db, chatId, 'message', {
    message_id: messageId,
    sender_id: senderId,
    client_id: serialized?.client_id || null,
    sender: sender?.display_name || '',
    body: messageLabel || (media ? (media.kind === 'sticker' ? 'Стикер' : 'GIF') : messagePreviewSlice(message?.body)),
    kind: serialized?.kind || 'text',
    avatar: serialized?.avatar || '',
    attachment: serialized?.attachment || null,
    attachments: serialized?.attachments || [],
    media: serialized?.media || media,
    ...(serialized?.reply ? { reply_to_id: serialized.reply.id, reply: {
      id: serialized.reply.id, sender: String(serialized.reply.sender || ''),
      quote: String(serialized.reply.quote || ''),
      body: messagePreviewSlice(serialized.reply.body),
      attachment: serialized.reply.attachment, attachments: serialized.reply.attachments || [],
      media: serialized.reply.media,
    } } : {}),
  }, null, messageId, String(message?.body || ''));
  await db.batch([
    inboxStatement,
    ...events,
    db.prepare('DELETE FROM message_fanout_pending WHERE message_id = ?').bind(messageId),
  ]);
}

async function repairPendingMessageFanout(db, message) {
  if (!message) return false;
  const pending = await db.prepare('SELECT created_at FROM message_fanout_pending WHERE message_id = ?').bind(message.id).first();
  if (!pending) return false;
  await notifyMembers(db, message.chat_id, message.id, message.sender_id, pending.created_at);
  return true;
}

async function ensureSavedChat(db, userId) {
  let saved = await db.prepare('SELECT id FROM chats WHERE saved_owner_id = ?').bind(userId).first();
  if (!saved) {
    const now = new Date().toISOString();
    await db.prepare(`INSERT OR IGNORE INTO chats
      (title, kind, avatar, accent, saved_owner_id, created_at)
      VALUES ('Избранное', 'direct', '★', 'lilac', ?, ?)`
    ).bind(userId, now).run();
    saved = await db.prepare('SELECT id FROM chats WHERE saved_owner_id = ?').bind(userId).first();
  }
  if (!saved) throw new Error('saved chat creation failed');
  await db.prepare(`INSERT INTO chat_members (chat_id, user_id, role, joined_at, trashed_at, removed_at)
    VALUES (?, ?, 'admin', ?, NULL, NULL)
    ON CONFLICT(chat_id, user_id) DO UPDATE SET role='admin', trashed_at=NULL, removed_at=NULL`
  ).bind(saved.id, userId, new Date().toISOString()).run();
  return Number(saved.id);
}

async function ensureTestCompanion(db, user) {
  let companion = await db.prepare('SELECT id FROM users WHERE platform_user_id = ?').bind(TEST_COMPANION_PLATFORM_ID).first();
  if (!companion) {
    const now = new Date().toISOString();
    await db.prepare(`
      INSERT OR IGNORE INTO users
        (username, display_name, avatar, platform_user_id, bio, last_seen, created_at)
      VALUES (?, ?, 'М', ?, 'Тестовый собеседник', ?, ?)
    `).bind(TEST_COMPANION_USERNAME, TEST_COMPANION_NAME, TEST_COMPANION_PLATFORM_ID, now, now).run();
    companion = await db.prepare('SELECT id FROM users WHERE platform_user_id = ?').bind(TEST_COMPANION_PLATFORM_ID).first();
    if (!companion) {
      await db.prepare(`
        INSERT INTO users
          (username, display_name, avatar, platform_user_id, bio, last_seen, created_at)
        VALUES (?, ?, 'М', ?, 'Тестовый собеседник', ?, ?)
      `).bind(`${TEST_COMPANION_USERNAME}_${crypto.randomUUID().slice(0, 6)}`, TEST_COMPANION_NAME, TEST_COMPANION_PLATFORM_ID, now, now).run();
      companion = await db.prepare('SELECT id FROM users WHERE platform_user_id = ?').bind(TEST_COMPANION_PLATFORM_ID).first();
    }
  }
  const existing = await db.prepare(`
    SELECT c.id FROM chats c
    JOIN chat_members viewer ON viewer.chat_id = c.id AND viewer.user_id = ? AND viewer.removed_at IS NULL
    JOIN chat_members bot ON bot.chat_id = c.id AND bot.user_id = ? AND bot.removed_at IS NULL
    WHERE c.kind = 'direct'
      AND (SELECT COUNT(*) FROM chat_members WHERE chat_id = c.id AND removed_at IS NULL) = 2
    LIMIT 1
  `).bind(user.id, companion.id).first();
  if (existing) return existing.id;

  const now = new Date().toISOString();
  const chat = await db.prepare("INSERT INTO chats (title, kind, avatar, accent, created_at) VALUES ('Личный диалог', 'direct', 'М', 'mint', ?)").bind(now).run();
  const chatId = chat.meta.last_row_id;
  await db.batch([
    db.prepare("INSERT INTO chat_members (chat_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").bind(chatId, user.id, now),
    db.prepare("INSERT INTO chat_members (chat_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").bind(chatId, companion.id, now),
  ]);
  const greeting = await db.prepare("INSERT INTO messages (chat_id, sender_id, body, kind, created_at) VALUES (?, ?, ?, 'text', ?)")
    .bind(chatId, companion.id, TEST_COMPANION_GREETING, now).run();
  await db.prepare("INSERT INTO inbox_items (user_id, chat_id, message_id, kind, status, created_at) VALUES (?, ?, ?, 'reply', 'active', ?)")
    .bind(user.id, chatId, greeting.meta.last_row_id, now).run();
  await db.prepare('DELETE FROM message_fanout_pending WHERE message_id = ?').bind(greeting.meta.last_row_id).run();
  return chatId;
}

async function respondAsTestCompanion(db, chatId, senderId, messageId, body) {
  const companion = await db.prepare(`
    SELECT u.id FROM users u JOIN chat_members cm ON cm.user_id = u.id
    WHERE cm.chat_id = ? AND u.platform_user_id = ? LIMIT 1
  `).bind(chatId, TEST_COMPANION_PLATFORM_ID).first();
  if (!companion || companion.id === senderId) return null;
  const readAt = new Date().toISOString();
  await db.prepare('UPDATE messages SET delivered_at = COALESCE(delivered_at, ?), read_at = ? WHERE id = ?').bind(readAt, readAt, messageId).run();
  const replyBody = String(body).includes('?')
    ? 'Прочитала вопрос. Сообщение дошло — отвечаю сразу, чтобы проверить диалог.'
    : 'Прочитала. Сообщение дошло — отвечаю сразу, чтобы проверить диалог.';
  const reply = await db.prepare("INSERT INTO messages (chat_id, sender_id, body, kind, reply_to_id, created_at) VALUES (?, ?, ?, 'text', ?, ?)")
    .bind(chatId, companion.id, replyBody, messageId, readAt).run();
  await notifyMembers(db, chatId, reply.meta.last_row_id, companion.id, readAt);
  await db.prepare('DELETE FROM message_fanout_pending WHERE message_id = ?').bind(messageId).run();
  return reply.meta.last_row_id;
}

async function reactivateDueInbox(db, userId) {
  const prefix = `${NEXT_SESSION_REMINDER_PREFIX}%`;
  const now = new Date().toISOString();
  return db.batch([
    db.prepare(`
      UPDATE inbox_items AS postponed SET status = 'done', remind_at = NULL
      WHERE postponed.user_id = ? AND postponed.status = 'later' AND postponed.remind_at IS NOT NULL
        AND postponed.remind_at NOT LIKE ? AND postponed.remind_at <= ?
        AND EXISTS (SELECT 1 FROM inbox_items active WHERE active.user_id = postponed.user_id
          AND active.chat_id = postponed.chat_id AND active.status = 'active')
    `).bind(userId, prefix, now),
    db.prepare(`
      UPDATE inbox_items SET status = 'active', remind_at = NULL
      WHERE user_id = ? AND status = 'later' AND remind_at IS NOT NULL
        AND remind_at NOT LIKE ? AND remind_at <= ?
    `).bind(userId, prefix, now),
  ]);
}

async function reactivateNextSessionInbox(db, userId) {
  const prefix = `${NEXT_SESSION_REMINDER_PREFIX}%`;
  return db.batch([
    db.prepare(`
      UPDATE inbox_items AS postponed SET status = 'done', remind_at = NULL
      WHERE postponed.user_id = ? AND postponed.status = 'later' AND postponed.remind_at LIKE ?
        AND EXISTS (SELECT 1 FROM inbox_items active WHERE active.user_id = postponed.user_id
          AND active.chat_id = postponed.chat_id AND active.status = 'active')
    `).bind(userId, prefix),
    db.prepare(`
      UPDATE inbox_items SET status = 'active', remind_at = NULL
      WHERE user_id = ? AND status = 'later' AND remind_at LIKE ?
    `).bind(userId, prefix),
  ]);
}

async function state(db, user, feedsEnabled = false) {
  await ensureSavedChat(db, user.id);
  const cursorRow = await db.prepare('SELECT COALESCE(MAX(id), 0) AS cursor FROM realtime_events WHERE user_id = ?').bind(user.id).first();
  await reactivateDueInbox(db, user.id);
  const chats = await db.prepare(`
    SELECT c.id, c.title, c.kind, c.avatar, c.accent, c.muted, c.saved_owner_id, c.feed_key,
           cm.role AS current_role,
           (SELECT COUNT(*) FROM chat_members members WHERE members.chat_id = c.id AND members.removed_at IS NULL) AS member_count,
           m.id AS last_message_id, m.body AS last_message, m.kind AS last_kind, m.created_at AS updated_at,
           m.sender_id AS last_sender_id, last_sender.display_name AS last_sender,
           (SELECT id FROM messages WHERE chat_id = c.id AND sender_id = ? AND deleted_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1) AS last_sent_message_id,
           (SELECT read_at FROM messages WHERE chat_id = c.id AND sender_id = ? AND deleted_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1) AS last_sent_read_at,
           COALESCE((SELECT COUNT(*) FROM inbox_items i WHERE i.chat_id = c.id AND i.user_id = ? AND i.status = 'active'), 0) AS attention_count,
           COALESCE((
             SELECT COUNT(*) FROM messages unread
             WHERE unread.chat_id = c.id AND unread.sender_id != ? AND unread.deleted_at IS NULL
               AND unread.id > COALESCE((
                 SELECT state.last_read_message_id FROM chat_read_state state
                 WHERE state.user_id = ? AND state.chat_id = c.id
               ), 0)
           ), 0) AS unread_count
    FROM chats c JOIN chat_members cm ON cm.chat_id = c.id AND cm.user_id = ?
      AND cm.trashed_at IS NULL AND cm.removed_at IS NULL
      ${feedsEnabled ? '' : 'AND c.feed_key IS NULL'}
    LEFT JOIN messages m ON m.id = (SELECT id FROM messages WHERE chat_id = c.id AND deleted_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1)
    LEFT JOIN users last_sender ON last_sender.id = m.sender_id
    ORDER BY CASE WHEN c.saved_owner_id = ? THEN 0 ELSE 1 END,
             COALESCE(m.created_at, c.created_at) DESC, c.id DESC
  `).bind(user.id, user.id, user.id, user.id, user.id, user.id, user.id).all();
  const inbox = await db.prepare(`
    SELECT i.id, i.chat_id, i.message_id, i.kind, i.status, i.remind_at, i.note,
           c.title, c.avatar, c.accent, m.body, m.created_at
    FROM inbox_items i JOIN chats c ON c.id = i.chat_id
    JOIN chat_members cm ON cm.chat_id = i.chat_id AND cm.user_id = i.user_id
      AND cm.trashed_at IS NULL AND cm.removed_at IS NULL
    LEFT JOIN messages m ON m.id = i.message_id
    WHERE i.user_id = ? AND i.status IN ('active', 'later')
      ${feedsEnabled ? '' : 'AND c.feed_key IS NULL'}
    ORDER BY CASE i.status WHEN 'active' THEN 0 ELSE 1 END, i.created_at DESC, i.id DESC
  `).bind(user.id).all();
  const drafts = await db.prepare(`
    SELECT d.chat_id, d.body, d.reply_to_id, d.reply_quote, d.updated_at,
           quoted.body AS reply_body, quoted.deleted_at AS reply_deleted_at,
           sender.display_name AS reply_sender
    FROM drafts d
    LEFT JOIN messages quoted ON quoted.id = d.reply_to_id
    LEFT JOIN users sender ON sender.id = quoted.sender_id
    WHERE d.user_id = ? AND EXISTS (
      SELECT 1 FROM chat_members cm WHERE cm.chat_id = d.chat_id AND cm.user_id = d.user_id
        AND cm.trashed_at IS NULL AND cm.removed_at IS NULL
    ) ${feedsEnabled ? '' : 'AND d.chat_id IN (SELECT id FROM chats WHERE feed_key IS NULL)'}
    ORDER BY d.updated_at DESC
  `).bind(user.id).all();
  const callRows = await db.prepare(`
    SELECT calls.*, chats.title, chats.kind AS chat_kind, chats.avatar, chats.accent,
           initiator.display_name AS initiator_name
    FROM calls JOIN chats ON chats.id = calls.chat_id
    JOIN chat_members membership ON membership.chat_id = calls.chat_id AND membership.user_id = ?
      AND membership.trashed_at IS NULL AND membership.removed_at IS NULL
    JOIN users initiator ON initiator.id = calls.initiator_id
    ${feedsEnabled ? '' : 'WHERE chats.feed_key IS NULL'}
    ORDER BY calls.created_at DESC LIMIT 25
  `).bind(user.id).all();
  const sessionCount = await db.prepare('SELECT COUNT(*) AS total FROM app_sessions WHERE user_id = ? AND revoked_at IS NULL').bind(user.id).first();
  const appearance = await appearanceForUser(db, user.id);
  const summaries = await chatSummaryBatch(db, chats.results, user.id);
  const chatItems = await Promise.all(chats.results.map((row) => chatForUser(db, row, user.id, summaries)));
  const inboxItems = await Promise.all(inbox.results.map(async (row) => {
    const sourceChat = await db.prepare('SELECT * FROM chats WHERE id = ?').bind(row.chat_id).first();
    const chat = await chatForUser(db, sourceChat, user.id);
    const item = { ...row, title: chat.title, avatar: chat.avatar };
    const itemLabel = systemEventLabel(item.body, user.id);
    const itemMedia = providerMediaFromBody(item.body);
    if (itemLabel) item.body = itemLabel;
    else if (itemMedia) item.body = itemMedia.kind === 'sticker' ? 'Стикер' : 'GIF';
    return item;
  }));
  const callItems = await Promise.all(callRows.results.map(async (row) => {
    const sourceChat = await db.prepare('SELECT * FROM chats WHERE id = ?').bind(row.chat_id).first();
    const chat = await chatForUser(db, sourceChat, user.id);
    return { ...row, title: chat.title, avatar: chat.avatar };
  }));
  const incomingCall = callItems.find((call) => call.status === 'ringing' && call.initiator_id !== user.id) || null;
  return json({
    current_user: user,
    appearance,
    chats: chatItems,
    inbox: inboxItems,
    drafts: drafts.results.map((draft) => ({ ...draft, reply: draft.reply_to_id && !draft.reply_deleted_at ? { id: draft.reply_to_id, body: draft.reply_body, quote: draft.reply_quote || '', media: providerMediaFromBody(draft.reply_body), sender: draft.reply_sender } : null })),
    calls: callItems,
    incoming_call: incomingCall,
    session_count: sessionCount.total,
    event_cursor: Number(cursorRow?.cursor || 0),
    ...(feedsEnabled ? { feeds: await feedCatalog(db, user.id) } : {}),
  });
}

  const trimMessageUrl = (value) => {
    let url = String(value || '');
    let suffix = '';
    const pairs = { ')': '(', ']': '[' };
    while (url) {
      const last = url.at(-1), opener = pairs[last];
      const unbalanced = opener && url.split(last).length > url.split(opener).length;
      if (!/[,.!?;:\u2026]$/.test(url) && !unbalanced) break;
      suffix = url.at(-1) + suffix;
      url = url.slice(0, -1);
    }
    return { url, suffix };
  };

  const safeMessageUrl = (value) => {
    try {
      if (/[\p{Cc}\p{Cf}]/u.test(String(value))) return null;
      const parsed = new URL(String(value || ''));
      return ['http:', 'https:'].includes(parsed.protocol) && parsed.hostname && !parsed.username && !parsed.password ? parsed : null;
    } catch { return null; }
  };

  // IANA IDN root zones, snapshot 2026-09-30. No network lookup of chat text.
  const messageIdnZones = new Set('11b4c3d 1ck2e1b 1qqw23a 2scrj9c 30rr7y 3bst00m 3ds443g 3e0b707e 3hcrj9c 3pxu8k 42c2d9a 45br5cyl 45brj9c 45q11c 4dbrk0ce 4gbrim 54b7fta0cc 55qw42g 55qx5d 5su34j936bgsg 5tzm5g 6frz82g 6qq986b3xl 80adxhks 80ao21a 80aqecdr1a 80asehdb 80aswg 8y0a063a 90a3ac 90ae 90ais 9dbq2a 9et52u 9krt00a b4w605ferd bck1b9a5dre4c c1avg c2br7g cck2b3b cckwcxetd cg4bki clchc0ea0b2g2a9gcd czr694b czrs0t czru2d d1acj3b d1alf e1a4c eckvdtc9d efvy88h fct429k fhbei fiq228c5hs fiq64b fiqs8s fiqz9s fjq720a flw351e fpcrj9c3d fzc2c9e2c fzys8d69uvgm g2xx48c gckr3f0f gecrj9c gk3at1e h2breg3eve h2brj9c h2brj9c8c hxt814e i1b6b1a6a2e imr513n io0a7i j1aef j1amh j6w193g jlq480n2rg jvr189m kcrx77d1x4a kprw13d kpry57d kput3i l1acc lgbbat1ad8j mgb9awbf mgba3a3ejt mgba3a4f16a mgba7c0bbn0a mgbaam7a8h mgbab2bd mgbah1a3hjkrd mgbai9azgqp6j mgbayh7gpa mgbbh1a mgbbh1a71e mgbc0a9azcg mgbca7dzdo mgbcpq6gpa1a mgberp4a5d4ar mgbgu82a mgbi4ecexp mgbpl2fh mgbt3dhd mgbtx2b mgbx4cd0ab mix891f mk1bu44c mxtq1m ngbc5azd ngbe9e0a ngbrx node nqv7f nqv7fs00ema nyqy26a o3cw4h ogbpf8fl otu796d p1acf p1ai pgbs0dh pssy2u q7ce6a q9jyb4c qcka1pmc qxa6a qxam rhqv96g rovu88b rvc1e0am3e s9brj9c ses554g t60b56a tckwe tiq49xqyj unup4y vermgensberater-ctb vermgensberatung-pwb vhquv vuq861b w4r85el8fhu5dnra w4rs40l wgbh1c wgbl6a xhq521b xkc2al3hye2a xkc2dl3a5ee0h y9a3aq yfro4i67o ygbi2ammx zfr164b'.split(' ').map(zone => `xn--${zone}`));
  const fileExtensions = new Set('txt pdf doc docx xls xlsx csv json xml yaml yml png jpg jpeg gif webp svg mp3 mp4 zip rar apk exe mjs js ts css html md log py'.split(' '));
  const extractMessageLinks = (body, limit = Infinity) => {
    const value = String(body || ''), links = [];
    const pattern = /https?:\/\/[^\s<>{}"'«»“”‘’]+|(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?\.)+(?:xn--[a-z0-9-]{2,59}|[\p{L}]{2,24})(?::\d{1,5})?(?:[/?#][^\s<>{}"'«»“”‘’]*)?/giu;
    for (const match of value.matchAll(pattern)) {
      const before = value.slice(0, match.index), after = value[match.index + match[0].length] || '';
      if (/[\p{L}\p{N}_@./\\\-\p{Cf}]$/u.test(before) || /[a-z][a-z0-9+.-]*:$/iu.test(before)
          || /^[\p{L}\p{N}_\-\p{Cf}]/u.test(after)) continue;
      const { url } = trimMessageUrl(match[0]);
      const explicit = /^https?:\/\//iu.test(url);
      const parsed = safeMessageUrl(explicit ? url : `https://${url}`);
      if (!parsed) continue;
      const zone = parsed.hostname.split('.').at(-1).toLowerCase();
      if (!explicit && zone.startsWith('xn--') && !messageIdnZones.has(zone)) continue;
      // A bare Cyrillic «Название.Ком» is also ordinary prose/branding. Only
      // auto-link it when the author supplies an address marker. ASCII/punycode
      // domains and established .рф/.рус recognition keep their behavior.
      if (!explicit && zone === 'xn--j1aef' && /[^\x00-\x7f]/u.test(url)
          && !/^www\./iu.test(url) && !/[:/?#]/.test(url)) continue;
      if (!explicit && !/^www\./iu.test(url) && fileExtensions.has(parsed.hostname.split('.').at(-1))) continue;
      links.push({ text: url, href: parsed.href, index: match.index, end: match.index + url.length });
      if (links.length >= limit) break;
    }
    return links;
  };

async function sharedMessages(db, chatId, user, params) {
  if (!await isMember(db, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
  const kind = params.get('kind') || 'media';
  const before = Number(params.get('before') || 0);
  const limit = Number(params.get('limit') || 30);
  if (!['media', 'photos', 'videos', 'gifs', 'stickers', 'files', 'links'].includes(kind) || !Number.isSafeInteger(before) || before < 0
      || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) return json({ error: 'Некорректные параметры раздела' }, 400);
  let category;
  if (kind === 'links') {
    category = "(m.body LIKE '%.%' OR lower(m.body) LIKE '%http://%' OR lower(m.body) LIKE '%https://%') AND substr(m.body, 1, 15) != '__TAKT_GIPHY__:'";
  } else {
    const visual = ({photos:"(shared.content_type LIKE 'image/%' AND shared.content_type != 'image/gif')",
      videos:"shared.content_type LIKE 'video/%'", gifs:"shared.content_type = 'image/gif'", stickers:'0'})[kind]
      || "(shared.content_type LIKE 'image/%' OR shared.content_type LIKE 'video/%')";
    category = `EXISTS (SELECT 1 FROM attachments shared WHERE
      (shared.id = m.attachment_id OR shared.id IN (SELECT attachment_id FROM message_attachments WHERE message_id = m.id))
      AND ${kind === 'files' ? 'NOT ' : ''}${visual})`;
    if (kind === 'media') category = `(${category} OR substr(m.body, 1, 15) = '__TAKT_GIPHY__:')`;
    else if (kind === 'gifs' || kind === 'stickers') {
      const providerKind = `CASE
        WHEN substr(m.body, 1, 17) = '__TAKT_GIPHY__:2:' AND json_valid(substr(m.body, 18))
          THEN json_extract(substr(m.body, 18), '$.kind')
        WHEN substr(m.body, 1, 21) = '__TAKT_GIPHY__:1:gif:' THEN 'gif'
        WHEN substr(m.body, 1, 25) = '__TAKT_GIPHY__:1:sticker:' THEN 'sticker'
        ELSE '' END`;
      category = `(${category} OR (substr(m.body, 1, 15) = '__TAKT_GIPHY__:' AND (${providerKind}) = '${kind === 'gifs' ? 'gif' : 'sticker'}'))`;
    }
  }
  if (['media', 'stickers'].includes(kind)) category = `(${category} OR ${heroStickerSql})`;
  const rows = await db.prepare(`${messageSql(`m.chat_id = ? AND m.deleted_at IS NULL AND (? = 0 OR m.id < ?) AND ${category}`)} ORDER BY m.id DESC LIMIT ?`)
    .bind(chatId, before, before, kind === 'links' ? 501 : limit + 1).all();
  if (kind === 'links') {
    const page = []; let examined = 0;
    for (const row of rows.results.slice(0, 500)) {
      examined++;
      if (extractMessageLinks(row.body, 1).length) {
        page.push(row);
        if (page.length >= limit) break;
      }
    }
    return json({ messages: page.map((row) => messageJson(row, user.id)), next_before: examined && examined < rows.results.length ? rows.results[examined - 1].id : null });
  }
  const page = rows.results.slice(0, limit);
  return json({ messages: page.map((row) => messageJson(row, user.id)), next_before: rows.results.length > limit ? page.at(-1).id : null });
}

async function messages(db, chatId, user, markRead = false, focusId = 0, beforeId = 0, throughId = null, pageLimit = 500, afterId = 0, completeOnly = false) {
  if (!await isMember(db, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
  if (!Number.isSafeInteger(focusId) || focusId < 0 || !Number.isSafeInteger(beforeId) || beforeId < 0
    || !Number.isSafeInteger(afterId) || afterId < 0 || [focusId, beforeId, afterId].filter(Boolean).length > 1
    || (throughId !== null && (!Number.isSafeInteger(throughId) || throughId < 0))
    || !Number.isSafeInteger(pageLimit) || pageLimit < 1 || pageLimit > 500) return json({ error: 'Некорректное сообщение' }, 400);
  if (focusId && !await db.prepare('SELECT 1 FROM messages WHERE id = ? AND chat_id = ? AND deleted_at IS NULL').bind(focusId, chatId).first()) {
    return json({ error: 'Сообщение больше недоступно' }, 404);
  }
  if (markRead && !focusId && !beforeId) {
    const readAt = new Date().toISOString();
    const previousRead = await db.prepare('SELECT last_read_message_id FROM chat_read_state WHERE user_id = ? AND chat_id = ?')
      .bind(user.id, chatId).first();
    const latest = await db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE chat_id = ?').bind(chatId).first();
    const readThrough = throughId === null ? Number(latest?.id || 0) : Math.min(throughId, Number(latest?.id || 0));
    const newlyDelivered = await db.prepare(
      'SELECT created_at FROM messages WHERE chat_id = ? AND id <= ? AND sender_id != ? AND delivered_at IS NULL'
    ).bind(chatId, readThrough, user.id).all();
    const readEvents = readThrough > Number(previousRead?.last_read_message_id || 0)
      ? await chatEventStatements(db, chatId, 'read', {
        user_id: user.id, last_read_message_id: readThrough, read_at: readAt,
      }) : [];
    await db.batch([
      db.prepare('UPDATE messages SET delivered_at = COALESCE(delivered_at, ?), read_at = COALESCE(read_at, ?) WHERE chat_id = ? AND id <= ? AND sender_id != ? AND read_at IS NULL')
        .bind(readAt, readAt, chatId, readThrough, user.id),
      db.prepare(`
        INSERT INTO chat_read_state (user_id, chat_id, last_read_message_id, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id, chat_id) DO UPDATE SET
          last_read_message_id = MAX(chat_read_state.last_read_message_id, excluded.last_read_message_id),
          updated_at = excluded.updated_at
      `).bind(user.id, chatId, readThrough, readAt),
      db.prepare("UPDATE inbox_items SET status = 'done', remind_at = NULL WHERE user_id = ? AND chat_id = ? AND status = 'active' AND (message_id IS NULL OR message_id <= ?)")
        .bind(user.id, chatId, readThrough),
      ...readEvents,
    ]);
    await recordDeliveryLatencyBatch(db, newlyDelivered.results, readAt);
  }
  const rawChat = await db.prepare('SELECT id, title, kind, avatar, accent, muted, saved_owner_id FROM chats WHERE id = ?').bind(chatId).first();
  let rows, nextAfter = null;
  if (focusId) {
    const before = await db.prepare(`${messageSql('m.chat_id = ? AND m.deleted_at IS NULL AND m.id <= ?')} ORDER BY m.id DESC LIMIT 31`).bind(chatId, focusId).all();
    const after = await db.prepare(`${messageSql('m.chat_id = ? AND m.deleted_at IS NULL AND m.id > ?')} ORDER BY m.id LIMIT 30`).bind(chatId, focusId).all();
    rows = [...before.results.reverse(), ...after.results];
    nextAfter = rows.length && await db.prepare('SELECT 1 FROM messages WHERE chat_id = ? AND deleted_at IS NULL AND id > ? LIMIT 1')
      .bind(chatId, rows.at(-1).id).first() ? rows.at(-1).id : null;
  } else if (afterId) {
    if (completeOnly) {
      const available = await db.prepare('SELECT id FROM messages WHERE chat_id = ? AND deleted_at IS NULL AND id > ? ORDER BY id LIMIT ?')
        .bind(chatId, afterId, pageLimit + 1).all();
      if (available.results.length > pageLimit) {
        rows = [];
        nextAfter = available.results[pageLimit - 1].id;
      }
    }
    if (!rows) {
      const forward = await db.prepare(`${messageSql('m.chat_id = ? AND m.deleted_at IS NULL AND m.id > ?')} ORDER BY m.id LIMIT ?`)
        .bind(chatId, afterId, pageLimit + 1).all();
      rows = completeOnly && forward.results.length > pageLimit ? [] : forward.results.slice(0, pageLimit);
      nextAfter = forward.results.length > pageLimit ? forward.results[pageLimit - 1].id : null;
    }
  } else {
    const latest = await db.prepare(`${messageSql('m.chat_id = ? AND m.deleted_at IS NULL AND (? = 0 OR m.id < ?)')} ORDER BY m.id DESC LIMIT ?`).bind(chatId, beforeId, beforeId, pageLimit).all();
    rows = latest.results.reverse();
  }
  const nextBefore = rows.length && await db.prepare('SELECT 1 FROM messages WHERE chat_id = ? AND deleted_at IS NULL AND id < ? LIMIT 1').bind(chatId, rows[0].id).first() ? rows[0].id : null;
  return json({
    chat: await chatForUser(db, rawChat, user.id),
    messages: rows.map((row) => messageJson(row, user.id)),
    pinned_messages: await pinnedMessagesForChat(db, chatId, user.id),
    focus_message_id: focusId,
    next_before: nextBefore,
    next_after: nextAfter,
  });
}

async function sendMessage(request, db, chatId, user, runtime = null) {
  if (!await isMember(db, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
  const blocked = await blockedResponse(db, chatId, user.id);
  if (blocked) return blocked;
  const payload = await request.json().catch(() => ({}));
  const body = String(payload.body || '').trim();
  if (!body && !Number.isInteger(payload.reply_to_id)) return json({ error: 'Сообщение не может быть пустым' }, 400);
  if ([...body].length > 12000) return json({ error: 'Сообщение длиннее 12000 символов' }, 400);
  const clientId = String(payload.client_id || '').trim().slice(0, 80) || null;
  if (clientId) {
    const existing = await db.prepare(messageSql('m.sender_id = ? AND m.client_id = ?')).bind(user.id, clientId).first();
    if (existing) {
      await repairPendingMessageFanout(db, existing);
      return json({ message: messageJson(existing, user.id), reply: null, duplicate: true });
    }
  }
  const replyToId = Number.isInteger(payload.reply_to_id) ? payload.reply_to_id : null;
  const replyQuote = String(payload.reply_quote || '');
  if (replyToId !== null) {
    const reply = await db.prepare('SELECT chat_id, body FROM messages WHERE id = ? AND deleted_at IS NULL').bind(replyToId).first();
    if (!reply || reply.chat_id !== chatId) return json({ error: 'Исходное сообщение не найдено в этом чате' }, 400);
    if ([...replyQuote].length > 12000 || (replyQuote && !replyQuoteMatches(reply.body, replyQuote))) return json({error: 'Цитата не совпадает с исходным сообщением'}, 400);
  } else if (replyQuote) {
    return json({error: 'Для цитаты нужно исходное сообщение'}, 400);
  }
  const createdAt = new Date().toISOString();
  const result = await db.prepare("INSERT OR IGNORE INTO messages (chat_id, sender_id, body, kind, reply_to_id, reply_quote, client_id, created_at) VALUES (?, ?, ?, 'text', ?, ?, ?, ?)")
    .bind(chatId, user.id, body, replyToId, replyQuote, clientId, createdAt).run();
  const storedMessage = result.meta.changes
    ? { id: result.meta.last_row_id }
    : await db.prepare('SELECT id FROM messages WHERE sender_id = ? AND client_id = ?').bind(user.id, clientId).first();
  if (!result.meta.changes) await repairPendingMessageFanout(db, storedMessage);
  const companionReplyId = result.meta.changes ? await respondAsTestCompanion(db, chatId, user.id, storedMessage.id, body) : null;
  if (result.meta.changes && companionReplyId === null) {
    await notifyMembers(db, chatId, storedMessage.id, user.id, createdAt);
  }
  const row = await db.prepare(messageSql('m.id = ?')).bind(storedMessage.id).first();
  const replyRow = companionReplyId === null
    ? null
    : await db.prepare(messageSql('m.id = ?')).bind(companionReplyId).first();
  if (runtime?.context && runtime?.env) {
    const pushes = result.meta.changes ? [sendPushForMessage(runtime.env, chatId, storedMessage.id, user.id)] : [];
    if (replyRow) pushes.push(sendPushForMessage(runtime.env, chatId, companionReplyId, replyRow.sender_id));
    runtime.context.waitUntil(Promise.allSettled(pushes));
  }
  return json({ message: messageJson(row, user.id), reply: replyRow ? messageJson(replyRow, user.id) : null, duplicate: !result.meta.changes }, result.meta.changes ? 201 : 200);
}

async function forwardMessage(request, db, messageId, user, runtime = null) {
  const payload = await request.json().catch(() => ({}));
  const targetChatId = Number.isInteger(payload.chat_id) ? payload.chat_id : 0;
  if (!targetChatId || !await isMember(db, targetChatId, user.id)) return json({ error: 'Чат для пересылки не найден' }, 404);
  const blocked = await blockedResponse(db, targetChatId, user.id);
  if (blocked) return blocked;
  const source = await db.prepare(`
    SELECT m.* FROM messages m JOIN chat_members cm ON cm.chat_id = m.chat_id
    WHERE m.id = ? AND cm.user_id = ? AND cm.trashed_at IS NULL AND cm.removed_at IS NULL
      AND m.deleted_at IS NULL AND m.kind != 'system'
  `).bind(messageId, user.id).first();
  if (!source) return json({ error: 'Сообщение для пересылки не найдено' }, 404);
  const clientId = String(payload.client_id || '').trim().slice(0, 80) || null;
  if (clientId) {
    const existing = await db.prepare(messageSql('m.sender_id = ? AND m.client_id = ?')).bind(user.id, clientId).first();
    if (existing) {
      await repairPendingMessageFanout(db, existing);
      return json({ message: messageJson(existing, user.id), duplicate: true });
    }
  }
  const createdAt = new Date().toISOString();
  const result = await db.prepare(`
    INSERT OR IGNORE INTO messages
      (chat_id, sender_id, body, kind, forwarded_from_id, attachment_id, transcript, client_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(targetChatId, user.id, source.body, source.kind, messageId, source.attachment_id, source.transcript || '', clientId, createdAt).run();
  const stored = result.meta.changes
    ? { id: result.meta.last_row_id }
    : await db.prepare('SELECT id FROM messages WHERE sender_id = ? AND client_id = ?').bind(user.id, clientId).first();
  if (!result.meta.changes) await repairPendingMessageFanout(db, stored);
  if (result.meta.changes) {
    await db.prepare(`
      INSERT OR IGNORE INTO message_attachments (message_id, attachment_id, position)
      SELECT ?, attachment_id, position FROM message_attachments WHERE message_id = ?
    `).bind(stored.id, messageId).run();
    await notifyMembers(db, targetChatId, stored.id, user.id, createdAt);
  }
  const row = await db.prepare(messageSql('m.id = ?')).bind(stored.id).first();
  if (result.meta.changes && runtime?.context && runtime?.env) runtime.context.waitUntil(sendPushForMessage(runtime.env, targetChatId, stored.id, user.id));
  return json({ message: messageJson(row, user.id), duplicate: !result.meta.changes }, result.meta.changes ? 201 : 200);
}

async function sendProviderMedia(request, db, chatId, user, runtime = null) {
  if (!await isMember(db, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
  const blocked = await blockedResponse(db, chatId, user.id);
  if (blocked) return blocked;
  const payload = await request.json().catch(() => ({}));
  if (!['giphy', 'takt'].includes(payload.provider)) return json({ error: 'Неизвестный каталог медиа' }, 400);
  const body = payload.provider === 'takt'
    ? payload.kind === 'sticker' && heroStickerMedia(String(payload.provider_id || '')) ? STICKER_PREFIX + payload.provider_id : null
    : providerMediaBody(
    String(payload.kind || ''), String(payload.provider_id || ''), String(payload.url || ''),
    payload.preview_url, payload.title, payload.width, payload.height,
  );
  if (!body) return json({ error: 'Некорректная ссылка на GIF или стикер' }, 400);
  const clientId = String(payload.client_id || '').trim().slice(0, 80) || null;
  if (clientId) {
    const existing = await db.prepare(messageSql('m.sender_id = ? AND m.client_id = ?')).bind(user.id, clientId).first();
    if (existing) {
      await repairPendingMessageFanout(db, existing);
      return json({ message: messageJson(existing, user.id), reply: null, duplicate: true });
    }
  }
  const createdAt = new Date().toISOString();
  const result = await db.prepare("INSERT OR IGNORE INTO messages (chat_id, sender_id, body, kind, client_id, created_at) VALUES (?, ?, ?, 'text', ?, ?)")
    .bind(chatId, user.id, body, clientId, createdAt).run();
  const storedMessage = result.meta.changes
    ? { id: result.meta.last_row_id }
    : await db.prepare('SELECT id FROM messages WHERE sender_id = ? AND client_id = ?').bind(user.id, clientId).first();
  if (!result.meta.changes) await repairPendingMessageFanout(db, storedMessage);
  const companionReplyId = result.meta.changes ? await respondAsTestCompanion(db, chatId, user.id, storedMessage.id, 'GIF') : null;
  if (result.meta.changes && companionReplyId === null) await notifyMembers(db, chatId, storedMessage.id, user.id, createdAt);
  const row = await db.prepare(messageSql('m.id = ?')).bind(storedMessage.id).first();
  const replyRow = companionReplyId === null ? null : await db.prepare(messageSql('m.id = ?')).bind(companionReplyId).first();
  if (runtime?.context && runtime?.env) {
    const pushes = result.meta.changes ? [sendPushForMessage(runtime.env, chatId, storedMessage.id, user.id)] : [];
    if (replyRow) pushes.push(sendPushForMessage(runtime.env, chatId, companionReplyId, replyRow.sender_id));
    runtime.context.waitUntil(Promise.allSettled(pushes));
  }
  return json({ message: messageJson(row, user.id), reply: replyRow ? messageJson(replyRow, user.id) : null, duplicate: !result.meta.changes }, result.meta.changes ? 201 : 200);
}

const hotsEmojiNames = new Map(hotsCatalog.heroes.flatMap(hero => hotsCatalog.emotions.map(([id, ru]) => [`:hots_${hero.id}_${id}:`, `${hero.ru} · ${ru}`])));
const emojiFavorite = value => typeof value === 'string' && (unicodeEmojis.has(value) || hotsEmojiNames.has(value))
  ? {provider: 'emoji', provider_id: value, kind: 'emoji', title: hotsEmojiNames.get(value) || value} : null;
async function updateEmojiFavorite(request, db, user) {
  const payload = await request.json().catch(() => null);
  const item = emojiFavorite(payload?.emoji);
  if (!item) return json({error: 'Неизвестный эмодзи'}, 400);
  if (request.method === 'DELETE') {
    const result = await db.prepare('DELETE FROM emoji_favorites WHERE user_id = ? AND emoji = ?').bind(user.id, item.provider_id).run();
    return json({ok: true, deleted: Boolean(result.meta.changes)});
  }
  await db.prepare('INSERT INTO emoji_favorites (user_id, emoji, created_at) VALUES (?, ?, ?) ON CONFLICT(user_id, emoji) DO UPDATE SET created_at=excluded.created_at')
    .bind(user.id, item.provider_id, new Date().toISOString()).run();
  return json({favorite: item});
}

async function mediaFavorites(db, url, user) {
  const kind = String(url.searchParams.get('kind') || '').trim();
  if (kind && !['gif', 'sticker'].includes(kind)) return json({ error: 'Неизвестный тип медиа' }, 400);
  const query = kind
    ? db.prepare("SELECT provider, provider_id, kind, url, preview_url, title, width, height, created_at FROM media_favorites WHERE user_id = ? AND kind = ? ORDER BY created_at DESC").bind(user.id, kind)
    : db.prepare("SELECT provider, provider_id, kind, url, preview_url, title, width, height, created_at FROM media_favorites WHERE user_id = ? ORDER BY created_at DESC").bind(user.id);
  const rows = await query.all();
  const favorites = url.searchParams.get('include') === 'takt' ? rows.results : rows.results.filter(item => item.provider === 'giphy');
  if (!kind && url.searchParams.get('emoji') === '1') {
    const emojis = await db.prepare('SELECT emoji, created_at FROM emoji_favorites WHERE user_id = ? ORDER BY created_at DESC').bind(user.id).all();
    emojis.results.forEach(row => {const item = emojiFavorite(row.emoji); if (item) favorites.push({...item, created_at: row.created_at});});
    favorites.sort((a,b) => b.created_at.localeCompare(a.created_at));
  }
  return json({favorites});
}

async function updateMediaFavorite(request, db, providerId, user) {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(providerId)) return json({ error: 'Некорректный идентификатор медиа' }, 400);
  if (request.method === 'DELETE') {
    const result = await db.prepare("DELETE FROM media_favorites WHERE user_id = ? AND provider = 'giphy' AND provider_id = ?").bind(user.id, providerId).run();
    return json({ ok: true, deleted: Boolean(result.meta.changes) });
  }

  const payload = await request.json().catch(() => ({}));
  const kind = String(payload.kind || '');
  const mediaUrl = validGiphyUrl(payload.url);
  const previewUrl = validGiphyUrl(payload.preview_url || mediaUrl);
  const title = String(payload.title || '').trim();
  if (!['gif', 'sticker'].includes(kind) || !mediaUrl || !previewUrl) return json({ error: 'Некорректные данные GIF или стикера' }, 400);
  if (title.length > 160) return json({ error: 'Название медиа слишком длинное' }, 400);
  const dimension = (value) => {
    if (value === undefined || value === null || value === '') return null;
    const number = Number(value);
    return Number.isInteger(number) && number >= 1 && number <= 4096 ? number : Number.NaN;
  };
  const width = dimension(payload.width);
  const height = dimension(payload.height);
  if (Number.isNaN(width) || Number.isNaN(height)) return json({ error: 'Некорректный размер медиа' }, 400);
  const createdAt = new Date().toISOString();
  await db.prepare(`
    INSERT INTO media_favorites
      (user_id, provider, provider_id, kind, url, preview_url, title, width, height, created_at)
    VALUES (?, 'giphy', ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, provider, provider_id) DO UPDATE SET
      kind = excluded.kind, url = excluded.url, preview_url = excluded.preview_url,
      title = excluded.title, width = excluded.width, height = excluded.height,
      created_at = excluded.created_at
  `).bind(user.id, providerId, kind, mediaUrl, previewUrl, title, width, height, createdAt).run();
  const favorite = await db.prepare("SELECT provider, provider_id, kind, url, preview_url, title, width, height, created_at FROM media_favorites WHERE user_id = ? AND provider = 'giphy' AND provider_id = ?").bind(user.id, providerId).first();
  return json({ favorite });
}

async function updateHeroStickerFavorite(request, db, providerId, user) {
  const media = heroStickerMedia(providerId);
  if (!media) return json({error: 'Неизвестный стикер'}, 400);
  if (request.method === 'DELETE') {
    const result = await db.prepare("DELETE FROM media_favorites WHERE user_id = ? AND provider = 'takt' AND provider_id = ?").bind(user.id, providerId).run();
    return json({ok: true, deleted: Boolean(result.meta.changes)});
  }
  const payload = await request.json().catch(() => ({}));
  if (payload?.kind !== 'sticker') return json({error: 'Некорректный тип стикера'}, 400);
  await db.prepare(`
    INSERT INTO media_favorites
      (user_id, provider, provider_id, kind, url, preview_url, title, width, height, created_at)
    VALUES (?, 'takt', ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, provider, provider_id) DO UPDATE SET
      kind = excluded.kind, url = excluded.url, preview_url = excluded.preview_url,
      title = excluded.title, width = excluded.width, height = excluded.height,
      created_at = excluded.created_at
  `).bind(user.id, providerId, media.kind, media.url, media.preview_url, media.title, media.width, media.height, new Date().toISOString()).run();
  const favorite = await db.prepare("SELECT provider, provider_id, kind, url, preview_url, title, width, height, created_at FROM media_favorites WHERE user_id = ? AND provider = 'takt' AND provider_id = ?").bind(user.id, providerId).first();
  return json({favorite});
}

const validPushKey = (value, maxLength = 256) => /^[A-Za-z0-9_-]+$/.test(value) && value.length <= maxLength;
const validQuietTime = (value) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(value || ''));
const validNotificationModes = new Set(['all', 'mentions', 'muted']);

const quietTimeMinutes = (value) => {
  const [hours, minutes] = String(value || '').split(':').map(Number);
  return hours * 60 + minutes;
};

const validTimezone = (value) => {
  const timezone = String(value || '').trim();
  if (!timezone || timezone.length > 80) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: timezone }).format(); return true; }
  catch { return false; }
};

function isQuietHours(settings, instant = new Date()) {
  if (!Number(settings?.quiet_enabled)) return false;
  const start = quietTimeMinutes(settings.quiet_start);
  const end = quietTimeMinutes(settings.quiet_end);
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: validTimezone(settings.timezone) ? settings.timezone : 'UTC',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(instant);
  } catch { return false; }
  const hour = Number(parts.find((part) => part.type === 'hour')?.value || 0);
  const minute = Number(parts.find((part) => part.type === 'minute')?.value || 0);
  const current = hour * 60 + minute;
  if (start === end) return true;
  return start < end ? current >= start && current < end : current >= start || current < end;
}

const mentionsUsername = (body, username) => {
  const escaped = String(username || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!escaped) return false;
  return new RegExp(`(?:^|[^\\p{L}\\p{N}_])@${escaped}(?![\\p{L}\\p{N}_])`, 'iu').test(String(body || ''));
};

async function youtubeLinkPreview(videoId) {
  if (!/^[A-Za-z0-9_-]{6,15}$/.test(videoId)) return new Response('', { status: 404 });
  let upstream;
  try {
    upstream = await fetch(`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`, {
      headers: { accept: 'image/jpeg,image/webp', 'user-agent': 'Takt-Link-Preview/1.0' },
      cf: { cacheEverything: true, cacheTtl: 86400 },
    });
  } catch { return new Response('', { status: 502 }); }
  const contentType = String(upstream.headers.get('content-type') || '').split(';', 1)[0].toLowerCase();
  if (!upstream.ok || !['image/jpeg', 'image/webp'].includes(contentType)) return new Response('', { status: 502 });
  const content = await upstream.arrayBuffer();
  if (content.byteLength > 2 * 1024 * 1024) return new Response('', { status: 502 });
  return new Response(content, { headers: {
    'content-type': contentType,
    'cache-control': 'private, max-age=86400',
    'x-content-type-options': 'nosniff',
  } });
}

async function youtubeLinkPreviewMetadata(videoId) {
  if (!/^[A-Za-z0-9_-]{6,15}$/.test(videoId)) return json({ error: 'Видео не найдено' }, 404);
  const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
  let upstream;
  try {
    upstream = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(videoUrl)}&format=json`, {
      headers: { accept: 'application/json', 'user-agent': 'Takt-Link-Preview/1.0' },
      cf: { cacheEverything: true, cacheTtl: 86400 },
    });
  } catch { return json({ error: 'Не удалось получить название видео' }, 502); }
  if (!upstream.ok) return json({ error: 'Не удалось получить название видео' }, 502);
  const content = await upstream.text();
  if (new TextEncoder().encode(content).byteLength > 64 * 1024) return json({ error: 'Ответ YouTube слишком большой' }, 502);
  let title = '';
  try { title = String(JSON.parse(content)?.title || '').replace(/\s+/g, ' ').trim().slice(0, 300); }
  catch { /* Invalid upstream JSON is handled below. */ }
  return title
    ? json({ title }, 200, { 'cache-control': 'private, max-age=86400' })
    : json({ error: 'Название видео недоступно' }, 502);
}

async function spotifyLinkPreview(id, cover = false) {
  if(!/^[A-Za-z0-9]{22}$/.test(id))return json({error:'Трек не найден'},404);
  const get=async(url,limit)=>{
    const r=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(4000),cf:{cacheEverything:true,cacheTtl:3600}});
    if(!r.ok)throw Error('Spotify unavailable');
    const reader=r.body.getReader(),chunks=[];let size=0;
    try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>limit)throw Error('Response too large');chunks.push(value);}}finally{await reader.cancel();}
    const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
    return {bytes,type:(r.headers.get('content-type')||'').split(';')[0]};
  };
  try{
    const page=await get(`https://open.spotify.com/track/${id}`,512*1024);
    if(page.type!=='text/html')throw Error('Invalid page');
    const values={};
    const decode=value=>value.replace(/&(?:amp|quot|apos|lt|gt|#\d+|#x[0-9a-f]+);/gi,token=>{
      const named={'&amp;':'&','&quot;':'"','&apos;':"'",'&lt;':'<','&gt;':'>'};if(named[token])return named[token];
      const hex=token[2]?.toLowerCase()==='x',n=parseInt(token.slice(hex?3:2,-1),hex?16:10);return n>0&&n<=0x10ffff?String.fromCodePoint(n):'';
    });
    for(const tag of new TextDecoder().decode(page.bytes).matchAll(/<meta\s[^>]{1,4096}>/gi)){
      const attrs={};for(const a of tag[0].matchAll(/([\w:-]+)\s*=\s*(["'])(.*?)\2/g))attrs[a[1].toLowerCase()]=decode(a[3]);
      if(['og:title','og:description','og:image'].includes(attrs.property))values[attrs.property]??=attrs.content||'';
    }
    const title=(values['og:title']||'').replace(/\s+/g,' ').trim().slice(0,300),artist=(values['og:description']||'').split(' · ')[0].replace(/\s+/g,' ').trim().slice(0,300);
    if(!title)throw Error('Missing title');
    let image='';try{const u=new URL(values['og:image']);if(u.protocol==='https:'&&['i.scdn.co','image-cdn-fa.spotifycdn.com'].includes(u.hostname)&&!u.username&&!u.password&&!u.port&&!u.search&&!u.hash&&/^\/image\/[a-f0-9]{40}$/.test(u.pathname))image=u.href;}catch{}
    if(!cover)return json({title,artist,cover_url:image?`/api/link-preview/spotify/track/${id}/cover`:''},200,{'cache-control':'private, max-age=3600'});
    if(!image)return new Response('',{status:404});const r=await get(image,2*1024*1024);
    if(!['image/jpeg','image/png','image/webp'].includes(r.type))throw Error('Invalid cover');
    return new Response(r.bytes,{headers:{'content-type':r.type,'cache-control':'private, max-age=86400','x-content-type-options':'nosniff'}});
  }catch{return json({error:'Spotify временно недоступен'},502);}
}

async function unreadCountForUser(db, userId) {
  const row = await db.prepare(`
    SELECT COUNT(*) AS total
    FROM messages message
    JOIN chat_members membership ON membership.chat_id = message.chat_id AND membership.user_id = ?
      AND membership.trashed_at IS NULL AND membership.removed_at IS NULL
    WHERE message.sender_id != ?
      AND message.id > COALESCE((
        SELECT state.last_read_message_id FROM chat_read_state state
        WHERE state.user_id = ? AND state.chat_id = message.chat_id
      ), 0)
  `).bind(userId, userId, userId).first();
  return Number(row?.total || 0);
}

async function notificationSettings(db, url, user) {
  const settings = await db.prepare(`
    SELECT quiet_enabled, quiet_start, quiet_end, timezone
    FROM notification_settings WHERE user_id = ?
  `).bind(user.id).first();
  const chatId = Number(url.searchParams.get('chat_id') || 0);
  let chat = null;
  if (chatId && await isMember(db, chatId, user.id)) {
    chat = await db.prepare(`
      SELECT chats.id, chats.title, COALESCE(preference.mode, CASE WHEN chats.feed_key IS NOT NULL THEN 'muted' ELSE 'all' END) AS mode
      FROM chats
      LEFT JOIN chat_notification_settings preference
        ON preference.chat_id = chats.id AND preference.user_id = ?
      WHERE chats.id = ?
    `).bind(user.id, chatId).first();
  }
  return json({
    settings: {
      quiet_enabled: Boolean(settings?.quiet_enabled),
      quiet_start: settings?.quiet_start || '22:00',
      quiet_end: settings?.quiet_end || '08:00',
      timezone: settings?.timezone || 'UTC',
    },
    chat,
  });
}

async function appearanceForUser(db, userId) {
  const appearance = await db.prepare(
    'SELECT theme, message_color, updated_at FROM user_appearance_settings WHERE user_id = ?'
  ).bind(userId).first();
  return {
    theme: appearance?.theme || null,
    message_color: appearance?.message_color || null,
    updated_at: appearance?.updated_at || null,
  };
}

async function updateAppearance(request, db, user) {
  const payload = await request.json().catch(() => ({}));
  let theme = String(payload.theme || '');
  let messageColor = String(payload.message_color || '');
  if (!APPEARANCE_THEMES.has(theme) || !MESSAGE_COLORS.has(messageColor)) {
    return json({ error: 'Некорректные настройки оформления' }, 400);
  }
  const fields = payload.fields === undefined ? ['theme', 'message_color'] : payload.fields;
  if (!Array.isArray(fields) || !fields.length || fields.some(field => !['theme', 'message_color'].includes(field))) {
    return json({ error: 'Некорректные настройки оформления' }, 400);
  }
  const current = await appearanceForUser(db, user.id);
  const conditional = Object.hasOwn(payload, 'expected_updated_at');
  const conflict = async () => json({error:'Настройки оформления уже изменились',code:'APPEARANCE_CONFLICT',appearance:await appearanceForUser(db,user.id)},409);
  if (conditional && payload.expected_updated_at !== current.updated_at) return conflict();
  if (current.theme && !fields.includes('theme')) theme = current.theme;
  if (current.message_color && !fields.includes('message_color')) messageColor = current.message_color;
  if (!conditional && current.updated_at !== null) {
    // An old/background client cannot replace a newer palette without knowing
    // its revision. An identical legacy retry is a read-only acknowledgement.
    if (theme === current.theme && messageColor === current.message_color) return json({appearance:current});
    return conflict();
  }
  const updatedAt = new Date(Math.max(Date.now(), (Date.parse(current.updated_at) || 0) + 1)).toISOString();
  const appearance = { theme, message_color: messageColor, updated_at: updatedAt };
  const results = await db.batch([
    db.prepare(`
      INSERT INTO user_appearance_settings (user_id, theme, message_color, updated_at)
      SELECT ?, ?, ?, ? WHERE
        (SELECT updated_at FROM user_appearance_settings WHERE user_id = ?) IS ?
      ON CONFLICT(user_id) DO UPDATE SET theme = excluded.theme,
        message_color = excluded.message_color, updated_at = excluded.updated_at
    `).bind(user.id, theme, messageColor, updatedAt, user.id, payload.expected_updated_at ?? null),
    // The preceding conditional write and its wakeup are one atomic batch.
    db.prepare("INSERT INTO realtime_events (user_id, chat_id, kind, payload, created_at) SELECT ?, NULL, 'presence', ?, ? WHERE changes() = 1")
      .bind(user.id, eventPayload({ appearance }), updatedAt),
  ]);
  if (results[0].meta.changes !== 1) return conflict();
  return json({ appearance });
}

async function updateNotificationSettings(request, db, user) {
  const payload = await request.json().catch(() => ({}));
  const quietStart = String(payload.quiet_start || '22:00');
  const quietEnd = String(payload.quiet_end || '08:00');
  const timezone = String(payload.timezone || 'UTC').trim();
  if (!validQuietTime(quietStart) || !validQuietTime(quietEnd) || !validTimezone(timezone)) {
    return json({ error: 'Некорректное время тишины или часовой пояс' }, 400);
  }
  const chatId = Number(payload.chat_id || 0);
  const mode = String(payload.chat_mode || 'all');
  if (chatId && (!validNotificationModes.has(mode) || !await isMember(db, chatId, user.id))) {
    return json({ error: 'Некорректные настройки чата' }, 400);
  }
  const now = new Date().toISOString();
  const statements = [db.prepare(`
    INSERT INTO notification_settings (user_id, quiet_enabled, quiet_start, quiet_end, timezone, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET quiet_enabled = excluded.quiet_enabled,
      quiet_start = excluded.quiet_start, quiet_end = excluded.quiet_end,
      timezone = excluded.timezone, updated_at = excluded.updated_at
  `).bind(user.id, payload.quiet_enabled ? 1 : 0, quietStart, quietEnd, timezone, now)];
  if (chatId) statements.push(db.prepare(`
    INSERT INTO chat_notification_settings (user_id, chat_id, mode, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, chat_id) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at
  `).bind(user.id, chatId, mode, now));
  statements.push(db.prepare(`INSERT INTO realtime_events(user_id, chat_id, kind, payload, created_at)
    VALUES (?, ?, 'chat', ?, ?)`).bind(user.id, chatId || null,
    eventPayload({ action: 'notification-settings-changed', ...(chatId ? { mode } : {}) }), now));
  const saved = await db.batch(statements);
  const settings = await (await notificationSettings(db, new URL(request.url), user)).json();
  return json({ ...settings, event_cursor: Number(saved.at(-1)?.meta?.last_row_id || 0) });
}

async function savePushSubscription(request, db, user) {
  const payload = await request.json().catch(() => ({}));
  const subscription = payload.subscription || payload;
  const endpoint = String(subscription.endpoint || '').trim();
  const p256dh = String(subscription.keys?.p256dh || '').trim();
  const auth = String(subscription.keys?.auth || '').trim();
  let parsedEndpoint;
  try { parsedEndpoint = new URL(endpoint); } catch { return json({ error: 'Некорректная подписка на уведомления' }, 400); }
  if (!validPushEndpoint(endpoint) || !validPushKey(p256dh) || !validPushKey(auth, 128)) {
    return json({ error: 'Некорректная подписка на уведомления' }, 400);
  }
  const requestedDeviceId = request.headers.get('x-takt-device-id') || '';
  const deviceId = validDeviceId(requestedDeviceId) ? requestedDeviceId : crypto.randomUUID();
  const now = new Date().toISOString();
  const retained = await db.prepare('SELECT COUNT(*) AS total FROM push_subscriptions WHERE user_id = ? AND endpoint != ?').bind(user.id, endpoint).first();
  if (Number(retained.total) >= 32) return json({error: 'Достигнут лимит устройств для уведомлений', code: 'PUSH_SUBSCRIPTION_LIMIT'}, 409);
  await db.prepare('INSERT INTO push_subscriptions (user_id, device_id, endpoint, p256dh, auth, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, device_id = excluded.device_id, p256dh = excluded.p256dh, auth = excluded.auth, last_used_at = excluded.last_used_at')
    .bind(user.id, deviceId, endpoint, p256dh, auth, now, now).run();
  return json({ ok: true, enabled: true });
}

async function deletePushSubscription(request, db, user) {
  const payload = await request.json().catch(() => ({}));
  const endpoint = String(payload.endpoint || '').trim();
  if (!endpoint) return json({ error: 'Подписка не указана' }, 400);
  await db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').bind(user.id, endpoint).run();
  return json({ ok: true, enabled: false });
}

async function testPushSubscription(request, env, user) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return json({ error: 'Фоновые уведомления ещё не подключены на сервере' }, 503);
  const payload = await request.json().catch(() => ({}));
  const endpoint = String(payload.endpoint || '').trim();
  const subscription = await env.DB.prepare('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ? AND endpoint = ?')
    .bind(user.id, endpoint).first();
  if (!subscription) return json({ error: 'Подписка этого устройства не найдена' }, 404);
  try {
    const response = await sendWebPush(env, subscription, {
      title: 'Такт', body: 'Тестовое уведомление доставлено', url: '/', force_show: true,
      badge_count: await unreadCountForUser(env.DB, user.id),
    });
    if (response.status === 404 || response.status === 410) {
      await safelyRecordOperationalMetric(env.DB, 'push_failure', 'expired');
      await env.DB.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(subscription.id).run();
      return json({ error: 'Подписка устарела. Включите уведомления заново.' }, 410);
    }
    if (!response.ok) {
      await safelyRecordOperationalMetric(env.DB, 'push_failure', 'rejected');
      return json({ error: 'Сервис уведомлений временно недоступен' }, 502);
    }
    await env.DB.prepare('UPDATE push_subscriptions SET last_used_at = ? WHERE id = ?').bind(new Date().toISOString(), subscription.id).run();
    return json({ ok: true });
  } catch {
    await safelyRecordOperationalMetric(env.DB, 'push_failure', 'network');
    return json({ error: 'Не удалось отправить тестовое уведомление' }, 502);
  }
}

async function sendPushForMessage(env, chatId, messageId, senderId) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return;
  const [message, chat, sender, subscriptions] = await Promise.all([
    env.DB.prepare('SELECT body FROM messages WHERE id = ?').bind(messageId).first(),
    env.DB.prepare('SELECT title, kind FROM chats WHERE id = ?').bind(chatId).first(),
    env.DB.prepare('SELECT display_name FROM users WHERE id = ?').bind(senderId).first(),
    env.DB.prepare(`
      SELECT ps.id, ps.user_id, ps.endpoint, ps.p256dh, ps.auth, users.username,
             COALESCE(preference.mode, 'all') AS notification_mode,
             COALESCE(settings.quiet_enabled, 0) AS quiet_enabled,
             COALESCE(settings.quiet_start, '22:00') AS quiet_start,
             COALESCE(settings.quiet_end, '08:00') AS quiet_end,
             COALESCE(settings.timezone, 'UTC') AS timezone
      FROM push_subscriptions ps
      JOIN chat_members membership ON membership.user_id = ps.user_id AND membership.chat_id = ?
        AND membership.trashed_at IS NULL AND membership.removed_at IS NULL
      JOIN users ON users.id = ps.user_id
      LEFT JOIN notification_settings settings ON settings.user_id = ps.user_id
      LEFT JOIN chat_notification_settings preference
        ON preference.user_id = ps.user_id AND preference.chat_id = ?
      WHERE ps.user_id != ?
        AND ps.id IN (SELECT bounded.id FROM push_subscriptions bounded WHERE bounded.user_id = ps.user_id
                      ORDER BY bounded.last_used_at DESC, bounded.id DESC LIMIT 32)
    `).bind(chatId, chatId, senderId).all(),
  ]);
  const media = providerMediaFromBody(message?.body || '');
  const senderName = sender?.display_name || 'Такт';
  const body = systemEventLabel(message?.body || '') || (media ? (media.kind === 'sticker' ? 'Стикер' : 'GIF') : concealMessageSpoilers(message?.body || 'Новое сообщение').slice(0, 240));
  const title = chat?.kind === 'group' ? senderName + ' · ' + chat.title : senderName;
  const unreadCounts = new Map();
  let nextSubscription = 0;
  const deliver = async (subscription) => {
    if (subscription.notification_mode === 'muted' || isQuietHours(subscription)) return;
    if (subscription.notification_mode === 'mentions' && !mentionsUsername(message?.body || '', subscription.username)) return;
    try {
      if (!unreadCounts.has(subscription.user_id)) unreadCounts.set(subscription.user_id, unreadCountForUser(env.DB, subscription.user_id));
      const payload = {
        title, body, chat_id: chatId, message_id: messageId, url: '/#chat=' + chatId,
        badge_count: await unreadCounts.get(subscription.user_id),
      };
      const response = await sendWebPush(env, subscription, payload);
      if (response.status === 404 || response.status === 410) {
        await safelyRecordOperationalMetric(env.DB, 'push_failure', 'expired');
        await env.DB.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(subscription.id).run();
      } else if (response.ok) {
        await env.DB.prepare('UPDATE push_subscriptions SET last_used_at = ? WHERE id = ?').bind(new Date().toISOString(), subscription.id).run();
      } else {
        await safelyRecordOperationalMetric(env.DB, 'push_failure', 'rejected');
      }
    } catch {
      await safelyRecordOperationalMetric(env.DB, 'push_failure', 'network');
    }
  };
  await Promise.allSettled(Array.from({length: Math.min(8, subscriptions.results.length)}, async () => {
    while (nextSubscription < subscriptions.results.length) await deliver(subscriptions.results[nextSubscription++]);
  }));
}

async function users(db, query, user) {
  const cleaned = query.trim();
  if (!cleaned) return json({ users: [] });
  const rows = await db.prepare(`
    SELECT id, username, display_name, avatar FROM users
    WHERE id != ? AND platform_user_id IS NOT NULL
      AND (lower(username) LIKE lower(?) OR lower(display_name) LIKE lower(?))
    ORDER BY display_name LIMIT 12
  `).bind(user.id, `%${cleaned}%`, `%${cleaned}%`).all();
  return json({ users: rows.results });
}

async function updateUserBlock(request, db, peerId, user) {
  if (Number(peerId) === Number(user.id)) return json({ error: 'Нельзя заблокировать самого себя' }, 400);
  const peer = await db.prepare('SELECT id FROM users WHERE id = ?').bind(peerId).first();
  if (!peer) return json({ error: 'Пользователь не найден' }, 404);
  const chats = await db.prepare(`
    SELECT c.id FROM chats c
    JOIN chat_members mine ON mine.chat_id = c.id AND mine.user_id = ? AND mine.removed_at IS NULL
    JOIN chat_members theirs ON theirs.chat_id = c.id AND theirs.user_id = ? AND theirs.removed_at IS NULL
    WHERE c.kind = 'direct'
  `).bind(user.id, peerId).all();
  if (!chats.results.length) return json({ error: 'Общий диалог не найден' }, 404);
  const now = new Date().toISOString();
  const result = request.method === 'PUT'
    ? await db.prepare('INSERT OR IGNORE INTO user_blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)').bind(user.id, peerId, now).run()
    : await db.prepare('DELETE FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?').bind(user.id, peerId).run();
  const action = request.method === 'PUT' ? 'blocked' : 'unblocked';
  if (result.meta.changes) {
    for (const chat of chats.results) {
      const notice = await db.prepare("INSERT INTO messages (chat_id, sender_id, body, kind, client_id, created_at) VALUES (?, ?, ?, 'system', ?, ?)")
        .bind(chat.id, user.id, `${BLOCK_EVENT_PREFIX}${user.id}:${action}`, `block-${user.id}-${peerId}-${action}-${now}`, now).run();
      await notifyMembers(db, chat.id, notice.meta.last_row_id, user.id, now);
    }
  }
  return json({ ok: true, changed: Boolean(result.meta.changes), ...await blockState(db, user.id, peerId) });
}

async function createChat(request, db, user) {
  const payload = await request.json().catch(() => ({}));
  const kind = String(payload.kind || 'direct');
  const raw = Array.isArray(payload.usernames) ? payload.usernames : String(payload.usernames || '').split(',');
  const usernames = [...new Set(raw.map(normalizeUsername).filter(Boolean))].sort();
  if (!['direct', 'group'].includes(kind)) return json({ error: 'Неизвестный тип чата' }, 400);
  if ((kind === 'direct' && usernames.length !== 1) || (kind === 'group' && !usernames.length)) return json({ error: 'Выберите участников чата' }, 400);
  const placeholders = usernames.map(() => '?').join(',');
  const found = await db.prepare(`SELECT id, username, display_name, avatar FROM users WHERE platform_user_id IS NOT NULL AND username IN (${placeholders})`).bind(...usernames).all();
  if (found.results.length !== usernames.length) return json({ error: 'Один или несколько пользователей не найдены' }, 404);
  if (kind === 'direct') {
    const other = found.results[0];
    const existing = await db.prepare(`
      SELECT cm.chat_id FROM chat_members cm JOIN chats c ON c.id = cm.chat_id
      WHERE c.kind = 'direct' AND cm.user_id IN (?, ?) AND cm.removed_at IS NULL
      GROUP BY cm.chat_id HAVING COUNT(*) = 2 AND COUNT(DISTINCT cm.user_id) = 2 LIMIT 1
    `).bind(user.id, other.id).first();
    if (existing) {
      const chat = await db.prepare('SELECT * FROM chats WHERE id = ?').bind(existing.chat_id).first();
      return json({ chat: await chatForUser(db, chat, user.id), existing: true });
    }
  }
  const title = kind === 'direct' ? 'Личный диалог' : String(payload.title || '').trim();
  if (kind === 'group' && (title.length < 2 || title.length > 80)) return json({ error: 'Название группы: от 2 до 80 символов' }, 400);
  const now = new Date().toISOString();
  const insert = await db.prepare("INSERT INTO chats (title, kind, avatar, accent, created_at) VALUES (?, ?, ?, 'blue', ?)")
    .bind(title, kind, kind === 'direct' ? found.results[0].avatar : avatarFor(title), now).run();
  const chatId = insert.meta.last_row_id;
  const memberIds = [user.id, ...found.results.map((item) => item.id)];
  await db.batch(memberIds.map((memberId) => db.prepare('INSERT INTO chat_members (chat_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').bind(chatId, memberId, memberId === user.id ? 'admin' : 'member', now)));
  const chat = await db.prepare('SELECT * FROM chats WHERE id = ?').bind(chatId).first();
  return json({ chat: await chatForUser(db, chat, user.id), existing: false }, 201);
}

async function trashedChats(db, user, feedsEnabled = false) {
  const rows = await db.prepare(`
    SELECT c.id, c.title, c.kind, c.avatar, c.accent, c.muted, c.saved_owner_id, c.feed_key,
           cm.role AS current_role, cm.trashed_at,
           (SELECT COUNT(*) FROM chat_members members WHERE members.chat_id = c.id AND members.removed_at IS NULL) AS member_count,
           m.id AS last_message_id, m.body AS last_message, m.kind AS last_kind,
           m.created_at AS updated_at, m.sender_id AS last_sender_id,
           last_sender.display_name AS last_sender, 0 AS unread_count
    FROM chats c
    JOIN chat_members cm ON cm.chat_id = c.id AND cm.user_id = ?
      AND cm.trashed_at IS NOT NULL AND cm.removed_at IS NULL
      ${feedsEnabled ? '' : 'AND c.feed_key IS NULL'}
    LEFT JOIN messages m ON m.id = (
      SELECT id FROM messages WHERE chat_id = c.id AND deleted_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1
    )
    LEFT JOIN users last_sender ON last_sender.id = m.sender_id
    ORDER BY cm.trashed_at DESC, c.id DESC
  `).bind(user.id).all();
  return json({ chats: await Promise.all(rows.results.map((row) => chatForUser(db, row, user.id))) });
}

async function trashChat(db, chatId, user) {
  const saved = await db.prepare('SELECT 1 AS ok FROM chats WHERE id = ? AND saved_owner_id = ?').bind(chatId, user.id).first();
  if (saved) return json({ error: 'Избранное нельзя переместить в корзину' }, 409);
  const membership = await db.prepare(`
    SELECT 1 AS ok FROM chat_members
    WHERE chat_id = ? AND user_id = ? AND removed_at IS NULL AND trashed_at IS NULL
  `).bind(chatId, user.id).first();
  if (!membership) return json({ error: 'Диалог не найден' }, 404);
  const now = new Date().toISOString();
  await db.batch([
    db.prepare('UPDATE chat_members SET trashed_at = ? WHERE chat_id = ? AND user_id = ?').bind(now, chatId, user.id),
    db.prepare("UPDATE inbox_items SET status = 'done', remind_at = NULL WHERE user_id = ? AND chat_id = ? AND status IN ('active', 'later')").bind(user.id, chatId),
  ]);
  return json({ ok: true });
}

async function restoreChat(db, chatId, user) {
  const membership = await db.prepare(`
    SELECT 1 AS ok FROM chat_members
    WHERE chat_id = ? AND user_id = ? AND removed_at IS NULL AND trashed_at IS NOT NULL
  `).bind(chatId, user.id).first();
  if (!membership) return json({ error: 'Диалог не найден в корзине' }, 404);
  await db.prepare('UPDATE chat_members SET trashed_at = NULL WHERE chat_id = ? AND user_id = ?').bind(chatId, user.id).run();
  return json({ ok: true });
}

async function markChatUnread(db, chatId, user) {
  const membership = await db.prepare(`
    SELECT 1 AS ok FROM chat_members
    WHERE chat_id = ? AND user_id = ? AND trashed_at IS NULL AND removed_at IS NULL
  `).bind(chatId, user.id).first();
  if (!membership) return json({ error: 'Диалог не найден' }, 404);
  const latest = await db.prepare('SELECT MAX(id) AS id FROM messages WHERE chat_id = ? AND sender_id != ?').bind(chatId, user.id).first();
  const messageId = Number(latest?.id || 0);
  if (!messageId) return json({ error: 'В диалоге пока нечего отмечать' }, 400);
  await db.prepare(`
    INSERT INTO chat_read_state (user_id, chat_id, last_read_message_id, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, chat_id) DO UPDATE SET
      last_read_message_id = excluded.last_read_message_id, updated_at = excluded.updated_at
  `).bind(user.id, chatId, Math.max(0, messageId - 1), new Date().toISOString()).run();
  return json({ ok: true, unread_count: 1 });
}

async function permanentlyDeleteChat(db, chatId, user) {
  const membership = await db.prepare(`
    SELECT cm.role, cm.trashed_at, c.kind, c.saved_owner_id
    FROM chat_members cm JOIN chats c ON c.id = cm.chat_id
    WHERE cm.chat_id = ? AND cm.user_id = ? AND cm.removed_at IS NULL
  `).bind(chatId, user.id).first();
  if (Number(membership?.saved_owner_id || 0) === Number(user.id)) return json({ error: 'Избранное нельзя удалить' }, 409);
  if (!membership?.trashed_at) return json({ error: 'Сначала переместите диалог в корзину' }, 409);
  const count = await db.prepare('SELECT COUNT(*) AS total FROM chat_members WHERE chat_id = ? AND removed_at IS NULL').bind(chatId).first();
  if (membership.kind === 'group' && membership.role === 'admin' && Number(count?.total || 0) > 1) {
    return json({ error: 'Перед удалением группы передайте роль владельца или удалите участников' }, 409);
  }
  await db.batch([
    db.prepare('UPDATE chat_members SET trashed_at = NULL, removed_at = ? WHERE chat_id = ? AND user_id = ?').bind(new Date().toISOString(), chatId, user.id),
    db.prepare('DELETE FROM inbox_items WHERE chat_id = ? AND user_id = ?').bind(chatId, user.id),
    db.prepare('DELETE FROM drafts WHERE chat_id = ? AND user_id = ?').bind(chatId, user.id),
    db.prepare('DELETE FROM chat_read_state WHERE chat_id = ? AND user_id = ?').bind(chatId, user.id),
    db.prepare('DELETE FROM chat_notification_settings WHERE chat_id = ? AND user_id = ?').bind(chatId, user.id),
  ]);
  const remaining = await db.prepare('SELECT COUNT(*) AS total FROM chat_members WHERE chat_id = ? AND removed_at IS NULL').bind(chatId).first();
  if (!Number(remaining?.total || 0)) await db.prepare('DELETE FROM chats WHERE id = ?').bind(chatId).run();
  return json({ ok: true });
}

async function validatedPreview(file) {
  if (!(file instanceof File) || file.size < 25 || file.size > 512 * 1024) return null;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const tag = (at, count) => String.fromCharCode(...bytes.subarray(at, at + count));
  let width = 0, height = 0, contentType;
  if (bytes[0] === 137 && tag(1, 7) === 'PNG\r\n\x1a\n' && tag(12, 4) === 'IHDR') {
    width = view.getUint32(16); height = view.getUint32(20); contentType = 'image/png';
  } else if (tag(0, 4) === 'RIFF' && tag(8, 4) === 'WEBP') {
    contentType = 'image/webp';
    if (tag(12, 4) === 'VP8X' && bytes.length >= 30) {
      width = 1 + bytes[24] + (bytes[25] << 8) + (bytes[26] << 16);
      height = 1 + bytes[27] + (bytes[28] << 8) + (bytes[29] << 16);
    } else if (tag(12, 4) === 'VP8 ' && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 1 && bytes[25] === 0x2a) {
      width = view.getUint16(26, true) & 0x3fff; height = view.getUint16(28, true) & 0x3fff;
    } else if (tag(12, 4) === 'VP8L' && bytes[20] === 0x2f) {
      const size = view.getUint32(21, true);
      width = 1 + (size & 0x3fff); height = 1 + ((size >>> 14) & 0x3fff);
    }
  }
  return width > 0 && height > 0 && width * height <= 1600 * 1600 ? { bytes, contentType } : null;
}

async function uploadAttachment(request, env, chatId, user, context = null) {
  if (!env.FILES) return json({ error: 'Хранилище файлов не подключено' }, 503);
  if (!await isMember(env.DB, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
  const blocked = await blockedResponse(env.DB, chatId, user.id);
  if (blocked) return blocked;
  const form = await request.formData();
  const clientId = String(form.get('client_id') || '').trim().slice(0, 80) || null;
  const messageClientId = String(form.get('message_client_id') || '').trim().slice(0, 80) || clientId;
  const messageBody = String(form.get('body') || '').trim();
  if ([...messageBody].length > 12000) return json({ error: 'Сообщение длиннее 12000 символов' }, 400);
  const replyValue = String(form.get('reply_to_id') || '').trim();
  const replyQuote = String(form.get('reply_quote') || '');
  const replyToId = replyValue && /^\d+$/.test(replyValue) ? Number(replyValue) : null;
  if (replyValue && !replyToId) return json({ error: 'Некорректное исходное сообщение' }, 400);
  if (replyToId !== null) {
    const reply = await env.DB.prepare('SELECT chat_id, body FROM messages WHERE id = ? AND deleted_at IS NULL').bind(replyToId).first();
    if (!reply || Number(reply.chat_id) !== Number(chatId)) return json({ error: 'Исходное сообщение не найдено в этом чате' }, 400);
    if ([...replyQuote].length > 12000 || (replyQuote && !replyQuoteMatches(reply.body, replyQuote))) return json({error: 'Цитата не совпадает с исходным сообщением'}, 400);
  } else if (replyQuote) {
    return json({error: 'Для цитаты нужно исходное сообщение'}, 400);
  }
  const position = Number(form.get('position') || 0);
  const total = Number(form.get('total') || 1);
  const maxMediaGroupAttachments = 20;
  if (!Number.isInteger(position) || !Number.isInteger(total)
    || position < 0 || position >= total || total > maxMediaGroupAttachments || (total > 1 && !clientId)) {
    return json({ error: 'Некорректная медиагруппа' }, 400);
  }
  const groupConflict = () => json({ error: 'Параметры медиагруппы изменились', code: 'MEDIA_GROUP_CONFLICT' }, 409);
  const groupState = () => messageClientId ? env.DB.prepare(`
    SELECT p.chat_id, p.total, p.position, a.client_id AS attachment_client_id
    FROM media_group_parts p JOIN attachments a ON a.id=p.attachment_id
    WHERE p.sender_id=? AND p.client_id=? ORDER BY (p.position=?) DESC LIMIT 1
  `).bind(user.id, messageClientId, position).first() : null;
  let group = await groupState();
  const conflictsWithGroup = () => group && (Number(group.chat_id) !== Number(chatId) || Number(group.total) !== total
    || (Number(group.position) === position && group.attachment_client_id !== clientId));
  if (conflictsWithGroup()) return groupConflict();
  if (clientId && !group) {
    const existingAttachment = await env.DB.prepare('SELECT id FROM attachments WHERE uploader_id = ? AND client_id = ?').bind(user.id, clientId).first();
    if (existingAttachment) {
      const existing = await env.DB.prepare(messageSql('m.id = (SELECT message_id FROM message_attachments WHERE attachment_id = ? LIMIT 1)')).bind(existingAttachment.id).first();
      if (existing) {
        if (Number(existing.chat_id) !== Number(chatId) || existing.client_id !== messageClientId) return groupConflict();
        await repairPendingMessageFanout(env.DB, existing);
        return json({ message: messageJson(existing, user.id), duplicate: true });
      }
    }
  }
  const priorMessage = messageClientId ? await env.DB.prepare('SELECT chat_id FROM messages WHERE sender_id = ? AND client_id = ?').bind(user.id, messageClientId).first() : null;
  if (priorMessage && Number(priorMessage.chat_id) !== Number(chatId)) return json({error: 'Идентификатор медиагруппы уже используется'}, 409);
  const file = form.get('file');
  if (!(file instanceof File) || !file.name) return json({ error: 'Выберите файл' }, 400);
  const candidateContentType = String(file.type || '').toLowerCase().trim();
  let contentType = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(candidateContentType)
    ? candidateContentType
    : 'application/octet-stream';
  const uploadLimit = 100 * 1024 * 1024;
  if (file.size > uploadLimit) {
    return json({ error: 'Файл больше 100 МБ' }, 413);
  }
  contentType = sniffRasterAttachmentType(new Uint8Array(await file.slice(0, 65536).arrayBuffer())) || contentType;
  const extension = file.name.match(/\.[a-z0-9]{1,10}$/i)?.[0]?.toLowerCase() || '';
  // Attempts own immutable objects; the unique DB client_id selects the winner.
  // A delayed retry can never replace bytes already published by another attempt.
  const keySeed = crypto.randomUUID().replaceAll('-', '');
  const key = `${keySeed}${extension}`;
  await env.DB.prepare('INSERT OR IGNORE INTO attachment_storage_reservations(storage_key, user_id, size, created_at) VALUES (?, ?, ?, ?)')
    .bind(key, user.id, file.size, new Date().toISOString()).run();
  const reserved = await env.DB.prepare('SELECT size FROM attachment_storage_reservations WHERE storage_key = ?').bind(key).first();
  if (!reserved || Number(reserved.size) !== file.size) return json({error: 'Повторная загрузка содержит другой файл', code: 'UPLOAD_RETRY_CONFLICT'}, 409);
  const uploadedObject = await env.FILES.put(key, file.stream(), { httpMetadata: { contentType } });
  if (/^(image|video)\//.test(contentType)) {
    for (const [field, variant] of [['preview', 'display'], ['thumbnail', 'thumb']]) {
      try {
        const preview = await validatedPreview(form.get(field));
        if (preview) await env.FILES.put(`${key}.preview-${variant}`, preview.bytes, { httpMetadata: { contentType: preview.contentType } });
      } catch {
        // The original is already stored. Optional variants must not prevent delivery;
        // getAttachment and the client retain the original-media fallback.
      }
    }
  }
  const kind = form.get('kind') === 'voice' || contentType.startsWith('audio/') ? 'voice' : 'file';
  const mediaDimension = (name) => {
    const value = Number(form.get(name));
    return Number.isInteger(value) && value >= 1 && value <= 8192 ? value : null;
  };
  const mediaWidth = mediaDimension('width');
  const mediaHeight = mediaDimension('height');
  const transcript = kind === 'voice' ? String(form.get('transcript') || '').trim().slice(0, 8000) : '';
  const now = new Date().toISOString();
  const attachment = await env.DB.prepare('INSERT OR IGNORE INTO attachments (chat_id, uploader_id, storage_key, original_name, content_type, size, width, height, kind, client_id, created_at, spoiler) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(chatId, user.id, key, file.name.slice(0, 240), contentType, file.size, mediaWidth, mediaHeight, kind, clientId, now, Number(form.get('spoiler') === '1' && contentType.startsWith('image/'))).run();
  const storedAttachment = attachment.meta.changes
    ? { id: attachment.meta.last_row_id }
    : await env.DB.prepare('SELECT id, chat_id, storage_key, content_type, size FROM attachments WHERE uploader_id = ? AND client_id = ?').bind(user.id, clientId).first();
  if (!attachment.meta.changes) {
    const published = await env.FILES.head(storedAttachment.storage_key);
    const checksum = (object) => object?.checksums?.md5
      ? [...new Uint8Array(object.checksums.md5)].map((byte) => byte.toString(16).padStart(2, '0')).join('') : null;
    const uploadedChecksum = checksum(uploadedObject);
    const identical = Number(storedAttachment.chat_id) === Number(chatId)
      && Number(storedAttachment.size) === file.size && storedAttachment.content_type === contentType
      && uploadedChecksum !== null && uploadedChecksum === checksum(published);
    // These exact keys belong only to this losing attempt, never to the winner.
    try {
      await env.FILES.delete([key, `${key}.preview-display`, `${key}.preview-thumb`]);
      await env.DB.prepare('DELETE FROM attachment_storage_reservations WHERE storage_key = ?').bind(key).run();
    } catch { /* Retain the reservation if orphan cleanup fails; do not undercount storage. */ }
    if (!identical) return json({error: 'Повторная загрузка содержит другой файл', code: 'UPLOAD_RETRY_CONFLICT'}, 409);
  }
  let storedMessage = messageClientId
    ? await env.DB.prepare('SELECT id, chat_id FROM messages WHERE sender_id = ? AND client_id = ?').bind(user.id, messageClientId).first()
    : null;
  if (storedMessage && Number(storedMessage.chat_id) !== Number(chatId)) return json({ error: 'Идентификатор медиагруппы уже используется' }, 409);
  group = await groupState();
  if (conflictsWithGroup()) return groupConflict();
  if (total > 1 && (group || !storedMessage)) {
    const staged = await env.DB.prepare(`
      INSERT INTO media_group_parts
        (sender_id, client_id, chat_id, position, total, attachment_id, body, kind,
         transcript, reply_to_id, reply_quote, created_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM media_group_parts
        WHERE (sender_id=? AND client_id=? AND (chat_id!=? OR total!=? OR position=?)) OR attachment_id=?)
        AND NOT EXISTS (SELECT 1 FROM messages WHERE sender_id=? AND client_id=?)
        AND NOT EXISTS (SELECT 1 FROM message_attachments WHERE attachment_id=?)
    `).bind(user.id, messageClientId, chatId, position, total, storedAttachment.id,
      messageBody || `Медиа · ${total}`, kind === 'voice' ? 'voice' : 'text', transcript, replyToId, replyQuote, now,
      user.id, messageClientId, chatId, total, position, storedAttachment.id, user.id, messageClientId, storedAttachment.id).run();
    const part = await env.DB.prepare(`
      SELECT attachment_id, published_here FROM media_group_parts WHERE sender_id=? AND client_id=? AND position=?
    `).bind(user.id, messageClientId, position).first();
    if (!part || Number(part.attachment_id) !== Number(storedAttachment.id)) return groupConflict();
    const row = await env.DB.prepare(messageSql('m.sender_id=? AND m.client_id=?')).bind(user.id, messageClientId).first();
    const messageCreated = Boolean(staged.meta.changes && part.published_here);
    if (messageCreated && await respondAsTestCompanion(env.DB, chatId, user.id, row.id, 'вложение') === null) {
      await notifyMembers(env.DB, chatId, row.id, user.id, now);
    } else if (!messageCreated && row) {
      await repairPendingMessageFanout(env.DB, row);
    }
    if (context && messageCreated) context.waitUntil(sendPushForMessage(env, chatId, row.id, user.id));
    return json({ message: row ? messageJson(row, user.id) : null, staged: !row,
      duplicate: !staged.meta.changes }, staged.meta.changes ? 201 : 200);
  }
  let messageCreated = !storedMessage;
  if (messageCreated) {
    const body = messageBody || (kind === 'voice' ? 'Голосовое сообщение' : (total > 1 ? `Медиа · ${total}` : file.name.slice(0, 240)));
    const message = await env.DB.prepare('INSERT OR IGNORE INTO messages (chat_id, sender_id, body, kind, attachment_id, transcript, reply_to_id, reply_quote, client_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(chatId, user.id, body, kind === 'voice' ? 'voice' : 'text', storedAttachment.id, transcript, replyToId, replyQuote, messageClientId, now).run();
    storedMessage = message.meta.changes
      ? { id: message.meta.last_row_id, chat_id: chatId }
      : await env.DB.prepare('SELECT id, chat_id FROM messages WHERE sender_id = ? AND client_id = ?').bind(user.id, messageClientId).first();
    messageCreated = Boolean(message.meta.changes);
  }
  const link = await env.DB.prepare(`
    INSERT OR IGNORE INTO message_attachments (message_id, attachment_id, position) SELECT ?, ?, ?
    WHERE ?=1 OR NOT EXISTS (SELECT 1 FROM message_attachments WHERE message_id=? AND position=? AND attachment_id!=?)
  `).bind(storedMessage.id, storedAttachment.id, position, total, storedMessage.id, position, storedAttachment.id).run();
  if (total > 1 && !link.meta.changes) {
    const existingLink = await env.DB.prepare('SELECT 1 FROM message_attachments WHERE message_id=? AND attachment_id=? AND position=?')
      .bind(storedMessage.id, storedAttachment.id, position).first();
    if (!existingLink) return groupConflict();
  }
  if (!messageCreated) await repairPendingMessageFanout(env.DB, storedMessage);
  if (messageCreated && await respondAsTestCompanion(env.DB, chatId, user.id, storedMessage.id, 'вложение') === null) {
    await notifyMembers(env.DB, chatId, storedMessage.id, user.id, now);
  } else if (!messageCreated && attachment.meta.changes) {
    await emitChatEvent(env.DB, chatId, 'chat', { message_id: storedMessage.id, attachments_updated: true });
  }
  const row = await env.DB.prepare(messageSql('m.id = ?')).bind(storedMessage.id).first();
  if (context && messageCreated) context.waitUntil(sendPushForMessage(env, chatId, storedMessage.id, user.id));
  return json({ message: messageJson(row, user.id), duplicate: !attachment.meta.changes }, attachment.meta.changes ? 201 : 200);
}

async function getAttachment(request, env, attachmentId, user) {
  if (!env.FILES) return json({ error: 'Хранилище файлов не подключено' }, 503);
  const row = await env.DB.prepare(`
    SELECT DISTINCT a.* FROM attachments a
    JOIN message_attachments ma ON ma.attachment_id = a.id
    JOIN messages m ON m.id = ma.message_id
    JOIN chat_members cm ON cm.chat_id = m.chat_id
    WHERE a.id = ? AND m.deleted_at IS NULL
      AND cm.user_id = ? AND cm.trashed_at IS NULL AND cm.removed_at IS NULL
  `).bind(attachmentId, user.id).first();
  if (!row) return json({ error: 'Файл не найден' }, 404);
  const playbackParams = new URL(request.url).searchParams;
  if (playbackParams.get('playback_options') === '1' && playbackParams.get('download') !== '1') {
    return json({ qualities: [{ id: 'original', width: row.width || null, height: row.height || null }] });
  }
  if (playbackParams.get('playback_status') === '1' && playbackParams.get('download') !== '1') {
    // This backend stores originals only; never advertise the original as HD/SD.
    return json({ state: 'unavailable' });
  }
  const previewVariant = new URL(request.url).searchParams.get('preview');
  if (previewVariant && new URL(request.url).searchParams.get('download') !== '1') {
    if (!['thumb', 'display', 'full'].includes(previewVariant) || (previewVariant === 'full' && !String(row.content_type).startsWith('image/'))) return json({ error: 'Некорректный размер превью' }, 400);
    // This lightweight backend has no native image codec. Its compatible view
    // is the validated rendition supplied by the uploading client.
    const preview = await env.FILES.get(`${row.storage_key}.preview-${previewVariant === 'full' ? 'display' : previewVariant}`);
    if (!preview) return json({ error: 'Превью пока недоступно', code: 'PREVIEW_UNAVAILABLE' }, 503);
    return new Response(preview.body, { headers: {
      'content-type': preview.httpMetadata?.contentType || 'image/webp',
      'content-length': String(preview.size), 'cache-control': 'private, max-age=86400',
      vary: 'Cookie', 'x-content-type-options': 'nosniff',
    } });
  }
  const rangeRequested = Boolean(request.headers.get('range'));
  let object;
  try { object = await env.FILES.get(row.storage_key, rangeRequested ? { range: request.headers } : undefined); }
  catch { return new Response(null, { status: 416, headers: { 'content-range': `bytes */${row.size}` } }); }
  if (!object) return json({ error: 'Файл недоступен' }, 404);
  const inlineTypes = new Set([
    'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav', 'audio/webm',
    'image/gif', 'image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/bmp', 'image/vnd.microsoft.icon',
    'video/mp4', 'video/webm', 'video/quicktime',
  ]);
  const forceDownload = new URL(request.url).searchParams.get('download') === '1';
  const inline = !forceDownload && inlineTypes.has(String(row.content_type).toLowerCase());
  const headers = new Headers({
    'content-type': row.content_type,
    'cache-control': 'private, max-age=3600, stale-while-revalidate=60',
    vary: 'Cookie',
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.original_name)}`,
    'accept-ranges': 'bytes',
    'x-content-type-options': 'nosniff',
  });
  if (rangeRequested && object.range) {
    const length = Number(object.range.length || 0);
    const offset = Number.isFinite(object.range.offset) ? Number(object.range.offset) : Math.max(0, Number(row.size) - length);
    headers.set('content-length', String(length));
    headers.set('content-range', `bytes ${offset}-${offset + Math.max(0, length - 1)}/${row.size}`);
    return new Response(object.body, { status: 206, headers });
  }
  headers.set('content-length', String(row.size));
  return new Response(object.body, { headers });
}

async function updateAttachmentDimensions(request, db, attachmentId, user) {
  const payload = await request.json().catch(() => ({}));
  const width = Number(payload.width);
  const height = Number(payload.height);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 8192 || height > 8192) {
    return json({ error: 'Некорректный размер медиа' }, 400);
  }
  const visible = await db.prepare(`
    SELECT 1 FROM attachments a
    JOIN message_attachments ma ON ma.attachment_id = a.id
    JOIN messages m ON m.id = ma.message_id
    JOIN chat_members cm ON cm.chat_id = m.chat_id
    WHERE a.id = ? AND m.deleted_at IS NULL
      AND cm.user_id = ? AND cm.trashed_at IS NULL AND cm.removed_at IS NULL
  `).bind(attachmentId, user.id).first();
  if (!visible) return json({ error: 'Файл не найден' }, 404);
  await db.prepare('UPDATE attachments SET width = COALESCE(width, ?), height = COALESCE(height, ?) WHERE id = ?')
    .bind(width, height, attachmentId).run();
  return json({ ok: true, width, height });
}

async function updateInbox(request, db, itemId, user) {
  const payload = await request.json().catch(() => ({}));
  if (!['active', 'later', 'done'].includes(payload.status)) return json({ error: 'Неизвестный статус' }, 400);
  const remindAt = payload.status === 'later' ? normalizeReminder(payload.remind_at) : null;
  if (payload.status === 'later' && !remindAt) return json({ error: 'Выберите корректное время напоминания' }, 400);
  const currentItem = await db.prepare('SELECT id, chat_id, note FROM inbox_items WHERE id = ? AND user_id = ?').bind(itemId, user.id).first();
  if (!currentItem) return json({ error: 'Элемент входящих не найден' }, 404);
  const note = String(payload.note || '').trim().slice(0, 500);
  if (payload.status === 'active') {
    const activeItem = await db.prepare("SELECT id, note FROM inbox_items WHERE user_id = ? AND chat_id = ? AND status = 'active' AND id != ? LIMIT 1")
      .bind(user.id, currentItem.chat_id, itemId).first();
    if (activeItem) {
      const mergedNote = note || currentItem.note || activeItem.note || '';
      await db.batch([
        db.prepare('UPDATE inbox_items SET note = ? WHERE id = ?').bind(mergedNote, activeItem.id),
        db.prepare("UPDATE inbox_items SET status = 'done', remind_at = NULL WHERE id = ?").bind(itemId),
      ]);
      return json({ ok: true, id: activeItem.id, status: 'active', remind_at: null });
    }
  }
  const result = await db.prepare('UPDATE inbox_items SET status = ?, note = ?, remind_at = ? WHERE id = ? AND user_id = ?')
    .bind(payload.status, note, remindAt, itemId, user.id).run();
  if (!result.meta.changes) return json({ error: 'Элемент входящих не найден' }, 404);
  return json({ ok: true, id: itemId, status: payload.status, remind_at: remindAt });
}

async function updateMessage(request, db, messageId, user) {
  const current = await db.prepare('SELECT chat_id, sender_id, body, deleted_at FROM messages WHERE id = ?').bind(messageId).first();
  if (!current || current.sender_id !== user.id || !await isMember(db, current.chat_id, user.id)) return json({ error: 'Сообщение не найдено' }, 404);
  if (current.deleted_at) return json({ error: 'Удалённое сообщение нельзя изменить' }, 409);
  if (providerMediaFromBody(current.body)) return json({ error: 'GIF и стикеры нельзя изменить как текст' }, 409);
  const payload = await request.json().catch(() => ({}));
  const body = String(payload.body || '').trim();
  if (!body || [...body].length > 12000) return json({ error: 'Текст должен содержать от 1 до 12000 символов' }, 400);
  const editedAt = new Date().toISOString();
  await db.prepare('UPDATE messages SET body = ?, edited_at = ? WHERE id = ? AND sender_id = ?').bind(body, editedAt, messageId, user.id).run();
  await emitChatEvent(db, current.chat_id, 'chat', { action: 'message-edited', message_id: messageId });
  const row = await db.prepare(messageSql('m.id = ?')).bind(messageId).first();
  return json({ message: messageJson(row, user.id) });
}

async function updatePinnedMessage(request, db, messageId, user) {
  const message = await db.prepare('SELECT id, chat_id, deleted_at FROM messages WHERE id = ?').bind(messageId).first();
  if (!message || !await isMember(db, message.chat_id, user.id)) return json({ error: 'Сообщение не найдено' }, 404);
  const blocked = await blockedResponse(db, message.chat_id, user.id);
  if (blocked) return blocked;
  if (message.deleted_at) return json({ error: 'Удалённое сообщение нельзя закрепить' }, 409);
  let changed = 0;
  const action = request.method === 'PUT' ? 'message-pinned' : 'message-unpinned';
  if (request.method === 'PUT') {
    const existing = await db.prepare('SELECT 1 AS ok FROM chat_pinned_messages WHERE chat_id = ? AND message_id = ?')
      .bind(message.chat_id, messageId).first();
    if (!existing) {
      const total = await db.prepare('SELECT COUNT(*) AS total FROM chat_pinned_messages WHERE chat_id = ?').bind(message.chat_id).first();
      if (Number(total?.total || 0) >= 50) return json({ error: 'В чате уже закреплено максимальное число сообщений' }, 409);
    }
    const result = await db.prepare(`INSERT OR IGNORE INTO chat_pinned_messages
      (chat_id, message_id, pinned_by, pinned_at) VALUES (?, ?, ?, ?)`)
      .bind(message.chat_id, messageId, user.id, new Date().toISOString()).run();
    changed = result.meta.changes;
  } else {
    const result = await db.prepare('DELETE FROM chat_pinned_messages WHERE chat_id = ? AND message_id = ?')
      .bind(message.chat_id, messageId).run();
    changed = result.meta.changes;
  }
  if (changed) await emitChatEvent(db, message.chat_id, 'chat', { action, message_id: messageId });
  return json({
    ok: true,
    pinned: request.method === 'PUT',
    pinned_messages: await pinnedMessagesForChat(db, message.chat_id, user.id),
  });
}

async function deleteMessage(db, messageId, user) {
  const current = await db.prepare('SELECT chat_id, sender_id, deleted_at FROM messages WHERE id = ?').bind(messageId).first();
  if (!current || current.sender_id !== user.id || !await isMember(db, current.chat_id, user.id)) return json({ error: 'Сообщение не найдено' }, 404);
  if (!current.deleted_at) {
    const deletedAt = new Date().toISOString();
    await db.batch([
      db.prepare("UPDATE messages SET body = '', transcript = '', deleted_at = ?, edited_at = NULL WHERE id = ?").bind(deletedAt, messageId),
      db.prepare('DELETE FROM message_reactions WHERE message_id = ?').bind(messageId),
      db.prepare('DELETE FROM chat_pinned_messages WHERE message_id = ?').bind(messageId),
      db.prepare("UPDATE inbox_items SET status = 'done', remind_at = NULL WHERE message_id = ?").bind(messageId),
    ]);
    await emitChatEvent(db, current.chat_id, 'chat', { action: 'message-deleted', message_id: messageId });
  }
  return json({ ok: true, id: messageId });
}

async function reportMessage(request, db, messageId, user) {
  const message = await db.prepare(`
    SELECT messages.id, messages.chat_id, messages.sender_id, messages.body,
           messages.kind, messages.deleted_at
    FROM messages JOIN chat_members membership ON membership.chat_id = messages.chat_id
    WHERE messages.id = ? AND membership.user_id = ?
      AND membership.trashed_at IS NULL AND membership.removed_at IS NULL
  `).bind(messageId, user.id).first();
  if (!message || message.deleted_at) return json({ error: 'Сообщение не найдено' }, 404);
  if (Number(message.sender_id) === Number(user.id) || message.kind === 'system') {
    return json({ error: 'На это сообщение нельзя пожаловаться' }, 409);
  }
  const payload = await request.json().catch(() => ({}));
  const reason = String(payload.reason || '').trim().toLowerCase();
  const details = String(payload.details || '').trim();
  if (!['spam', 'scam', 'harassment', 'other'].includes(reason)) return json({ error: 'Выберите причину жалобы' }, 400);
  if (details.length > 500) return json({ error: 'Комментарий должен быть не длиннее 500 символов' }, 400);
  const existing = await db.prepare("SELECT id FROM abuse_reports WHERE reporter_id = ? AND message_id = ? AND status = 'open'")
    .bind(user.id, messageId).first();
  if (existing) return json({ ok: true, report_id: existing.id, status: 'open', duplicate: true });
  const excerpt = String(message.body || '').replace(/\s+/g, ' ').trim().slice(0, 500);
  const result = await db.prepare(`
    INSERT INTO abuse_reports
      (reporter_id, chat_id, message_id, subject_user_id, message_excerpt,
       reason, details, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)
  `).bind(user.id, message.chat_id, messageId, message.sender_id, excerpt, reason, details, new Date().toISOString()).run();
  return json({ ok: true, report_id: result.meta.last_row_id, status: 'open', duplicate: false }, 201);
}

async function toggleReaction(request, db, messageId, user) {
  const message = await db.prepare('SELECT chat_id, deleted_at FROM messages WHERE id = ?').bind(messageId).first();
  if (!message || message.deleted_at || !await isMember(db, message.chat_id, user.id)) return json({ error: 'Сообщение не найдено' }, 404);
  const blocked = await blockedResponse(db, message.chat_id, user.id);
  if (blocked) return blocked;
  const payload = await request.json().catch(() => ({}));
  const emoji = String(payload.emoji || '');
  if (!ALLOWED_REACTIONS.has(emoji)) return json({ error: 'Эта реакция недоступна' }, 400);
  const existing = await db.prepare('SELECT 1 AS ok FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').bind(messageId, user.id, emoji).first();
  const desired = typeof payload.active === 'boolean' ? payload.active : !existing;
  if (!desired && existing) await db.prepare('DELETE FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').bind(messageId, user.id, emoji).run();
  if (desired && !existing) await db.prepare('INSERT INTO message_reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)').bind(messageId, user.id, emoji, new Date().toISOString()).run();
  await emitChatEvent(db, message.chat_id, 'chat', { action: 'reaction', message_id: messageId });
  const row = await db.prepare(messageSql('m.id = ?')).bind(messageId).first();
  return json({ message: messageJson(row, user.id) });
}

async function postponeMessage(request, db, messageId, user) {
  const message = await db.prepare('SELECT chat_id FROM messages WHERE id = ? AND deleted_at IS NULL').bind(messageId).first();
  if (!message || !await isMember(db, message.chat_id, user.id)) return json({ error: 'Сообщение не найдено' }, 404);
  const payload = await request.json().catch(() => ({}));
  const remindAt = normalizeReminder(payload.remind_at);
  if (!remindAt) return json({ error: 'Выберите корректное время напоминания' }, 400);
  const note = String(payload.note || '').trim().slice(0, 500);
  const existing = await db.prepare("SELECT id FROM inbox_items WHERE user_id = ? AND chat_id = ? AND status = 'active' LIMIT 1").bind(user.id, message.chat_id).first();
  if (existing) {
    await db.prepare("UPDATE inbox_items SET message_id = ?, status = 'later', remind_at = ?, note = ? WHERE id = ?").bind(messageId, remindAt, note, existing.id).run();
    return json({ ok: true, id: existing.id, status: 'later', remind_at: remindAt });
  }
  const now = new Date().toISOString();
  const result = await db.prepare("INSERT INTO inbox_items (user_id, chat_id, message_id, kind, status, remind_at, note, created_at) VALUES (?, ?, ?, 'reply', 'later', ?, ?, ?)")
    .bind(user.id, message.chat_id, messageId, remindAt, note, now).run();
  return json({ ok: true, id: result.meta.last_row_id, status: 'later', remind_at: remindAt }, 201);
}

async function saveDraft(request, db, chatId, user) {
  if (!await isMember(db, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
  const payload = await request.json().catch(() => ({}));
  const body = String(payload.body || '');
  if ([...body].length > 12000) return json({ error: 'Черновик длиннее 12000 символов' }, 400);
  const replyToId = Number.isInteger(payload.reply_to_id) ? payload.reply_to_id : null;
  const replyQuote = String(payload.reply_quote || '');
  if (replyToId) {
    const reply = await db.prepare('SELECT chat_id, body FROM messages WHERE id = ? AND deleted_at IS NULL').bind(replyToId).first();
    if (!reply || reply.chat_id !== chatId) return json({ error: 'Исходное сообщение не найдено' }, 400);
    if ([...replyQuote].length > 12000 || (replyQuote && !replyQuoteMatches(reply.body, replyQuote))) return json({error: 'Цитата не совпадает с исходным сообщением'}, 400);
  } else if (replyQuote) {
    return json({error: 'Для цитаты нужно исходное сообщение'}, 400);
  }
  if (!body.trim() && !replyToId) {
    await db.prepare('DELETE FROM drafts WHERE user_id = ? AND chat_id = ?').bind(user.id, chatId).run();
    const eventCursor = await emitDraftEvent(db, chatId, user.id);
    return json({ ok: true, deleted: true, event_cursor: eventCursor });
  }
  const updatedAt = new Date().toISOString();
  await db.prepare(`
    INSERT INTO drafts (user_id, chat_id, body, reply_to_id, reply_quote, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, chat_id) DO UPDATE SET body = excluded.body,
      reply_to_id = excluded.reply_to_id, reply_quote = excluded.reply_quote, updated_at = excluded.updated_at
  `).bind(user.id, chatId, body, replyToId, replyQuote, updatedAt).run();
  const eventCursor = await emitDraftEvent(db, chatId, user.id, body, replyToId, replyQuote);
  return json({ ok: true, chat_id: chatId, updated_at: updatedAt, event_cursor: eventCursor });
}

async function deleteDraft(db, chatId, user) {
  await db.prepare('DELETE FROM drafts WHERE user_id = ? AND chat_id = ?').bind(user.id, chatId).run();
  const eventCursor = await emitDraftEvent(db, chatId, user.id);
  return json({ ok: true, event_cursor: eventCursor });
}

async function chatMembers(db, chatId, user) {
  const role = await memberRole(db, chatId, user.id);
  if (!role) return json({ error: 'Диалог не найден' }, 404);
  const chat = await db.prepare('SELECT id, title, kind FROM chats WHERE id = ?').bind(chatId).first();
  const rows = await db.prepare(`
    SELECT users.id, users.username, users.display_name, users.avatar, chat_members.role, chat_members.joined_at
    FROM chat_members JOIN users ON users.id = chat_members.user_id
    WHERE chat_members.chat_id = ? AND chat_members.removed_at IS NULL
    ORDER BY chat_members.role = 'admin' DESC, users.display_name
  `).bind(chatId).all();
  return json({ chat, current_role: role.role, members: rows.results });
}

async function addChatMember(request, db, chatId, user) {
  const role = await memberRole(db, chatId, user.id);
  const chat = await db.prepare('SELECT kind FROM chats WHERE id = ?').bind(chatId).first();
  if (!role || role.role !== 'admin' || chat?.kind !== 'group') return json({ error: 'Добавлять участников может администратор группы' }, 403);
  const payload = await request.json().catch(() => ({}));
  const username = normalizeUsername(payload.username);
  const member = await db.prepare('SELECT id FROM users WHERE username = ?').bind(username).first();
  if (!member) return json({ error: 'Пользователь не найден' }, 404);
  const count = await db.prepare('SELECT COUNT(*) AS total FROM chat_members WHERE chat_id = ? AND removed_at IS NULL').bind(chatId).first();
  if (count.total >= 100) return json({ error: 'В группе уже 100 участников' }, 409);
  await db.prepare(`
    INSERT INTO chat_members (chat_id, user_id, role, joined_at, trashed_at, removed_at)
    VALUES (?, ?, 'member', ?, NULL, NULL)
    ON CONFLICT(chat_id, user_id) DO UPDATE SET role = 'member', joined_at = excluded.joined_at,
      trashed_at = NULL, removed_at = NULL
  `).bind(chatId, member.id, new Date().toISOString()).run();
  return chatMembers(db, chatId, user);
}

async function updateChatMember(request, db, chatId, memberId, user) {
  const actor = await memberRole(db, chatId, user.id);
  if (!actor || actor.role !== 'admin') return json({ error: 'Изменять роли может администратор группы' }, 403);
  const payload = await request.json().catch(() => ({}));
  const role = String(payload.role || '');
  if (!['admin', 'member'].includes(role)) return json({ error: 'Неизвестная роль' }, 400);
  if (memberId === user.id && role !== 'admin') {
    const admins = await db.prepare("SELECT COUNT(*) AS total FROM chat_members WHERE chat_id = ? AND role = 'admin' AND removed_at IS NULL").bind(chatId).first();
    if (admins.total <= 1) return json({ error: 'Назначьте другого администратора перед понижением роли' }, 409);
  }
  const result = await db.prepare('UPDATE chat_members SET role = ? WHERE chat_id = ? AND user_id = ?').bind(role, chatId, memberId).run();
  if (!result.meta.changes) return json({ error: 'Участник не найден' }, 404);
  return chatMembers(db, chatId, user);
}

async function removeChatMember(db, chatId, memberId, user) {
  const actor = await memberRole(db, chatId, user.id);
  const chat = await db.prepare('SELECT kind FROM chats WHERE id = ?').bind(chatId).first();
  if (!actor || chat?.kind !== 'group') return json({ error: 'Группа не найдена' }, 404);
  if (memberId !== user.id && actor.role !== 'admin') return json({ error: 'Удалять участников может администратор группы' }, 403);
  const target = await memberRole(db, chatId, memberId);
  if (!target) return json({ error: 'Участник не найден' }, 404);
  if (target.role === 'admin') {
    const admins = await db.prepare("SELECT COUNT(*) AS total FROM chat_members WHERE chat_id = ? AND role = 'admin' AND removed_at IS NULL").bind(chatId).first();
    const members = await db.prepare('SELECT COUNT(*) AS total FROM chat_members WHERE chat_id = ? AND removed_at IS NULL').bind(chatId).first();
    if (admins.total <= 1 && members.total > 1) return json({ error: 'Перед выходом назначьте другого администратора' }, 409);
  }
  await db.batch([
    db.prepare('DELETE FROM drafts WHERE user_id = ? AND chat_id = ?').bind(memberId, chatId),
    db.prepare('DELETE FROM inbox_items WHERE user_id = ? AND chat_id = ?').bind(memberId, chatId),
    db.prepare('DELETE FROM chat_read_state WHERE user_id = ? AND chat_id = ?').bind(memberId, chatId),
    db.prepare('DELETE FROM chat_members WHERE chat_id = ? AND user_id = ?').bind(chatId, memberId),
    db.prepare('DELETE FROM realtime_events WHERE user_id = ? AND chat_id = ?').bind(memberId, chatId),
    db.prepare("INSERT INTO realtime_events(user_id,chat_id,kind,payload,created_at) VALUES (?,?,'chat',?,?)")
      .bind(memberId, chatId, eventPayload({action: 'access-revoked'}), new Date().toISOString()),
  ]);
  return json({ ok: true, left: memberId === user.id });
}

async function chatModeration(db, chatId, user) {
  if (!await isGroupAdmin(db, chatId, user.id)) return json({ error: 'Очередь доступна администраторам группы' }, 403);
  const [reports, invites] = await Promise.all([
    db.prepare(`
      SELECT report.id, report.message_id, report.message_excerpt, report.reason,
             report.details, report.status, report.created_at,
             reporter.display_name AS reporter_name, reporter.username AS reporter_username,
             subject.display_name AS subject_name, subject.username AS subject_username,
             message.deleted_at AS message_deleted_at
      FROM abuse_reports report
      JOIN users reporter ON reporter.id = report.reporter_id
      LEFT JOIN users subject ON subject.id = report.subject_user_id
      LEFT JOIN messages message ON message.id = report.message_id
      WHERE report.chat_id = ? AND report.status = 'open'
      ORDER BY report.created_at, report.id LIMIT 100
    `).bind(chatId).all(),
    db.prepare(`
      SELECT invite.token, invite.expires_at, invite.created_at, invite.revoked_at,
             invite.use_count, creator.display_name AS creator_name
      FROM chat_invites invite JOIN users creator ON creator.id = invite.created_by
      WHERE invite.chat_id = ?
      ORDER BY invite.created_at DESC LIMIT 30
    `).bind(chatId).all(),
  ]);
  return json({
    reports: reports.results,
    invites: invites.results.map((invite) => ({ ...invite, url: `/#invite=${invite.token}` })),
  });
}

async function reviewReport(request, db, reportId, user) {
  const report = await db.prepare('SELECT id, chat_id, message_id, status FROM abuse_reports WHERE id = ?').bind(reportId).first();
  if (!report || !await isGroupAdmin(db, report.chat_id, user.id)) return json({ error: 'Жалоба не найдена' }, 404);
  if (report.status !== 'open') return json({ error: 'Жалоба уже рассмотрена' }, 409);
  const payload = await request.json().catch(() => ({}));
  const action = String(payload.action || '').trim();
  if (!['dismiss', 'remove_message'].includes(action)) return json({ error: 'Неизвестное решение' }, 400);
  const reviewedAt = new Date().toISOString();
  let status = 'dismissed';
  let resolution = 'no_violation';
  if (action === 'remove_message' && report.message_id) {
    await db.batch([
      db.prepare("UPDATE messages SET body = '', transcript = '', deleted_at = COALESCE(deleted_at, ?), edited_at = NULL WHERE id = ? AND chat_id = ?")
        .bind(reviewedAt, report.message_id, report.chat_id),
      db.prepare('DELETE FROM message_reactions WHERE message_id = ?').bind(report.message_id),
      db.prepare("UPDATE inbox_items SET status = 'done', remind_at = NULL WHERE message_id = ?").bind(report.message_id),
      db.prepare("UPDATE abuse_reports SET status = 'actioned', reviewed_by = ?, reviewed_at = ?, resolution = 'message_removed' WHERE id = ? AND status = 'open'")
        .bind(user.id, reviewedAt, reportId),
    ]);
    await emitChatEvent(db, report.chat_id, 'chat', { action: 'message-deleted', message_id: report.message_id, moderated: true }, user.id);
    status = 'actioned';
    resolution = 'message_removed';
  } else {
    await db.prepare("UPDATE abuse_reports SET status = 'dismissed', reviewed_by = ?, reviewed_at = ?, resolution = 'no_violation' WHERE id = ? AND status = 'open'")
      .bind(user.id, reviewedAt, reportId).run();
  }
  return json({ ok: true, report_id: reportId, status, resolution });
}

async function createInvite(db, chatId, user) {
  if (!await isGroupAdmin(db, chatId, user.id)) return json({ error: 'Создать приглашение может администратор группы' }, 403);
  const token = crypto.randomUUID().replaceAll('-', '');
  const now = new Date();
  const expires = new Date(now.getTime() + 7 * 86400000).toISOString();
  await db.prepare('INSERT INTO chat_invites (token, chat_id, created_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(token, chatId, user.id, expires, now.toISOString()).run();
  return json({ token, url: `/#invite=${token}`, expires_at: expires }, 201);
}

async function revokeInvite(db, chatId, token, user) {
  if (!await isGroupAdmin(db, chatId, user.id)) return json({ error: 'Отозвать приглашение может администратор группы' }, 403);
  const result = await db.prepare(`
    UPDATE chat_invites SET revoked_at = COALESCE(revoked_at, ?), revoked_by = COALESCE(revoked_by, ?)
    WHERE token = ? AND chat_id = ?
  `).bind(new Date().toISOString(), user.id, token, chatId).run();
  return result.meta.changes ? json({ ok: true, token }) : json({ error: 'Приглашение не найдено' }, 404);
}

async function joinInvite(db, token, user) {
  const invite = await db.prepare('SELECT chat_id, expires_at, revoked_at FROM chat_invites WHERE token = ?').bind(token).first();
  if (!invite || invite.revoked_at || invite.expires_at < new Date().toISOString()) return json({ error: 'Приглашение недействительно или устарело' }, 404);
  const count = await db.prepare('SELECT COUNT(*) AS total FROM chat_members WHERE chat_id = ?').bind(invite.chat_id).first();
  if (count.total >= 100) return json({ error: 'В группе уже 100 участников' }, 409);
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO chat_members (chat_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").bind(invite.chat_id, user.id, new Date().toISOString()),
    db.prepare('UPDATE chat_invites SET use_count = use_count + 1 WHERE token = ?').bind(token),
  ]);
  const chat = await db.prepare('SELECT * FROM chats WHERE id = ?').bind(invite.chat_id).first();
  return json({ chat: await chatForUser(db, chat, user.id) });
}

async function sessions(request, db, user) {
  await touchSession(request, db, user);
  const currentId = String(request.headers.get('x-takt-device-id') || '');
  const rows = await db.prepare('SELECT id, label, public_key, created_at, last_seen, revoked_at FROM app_sessions WHERE user_id = ? ORDER BY last_seen DESC').bind(user.id).all();
  return json({ sessions: rows.results.map((item) => ({ ...item, current: item.id === currentId })) });
}

async function e2eeDevices(request, db, user) {
  const currentId = String(request.headers.get('x-takt-device-id') || '');
  const rows = await db.prepare(`
    SELECT device.device_id, device.identity_key, device.cipher_suite, device.status,
           device.created_at, device.approved_at, device.approved_by_device_id,
           device.revoked_at, session.label, session.last_seen,
           (SELECT COUNT(*) FROM mls_key_packages package
            WHERE package.device_id = device.device_id AND package.claimed_at IS NULL
              AND package.expires_at > ?) AS available_key_packages
    FROM e2ee_devices device
    LEFT JOIN app_sessions session ON session.id = device.device_id
    WHERE device.user_id = ? ORDER BY device.created_at
  `).bind(new Date().toISOString(), user.id).all();
  return json({
    protocol: 'MLS 1.0', cipher_suite: MLS_CIPHER_SUITE,
    devices: rows.results.map((item) => ({ ...item, current: item.device_id === currentId })),
  });
}

async function registerE2eeDevice(request, db, user) {
  const deviceId = String(request.headers.get('x-takt-device-id') || '');
  if (!validDeviceId(deviceId)) return json({ error: 'Не удалось определить это устройство', code: 'DEVICE_REQUIRED' }, 400);
  const payload = await request.json().catch(() => ({}));
  const identity = canonicalBase64Url(payload.identity_key, 32, 128);
  const credential = canonicalBase64Url(payload.credential, 32, 4096);
  const suite = String(payload.cipher_suite || MLS_CIPHER_SUITE);
  if (!identity || !credential || suite !== MLS_CIPHER_SUITE || !Array.isArray(payload.key_packages) || payload.key_packages.length < 1 || payload.key_packages.length > 50) {
    return json({ error: 'Некорректные MLS-ключи устройства', code: 'INVALID_KEY_MATERIAL' }, 400);
  }
  const parsedPackages = [];
  const references = new Set();
  for (const item of payload.key_packages) {
    const encoded = canonicalBase64Url(item?.data, 64, 65536);
    const expiresAt = mlsKeyPackageExpiry(item?.expires_at);
    if (!encoded || !expiresAt) return json({ error: 'Некорректный или просроченный MLS KeyPackage', code: 'INVALID_KEY_PACKAGE' }, 400);
    const reference = await sha256Hex(encoded.bytes);
    if (references.has(reference)) return json({ error: 'MLS KeyPackage повторяется', code: 'DUPLICATE_KEY_PACKAGE' }, 400);
    references.add(reference);
    parsedPackages.push({ reference, encoded: encoded.encoded, expiresAt });
  }

  const quotaNow = new Date().toISOString();
  await db.prepare('DELETE FROM mls_key_packages WHERE user_id = ? AND expires_at <= ?').bind(user.id, quotaNow).run();
  const retained = await db.prepare('SELECT reference, device_id FROM mls_key_packages WHERE user_id = ?').bind(user.id).all();
  const known = new Set(retained.results.map(row => row.reference));
  const added = parsedPackages.filter(item => !known.has(item.reference)).length;
  if (retained.results.length + added > 500 || retained.results.filter(row => row.device_id === deviceId).length + added > 100) {
    return json({error: 'Достигнут лимит KeyPackage', code: 'KEY_PACKAGE_QUOTA'}, 409);
  }
  const existing = await db.prepare('SELECT identity_key, status, approval_challenge FROM e2ee_devices WHERE device_id = ? AND user_id = ?').bind(deviceId, user.id).first();
  if (existing && existing.identity_key !== identity.encoded) return json({ error: 'Ключ устройства изменился. Сначала отзовите прежнее устройство.', code: 'IDENTITY_KEY_CHANGED' }, 409);
  if (existing?.status === 'revoked') return json({ error: 'E2EE-устройство отозвано', code: 'DEVICE_REVOKED' }, 409);
  const created = !existing;
  const now = new Date().toISOString();
  let status = existing?.status;
  let challenge = existing?.approval_challenge;
  if (!existing) {
    const active = await db.prepare("SELECT COUNT(*) AS total FROM e2ee_devices WHERE user_id = ?").bind(user.id).first();
    status = Number(active?.total || 0) ? 'pending' : 'active';
    challenge = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(18)));
    await db.prepare(`
      INSERT INTO e2ee_devices
        (device_id, user_id, identity_key, credential, cipher_suite, status,
         approval_challenge, created_at, approved_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(deviceId, user.id, identity.encoded, credential.encoded, suite, status, challenge, now, status === 'active' ? now : null).run();
  } else {
    await db.prepare('UPDATE e2ee_devices SET credential = ?, cipher_suite = ? WHERE device_id = ? AND user_id = ?')
      .bind(credential.encoded, suite, deviceId, user.id).run();
  }
  for (const item of parsedPackages) {
    await db.prepare(`
      INSERT OR IGNORE INTO mls_key_packages
        (reference, user_id, device_id, cipher_suite, key_package, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(item.reference, user.id, deviceId, suite, item.encoded, now, item.expiresAt).run();
  }
  const available = await db.prepare('SELECT COUNT(*) AS total FROM mls_key_packages WHERE device_id = ? AND claimed_at IS NULL AND expires_at > ?').bind(deviceId, now).first();
  return json({
    device: { device_id: deviceId, status, identity_key: identity.encoded, cipher_suite: suite, available_key_packages: Number(available?.total || 0) },
    approval_required: status === 'pending', approval_challenge: status === 'pending' ? challenge : null,
  }, created ? 201 : 200);
}

async function approveE2eeDevice(request, db, deviceId, user) {
  const approverId = String(request.headers.get('x-takt-device-id') || '');
  const [approver, target, payload] = await Promise.all([
    db.prepare("SELECT identity_key FROM e2ee_devices WHERE device_id = ? AND user_id = ? AND status = 'active'").bind(approverId, user.id).first(),
    db.prepare('SELECT approval_challenge, status, identity_key FROM e2ee_devices WHERE device_id = ? AND user_id = ?').bind(deviceId, user.id).first(),
    request.json().catch(() => ({})),
  ]);
  if (!approver) return json({ error: 'Подтвердить устройство может только уже доверенное устройство', code: 'TRUSTED_DEVICE_REQUIRED' }, 403);
  if (!target || target.status !== 'pending') return json({ error: 'Ожидающее устройство не найдено', code: 'PENDING_DEVICE_NOT_FOUND' }, 404);
  if (deviceId === approverId || String(payload.challenge || '') !== String(target.approval_challenge)) {
    return json({ error: 'Код подтверждения не совпадает', code: 'APPROVAL_CHALLENGE_MISMATCH' }, 403);
  }
  const signature = canonicalBase64Url(payload.approval_signature, 64, 64);
  const publicKey = canonicalBase64Url(approver.identity_key, 32, 32);
  const signed = textEncoder.encode(`takt-e2ee-approve-v1\n${user.id}\n${approverId}\n${deviceId}\n${target.identity_key}\n${payload.challenge}`);
  try {
    if (!signature || !publicKey) throw new Error('missing proof');
    const key = await crypto.subtle.importKey('raw', publicKey.bytes, 'Ed25519', false, ['verify']);
    if (!await crypto.subtle.verify('Ed25519', key, signature.bytes, signed)) throw new Error('invalid proof');
  } catch { return json({error: 'Нужна подпись доверенного устройства', code: 'DEVICE_PROOF_REQUIRED'}, 403); }
  const now = new Date().toISOString();
  const approved = await db.prepare("UPDATE e2ee_devices SET status = 'active', approved_at = ?, approved_by_device_id = ? WHERE device_id = ? AND user_id = ? AND status = 'pending' AND EXISTS (SELECT 1 FROM e2ee_devices trusted WHERE trusted.device_id = ? AND trusted.user_id = ? AND trusted.status = 'active' AND trusted.identity_key = ?)")
    .bind(now, approverId, deviceId, user.id, approverId, user.id, approver.identity_key).run();
  if (!approved.meta.changes) return json({error: 'Состояние устройств изменилось', code: 'DEVICE_STATE_CHANGED'}, 409);
  return json({ ok: true, device_id: deviceId, status: 'active', approved_at: now });
}

async function revokeE2eeDevice(request, db, deviceId, user) {
  const currentId = String(request.headers.get('x-takt-device-id') || '');
  const trusted = await db.prepare("SELECT 1 AS ok FROM e2ee_devices WHERE device_id = ? AND user_id = ? AND status = 'active'").bind(currentId, user.id).first();
  if (!trusted) return json({ error: 'Отзыв доступен только доверенному устройству', code: 'TRUSTED_DEVICE_REQUIRED' }, 403);
  const now = new Date().toISOString();
  const changed = await db.prepare("UPDATE e2ee_devices SET status = 'revoked', revoked_at = ? WHERE device_id = ? AND user_id = ? AND status != 'revoked'").bind(now, deviceId, user.id).run();
  if (!changed.meta.changes) return json({ error: 'E2EE-устройство не найдено', code: 'DEVICE_NOT_FOUND' }, 404);
  await db.prepare('DELETE FROM mls_key_packages WHERE device_id = ? AND claimed_at IS NULL').bind(deviceId).run();
  return json({ ok: true, device_id: deviceId, status: 'revoked', revoked_at: now });
}

async function claimE2eeKeyPackages(request, db, user) {
  const requesterId = String(request.headers.get('x-takt-device-id') || '');
  const requester = await db.prepare("SELECT 1 AS ok FROM e2ee_devices WHERE device_id = ? AND user_id = ? AND status = 'active'").bind(requesterId, user.id).first();
  if (!requester) return json({ error: 'Сначала активируйте E2EE на этом устройстве', code: 'TRUSTED_DEVICE_REQUIRED' }, 403);
  const payload = await request.json().catch(() => ({}));
  const username = normalizeUsername(payload.username);
  const claimId = String(payload.claim_id || '');
  if (!validDeviceId(claimId)) return json({ error: 'Некорректный идентификатор запроса KeyPackage', code: 'INVALID_CLAIM_ID' }, 400);
  const targetUser = await db.prepare('SELECT id, username FROM users WHERE username = ?').bind(username).first();
  if (!targetUser) return json({ error: 'Пользователь не найден', code: 'USER_NOT_FOUND' }, 404);
  if (targetUser.id !== user.id) {
    const sharedChat = await db.prepare(`
      SELECT 1 AS ok FROM chat_members own
      JOIN chat_members peer ON peer.chat_id = own.chat_id
      WHERE own.user_id = ? AND peer.user_id = ? AND own.removed_at IS NULL AND own.trashed_at IS NULL AND peer.removed_at IS NULL AND peer.trashed_at IS NULL LIMIT 1
    `).bind(user.id, targetUser.id).first();
    if (!sharedChat) return json({ error: 'Сначала создайте общий чат', code: 'SHARED_CHAT_REQUIRED' }, 403);
  }
  const previous = await db.prepare(`
    SELECT package.reference, package.key_package, package.expires_at,
           device.device_id, device.identity_key, device.credential, device.cipher_suite
    FROM mls_key_packages package
    JOIN e2ee_devices device ON device.device_id = package.device_id
    WHERE package.user_id = ? AND package.claimed_by_device_id = ? AND package.claim_id = ?
    ORDER BY package.id
  `).bind(targetUser.id, requesterId, claimId).all();
  if (previous.results.length) return json({ user: targetUser, key_packages: previous.results });
  const devices = await db.prepare("SELECT device_id, identity_key, credential, cipher_suite FROM e2ee_devices WHERE user_id = ? AND status = 'active' AND device_id != ? ORDER BY created_at")
    .bind(targetUser.id, targetUser.id === user.id ? requesterId : '').all();
  const now = new Date().toISOString();
  const claimed = [];
  for (const device of devices.results) {
    const keyPackage = await db.prepare(`
      UPDATE mls_key_packages SET claimed_at = ?, claimed_by_device_id = ?, claim_id = ?
      WHERE id = (
        SELECT id FROM mls_key_packages
        WHERE device_id = ? AND claimed_at IS NULL AND expires_at > ?
        ORDER BY id LIMIT 1
      ) AND claimed_at IS NULL
      RETURNING reference, key_package, expires_at
    `).bind(now, requesterId, claimId, device.device_id, now).first();
    if (keyPackage) claimed.push({
      device_id: device.device_id, identity_key: device.identity_key, credential: device.credential,
      cipher_suite: device.cipher_suite, reference: keyPackage.reference,
      key_package: keyPackage.key_package, expires_at: keyPackage.expires_at,
    });
  }
  if (!claimed.length) return json({ error: 'Для устройств получателя закончились одноразовые KeyPackage', code: 'KEY_PACKAGES_EXHAUSTED' }, 409);
  return json({ user: targetUser, key_packages: claimed });
}

async function revokeSession(db, sessionId, user) {
  const now = new Date().toISOString();
  const result = await db.prepare('UPDATE app_sessions SET revoked_at = ? WHERE id = ? AND user_id = ?').bind(now, sessionId, user.id).run();
  if (!result.meta.changes) return json({ error: 'Сеанс не найден' }, 404);
  await db.batch([
    db.prepare("UPDATE e2ee_devices SET status = 'revoked', revoked_at = ? WHERE device_id = ? AND user_id = ? AND status != 'revoked'").bind(now, sessionId, user.id),
    db.prepare('DELETE FROM mls_key_packages WHERE device_id = ? AND claimed_at IS NULL').bind(sessionId),
  ]);
  return json({ ok: true });
}

async function exportUserData(db, user) {
  const chats = await db.prepare('SELECT chats.* FROM chats JOIN chat_members ON chat_members.chat_id = chats.id WHERE chat_members.user_id = ? AND chat_members.removed_at IS NULL AND chat_members.trashed_at IS NULL ORDER BY chats.id').bind(user.id).all();
  const messages = await db.prepare(`${messageSql('m.chat_id IN (SELECT chat_id FROM chat_members WHERE user_id = ? AND removed_at IS NULL AND trashed_at IS NULL) AND m.deleted_at IS NULL')} ORDER BY m.id`).bind(user.id).all();
  const inbox = await db.prepare('SELECT * FROM inbox_items WHERE user_id = ? ORDER BY id').bind(user.id).all();
  const drafts = await db.prepare('SELECT * FROM drafts WHERE user_id = ? ORDER BY updated_at').bind(user.id).all();
  const favorites = await db.prepare('SELECT * FROM media_favorites WHERE user_id = ? ORDER BY created_at').bind(user.id).all();
  const emojiFavorites = await db.prepare('SELECT emoji, created_at FROM emoji_favorites WHERE user_id = ? ORDER BY created_at').bind(user.id).all();
  const pinnedMessages = await db.prepare(`SELECT pinned.* FROM chat_pinned_messages pinned
    JOIN chat_members membership ON membership.chat_id = pinned.chat_id
    WHERE membership.user_id = ? AND membership.removed_at IS NULL AND membership.trashed_at IS NULL ORDER BY pinned.chat_id, pinned.pinned_at`).bind(user.id).all();
  return json({ exported_at: new Date().toISOString(), user, chats: chats.results, messages: messages.results.map((row) => messageJson(row, user.id)), inbox: inbox.results, drafts: drafts.results, media_favorites: favorites.results, emoji_favorites: emojiFavorites.results, pinned_messages: pinnedMessages.results });
}

const summaryItem = (row) => ({ message_id: row.id, text: String(row.transcript || row.body || row.original_name || '').slice(0, 240), sender: row.display_name, created_at: row.created_at });

async function chatSummary(db, chatId, user) {
  if (!await isMember(db, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
  const rows = await db.prepare(`${messageSql('m.chat_id = ? AND m.deleted_at IS NULL')} ORDER BY m.id DESC LIMIT 120`).bind(chatId).all();
  const ordered = [...rows.results].reverse();
  const decisions = ordered.filter((row) => /решил|договор|перенос|утверд|выбра|итог|будет/i.test(`${row.body || ''} ${row.transcript || ''}`)).slice(-4).map(summaryItem);
  const actions = ordered.filter((row) => /\?|нужно|пожалуйста|пришл|проверь|ответ|подтверд|сдела/i.test(`${row.body || ''} ${row.transcript || ''}`)).slice(-4).map(summaryItem);
  const files = ordered.filter((row) => row.attachment_id).slice(-4).map(summaryItem);
  return json({
    generated_at: new Date().toISOString(),
    source_count: ordered.length,
    decisions,
    actions,
    files,
    other_count: Math.max(0, ordered.length - new Set([...decisions, ...actions, ...files].map((item) => item.message_id)).size),
    method: 'extractive',
  });
}

async function createCall(request, db, chatId, user) {
  if (!await isMember(db, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
  if (await db.prepare('SELECT 1 AS ok FROM chats WHERE id = ? AND saved_owner_id = ?').bind(chatId, user.id).first()) {
    return json({ error: 'В Избранном звонки недоступны' }, 409);
  }
  const blocked = await blockedResponse(db, chatId, user.id);
  if (blocked) return blocked;
  const count = await db.prepare('SELECT COUNT(*) AS total FROM chat_members WHERE chat_id = ?').bind(chatId).first();
  if (count.total !== 2) return json({ error: 'В beta звонки доступны в личных чатах' }, 409);
  const payload = await request.json().catch(() => ({}));
  const mode = payload.mode === 'video' ? 'video' : 'audio';
  const now = new Date().toISOString();
  await db.prepare("UPDATE calls SET status = 'ended', ended_at = ? WHERE chat_id = ? AND status IN ('ringing', 'active')").bind(now, chatId).run();
  const id = crypto.randomUUID();
  await db.prepare("INSERT INTO calls (id, chat_id, initiator_id, mode, status, created_at) VALUES (?, ?, ?, ?, 'ringing', ?)").bind(id, chatId, user.id, mode, now).run();
  await emitChatEvent(db, chatId, 'call', { call_id: id, status: 'ringing', mode, initiator_id: user.id }, user.id);
  return json({ call: { id, chat_id: chatId, initiator_id: user.id, mode, status: 'ringing', created_at: now } }, 201);
}

async function callState(db, callId, user) {
  const call = await db.prepare(`
    SELECT calls.*, users.display_name AS initiator_name FROM calls
    JOIN users ON users.id = calls.initiator_id
    JOIN chat_members ON chat_members.chat_id = calls.chat_id AND chat_members.user_id = ?
    WHERE calls.id = ? AND chat_members.removed_at IS NULL AND chat_members.trashed_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM user_blocks b JOIN chat_members peer ON peer.chat_id = calls.chat_id
                JOIN chats scope ON scope.id = calls.chat_id AND scope.kind = 'direct'
        WHERE (b.blocker_id = chat_members.user_id AND b.blocked_id = peer.user_id)
           OR (b.blocked_id = chat_members.user_id AND b.blocker_id = peer.user_id))
  `).bind(user.id, callId).first();
  return call ? json({ call }) : json({ error: 'Звонок не найден' }, 404);
}

async function updateCall(request, db, callId, user) {
  const call = await db.prepare('SELECT chat_id, initiator_id, mode, status FROM calls WHERE id = ?').bind(callId).first();
  if (!call || !await isMember(db, call.chat_id, user.id)) return json({ error: 'Звонок не найден' }, 404);
  const blocked = await blockedResponse(db, call.chat_id, user.id);
  if (blocked) return blocked;
  const payload = await request.json().catch(() => ({}));
  const status = String(payload.status || '');
  if (!['active', 'declined', 'ended'].includes(status)) return json({ error: 'Неизвестный статус звонка' }, 400);
  const endedAt = ['declined', 'ended'].includes(status) ? new Date().toISOString() : null;
  const updated = await db.prepare("UPDATE calls SET status = ?, ended_at = ? WHERE id = ? AND status IN ('ringing', 'active')").bind(status, endedAt, callId).run();
  if (!updated.meta.changes) {
    const terminal = await db.prepare('SELECT status FROM calls WHERE id = ?').bind(callId).first();
    return status === 'active' ? json({ error: 'Звонок уже завершён', status: terminal.status }, 409) : json({ ok: true, status: terminal.status });
  }
  if (call.status === 'ringing' && ['declined', 'ended'].includes(status)) {
    const createdAt = endedAt || new Date().toISOString();
    const notice = await db.prepare(`
      INSERT OR IGNORE INTO messages (chat_id, sender_id, body, kind, client_id, created_at)
      VALUES (?, ?, ?, 'system', ?, ?)
    `).bind(call.chat_id, call.initiator_id, `${CALL_EVENT_PREFIX}missed:${call.mode}`, `call-${callId}`, createdAt).run();
    if (notice.meta.changes) await notifyMembers(db, call.chat_id, notice.meta.last_row_id, call.initiator_id, createdAt);
  }
  await emitChatEvent(db, call.chat_id, 'call', { call_id: callId, status }, user.id);
  return json({ ok: true, status });
}

async function callSignals(request, db, callId, user, url) {
  const call = await db.prepare('SELECT chat_id, status FROM calls WHERE id = ?').bind(callId).first();
  if (!call || !await isMember(db, call.chat_id, user.id)) return json({ error: 'Звонок не найден' }, 404);
  const blocked = await blockedResponse(db, call.chat_id, user.id);
  if (blocked) return blocked;
  if (request.method === 'GET') {
    const after = Math.max(0, Number(url.searchParams.get('after') || 0));
    const rows = await db.prepare('SELECT id, sender_id, payload, created_at FROM call_signals WHERE call_id = ? AND id > ? AND sender_id != ? ORDER BY id LIMIT 100').bind(callId, after, user.id).all();
    return json({ signals: rows.results.map((row) => ({ ...row, payload: JSON.parse(row.payload) })) });
  }
  if (['ended', 'declined'].includes(call.status)) return json({ error: 'Звонок уже завершён' }, 409);
  const payload = await request.json().catch(() => ({}));
  const serialized = JSON.stringify(payload);
  if (serialized.length > 24000) return json({ error: 'Сигнал слишком большой' }, 413);
  const result = await db.prepare('INSERT INTO call_signals (call_id, sender_id, payload, created_at) VALUES (?, ?, ?, ?)').bind(callId, user.id, serialized, new Date().toISOString()).run();
  await emitChatEvent(db, call.chat_id, 'call', { call_id: callId, signal_id: result.meta.last_row_id }, user.id);
  return json({ id: result.meta.last_row_id }, 201);
}

async function search(db, query, user, params = new URLSearchParams(), feedsEnabled = false) {
  const cleaned = query.trim();
  const sender = (params.get('sender') || '').trim().replace(/^@+/, '').toLocaleLowerCase('ru');
  const kind = params.get('kind') || 'all';
  const chatId = Number(params.get('chat_id') || 0), before = Number(params.get('before') || 0);
  const dates = ['from', 'until'].map((key) => params.get(key) || '');
  if ([chatId, before].some((value) => !Number.isSafeInteger(value) || value < 0)
      || cleaned.length > 200 || sender.length > 80 || !['all', 'media', 'files', 'audio', 'links'].includes(kind)
      || dates.some((value) => value && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value))
      || (dates[0] && dates[1] && dates[0] >= dates[1])) return json({ error: 'Проверьте фильтры поиска' }, 400);
  if (chatId && !await isMember(db, chatId, user.id)) return json({ error: 'Диалог не найден' }, 404);
  if (!cleaned && !sender && !chatId && !dates.some(Boolean) && kind === 'all') return json({ query: cleaned, results: [], next_before: null });
  const normalizeSearch = (value) => value.normalize('NFKC').toLocaleLowerCase('ru').replaceAll('ё', 'е');
  const normalized = normalizeSearch(cleaned);
  const tokens = normalized.match(/[\p{L}\p{N}_]+/gu) || [];
  const where = ['m.chat_id IN (SELECT chat_id FROM chat_members WHERE user_id = ? AND trashed_at IS NULL AND removed_at IS NULL)', 'm.deleted_at IS NULL'];
  if (!feedsEnabled && !chatId) where.push('m.chat_id IN (SELECT id FROM chats WHERE feed_key IS NULL)');
  const args = [user.id];
  for (const [condition, value] of [['m.chat_id = ?', chatId], ['m.id < ?', before], ['julianday(m.created_at) >= julianday(?)', dates[0]], ['julianday(m.created_at) < julianday(?)', dates[1]]]) {
    if (value) { where.push(condition); args.push(value); }
  }
  if (['media', 'files', 'audio'].includes(kind)) {
    let type = "(shared.content_type LIKE 'image/%' OR shared.content_type LIKE 'video/%')";
    if (kind === 'files') type = `NOT ${type}`;
    if (kind === 'audio') type = "shared.content_type LIKE 'audio/%'";
    let condition = `EXISTS (SELECT 1 FROM attachments shared WHERE (shared.id = m.attachment_id OR shared.id IN (SELECT attachment_id FROM message_attachments WHERE message_id = m.id)) AND ${type})`;
    if (kind === 'media') condition = `(${condition} OR substr(m.body, 1, 15) = '__TAKT_GIPHY__:' OR ${heroStickerSql})`;
    where.push(condition);
  } else if (kind === 'links') where.push("(m.body LIKE '%.%' OR lower(m.body) LIKE '%http://%' OR lower(m.body) LIKE '%https://%') AND substr(m.body, 1, 15) != '__TAKT_GIPHY__:'");
  const rows = await db.prepare(`${messageSql(where.join(' AND '))} ORDER BY m.id DESC LIMIT 501`).bind(...args).all();
  const results = [];
  let examined = 0;
  for (const row of rows.results.slice(0, 500)) {
    examined += 1;
    if (kind === 'links' && !extractMessageLinks(row.body, 1).length) continue;
    if (sender && !`${row.username} ${row.display_name}`.toLocaleLowerCase('ru').includes(sender)) continue;
    const names = JSON.parse(row.attachments_json || '[]').map((item) => item.name || '').join(' ');
    const haystack = normalizeSearch(`${row.body || ''} ${row.transcript || ''} ${row.original_name || ''} ${names}`);
    const matched = tokens.length ? tokens.every((token) => haystack.includes(token)) : haystack.includes(normalized);
    const score = matched ? 1 : 0;
    if (score) {
      const chat = await db.prepare('SELECT * FROM chats WHERE id = ?').bind(row.chat_id).first();
      results.push({ ...messageJson(row, user.id), score, chat_title: (await chatForUser(db, chat, user.id)).title });
      if (results.length >= 30) break;
    }
  }
  return json({ query: cleaned, results, next_before: examined && examined < rows.results.length ? rows.results[examined - 1].id : null });
}

async function handleRequest(request, env, context) {
  const url = new URL(request.url);
    const youtubeEmbedMatch = url.pathname.match(/^\/embed\/youtube\/([A-Za-z0-9_-]+)$/);
    if (youtubeEmbedMatch && request.method === 'GET') return youtubeEmbedDocument(url, youtubeEmbedMatch[1]);
    const assetCache = url.searchParams.has('v')
      ? 'public, max-age=31536000, immutable'
      : 'public, max-age=3600';
    const hotsAsset = hotsAssets[url.pathname.replace(/^\/(?:assets|static|api)\//, '')];
    if (/^\/(?:assets|static|api)\//.test(url.pathname) && typeof hotsAsset?.data === 'string') return new Response(Uint8Array.from(atob(hotsAsset.data), c => c.charCodeAt(0)), {headers: {
      'content-type': hotsAsset.type, 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff',
    }});
    const spellingAsset = spellingAssets[url.pathname.replace(/^\/assets\//, '')];
    if (url.pathname.startsWith('/assets/') && typeof spellingAsset === 'string') return new Response(Uint8Array.from(atob(spellingAsset), c => c.charCodeAt(0)), {headers: {
      'content-type': url.pathname.endsWith('.js') ? 'application/javascript; charset=utf-8' : url.pathname.endsWith('.txt') ? 'text/plain; charset=utf-8' : 'application/octet-stream',
      'cache-control': assetCache, 'x-content-type-options': 'nosniff',
    }});
    if (url.pathname === '/assets/messenger.css') return new Response(stylesheet, { headers: {
      'content-type': 'text/css; charset=utf-8',
      'cache-control': assetCache,
      'x-content-type-options': 'nosniff',
    } });
    if (url.pathname === '/assets/boot.js' || url.pathname === '/assets/messenger.js') return new Response(url.pathname === '/assets/boot.js' ? bootScript : clientScript, { headers: {
      'content-type': 'application/javascript; charset=utf-8',
      'cache-control': assetCache,
      'x-content-type-options': 'nosniff',
    } });
    if (url.pathname === '/service-worker.js') return new Response(serviceWorker, { headers: {
      'content-type': 'application/javascript; charset=utf-8',
      'cache-control': 'no-cache',
      'service-worker-allowed': '/',
      'x-content-type-options': 'nosniff',
    } });
    if (url.pathname === '/assets/favicon.svg') return new Response(favicon, { headers: {
      'content-type': 'image/svg+xml; charset=utf-8',
      'cache-control': 'public, max-age=86400',
      'x-content-type-options': 'nosniff',
    } });
    if (url.pathname === '/assets/manifest.webmanifest') return new Response(manifest, { headers: {
      'content-type': 'application/manifest+json; charset=utf-8',
      'cache-control': 'public, max-age=3600',
      'x-content-type-options': 'nosniff',
    } });
    if (url.pathname === '/assets/icons/app-icon-180.png') return png(appIcon180);
    if (url.pathname === '/assets/icons/app-icon-192.png') return png(appIcon192);
    if (url.pathname === '/assets/icons/app-icon-512.png') return png(appIcon512);
    if (url.pathname === '/assets/icons/app-icon-deep-192.png') return png(appIconDeep192);
    if (url.pathname === '/assets/icons/app-icon-airy-192.png') return png(appIconAiry192);
    if (url.pathname === '/assets/images/cosmos-real-sky-fast.jpg') return jpeg(cosmosSky);
    const cosmosDetail = cosmosDetails[url.pathname.replace(/^\/assets\/images\//, '')];
    if (url.pathname.startsWith('/assets/images/') && typeof cosmosDetail?.data === 'string') return new Response(Uint8Array.from(atob(cosmosDetail.data), c => c.charCodeAt(0)), {headers: {
      'content-type': cosmosDetail.type, 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff',
    }});
    if (url.pathname === '/assets/images/cosmos-mobile.svg') return new Response(cosmosMobile, { headers: { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff' } });
    if (url.pathname === '/assets/images/og.png') return png(socialPreview);
    if (url.pathname === '/assets/data/gaia-nearby-stars.csv') return new Response(gaiaStars, { headers: {
      'content-type': 'text/csv; charset=utf-8',
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    } });
    if (url.pathname === '/assets/fonts/onest/onest-cyrillic-ext.woff2') return woff2(onestCyrillicExt);
    if (url.pathname === '/assets/fonts/onest/onest-cyrillic.woff2') return woff2(onestCyrillic);
    if (url.pathname === '/assets/fonts/onest/onest-latin.woff2') return woff2(onestLatin);
    if (url.pathname.startsWith('/assets/')) return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
    if (url.pathname.startsWith('/api/')) {
      if (request.method === 'GET' && url.pathname === '/api/version') return json({ release: RELEASE_VERSION });
      if (!env.DB) return json({ error: 'Хранилище не подключено' }, 503);
      if (request.method === 'GET' && url.pathname === '/api/session') {
        const user = await currentUser(request, env.DB);
        const device = user ? await touchSession(request, env.DB, user) : null;
        if (user && !device?.revoked) await reactivateNextSessionInbox(env.DB, user.id);
        return user && !device?.revoked
          ? json({ authenticated: true, hosted_auth: true, demo_available: false, csrf_token: '', user, session_id: device?.id || null })
          : json({ authenticated: false, hosted_auth: true, demo_available: false, session_revoked: Boolean(device?.revoked) });
      }
      if (request.method === 'POST' && url.pathname === '/api/sessions/renew') {
        const user = await currentUser(request, env.DB);
        if (!user) return json({ error: 'Войдите, чтобы открыть Такт', code: 'AUTH_REQUIRED' }, 401);
        const renewalLimit = await consumeRateLimit(env.DB, 'session-renew', `user:${user.id}`, 10, 300);
        if (!renewalLimit.allowed) return rateLimitResponse(renewalLimit);
        const device = await touchSession(request, env.DB, user, true);
        return json({ authenticated: true, hosted_auth: true, session_id: device?.id || null, user });
      }
      if (url.pathname.startsWith('/api/auth/')) return json({ error: 'На опубликованном сайте вход выполняется через аккаунт площадки' }, 400);
      const userOrResponse = await requireUser(request, env.DB);
      if (userOrResponse instanceof Response) return userOrResponse;
      const user = userOrResponse;
      const rateLimited = await enforceMutationRateLimit(env.DB, request, url, user);
      if (rateLimited) return rateLimited;
      const feedGuard = await feedMutationGuard(request, env.DB, user, url);
      if (feedGuard) return feedGuard;
      const youtubePreviewMatch = url.pathname.match(/^\/api\/link-preview\/youtube\/([A-Za-z0-9_-]+)$/);
      if (youtubePreviewMatch && request.method === 'GET') return youtubeLinkPreview(youtubePreviewMatch[1]);
      const youtubeMetadataMatch = url.pathname.match(/^\/api\/link-preview\/youtube\/([A-Za-z0-9_-]+)\/metadata$/);
      if (youtubeMetadataMatch && request.method === 'GET') return youtubeLinkPreviewMetadata(youtubeMetadataMatch[1]);
      const spotifyPreviewMatch=url.pathname.match(/^\/api\/link-preview\/spotify\/track\/([^/]+)(\/cover)?$/);
      if(spotifyPreviewMatch&&request.method==='GET')return spotifyLinkPreview(spotifyPreviewMatch[1],Boolean(spotifyPreviewMatch[2]));
      if (request.method === 'POST' && url.pathname === '/api/cache/clear') return new Response(JSON.stringify({ok:true}), {headers:{'content-type':'application/json','cache-control':'no-store','clear-site-data':'\"cache\"'}});
      if (request.method === 'POST' && url.pathname === '/api/metrics') return collectOperationalMetrics(request, env.DB);
      if (request.method === 'GET' && url.pathname === '/api/dispute-analysis/config') return disputeConfig(request, env, user);
      if (request.method === 'POST' && url.pathname === '/api/dispute-analysis') return disputeAnalysis(request, env, user);
      if (request.method === 'GET' && url.pathname === '/api/e2ee/devices') return e2eeDevices(request, env.DB, user);
      if (request.method === 'PUT' && url.pathname === '/api/e2ee/devices/current') return registerE2eeDevice(request, env.DB, user);
      if (request.method === 'POST' && url.pathname === '/api/e2ee/key-packages/claim') return claimE2eeKeyPackages(request, env.DB, user);
      if (request.method === 'GET' && url.pathname === '/api/media/config') {
        const apiKey = String(env.GIPHY_API_KEY || '').trim();
        return json({ provider: 'giphy', enabled: Boolean(apiKey), api_key: apiKey, rating: 'g', limit: 18 });
      }
      if (request.method === 'GET' && url.pathname === '/api/media/favorites') return mediaFavorites(env.DB, url, user);
      if (request.method === 'GET' && url.pathname === '/api/push/config') {
        return json({
          enabled: Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY),
          native_android_enabled: false,
          public_key: String(env.VAPID_PUBLIC_KEY || ''),
        });
      }
      if (request.method === 'GET' && url.pathname === '/api/notifications/settings') return notificationSettings(env.DB, url, user);
      if (request.method === 'PATCH' && url.pathname === '/api/notifications/settings') return updateNotificationSettings(request, env.DB, user);
      if (request.method === 'PATCH' && url.pathname === '/api/preferences/appearance') return updateAppearance(request, env.DB, user);
      if (request.method === 'PUT' && url.pathname === '/api/push/subscription') return savePushSubscription(request, env.DB, user);
      if (request.method === 'DELETE' && url.pathname === '/api/push/subscription') return deletePushSubscription(request, env.DB, user);
      if (request.method === 'POST' && url.pathname === '/api/push/test') return testPushSubscription(request, env, user);
      if (request.method === 'GET' && url.pathname === '/api/state') {
        await ensureFeedChats(env.DB);
        if (context?.waitUntil) context.waitUntil(refreshAutomaticFeeds(env));
        return state(env.DB, user, supportsFeeds(request));
      }
      if (request.method === 'GET' && url.pathname === '/api/feeds') {
        await ensureFeedChats(env.DB);
        return json({ feeds: await feedCatalog(env.DB, user.id) });
      }
      const subscribeFeedMatch = url.pathname.match(/^\/api\/feeds\/([a-z]+)\/subscribe$/);
      if (subscribeFeedMatch && request.method === 'POST') {
        const response = await subscribeFeed(env.DB, subscribeFeedMatch[1], user);
        if (response.ok && context?.waitUntil) context.waitUntil(refreshAutomaticFeed(env, subscribeFeedMatch[1]));
        return response;
      }
      if (request.method === 'GET' && url.pathname === '/api/events') return boundedRealtimeEvents(env.DB, url, user, supportsFeeds(request));
      if (request.method === 'POST' && url.pathname === '/api/presence') return updatePresence(request, env.DB, user);
      if (request.method === 'PATCH' && url.pathname === '/api/profile') return updateProfile(request, env.DB, user);
      if (request.method === 'PUT' && url.pathname === '/api/profile/avatar') return saveProfileAvatar(request, env, user);
      if (request.method === 'DELETE' && url.pathname === '/api/profile/avatar') return deleteProfileAvatar(env, user);
      if (request.method === 'GET' && url.pathname === '/api/users') return users(env.DB, url.searchParams.get('q') || '', user);
      if (request.method === 'POST' && url.pathname === '/api/chats') return createChat(request, env.DB, user);
      if (request.method === 'GET' && url.pathname === '/api/chats/trash') return trashedChats(env.DB, user, supportsFeeds(request));
      if (request.method === 'GET' && url.pathname === '/api/search') return search(env.DB, url.searchParams.get('q') || '', user, url.searchParams, supportsFeeds(request));
      if (request.method === 'GET' && url.pathname === '/api/sessions') return sessions(request, env.DB, user);
      if (request.method === 'GET' && url.pathname === '/api/export') return exportUserData(env.DB, user);
      if (['PUT', 'DELETE'].includes(request.method) && url.pathname === '/api/emoji/favorites') return updateEmojiFavorite(request, env.DB, user);
      const mediaFavoriteMatch = url.pathname.match(/^\/api\/media\/favorites\/giphy\/([a-zA-Z0-9_-]+)$/);
      if (mediaFavoriteMatch && ['PUT', 'DELETE'].includes(request.method)) return updateMediaFavorite(request, env.DB, mediaFavoriteMatch[1], user);
      const heroFavoriteMatch = url.pathname.match(/^\/api\/media\/favorites\/takt\/([a-zA-Z0-9_-]+)$/);
      if (heroFavoriteMatch && ['PUT', 'DELETE'].includes(request.method)) return updateHeroStickerFavorite(request, env.DB, heroFavoriteMatch[1], user);
      const sessionMatch = url.pathname.match(/^\/api\/sessions\/([a-zA-Z0-9_-]+)$/);
      if (sessionMatch && request.method === 'DELETE') return revokeSession(env.DB, sessionMatch[1], user);
      const profileAvatarMatch = url.pathname.match(/^\/api\/users\/(\d+)\/avatar$/);
      if (profileAvatarMatch && request.method === 'GET') return getProfileAvatar(env, Number(profileAvatarMatch[1]));
      const userBlockMatch = url.pathname.match(/^\/api\/users\/(\d+)\/block$/);
      if (userBlockMatch && ['PUT', 'DELETE'].includes(request.method)) return updateUserBlock(request, env.DB, Number(userBlockMatch[1]), user);
      const e2eeDeviceMatch = url.pathname.match(/^\/api\/e2ee\/devices\/([a-zA-Z0-9_-]+)$/);
      if (e2eeDeviceMatch && request.method === 'DELETE') return revokeE2eeDevice(request, env.DB, e2eeDeviceMatch[1], user);
      const e2eeApprovalMatch = url.pathname.match(/^\/api\/e2ee\/devices\/([a-zA-Z0-9_-]+)\/approve$/);
      if (e2eeApprovalMatch && request.method === 'PATCH') return approveE2eeDevice(request, env.DB, e2eeApprovalMatch[1], user);
      const inviteJoinMatch = url.pathname.match(/^\/api\/invites\/([a-zA-Z0-9]+)\/join$/);
      if (inviteJoinMatch && request.method === 'POST') return joinInvite(env.DB, inviteJoinMatch[1], user);
      const chatTrashMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/trash$/);
      if (chatTrashMatch && request.method === 'POST') return trashChat(env.DB, Number(chatTrashMatch[1]), user);
      const chatRestoreMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/restore$/);
      if (chatRestoreMatch && request.method === 'POST') return restoreChat(env.DB, Number(chatRestoreMatch[1]), user);
      const chatUnreadMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/unread$/);
      if (chatUnreadMatch && request.method === 'POST') return markChatUnread(env.DB, Number(chatUnreadMatch[1]), user);
      const chatDeleteMatch = url.pathname.match(/^\/api\/chats\/(\d+)$/);
      if (chatDeleteMatch && request.method === 'DELETE') return permanentlyDeleteChat(env.DB, Number(chatDeleteMatch[1]), user);
      const reportReviewMatch = url.pathname.match(/^\/api\/reports\/(\d+)$/);
      if (reportReviewMatch && request.method === 'PATCH') return reviewReport(request, env.DB, Number(reportReviewMatch[1]), user);
      const messageReportMatch = url.pathname.match(/^\/api\/messages\/(\d+)\/reports$/);
      if (messageReportMatch && request.method === 'POST') return reportMessage(request, env.DB, Number(messageReportMatch[1]), user);
      const messagePinMatch = url.pathname.match(/^\/api\/messages\/(\d+)\/pin$/);
      if (messagePinMatch && ['PUT', 'DELETE'].includes(request.method)) return updatePinnedMessage(request, env.DB, Number(messagePinMatch[1]), user);
      const messageMatch = url.pathname.match(/^\/api\/messages\/(\d+)$/);
      if (messageMatch && request.method === 'PATCH') return updateMessage(request, env.DB, Number(messageMatch[1]), user);
      if (messageMatch && request.method === 'DELETE') return deleteMessage(env.DB, Number(messageMatch[1]), user);
      const forwardMatch = url.pathname.match(/^\/api\/messages\/(\d+)\/forward$/);
      if (forwardMatch && request.method === 'POST') return forwardMessage(request, env.DB, Number(forwardMatch[1]), user, { env, context });
      const reactionMatch = url.pathname.match(/^\/api\/messages\/(\d+)\/reactions$/);
      if (reactionMatch && request.method === 'PUT') return toggleReaction(request, env.DB, Number(reactionMatch[1]), user);
      const postponeMatch = url.pathname.match(/^\/api\/messages\/(\d+)\/later$/);
      if (postponeMatch && request.method === 'POST') return postponeMessage(request, env.DB, Number(postponeMatch[1]), user);
      const pinnedMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/pinned$/);
      if (pinnedMatch && request.method === 'GET') return pinnedMessages(env.DB, Number(pinnedMatch[1]), user);
      const chatMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/messages$/);
      if (chatMatch && request.method === 'GET') return messages(env.DB, Number(chatMatch[1]), user, url.searchParams.get('read') === '1', Number(url.searchParams.get('focus') || 0), Number(url.searchParams.get('before') || 0),
        url.searchParams.has('through') ? Number(url.searchParams.get('through')) : null, Number(url.searchParams.get('limit') || 500),
        Number(url.searchParams.get('after') || 0), url.searchParams.get('complete') === '1');
      if (chatMatch && request.method === 'POST') return sendMessage(request, env.DB, Number(chatMatch[1]), user, { env, context });
      const sharedMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/shared$/);
      if (sharedMatch && request.method === 'GET') return sharedMessages(env.DB, Number(sharedMatch[1]), user, url.searchParams);
      const typingMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/typing$/);
      if (typingMatch && request.method === 'POST') return updateTyping(request, env.DB, Number(typingMatch[1]), user);
      const mediaMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/media$/);
      if (mediaMatch && request.method === 'POST') return sendProviderMedia(request, env.DB, Number(mediaMatch[1]), user, { env, context });
      const draftMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/draft$/);
      if (draftMatch && request.method === 'PUT') return saveDraft(request, env.DB, Number(draftMatch[1]), user);
      if (draftMatch && request.method === 'DELETE') return deleteDraft(env.DB, Number(draftMatch[1]), user);
      const membersMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/members$/);
      if (membersMatch && request.method === 'GET') return chatMembers(env.DB, Number(membersMatch[1]), user);
      if (membersMatch && request.method === 'POST') return addChatMember(request, env.DB, Number(membersMatch[1]), user);
      const memberMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/members\/(\d+)$/);
      if (memberMatch && request.method === 'PATCH') return updateChatMember(request, env.DB, Number(memberMatch[1]), Number(memberMatch[2]), user);
      if (memberMatch && request.method === 'DELETE') return removeChatMember(env.DB, Number(memberMatch[1]), Number(memberMatch[2]), user);
      const moderationMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/moderation$/);
      if (moderationMatch && request.method === 'GET') return chatModeration(env.DB, Number(moderationMatch[1]), user);
      const inviteRevokeMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/invites\/([a-zA-Z0-9]+)$/);
      if (inviteRevokeMatch && request.method === 'DELETE') return revokeInvite(env.DB, Number(inviteRevokeMatch[1]), inviteRevokeMatch[2], user);
      const inviteMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/invites$/);
      if (inviteMatch && request.method === 'POST') return createInvite(env.DB, Number(inviteMatch[1]), user);
      const summaryMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/summary$/);
      if (summaryMatch && request.method === 'GET') return chatSummary(env.DB, Number(summaryMatch[1]), user);
      const createCallMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/calls$/);
      if (createCallMatch && request.method === 'POST') return createCall(request, env.DB, Number(createCallMatch[1]), user);
      const callMatch = url.pathname.match(/^\/api\/calls\/([a-f0-9-]+)$/i);
      if (callMatch && request.method === 'GET') return callState(env.DB, callMatch[1], user);
      if (callMatch && request.method === 'PATCH') return updateCall(request, env.DB, callMatch[1], user);
      const signalMatch = url.pathname.match(/^\/api\/calls\/([a-f0-9-]+)\/signals$/i);
      if (signalMatch && ['GET', 'POST'].includes(request.method)) return callSignals(request, env.DB, signalMatch[1], user, url);
      const uploadMatch = url.pathname.match(/^\/api\/chats\/(\d+)\/attachments$/);
      if (uploadMatch && request.method === 'POST') return uploadAttachment(request, env, Number(uploadMatch[1]), user, context);
      const attachmentMatch = url.pathname.match(/^\/api\/attachments\/(\d+)$/);
      if (attachmentMatch && request.method === 'GET') return getAttachment(request, env, Number(attachmentMatch[1]), user);
      const attachmentDimensionsMatch = url.pathname.match(/^\/api\/attachments\/(\d+)\/dimensions$/);
      if (attachmentDimensionsMatch && request.method === 'PATCH') return updateAttachmentDimensions(request, env.DB, Number(attachmentDimensionsMatch[1]), user);
      const inboxMatch = url.pathname.match(/^\/api\/inbox\/(\d+)$/);
      if (inboxMatch && request.method === 'PATCH') return updateInbox(request, env.DB, Number(inboxMatch[1]), user);
      return json({ error: 'Маршрут не найден' }, 404);
    }
  if (url.pathname !== '/' && url.pathname !== '/messenger') return new Response('Not found', { status: 404 });
  return new Response(page, { headers: pageHeaders });
}

async function finalizeApiResponse(response, requestId, request) {
  if (!new URL(request.url).pathname.startsWith('/api/')) return response;
  const headers = new Headers(response.headers);
  headers.set('x-request-id', requestId);
  if (response.status >= 400 && response.headers.get('content-type')?.includes('application/json')) {
    const payload = await response.clone().json().catch(() => null);
    if (payload && typeof payload === 'object') {
      payload.request_id ||= requestId;
      return new Response(JSON.stringify(payload), { status: response.status, statusText: response.statusText, headers });
    }
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export default {
  async scheduled(_event, env, context) {
    const task = refreshAutomaticFeeds(env);
    if (context?.waitUntil) context.waitUntil(task);
    else await task;
  },
  async fetch(request, env, context) {
    const requestId = normalizeRequestId(request.headers.get('x-request-id'));
    try {
      return await finalizeApiResponse(await handleRequest(request, env, context), requestId, request);
    } catch (error) {
      const quota = ['KEY_PACKAGE_QUOTA', 'PUSH_SUBSCRIPTION_LIMIT', 'STORAGE_QUOTA'].find(code => String(error?.message || '').includes(code));
      if (quota) return json({error: 'Достигнут лимит хранения', code: quota}, 409);
      const event = safeServerEvent(error, requestId, request);
      console.error(JSON.stringify(event));
      if (context?.waitUntil) context.waitUntil(sendServerAlert(env, event));
      return json({
        error: 'Не удалось выполнить запрос. Повторите попытку чуть позже',
        code: 'INTERNAL_ERROR',
        request_id: requestId,
      }, 500, { 'x-request-id': requestId });
    }
  }
};

export { sniffRasterAttachmentType, visibleMessageText, replyQuoteMatches, concealMessageSpoilers, messagePreviewSlice, consumeRateLimit, encryptWebPushPayload, isQuietHours, mentionsUsername, normalizeOperationalMetric, recordDeliveryLatencyBatch, recordOperationalMetric, vapidAuthorization };
