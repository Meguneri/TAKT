import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {Script} from 'node:vm';
import {prepareClientScripts, nativeClientScripts} from '../scripts/client-bundles.mjs';

const template = readFileSync(new URL('../templates/messenger.html', import.meta.url), 'utf8');
const read = file => readFileSync(new URL('../static/' + file, import.meta.url), 'utf8');
const names = html => Array.from(html.matchAll(/<script defer src="\{\{ url_for\('static', filename='(js\/[^']+)'\)/g), match => match[1]);

test('all client scripts retain their order and the three shell builds keep their entry points separate', async () => {
  const web = prepareClientScripts(template);
  const native = await nativeClientScripts(template);
  assert.deepEqual(names(web.html), names(native.html));
  assert.ok(names(web.html).length <= 16);
  assert.deepEqual(names(web.html).flatMap(name => web.bundles[name]
    ? Object.keys(web.modules).filter(file => web.modules[file].path === name) : [name]), names(template));
  assert.deepEqual(native.groupedFiles, Object.keys(web.modules));
  for (const [file, {path,start,end}] of Object.entries(web.modules)) {
    assert.equal(web.bundles[path].source.slice(start,end), read(file));
    assert.doesNotMatch(read(file), /document\.currentScript/);
  }
  for (const {html, bundles} of [web,native]) {
    assert.ok(html.includes('js/messenger.js') && html.includes('data-account-security-script='));
    for (const [file, {source,digest}] of Object.entries(bundles)) {
      assert.equal(createHash('sha256').update(source).digest('hex'), digest);
      assert.ok(html.includes(file + "') }}?v=" + digest));
      new Script(source);
    }
  }
  const total = groups => Object.values(groups).reduce((sum, item) => sum + Buffer.byteLength(item.source), 0);
  assert.ok(total(native.bundles) < total(web.bundles));
});
