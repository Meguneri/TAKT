// Shared media UI regressions use only this disposable, isolated local fixture.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {mkdirSync, openSync, closeSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {resolveAuditPython, resolveAuditBrowser} from './audit-python.mjs';

const root = process.cwd();
const output = resolve(root, 'output/ui-audit', `shared-media-${Date.now()}`);
mkdirSync(output, {recursive: true});
const socket = createServer();
await new Promise(done => socket.listen(0, '127.0.0.1', done));
const port = socket.address().port;
await new Promise(done => socket.close(done));
const base = `http://127.0.0.1:${port}`;
const env = {...process.env, TAKT_AUDIT_FIXTURE: output, TAKT_DATABASE: resolve(output, 'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER: resolve(output, 'uploads'), TAKT_BACKUP_FOLDER: resolve(output, 'backups'),
  TAKT_DEMO_MODE: '1', TAKT_PRODUCTION: '0', TAKT_COOKIE_SECURE: '0', TAKT_FEEDS_ENABLED: '0',
  TAKT_FCM_SERVICE_ACCOUNT_JSON: '', TAKT_FCM_SERVICE_ACCOUNT_FILE: '',
  TAKT_HOST: '127.0.0.1', PORT: String(port)};
const log = openSync(resolve(output, 'server.log'), 'w');
const server = spawn(resolveAuditPython(root), ['scripts/run-audit-server.py'], {cwd: root, env, stdio: ['pipe', log, log], windowsHide: true});
closeSync(log);
const report = {scenarios: [], errors: []};
let browser, page;
const seed = String.raw`
import json, os, sqlite3
from pathlib import Path
from PIL import Image, ImageDraw
root = Path(os.environ['TAKT_AUDIT_FIXTURE']).resolve()
db_path = Path(os.environ['TAKT_DATABASE']).resolve()
assert db_path == root / 'audit.sqlite3'
upload = Path(os.environ['TAKT_UPLOAD_FOLDER']).resolve()
assert upload == root / 'uploads'
upload.mkdir(exist_ok=True)
db = sqlite3.connect(db_path)
stamp = '2026-10-13T08:00:00+00:00'
def attachment(number, name=None):
    name = name or f'photo-{number:03}.png'
    image = Image.new('RGB', (320, 480), ((number * 43) % 180 + 50, (number * 71) % 180 + 50, (number * 113) % 180 + 50))
    ImageDraw.Draw(image).text((30, 30), str(number), fill='white')
    key = f'audit-{number:03}.png'
    image.save(upload / key)
    return db.execute('INSERT INTO attachments (chat_id, uploader_id, storage_key, original_name, content_type, size, width, height, kind, created_at) VALUES (1, 2, ?, ?, ?, ?, 320, 480, ?, ?)', (key, name, 'image/png', (upload / key).stat().st_size, 'file', stamp)).lastrowid
def message(attachment_id=None, body=''):
    return db.execute('INSERT INTO messages (chat_id, sender_id, body, kind, attachment_id, created_at) VALUES (1, 2, ?, ?, ?, ?)', (body, 'text', attachment_id, stamp)).lastrowid
for i in range(1, 73):
    aid = attachment(i)
    mid = message(aid)
    db.execute('INSERT INTO message_attachments (message_id, attachment_id, position) VALUES (?, ?, 0)', (mid, aid))
for i in range(2):
    key = f'audit-file-{i}.txt'
    (upload / key).write_text('Shared audit file', encoding='utf8')
    aid = db.execute('INSERT INTO attachments (chat_id, uploader_id, storage_key, original_name, content_type, size, kind, created_at) VALUES (1, 2, ?, ?, ?, 17, ?, ?)', (key, key, 'text/plain', 'file', stamp)).lastrowid
    message(aid)
message(body='Shared source https://example.com/shared-audit')
album = None
for i in range(9):
    aid = attachment(100 + i, f'album-nine-{i + 1}.png')
    if album is None:
        album = message(aid)
    db.execute('INSERT INTO message_attachments (message_id, attachment_id, position) VALUES (?, ?, ?)', (album, aid, i))
db.commit()
print(json.dumps({'album': album, 'media': 81}))
db.close()
`;
const closeShared = () => page.locator('[data-shared-dialog] button[type="submit"]').click();
const openFromProfile = async () => {
  await page.locator('.chat-profile-trigger').click();
  await page.locator('[data-peer-shared-materials]').click();
  await page.waitForFunction(() => document.querySelector('[data-shared-dialog]').open);
  assert.equal(await page.locator('[data-peer-profile-dialog]').evaluate(dialog => dialog.open), false);
};
const tiles = () => page.locator('[data-shared-results] [data-open-media]');
const waitIdle = () => page.waitForFunction(() => !document.querySelector('[data-shared-results]').hasAttribute('aria-busy'));
const nearEnd = () => page.locator('[data-shared-dialog] .dialog-shell').evaluate(shell => {
  shell.scrollTop = shell.scrollHeight - shell.clientHeight - Math.min(400, shell.clientHeight * .7);
  return shell.scrollHeight - shell.scrollTop - shell.clientHeight;
});

try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    assert.equal(server.exitCode, null, 'Fixture server exited');
    try {if ((await fetch(`${base}/api/version`)).ok) {ready = true; break;}} catch {}
    await new Promise(done => setTimeout(done, 100));
  }
  assert.equal(ready, true, 'Fixture server did not become ready');
  browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
  const setup = await browser.newContext();
  assert.equal((await setup.request.post(`${base}/api/auth/demo`)).status(), 200);
  const seeded = spawnSync(resolveAuditPython(root), ['-c', seed], {cwd: root, env, encoding: 'utf8', windowsHide: true});
  assert.equal(seeded.status, 0, seeded.stderr);
  const fixture = JSON.parse(seeded.stdout);
  await setup.close();

  for (const [name, width, height] of [['desktop', 1280, 800], ['mobile', 390, 844]]) {
    const context = await browser.newContext({viewport: {width, height}, isMobile: name === 'mobile', hasTouch: name === 'mobile', serviceWorkers: 'block'});
    await context.request.post(`${base}/api/auth/demo`);
    page = await context.newPage();
    page.on('pageerror', error => report.errors.push(`${name}: ${error.message}`));
    const requests = [], profilePreviewRequests = [];
    let delayPhotos = false, appendBarrier = null, failLinks = false;
    await page.route('**/api/chats/1/shared?*', async route => {
      const url = new URL(route.request().url());
      const request = {kind: url.searchParams.get('kind'), before: url.searchParams.get('before'), limit: url.searchParams.get('limit')};
      if (request.limit) {
        assert.ok(Number(request.limit) <= 6, 'The contact profile preview has a separate bounded budget');
        profilePreviewRequests.push(request);
      } else requests.push(request);
      if (failLinks && url.searchParams.get('kind') === 'links') {
        failLinks = false;
        await route.fulfill({status: 503, contentType: 'application/json', body: JSON.stringify({error: 'Audit retry'})});
        return;
      }
      if (appendBarrier && url.searchParams.has('before')) await appendBarrier;
      if (delayPhotos && url.searchParams.get('kind') === 'photos') {
        await new Promise(done => setTimeout(done, 600));
      }
      await route.continue().catch(() => {});
    });
    await page.goto(base);
    await page.locator('.view-card[data-chat-id="1"]').click();
    const openedAt = performance.now();
    await openFromProfile(); await tiles().first().waitFor(); await waitIdle();
    const firstPaintMs = Math.round(performance.now() - openedAt);
    // The compact grid can prefetch another page to fill the viewport before
    // first paint. Keep complete albums and bounded, unique results instead
    // of depending on the previous taller card layout's exact first count.
    const firstCount = await tiles().count();
    assert.ok(firstCount >= 38 && firstCount <= fixture.media);
    assert.equal(await tiles().evaluateAll(nodes => new Set(nodes.map(node => node.dataset.mediaUrl)).size), firstCount);
    assert.equal(await page.locator('[data-shared-results] [data-media-download^="album-nine-"]').count(), 9);
    assert.equal(await page.locator('.shared-preview-more').count(), 0);
    await page.waitForFunction(() => [...document.querySelectorAll('[data-shared-results] img')].slice(0, 3).every(image => image.complete && image.naturalWidth > 0));
    await page.locator('.shared-shell').evaluate(async shell => {
      await Promise.all(shell.getAnimations().map(animation => animation.finished.catch(() => {})));
    });
    const bounds = await page.locator('[data-shared-dialog] .dialog-shell').evaluate(shell => ({
      overflow: shell.scrollWidth > shell.clientWidth + 1,
      tiles: [...shell.querySelectorAll('.shared-preview')].slice(0, 9).map(tile => ({width: tile.getBoundingClientRect().width, height: tile.getBoundingClientRect().height})),
    }));
    assert.equal(bounds.overflow, false);
    assert.ok(bounds.tiles.every(tile => tile.width > 40 && tile.width < 230 && Math.abs(tile.width - tile.height) < 2), JSON.stringify(bounds));
    await page.screenshot({path: resolve(output, `${name}-media.png`)});

    await tiles().first().click();
    await page.waitForFunction(() => document.querySelector('[data-media-viewer]').open);
    await page.locator('[data-action="viewer-next"]').click();
    await page.waitForFunction(() => document.querySelector('[data-media-viewer-title]').textContent.includes('album-nine-2'));
    await page.locator('[data-action="close-media-viewer"]').click();
    await page.waitForFunction(() => !document.querySelector('[data-media-viewer]').open);

    const margin = await nearEnd(); assert.ok(margin > 100, `prefetch must begin before reaching the end: ${margin}`);
    await page.waitForFunction(() => document.querySelectorAll('[data-shared-results] [data-open-media]').length >= 68);
    await waitIdle(); await nearEnd();
    await page.waitForFunction(expected => document.querySelectorAll('[data-shared-results] [data-open-media]').length === expected, fixture.media);
    await waitIdle();
    const mediaPages = requests.filter(request => request.kind === 'media');
    assert.equal(mediaPages.length, 3); assert.ok(mediaPages.slice(1).every(request => request.before));
    await page.locator('[data-shared-dialog] .dialog-shell').evaluate(shell => {shell.scrollTop = 100;});
    await closeShared();
    const beforeReopen = requests.length; await openFromProfile();
    assert.equal(await tiles().count(), 81); assert.equal(requests.length, beforeReopen, 'reopen must keep the cached list');
    assert.equal(await page.locator('[data-shared-status]').textContent(), '');

    delayPhotos = true;
    const pendingPhotos = page.waitForRequest(request => request.url().includes('/shared?kind=photos'));
    await page.locator('[data-shared-kind="photos"]').click(); await pendingPhotos;
    await page.locator('[data-shared-kind="files"]').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-shared-download]').length === 2);
    await page.waitForTimeout(650);
    assert.equal(await tiles().count(), 0, 'late photos must not replace files');
    delayPhotos = false;
    failLinks = true; await page.locator('[data-shared-kind="links"]').click();
    await page.waitForFunction(() => document.querySelector('[data-shared-more]').textContent === 'Повторить');
    await page.locator('[data-shared-more]').click();
    await page.waitForFunction(() => document.querySelector('[data-shared-results] a[href="https://example.com/shared-audit"]'));

    let releaseAppend;
    appendBarrier = new Promise(done => { releaseAppend = done; });
    const pendingAppend = page.waitForRequest(request => request.url().includes('/shared?kind=media&before='));
    await page.locator('[data-shared-kind="media"]').click(); await tiles().first().waitFor();
    await nearEnd(); await pendingAppend;
    const retainedCount = await tiles().count();
    assert.equal(retainedCount, 38);
    await closeShared(); releaseAppend(); appendBarrier = null;
    await page.waitForTimeout(650);
    assert.equal(await tiles().count(), retainedCount, 'a cancelled append must not paint while closed');
    const firstPageRequests = requests.filter(request => request.kind === 'media' && !request.before).length;
    await openFromProfile();
    assert.ok(await tiles().count() >= 38, 'closing a prefetch must not empty the retained list');
    assert.equal(requests.filter(request => request.kind === 'media' && !request.before).length, firstPageRequests);
    await page.locator('.shared-shell').evaluate(async shell => {
      await Promise.all(shell.getAnimations().map(animation => animation.finished.catch(() => {})));
    });
    await page.screenshot({path: resolve(output, `${name}-retained.png`)});
    report.scenarios.push({name, firstPaintMs, allNineShown: true, loadedMedia: fixture.media, pageCount: mediaPages.length,
      prefetchMargin: margin, cachedReopen: true, galleryNeighbours: true, lateTabIgnored: true, retry: true, closeCancelsPrefetch: true, bounds});
    console.log(`${name}: all media, continuous paging, profile entry, cache and cancellation passed`);
    await context.close(); page = null;
  }
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.errors.push(String(error));
  await page?.screenshot({path: resolve(output, 'failure.png')}).catch(() => {});
  throw error;
} finally {
  writeFileSync(resolve(output, 'report.json'), JSON.stringify(report, null, 2));
  server.kill();
  await Promise.race([browser?.close(), new Promise(done => setTimeout(done, 5000))]);
  console.log(resolve(output, 'report.json'));
}
