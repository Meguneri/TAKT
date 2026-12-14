import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';
import * as releaseMetadata from '../scripts/release-version.mjs';
const source = readFileSync(new URL('../scripts/check-client-regressions.mjs', import.meta.url), 'utf8');
const code = source.slice(source.indexOf('const useVerifiedReleaseReceipt ='), source.indexOf('if (useVerifiedReleaseReceipt())'));
function matches({ receipt = {}, status = '', revision = 'a'.repeat(40), age = 1000, filename, gitStatus = 0 } = {}) {
  const root = resolve('test-release-root');
  const now = Date.now();
  const data = { schema: 1, nativeTests: true, commit: 'a'.repeat(40), version: '0.8.137', passedAt: new Date(now - age).toISOString(), ...receipt };
  const context = vm.createContext({ root, resolve, relative, isAbsolute, isReleaseTreeClean: releaseMetadata.isReleaseTreeClean, Date: { now: () => now, parse: Date.parse },
    process: { env: { TAKT_VERIFIED_RELEASE_RECEIPT: filename ?? resolve(root, '.build-temp/receipt.json') } },
    readFileSync: path => JSON.stringify(path.endsWith('package.json') ? { version: '0.8.137' } : data),
    spawnSync: (_command, args) => ({ status: gitStatus, stdout: args[0] === 'status' ? status : revision }),
  });
  vm.runInContext(code + '\nglobalThis.result = useVerifiedReleaseReceipt();', context);
  return context.result;
}
test('only a recent full gate for the same clean release avoids duplicate client checks', () => {
  assert.equal(matches(), true);
  const drafts = '?? docs/notes.md\r\n?? output/concepts/look/index.html\r\n?? output/emoji-packs/sheet.png\r\n?? output/emoji-packs/pack.zip\r\n';
  assert.equal(matches({status: drafts}), true);
  for (const change of [' M docs/notes.md', ' M output/concepts/look/index.html', '?? output/emoji-packs/script.mjs',
    '?? static/packs/sheet.png', '?? scripts/build-new.mjs', '?? tests/test_latest_client.mjs', '?? templates/extra.html']) {
    assert.equal(matches({status: drafts + change}), false, change);
  }
  for (const options of [
    { status: ' M static/js/messenger.js' }, { status: '?? static/js/new.js' },
    { revision: 'b'.repeat(40) }, { receipt: { version: '0.8.136' } },
    { receipt: { nativeTests: false } }, { receipt: { schema: 2 } },
    { receipt: { passedAt: 'invalid' } }, { age: 3600001 }, { age: -300001 },
    { filename: resolve('receipt-outside-workspace.json') }, { gitStatus: 128 }, { filename: '' },
  ]) assert.equal(matches(options), false, JSON.stringify(options));
});
