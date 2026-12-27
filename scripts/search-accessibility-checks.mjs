// Included by audit-search-usability.mjs. Run against its loopback demo only.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const compare = process.argv.includes('--compare-snapshots');
const collect = process.argv.includes('--collect-snapshots');
assert.ok(!(compare && collect), 'Choose either collection or comparison');

// Decode both PNGs with Chromium itself. A coarse full-image threshold alone
// would miss a lost icon or a shifted control, so check local tiles as well.
async function difference({ actual, reference }) {
  async function decode(source) {
    const bytes = Uint8Array.from(atob(source), char => char.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const { width, height } = image;
    const context = new OffscreenCanvas(width, height).getContext('2d');
    context.drawImage(image, 0, 0);
    image.close();
    return { width, height, pixels: context.getImageData(0, 0, width, height).data };
  }
  const a = await decode(actual), b = await decode(reference);
  const { width, height } = a;
  if (width !== b.width || height !== b.height) {
    return { match: false, width, height, expected: [b.width, b.height] };
  }
  const columns = Math.ceil(width / 24);
  const tiles = new Uint16Array(columns * Math.ceil(height / 24));
  let changed = 0, busiest = 0;
  for (let pixel = 0; pixel < width * height; pixel++) {
    const offset = pixel * 4;
    let delta = 0;
    for (let k = offset; k < offset + 4; k++) delta = Math.max(delta, Math.abs(a.pixels[k] - b.pixels[k]));
    if (delta <= 8) continue;
    changed++;
    const tile = Math.floor(pixel / width / 24) * columns + Math.floor((pixel % width) / 24);
    busiest = Math.max(busiest, ++tiles[tile]);
  }
  return { width, height, changed, busiest, match: changed <= width * height / 1000 && busiest <= 16 };
}

async function snapshot(page, dialog, name, output) {
  if (!collect && !compare) return;
  const capture = () => dialog.screenshot({ animations: 'disabled', caret: 'hide', scale: 'css' });
  await page.evaluate(() => document.fonts.ready.then(() => true));
  const actual = await capture();
  writeFileSync(resolve(output, name + '.png'), actual);
  const reference = collect ? await capture() : readFileSync(resolve('tests/visual', name + '.png'));
  const check = bitmap => page.evaluate(difference, {
    actual: bitmap.toString('base64'), reference: reference.toString('base64'),
  });
  const result = await check(actual);
  assert.ok(result.match, name + ' ' + JSON.stringify(result) + ' ' + output);
  // Negative control. A missing close button must be observable even on desktop.
  const close = dialog.locator('.dialog-header button').first();
  await close.evaluate(el => { el.style.visibility = 'hidden'; });
  try {
    const missing = await check(await capture());
    assert.equal(missing.match, false, 'Comparison missed a hidden close button ' + JSON.stringify(missing));
  } finally {
    await close.evaluate(el => { el.style.removeProperty('visibility'); });
  }
  return { name, ...result };
}

export async function checkSearchDialog(page, {width, output, people = false}) {
  const dialog = page.locator(people ? '[data-new-chat-dialog]' : '[data-search-dialog]');
  const tree = await dialog.ariaSnapshot();
  const name = (people ? 'people-dialog-' : 'search-dialog-') + width;
  writeFileSync(resolve(output, name + '.aria.txt'), tree);
  assert.match(tree, people ? /dialog "С кем поговорить\?"/ : /dialog "Поиск чатов и сообщений"/);
  assert.match(tree, people ? /textbox "Логины участников"/ : /searchbox "Поиск по вашей истории"/);
  assert.match(tree, /button "Закрыть"/);
  assert.match(tree, /status/);
  const title = await dialog.locator('button:focus strong').first().innerText();
  assert.ok(tree.includes('button "' + title), 'Result name must begin with the name, without avatar initials');
  assert.doesNotMatch(tree, /^\s*- img\s*$/m);
  const focus = await dialog.evaluate(root => {
    const active = document.activeElement, box = active.getBoundingClientRect();
    const css = getComputedStyle(active);
    const margin = Math.max(0, parseFloat(css.outlineWidth) + parseFloat(css.outlineOffset));
    let unclipped = true;
    for (let parent = active.parentElement; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent), area = parent.getBoundingClientRect();
      if (style.overflowY !== 'visible' && (box.top - margin < area.top - 1 || box.bottom + margin > area.bottom + 1)) unclipped = false;
      if (style.overflowX !== 'visible' && (box.left - margin < area.left - 1 || box.right + margin > area.right + 1)) unclipped = false;
      if (parent === root) break;
    }
    const under = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    const input = root.querySelector('[aria-describedby]');
    const description = document.getElementById(input.getAttribute('aria-describedby'));
    const controls = [...root.querySelectorAll('button, input, .dialog-shell, .search-results, .people-results')];
    const maxTime = value => Math.max(...value.split(',').map(t => parseFloat(t) * (t.trim().endsWith('ms') ? 1 : 1000)));
    return {
      focused: root.contains(active) && active.matches(':focus-visible') && active.contains(under),
      unclipped,
      outline: css.outlineStyle !== 'none' && parseFloat(css.outlineWidth) >= 2,
      described: description?.textContent.includes('Enter') && description.offsetWidth <= 1,
      reduced: matchMedia('(prefers-reduced-motion: reduce)').matches && controls.every(control => {
        const style = getComputedStyle(control);
        return maxTime(style.animationDuration) <= 1 && maxTime(style.transitionDuration) <= 1 && style.scrollBehavior !== 'smooth';
      }),
    };
  });
  for (const [key, value] of Object.entries(focus)) assert.ok(value, name + ' ' + key + ' ' + JSON.stringify(focus));
  const image = await snapshot(page, dialog, name, output);
  // Enlarge every visible text run independently. This catches fixed px sizes
  // that would remain unchanged if only the root font were increased.
  const large = await dialog.evaluate(async root => {
    const shell = root.querySelector('.dialog-shell');
    const nodes = [shell, ...shell.querySelectorAll('*')].filter(node => node.offsetWidth > 1
      && (node.matches('input,button,select') || [...node.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())));
    const base = nodes.map(el => [el, el.style.cssText, parseFloat(getComputedStyle(el).fontSize)]);
    const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    try {
      for (const [el, , size] of base) el.style.setProperty('font-size', size * 2 + 'px', 'important');
      document.activeElement.scrollIntoView({ block:'center' });
      await frame();
      const clipped = nodes.filter(el => !el.matches('input, select')
        && (el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2))
        .map(el => [el.tagName, el.className, el.scrollWidth, el.clientWidth, el.scrollHeight, el.clientHeight]);
      const box = root.getBoundingClientRect();
      return {
        count: nodes.length, doubled: base.every(([el, , size]) => parseFloat(getComputedStyle(el).fontSize) >= size * 2 - 0.1),
        fits: shell.scrollWidth <= shell.clientWidth + 1 && box.left >= 0 && box.right <= innerWidth, clipped,
      };
    } finally {
      for (const [el, style] of base) el.style.cssText = style;
      document.activeElement.scrollIntoView({block:'nearest'});
      await frame();
    }
  });
  assert.ok(large.count > 4 && large.doubled && large.fits && !large.clipped.length, name + ' ' + JSON.stringify(large));
  return { name, focus, large, image };
}
