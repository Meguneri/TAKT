import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser } from '../scripts/audit-python.mjs';
import { settleAuditLayout } from '../scripts/audit-layout-settled.mjs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const template = read('../templates/messenger.html');
const dialogMarkup = template.match(/<dialog class="dispute-dialog"[\s\S]*?<\/dialog>/)?.[0];
assert.ok(dialogMarkup, 'Use the actual dispute dialog, not a reimplemented fixture UI.');
const closeSymbol = template.match(/<symbol id="icon-close"[\s\S]*?<\/symbol>/)?.[0] || '';
const stylesheet = read('../static/css/messenger.css');
const privacyScript = read('../static/js/dispute-privacy.js');
const controllerScript = read('../static/js/dispute-ui.js');
const messengerScript = read('../static/js/client-session.js');
const showAuthDeclaration = messengerScript.match(/const showAuth = \(\) => \{[\s\S]*?\n  \};/)?.[0];
assert.ok(showAuthDeclaration, 'Exercise the actual messenger auth-lock hook, not a copied close handler.');
const output = fileURLToPath(new URL('../output/ui-audit/dispute-0.8.123/', import.meta.url));
const analysis = {
  summary: '<img src=x onerror="window.__disputeXSS=1"> Только выбранный эпизод.',
  positions: [
    { participant: 'A', position: '<script>window.__disputeXSS=2</script> Позиция А.', evidence: [1, 99, '2'] },
    { participant: 'B', position: 'Позиция Б.', evidence: [2] },
    { participant: 'Z', position: 'Неизвестный участник — не показывать.', evidence: [999] },
  ],
  assessment: { conclusion: '<svg onload="window.__disputeXSS=3"> Слишком мало данных.', evidence: [1, 2, 999] },
  uncertainties: ['<img src=x onerror="window.__disputeXSS=4"> Нет независимых данных.'],
  next_step: 'Сначала уточнить договорённость, а не объявлять победителя.',
};
const messages = [
  { id: 'fake-message-901', sender_id: 9011, sender: 'Мира', sender_username: 'mira_fixture',
    body: 'Мира, мы договаривались о пятнице. Напиши mira@example.test.',
    avatar: 'PRIVATE_AVATAR', attachment: 'PRIVATE_ATTACHMENT', reply: 'PRIVATE_REPLY_NAME' },
  { id: 'fake-message-902', sender_id: 9012, sender: 'Оля', sender_username: 'olya_fixture',
    body: 'Оля: я помню субботу. Мой телефон +7 (999) 123-45-67, ссылка https://fixture.example.test/private.',
    transcript: 'PRIVATE_TRANSCRIPT', attachments: ['PRIVATE_FILE'], reply_sender: 'PRIVATE_REPLY_NAME' },
  { id: 'fake-message-903', sender_id: 9011, sender: 'Мира', sender_username: 'mira_fixture',
    body: 'НЕВЫБРАННАЯ РЕПЛИКА — не отправлять.' },
];
const people = [
  { id: 9011, name: 'Мира', username: 'mira_fixture' },
  { id: 9012, display_name: 'Оля', username: 'olya_fixture' },
];

async function fixture(browser, width, options = {}) {
  const context = await browser.newContext({ viewport: { width, height: 900 },
    isMobile: width === 390, hasTouch: width === 390, serviceWorkers: 'block' });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // No server, account, database, provider, attachment or browser profile is consulted.
  await page.route('**/*', route => route.abort());
  await page.setContent(`<html lang="ru" data-theme="dark" data-theme-variant="cosmos"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${stylesheet}</style></head><body><svg aria-hidden="true" style="position:absolute;width:0;height:0">${closeSymbol}</svg>${dialogMarkup}</body></html>`);
  await page.addScriptTag({ content: privacyScript });
  await page.addScriptTag({ content: controllerScript });
  await page.evaluate(({ messages, people, analysis, options }) => {
    const state = window.disputeFixture = {
      context: 'fake-account:fake-chat', requests: [], pending: [], configPending: [],
      postMode: options.postMode || 'success', configMode: options.configMode || 'success',
      available: options.available ?? true, forbiddenReads: [],
    };
    window.__disputeXSS = 0;
    for (const message of messages) {
      for (const key of ['avatar', 'attachment', 'attachments', 'reply', 'reply_sender', 'transcript', 'chat_id']) {
        Object.defineProperty(message, key, { configurable: true, get() {
          state.forbiddenReads.push(key); throw new Error(`Do not inspect ${key}`);
        } });
      }
    }
    const request = (path, options = {}) => {
      const call = { path, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null, aborted: false };
      state.requests.push(call);
      if (call.method === 'GET') {
        if (state.configMode === 'fail') return Promise.reject(new Error('Fixture config unavailable'));
        if (state.configMode === 'hold') return new Promise((resolve, reject) => {
          state.configPending.push({ resolve, reject });
          options.signal.addEventListener('abort', () => { call.aborted = true; reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
        });
        return Promise.resolve({ available: state.available, privacy_notice: 'Тестовая политика провайдера. Только вымышленные цитаты.' });
      }
      if (state.postMode === 'fail') return Promise.reject(Object.assign(new Error('Fixture rate limit'), { code: 'AI_RATE_LIMITED', status: 429 }));
      if (state.postMode === 'hold') return new Promise((resolve, reject) => {
        state.pending.push({ resolve, reject });
        options.signal.addEventListener('abort', () => { call.aborted = true; reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
      });
      return Promise.resolve({ analysis });
    };
    window.disputeController = window.TaktDisputeUI.createController({
      dialog: document.querySelector('[data-dispute-dialog]'), privacy: window.TaktDisputePrivacy,
      candidates: () => messages, people: () => people, context: () => state.context,
      request, openDialog: dialog => dialog.showModal(),
    });
    window.disputeAnalysisFixture = analysis;
  }, { messages: options.messages || messages, people, analysis, options });
  await page.evaluate(source => {
    const locked = disputeFixture.authLock = { classes: [], opened: 0, bootCompleted: 0 };
    const app = { classList: { add: value => locked.classes.push(value) } };
    const authDialog = { open: false };
    const openAppDialog = dialog => { dialog.open = true; locked.opened++; };
    const completeInitialBoot = () => { locked.bootCompleted++; };
    // Other auth UI dependencies are fakes; the extracted showAuth body and
    // dispute controller are the production functions. No full sign-in is claimed.
    const createHook = new Function('disputeAnalysis', 'app', 'authDialog', 'openAppDialog', 'completeInitialBoot',
      `const session = { outboxSessionPaused: false, startupViewGeneration: 0, cachedStartupPending: false, serverState: null };
       const invalidateStateRequests = () => {}, resetAccountSecurity = () => {}, resetDownloadStatus = () => {}, resetJournalDeduplication = () => {};
       const resetMethods = () => {};
       const closeDisputeAnalysis = () => disputeAnalysis.close();
       // Keep unrelated startup, account and voice dependencies local to this
       // fixture while exercising the complete, current production auth hook.
       let startupViewGeneration = 0, stateCommittedSequence = 0, stateRequestSequence = 0;
       let cachedStartupPending = false, serverState = null, activeChatId = null;
       let chatRequestToken = 0, conversationCacheUserId = null;
       const cancelStartupJson = () => {}, startupCache = { clear() {} };
       const clearConversationViewCache = () => {}, conversationCache = new Map();
       const renderNoActiveChat = () => {}, accountSecurityUI = { reset() {} };
       const composerSizing = { clear() {} }, writeComposerJournal = () => {};
       const cancelVoiceRecording = () => {};
       ${source}; return () => { showAuth(); return { paused: session.outboxSessionPaused, open: authDialog.open }; };`);
    disputeFixture.showAuth = createHook(disputeController, app, authDialog, openAppDialog, completeInitialBoot);
  }, showAuthDeclaration);
  return { page, context, errors };
}
const posts = (page) => page.evaluate(() => disputeFixture.requests.filter(call => call.method === 'POST'));
async function open(page, messageId = null) {
  await page.evaluate(id => disputeController.open(id), messageId);
  await page.waitForFunction(() => !document.querySelector('[data-dispute-availability]').textContent.includes('Проверяем'));
}
async function prepare(page) {
  await open(page);
  await page.locator('[data-dispute-selection] input').nth(0).check();
  await page.locator('[data-dispute-selection] input').nth(1).check();
  await page.locator('[data-dispute-prepare]').click();
  await page.locator('[data-dispute-quotes] textarea').first().waitFor();
}
async function assertGeometry(page, width) {
  await settleAuditLayout(source => page.evaluate(source));
  const geometry = await page.locator('[data-dispute-dialog]').evaluate(dialog => {
    const shell = dialog.querySelector('.dispute-shell');
    const box = dialog.getBoundingClientRect();
    const targets = [...dialog.querySelectorAll('button, summary, .dispute-select-row, .dispute-consent')]
      .filter(node => node.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }))
      .map(node => { const r = node.getBoundingClientRect(); return { label: node.getAttribute('aria-label') || node.textContent.trim(), width: r.width, height: r.height }; });
    return { left: box.left, right: box.right, documentWidth: document.documentElement.scrollWidth,
      shellWidth: shell.clientWidth, shellScrollWidth: shell.scrollWidth, targets,
      overflowing: [...shell.querySelectorAll('*')]
        .filter(node => node.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }))
        .map(node => { const r = node.getBoundingClientRect(); return { tag: node.tagName, class: node.className,
          left: r.left, right: r.right, width: r.width, text: node.textContent.trim().slice(0, 90) }; })
        .filter(node => node.left < box.left - 1 || node.right > box.right + 1) };
  });
  assert.ok(geometry.left >= -1 && geometry.right <= width + 1, JSON.stringify(geometry));
  assert.ok(geometry.documentWidth <= width + 1 && geometry.shellScrollWidth <= geometry.shellWidth + 1, JSON.stringify(geometry));
  for (const target of geometry.targets) assert.ok(target.width >= 44 && target.height >= 44, `44px target: ${JSON.stringify(target)}`);
  const shell = page.locator('.dispute-shell');
  const scrollTop = await shell.evaluate(node => { const previous = node.scrollTop; node.scrollTop = node.scrollHeight; return previous; });
  try {
    await settleAuditLayout(source => page.evaluate(source));
    const close = await page.locator('[data-dispute-close]').evaluate(button => {
      const shell = button.closest('.dispute-shell').getBoundingClientRect();
      const box = button.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, shellTop: shell.top, shellBottom: shell.bottom };
    });
    assert.ok(close.top >= close.shellTop - 1 && close.bottom <= close.shellBottom + 1,
      `Close control must remain fully accessible after scrolling: ${JSON.stringify(close)}`);
  } finally { await shell.evaluate((node, previous) => { node.scrollTop = previous; }, scrollTop); }
}
async function applyTextScale(page, scale) {
  // The same computed-font audit used by audit-responsive.mjs; it is a fixture
  // stress test, not a claim that OS text zoom or a native WebView was exercised.
  await page.evaluate(scale => {
    for (const node of document.querySelectorAll('[data-dispute-audit-font]')) {
      const original = node.dataset.disputeAuditFont;
      if (original) node.style.fontSize = original;
      else node.style.removeProperty('font-size');
      delete node.dataset.disputeAuditFont;
    }
    if (scale === 1) return;
    const nodes = [...document.querySelectorAll('body, body *')];
    const sizes = nodes.map(node => Number.parseFloat(getComputedStyle(node).fontSize));
    nodes.forEach((node, index) => {
      if (!Number.isFinite(sizes[index]) || sizes[index] <= 0) return;
      node.dataset.disputeAuditFont = node.style.fontSize || '';
      node.style.setProperty('font-size', `${sizes[index] * scale}px`, 'important');
    });
  }, scale);
}

test('cloud dispute review uses the actual private browser flow on mobile and desktop', { timeout: process.env.TAKT_SLOW_CI === '1' ? 850000 : 120000 }, async t => {
  const executablePath = resolveAuditBrowser();
  assert.ok(executablePath, 'Use an installed Chromium via TAKT_BROWSER; this gate never downloads browsers.');
  const browser = await chromium.launch({ executablePath, headless: true });
  mkdirSync(output, { recursive: true });
  try {
    for (const width of [390, 1280]) {
      await t.test(`${width}: selection and editable preview never POST; consent is explicit and invalidated by edits`, async () => {
        const { page, context, errors } = await fixture(browser, width);
        try {
          await open(page);
          assert.equal((await posts(page)).length, 0);
          assert.equal(await page.locator('[data-dispute-prepare]').isDisabled(), true);
          assert.equal(await page.locator('[data-dispute-consent]').isChecked(), false);
          await page.locator('[data-dispute-selection] input').nth(0).check();
          await page.locator('[data-dispute-selection] input').nth(1).check();
          await assertGeometry(page, width);
          await page.screenshot({ path: resolve(output, `chooser-${width}.png`) });
          await page.locator('[data-dispute-prepare]').click();
          assert.equal((await posts(page)).length, 0);
          assert.equal(await page.locator('[data-dispute-send]').isDisabled(), true);
          await page.locator('[data-dispute-consent]').check();
          assert.equal(await page.locator('[data-dispute-send]').isDisabled(), false);
          await page.locator('[data-dispute-question]').fill('Уточни именно выбранный эпизод.');
          assert.equal(await page.locator('[data-dispute-consent]').isChecked(), false);
          await page.locator('[data-dispute-consent]').check();
          await page.locator('[data-dispute-quotes] textarea').first().fill('Изменённая выбранная реплика.');
          assert.equal(await page.locator('[data-dispute-consent]').isChecked(), false);
          await page.locator('[data-dispute-consent]').check();
          await page.locator('[data-dispute-quotes] button').first().click();
          assert.equal(await page.locator('[data-dispute-consent]').isChecked(), false);
          assert.equal(await page.locator('[data-dispute-quotes] textarea').count(), 1);
          await assertGeometry(page, width);
          await page.screenshot({ path: resolve(output, `preview-${width}.png`) });
          await page.locator('[data-dispute-consent]').check();
          await page.locator('[data-dispute-back]').click();
          assert.equal(await page.locator('[data-dispute-consent]').isChecked(), false);
          assert.equal((await posts(page)).length, 0);
          assert.deepEqual(await page.evaluate(() => disputeFixture.forbiddenReads), []);
          assert.deepEqual(errors, []);
        } finally { await context.close(); }
      });
      await t.test(`${width}: exact reviewed packet excludes identity/media; results escape model HTML and cite only sent quotes`, async () => {
        const { page, context, errors } = await fixture(browser, width);
        try {
          await prepare(page);
          const reviewed = await page.locator('[data-dispute-quotes] textarea').evaluateAll(nodes => nodes.map(node => node.value));
          await page.locator('[data-dispute-consent]').check();
          await page.locator('[data-dispute-send]').click();
          await page.locator('[data-dispute-result] h3').first().waitFor();
          const requests = await posts(page);
          assert.equal(requests.length, 1);
          const packet = requests[0].body;
          assert.deepEqual(Object.keys(packet).sort(), ['confirmed', 'question', 'quotes', 'version']);
          assert.equal(packet.version, 1); assert.equal(packet.confirmed, true);
          assert.equal(packet.quotes.length, 2);
          for (const [index, quote] of packet.quotes.entries()) {
            assert.deepEqual(Object.keys(quote).sort(), ['number', 'participant', 'text']);
            assert.equal(quote.number, index + 1); assert.match(quote.participant, /^[A-H]$/);
            assert.equal(quote.text, reviewed[index], 'Send the displayed excerpt, not hidden source metadata.');
          }
          const serialized = JSON.stringify(packet);
          for (const secret of ['Мира', 'Оля', '9011', '9012', 'fake-message', 'mira_fixture', 'olya_fixture',
            'PRIVATE_', 'mira@example.test', '999', 'fixture.example.test', 'НЕВЫБРАННАЯ']) assert.equal(serialized.includes(secret), false, secret);
          assert.equal(await page.evaluate(() => window.__disputeXSS), 0);
          assert.equal(await page.locator('[data-dispute-result] img, [data-dispute-result] script, [data-dispute-result] svg').count(), 0);
          assert.ok((await page.locator('[data-dispute-result]').innerText()).includes(analysis.summary));
          assert.equal((await page.locator('[data-dispute-result]').innerText()).includes('Неизвестный участник'), false);
          assert.deepEqual(await page.locator('.dispute-evidence span').allTextContents(), ['Цитата 1', 'Цитата 2', 'Цитата 1', 'Цитата 2']);
          await page.locator('.dispute-sources summary').click();
          const sources = await page.locator('.dispute-sources .dispute-result-section p').allTextContents();
          assert.deepEqual(sources, reviewed);
          assert.equal(await page.locator('[data-dispute-consent]').isChecked(), false);
          await assertGeometry(page, width);
          await page.screenshot({ path: resolve(output, `result-${width}.png`) });
          assert.deepEqual(await page.evaluate(() => disputeFixture.forbiddenReads), []);
          assert.deepEqual(errors, []);
        } finally { await context.close(); }
      });
      await t.test(`${width}: unavailable/config-error paths fail closed even for synthetic clicks`, async () => {
        const { page, context, errors } = await fixture(browser, width, { available: false });
        try {
          await prepare(page);
          await page.locator('[data-dispute-consent]').check();
          assert.equal(await page.locator('[data-dispute-send]').isDisabled(), true);
          await page.locator('[data-dispute-send]').evaluate(button => button.dispatchEvent(new MouseEvent('click', { bubbles: true })));
          assert.equal((await posts(page)).length, 0);
          await page.evaluate(() => { disputeFixture.configMode = 'fail'; });
          await page.locator('[data-dispute-refresh]').click();
          await page.waitForFunction(() => document.querySelector('[data-dispute-availability]').textContent.includes('Не удалось'));
          assert.equal(await page.locator('[data-dispute-send]').isDisabled(), true);
          await page.locator('[data-dispute-send]').evaluate(button => button.dispatchEvent(new MouseEvent('click', { bubbles: true })));
          assert.equal((await posts(page)).length, 0);
          assert.deepEqual(errors, []);
        } finally { await context.close(); }
      });
      await t.test(`${width}: closing aborts pending work and clears the private preview; reopen cannot receive a stale result`, async () => {
        const { page, context, errors } = await fixture(browser, width, { postMode: 'hold' });
        try {
          await prepare(page);
          await page.locator('[data-dispute-consent]').check();
          await page.locator('[data-dispute-send]').click();
          await page.waitForFunction(() => disputeFixture.requests.some(call => call.method === 'POST'));
          await page.locator('[data-dispute-close]').click();
          assert.equal(await page.locator('[data-dispute-dialog]').evaluate(dialog => dialog.open), false);
          assert.equal((await posts(page))[0].aborted, true);
          assert.equal(await page.locator('[data-dispute-question]').inputValue(), '');
          assert.equal(await page.locator('[data-dispute-quotes] textarea').count(), 0);
          assert.equal(await page.locator('[data-dispute-selection] input').count(), 0);
          assert.equal(await page.locator('[data-dispute-result]').textContent(), '');
          assert.equal(await page.locator('[data-dispute-consent]').isChecked(), false);
          await open(page);
          await page.evaluate(() => disputeFixture.pending[0].resolve({ analysis: disputeAnalysisFixture }));
          assert.equal(await page.locator('[data-dispute-result]').textContent(), '');
          assert.equal(await page.locator('[data-dispute-chooser]').isVisible(), true);
          assert.equal((await posts(page)).length, 1);
          assert.deepEqual(errors, []);
        } finally { await context.close(); }
      });
      await t.test(`${width}: duplicate submission makes one POST; failures never auto-retry or preserve confirmation`, async () => {
        const { page, context, errors } = await fixture(browser, width, { postMode: 'hold' });
        try {
          await prepare(page);
          await page.locator('[data-dispute-consent]').check();
          await page.locator('[data-dispute-send]').evaluate(button => {
            button.click(); button.click(); button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
          });
          await page.waitForFunction(() => disputeFixture.pending.length === 1);
          assert.equal((await posts(page)).length, 1);
          await page.evaluate(() => disputeFixture.pending[0].reject(Object.assign(new Error('Fixture rate limit'), { code: 'AI_RATE_LIMITED', status: 429 })));
          await page.waitForFunction(() => document.querySelector('[data-dispute-status]').textContent.includes('автоматического повтора'));
          await page.waitForTimeout(200);
          assert.equal((await posts(page)).length, 1);
          assert.equal(await page.locator('[data-dispute-consent]').isChecked(), false);
          assert.equal(await page.locator('[data-dispute-send]').isDisabled(), true);
          assert.equal(await page.locator('[data-dispute-quotes] textarea').count(), 2);
          assert.deepEqual(errors, []);
        } finally { await context.close(); }
      });
      await t.test(`${width}: changing local account/chat context blocks sending and ignores late model responses`, async () => {
        const { page, context, errors } = await fixture(browser, width, { postMode: 'hold' });
        try {
          await prepare(page);
          await page.locator('[data-dispute-consent]').check();
          await page.evaluate(() => { disputeFixture.context = 'fake-account:other-chat'; });
          await page.locator('[data-dispute-send]').click();
          assert.equal((await posts(page)).length, 0);
          assert.equal(await page.locator('[data-dispute-dialog]').evaluate(dialog => dialog.open), false);
          await prepare(page);
          await page.locator('[data-dispute-consent]').check();
          await page.locator('[data-dispute-send]').click();
          await page.waitForFunction(() => disputeFixture.pending.length === 1);
          await page.evaluate(() => {
            disputeFixture.context = 'other-account:other-chat';
            disputeFixture.pending[0].resolve({ analysis: disputeAnalysisFixture });
          });
          await page.waitForFunction(() => document.querySelector('[data-dispute-preview]').getAttribute('aria-busy') === 'false');
          assert.equal(await page.locator('[data-dispute-result]').textContent(), '');
          assert.equal((await posts(page)).length, 1);
          assert.equal(await page.locator('[data-dispute-consent]').isChecked(), false);
          assert.deepEqual(errors, []);
        } finally { await context.close(); }
      });
      await t.test(`${width}: the actual auth-lock hook immediately clears private state and aborts requests without sending`, async () => {
        for (const stage of ['selection-config-pending', 'preview', 'result', 'analysis-pending']) {
          const { page, context, errors } = await fixture(browser, width, {
            configMode: stage === 'selection-config-pending' ? 'hold' : 'success',
            postMode: stage === 'analysis-pending' ? 'hold' : 'success',
          });
          try {
            if (stage === 'selection-config-pending') {
              await page.evaluate(() => disputeController.open());
              await page.waitForFunction(() => disputeFixture.configPending.length === 1);
            } else {
              await prepare(page);
              if (stage !== 'preview') {
                await page.locator('[data-dispute-consent]').check();
                await page.locator('[data-dispute-send]').click();
                if (stage === 'result') await page.locator('[data-dispute-result] h3').first().waitFor();
                else await page.waitForFunction(() => disputeFixture.pending.length === 1);
              }
            }
            // This must clear synchronously when auth locks, not only after a
            // later Send click or account-context comparison.
            const cleared = await page.evaluate(() => {
              const auth = disputeFixture.showAuth();
              return { auth, open: document.querySelector('[data-dispute-dialog]').open,
                selections: document.querySelector('[data-dispute-selection]').childElementCount,
                editors: document.querySelector('[data-dispute-quotes]').childElementCount,
                question: document.querySelector('[data-dispute-question]').value,
                result: document.querySelector('[data-dispute-result]').textContent,
                consent: document.querySelector('[data-dispute-consent]').checked };
            });
            assert.deepEqual(cleared, { auth: { paused: true, open: true }, open: false,
              selections: 0, editors: 0, question: '', result: '', consent: false }, stage);
            assert.deepEqual(await page.evaluate(() => disputeFixture.authLock),
              { classes: ['is-locked'], opened: 1, bootCompleted: 1 });
            const calls = await page.evaluate(() => disputeFixture.requests);
            if (stage === 'selection-config-pending') {
              assert.equal(calls[0].method, 'GET'); assert.equal(calls[0].aborted, true);
            }
            if (stage === 'analysis-pending') assert.equal((await posts(page))[0].aborted, true);
            assert.equal((await posts(page)).length, stage === 'result' || stage === 'analysis-pending' ? 1 : 0);
            assert.deepEqual(errors, []);
          } finally { await context.close(); }
        }
      });
      await t.test(`${width}: UTF-8 byte limits fail closed before POST without silently truncating an emoji episode`, async () => {
        const oversized = Array.from({ length: 8 }, (_, index) => ({
          id: `fake-oversized-${index}`, kind: 'text', sender_id: 9011,
          sender: 'Мира', sender_username: 'mira_fixture', body: '😀'.repeat(3000),
        }));
        const { page, context, errors } = await fixture(browser, width, { messages: oversized });
        try {
          await open(page);
          for (let index = 0; index < oversized.length; index++) await page.locator('[data-dispute-selection] input').nth(index).check();
          await page.locator('[data-dispute-prepare]').click();
          assert.equal(await page.locator('[data-dispute-quotes] textarea').count(), 8);
          assert.deepEqual(await page.locator('[data-dispute-quotes] textarea').evaluateAll(nodes => nodes.map(node => Array.from(node.value).length)), Array(8).fill(3000));
          assert.equal(await page.locator('[data-dispute-size]').isVisible(), true);
          await page.locator('[data-dispute-consent]').check();
          assert.equal(await page.locator('[data-dispute-send]').isDisabled(), true);
          await page.locator('[data-dispute-send]').evaluate(button => button.dispatchEvent(new MouseEvent('click', { bubbles: true })));
          assert.equal((await posts(page)).length, 0);
          for (let index = 0; index < oversized.length; index++) await page.locator('[data-dispute-quotes] textarea').nth(index).fill('😀'.repeat(100));
          assert.equal(await page.locator('[data-dispute-size]').isVisible(), false);
          assert.equal(await page.locator('[data-dispute-consent]').isChecked(), false);
          await page.locator('[data-dispute-consent]').check();
          assert.equal(await page.locator('[data-dispute-send]').isDisabled(), false);
          await page.locator('[data-dispute-send]').click();
          await page.locator('[data-dispute-result] h3').first().waitFor();
          const calls = await posts(page);
          assert.equal(calls.length, 1);
          assert.ok(Buffer.byteLength(JSON.stringify(calls[0].body), 'utf8') <= 65536);
          assert.deepEqual(calls[0].body.quotes.map(quote => Array.from(quote.text).length), Array(8).fill(100));
          assert.deepEqual(errors, []);
        } finally { await context.close(); }
      });
    }
    for (const [width, scale] of [[320, 1], [320, 2], [1280, 2]]) {
      await t.test(`${width}: ${scale * 100}% text retains chooser/preview/result geometry and 44px controls`, async () => {
        const { page, context, errors } = await fixture(browser, width);
        try {
          await open(page);
          await page.locator('[data-dispute-selection] input').nth(0).check();
          await page.locator('[data-dispute-selection] input').nth(1).check();
          await applyTextScale(page, scale);
          await page.screenshot({ path: resolve(output, `chooser-${width}-text-${scale * 100}.png`) });
          await assertGeometry(page, width);
          await page.locator('[data-dispute-prepare]').click();
          await applyTextScale(page, scale);
          assert.equal((await posts(page)).length, 0);
          assert.equal(await page.locator('[data-dispute-consent]').isChecked(), false);
          await page.screenshot({ path: resolve(output, `preview-${width}-text-${scale * 100}.png`) });
          await assertGeometry(page, width);
          await page.locator('[data-dispute-consent]').check();
          await page.locator('[data-dispute-send]').click();
          await page.locator('[data-dispute-result] h3').first().waitFor();
          await applyTextScale(page, scale);
          await page.screenshot({ path: resolve(output, `result-${width}-text-${scale * 100}.png`) });
          await assertGeometry(page, width);
          assert.equal((await posts(page)).length, 1);
          assert.deepEqual(errors, []);
        } finally { await context.close(); }
      });
    }
  } finally { await browser.close(); }
});
