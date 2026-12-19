// All sends in this audit go to an isolated local fixture, never a user's chat.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync, openSync, closeSync, writeFileSync, readFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser, resolveAuditPython} from './audit-python.mjs';

const root = process.cwd(), output = resolve(root, 'output/ui-audit', `hots-packs-${Date.now()}`);
mkdirSync(output, {recursive: true});
// Each viewport exercises a full conversation. Keep its saved messages, favorites
// and request budget independent of how fast the previous scenario ran.
async function startFixture(name) {
  const dir = resolve(output, name);
  mkdirSync(dir);
  const socket = createServer();
  await new Promise(done => socket.listen(0, '127.0.0.1', done));
  const port = socket.address().port;
  await new Promise(done => socket.close(done));
  const log = openSync(resolve(dir, 'server.log'), 'w');
  try {
    const server = spawn(resolveAuditPython(root), ['scripts/run-audit-server.py'], {cwd: root, windowsHide: true, stdio: ['pipe', log, log], env: {
      ...process.env, TAKT_AUDIT_FIXTURE: dir, TAKT_DATABASE: resolve(dir, 'audit.sqlite3'),
      TAKT_UPLOAD_FOLDER: resolve(dir, 'uploads'), TAKT_BACKUP_FOLDER: resolve(dir, 'backups'),
      TAKT_DEMO_MODE: '1', TAKT_PRODUCTION: '0', TAKT_COOKIE_SECURE: '0', TAKT_FEEDS_ENABLED: '0',
      TAKT_FCM_SERVICE_ACCOUNT_JSON: '', TAKT_FCM_SERVICE_ACCOUNT_FILE: '', TAKT_HOST: '127.0.0.1', PORT: String(port),
    }});
    return {server, base: `http://127.0.0.1:${port}`};
  } finally { closeSync(log); }
}
let browser, page, fixture;
const report = {scenarios: [], errors: []};
const taktPacks = [
  {group: 'nox', query: 'здороваюсь', token: ':takt_nox_wave:'},
  {group: 'spark', query: 'комета', token: ':takt_spark_comet:'},
  {group: 'pixel', query: 'конверт', token: ':takt_pixel_mail:'},
  {group: 'panda', query: 'привет', token: ':takt_panda_wave:'},
  {group: 'ghost', query: 'hug', token: ':takt_ghost_hug:'},
  {group: 'gems', query: 'алое', token: ':takt_gems_heart:'},
];

async function checkTaktPacks({page, name, composer, favoriteFromPicker}) {
  const picker = page.locator('[data-media-picker]');
  const results = picker.locator('[data-media-results]');
  const search = picker.locator('[data-media-search]');
  const tokens = taktPacks.map(pack => pack.token);
  const openEmoji = async () => {
    await picker.waitFor({state: 'hidden'});
    await page.locator('[data-action="emoji"]').click();
    await picker.locator('[data-media-tab="emoji"]').click();
  };
  const checkImages = async (container, expected, minSize) => {
    const images = container.locator('img.takt-emoji');
    await images.first().waitFor();
    const actual = await images.evaluateAll(async nodes => Promise.all(nodes.map(async image => {
      await image.decode();
      // Measure layout pixels independently of the chat entry scale animation.
      return {token: image.alt, width: image.offsetWidth, height: image.offsetHeight};
    })));
    assert.deepEqual(actual.map(image => image.token), expected);
    for (const {width, height, token} of actual) {
      assert.ok(Math.min(width, height) >= minSize && Math.abs(width - height) < 1,
        `${name} ${token} at ${width} × ${height} must be square and at least ${minSize}px`);
    }
    assert.ok(!(await container.innerText()).includes(':takt_'), 'Shortcodes should render as pictures');
  };
  const send = async expected => {
    assert.equal(await composer.evaluate(node => node.value), expected);
    const [response] = await Promise.all([
      page.waitForResponse(item => item.url().endsWith('/api/chats/1/messages') && item.request().method() === 'POST'),
      page.locator('[data-action="send"]').click(),
    ]);
    assert.ok(response.ok(), `Message send failed with ${response.status()}`);
    const {message} = await response.json();
    assert.equal(message.body, expected, 'The same portable text must survive a round trip through the server');
    const row = page.locator(`.message-row[data-message-id="${message.id}"]`);
    await row.waitFor();
    await page.waitForFunction(() => !document.querySelector('[data-message-input]').value);
    return row;
  };

  const prefix = 'Привет!';
  await composer.fill(prefix);
  await composer.press('End');
  await openEmoji();
  let draft = prefix;
  const sizes = {};
  for (const {group, query, token} of taktPacks) {
    await picker.locator(`[data-emoji-group="${group}"]`).click();
    assert.equal(await search.inputValue(), '');
    const section = results.locator(`[data-emoji-section="${group}"]`);
    const button = section.locator(`[data-emoji-value="${token}"]`);
    await page.waitForFunction(group => {
      const panel = document.querySelector('[data-media-results]').getBoundingClientRect();
      const heading = document.querySelector(`[data-emoji-section="${group}"] h3`)?.getBoundingClientRect();
      return heading && heading.top >= panel.top - 1 && heading.bottom <= panel.bottom + 1;
    }, group);
    const art = section.locator('[data-emoji-value] img.takt-emoji');
    sizes[group] = await art.count();
    assert.equal(sizes[group], 12, `Missing ${group} artwork`);
    await art.evaluateAll(async (images, label) => {
      await Promise.all(images.map(async image => {
        try {
          if (!image.complete) await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('load timeout')), 8000);
            image.addEventListener('load', () => { clearTimeout(timer); resolve(); }, {once:true});
            image.addEventListener('error', () => { clearTimeout(timer); reject(new Error('load failed')); }, {once:true});
          });
          await image.decode();
          if (!image.isConnected || !image.naturalWidth || !image.naturalHeight) throw new Error('missing visible pixels');
        } catch (error) {
          throw new Error(`${label}: ${image.alt} ${image.currentSrc || image.src} (connected=${image.isConnected}, width=${image.naturalWidth}): ${error.message}`);
        }
      }));
    }, `${name}/${group}`);
    assert.ok(await results.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    assert.ok(await section.locator('[data-emoji-value]').evaluateAll(buttons => buttons.every(button => {
      const rect = button.getBoundingClientRect();
      return rect.width >= 38 && rect.height >= 38 && button.getAttribute('aria-label')?.trim();
    })), `${name} ${group} buttons need a usable touch target and a label`);
    await picker.screenshot({path: resolve(output, `${name}-takt-${group}.png`)});
    const before = await results.locator('[data-emoji-value]').count();
    await search.fill(query);
    await page.waitForFunction(({before, token}) => {
      const list = document.querySelector('[data-media-results]');
      return list.querySelectorAll('[data-emoji-value]').length < before && list.querySelector(`[data-emoji-value="${token}"]`) !== null;
    }, {before, token});
    await favoriteFromPicker(button, '/api/emoji/favorites');
    assert.equal(await composer.evaluate(node => node.value), draft, 'Favoriting must not insert the emoji');
    const cover = await picker.locator('[data-emoji-group="recent"]').count()
      ? await picker.locator(`[data-emoji-group="${group}"]`).elementHandle() : null;
    await button.click();
    if (cover) assert.ok(await cover.evaluate(node => node.isConnected), 'Inserting must keep the category strip intact');
    draft += token;
    assert.equal(await composer.evaluate(node => node.value), draft);
  }
  // Clear a filtered list and jump before the deferred search would finish.
  await search.evaluate(input => {
    input.value = '';
    input.dispatchEvent(new Event('input', {bubbles: true}));
    document.querySelector('[data-emoji-group="ghost"]').click();
  });
  await page.waitForTimeout(120);
  assert.ok(await results.evaluate(node => {
    const top = node.getBoundingClientRect().top;
    const section = node.querySelector('[data-emoji-section="ghost"]');
    return section && Math.abs(section.getBoundingClientRect().top - top) <= 1;
  }), 'Clearing search must not undo the category jump');
  await checkImages(composer, tokens, 24);
  await page.screenshot({path: resolve(output, `${name}-takt-draft.png`)});
  const mixed = await send(draft);
  await checkImages(mixed.locator('.message-body'), tokens, 24);
  assert.ok((await mixed.locator('.message-body').innerText()).includes(prefix));
  const singles = [];
  for (const token of tokens) {
    await openEmoji();
    await results.locator(`[data-emoji-section="recent"] [data-emoji-value="${token}"]`).waitFor();
    await picker.locator('[data-media-tab="favorite"]').click();
    await results.locator(`[data-emoji-value="${token}"]`).click();
    await checkImages(composer, [token], 24);
    const row = await send(token);
    await checkImages(row.locator('.message-body'), [token], 56);
    singles.push(row);
  }
  await page.reload();
  if (name !== 'desktop') await page.locator('.view-card[data-chat-id="1"]').click();
  await checkImages(mixed.locator('.message-body'), tokens, 24);
  for (const [index, row] of singles.entries()) await checkImages(row.locator('.message-body'), [tokens[index]], 56);
  await page.screenshot({path: resolve(output, `${name}-takt-messages.png`)});
  await openEmoji();
  await picker.locator('[data-media-tab="favorite"]').click();
  for (const token of tokens) await results.locator(`[data-emoji-value="${token}"] img.takt-emoji`).waitFor();
  await picker.screenshot({path: resolve(output, `${name}-takt-favorites.png`)});
  return sizes;
}

try {
  browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
  for (const [name, width, height] of [['desktop', 1280, 900], ['mobile', 390, 844], ['mobile-small', 320, 740]]) {
    fixture = await startFixture(name);
    const {base, server} = fixture;
    let ready = false;
    for (let index = 0; index < 100; index++) {
      assert.equal(server.exitCode, null, 'Fixture server exited');
      try {if ((await fetch(`${base}/api/version`)).ok) {ready = true; break;}} catch {}
      await new Promise(done => setTimeout(done, 100));
    }
    assert.equal(ready, true);
    const context = await browser.newContext({viewport: {width, height}, isMobile: name !== 'desktop', hasTouch: name !== 'desktop', serviceWorkers: 'block'});
    // Exercise file download, independently of the OS share sheet.
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'share', {value: undefined});
      Object.defineProperty(navigator, 'canShare', {value: undefined});
    });
    const auth = await (await context.request.post(`${base}/api/auth/demo`)).json();
    const favoriteHeaders = {'X-CSRF-Token': auth.csrf_token};
    for(const emoji of ['❤️',':hots_fenix_happy:', ...taktPacks.map(pack => pack.token)]) assert.equal((await context.request.delete(`${base}/api/emoji/favorites`,{headers:favoriteHeaders,data:{emoji}})).status(),200);
    assert.equal((await context.request.delete(`${base}/api/media/favorites/takt/hots-arthas`, {headers: favoriteHeaders})).status(), 200);
    assert.equal((await context.request.delete(`${base}/api/media/favorites/takt/hots-fenix`, {headers: favoriteHeaders})).status(), 200);
    assert.equal((await context.request.put(`${base}/api/media/favorites/giphy/hots-arthas`, {headers: favoriteHeaders,
      data: {kind: 'sticker', url: 'https://media.giphy.com/media/hots-arthas/giphy.gif', title: 'GIPHY regression'}})).status(), 200);
    page = await context.newPage();
    await page.route('https://media.giphy.com/**', route => route.fulfill({contentType: 'image/png',
      body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jW5sAAAAASUVORK5CYII=', 'base64')}));
    page.on('pageerror', error => report.errors.push(`${name}: ${error.message}`));
    await page.goto(base);
    await page.locator('.view-card[data-chat-id="1"]').click();
    const composer=page.locator('[data-message-input][data-rich-editor]');
    const composerValue=()=>composer.evaluate(node=>node.value);
    assert.equal(await composer.evaluate(node=>node.tagName==='DIV'&&node.isRich&&node.isContentEditable),true);
    await composer.fill('');
    await page.locator('[data-action="emoji"]').click();
    await page.locator('[data-media-tab="hots"]').click();
    assert.equal(await page.locator('[data-media-results] [data-emoji-value]').count(), 900);
    await page.waitForFunction(() => document.querySelector('[data-media-results] img')?.naturalWidth > 0);
    await page.screenshot({path: resolve(output, `${name}-emoji.png`)});
    await page.locator('[data-emoji-value=":hots_murky_happy:"]').click();
    assert.equal(await composerValue(), ':hots_murky_happy:');
    assert.equal(await composer.locator('img[data-takt-emoji=":hots_murky_happy:"]').count(),1,'The emoji is rendered directly inside the draft');
    await composer.locator('img[data-takt-emoji]').evaluate(image=>image.decode());
    const inlineSizes = await composer.locator('img[data-takt-emoji]').evaluate(image => {
      const row=document.createElement('div');row.className='message-row';
      const bubble=document.createElement('div');bubble.className='message-bubble';
      const paragraph=document.createElement('p');paragraph.append('Текст ', image.cloneNode());
      const quote=document.createElement('div');quote.className='message-quote-text';quote.append('Текст ',image.cloneNode());
      bubble.append(paragraph,quote);row.append(bubble);document.querySelector('.message-area').append(row);
      const sizes={text:paragraph.querySelector('img').getBoundingClientRect().height,reply:quote.querySelector('img').getBoundingClientRect().height,draft:image.getBoundingClientRect().height};
      row.remove();return sizes;
    });
    assert.ok(inlineSizes.text >= 24 && inlineSizes.draft >= 24, `Readable inline emoji: ${JSON.stringify(inlineSizes)}`);
    assert.ok(Math.abs(inlineSizes.text-inlineSizes.reply)<=1, 'Inline emoji matches reply size');
    assert.equal((await composer.innerText()).includes(':hots_'),false,'Wire tokens never replace the visible emoji');
    assert.equal(await page.locator('[data-hots-composer-preview]').count(),0,'Rich drafts do not duplicate inline emoji in a separate preview');
    await page.screenshot({path:resolve(output,`${name}-inline-draft.png`)});
    await page.locator('[data-media-tab="sticker"]').click();
    assert.equal(await page.locator('[data-hero-sticker]').count(), 90);
    assert.equal(await page.locator('[data-giphy-attribution]').isVisible(), false);
    await page.waitForFunction(() => document.querySelector('[data-hero-sticker] img')?.naturalWidth > 0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    assert.equal(overflow, false, name);
    assert.equal(await page.locator('[data-media-tab]').evaluateAll(tabs => tabs.some(tab => tab.scrollWidth > tab.clientWidth + 1)), false, 'Tab labels must fit');
    await page.screenshot({path: resolve(output, `${name}-stickers.png`)});
    const favoriteFromPicker = async (control, endpoint) => {
      await control.scrollIntoViewIfNeeded();
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      if (name === 'desktop') await control.click({button: 'right'});
      else {
        await control.dispatchEvent('pointerdown', {pointerType: 'touch', pointerId: 1, isPrimary: true, button: 0});
        await page.locator('.media-favorite-menu').waitFor();
        await control.dispatchEvent('pointerup', {pointerType: 'touch', pointerId: 1});
        await control.dispatchEvent('click');
      }
      await Promise.all([page.waitForResponse(response => response.url().endsWith(endpoint) && response.request().method() === 'PUT'),
        page.getByRole('menuitem', {name: 'В избранное', exact: true}).click()]);
    };
    assert.equal(await page.locator('[data-media-results] [data-favorite-id]').count(), 0, 'Picker has no per-tile stars');
    await favoriteFromPicker(page.locator('[data-hero-sticker="arthas"]'), '/api/media/favorites/takt/hots-arthas');
    assert.equal(await composerValue(), ':hots_murky_happy:');
    await page.locator('[data-hero-sticker="arthas"]').click();
    const sticker = page.locator('.message-row [data-media-url$="#arthas"]').last();
    await sticker.waitFor();
    await page.waitForFunction(() => !document.querySelector('.message-row.is-pending'));
    assert.equal(await composerValue(), ':hots_murky_happy:', 'Sending a sticker preserves the text draft');
    await sticker.click();
    await page.waitForFunction(() => document.querySelector('[data-media-viewer-image]')?.naturalWidth > 0);
    assert.equal(await page.locator('[data-viewer-favorite]').isVisible(), true, 'HoTS supports the same favorite action as GIPHY');
    assert.equal(await page.locator('[data-viewer-favorite]').getAttribute('aria-pressed'), 'true');
    await Promise.all([page.waitForResponse(response => response.url().endsWith('/api/media/favorites/takt/hots-arthas') && response.request().method() === 'DELETE'),
      page.locator('[data-viewer-favorite]').click()]);
    assert.equal(await page.locator('[data-viewer-favorite]').getAttribute('aria-pressed'), 'false');
    await Promise.all([page.waitForResponse(response => response.url().endsWith('/api/media/favorites/takt/hots-arthas') && response.request().method() === 'PUT'),
      page.locator('[data-viewer-favorite]').click()]);
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('[data-viewer-download]').click()]);
    assert.match(download.suggestedFilename(), /\.png$/);
    const png = readFileSync(await download.path());
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(png.readUInt32BE(16), 512); assert.equal(png.readUInt32BE(20), 512);
    assert.ok(png.length <= 2 * 1024 * 1024);
    assert.equal(png.subarray(-8).toString('hex'), '49454e44ae426082');
    await page.keyboard.press('Escape');
    await page.locator('[data-media-viewer]').waitFor({state: 'hidden'});
    await page.locator('[data-action="send"]').click();
    await page.waitForFunction(() => document.querySelector('.message-row.is-single-emoji .hots-emoji'));
    await page.waitForFunction(() => !document.querySelector('[data-message-input] img[data-takt-emoji]'));
    // Custom outgoing colours must not put a box around a standalone emoji.
    const emojiStyles = await page.evaluate(() => {
      const root = document.documentElement;
      const previous = {...root.dataset};
      const sample = document.querySelector('.message-row.is-single-emoji .hots-emoji').closest('.message-row');
      const holder = document.createElement('div');
      holder.style.cssText = 'position:fixed;left:-2000px;visibility:hidden';
      sample.parentNode.append(holder);
      const failures = [];
      try {
        for (const variant of ['light', 'dark', 'aestryon', 'cosmos', 'graphite', 'kda-firestar', 'aurora']) {
          root.dataset.theme = variant === 'light' ? 'light' : 'dark';
          root.dataset.themeVariant = variant;
          for (const color of ['auto','plum']) {
            if (color === 'auto') delete root.dataset.messageColor;
            else root.dataset.messageColor = color;
            for (const outgoing of [false,true]) {
              const row = sample.cloneNode(true);
              row.classList.toggle('outgoing', outgoing);
              holder.replaceChildren(row);
              const bubble = row.querySelector('.message-bubble');
              bubble.style.transition = 'none';
              const style = getComputedStyle(bubble);
              const meta = getComputedStyle(row.querySelector('.message-meta'));
              if (['aestryon','cosmos','kda-firestar','aurora'].includes(variant)
                  && meta.backgroundColor === 'rgba(0, 0, 0, 0)') failures.push('unprotected timestamp on ' + variant);
              if (style.backgroundImage !== 'none' || style.backgroundColor !== 'rgba(0, 0, 0, 0)'
                  || style.borderTopColor !== 'rgba(0, 0, 0, 0)' || style.boxShadow !== 'none'
                  || !row.querySelector('.message-meta')?.offsetHeight) failures.push({variant, color, outgoing});
              row.classList.remove('is-single-emoji');
              if (outgoing && color === 'plum' && !style.backgroundImage.includes('gradient')) failures.push('lost chosen colour');
            }
          }
        }
      } finally {
        holder.remove();
        for (const key of ['theme','themeVariant','messageColor']) {
          if (previous[key] === undefined) delete root.dataset[key];
          else root.dataset[key] = previous[key];
        }
      }
      return failures;
    });
    assert.deepEqual(emojiStyles, [], 'Standalone emoji should be unboxed on both sides, text keeps its colour');
    await page.screenshot({path: resolve(output, `${name}-messages.png`)});
    // Messages must remain usable while the optional favorites request is slow.
    let releaseFavorites;
    const favoritesReady = new Promise(resolve => { releaseFavorites = resolve; });
    const slowFavorites = async route => { await favoritesReady; await route.continue(); };
    await page.route('**/api/media/favorites?*', slowFavorites);
    await page.reload();
    if (name !== 'desktop') await page.locator('.view-card[data-chat-id="1"]').click();
    await page.locator('.message-row .hots-emoji').last().waitFor();
    assert.ok(await page.locator('.message-row [data-media-url$="#arthas"]').count());
    const menuSticker = page.locator('.message-row [data-media-url$="#arthas"]').last();
    await menuSticker.click({button: 'right'});
    const menuFavorite = page.locator('[data-action="menu-favorite"]');
    assert.equal(await menuFavorite.isVisible(), true, 'HoTS favorites remain available in the message menu');
    assert.equal(await page.locator('[data-action="menu-save"]').innerText(), 'Добавить в избранное');
    releaseFavorites();
    await page.waitForFunction(() => document.querySelector('[data-menu-favorite-label]')?.textContent.includes('Убрать из коллекции'));
    await page.unroute('**/api/media/favorites?*', slowFavorites);
    assert.match(await menuFavorite.innerText(), /Убрать из коллекции/);
    await Promise.all([page.waitForResponse(response => response.url().endsWith('/api/media/favorites/takt/hots-arthas') && response.request().method() === 'DELETE'), menuFavorite.click()]);
    await menuSticker.click({button: 'right'});
    assert.match(await menuFavorite.innerText(), /В коллекцию стикеров/);
    await Promise.all([page.waitForResponse(response => response.url().endsWith('/api/media/favorites/takt/hots-arthas') && response.request().method() === 'PUT'), menuFavorite.click()]);
    await page.locator('[data-action="emoji"]').click();
    await page.locator('[data-media-tab="favorite"]').click();
    await page.locator('[data-giphy-id="takt:hots-arthas"]').waitFor();
    assert.equal(await page.locator('[data-giphy-id="hots-arthas"]').count(), 1, 'GIPHY and HoTS with the same ID remain distinct');
    await page.screenshot({path: resolve(output, `${name}-favorites.png`)});
    const previousStickerCount = await page.locator('.message-row [data-media-url$="#arthas"]').count();
    await page.locator('[data-message-input]').fill('Сохранённый черновик');
    await page.locator('[data-giphy-id="takt:hots-arthas"]').click();
    await page.waitForFunction(previous => document.querySelectorAll('.message-row [data-media-url$="#arthas"]').length > previous, previousStickerCount);
    await page.waitForFunction(() => !document.querySelector('.message-row.is-pending'));
    assert.equal(await composerValue(), 'Сохранённый черновик');
    const persisted = await (await context.request.get(`${base}/api/chats/1/messages?peek=1`)).json();
    assert.equal(persisted.messages.filter(message => message.media?.provider === 'takt').at(-1)?.media.provider_id, 'hots-arthas');
    await page.locator('[data-action="emoji"]').click();
    await page.locator('[data-media-tab="emoji"]').click();
    assert.ok(await page.locator('[data-emoji-section="faces"] .emoji-option').count() > 20);
    await page.locator('[data-media-tab="hots"]').click();
    await page.locator('[data-media-search]').fill('Абатур');
    await page.waitForFunction(() => document.querySelectorAll('[data-media-results] [data-emoji-value]').length === 10);
    await page.locator('[data-media-tab="sticker"]').click();
    await page.locator('[data-sticker-source="giphy"]').click();
    assert.equal(await page.locator('[data-giphy-attribution]').isVisible(), true);
    await page.locator('[data-sticker-source="heroes"]').click();
    assert.equal(await page.locator('[data-hero-sticker]').count(), 90);
    const shared = await (await context.request.get(`${base}/api/chats/1/shared?kind=stickers`)).json();
    assert.ok(shared.messages.some(message => message.media?.provider_id === 'hots-arthas'));
    await page.locator('[data-media-tab="hots"]').click();
    await page.locator('[data-media-search]').fill('Феникс');
    await page.waitForFunction(() => document.querySelectorAll('[data-media-results] [data-emoji-value]').length === 10);
    await favoriteFromPicker(page.locator('[data-emoji-value=":hots_fenix_happy:"]'), '/api/emoji/favorites');
    assert.equal(await composerValue(),'Сохранённый черновик','Favoriting emoji must not insert or send it');
    await page.locator('[data-media-tab="emoji"]').click();
    await favoriteFromPicker(page.locator('[data-emoji-value="❤️"]').first(), '/api/emoji/favorites');
    await page.locator('[data-media-tab="favorite"]').click();
    await page.locator('[data-media-results] [data-emoji-value=":hots_fenix_happy:"]').waitFor();
    assert.equal(await page.locator('[data-media-results] [data-emoji-value]').count(),2);
    await page.screenshot({path:resolve(output,`${name}-emoji-favorites.png`)});
    await page.locator('[data-media-results] [data-emoji-value=":hots_fenix_happy:"]').click();
    assert.ok((await composerValue()).includes(':hots_fenix_happy:'));
    assert.equal(await composer.locator('img[data-takt-emoji=":hots_fenix_happy:"]').count(),1);
    assert.equal(await page.locator('.message-row.is-pending').count(),0,'An emoji from favorites inserts into the draft');
    await page.reload();
    if(name!=='desktop') await page.locator('.view-card[data-chat-id="1"]').click();
    await page.locator('[data-action="emoji"]').click();
    await page.locator('[data-media-tab="favorite"]').click();
    await page.locator('[data-media-results] [data-emoji-value=":hots_fenix_happy:"]').waitFor();
    assert.equal(await page.locator('[data-media-results] [data-emoji-value]').count(),2,'Both kinds of emoji survive a reload');
    await page.locator('[data-media-tab="sticker"]').click();
    await page.locator('[data-sticker-source="heroes"]').click();
    await page.locator('[data-media-search]').fill('Феникс');
    await page.waitForFunction(()=>document.querySelectorAll('[data-hero-sticker]').length===1);
    await page.locator('[data-hero-sticker="fenix"]').click();
    const fenixMessage=page.locator('.message-row.is-hero-sticker [data-media-url$="#fenix"]').last();
    await fenixMessage.waitFor();
    await page.waitForFunction(()=>!document.querySelector('.message-row.is-pending'));
    assert.ok((await (await context.request.get(`${base}/api/chats/1/shared?kind=stickers`)).json()).messages.some(message=>message.media?.provider_id==='hots-fenix'));
    await page.locator('[data-media-picker]').waitFor({state:'hidden'});
    await fenixMessage.click();
    await page.waitForFunction(()=>document.querySelector('[data-media-viewer-image]')?.naturalWidth>0);
    assert.equal(await page.locator('[data-viewer-favorite]').isVisible(),true);
    await Promise.all([page.waitForResponse(response=>response.url().endsWith('/api/media/favorites/takt/hots-fenix')&&response.request().method()==='PUT'),page.locator('[data-viewer-favorite]').click()]);
    const [fenixDownload]=await Promise.all([page.waitForEvent('download'),page.locator('[data-viewer-download]').click()]);
    const fenixPng=readFileSync(await fenixDownload.path());
    assert.equal(fenixPng.readUInt32BE(16),512);assert.equal(fenixPng.readUInt32BE(20),512);
    await page.keyboard.press('Escape');
    await page.locator('[data-media-viewer]').waitFor({state:'hidden'});
    await page.screenshot({path:resolve(output,`${name}-fenix-sticker.png`)});
    const taktEmoji = await checkTaktPacks({page, name, composer, favoriteFromPicker});
    report.scenarios.push({name, emoji: 900, stickers: 90, taktEmoji, richInlineEmoji: true, sendsPersisted: true, draftPreserved: true, viewerEscape: true,
      favoritesPersisted: true, emojiFavoritesPersisted: true, fenixSentAsSticker: true, favoriteResentAsSticker: true, giphyFavoritePreserved: true, overflow});
    await context.close();
    server.stdin.end();
    fixture = null;
  }
  assert.deepEqual(report.errors, []);
  console.log(JSON.stringify({passed: true, output, scenarios: report.scenarios.length}));
} catch (error) {
  report.failure = error.stack; process.exitCode = 1; console.error(error);
  if (page) await page.screenshot({path: resolve(output, 'failure.png')}).catch(() => {});
} finally {
  writeFileSync(resolve(output, 'report.json'), JSON.stringify(report, null, 2));
  fixture?.server.stdin.end();
  await browser?.close();
}
