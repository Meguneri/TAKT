(() => {
'use strict';

window.TaktAppUpdateUI = ({
  app, profilePopover, clientRelease, packagedDesktop, packagedMac, packagedAndroid, getCurrentUser,
  prepareRestart, dismissMobileKeyboard, openAppDialog, requestJson, waitForClientOperation, tr, showToast,
}) => {
  const updateBanners = app.querySelectorAll('[data-update-banner]');
  const nativeUpdateSettings = app.querySelector('[data-native-update-settings]');
  const nativeUpdateVersion = app.querySelector('[data-native-update-version]');
  const nativeUpdateDialog = app.querySelector('[data-native-update-dialog]');
  const nativeUpdateStatus = app.querySelector('[data-native-update-status]');
  const nativeUpdateProgress = app.querySelector('[data-native-update-progress]');
  const nativeUpdateApply = app.querySelector('[data-native-update-apply]');
  let versionTimer = 0;
  let versionCheckBusy = false;
  let webUpdateAvailable = false;

  const nativeUpdateBridge = () => window.TaktAppUpdates;
  const packagedVersion = packagedDesktop ? String(document.documentElement.dataset.shellVersion || '') : '';
  let desktopUpdateState = { status: 'idle', installed_version: packagedVersion, version: '' };
  const nativeUpdateState = () => {
    try { return JSON.parse(nativeUpdateBridge()?.getState() || 'null'); } catch { return null; }
  };
  const nativeUpdatePresentation = (state) => {
    const installed = state.installed_version || '';
    const version = state.version || '';
    const busy = ['checking', 'downloading', 'verifying', 'installing'].includes(state.status);
    let label = tr('Проверить обновления', 'Check for updates');
    let message = tr(`Установлена версия ${installed}.`, `Version ${installed} is installed.`);
    let action = 'check';
    if (state.status === 'current') message = tr(`У вас актуальная версия ${installed}.`, `You have the latest version, ${installed}.`);
    if (state.status === 'checking') message = tr('Проверяем обновления…', 'Checking for updates…');
    if (state.status === 'available') {
      message = tr(`Доступна версия ${version}. Можно обновить приложение, сохранив данные.`, `Version ${version} is available. Your data will be kept.`);
      label = tr('Обновить приложение', 'Update app'); action = 'download';
    }
    if (state.status === 'downloading') message = tr(`Загружаем обновление: ${Math.max(0, Math.min(100, Number(state.progress) || 0))}%`, `Downloading update: ${Math.max(0, Math.min(100, Number(state.progress) || 0))}%`);
    if (state.status === 'verifying') message = tr('Проверяем загруженное обновление…', 'Verifying the downloaded update…');
    if (state.status === 'ready') { message = tr(`Версия ${version} готова к установке.`, `Version ${version} is ready to install.`); label = tr('Установить обновление', 'Install update'); action = 'install'; }
    if (state.status === 'ready' && packagedDesktop) {
      label = tr('Установить обновление', 'Install update');
      message = state.error === 'installer'
        ? tr('Перезапуск не удался. Обновление сохранено, попробуйте ещё раз.', 'Restart failed. The update is saved. Try again.')
        : tr(`Версия ${version} готова. Такт перезапустится автоматически.`, `Version ${version} is ready. Takt will restart automatically.`);
    }
    if (state.status === 'ready' && ['cancelled', 'interrupted'].includes(state.error)) {
      message = tr('Установка не завершилась. Обновление сохранено — повторная загрузка не нужна.', 'Installation did not finish. The update is saved; no new download is needed.');
      label = tr('Повторить установку', 'Retry installation');
    }
    if (state.status === 'permission') { message = tr('Разрешите «Такту» устанавливать обновления в настройках Android, затем вернитесь в приложение.', 'Allow Takt to install updates in Android settings, then return to the app.'); label = tr('Разрешить установку', 'Allow installation'); action = 'install'; }
    if (state.status === 'installing') message = tr('Устанавливаем обновление. Приложение может перезапуститься или попросить подтверждение.', 'Installing the update. The app may restart or ask for confirmation.');
    if (busy) label = state.status === 'installing' ? tr('Установка…','Installing…')
      : state.status === 'downloading' ? tr('Загрузка…','Downloading…') : tr('Проверка…','Checking…');
    if (state.status === 'error') {
      const messages = {
        auth: tr('Войдите в аккаунт, чтобы скачать обновление.', 'Sign in to download the update.'),
        storage: tr('Недостаточно свободного места. Освободите место и повторите попытку.', 'Not enough free space. Free up storage and try again.'),
        invalid: tr('Не удалось проверить обновление. Попробуйте скачать его ещё раз.', 'The update could not be verified. Try downloading it again.'),
        installer: tr('Не удалось открыть установку. Попробуйте ещё раз.', 'Could not open the installer. Try again.'),
        blocked: tr('Android не разрешил установку обновления. Проверьте разрешение на установку для «Такта».', 'Android blocked the update. Check Takt’s installation permission.'),
        incompatible: tr('Android сообщил, что обновление несовместимо с этим устройством.', 'Android reported that the update is incompatible with this device.'),
      };
      message = messages[state.error] || tr('Не удалось загрузить обновление. Проверьте соединение и повторите попытку.', 'Could not load the update. Check your connection and try again.');
      label = tr('Повторить', 'Retry');
      if (version && (['installer', 'blocked'].includes(state.error)
        || (state.apk_ready === true && ['storage', 'network'].includes(state.error)))) action = 'install';
      else if (version && ['storage', 'invalid', 'network'].includes(state.error)) action = 'download';
    }
    return { message, label, action, busy, offered: Boolean(version) && !['idle', 'current'].includes(state.status) };
  };
  const renderUpdateStrip = (button, state, view) => {
    const downloading = state?.status === 'downloading';
    const progress = downloading ? nativeUpdateProgress.value : 0;
    let label = tr('Обновить Такт', 'Update Takt');
    if (downloading) label = tr('Загрузка обновления', 'Downloading update');
    if (state?.status === 'verifying' || state?.status === 'checking') label = tr('Проверяем…', 'Verifying…');
    if (state?.status === 'installing') label = tr('Установка…', 'Installing…');
    if (state?.status === 'ready' || state?.status === 'permission') label = view.label;
    if (state?.status === 'error') label = tr('Ошибка обновления', 'Update failed');
    if (state?.status === 'idle') label = tr('Проверить обновление', 'Check for update');
    if (state?.status === 'error' && !state.version) label = tr('Повторить проверку', 'Retry check');
    const detail = downloading ? `${progress}%` : state?.version || '';
    button.querySelector('.update-strip-label').textContent = label;
    button.querySelector('.update-strip-detail').textContent = detail;
    button.toggleAttribute('data-downloading', downloading);
    button.style.setProperty('--update-progress', String(progress / 100));
    button.title = [label, detail].filter(Boolean).join(' ');
    button.setAttribute('aria-label', button.title);
  };
  // A new Android process can lose the candidate before it can reach the
  // server again. Remember only the installed build that had a pending update.
  // This hint may offer a check, never a download or installation.
  const pendingKey = 'takt.android.pendingUpdateFor';
  let pendingFor;
  const pendingAndroidCheck = (state, offered) => {
    if (!state.installed_version) return false;
    if (pendingFor === undefined) {
      try { pendingFor = window.localStorage.getItem(pendingKey); } catch { pendingFor = null; }
    }
    const installed = state.installed_version;
    const next = state.status !== 'current' && (offered || pendingFor === installed) ? installed : null;
    if (next !== pendingFor) {
      pendingFor = next;
      try {
        if (next) window.localStorage.setItem(pendingKey, next);
        else window.localStorage.removeItem(pendingKey);
      } catch { /* Keep the hint for this WebView only. */ }
    }
    return Boolean(next) && !offered && ['idle', 'checking', 'error'].includes(state.status);
  };
  const syncNativeUpdateUI = () => {
    const state = nativeUpdateState();
    nativeUpdateSettings.hidden = !state && !packagedDesktop;
    if (!state) {
      if (webUpdateAvailable) {
        for (const banner of updateBanners) {
          if (banner.parentElement.hasAttribute('data-mobile-update-slot')) renderUpdateStrip(banner.querySelector('button'));
        }
      }
      if (packagedDesktop) nativeUpdateVersion.textContent = `${tr('Версия', 'Version')} ${packagedVersion}`;
      return;
    }
    const view = nativeUpdatePresentation(state);
    const retryCheck = !packagedDesktop && packagedAndroid && pendingAndroidCheck(state, view.offered);
    nativeUpdateVersion.textContent = `${tr('Версия', 'Version')} ${state.installed_version || state.version || ''}`.trim();
    nativeUpdateStatus.textContent = view.message;
    nativeUpdateApply.textContent = view.label;
    nativeUpdateApply.disabled = view.busy;
    nativeUpdateApply.dataset.updateAction = view.action;
    nativeUpdateProgress.hidden = !['downloading', 'verifying'].includes(state.status);
    if (state.status === 'downloading') nativeUpdateProgress.value = Math.max(0, Math.min(100, Number(state.progress) || 0));
    else nativeUpdateProgress.removeAttribute('value');
    const ready = state.status === 'ready';
    for (const banner of updateBanners) {
      const mobile = banner.parentElement?.hasAttribute('data-mobile-update-slot');
      const offered = view.offered || (mobile && retryCheck);
      banner.hidden = !webUpdateAvailable && (!offered || (view.busy && !mobile));
      const button = banner.querySelector('button');
      const direct = ready || (mobile && state.status === 'available');
      button.dataset.action = direct ? 'apply-native-update' : offered ? 'native-update' : 'reload-app';
      if (mobile && !banner.hidden) {
        renderUpdateStrip(button, state, view);
        continue;
      }
      button.setAttribute('aria-label', ready ? view.label : view.offered ? tr('Доступно обновление приложения', 'App update available') : tr('Доступно обновление — обновить страницу', 'Update available — refresh page'));
      button.title = ready ? view.label : tr('Доступно обновление', 'Update available');
    }
  };
  let androidActive = true;
  let androidTimer = 0;
  let androidUser;
  let lastAndroidCheck = -Infinity;
  const scheduleAndroidCheck = (delay) => {
    window.clearTimeout(androidTimer);
    androidTimer = window.setTimeout(() => {
      androidTimer = 0;
      checkNativeAppUpdate(false, 'timer');
    }, delay);
  };
  const checkNativeAppUpdate = (force = false, trigger = 'state') => {
    const user = getCurrentUser();
    if (!user || (document.hidden && !packagedDesktop)) return;
    if (!packagedAndroid) {
      try { nativeUpdateBridge()?.checkForUpdate(force); } catch { /* retry on foreground */ }
      return;
    }
    if (!androidActive) return;
    // Frequent /api/state syncs must neither start extra checks nor reset the timer.
    const sameUser = androidUser === user.id;
    if (!force && trigger === 'state' && androidTimer && sameUser) return;
    androidUser = user.id;
    const state = nativeUpdateState();
    if (!state) return scheduleAndroidCheck(5000);
    const transient = state.status === 'error' && ['network', 'auth'].includes(state.error);
    if (!force && (state.apk_ready || (!transient && !['idle', 'current'].includes(state.status)))) {
      // WebView may have missed progress or completion events while suspended.
      syncNativeUpdateUI();
      return scheduleAndroidCheck(60000);
    }
    if (!force && sameUser && androidTimer && Date.now() - lastAndroidCheck < 5000
      && !(transient && trigger === 'online')) return;
    scheduleAndroidCheck(60000);
    // checkForUpdate stages the APK only. Keep the native backoff for a
    // failed large transfer, but don't wait five minutes for fresh metadata.
    const failedTransfer = transient && Boolean(state.version);
    try {
      nativeUpdateBridge().checkForUpdate(force || !failedTransfer || trigger === 'online');
      lastAndroidCheck = Date.now();
    } catch { scheduleAndroidCheck(5000); }
  };
  const desktopVersionParts = (value) => String(value || '').split('.').map(Number);
  const newerDesktopVersion = (candidate, installed) => {
    const left = desktopVersionParts(candidate), right = desktopVersionParts(installed);
    if (left.length !== 3 || right.length !== 3 || !left.every(Number.isSafeInteger) || !right.every(Number.isSafeInteger)) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (left[index] !== right[index]) return left[index] > right[index];
    }
    return false;
  };
  const renderDesktopUpdate = () => {
    const state = desktopUpdateState;
    nativeUpdateVersion.textContent = `${tr('Версия', 'Version')} ${state.installed_version}`;
    nativeUpdateProgress.hidden = true;
    nativeUpdateApply.disabled = state.status === 'checking';
    nativeUpdateApply.dataset.updateAction = state.status === 'available' ? 'downloads' : 'desktop-check';
    nativeUpdateApply.textContent = state.status === 'checking' ? tr('Проверяем…', 'Checking…')
      : state.status === 'available' ? tr(`Скачать ${state.version}`, `Download ${state.version}`)
        : state.status === 'manual' ? tr('Скачать переходную версию', 'Download bridge version')
        : state.status === 'error' ? tr('Повторить', 'Retry') : tr('Проверить обновления', 'Check for updates');
    nativeUpdateStatus.textContent = state.status === 'checking' ? tr('Проверяем новую версию…', 'Checking for a new version…')
      : state.status === 'available' ? tr(`Доступна версия ${state.version}.`, `Version ${state.version} is available.`)
        : state.status === 'manual' ? tr('Для этой версии macOS нужен один ручной переход. Дальше обновления будут устанавливаться внутри приложения.', 'This macOS version needs one manual bridge update. Later updates will install in the app.')
        : state.status === 'current' ? tr(`У вас актуальная версия ${state.installed_version}.`, `You have the latest version, ${state.installed_version}.`)
          : state.status === 'error' ? tr('Не удалось проверить обновления. Проверьте соединение.', 'Could not check for updates. Check your connection.')
            : tr(`Установлена версия ${state.installed_version}.`, `Version ${state.installed_version} is installed.`);
  };
  const checkDesktopAppUpdate = async () => {
    if (!packagedDesktop || desktopUpdateState.status === 'checking') return;
    if (packagedMac) {
      desktopUpdateState = { ...desktopUpdateState, status: 'manual' };
      renderDesktopUpdate();
      return;
    }
    desktopUpdateState = { ...desktopUpdateState, status: 'checking' }; renderDesktopUpdate();
    try {
      const payload = await requestJson('/api/app-updates/windows');
      const version = String(payload.update?.version || '');
      desktopUpdateState = { installed_version: packagedVersion, version,
        status: newerDesktopVersion(version, packagedVersion) ? 'available' : 'current' };
    } catch { desktopUpdateState = { ...desktopUpdateState, status: 'error' }; }
    renderDesktopUpdate();
  };
  const openDesktopDownload = async () => {
    const controller = new AbortController();
    const grant = await waitForClientOperation(requestJson('/api/downloads/link', { method: 'POST', body: '{}', signal: controller.signal }), 8000, () => controller.abort());
    if (typeof grant.token !== 'string' || !grant.token) throw new Error('Invalid download grant');
    const url = new URL('https://151.243.181.177/downloads'); url.hash = grant.token;
    await waitForClientOperation(window.__TAURI__?.core?.invoke('open_external_url', { url: url.href }), 8000);
  };
  const openNativeUpdate = () => {
    if (!nativeUpdateState() && !packagedDesktop) return;
    profilePopover.hidden = true;
    dismissMobileKeyboard();
    if (packagedDesktop && !nativeUpdateState()) renderDesktopUpdate(); else syncNativeUpdateUI();
    if (!nativeUpdateDialog.open) openAppDialog(nativeUpdateDialog);
    if (packagedDesktop && !nativeUpdateState()) void checkDesktopAppUpdate();
    else if (['idle', 'current', 'error'].includes(nativeUpdateState()?.status)) checkNativeAppUpdate(true);
  };

  let preparingRestart = false;
  const installPreparedUpdate = async (state) => {
    if (preparingRestart) return;
    preparingRestart = true;
    nativeUpdateApply.disabled = true;
    nativeUpdateApply.textContent = tr('Подготовка…', 'Preparing…');
    try {
      if (prepareRestart && !await prepareRestart()) return;
      const current = nativeUpdateState();
      if (current?.version === state.version && current.status === state.status) nativeUpdateBridge().installUpdate();
    } catch {
      showToast(tr('Не удалось подготовить перезапуск. Повторите попытку.', 'Could not prepare to restart. Try again.'));
    } finally { preparingRestart = false; syncNativeUpdateUI(); }
  };

  const applyNativeUpdate = (target) => {
    const state = nativeUpdateState();
    if (state) {
      const view = nativeUpdatePresentation(state);
      if (!view.busy) {
        if (view.action === 'download') nativeUpdateBridge().downloadUpdate();
        else if (view.action === 'install') void installPreparedUpdate(state);
        else checkNativeAppUpdate(true);
      }
    } else if (packagedDesktop && (target.dataset.updateAction === 'downloads'
      || (target.dataset.updateAction === 'desktop-check' && desktopUpdateState.status === 'manual'))) {
      target.disabled = true;
      void openDesktopDownload()
        .catch(() => showToast(tr('Не удалось открыть страницу скачивания. Проверьте соединение и попробуйте ещё раз.', 'Could not open the download page. Check your connection and retry.')))
        .finally(() => { target.disabled = false; });
    } else if (packagedDesktop) void checkDesktopAppUpdate();
  };

  const checkForUpdate = async () => {
    // Packaged clients ship their own static UI. A server web-release identifier
    // is therefore not an installable app update and must not offer a reload loop.
    if (document.documentElement?.dataset.appShell === 'native') return;
    if (versionCheckBusy) return;
    versionCheckBusy = true;
    window.clearTimeout(versionTimer);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(`/api/version?t=${Date.now()}`, {
        cache: 'no-store', credentials: 'same-origin', signal: controller.signal,
      });
      let data;
      if (response.ok) data = await response.json();
      else if (response.status === 404 || response.status === 405) {
        // An older API can share an origin with a newer web client. Only the
        // explicit public shell identifies that release without a session.
        const shell = await fetch('/?source=offline-shell', {
          method: 'HEAD', cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal,
        });
        const control = shell.headers.get('cache-control') || '';
        const release = shell.headers.get('x-takt-offline-shell');
        if (shell.status !== 200 || shell.redirected || !shell.headers.get('content-type')?.startsWith('text/html')
            || !/\bpublic\b/i.test(control) || /\b(?:private|no-store)\b/i.test(control)
            || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(release || '') || release === 'dev') return;
        data = {release};
      } else return;
      if (typeof data.release === 'string' && data.release && clientRelease !== 'dev'
          && webUpdateAvailable !== (data.release !== clientRelease)) {
        webUpdateAvailable = data.release !== clientRelease;
        updateBanners.forEach((banner) => { banner.hidden = !webUpdateAvailable; });
        syncNativeUpdateUI();
      }
    } catch { /* the next check retries */ }
    finally {
      window.clearTimeout(timeout);
      versionCheckBusy = false;
      versionTimer = window.setTimeout(checkForUpdate, 45000);
    }
  };

  const checkOfflineShell = () => {
    if (clientRelease === 'dev' || document.documentElement?.dataset.appShell === 'native') return;
    try {
      window.navigator?.serviceWorker?.controller?.postMessage({type:'takt-check-offline-shell', release:clientRelease});
    } catch { /* controller was replaced */ }
  };
  const resumeWebUpdateChecks = () => { if (!document.hidden) void checkForUpdate(); };
  const resumeUpdateChecks = (event) => {
    if (event?.type === 'online') checkOfflineShell();
    resumeWebUpdateChecks();
    checkNativeAppUpdate(false, event?.type);
  };

  const bindUpdateEvents = () => {
    checkOfflineShell();
    window.addEventListener('takt-native-update', syncNativeUpdateUI);
    if (packagedAndroid) {
      nativeUpdateDialog.addEventListener('close', syncNativeUpdateUI);
      window.addEventListener('takt-native-app-state', (event) => {
        androidActive = event.detail?.active !== false;
        if (androidActive) checkNativeAppUpdate(false, 'resume');
      });
      checkNativeAppUpdate();
    } else if (nativeUpdateBridge()) window.setInterval(() => checkNativeAppUpdate(), 5 * 60 * 1000);
    document.addEventListener('visibilitychange', resumeUpdateChecks);
    window.addEventListener('focus', resumeUpdateChecks);
    window.addEventListener('pageshow', packagedAndroid ? resumeUpdateChecks : resumeWebUpdateChecks);
    window.addEventListener('online', resumeUpdateChecks);
  };

  const closeNativeUpdate = () => nativeUpdateDialog.close();

  return { nativeUpdateState, checkNativeAppUpdate, syncNativeUpdateUI, openNativeUpdate, closeNativeUpdate,
    applyNativeUpdate, checkForUpdate, bindUpdateEvents };
};
})();
