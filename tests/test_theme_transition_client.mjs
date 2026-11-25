import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
const start = source.indexOf('  const setTheme =');
const end = source.indexOf('  const syncMessageColorControls =', start);

test('rapid theme changes handle skipped readiness while preserving animated transitions and the latest theme', async () => {
  const classes = new Set();
  const root = { dataset: { theme: 'dark' }, classList: {
    add: (...values) => values.forEach(value => classes.add(value)),
    remove: (...values) => values.forEach(value => classes.delete(value)),
  } };
  let transitions = 0, readinessHandled = 0, skipped = 0;
  const context = vm.createContext({
    document: { documentElement: root, querySelector: () => null, startViewTransition(apply) {
      transitions += 1;
      apply();
      return {
        ready: { catch(handler) { readinessHandled += 1; handler(new Error('Transition was skipped')); } },
        finished: Promise.resolve(),
        skipTransition() { skipped += 1; },
      };
    } },
    window: { clearTimeout() {}, setTimeout: () => 1 },
    normalizeTheme: value => value,
    aestryonTheme: null,
    currentTheme: () => root.dataset.theme,
    applyThemeAttributes: value => { root.dataset.theme = value; },
    resetCosmosParallax() {}, syncThemeControls() {},
    motionPreference: { matches: false },
  });
  vm.runInContext(`let themeTransitionToken = 0, themeTimer = 0, activeThemeTransition = null;
    ${source.slice(start, end)}
    globalThis.chooseTheme = setTheme;`, context);
  context.chooseTheme('light', { persist: false, sync: false });
  context.chooseTheme('graphite', { persist: false, sync: false });
  assert.equal(transitions, 2, 'Keep both requested theme animations');
  assert.equal(skipped, 1, 'Only supersede the old transition');
  assert.equal(readinessHandled, 2, 'Handle readiness rejection for each supersedable transition');
  assert.equal(root.dataset.theme, 'graphite', 'The latest choice must win');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(classes.has('theme-transitioning'), false);
  assert.equal(classes.has('theme-gradient-transition'), false);
});
