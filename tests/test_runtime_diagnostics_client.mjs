import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../static/js/boot-ui.js', import.meta.url), 'utf8');
const boot = source + '\nwindow.TaktBootUI({ app });';
test('runtime diagnostics are bounded, private and do not suppress errors', () => {
  let stored = '[]';
  const handlers = {};
  vm.runInNewContext(boot, {
    app: { querySelector: () => null, classList: { add() {} } },
    Date, Number, JSON,
    localStorage: { getItem: () => stored, setItem: (_, value) => { stored = value; } },
    window: { history: {}, addEventListener: (name, handler) => { handlers[name] = handler; } },
  });
  for (let index = 0; index < 80; index++) handlers.error({ message: 'PRIVATE', filename: 'SECRET', preventDefault: () => assert.fail() });
  handlers.unhandledrejection({ reason: 'PASSWORD' });
  const entries = JSON.parse(stored);
  assert.equal(entries.length, 32);
  assert.equal(entries.at(-1).kind, 'unhandled-rejection');
  assert.deepEqual(Object.keys(entries[0]).sort(), ['kind', 'time']);
  assert.doesNotMatch(stored, /PRIVATE|SECRET|PASSWORD/);
});
test('unavailable storage never breaks error handling', () => {
  const handlers = {};
  vm.runInNewContext(boot, {
    app: { querySelector: () => null, classList: { add() {} } },
    Date, Number, JSON,
    localStorage: { getItem: () => { throw Error('unavailable'); } },
    window: { history: {}, addEventListener: (name, handler) => { handlers[name] = handler; } },
  });
  assert.doesNotThrow(() => handlers.error());
});
