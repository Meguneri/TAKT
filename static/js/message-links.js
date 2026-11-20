(() => {
'use strict';

window.TaktMessageLinks = ({
  tr, packagedDesktop, isNativeApiResource, nativeShellDetected,
}) => {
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

  const firstMessageUrl = (body) => {
    const [link] = extractMessageLinks(body, 1);
    return link ? safeMessageUrl(link.href) : null;
  };
  const replyLinkPresentation = (message) => {
    // Only a standalone URL gets a compact representation. Captions and normal
    // quotes remain complete; the original message/address is never rewritten.
    if (message?.attachment || message?.attachments?.length || message?.media) return null;
    const body = String(message?.body || '').trim();
    const links = extractMessageLinks(body, 2);
    if (links.length !== 1 || links[0].index !== 0 || links[0].end !== body.length) return null;
    const url = safeMessageUrl(links[0].href);
    if (!url) return null;
    let path = url.pathname.split('/').filter(Boolean).at(-1) || '';
    try { path = decodeURIComponent(path); } catch {}
    const label = path.replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\.(?:html?|php|aspx?)$/i, '')
      .replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
    return {host: url.host.replace(/^www\./, ''), label: label || tr('Ссылка', 'Link'), original: body};
  };
  const safeInlineVideoUrl = (value) => {
    const web = safeMessageUrl(value);
    if (web) return web;
    try {
      const parsed = new URL(String(value || ''));
      return packagedDesktop && isNativeApiResource(parsed.href)
        && /^\/api\/attachments\/\d+(?:\/|$)/.test(parsed.pathname)
        && !parsed.username && !parsed.password ? parsed : null;
    } catch { return null; }
  };

  const youtubeVideoId = (url) => {
    if (!url) return '';
    const hostname = url.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
    let candidate = '';
    if (hostname === 'youtu.be') candidate = url.pathname.split('/').filter(Boolean)[0] || '';
    if (hostname === 'youtube.com') {
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts[0] === 'watch') candidate = url.searchParams.get('v') || '';
      if (['shorts', 'embed', 'live'].includes(parts[0])) candidate = parts[1] || '';
    }
    return /^[A-Za-z0-9_-]{6,15}$/.test(candidate) ? candidate : '';
  };

  const youtubeEmbedUrl = (url) => {
    const videoId = youtubeVideoId(url);
    if (!videoId) return '';
    // YouTube requires a meaningful HTTPS Referer for WebView embeds. The native
    // bundle has a local Tauri origin, so it uses the narrowly scoped production
    // embed document; the browser keeps its direct, already working iframe.
    const nativeEmbed = nativeShellDetected;
    const embed = new URL(nativeEmbed
      ? `https://151.243.181.177/embed/youtube/${videoId}`
      : `https://www.youtube.com/embed/${videoId}`);
    if (!nativeEmbed) {
      embed.searchParams.set('playsinline', '1');
      embed.searchParams.set('autoplay', '1');
      embed.searchParams.set('controls', '1');
      embed.searchParams.set('fs', '1');
      embed.searchParams.set('origin', window.location.origin);
    }
    const time = url.searchParams.get('t') || url.searchParams.get('start') || url.hash.match(/^#t=(.+)$/)?.[1] || '';
    const parts = time.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
    const seconds = /^\d+$/.test(time) ? Number(time) : parts ? Number(parts[1] || 0) * 3600 + Number(parts[2] || 0) * 60 + Number(parts[3] || 0) : 0;
    if (Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 2147483647) embed.searchParams.set('start', String(seconds));
    return embed.href;
  };

  return { safeMessageUrl, extractMessageLinks, firstMessageUrl, replyLinkPresentation, safeInlineVideoUrl, youtubeVideoId, youtubeEmbedUrl };
};
})();
