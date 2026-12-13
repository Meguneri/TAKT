import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepareClientScripts} from './client-bundles.mjs';

const {modules} = prepareClientScripts(readFileSync(new URL('../templates/messenger.html', import.meta.url), 'utf8'));

// Instrument the exact module inside the shipped group, keeping all its neighbours.
export async function auditClientScript(page, name, change) {
  const {path, start, end} = modules['js/' + name + '.js'];
  await page.route('**/static/' + path + '?*', async route => {
    const response = await route.fetch();
    const source = await response.text();
    const original = source.slice(start, end);
    assert.equal(original, readFileSync(new URL('../static/js/' + name + '.js', import.meta.url), 'utf8'));
    const body = source.slice(0, start) + change(original) + source.slice(end);
    assert.notEqual(body, source, name);
    await route.fulfill({status:response.status(), contentType:'text/javascript; charset=utf-8', body});
  });
}
