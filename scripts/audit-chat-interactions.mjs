import assert from 'node:assert/strict';
import {settleAuditLayout} from './audit-layout-settled.mjs';

const readingPosition = page => page.locator('.message-area').evaluate(area => {
  const clip = area.getBoundingClientRect();
  for (const row of area.querySelectorAll('.message-row[data-message-id]:not(.is-window-retained)')) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom > clip.top + 1 && rect.top < clip.bottom) {
      return {id:row.dataset.messageId, offset:rect.top - clip.top,
        remaining:area.scrollHeight - area.scrollTop - area.clientHeight, height:area.clientHeight};
    }
  }
  return null;
});

const samePosition = (a,b) => Boolean(a && b && a.id === b.id && Math.abs(a.offset - b.offset) <= 1);

// Retaining both endpoints is insufficient if the resize observer has
// already dragged the reader back to the selected text at the live end.
export async function clearSelectionAtReadingPosition(page) {
  const before = await readingPosition(page);
  await page.evaluate(() => getSelection().removeAllRanges());
  await settleAuditLayout(code => page.evaluate(code));
  const after = await readingPosition(page);
  const stable = samePosition(before,after) && before.remaining > before.height && after.remaining > after.height;
  return {before, after, stable};
}

// A real pointer drag and a selection across four messages exercise different
// paths. Keep both separate from the subsequent virtual-window movement.
async function dragVisibleText(page, area) {
  const box = await area.evaluate(el => {
    const bounds = el.getBoundingClientRect(), range = document.createRange();
    for (const body of el.querySelectorAll('.message-row:not(.is-window-retained) .message-body')) {
      const node = body.firstChild;
      if (node?.nodeType !== Node.TEXT_NODE || node.length < 12) continue;
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (rect.width >= 45 && rect.top > bounds.top + 8 && rect.bottom < bounds.bottom - 8) {
          return {x:rect.left+3, y:(rect.top+rect.bottom)/2, w:Math.min(rect.width-6, 96)};
        }
      }
    }
    return null;
  });
  assert.ok(box, 'No selectable text visible');
  await page.mouse.move(box.x, box.y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.w, box.y, {steps:8});
  await page.mouse.up();
  await page.waitForFunction(() => getSelection()?.anchorNode?.parentElement?.closest('.message-row')?.classList.contains('is-text-selected'));
  assert.ok(await page.evaluate(() => getSelection().toString().trim().length > 0));
  await page.evaluate(() => getSelection().removeAllRanges());
}

export async function exerciseChatInteractions({page,area,row,mobile,phase,delay,cdp,result}) {
  const openCard = async id => {
    if (mobile) await page.locator('[data-action="mobile-back"]').click();
    await page.locator('.view-card[data-chat-id="' + id + '"]').click();
    await page.waitForFunction(() => document.querySelector('.message-area')?.getAttribute('aria-busy') !== 'true');
  };
  await area.evaluate(e => e.scrollTop = 600);
  await delay(250);
  await settleAuditLayout(code => page.evaluate(code));
  const beforeSwitch = await readingPosition(page);
  await phase('switch', () => openCard(3));
  await phase('return', () => openCard(1));
  await settleAuditLayout(code => page.evaluate(code));
  result.switchPosition = {before:beforeSwitch, after:await readingPosition(page)};
  assert.ok(samePosition(beforeSwitch,result.switchPosition.after), 'Switching chats changed the reading position');
  const end = async () => {
    for (let i=0; i<5; i++) {
      await area.evaluate(e => e.scrollTop = e.scrollHeight);
      await delay(180);
    }
    assert.ok(await area.evaluate(e => e.scrollHeight - e.scrollTop - e.clientHeight <= 2));
    assert.ok(await area.evaluate(e => [...e.querySelectorAll('.message-media-open img')]
      .some(img => img.complete && img.naturalWidth > 0)), 'Photo unavailable after returning to the latest message');
  };
  await phase('end', end);
  await phase('mouseSelection', () => dragVisibleText(page, area));
  await phase('select', async () => {
    await page.evaluate(() => {
      const text = [...document.querySelectorAll('.message-area .message-body')]
        .filter(node => node.firstChild?.nodeType === Node.TEXT_NODE).slice(-4);
      if (text.length !== 4) throw Error('Expected four messages for selection');
      const first = text[0].firstChild, last = text.at(-1).firstChild;
      getSelection().setBaseAndExtent(first, 0, last, last.length);
      window.probe.selected = [first, last];
    });
    await page.waitForFunction(() => getSelection()?.anchorNode?.parentElement?.closest('.message-row')?.classList.contains('is-text-selected'));
  });
  await phase('selectedScroll', async () => {
    for (let i=0; i<3; i++) {
      await area.evaluate(e => e.scrollTop = 60);
      await delay(250);
    }
    assert.ok(await page.evaluate(() => {
      const [first,last] = window.probe.selected, s = getSelection();
      return s.anchorNode === first && s.focusNode === last && s.anchorOffset === 0 && s.focusOffset === last.length;
    }));
  });
  await phase('deselect', async () => {
    result.selectionPosition = await clearSelectionAtReadingPosition(page);
    if (!result.selectionPosition.stable) result.errors.push('Selection scrolling lost the reading position');
    await page.evaluate(() => { delete window.probe.selected; });
    if (result.selectionPosition.stable) {
      const jump = page.locator('[data-conversation-jump-bottom]');
      assert.ok(await jump.isVisible(), 'Return button disappeared while reading older messages');
      await jump.click();
      await page.waitForFunction(() => {
        const area = document.querySelector('.message-area');
        return area.scrollHeight - area.scrollTop - area.clientHeight <= 2;
      });
    }
    await end();
  });
  const outgoing = page.locator(row + '.outgoing').filter({has:page.locator('.message-body')}).last();
  await outgoing.scrollIntoViewIfNeeded();
  const id = await outgoing.getAttribute('data-message-id');
  await phase('actions', () => outgoing.locator('[data-action="message-menu"]').evaluate(button => button.click()));
  await cdp.send('Performance.enable');
  const read = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name,m.value]));
  const before = await read();
  await phase('ask', async () => {
    await page.locator('[data-action="menu-delete"]').click();
    await page.locator('[data-confirm-dialog]').waitFor({state:'visible'});
  });
  const after = await read();
  await cdp.send('Performance.disable');
  result.confirmation = await page.evaluate(() => {
    const dialog = document.querySelector('[data-confirm-dialog]');
    document.querySelector('[data-message-input]').focus({preventScroll:true});
    return {
      unique:document.querySelectorAll('[data-confirm-dialog]').length === 1 && document.querySelectorAll('dialog:modal').length === 1,
      modal:dialog.matches(':modal') && dialog.contains(document.activeElement),
      backdrop:getComputedStyle(dialog, '::backdrop').backdropFilter,
      elements:document.querySelectorAll('*').length,
      renderedRows:document.querySelectorAll('.message-area .message-row').length,
    };
  });
  for (const key of ['LayoutCount','LayoutDuration','RecalcStyleCount','RecalcStyleDuration']) {
    const multiplier = key.endsWith('Duration') ? 1000 : 1;
    result.confirmation[key] = Math.round(multiplier * (after[key] - before[key]));
  }
  assert.ok(result.confirmation.unique && result.confirmation.modal, 'Expected a single native confirmation retaining focus');
  await phase('cancel', () => page.locator('[data-confirm-cancel]').click());
  assert.equal(await page.locator('dialog:modal').count(), 0);
  assert.equal(await area.locator('[data-message-id="' + id + '"]').count(), 1);
}
