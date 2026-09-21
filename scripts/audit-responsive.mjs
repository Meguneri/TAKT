import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.TAKT_CDP_PORT || 9223);
const appUrl = process.env.TAKT_AUDIT_URL || 'http://127.0.0.1:6768/';
const outputDir = resolve(process.env.TAKT_AUDIT_OUTPUT || 'output/ui-audit/cdp');
const sizes = [
  [320, 720], [360, 800], [390, 844], [430, 932], [667, 360], [844, 390], [820, 700], [1280, 800], [1920, 1080],
];
mkdirSync(outputDir, { recursive: true });

let socket = null;
let ownedBrowser = null;
let call;
const targets = await fetch(`http://127.0.0.1:${port}/json/list`)
  .then((response) => response.json()).catch(() => []);
const target = targets.find((item) => item.type === 'page');
if (target?.webSocketDebuggerUrl) {
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolveOpen, reject) => {
    socket.addEventListener('open', resolveOpen, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let messageId = 0;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    const payload = JSON.parse(event.data);
    if (!payload.id || !pending.has(payload.id)) return;
    const { resolve: resolveCall, reject } = pending.get(payload.id);
    pending.delete(payload.id);
    if (payload.error) reject(new Error(payload.error.message));
    else resolveCall(payload.result);
  });
  call = (method, params = {}) => new Promise((resolveCall, reject) => {
    const id = ++messageId;
    pending.set(id, { resolve: resolveCall, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
} else {
  const playwright = process.env.TAKT_PLAYWRIGHT_PATH
    ? createRequire(resolve(process.env.TAKT_PLAYWRIGHT_PATH))('playwright')
    : await import('playwright').catch(() => import('playwright-core'));
  const browserCandidates = process.platform === 'win32'
    ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe']
    : process.platform === 'darwin'
      ? ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
      : ['/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  const executablePath = process.env.TAKT_BROWSER || browserCandidates.find(existsSync);
  if (!executablePath) throw new Error('Audit browser is unavailable. Install Edge/Chrome/Chromium or set TAKT_BROWSER to its executable.');
  ownedBrowser = await playwright.chromium.launch({ executablePath, headless: true });
  const context = await ownedBrowser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  const session = await context.newCDPSession(page);
  call = (method, params = {}) => session.send(method, params);
}
const evaluate = async (expression) => {
  const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
  return result.result.value;
};
const waitFor = async (expression, timeout = 8000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await evaluate(expression)) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`Timed out waiting for ${expression}`);
};
const setViewport = (width, height) => call('Emulation.setDeviceMetricsOverride', {
  width, height, deviceScaleFactor: 1, mobile: width <= 520,
  screenWidth: width, screenHeight: height,
});
const capture = async (name, width, height) => {
  const { data } = await call('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
  writeFileSync(resolve(outputDir, `${name}-${width}x${height}.png`), Buffer.from(data, 'base64'));
};
const applyAuditTextScale = (scale) => evaluate(`(() => {
  const auditScale = ${Number(scale)};
  for (const element of document.querySelectorAll('[data-audit-font-size]')) {
    const original = element.dataset.auditFontSize;
    if (original) element.style.fontSize = original;
    else element.style.removeProperty('font-size');
    delete element.dataset.auditFontSize;
  }
  if (auditScale === 1) return;
  const targets = [...document.querySelectorAll('body, body *')];
  const computedSizes = targets.map((element) => Number.parseFloat(getComputedStyle(element).fontSize));
  for (let index = 0; index < targets.length; index++) {
    const element = targets[index], computed = computedSizes[index];
    if (!Number.isFinite(computed) || computed <= 0) continue;
    element.dataset.auditFontSize = element.style.fontSize || '';
    element.style.setProperty('font-size', String(computed * auditScale) + 'px', 'important');
  }
})()`);
const auditLayout = () => evaluate(`(() => {
  const viewport = { width: innerWidth, height: innerHeight };
  const visible = (element, style, rect) => (element.checkVisibility
    ? element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    : style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0)
    && rect.width > 0 && rect.height > 0;
  const label = (element) => {
    const id = element.id ? '#' + element.id : '';
    const classes = [...element.classList].slice(0, 3).map((name) => '.' + name).join('');
    return (element.tagName.toLowerCase() + id + classes).slice(0, 160);
  };
  const accessibleName = (element) => {
    const explicit = element.getAttribute('aria-label')?.trim();
    if (explicit) return explicit;
    const labelledBy = element.getAttribute('aria-labelledby')?.trim();
    if (labelledBy) {
      const copy = labelledBy.split(/\s+/).map((id) => document.getElementById(id)?.textContent?.trim() || '').filter(Boolean).join(' ');
      if (copy) return copy;
    }
    const labels = [...(element.labels || [])].map((item) => item.textContent?.trim() || '').filter(Boolean).join(' ');
    if (labels) return labels;
    const alternative = element.getAttribute('alt')?.trim() || element.getAttribute('title')?.trim();
    if (alternative) return alternative;
    const copy = element.textContent?.trim();
    if (copy) return copy;
    if (element.matches('input[type="button"], input[type="submit"], input[type="reset"]')) return element.value?.trim() || '';
    return '';
  };
  const overflow = [];
  const smallTargets = [];
  const clippedText = [];
  const unlabelledControls = [];
  const positiveTabIndex = [];
  const openDialogs = [...document.querySelectorAll('dialog[open]')];
  const auditRoot = openDialogs.at(-1) || document.body;
  for (const element of auditRoot.querySelectorAll('*')) {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    if (!visible(element, style, rect)) continue;
    if (!element.matches('.cosmos-panorama') && !element.closest('.cosmos-scene') && (rect.left < -1 || rect.right > innerWidth + 1))
      overflow.push({ element: label(element), left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width) });
    if (element.childElementCount === 0 && element.textContent.trim() && element.scrollWidth > element.clientWidth + 1
        && style.textOverflow !== 'ellipsis')
      clippedText.push({ element: label(element), text: element.textContent.trim().slice(0, 80), clientWidth: element.clientWidth, scrollWidth: element.scrollWidth });
    if (innerWidth <= 520 && element.matches('button, a, input, select, textarea, [role="button"]') && !element.closest('[hidden]')) {
      const labelledControl = element.matches('input[type="checkbox"], input[type="radio"]') ? element.closest('label') : null;
      const targetRect = labelledControl?.getBoundingClientRect() || rect;
      if (targetRect.width < 40 || targetRect.height < 40)
        smallTargets.push({ element: label(element), width: Math.round(targetRect.width), height: Math.round(targetRect.height) });
    }
    if (element.matches('button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="link"]')) {
      if (!accessibleName(element)) unlabelledControls.push({ element: label(element) });
      if (element.tabIndex > 0) positiveTabIndex.push({ element: label(element), tabIndex: element.tabIndex });
    }
  }
  const metrics = Object.fromEntries(['.view-card-menu-button', '.settings-shell .message-color-options button', '.settings-shell .mobile-theme-options button', '.date-divider'].map((selector) => {
    const element = document.querySelector(selector);
    if (!element) return [selector, null];
    const rect = element.getBoundingClientRect();
    return [selector, { width: Math.round(rect.width), height: Math.round(rect.height), display: getComputedStyle(element).display }];
  }));
  const stableGeometry = Object.fromEntries([
    '.view-card', '.view-card .avatar', '.view-card .status', '.chat-header', '.chat-header .avatar', '.composer', '.rail-button',
  ].map((selector) => {
    const element = [...document.querySelectorAll(selector)].find((candidate) => {
      const rect = candidate.getBoundingClientRect();
      return visible(candidate, getComputedStyle(candidate), rect);
    });
    if (!element) return [selector, null];
    const rect = element.getBoundingClientRect();
    return [selector, Object.fromEntries(['x', 'y', 'width', 'height'].map((key) => [key, Math.round(rect[key] * 100) / 100]))];
  }));
  return { viewport, documentWidth: document.documentElement.scrollWidth, overflow: overflow.slice(0, 40), smallTargets: smallTargets.slice(0, 40), clippedText: clippedText.slice(0, 80), unlabelledControls: unlabelledControls.slice(0, 40), positiveTabIndex: positiveTabIndex.slice(0, 40), metrics, stableGeometry };
})()`);
const auditChatCardMenu = async () => {
  const opened = await evaluate(`(() => {
    const trigger = [...document.querySelectorAll('.view-card-menu-button')]
      .find((button) => !button.hidden && button.closest('.view-card:not(.is-saved)'));
    if (!trigger) return false;
    trigger.click();
    return true;
  })()`);
  if (!opened) throw new Error('Responsive audit has no chat card menu trigger.');
  await waitFor(`document.querySelector('[data-chat-card-menu]')?.hidden === false`);
  const geometry = await evaluate(`(() => {
    const menu = document.querySelector('[data-chat-card-menu]');
    const rect = menu.getBoundingClientRect();
    const buttons = [...menu.querySelectorAll('button:not([hidden])')];
    return {
      width: rect.width, left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
      viewportWidth: innerWidth, viewportHeight: innerHeight,
      clippedLabels: buttons.filter((button) => button.scrollWidth > button.clientWidth + 1).map((button) => button.textContent.trim()),
    };
  })()`);
  return geometry;
};
const showTypingIndicatorForAudit = () => evaluate(`(() => {
  const indicator = document.querySelector('[data-chat-typing]');
  const label = document.querySelector('[data-chat-typing-label]');
  const stage = document.querySelector('.message-stage');
  const area = stage?.querySelector('.message-area');
  if (!indicator || !label || !stage || !area) throw new Error('Chat typing indicator is missing.');
  indicator.hidden = true;
  area.scrollTop = area.scrollHeight;
  const lastMessage = [...area.querySelectorAll('.message-row:not(.is-window-retained)')].at(-1);
  if (!lastMessage) throw new Error('Responsive audit has no conversation message.');
  const idleBottomPadding = Number.parseFloat(getComputedStyle(area).paddingBottom);
  const idleLastMessageGap = area.getBoundingClientRect().bottom - lastMessage.getBoundingClientRect().bottom;
  label.textContent = 'Мегунери печатает';
  indicator.hidden = false;
  area.scrollTop = area.scrollHeight;
  const typingBottomPadding = Number.parseFloat(getComputedStyle(area).paddingBottom);
  const typingLastMessageGap = area.getBoundingClientRect().bottom - lastMessage.getBoundingClientRect().bottom;
  const rect = indicator.getBoundingClientRect();
  const bounds = stage.getBoundingClientRect();
  return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
    width: rect.width, height: rect.height, stageLeft: bounds.left, stageRight: bounds.right,
    stageTop: bounds.top, stageBottom: bounds.bottom, viewportWidth: innerWidth,
    idleBottomPadding, typingBottomPadding, idleLastMessageGap, typingLastMessageGap };
})()`);
const auditShortDialogOpening = (selector) => evaluate(`(async () => {
  const dialog = document.querySelector(${JSON.stringify(selector)});
  if (!dialog) throw new Error('Missing dialog: ' + ${JSON.stringify(selector)});
  [...document.querySelectorAll('dialog[open]')].reverse().forEach((item) => item.close());
  const shell = dialog.querySelector('.dialog-shell');
  const status = dialog.querySelector('[role="status"]');
  const progress = dialog.querySelector('progress');
  const originalStatus = status?.textContent || '';
  const originalProgressHidden = progress?.hidden;
  if (status) status.textContent = 'Проверяем новую версию…';
  if (progress) progress.hidden = true;
  dialog.showModal();
  const samples = [];
  for (let frame = 0; frame < 36; frame += 1) {
    if (frame === 4 && status) status.textContent = 'Доступна новая версия приложения. Её можно установить прямо сейчас.';
    if (frame === 8 && progress) progress.hidden = false;
    if (frame === 12 && progress) progress.hidden = true;
    await new Promise((done) => requestAnimationFrame(done));
    const dialogRect = dialog.getBoundingClientRect();
    const shellRect = shell.getBoundingClientRect();
    dialog.scrollTop = 1;
    const dialogScrollTop = dialog.scrollTop;
    dialog.scrollTop = 0;
    samples.push({
      frame,
      dialogOverflow: Math.max(0, dialog.scrollHeight - dialog.clientHeight),
      dialogScrollTop,
      shellOverflow: Math.max(0, shell.scrollHeight - shell.clientHeight),
      dialogTop: Math.round(dialogRect.top * 100) / 100,
      dialogHeight: Math.round(dialogRect.height * 100) / 100,
      shellTop: Math.round(shellRect.top * 100) / 100,
      shellHeight: Math.round(shellRect.height * 100) / 100,
    });
  }
  if (status) status.textContent = Array.from({ length: 96 }, () => 'Подробности обновления').join(' ');
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  shell.scrollTop = 1;
  const longContentShellScrollTop = shell.scrollTop;
  dialog.scrollTop = 1;
  const longContentDialogScrollTop = dialog.scrollTop;
  shell.scrollTop = 0;
  dialog.scrollTop = 0;
  dialog.close();
  if (status) status.textContent = originalStatus;
  if (progress) progress.hidden = originalProgressHidden;
  return {
    maxDialogOverflow: Math.max(...samples.map((sample) => sample.dialogOverflow)),
    maxDialogScrollTop: Math.max(...samples.map((sample) => sample.dialogScrollTop)),
    maxShellOverflow: Math.max(...samples.map((sample) => sample.shellOverflow)),
    longContentShellScrollTop,
    longContentDialogScrollTop,
    samples,
  };
})()`);

await call('Page.enable');
await call('Runtime.enable');
await call('Network.enable');
await call('Network.setCacheDisabled', { cacheDisabled: true });
await call('Network.setBypassServiceWorker', { bypass: true });
await call('Network.clearBrowserCookies');
await call('Storage.clearDataForOrigin', { origin: new URL(appUrl).origin, storageTypes: 'cache_storage,service_workers' });
await setViewport(390, 844);
await call('Page.navigate', { url: appUrl });
await waitFor(`document.readyState === 'complete'`);
await waitFor(`document.querySelector('[data-auth-dialog]')?.open || !document.querySelector('.messenger-app')?.classList.contains('is-booting')`);

const report = { appUrl, generatedAt: new Date().toISOString(), auth: {}, list: {}, chat: {}, settings: {}, dialogs: {}, dialogStability: {}, themes: {}, textScale: {}, menus: {}, typing: {}, macTitlebar: {} };
if (await evaluate(`document.querySelector('[data-auth-dialog]')?.open === true`)) {
  for (const [width, height] of sizes) {
    await setViewport(width, height);
    await new Promise((done) => setTimeout(done, 450));
    report.auth[`${width}x${height}`] = await auditLayout();
    await capture('auth', width, height);
  }
  await setViewport(390, 844);
  await evaluate(`document.querySelector('[data-action="demo-login"]')?.click()`);
  await waitFor(`document.querySelector('[data-auth-dialog]')?.open === false && !document.querySelector('.messenger-app')?.classList.contains('is-booting')`, 12000);
}

for (const [width, height] of sizes) {
  await setViewport(width, height);
  await evaluate(`document.querySelector('[data-action="mobile-back"]')?.click(); document.querySelector('[data-settings-dialog]')?.close()`);
  await new Promise((done) => setTimeout(done, 450));
  report.list[`${width}x${height}`] = await auditLayout();
  await capture('list', width, height);
  report.menus[`list-${width}x${height}`] = await auditChatCardMenu();
  await capture('chat-card-menu', width, height);
  await evaluate(`document.body.click()`);

  await evaluate(`(document.querySelector('.inbox-card, .view-card[data-chat-id]'))?.click()`);
  await waitFor(`document.querySelector('.messenger-app')?.classList.contains('chat-open') || innerWidth > 820`);
  await new Promise((done) => setTimeout(done, 450));
  report.chat[`${width}x${height}`] = await auditLayout();
  await capture('chat', width, height);
  await evaluate(`document.querySelector('.view-card[data-chat-id]:not(.is-saved)')?.click()`);
  await new Promise((done) => setTimeout(done, 250));
  report.typing[`${width}x${height}`] = await showTypingIndicatorForAudit();
  await capture('chat-typing', width, height);
  await evaluate(`document.querySelector('[data-chat-typing]').hidden = true`);

  await evaluate(`document.querySelector('[data-action="settings"]')?.click()`);
  await waitFor(`document.querySelector('[data-settings-dialog]')?.open === true`);
  await new Promise((done) => setTimeout(done, 450));
  report.settings[`${width}x${height}`] = await auditLayout();
  await capture('settings', width, height);
}

const dialogCases = [
  ['new-chat', '[data-action="new-chat"]', '[data-new-chat-dialog]'],
  ['search', '[data-action="search"]', '[data-search-dialog]'],
  ['profile', '[data-action="profile-settings"]', '[data-profile-dialog]'],
  ['sessions', '[data-action="sessions"]', '[data-sessions-dialog]'],
  ['trash', '[data-action="trash"]', '[data-trash-dialog]'],
  ['notifications', '[data-action="notifications"]', '[data-notifications-dialog]'],
  ['youtube', '[data-action="youtube-settings"]', '[data-youtube-settings-dialog]'],
];
for (const [width, height] of [[320, 720], [1280, 800]]) {
  await setViewport(width, height);
  for (const [name, trigger, dialog] of dialogCases) {
    await evaluate(`[...document.querySelectorAll('dialog[open]')].reverse().forEach((item) => item.close()); document.querySelector(${JSON.stringify(trigger)})?.click()`);
    await waitFor(`document.querySelector(${JSON.stringify(dialog)})?.open === true`);
    await new Promise((done) => setTimeout(done, 450));
    report.dialogs[`${name}-${width}x${height}`] = await auditLayout();
    await capture(`dialog-${name}`, width, height);
  }
}

for (const [width, height] of [[320, 720], [390, 844], [667, 360]]) {
  await setViewport(width, height);
  report.dialogStability[`native-update-${width}x${height}`] = await auditShortDialogOpening('[data-native-update-dialog]');
}

for (const [theme, variant] of [['light', ''], ['dark', ''], ['dark', 'graphite'], ['dark', 'cosmos']]) {
  for (const [width, height] of [[390, 844], [1280, 800]]) {
    await setViewport(width, height);
    await evaluate(`[...document.querySelectorAll('dialog[open]')].reverse().forEach((item) => item.close()); document.documentElement.dataset.theme = ${JSON.stringify(theme)}; document.documentElement.dataset.themeVariant = ${JSON.stringify(variant)}`);
    await new Promise((done) => setTimeout(done, 450));
    report.themes[`${variant || theme}-${width}x${height}`] = await auditLayout();
    await capture(`theme-${variant || theme}`, width, height);
  }
}

for (const [width, height] of [[390, 844], [1280, 800]]) {
  await setViewport(width, height);
  await call('Page.navigate', { url: appUrl });
  await waitFor(`document.readyState === 'complete'`);
  await waitFor(`!document.querySelector('.messenger-app')?.classList.contains('is-booting')`, 12000);
  await evaluate(`[...document.querySelectorAll('dialog[open]')].reverse().forEach((item) => item.close()); document.documentElement.dataset.theme = 'dark'; document.documentElement.dataset.themeVariant = ''`);
  await applyAuditTextScale(2);
  await new Promise((done) => setTimeout(done, 450));
  report.textScale[`list-${width}x${height}`] = await auditLayout();
  await capture('text-scale-200-list', width, height);
  report.menus[`text-scale-200-${width}x${height}`] = await auditChatCardMenu();
  await capture('text-scale-200-chat-card-menu', width, height);
  await evaluate(`document.body.click()`);

  await evaluate(`(document.querySelector('.inbox-card, .view-card[data-chat-id]'))?.click()`);
  await waitFor(`document.querySelector('.messenger-app')?.classList.contains('chat-open') || innerWidth > 820`);
  await applyAuditTextScale(2);
  await new Promise((done) => setTimeout(done, 450));
  report.textScale[`chat-${width}x${height}`] = await auditLayout();
  await capture('text-scale-200-chat', width, height);

  await evaluate(`document.querySelector('[data-action="settings"]')?.click()`);
  await waitFor(`document.querySelector('[data-settings-dialog]')?.open === true`);
  await applyAuditTextScale(2);
  await new Promise((done) => setTimeout(done, 450));
  report.textScale[`settings-${width}x${height}`] = await auditLayout();
  await capture('text-scale-200-settings', width, height);
}

// Simulate the packaged macOS webview. Its native Overlay keeps traffic lights
// outside the DOM, so verify the reserved drag region and every grid pane at
// both the minimum window size and normal desktop widths in all four themes.
await call('Page.navigate', { url: appUrl });
await waitFor(`document.readyState === 'complete'`);
await waitFor(`document.querySelector('[data-auth-dialog]')?.open || !document.querySelector('.messenger-app')?.classList.contains('is-booting')`, 12000);
if (await evaluate(`document.querySelector('[data-auth-dialog]')?.open === true`)) {
  await evaluate(`document.querySelector('[data-action="demo-login"]')?.click()`);
  await waitFor(`document.querySelector('[data-auth-dialog]')?.open === false && !document.querySelector('.messenger-app')?.classList.contains('is-booting')`, 12000);
}
for (const [theme, variant] of [['light', ''], ['dark', ''], ['dark', 'graphite'], ['dark', 'cosmos']]) {
  for (const [width, height] of [[860, 600], [1280, 800], [1920, 1080]]) {
    await setViewport(width, height);
    await evaluate(`(() => {
      const root = document.documentElement;
      root.dataset.appShell = 'native';
      root.dataset.nativePlatform = 'macos';
      root.dataset.theme = ${JSON.stringify(theme)};
      root.dataset.themeVariant = ${JSON.stringify(variant)};
      [...document.querySelectorAll('dialog[open]')].reverse().forEach((item) => item.close());
    })()`);
    await new Promise((done) => setTimeout(done, 250));
    report.macTitlebar[`${variant || theme}-${width}x${height}`] = await evaluate(`(() => {
      const rect = (selector) => {
        const element = document.querySelector(selector);
        const bounds = element.getBoundingClientRect();
        return { x: bounds.x, y: bounds.y, right: bounds.right, bottom: bounds.bottom, width: bounds.width, height: bounds.height };
      };
      return {
        viewport: { width: innerWidth, height: innerHeight },
        app: rect('.app-shell'), toolbar: rect('.mac-window-toolbar'),
        rail: rect('.nav-rail'), list: rect('.list-panel'), chat: rect('.chat-panel'),
        toolbarVisible: getComputedStyle(document.querySelector('.mac-window-toolbar')).display !== 'none',
        dragRegion: document.querySelector('.mac-window-toolbar').hasAttribute('data-tauri-drag-region'),
        dragHitTargets: [
          [document.querySelector('.nav-rail').getBoundingClientRect().right - 12, 20],
          [document.querySelector('.list-panel').getBoundingClientRect().x + 12, 20],
          [document.querySelector('.chat-panel').getBoundingClientRect().x + document.querySelector('.chat-panel').getBoundingClientRect().width / 2, 20],
        ].map(([x, y]) => document.elementFromPoint(x, y)?.classList.contains('mac-window-toolbar') === true),
        headerActionsClickable: [...document.querySelectorAll('.list-header-actions button, .chat-header button')]
          .filter((button) => button.getBoundingClientRect().width > 0)
          .every((button) => {
            const bounds = button.getBoundingClientRect();
            return button.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
          }),
        duplicateTitle: Boolean(document.querySelector('.mac-window-title')),
        railBrand: rect('.brand-mark'), listHeader: rect('.list-header'), chatHeader: rect('.chat-header'),
        railNav: rect('.rail-nav'), railBottom: rect('.rail-bottom'),
        railButtons: [...document.querySelectorAll('.rail-nav .rail-button:not(.mobile-settings-button)')].map((button) => {
          const bounds = button.getBoundingClientRect();
          const icon = button.querySelector('.rail-icon .ui-icon').getBoundingClientRect();
          return { x: bounds.x, right: bounds.right, y: bounds.y, bottom: bounds.bottom, height: bounds.height, iconWidth: icon.width };
        }),
        panelTopPadding: ['.nav-rail', '.list-panel', '.chat-panel'].map((selector) => parseFloat(getComputedStyle(document.querySelector(selector)).paddingTop)),
        macRailWidth: parseFloat(getComputedStyle(document.querySelector('.app-shell')).getPropertyValue('--mac-rail-width')),
        creditBehindComposer: (() => {
          if (document.documentElement.dataset.themeVariant !== 'cosmos') return true;
          const credit = document.querySelector('.cosmos-credit');
          const bounds = credit.getBoundingClientRect();
          const composer = document.querySelector('.chat-panel .composer').getBoundingClientRect();
          return getComputedStyle(credit).zIndex === '0'
            && credit.parentElement.classList.contains('message-stage')
            && composer.top - bounds.bottom >= 6 && composer.top - bounds.bottom <= 16
            && !credit.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
        })(),
      };
    })()`);
    await capture(`mac-titlebar-${variant || theme}`, width, height);
  }
}

report.findings = [];
for (const [name, layout] of Object.entries(report.macTitlebar)) {
  const { viewport, app, toolbar, rail, list, chat } = layout;
  const panes = [rail, list, chat];
  if (!layout.toolbarVisible || !layout.dragRegion || layout.duplicateTitle
      || app.x !== 0 || app.y !== 0 || Math.abs(app.right - viewport.width) > 1
      || Math.abs(app.bottom - viewport.height) > 1 || toolbar.y !== 0
      || toolbar.height !== 32 || Math.abs(toolbar.right - viewport.width) > 1
      || layout.dragHitTargets.some((hit) => !hit) || !layout.headerActionsClickable
      || rail.width < 88 || Math.abs(rail.width - layout.macRailWidth) > 1
      || panes.some((pane) => Math.abs(pane.y) > 1 || pane.bottom > viewport.height + 1)
      || layout.railBrand.y < toolbar.bottom
      || layout.railBrand.right > rail.right || layout.railNav.right > rail.right
      || layout.railBottom.right > rail.right || layout.railNav.bottom >= layout.railBottom.y
      || layout.railButtons.length !== 3
      || layout.railButtons.some((button) => button.height < 60 || button.iconWidth < 25
        || button.x < layout.railNav.x || button.right > layout.railNav.right)
      || Math.abs(layout.listHeader.y) > 1 || Math.abs(layout.chatHeader.y) > 1
      || layout.panelTopPadding[0] < 41 || layout.panelTopPadding.slice(1).some((padding) => padding !== 0)
      || !layout.creditBehindComposer) {
    report.findings.push({ section: 'macTitlebar', name, kind: 'overlayGeometry', items: [layout] });
  }
}
for (const [name, indicator] of Object.entries(report.typing)) {
  const fixedLane = Math.abs(indicator.idleBottomPadding - indicator.typingBottomPadding) <= 0.5
    && Math.abs(indicator.idleLastMessageGap - indicator.typingLastMessageGap) <= 0.5;
  if (indicator.width < 38 || indicator.width > 48 || indicator.height < 22 || indicator.height > 30
      || indicator.left < indicator.stageLeft - 1
      || indicator.right > Math.min(indicator.stageRight, indicator.viewportWidth) + 1
      || indicator.top < indicator.stageTop - 1 || indicator.bottom > indicator.stageBottom + 1
      || indicator.idleBottomPadding < 30 || indicator.idleBottomPadding > 38
      || indicator.idleLastMessageGap < 30 || indicator.idleLastMessageGap > 46
      || !fixedLane) {
    report.findings.push({ section: 'typing', name, kind: 'typingIndicatorGeometry', items: [indicator] });
  }
}
for (const [name, menu] of Object.entries(report.menus)) {
  if (menu.width > 265 || menu.left < 7 || menu.top < 7
      || menu.right > menu.viewportWidth - 7 || menu.bottom > menu.viewportHeight - 7
      || menu.clippedLabels.length) {
    report.findings.push({ section: 'menus', name, kind: 'chatCardMenuGeometry', items: [menu] });
  }
}
for (const section of ['auth', 'list', 'chat', 'settings', 'dialogs', 'themes', 'textScale']) {
  for (const [name, result] of Object.entries(report[section])) {
    for (const kind of ['overflow', 'smallTargets', 'clippedText', 'unlabelledControls', 'positiveTabIndex']) {
      if (result[kind]?.length) report.findings.push({ section, name, kind, items: result[kind] });
    }
  }
}
for (const [name, result] of Object.entries(report.dialogStability)) {
  if (result.maxDialogScrollTop > 0) {
    report.findings.push({ section: 'dialogStability', name, kind: 'transientDialogScroll', items: result.samples.filter((sample) => sample.dialogScrollTop > 0) });
  }
  if (result.maxShellOverflow > 1) {
    report.findings.push({ section: 'dialogStability', name, kind: 'unexpectedShortDialogScroll', items: result.samples.filter((sample) => sample.shellOverflow > 1) });
  }
  if (result.longContentShellScrollTop <= 0 || result.longContentDialogScrollTop > 0) {
    report.findings.push({ section: 'dialogStability', name, kind: 'longDialogScrollOwnership', items: [{ shellScrollTop: result.longContentShellScrollTop, dialogScrollTop: result.longContentDialogScrollTop }] });
  }
}
for (const viewport of ['390x844', '1280x800']) {
  const baseline = report.themes[`light-${viewport}`]?.stableGeometry || {};
  for (const theme of ['dark', 'graphite', 'cosmos']) {
    const candidate = report.themes[`${theme}-${viewport}`]?.stableGeometry || {};
    const changed = [];
    for (const selector of new Set([...Object.keys(baseline), ...Object.keys(candidate)])) {
      const before = baseline[selector], after = candidate[selector];
      if (!before || !after) {
        if (before !== after) changed.push({ selector, before, after });
        continue;
      }
      const delta = Math.max(...['x', 'y', 'width', 'height'].map((key) => Math.abs(before[key] - after[key])));
      if (delta > 0.5) changed.push({ selector, before, after, delta });
    }
    if (changed.length) report.findings.push({ section: 'themes', name: `${theme}-${viewport}`, kind: 'themeGeometry', items: changed });
  }
}
writeFileSync(resolve(outputDir, 'report.json'), JSON.stringify(report, null, 2));
socket?.close();
await ownedBrowser?.close();
console.log(resolve(outputDir, 'report.json'));
if (report.findings.length) throw new Error(`Responsive audit found ${report.findings.length} layout violations`);
