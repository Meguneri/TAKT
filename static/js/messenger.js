(() => {
  const app = document.querySelector('#messenger-app');
  if (!app) return;

  // Local metadata only: error messages, stacks, URLs and payloads can contain
  // private chat content. Keep diagnostics bounded and never upload them.
  const recordRuntimeFault = (kind) => {
    try {
      const key = 'takt.runtime-faults.v1';
      const previous = JSON.parse(localStorage.getItem(key) || '[]');
      const entries = Array.isArray(previous) ? previous.filter((entry) =>
        entry && ['script-error', 'unhandled-rejection'].includes(entry.kind)
        && Number.isFinite(entry.time)).map(({ kind, time }) => ({ kind, time })) : [];
      entries.push({ kind, time: Date.now() });
      localStorage.setItem(key, JSON.stringify(entries.slice(-32)));
    } catch { /* Diagnostics must never interrupt the messenger. */ }
  };
  window.addEventListener?.('error', () => recordRuntimeFault('script-error'));
  window.addEventListener?.('unhandledrejection', () => recordRuntimeFault('unhandled-rejection'));

  // Only the selected chat survives a reload. Browser-restored scroll offsets
  // must not compete with our initial positioning at its newest message.
  if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';

  const appearancePreferences = window.TaktAppearancePreferences();
  const { themeSequence, messageColorSequence, normalizeMessageColor, initialTheme, initialMessageColor } = appearancePreferences;

  const appIconUrl = document.querySelector('link[rel="apple-touch-icon"]')?.href
    || document.querySelector('link[rel="icon"]')?.href;
  const clientRelease = String(app.dataset.release || 'dev');
  const bootScreen = app.querySelector('[data-boot-screen]');
  let initialBootSettled = false;
  app.classList.add('is-initializing');

  const beginInitialBoot = () => {
    app.classList.add('is-booting');
    app.setAttribute('aria-busy', 'true');
    bootScreen?.setAttribute('aria-hidden', 'false');
  };

  const completeInitialBoot = () => {
    app.classList.remove('is-booting');
    app.removeAttribute('aria-busy');
    bootScreen?.setAttribute('aria-hidden', 'true');
    if (!initialBootSettled) {
      initialBootSettled = true;
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
        app.classList.remove('is-initializing');
      }));
    }
  };

  let currentLocale = (() => {
    try { return localStorage.getItem('takt.locale') === 'en' ? 'en' : 'ru'; }
    catch { return 'ru'; }
  })();
  const { tr, applyStaticLocale } = window.TaktLocalization({ app, getLocale: () => currentLocale });

  const list = app.querySelector('[data-inbox-list]');
  const title = app.querySelector('[data-view-title]');
  const eyebrow = app.querySelector('[data-view-eyebrow]');
  const listHeader = app.querySelector('.list-header');
  const attention = app.querySelector('[data-attention-summary]');
  const filterRow = app.querySelector('[data-filter-row]');
  const caughtUp = app.querySelector('[data-caught-up]');
  const navRail = app.querySelector('.nav-rail');
  const listPanel = app.querySelector('.list-panel');
  const chatPanel = app.querySelector('.chat-panel');
  const messageArea = app.querySelector('.message-area');
  const typingIndicatorLabel = app.querySelector('[data-chat-typing-label]');
  const conversationJumpBottom = app.querySelector('[data-conversation-jump-bottom]');
  const dateScrollIndicator = app.querySelector('[data-date-scroll-indicator]');
  const pinnedMessageBar = app.querySelector('[data-pinned-message]');
  const pinnedListDialog = app.querySelector('[data-pinned-list-dialog]');
  const messageInputSource = app.querySelector('[data-message-input]');
  const messageInput = window.TaktRichEditor?.upgrade(messageInputSource) || messageInputSource;
  const composerSpelling = window.TaktSpelling?.attach(messageInput);
  const composerRow = app.querySelector('.composer-row');
  const composerCharacterCount = app.querySelector('[data-composer-character-count]');
  const composerAttachments = app.querySelector('[data-composer-attachments]');
  const composerAttachmentCount = app.querySelector('[data-composer-attachment-count]');
  const sendButton = app.querySelector('.send-button');
  const replying = app.querySelector('[data-replying]');
  const toast = app.querySelector('[data-toast]');
  const laterDialog = app.querySelector('[data-later-dialog]');
  const attachmentPopover = app.querySelector('[data-attachment-popover]');
  const attachmentDropZone = app.querySelector('[data-attachment-drop-zone]');
  const compressUploadsInput = app.querySelector('[data-compress-uploads]');
  const mediaPicker = app.querySelector('[data-media-picker]');
  const mediaSearch = app.querySelector('[data-media-search]');
  const mediaResults = app.querySelector('[data-media-results]');
  const mediaTabs = [...app.querySelectorAll('[data-media-tab]')];
  const emojiCategories = app.querySelector('[data-emoji-categories]');
  const stickerSources = app.querySelector('[data-sticker-sources]');
  const giphyAttribution = app.querySelector('[data-giphy-attribution]');
  const profilePopover = app.querySelector('[data-profile-popover]');
  const settingsDialog = app.querySelector('[data-settings-dialog]');
  const privacyDialog = app.querySelector('[data-privacy-dialog]');
  const installAppButton = app.querySelector('[data-install-app]');
  const chatCardMenu = app.querySelector('[data-chat-card-menu]');
  const peerProfileDialog = app.querySelector('[data-peer-profile-dialog]');
  const updateBanners = app.querySelectorAll('[data-update-banner]');
  const soundsLabel = app.querySelector('[data-sounds-label]');
  const themeControl = app.querySelector('[data-theme-control]');
  const themePicker = app.querySelector('[data-theme-picker]');
  const themeToggle = app.querySelector('[data-theme-toggle]');
  const themeToggleIcon = app.querySelector('[data-theme-icon]');
  const themeLabels = [...app.querySelectorAll('[data-theme-label]')];
  const themeChoices = [...app.querySelectorAll('[data-theme-choice]')];
  const mobileThemeChoices = [...app.querySelectorAll('[data-mobile-theme-choice]')];
  const messageColorChoices = [...app.querySelectorAll('[data-message-color-choice]')];
  const launcherIconSettings = app.querySelector('[data-launcher-icon-settings]');
  const nativeUpdateSettings = app.querySelector('[data-native-update-settings]');
  const nativeUpdateVersion = app.querySelector('[data-native-update-version]');
  const nativeUpdateDialog = app.querySelector('[data-native-update-dialog]');
  const nativeUpdateStatus = app.querySelector('[data-native-update-status]');
  const nativeUpdateProgress = app.querySelector('[data-native-update-progress]');
  const nativeUpdateApply = app.querySelector('[data-native-update-apply]');
  const launcherIconChoices = [...app.querySelectorAll('[data-launcher-icon-choice]')];
  const profileDialog = app.querySelector('[data-profile-dialog]');
  const profileForm = app.querySelector('[data-profile-form]');
  const profileAvatarInput = app.querySelector('[data-profile-avatar-input]');
  const profileAvatarPreview = app.querySelector('[data-profile-avatar-preview]');
  const profileError = app.querySelector('[data-profile-error]');
  const fileInput = app.querySelector('[data-file-input]');
  const headerAvatar = app.querySelector('.chat-header .avatar');
  const headerName = app.querySelector('.chat-person strong');
  const headerStatus = app.querySelector('.chat-person span');
  const profileTrigger = app.querySelector('.chat-profile-trigger');
  profileTrigger?.addEventListener('pointerdown', () => {
    profileTrigger.dataset.pointerFocus = 'true';
  });
  document.addEventListener('keydown', () => {
    if (profileTrigger) delete profileTrigger.dataset.pointerFocus;
  }, { capture: true });
  const authDialog = app.querySelector('[data-auth-dialog]');
  const authForm = app.querySelector('[data-auth-form]');
  const authError = app.querySelector('[data-auth-error]');
  const newChatDialog = app.querySelector('[data-new-chat-dialog]');
  const newChatForm = app.querySelector('[data-new-chat-form]');
  const peopleInput = app.querySelector('[data-people-input]');
  const demoAuth = app.querySelector('[data-demo-auth]');
  const messageMenu = app.querySelector('[data-message-menu]');
  const headerMenu = app.querySelector('[data-header-menu]');
  const groupDialog = app.querySelector('[data-group-dialog]');
  const memberList = app.querySelector('[data-member-list]');
  const memberAddForm = app.querySelector('[data-member-add-form]');
  const groupModeration = app.querySelector('[data-group-moderation]');
  const reportDialog = app.querySelector('[data-report-dialog]');
  const reportForm = app.querySelector('[data-report-form]');
  const reportError = app.querySelector('[data-report-error]');
  const confirmDialog = app.querySelector('[data-confirm-dialog]');
  const confirmTitle = app.querySelector('[data-confirm-title]');
  const confirmMessage = app.querySelector('[data-confirm-message]');
  const confirmCancel = app.querySelector('[data-confirm-cancel]');
  const confirmAccept = app.querySelector('[data-confirm-accept]');
  const notificationsDialog = app.querySelector('[data-notifications-dialog]');
  const notificationStatus = app.querySelector('[data-notification-status]');
  const notificationStatusTitle = app.querySelector('[data-notification-status-title]');
  const notificationStatusCopy = app.querySelector('[data-notification-status-copy]');
  const notificationToggle = app.querySelector('[data-notification-toggle]');
  const notificationTest = app.querySelector('[data-notification-test]');
  const notificationSettingsForm = app.querySelector('[data-notification-settings-form]');
  const quietEnabled = app.querySelector('[data-quiet-enabled]');
  const quietHours = app.querySelector('[data-quiet-hours]');
  const quietStart = app.querySelector('[data-quiet-start]');
  const quietEnd = app.querySelector('[data-quiet-end]');
  const notificationTimezone = app.querySelector('[data-notification-timezone]');
  const chatNotificationSettings = app.querySelector('[data-chat-notification-settings]');
  const chatNotificationTitle = app.querySelector('[data-chat-notification-title]');
  const chatNotificationMode = app.querySelector('[data-chat-notification-mode]');
  const callDialog = app.querySelector('[data-call-dialog]');
  const remoteVideo = app.querySelector('[data-remote-video]');
  const localVideo = app.querySelector('[data-local-video]');
  const callStatus = app.querySelector('[data-call-status]');
  const callTitle = app.querySelector('[data-call-title]');
  const callAvatar = app.querySelector('[data-call-avatar]');
  const mediaViewer = app.querySelector('[data-media-viewer]');
  const mediaViewerFavorite = app.querySelector('[data-viewer-favorite]');
  const backdropDismissibleDialogs = [...app.querySelectorAll(
    'dialog:not([data-auth-dialog]):not([data-call-dialog]):not([data-media-viewer])',
  )];

  const dialogStack = [];
  const openAppDialog = (dialog) => {
    if (dialog.open) return;
    dialog.showModal();
    const oldIndex = dialogStack.indexOf(dialog);
    if (oldIndex >= 0) dialogStack.splice(oldIndex, 1);
    dialogStack.push(dialog);
    globalThis.requestAnimationFrame?.(() => {
      if (!dialog.open || (document.activeElement !== dialog && dialog.contains(document.activeElement))) return;
      dialog.querySelector('[autofocus], .dialog-header button, input:not([type="hidden"]), select, textarea, button')?.focus({ preventScroll: true });
    });
  };
  const topAppDialog = () => {
    while (dialogStack.length && !dialogStack.at(-1).open) dialogStack.pop();
    return dialogStack.at(-1) || null;
  };
  app.querySelectorAll('dialog').forEach((dialog) => {
    dialog.addEventListener('close', () => {
      if (dialog.open) return;
      const index = dialogStack.indexOf(dialog);
      if (index >= 0) dialogStack.splice(index, 1);
    });
  });

  let appConfirmationResolve = null;
  const settleAppConfirmation = (accepted, closeDialog = true) => {
    const resolve = appConfirmationResolve;
    appConfirmationResolve = null;
    if (closeDialog && confirmDialog.open) confirmDialog.close();
    resolve?.(accepted);
  };
  const requestAppConfirmation = ({ title, message, acceptLabel, cancelLabel, tone = 'primary' }) => new Promise((resolve) => {
    if (appConfirmationResolve) settleAppConfirmation(false, false);
    confirmTitle.textContent = title;
    confirmMessage.textContent = message;
    confirmAccept.textContent = acceptLabel;
    confirmCancel.textContent = cancelLabel;
    confirmAccept.classList.toggle('is-danger', tone === 'danger');
    appConfirmationResolve = resolve;
    openAppDialog(confirmDialog);
  });
  confirmCancel.addEventListener('click', () => settleAppConfirmation(false));
  confirmAccept.addEventListener('click', () => settleAppConfirmation(true));
  confirmDialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    settleAppConfirmation(false);
  });
  confirmDialog.addEventListener('close', () => settleAppConfirmation(false, false));

  let currentView = 'chats';
  let currentInboxFilter = 'all';
  let activeChatId = null;
  let replyTarget = null;
  let pendingInboxId = null;
  let pendingLaterMessageId = null;
  let reportingMessage = null;
  let serverState = null;
  let cachedStartupPending = false;
  let cachedStartupLocalReady = true;
  let cachedStartupRestoreTask = null;
  let startupSessionTask = null;
  let startupViewGeneration = 0;
  let disputeAnalysis = null;
  let csrfToken = '';
  let hostedAuth = false;
  let authMode = 'login';
  let accountSecurityUI = null;
  const composerSizing = window.TaktComposerSizing(messageInput, () => !app.classList.contains('is-locked'));
  let accountSwitchPending = false;
  let toastTimer = 0;
  const messageTextLimit = 12000;
  let composerIsComposing = false;
  let composerCompositionEndedAt = 0;
  const composerPreparationStates = new Map();
  let messagePointerGesture = null;
  let conversationSwipeGesture = null;
  let profilePreviewUrl = '';
  let pendingProfileAvatarFile = null;
  let pendingProfileAvatarCrop = null;
  let chatRequestToken = 0;
  let chatNavigationToken = 0;
  let swipeCloseInteractionDeadline = 0;
  let historyNavigationEpoch = 0;
  const historyPageRequests = new Map();
  const laterHistoryPageRequests = new Map();
  const historyLoadErrors = new Set();
  const laterHistoryLoadErrors = new Set();
  const conversationCache = new Map();
  const conversationCacheLimit = 12;
  const mediaDimensionCacheLimit = 1024;
  const conversationRenderChunkSize = 18;
  const conversationRenderStart = new Map();
  const conversationWindows = new Map();
  const conversationRenderLimit = window.matchMedia('(max-width: 820px), (pointer: coarse) and (max-height: 520px)').matches ? 48 : 72;
  const conversationDirty = new Set();
  let foregroundHistoryRequests = 0;
  const mediaDimensionCache = new Map();
  // A mounted/session-cached preview never changes shape after decoding or a
  // server refresh. Newly discovered dimensions are used after the next reload.
  const mediaPreviewLayoutCache = new Map();
  const revealedSpoilers = new Set();
  const reportedMediaDimensions = new Set();
  let pendingConversationViewport = null;
  let conversationFollowsEnd = true;
  let conversationTouchY = null;
  let conversationTouchX = null;
  let pollBusy = false;
  let pollTimer = 0;
  const realtime = {
    realtimeCursor: 0,
    realtimeAbort: null,
    realtimeRunning: false,
    realtimeConnected: false,
    realtimeRetryMs: 500,
    realtimeEverConnected: false,
    realtimeReconnectPending: false,
    catchupNotification: null,
    catchupNotificationTimer: 0,
    realtimeCatchingUp: false,
  };
  const operationalMetricQueue = [];
  let operationalMetricFlushTimer = 0;
  let operationalMetricFlushing = false;
  let presenceTimer = 0;
  let presenceInactiveTimer = 0;
  let presenceHeartbeatBusy = false;
  let nativeAppForeground = true;
  let lastPresenceActivityAt = Date.now();
  const presenceIdleMs = 60_000;
  let typingTimer = 0;
  const typingReadConfirmed = new Map();
  const typingReadPending = new Map();

  let deferredInstallPrompt = null;
  let backgroundPushEnabled = false;
  let notificationDeviceState = 'loading';
  let notificationDeviceChannel = 'web';
  let notificationPreferences = null;
  let localTypingChatId = null;

  const standaloneDisplay = window.matchMedia('(display-mode: standalone)');
  const isInstalledApp = () => standaloneDisplay.matches || window.navigator.standalone === true;
  const syncInstallAppButton = () => {
    if (installAppButton) installAppButton.hidden = isInstalledApp() || !deferredInstallPrompt;
  };
  const installApp = async () => {
    if (!deferredInstallPrompt) return;
    const prompt = deferredInstallPrompt;
    deferredInstallPrompt = null;
    profilePopover.hidden = true;
    syncInstallAppButton();
    await prompt.prompt();
    const choice = await prompt.userChoice;
    if (choice?.outcome === 'accepted') showToast(tr('Приложение установлено', 'App installed'));
  };
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
    syncInstallAppButton();
  });
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    syncInstallAppButton();
  });
  standaloneDisplay.addEventListener?.('change', syncInstallAppButton);

  const syncLauncherIconSettings = () => {
    const bridge = window.TaktLauncherIcons;
    const supported = Boolean(bridge && typeof bridge.getCurrent === 'function' && typeof bridge.setCurrent === 'function');
    if (launcherIconSettings) launcherIconSettings.hidden = !supported;
    if (!supported) return;
    const current = String(bridge.getCurrent() || 'default');
    for (const choice of launcherIconChoices) {
      const active = choice.dataset.launcherIconChoice === current;
      choice.classList.toggle('is-active', active);
      choice.setAttribute('aria-checked', String(active));
    }
  };

  const setLauncherIcon = (icon) => {
    const bridge = window.TaktLauncherIcons;
    if (!bridge || !launcherIconChoices.some((choice) => choice.dataset.launcherIconChoice === icon)) return;
    launcherIconChoices.forEach((choice) => { choice.disabled = true; });
    try {
      if (!bridge.setCurrent(icon)) throw new Error('launcher icon rejected');
      syncLauncherIconSettings();
      showToast(tr('Иконка изменена', 'App icon changed'));
    } catch {
      showToast(tr('Не удалось изменить иконку', 'Could not change the app icon'));
    } finally {
      launcherIconChoices.forEach((choice) => { choice.disabled = false; });
    }
  };
  const nativeUpdateBridge = () => window.TaktAppUpdates;
  const nativeShellDetected = document.documentElement.dataset.appShell === 'native'
    || Boolean(window.__TAURI__?.core?.invoke || window.__TAURI_INTERNALS__?.invoke);
  const packagedAndroid = nativeShellDetected && /Android/i.test(navigator.userAgent || '');
  const packagedDesktop = nativeShellDetected && !/Android/i.test(navigator.userAgent);
  const packagedMac = packagedDesktop && /Macintosh|Mac OS X/i.test(navigator.userAgent);
  const pinterestEntry = app.querySelector('[data-action="pinterest-open"]');
  if (pinterestEntry) pinterestEntry.hidden = !packagedMac;
  let pinterestUserId = null;
  let pinterestShareUrl = '';
  const pinterestShareDialog = app.querySelector('[data-pinterest-share-dialog]');
  const pinterestShareList = app.querySelector('[data-pinterest-share-list]');
  const pinterestSpace = app.querySelector('[data-pinterest-space]');
  const pinterestSurface = app.querySelector('[data-pinterest-surface]');
  const pinterestStatus = app.querySelector('[data-pinterest-status]');
  const pinterestError = app.querySelector('[data-pinterest-error]');
  let pinterestActive = false;
  let pinterestReady = false;
  let pinterestSurfaceQueue = Promise.resolve();
  let pinterestSurfaceKey = '';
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
    if (state.status === 'ready' && ['cancelled', 'interrupted'].includes(state.error)) {
      message = tr('Установка не завершилась. Обновление сохранено — повторная загрузка не нужна.', 'Installation did not finish. The update is saved; no new download is needed.');
      label = tr('Повторить установку', 'Retry installation');
    }
    if (state.status === 'permission') { message = tr('Разрешите «Такту» устанавливать обновления в настройках Android, затем вернитесь в приложение.', 'Allow Takt to install updates in Android settings, then return to the app.'); label = tr('Разрешить установку', 'Allow installation'); action = 'install'; }
    if (state.status === 'installing') message = tr('Устанавливаем обновление. Приложение может перезапуститься или попросить подтверждение.', 'Installing the update. The app may restart or ask for confirmation.');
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
  const syncNativeUpdateUI = () => {
    const state = nativeUpdateState();
    nativeUpdateSettings.hidden = !state && !packagedDesktop;
    if (!state) {
      if (packagedDesktop) nativeUpdateVersion.textContent = `${tr('Версия', 'Version')} ${packagedVersion}`;
      return;
    }
    const view = nativeUpdatePresentation(state);
    nativeUpdateVersion.textContent = `${tr('Версия', 'Version')} ${state.installed_version || state.version || ''}`.trim();
    nativeUpdateStatus.textContent = view.message;
    nativeUpdateApply.textContent = view.label;
    nativeUpdateApply.disabled = view.busy;
    nativeUpdateApply.dataset.updateAction = view.action;
    nativeUpdateProgress.hidden = !['downloading', 'verifying'].includes(state.status);
    if (state.status === 'downloading') nativeUpdateProgress.value = Math.max(0, Math.min(100, Number(state.progress) || 0));
    else nativeUpdateProgress.removeAttribute('value');
    for (const banner of updateBanners) {
      banner.hidden = !webUpdateAvailable && !view.offered;
      const button = banner.querySelector('button');
      button.dataset.action = view.offered ? 'native-update' : 'reload-app';
      button.setAttribute('aria-label', view.offered ? tr('Доступно обновление приложения', 'App update available') : tr('Доступно обновление — обновить страницу', 'Update available — refresh page'));
      button.title = tr('Доступно обновление', 'Update available');
    }
  };
  const checkNativeAppUpdate = (force = false) => {
    if (!serverState?.current_user || document.hidden) return;
    try { nativeUpdateBridge()?.checkForUpdate(force); } catch { /* retried on the next foreground event */ }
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
  let lastTypingSentAt = 0;
  const remoteTypingByChat = new Map();
  let lastMessageId = 0;
  const pendingSendsByChat = new Map();
  const optimisticMessagesByChat = new Map();
  const failedSendsByChat = new Map();
  const outboxOperationsByChat = new Map();
  const activeUploadRequests = new Map();
  let outboxSessionPaused = false;
  let outboxStorageErrorShown = false;
  const cancelledUploadIds = new Set();
  const outboxMemory = new Map();
  const composerAttachmentDrafts = new Map();
  const composerImagePreparations = new WeakMap();
  const localComposerDrafts = new Map();
  const composerSendLocks = new Set();
  const draftSyncChains = new Map();
  const outboxTabId = crypto.randomUUID();
  const outboxChannel = 'BroadcastChannel' in window ? new BroadcastChannel('takt-outbox-v1') : null;
  let outboxFlushPromise = null;
  let outboxFlushWake = null;
  let outboxRestoreToken = 0;
  let outboxRetryTimer = 0;
  let outboxRetryAt = 0;
  let outboxFlushRequested = false;
  let lastKnownInboxIds = new Set();
  let recordingOwnerEpoch = 0;
  let menuMessage = null;
  let menuChatId = null;
  let groupPayload = null;
  let currentCall = null;
  let soundsEnabled = (() => {
    try { return localStorage.getItem('takt.sounds') !== 'off'; }
    catch { return true; }
  })();
  let compressUploads = (() => {
    try { return localStorage.getItem('takt.compressUploads') !== 'off'; }
    catch { return true; }
  })();
  if (compressUploadsInput) compressUploadsInput.checked = compressUploads;
  let versionTimer = 0;
  let versionCheckBusy = false;
  let webUpdateAvailable = false;
  let latestTabSender = '';
  let rtcPeer = null;
  let callStream = null;
  let signalTimer = 0;
  let lastSignalId = 0;
  let pendingIceCandidates = [];
  const dismissedCallIds = new Set();
  let devicePublicKey = '';
  let renderedChatId = null;
  let loadingEarlierMessages = false;
  let earlierMessagesFrame = 0;
  const messagesById = new Map();
  const pinnedMessageIds = new Set();
  let activePinnedMessages = [];
  const manuallyUnreadChats = new Set();
  const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
  const activeAnimations = new WeakMap();

  const syncNativeSafeArea = () => {
    const bridge = window.TaktNativeInsets;
    if (!bridge || typeof bridge.isReady !== 'function' || !bridge.isReady()) return;
    const root = document.documentElement;
    const values = {
      top: Number(bridge.getTop()), right: Number(bridge.getRight()),
      bottom: Number(bridge.getBottom()), left: Number(bridge.getLeft()),
    };
    if (Object.values(values).some((value) => !Number.isFinite(value) || value < 0)) return;
    for (const [edge, value] of Object.entries(values)) {
      root.style.setProperty(`--takt-native-safe-${edge}`, `${value}px`);
    }
  };

  const mobileLayoutPreference = window.matchMedia('(max-width: 820px), (pointer: coarse) and (max-height: 520px)');
  const { setChatPanelOpen, bindMobileLayout } = window.TaktMobileLayout({
    app, navRail, listPanel, chatPanel, list, mobileLayoutPreference,
    getChatId: () => activeChatId, syncNativeVisibleConversation,
  });
  const nativeAppIsForeground = () => {
    try {
      if (window.TaktNativeAppState?.isForeground) return Boolean(window.TaktNativeAppState.isForeground());
    } catch { /* the web fallback below remains authoritative */ }
    return nativeAppForeground;
  };
  const hasNativeAppStateBridge = () => typeof window.TaktNativeAppState?.isForeground === 'function';
  const presenceSurfaceActive = () => !document.hidden && nativeAppIsForeground()
    && (hasNativeAppStateBridge() || document.hasFocus());
  const presenceRecentlyActive = (now = Date.now()) => now - lastPresenceActivityAt < presenceIdleMs;
  const presenceWindowActive = () => presenceSurfaceActive() && presenceRecentlyActive();
  const conversationCanMarkRead = (chatId = activeChatId) => Boolean(
    !cachedStartupPending && chatId && Number(chatId) === Number(activeChatId) && presenceWindowActive() && conversationFollowsEnd && !pinterestActive
    && !conversationCache.get(Number(chatId))?.focus_message_id
    && !document.querySelector('dialog[open]') && profilePopover.hidden
    && (!mobileLayoutPreference.matches || app.classList.contains('chat-open'))
  );
  const {
    loadCosmosPanorama, loadCosmosCatalog, syncCosmosAnimation, resetCosmosParallax,
    updateCosmosParallax, scheduleCosmosResize, pauseCosmosForInteraction, setCosmosWindowFocused,
  } = window.TaktCosmosBackground({ mediaViewer, motionPreference, mobileLayoutPreference });

  const deviceId = (() => {
    try {
      const saved = localStorage.getItem('takt.device.id');
      if (saved) return saved;
      const created = crypto.randomUUID().replaceAll('-', '');
      localStorage.setItem('takt.device.id', created);
      return created;
    } catch { return crypto.randomUUID().replaceAll('-', ''); }
  })();

  const deviceLabel = (() => {
    const ua = navigator.userAgent;
    const packaged = document.documentElement.dataset.appShell === 'native';
    const browser = packaged ? 'Takt' : /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
    const system = /Windows/.test(ua) ? 'Windows' : /Macintosh/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : 'device';
    // Fetch header values must remain ASCII in every WebView implementation.
    return `${browser} / ${system}`;
  })();

  const staticViews = () => ({
    spaces: { title: tr('Группы', 'Groups'), eyebrow: tr('До 100 участников', 'Up to 100 members') },
    feeds: { title: tr('Ленты', 'Feeds'), eyebrow: tr('Новости и мемы на русском', 'News and memes in Russian') },
    calls: { title: tr('Звонки', 'Calls'), eyebrow: tr('Аудио и видео', 'Audio and video') },
  });

  const listStateSignature = (state, view = currentView) => {
    if (!state) return '';
    const data = view === 'inbox'
      ? state.inbox
      : view === 'calls'
        ? state.calls
        : view === 'spaces'
          ? state.chats.filter((chat) => chat.kind === 'group' && !chat.feed_key)
          : view === 'feeds'
            ? [state.feeds || [], state.chats.filter((chat) => chat.feed_key)]
          : state.chats;
    return JSON.stringify([view, currentInboxFilter, currentLocale, data]);
  };

  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const {
    isAvatarImage, isNativeApiResource, loadImageSource, imageAttachmentType, normalizedImageFile, previewableAttachmentKind,
    attachmentPreviewUrl, attachmentViewUrl, attachmentPlaybackUrl,
  } = window.TaktImageSources;
  const {
    loadFullMediaImage, mediaFullObserver, releaseObservedMedia, attachmentPreviewImage, compactMediaPreview, prepareVideoThumbnail,
    cachedMediaPreview, rememberMediaPreview, clearReadyMediaPreviews, clearVideoThumbnails,
    getMediaPreviewBytes, getMediaPreviewEpoch, outboxPreviewUrl, releaseOutboxPreview, prepareOutboxPreviewFrames,
  } = window.TaktMediaPreviews({
    messageArea, motionPreference, make, iconMarkup: (name) => iconMarkup(name), previewableAttachmentKind,
    loadImageSource, attachmentPreviewUrl, attachmentPlaybackUrl, recordUiMetric: (...args) => recordUiMetric(...args),
    waitForClientOperation: (...args) => waitForClientOperation(...args),
    isCurrentOutboxItem: (item) => Number(activeChatId) === Number(item.chatId)
      && Number(serverState?.current_user?.id) === Number(item.userId),
  });

  const attachmentPreviewLabel = (attachment, count = 1) => {
    if (count > 1) return `${tr('Медиа', 'Media')} · ${count}`;
    if (!attachment) return tr('Вложение', 'Attachment');
    const kind = previewableAttachmentKind(attachment.content_type);
    if (kind === 'image') return tr('Фото', 'Photo');
    if (kind === 'video') return tr('Видео', 'Video');
    if (attachment.kind === 'voice') return tr('Голосовое сообщение', 'Voice message');
    if (String(attachment.content_type || '').startsWith('audio/')) return tr('Аудио', 'Audio');
    return tr('Файл', 'File');
  };
  const compactMessagePreviewText = (message) => {
    let body = String(message?.body || '');
    if (globalThis.TaktTextFormatting) body = globalThis.TaktTextFormatting.plain(globalThis.TaktTextFormatting.parse(body), {hideSpoilers: true, hiddenLabel: tr('Скрытый текст', 'Hidden text')});
    const attachments = message?.attachments || (message?.attachment ? [message.attachment] : []);
    const attachment = message?.attachment || attachments[0] || null;
    const attachmentCount = Number(message?.attachment_count || attachments.length || (attachment ? 1 : 0));
    const generatedAttachmentText = attachment && (
      body === attachment.name || (attachment.name?.length > 240 && body === attachment.name.slice(0, 240))
      || /^Медиа · \d+$/.test(body) || /^Media · \d+$/.test(body)
    );
    if (attachment && (!body || generatedAttachmentText)) return attachmentPreviewLabel(attachment, attachmentCount || 1);
    if (message?.media && (!body || body === 'GIF' || body === 'Стикер')) return body || (message.media.kind === 'sticker' ? tr('Стикер', 'Sticker') : 'GIF');
    if (!body && message?.reply) return `${tr('Ответ', 'Reply')}: ${compactMessagePreviewText({...message.reply, body: message.reply.quote || message.reply.body})}`;
    if (!body && message?.reply_to_id) return tr('Ответ на сообщение', 'Reply to a message');
    return body || (message?.id ? tr('Сообщение', 'Message') : tr('Вложение', 'Attachment'));
  };

  const quoteNeedsExpansion = (text) => String(text || '').length > 100 || /\r|\n/.test(String(text || ''));

  // Only summaries use this plain-text label. Message bodies and full quotes
  // retain the original tokens so the pack renderer can display the artwork.
  const messageSummaryText = (message) => {
    const text = compactMessagePreviewText(message);
    const token = /:hots_[a-z0-9_-]+:/g;
    if (!token.test(text)) return text;
    if (!text.replace(token, '').trim()) return tr('Эмодзи', 'Emoji');
    return text.replace(token, tr('Эмодзи', 'Emoji'));
  };

  const isGeneratedAlbumBody = (message, body) => {
    const attachmentCount = Number(message?.attachments?.length || 0);
    if (attachmentCount < 2) return false;
    const normalized = String(body || '').trim();
    return /^(?:Медиа|Media)(?: · \d+)?$/.test(normalized);
  };
  const chatCardMediaPreview = (chat, emptyText) => {
    const senderPrefix = !(chat.last_message || chat.last_message_id)
      ? ''
      : chat.last_sender_id === serverState.current_user.id ? `${tr('Вы', 'You')}: `
        : chat.kind === 'group' && chat.last_sender ? `${chat.last_sender}: ` : '';
    const rawPreview = chat.last_message || '';
    const previewText = rawPreview || chat.last_attachment || chat.last_media || chat.last_message_id
      ? messageSummaryText({ body: rawPreview, attachment: chat.last_attachment,
        id: chat.last_message_id, reply: chat.last_reply, reply_to_id: chat.last_reply_to_id,
        attachment_count: Number(chat.last_attachment_count || 1), media: chat.last_media }) : '';
    const hasMedia = Boolean(chat.last_attachment || chat.last_media);
    const preview = make('span', `chat-card-preview${hasMedia ? ' has-media-preview' : ''}`);
    const mediaThumb = compactMediaPreview(hasMedia ? { attachment: chat.last_attachment, media: chat.last_media } : null, 'chat-card-media-thumb');
    if (mediaThumb) preview.append(mediaThumb);
    const copy = make('span', 'chat-card-preview-copy');
    const formatting = globalThis.TaktTextFormatting;
    const plainBody = formatting?.plain(formatting.parse(rawPreview), {hideSpoilers: true, hiddenLabel: tr('Скрытый текст', 'Hidden text')});
    if (rawPreview && formatting && previewText === plainBody?.replace(/:hots_[a-z0-9_-]+:/g, tr('Эмодзи', 'Emoji'))) {
      copy.append(document.createTextNode(senderPrefix));
      formatting.render(copy, rawPreview, (node, text) => node.append(document.createTextNode(text.replace(/:hots_[a-z0-9_-]+:/g, tr('Эмодзи', 'Emoji')))),
        {summary: true, hiddenLabel: tr('Скрытый текст', 'Hidden text')});
    } else copy.textContent = previewText ? `${senderPrefix}${previewText}` : emptyText;
    preview.append(copy);
    return preview;
  };
  const { setAvatar, makeAvatar, captureListAvatars, reuseListAvatar, retryVisibleImages } = window.TaktAvatars({
    app, list, make, canReachServer, loadImageSource, isAvatarImage, avatarUserId: window.TaktImageSources.avatarUserId,
    loadYoutubePreview: (media) => loadYoutubePreview(media),
  });

  const iconMarkup = (name) => `<svg class="ui-icon" aria-hidden="true"><use href="#icon-${name}"></use></svg>`;

  const motionValue = (name, fallback) => {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    if (!value) return fallback;
    if (value.endsWith('ms')) return Number.parseFloat(value) || fallback;
    if (value.endsWith('s')) return (Number.parseFloat(value) || 0) * 1000 || fallback;
    return fallback;
  };

  const easingValue = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

  const playMotion = (element, keyframes, options = {}) => {
    if (!element || document.hidden || app.classList.contains('is-initializing') || motionPreference.matches || typeof element.animate !== 'function') return null;
    activeAnimations.get(element)?.cancel();
    const animation = element.animate(keyframes, {
      duration: options.duration ?? motionValue('--motion-short', 160),
      easing: options.easing ?? easingValue('--ease-soft', 'cubic-bezier(.22, .8, .24, 1)'),
      ...options,
    });
    activeAnimations.set(element, animation);
    const clear = () => { if (activeAnimations.get(element) === animation) activeAnimations.delete(element); };
    animation.addEventListener('finish', clear, { once: true });
    animation.addEventListener('cancel', clear, { once: true });
    return animation;
  };

  const animateCollection = (element = list) => {
    if (motionPreference.matches || document.hidden || app.classList.contains('is-initializing')) return;
    // Animate only the visible first few cards, and only at explicit navigation
    // call sites. Background updates and long lists keep their settled geometry.
    const bounds = element.getBoundingClientRect();
    const cards = [];
    for (let index = 0; index < Math.min(element.children.length, 12); index++) {
      const card = element.children[index];
      const rect = card.getBoundingClientRect();
      if (rect.top >= bounds.bottom) break;
      if (rect.bottom > bounds.top && rect.height > 0) cards.push(card);
      if (cards.length === 6) break;
    }
    const timing = { duration: motionValue('--motion-reveal', 240), easing: easingValue('--ease-soft', 'cubic-bezier(.22, .8, .24, 1)') };
    cards.forEach((card, index) => playMotion(card, [
      { opacity: .35, transform: 'translateY(7px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ], { ...timing, delay: index * 22, fill: 'backwards' }));
  };

  const animateConversation = () => {
    // Mobile already moves the entire panel and preserves interactive back swipes.
    if (mobileLayoutPreference.matches) return;
    playMotion(messageArea, [
      { opacity: .55, transform: 'translateY(6px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ], { duration: motionValue('--motion-surface', 300) });
    playMotion(app.querySelector('.chat-profile-trigger'), [
      { opacity: .5, transform: 'translateY(3px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ], { duration: motionValue('--motion-reveal', 240) });
  };

  const animateConversationClose = (_chatId, swipeOffset = 0) => {
    if (!mobileLayoutPreference.matches || motionPreference.matches || document.hidden) return null;
    const panel = chatPanel.getBoundingClientRect();
    if (!panel.width || !panel.height) return null;
    const startX = Math.max(0, Math.min(Number(swipeOffset) || 0, panel.width));
    const endX = panel.width + 16;
    const progress = startX / panel.width;
    const baseDuration = motionValue('--motion-surface', 300);
    const duration = Math.max(110, Math.round(baseDuration * Math.max(.35, 1 - progress)));
    return playMotion(chatPanel, [
      { transform: `translate3d(${startX}px, 0, 0)`, opacity: 1 },
      { transform: `translate3d(${endX}px, 0, 0)`, opacity: 1 },
    ], { duration, easing: easingValue('--ease-panel-exit', 'cubic-bezier(.32, 0, .2, 1)'), fill: 'both' });
  };

  const animateMessage = (row, incoming = false, timing = {}) => playMotion(row, [
    { opacity: 0, transform: `translateY(8px) translateX(${incoming ? '-3px' : '3px'}) scale(.985)` },
    { opacity: 1, transform: 'translateY(0) translateX(0) scale(1)' },
  ], { ...timing, duration: timing.duration ?? motionValue('--motion-reveal', 240) });

  const animateMessages = (rows) => {
    if (!rows.length || motionPreference.matches || document.hidden || app.classList.contains('is-initializing')) return;
    const bounds = messageArea.getBoundingClientRect();
    // A history response can add an entire window of rows. Read all geometry
    // before starting effects, and animate only messages the user can see.
    const visibleRows = rows.filter((row) => {
      const rect = row.getBoundingClientRect();
      return rect.bottom > bounds.top && rect.top < bounds.bottom;
    });
    const timing = { duration: motionValue('--motion-reveal', 240), easing: easingValue('--ease-soft', 'cubic-bezier(.22, .8, .24, 1)') };
    visibleRows.forEach((row) => animateMessage(row, row.classList.contains('incoming'), timing));
  };

  const { readConversationViewport, writeConversationViewport, captureConversationViewport, scheduleConversationViewportCapture,
    syncConversationJumpBottom, scrollConversationToEnd, releaseConversationEnd, stabilizeConversationEnd,
    observeConversationGeometry, restoreStoredConversationViewport, syncConversationScrollIntent, clearConversationViewport } = window.TaktConversationViewport({
    messageArea, conversationJumpBottom, conversationCache, motionPreference,
    getUserId: () => serverState?.current_user?.id,
    getActiveChatId: () => activeChatId, getRenderedChatId: () => renderedChatId,
    followsEnd: () => conversationFollowsEnd, setFollowsEnd: (value) => { conversationFollowsEnd = value; },
    getPendingViewport: () => pendingConversationViewport, setPendingViewport: (value) => { pendingConversationViewport = value; },
    isLoadingEarlier: () => loadingEarlierMessages,
  });

  const showPopover = (popover) => {
    popover.getAnimations().forEach((animation) => animation.cancel());
    delete popover.dataset.closing;
    popover.hidden = false;
  };

  const hidePopover = (popover) => {
    if (!popover || popover.hidden) return;
    if (motionPreference.matches || typeof popover.animate !== 'function') { popover.hidden = true; return; }
    popover.getAnimations().forEach((animation) => animation.cancel());
    popover.dataset.closing = 'true';
    const animation = popover.animate([
      { opacity: 1, transform: 'translateY(0) scale(1)' },
      { opacity: 0, transform: 'translateY(3px) scale(.985)' },
    ], { duration: motionValue('--motion-fast', 140), easing: 'cubic-bezier(.4, 0, 1, 1)' });
    animation.addEventListener('finish', () => {
      if (popover.dataset.closing === 'true') popover.hidden = true;
      delete popover.dataset.closing;
      animation.cancel();
    }, { once: true });
  };

  const togglePopover = (popover) => {
    if (popover.hidden || popover.dataset.closing === 'true') showPopover(popover); else hidePopover(popover);
  };

  const composerDraftAttachments = (chatId = activeChatId) => composerAttachmentDrafts.get(Number(chatId)) || [];

  const { messageTextLength, syncComposerCharacterCount, syncComposerState, focusComposer,
    dismissMobileKeyboard, syncHotsComposerPreview } = window.TaktComposerControls({
    app, composerRow, composerCharacterCount, messageInput, messageArea, sendButton, composerSpelling,
    messageTextLimit, mobileLayoutPreference, tr, make, getChatId: () => activeChatId,
    getState: () => serverState, getReply: () => replyTarget, isReady: () => cachedStartupLocalReady,
    composerDraftAttachments, composerSendLocks, composerKey: (chatId) => composerKey(chatId), localComposerDrafts,
    hasHotsEmoji: (value) => hasHotsEmoji(value), messageBodyElement: (body) => messageBodyElement(body),
  });

  const syncTabNotification = () => {
    const unread = (serverState?.chats || []).reduce((total, chat) => total
      + ((chat.notification_mode || (chat.feed_key ? 'muted' : 'all')) === 'muted' ? 0 : Number(chat.unread_count || 0)), 0);
    const base = 'Такт';
    document.title = unread
      ? `(${unread > 99 ? '99+' : unread}) ${latestTabSender ? `${latestTabSender} · ` : ''}${tr('новое сообщение', 'new message')} — Такт`
      : base;
    if (!unread) latestTabSender = '';
  };

  const waitForClientOperation = (operation, timeoutMs = 12000, cancel = () => {}) => new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      const error = new Error(tr('Загрузка не завершилась вовремя. Нажмите «Повторить».', 'Loading timed out. Please retry.'));
      error.code = 'CLIENT_TIMEOUT';
      reject(error);
      cancel();
    }, timeoutMs);
    Promise.resolve(operation).then(resolve, reject).finally(() => window.clearTimeout(timer));
  });
  const clientDatabases = new Set();
  const openClientDatabase = (name, upgrade) => new Promise((resolve, reject) => {
    let finished = false;
    const request = indexedDB.open(name, 1);
    const timer = window.setTimeout(() => finish(new Error('Local storage did not respond')), 8000);
    const finish = (error, database) => {
      if (finished) { database?.close(); return; }
      finished = true;
      window.clearTimeout(timer);
      if (error) reject(error);
      else {
        clientDatabases.add(database);
        database.addEventListener('versionchange', () => { database.close(); clientDatabases.delete(database); });
        resolve(database);
      }
    };
    request.addEventListener('upgradeneeded', () => {
      if (finished) { request.transaction.abort(); return; }
      upgrade(request.result);
    });
    request.addEventListener('success', () => finish(null, request.result));
    request.addEventListener('error', () => finish(request.error));
    request.addEventListener('blocked', () => finish(new Error('Local storage is busy. Please retry.')));
  });
  let startupDatabasePromise = null;
  const openStartupDatabase = () => {
    startupDatabasePromise ||= openClientDatabase('takt-startup', (db) => db.createObjectStore('accounts'))
      .catch((error) => { startupDatabasePromise = null; throw error; });
    return startupDatabasePromise;
  };
  const startupCache = window.TaktStartupCache?.create({
    storage: { getItem: (key) => localStorage.getItem(key), setItem: (key, value) => localStorage.setItem(key, value), removeItem: (key) => localStorage.removeItem(key) },
    read: async (userId) => waitForClientOperation(indexedRequest((await openStartupDatabase()).transaction('accounts').objectStore('accounts').get(userId))),
    write: async (userId, snapshot) => {
      const database = await openStartupDatabase();
      const transaction = database.transaction('accounts', 'readwrite');
      await waitForClientOperation(new Promise((resolve, reject) => {
        transaction.objectStore('accounts').put(snapshot, userId);
        transaction.addEventListener('complete', resolve, { once: true });
        transaction.addEventListener('abort', () => reject(transaction.error), { once: true });
        transaction.addEventListener('error', () => reject(transaction.error), { once: true });
      }), 12000, () => { try { transaction.abort(); } catch {} });
    },
  });
  const startupJsonRequests = new Set();
  let startupJsonGeneration = 0;
  const cancelStartupJson = () => {
    ++startupJsonGeneration;
    startupJsonRequests.forEach((controller) => controller.abort());
    startupJsonRequests.clear();
  };
  const requestStartupJson = async (url) => {
    const generation = startupJsonGeneration;
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (generation !== startupJsonGeneration) throw new DOMException('Synchronization superseded', 'AbortError');
      const controller = new AbortController();
      startupJsonRequests.add(controller);
      let rejectCancelled;
      const cancelled = new Promise((resolve, reject) => { rejectCancelled = reject; });
      const onAbort = () => rejectCancelled(new DOMException('Synchronization superseded', 'AbortError'));
      controller.signal.addEventListener('abort', onAbort, { once: true });
      try {
        // The native transport allows up to 15 seconds just to establish a
        // connection. Keep enough room for TLS and the JSON body on weak links.
        const result = await waitForClientOperation(Promise.race([
          requestJson(url, { signal: controller.signal, cache: 'no-store' }), cancelled,
        ]), 20000, () => controller.abort());
        if (controller.signal.aborted || generation !== startupJsonGeneration) throw new DOMException('Synchronization superseded', 'AbortError');
        return result;
      } catch (error) {
        lastError = error;
        const retryable = error?.name !== 'AbortError' && error?.code !== 'CLIENT_TIMEOUT' && generation === startupJsonGeneration
          && (!error?.status || [408, 425, 429].includes(error.status) || error.status >= 500);
        // One bounded retry is worthwhile even when the platform's offline
        // flag is stale; the actual request is the source of truth.
        if (attempt || !retryable) throw error;
        await Promise.race([wait(250 + Math.round(Math.random() * 200)), cancelled]);
      } finally {
        controller.signal.removeEventListener('abort', onAbort);
        startupJsonRequests.delete(controller);
      }
    }
    throw lastError;
  };

  const prepareDeviceKey = async () => {
    // Packaged clients keep their cryptographic identity in the native vault.
    // Avoid asking macOS WebKit to unlock its unrelated IndexedDB master key.
    if (document.documentElement.dataset.appShell === 'native') return;
    if (!crypto.subtle || !window.indexedDB) return;
    try {
      const database = await openClientDatabase('takt-security', (db) => db.createObjectStore('keys'));
      let keyPair = await new Promise((resolve, reject) => {
        const request = database.transaction('keys').objectStore('keys').get('device-identity');
        request.addEventListener('success', () => resolve(request.result || null));
        request.addEventListener('error', () => reject(request.error));
      });
      if (!keyPair) {
        keyPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
        await new Promise((resolve, reject) => {
          const transaction = database.transaction('keys', 'readwrite');
          transaction.objectStore('keys').put(keyPair, 'device-identity');
          transaction.addEventListener('complete', resolve);
          transaction.addEventListener('error', () => reject(transaction.error));
        });
      }
      const publicJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
      devicePublicKey = JSON.stringify(publicJwk);
      database.close();
    } catch { devicePublicKey = ''; }
  };

  const hideToast = () => {
    window.clearTimeout(toastTimer);
    activeAnimations.get(toast)?.cancel();
    toast.classList.remove('is-visible');
    toastTimer = window.setTimeout(() => {
      if (!toast.classList.contains('is-visible') && toast.hasAttribute('popover') && toast.matches(':popover-open')) toast.hidePopover?.();
    }, motionPreference.matches ? 0 : motionValue('--motion-ui', 200));
  };
  const scheduleToastDismiss = () => {
    if (!toast.classList.contains('is-visible')) return;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(hideToast, Number(toast.dataset.duration) || 3200);
  };
  const showToast = (text, { tone = 'info' } = {}) => {
    window.clearTimeout(toastTimer);
    toast.querySelector('[data-toast-copy]').textContent = String(text);
    toast.querySelector('[data-toast-icon]').innerHTML = iconMarkup(tone === 'success' ? 'check' : 'bell');
    toast.querySelector('[data-toast-dismiss]').setAttribute('aria-label', tr('Закрыть уведомление', 'Dismiss notification'));
    toast.dataset.tone = tone;
    toast.dataset.duration = String(Math.min(8000, Math.max(3200, String(text).length * 38)));
    const host = topAppDialog() || app;
    if (toast.parentElement !== host) host.append(toast);
    const dialogToast = host !== app;
    toast.classList.toggle('is-dialog-toast', dialogToast);
    if (dialogToast) {
      if (toast.hasAttribute('popover') && toast.matches(':popover-open')) toast.hidePopover?.();
      // Safari/WKWebView can stretch a popover nested in a modal dialog to the
      // dialog's full box. The dialog is already top-layer and owns this card.
      toast.removeAttribute('popover');
    } else {
      toast.setAttribute('popover', 'manual');
    }
    if (!dialogToast && typeof toast.showPopover === 'function') {
      if (!toast.matches(':popover-open')) toast.showPopover();
    }
    toast.classList.add('is-visible');
    playMotion(toast, [{ opacity: 0, transform: 'translateY(-8px) scale(.97)' }, { opacity: 1, transform: 'translateY(0) scale(1)' }], { duration: motionValue('--motion-reveal', 240) });
    scheduleToastDismiss();
  };
  toast.querySelector('[data-toast-dismiss]').addEventListener('click', hideToast);
  toast.addEventListener('pointerenter', () => window.clearTimeout(toastTimer));
  toast.addEventListener('pointerleave', scheduleToastDismiss);
  toast.addEventListener('focusin', () => window.clearTimeout(toastTimer));
  toast.addEventListener('focusout', scheduleToastDismiss);

  const syncSoundControl = () => {
    if (soundsLabel) soundsLabel.textContent = soundsEnabled ? tr('Вкл', 'On') : tr('Выкл', 'Off');
  };

  const { unlockSounds, playSound } = window.TaktChatSounds({
    packagedDesktop, packagedMac, getSoundsEnabled: () => soundsEnabled,
  });

  const clearReply = () => {
    replyTarget = null;
    replying.hidden = true;
    replying.classList.remove('is-expanded');
    const expand = replying.querySelector('[data-action="toggle-reply-preview"]');
    if (expand) { expand.hidden = true; expand.setAttribute('aria-expanded', 'false'); }
    const preview = replying.querySelector('[data-replying-media]');
    if (preview) { preview.replaceChildren(); preview.hidden = true; }
  };

  const showReplyTarget = (message, focus = true) => {
    if (!message?.id) return;
    const chat = serverState?.chats?.find((item) => Number(item.id) === Number(activeChatId));
    if (chat?.read_only || chat?.feed_key) return;
    replyTarget = {
      id: Number(message.id), body: String(message.body || ''), sender: String(message.sender || tr('сообщение', 'message')),
      attachment: message.attachment || message.attachments?.[0] || null,
      attachments: message.attachments || (message.attachment ? [message.attachment] : []),
      media: message.media || null,
      quote: String(message.quote ?? (focus && typeof selectedReplyFragment === 'function' ? selectedReplyFragment(message)?.quote : '') ?? ''),
    };
    replying.querySelector('strong').textContent = `${tr('Ответ', 'Reply')}: ${replyTarget.sender}`;
    const replyPreviewText = replyTarget.quote ? compactMessagePreviewText({body: replyTarget.quote}) : compactMessagePreviewText(replyTarget);
    const copy = replying.querySelector('small'); copy.replaceChildren(); appendHotsText(copy, replyPreviewText);
    replying.classList.remove('is-expanded');
    const expand = replying.querySelector('[data-action="toggle-reply-preview"]');
    if (expand) {
      expand.hidden = !quoteNeedsExpansion(replyPreviewText);
      expand.textContent = tr('Развернуть', 'Expand');
      expand.setAttribute('aria-expanded', 'false');
    }
    const previewSlot = replying.querySelector('[data-replying-media]');
    const preview = compactMediaPreview(replyTarget, 'replying-media-preview');
    if (previewSlot) {
      previewSlot.replaceChildren(...(preview ? [preview] : []));
      previewSlot.hidden = !preview;
    }
    replying.hidden = false;
    syncComposerState();
    if (focus) { messageInput.focus(); scheduleDraftSave(); }
  };

  let connectionState = 'connecting';
  let connectionProbe = null;
  let connectionGeneration = 0;
  let connectionNoticeTimer = 0;
  let connectionDisplayState = null;
  let connectionHadDisruption = false;
  let connectionRetryTimer = 0;
  const connectionBrandSpins = new WeakMap();
  const syncConnectionBrandAnimation = (lost = app.classList.contains('is-connection-lost')) => {
    app.querySelectorAll('.brand-icon, .mobile-list-brand .takt-brand').forEach(element => {
      if (typeof element.animate !== 'function') return;
      const current = connectionBrandSpins.get(element);
      if (document.hidden || motionPreference.matches) { current?.spin?.cancel(); current?.settle?.cancel(); connectionBrandSpins.delete(element); return; }
      const spinning = lost && !document.hidden && !motionPreference.matches;
      if (spinning) {
        if (current?.spin) return;
        const angle = parseFloat(window.getComputedStyle(element).rotate) || 0;
        current?.settle?.cancel();
        const spin = element.animate([{rotate: `${angle}deg`}, {rotate: `${angle + 360}deg`}], {duration: 4200, iterations: Infinity, easing: 'linear'});
        connectionBrandSpins.set(element, {spin, angle});
      } else if (current?.spin) {
        const angle = (current.angle + (Number(current.spin.currentTime) || 0) / 4200 * 360) % 360;
        current.spin.cancel();
        const target = angle > 180 ? 360 : 0;
        if (motionPreference.matches || document.hidden) { connectionBrandSpins.delete(element); return; }
        const settle = element.animate([{rotate: `${angle}deg`}, {rotate: `${target}deg`}], {duration: Math.max(240, Math.min(900, Math.abs(target - angle) * 6)), easing: 'cubic-bezier(.16,.72,.25,1)'});
        connectionBrandSpins.set(element, {settle});
        settle.finished.then(() => { if (connectionBrandSpins.get(element)?.settle === settle) { settle.cancel(); connectionBrandSpins.delete(element); } }).catch(() => {});
      }
    });
  };
  function canReachServer() {
    // Android WebView and desktop network monitors can report offline while
    // the app's actual API transport still reaches the server.
    return navigator.onLine !== false || connectionState === 'connected';
  }
  const renderConnectionState = (state, { refresh = false } = {}) => {
    connectionState = state;
    app.classList.toggle('is-offline', state === 'offline');
    app.classList.toggle('is-connection-lost', state === 'offline' || state === 'unavailable' || (state === 'connecting' && connectionHadDisruption));
    syncConnectionBrandAnimation(state === 'offline' || state === 'unavailable' || (state === 'connecting' && connectionHadDisruption));
    // Routine probes must not replay an announcement or restart its timers.
    if (connectionDisplayState === state && !refresh) return;
    connectionDisplayState = state;
    window.clearTimeout(connectionNoticeTimer);
    const notices = [...app.querySelectorAll('[data-connection-notice]')];
    const alreadyVisible = notices.some((notice) => !notice.hidden);
    const recovered = state === 'connected' && (connectionHadDisruption || (refresh && alreadyVisible));
    if (state === 'offline' || state === 'unavailable') connectionHadDisruption = true;
    if (state === 'connected') connectionHadDisruption = false;
    const labels = {
      offline: tr('Нет интернета', 'You’re offline'),
      unavailable: tr('Связь прервалась', 'Connection interrupted'),
      connecting: tr('Подключаемся…', 'Connecting…'),
      connected: tr('Снова на связи', 'Back online'),
    };
    const details = {
      offline: tr('Сообщения в очереди', 'Messages are queued'),
      unavailable: tr('Сообщения в очереди', 'Messages are queued'),
      connecting: tr('Восстанавливаем связь', 'Restoring connection'),
      connected: '',
    };
    notices.forEach((notice) => {
      activeAnimations.get(notice)?.cancel();
      notice.dataset.state = state;
      notice.querySelector('[data-connection-copy]').textContent = labels[state] || '';
      notice.querySelector('[data-connection-detail]').textContent = details[state] || '';
      const retry = notice.querySelector('button');
      retry.disabled = state === 'connecting';
      retry.hidden = state === 'connected';
      const retryLabel = retry.querySelector('span');
      if (retryLabel) retryLabel.textContent = tr('Повторить', 'Retry');
      retry.setAttribute('aria-label', state === 'connecting' ? labels.connecting : tr('Повторить подключение', 'Retry connection'));
      retry.title = details[state] || '';
      notice.hidden = (state === 'connected' && !recovered) || (state === 'connecting' && !alreadyVisible);
    });
    if (state === 'connecting' && !alreadyVisible) {
      // A fast startup or successful check needs no flashing connection warning.
      connectionNoticeTimer = window.setTimeout(() => {
        if (connectionState === 'connecting') notices.forEach((notice) => { notice.hidden = false; });
      }, 1200);
    }
    if (recovered) {
      connectionNoticeTimer = window.setTimeout(() => {
        notices.forEach((notice) => {
          const animation = playMotion(notice, [{ opacity: 1 }, { opacity: 0 }], { duration: 180 });
          const finish = () => { if (connectionState === 'connected') notice.hidden = true; };
          if (animation) animation.addEventListener('finish', finish, { once: true });
          else finish();
        });
      }, 0);
    }
  };
  const checkConnection = async ({interactive = false} = {}) => {
    // Successful authenticated traffic is already evidence of reachability.
    // Never suppress an explicit retry or recovery from an error.
    if (!interactive && connectionState === 'connected'
        && Date.now() - (globalThis.TaktConnectionStatus?.lastSuccess || 0) < 15000) return;
    if (connectionProbe) {
      if (!interactive) return;
      ++connectionGeneration; connectionProbe.abort(); connectionProbe = null;
    }
    window.clearTimeout(connectionRetryTimer); connectionRetryTimer = 0;
    const generation = ++connectionGeneration;
    const controller = new AbortController(); connectionProbe = controller;
    const wasDisconnected = connectionState !== 'connected';
    if (wasDisconnected && (interactive || connectionState === 'connecting')) renderConnectionState('connecting');
    try {
      const response = await waitForClientOperation((async () => {
        const result = await fetch(`/api/version?connection=${Date.now()}`, { cache: 'no-store', signal: controller.signal, credentials: 'same-origin' });
        if (!result.ok) throw new Error('Server unavailable');
        const data = await result.json();
        if (typeof data.release !== 'string' || !data.release) throw new Error('Invalid server response');
        return data;
      })(), 3000, () => controller.abort());
      if (generation !== connectionGeneration || !response) return;
      renderConnectionState('connected');
      if (cachedStartupPending) { void resumeStartupSession(); return; }
      if (wasDisconnected && serverState?.current_user) {
        scheduleOutboxFlush(); void poll();
        restartRealtime();
      }
    } catch {
      if (generation === connectionGeneration) renderConnectionState(navigator.onLine === false ? 'offline' : 'unavailable');
    } finally {
      if (connectionProbe === controller) connectionProbe = null;
      if (generation === connectionGeneration && connectionState !== 'connected') {
        connectionRetryTimer = window.setTimeout(() => { if (!document.hidden) void checkConnection(); }, 2000);
      }
    }
  };
  globalThis.TaktConnectionStatus = {
    lastSuccess: 0,
    success() {
      this.lastSuccess = Date.now();
      if (connectionState === 'connected') return;
      ++connectionGeneration; connectionProbe?.abort(); connectionProbe = null;
      window.clearTimeout(connectionRetryTimer); connectionRetryTimer = 0;
      renderConnectionState('connected');
      if (serverState?.current_user && !cachedStartupPending) {
        const userId = Number(serverState.current_user.id); scheduleOutboxFlush();
        // Let the successful event response finish applying its cursor before
        // waking a stream that might still be sleeping in reconnect backoff.
        window.setTimeout(() => {
          if (connectionState === 'connected' && !cachedStartupPending && Number(serverState?.current_user?.id) === userId) { restartRealtime(); void poll(); }
        }, 0);
      }
    },
    failure() {
      if (connectionState !== 'connected') return;
      renderConnectionState(navigator.onLine === false ? 'offline' : 'unavailable');
      window.clearTimeout(connectionRetryTimer);
      connectionRetryTimer = window.setTimeout(() => { if (!document.hidden) void checkConnection(); }, 1000);
    },
  };

  const requestJson = async (url, options = {}) => {
    const generation = startupViewGeneration;
    // A cached account is not proof that the current cookie still belongs to
    // it. Keep reads/receipts and mutations local until /state verifies it.
    if (cachedStartupPending && !/^\/api\/(session$|state$|auth\/|sessions\/renew$|health$)/.test(url)) {
      const error = new Error(tr('Подключаемся. Сообщение будет отправлено после восстановления связи.', 'Connecting. Your message will be sent when the connection returns.'));
      error.code = 'SESSION_PENDING';
      throw error;
    }
    const headers = new Headers(options.headers || {});
    const method = String(options.method || 'GET').toUpperCase();
    if (options.body && !(options.body instanceof FormData) && !headers.has('content-type')) {
      headers.set('content-type', 'application/json');
    }
    if (csrfToken) headers.set('X-CSRF-Token', csrfToken);
    headers.set('X-Takt-Features', 'feeds-v1');
    headers.set('X-Takt-Device-Id', deviceId);
    headers.set('X-Takt-Device-Label', deviceLabel);
    if (devicePublicKey) headers.set('X-Takt-Device-Key', devicePublicKey);
    let response;
    try { response = await fetch(url, { ...options, headers, credentials: 'same-origin' }); }
    catch (error) {
      if (error.name === 'AbortError') throw error;
      globalThis.TaktConnectionStatus?.failure();
      const networkError = new Error(tr('Не удалось связаться с сервером. Проверьте соединение и повторите попытку.', 'Could not reach the server. Check your connection and retry.'));
      networkError.code = 'NETWORK_UNAVAILABLE';
      throw networkError;
    }
    const data = await response.json().catch(() => ({}));
    // A native transport can finish after cancellation. An old account's 401
    // must not lock a newly authenticated session or reactivate its login UI.
    if (options.signal?.aborted || generation !== startupViewGeneration) {
      throw new DOMException('Request superseded', 'AbortError');
    }
    if (response.status < 500) globalThis.TaktConnectionStatus?.success();
    if (!response.ok) {
      if (response.status === 401 && data.code === 'SESSION_REVOKED') {
        if (!hostedAuth) setAuthMode('login');
        app.querySelector('[data-renew-session]').hidden = !hostedAuth;
        app.querySelector('[data-auth-submit]').hidden = hostedAuth;
        authError.textContent = tr('Этот сеанс завершён. Войдите заново, чтобы продолжить.', 'This session was ended. Sign in again to continue.');
        authError.hidden = false;
        showAuth();
      } else if (response.status === 401 && !url.startsWith('/api/auth/')) showAuth();
      const error = new Error(data.error || tr('Не удалось выполнить запрос', 'The request could not be completed'));
      error.status = response.status;
      error.code = data.code || '';
      if (error.code === 'APPEARANCE_CONFLICT') error.appearance = data.appearance;
      error.retryAfter = retryAfterSeconds(data.retry_after ?? response.headers.get('Retry-After'));
      throw error;
    }
    return data;
  };

  const flushOperationalMetrics = async (keepalive = false) => {
    window.clearTimeout(operationalMetricFlushTimer);
    operationalMetricFlushTimer = 0;
    if (operationalMetricFlushing || !operationalMetricQueue.length || !serverState?.current_user?.id || !navigator.onLine) return;
    const samples = operationalMetricQueue.splice(0, 20);
    operationalMetricFlushing = true;
    try {
      const platform = packagedAndroid ? 'android' : packagedMac ? 'macos'
        : packagedDesktop ? (/Windows/i.test(navigator.userAgent || '') ? 'windows' : 'linux')
        : mobileLayoutPreference.matches ? 'web-mobile' : 'web-desktop';
      const rawRelease = nativeShellDetected ? String(document.documentElement.dataset.shellVersion || '') : clientRelease;
      const release = /^(?:[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,6}|sha256-[a-f0-9]{64})$/.test(rawRelease) ? rawRelease : 'unknown';
      await requestJson('/api/metrics', { method: 'POST', body: JSON.stringify({ samples, platform, release }), keepalive });
    } catch (error) {
      if (!error.status || error.status >= 500) operationalMetricQueue.unshift(...samples);
    } finally {
      operationalMetricFlushing = false;
      if (operationalMetricQueue.length) {
        operationalMetricFlushTimer = window.setTimeout(() => { void flushOperationalMetrics(); }, 15000);
      }
    }
  };

  const recordOperationalMetric = (metric, dimension, value = 1) => {
    operationalMetricQueue.push({ metric, dimension, value });
    if (operationalMetricQueue.length > 50) operationalMetricQueue.splice(0, operationalMetricQueue.length - 50);
    if (operationalMetricQueue.length >= 10) void flushOperationalMetrics();
    else if (!operationalMetricFlushTimer) {
      operationalMetricFlushTimer = window.setTimeout(() => { void flushOperationalMetrics(); }, 2000);
    }
  };

  const recordUiMetric = (metric, dimension, value) => {
    if (!serverState?.current_user?.id || !Number.isFinite(value) || document.visibilityState !== 'visible') return;
    const samples = recordUiMetric.samples ||= new Map();
    const key = `${metric}:${dimension}`, now = Date.now();
    if (now - (samples.get(key) || 0) < 15000) return;
    samples.set(key, now);
    // Aggregate durations only: no message text, URLs, account or chat identifiers.
    recordOperationalMetric(metric, dimension, Math.max(0, Math.min(60000, Math.round(value))));
  };
  if (typeof PerformanceObserver === 'function' && PerformanceObserver.supportedEntryTypes?.includes('longtask')) {
    new PerformanceObserver((list) => list.getEntries().forEach((entry) =>
      recordUiMetric('ui_long_task_ms', mobileLayoutPreference.matches ? 'mobile' : 'desktop', entry.duration)
    )).observe({ type: 'longtask' });
  }

  const uploadErrorDimension = (error) => {
    const status = Number(error?.status || 0);
    if (!status) return 'network';
    if (status >= 500) return '5xx';
    if (status >= 400) return '4xx';
    return 'unknown';
  };

  const indexedRequest = (request) => new Promise((resolve, reject) => {
    request.addEventListener('success', () => resolve(request.result));
    request.addEventListener('error', () => reject(request.error));
  });

  const mediaDimensionKey = (message) => {
    if (message?.attachment?.id) return `attachment:${message.attachment.id}`;
    if (message?.media?.provider_id) return `provider:${message.media.provider || 'giphy'}:${message.media.provider_id}`;
    const url = message?.attachment?.url || message?.media?.url || '';
    return url ? `url:${url}` : '';
  };

  const { openConversationDatabase, persistConversationSnapshot, persistMediaDimensions, deletePersistedMediaDimensions,
    hydrateConversationCache, isConversationCacheOwner, resetConversationCacheOwner, resetConversationDatabase } = window.TaktConversationStorage({
    getState: () => serverState, openClientDatabase, indexedRequest,
    conversationCache, conversationDirty, conversationCacheLimit, mediaDimensionCache, mediaDimensionCacheLimit,
    resetMediaAndViews() {
      clearReadyMediaPreviews(); revealedSpoilers.clear();
      clearConversationViewCache();
      conversationCache.clear();
      conversationRenderStart.clear();
      conversationWindows.clear();
      conversationDirty.clear();
      mediaDimensionCache.clear();
      mediaPreviewLayoutCache.clear();
      reportedMediaDimensions.clear();
    },
  });

  const knownMediaDimensions = (message) => {
    const source = message?.attachment || message?.media;
    const width = Number(source?.width);
    const height = Number(source?.height);
    if (width > 0 && height > 0) return { width, height };
    return mediaDimensionCache.get(mediaDimensionKey(message)) || null;
  };

  const learnMediaDimensions = (message, rawWidth, rawHeight) => {
    const source = message?.attachment || message?.media;
    if (Number(source?.width) > 0 && Number(source?.height) > 0) return;
    const width = Math.round(Number(rawWidth));
    const height = Math.round(Number(rawHeight));
    const key = mediaDimensionKey(message);
    if (!key || !(width > 0) || !(height > 0) || width > 8192 || height > 8192) return;
    const previous = mediaDimensionCache.get(key);
    if (previous?.width === width && previous?.height === height) return;
    mediaDimensionCache.delete(key);
    mediaDimensionCache.set(key, { width, height });
    while (mediaDimensionCache.size > mediaDimensionCacheLimit) {
      const staleKey = mediaDimensionCache.keys().next().value;
      mediaDimensionCache.delete(staleKey);
      void deletePersistedMediaDimensions(staleKey).catch(() => {});
    }
    void persistMediaDimensions(key, width, height).catch(() => {});
    const attachmentId = Number(message?.attachment?.id);
    if (!attachmentId || (Number(message.attachment.width) > 0 && Number(message.attachment.height) > 0) || reportedMediaDimensions.has(attachmentId)) return;
    reportedMediaDimensions.add(attachmentId);
    void requestJson(`/api/attachments/${attachmentId}/dimensions`, {
      method: 'PATCH', body: JSON.stringify({ width, height }),
    }).catch(() => reportedMediaDimensions.delete(attachmentId));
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
      if (!response.ok) return;
      const data = await response.json();
      if (typeof data.release === 'string' && data.release && clientRelease !== 'dev' && data.release !== clientRelease) {
        webUpdateAvailable = true;
        updateBanners.forEach((banner) => { banner.hidden = false; });
        if (typeof syncNativeUpdateUI === 'function') syncNativeUpdateUI();
      }
    } catch { /* the next check retries */ }
    finally {
      window.clearTimeout(timeout);
      versionCheckBusy = false;
      versionTimer = window.setTimeout(checkForUpdate, 45000);
    }
  };

  const resumeUpdateChecks = () => { if (!document.hidden) void checkForUpdate(); };
  document.addEventListener('visibilitychange', resumeUpdateChecks);
  window.addEventListener('focus', resumeUpdateChecks);
  window.addEventListener('pageshow', resumeUpdateChecks);
  window.addEventListener('online', resumeUpdateChecks);

  const { openOutboxDatabase, outboxStoreOperation, putOutboxItem, deleteOutboxItem, listOutboxItems, resetOutboxDatabase } = window.TaktOutboxStorage({
    openClientDatabase, waitForClientOperation, outboxMemory, outboxChannel, outboxTabId,
  });

  const registerOutboxOperation = (item) => {
    if (item.type !== 'operation' || item.operation === 'draft') return;
    const operations = outboxOperationsByChat.get(item.chatId) || [];
    const next = operations.filter((operation) => operation.clientId !== item.clientId);
    next.push(item); next.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    outboxOperationsByChat.set(item.chatId, next);
  };

  const removeOutboxOperation = (item) => {
    if (item.type !== 'operation') return;
    const operations = (outboxOperationsByChat.get(item.chatId) || []).filter((operation) => operation.clientId !== item.clientId);
    if (operations.length) outboxOperationsByChat.set(item.chatId, operations); else outboxOperationsByChat.delete(item.chatId);
  };

  const withReactionState = (message, emoji, active, user) => {
    const reactions = (message.reactions || []).map(reaction => ({ ...reaction, users: [...(reaction.users || [])] }));
    let reaction = reactions.find(item => item.emoji === emoji);
    if (!reaction && !active) return message;
    if (!reaction) { reaction = { emoji, count: 0, mine: false, users: [] }; reactions.push(reaction); }
    if (Boolean(reaction.mine) !== Boolean(active)) reaction.count = Math.max(0, reaction.count + (active ? 1 : -1));
    reaction.mine = Boolean(active);
    if (user?.id) {
      reaction.users = reaction.users.filter(person => Number(person.id) !== Number(user.id));
      if (active) reaction.users.unshift({ id: user.id, display_name: user.display_name || user.username || '', avatar: user.avatar || '' });
    }
    return { ...message, reactions: reactions.filter(item => item.count > 0) };
  };

  const applyOutboxOperations = (message, chatId) => {
    let result = message;
    for (const item of outboxOperationsByChat.get(chatId) || []) {
      const messageId = Number(item.url.match(/\/api\/messages\/(\d+)/)?.[1] || 0);
      if (messageId !== Number(message.id)) continue;
      if (item.operation === 'edit') result = { ...result, body: item.payload.body, edited_at: item.createdAt };
      if (item.operation === 'delete') return null;
      if (item.operation === 'reaction') {
        result = withReactionState(result, item.payload.emoji, item.payload.active, serverState?.current_user);
      }
    }
    return result;
  };

  const outboxMessage = (item) => {
    const pending = item.status !== 'failed';
    const message = {
      id: `pending-${item.clientId}`,
      chat_id: item.chatId,
      body: item.body,
      kind: item.kind === 'voice' ? 'voice' : 'text',
      mine: true,
      sender_id: serverState?.current_user?.id || null,
      sender: serverState?.current_user?.display_name || tr('Вы', 'You'),
      avatar: serverState?.current_user?.avatar || '',
      attachment: null,
      attachments: [],
      media: item.type === 'media' ? item.media : null,
      created_at: item.createdAt,
      client_id: item.clientId,
      read_at: null,
      pending,
      queued: item.status === 'queued',
      failed: item.status === 'failed',
      upload_progress: Number(item.progress || 0),
      upload_index: Number(item.uploadIndex || 1),
      upload_total: item.attachments?.length || 1,
      send_error: item.error || '',
      reply_to_id: item.reply?.id || null,
      reply: item.reply || null,
      transcript: item.transcript || '',
    };
    if (item.type === 'attachment') {
      message.attachment = {
        kind: item.kind,
        url: outboxPreviewUrl(item),
        local_preview_url: outboxPreviewUrl(item, item, true),
        name: item.fileName,
        content_type: item.fileType,
        size: item.fileSize,
        width: item.width || null,
        height: item.height || null, spoiler: Boolean(item.spoiler),
        upload_state: item.uploadState || (item.status === 'failed' ? 'failed' : item.status === 'queued' ? 'queued' : 'uploading'),
        upload_progress: Number(item.uploadProgress || item.progress || 0),
      };
      message.attachments = [message.attachment];
    }
    if (item.type === 'album') {
      message.attachments = item.attachments.map((attachment) => ({
        kind: attachment.kind,
        url: outboxPreviewUrl(item, attachment),
        local_preview_url: outboxPreviewUrl(item, attachment, true),
        name: attachment.fileName,
        content_type: attachment.fileType,
        size: attachment.fileSize,
        width: attachment.width || null,
        height: attachment.height || null, spoiler: Boolean(attachment.spoiler),
        upload_state: attachment.uploadState || (item.status === 'failed' ? 'failed' : item.status === 'queued' ? 'queued' : 'uploading'),
        upload_progress: Number(attachment.uploadProgress || 0),
      }));
      message.attachment = message.attachments[0] || null;
    }
    return message;
  };

  const removeOutboxVisual = (item) => {
    const optimistic = optimisticMessagesByChat.get(item.chatId);
    optimistic?.delete(`pending-${item.clientId}`);
    if (optimistic && !optimistic.size) optimisticMessagesByChat.delete(item.chatId);
    const failures = (failedSendsByChat.get(item.chatId) || []).filter((message) => message.client_id !== item.clientId);
    if (failures.length) failedSendsByChat.set(item.chatId, failures); else failedSendsByChat.delete(item.chatId);
  };

  const renderOutboxItem = (item, animate = false) => {
    conversationDirty.add(Number(item.chatId));
    removeOutboxVisual(item);
    const message = outboxMessage(item);
    if (message.failed) failedSendsByChat.set(item.chatId, [...(failedSendsByChat.get(item.chatId) || []), message]);
    else {
      const optimistic = optimisticMessagesByChat.get(item.chatId) || new Map();
      optimistic.set(message.id, message); optimisticMessagesByChat.set(item.chatId, optimistic);
    }
    if (activeChatId !== item.chatId) return;
    const chatKind = serverState?.chats.find((chat) => chat.id === item.chatId)?.kind || 'direct';
    const current = messageArea.querySelector(`[data-message-id="${message.id}"]`);
    const previousRow = [...messageArea.querySelectorAll('.message-row[data-message-id]')].at(-1) || null;
    const showIdentity = current ? current.dataset.messageGroupStart !== 'false' : isMessageGroupStartAfterRow(message, previousRow);
    if (current && current.dataset.messageSignature === messageSignature(message)) {
      syncMessageRowState(current, message, chatKind);
      return;
    }
    const nextRow = messageRow(message, chatKind, showIdentity);
    if (current) { retainMessageMedia(current, nextRow, message); releaseObservedMedia(current); current.replaceWith(nextRow); } else {
      messageArea.querySelector('.empty-conversation')?.remove(); messageArea.append(nextRow);
      // The composer has already collapsed. Keep the end anchored while the
      // row animates instead of racing native smooth scroll with resize events.
      if (animate) { animateMessage(nextRow); scrollConversationToEnd(false); }
    }
  };

  const applyConfirmedOutboxResponse = (item, response) => {
    const confirmed = [response?.message, response?.reply]
      .filter((message) => message?.id && Number(message.chat_id || item.chatId) === Number(item.chatId));
    if (!confirmed.length) return false;
    const chatId = Number(item.chatId);
    const current = conversationCache.get(chatId) || {
      chat: serverState?.chats?.find((chat) => Number(chat.id) === chatId) || { id: chatId, kind: 'direct' },
      messages: [], next_before: null, focus_message_id: 0,
    };
    const confirmedIds = new Set(confirmed.map((message) => String(message.id)));
    const confirmedClientIds = new Set(confirmed.map((message) => message.client_id).filter(Boolean));
    const messages = current.messages.filter((message) =>
      !confirmedIds.has(String(message.id)) && !confirmedClientIds.has(message.client_id));
    messages.push(...confirmed);
    const next = { ...current, messages: messages.sort(compareMessagesChronologically) };
    rememberConversation(next);
    if (Number(activeChatId) === chatId && Number(renderedChatId) === chatId) renderMessages(next, true);
    return true;
  };

  const retryDelay = (attempts) => Math.min(30000, 800 * (2 ** Math.min(5, Math.max(0, attempts - 1))));
  const transientOutboxError = (error) => !error.status || [408, 425, 429].includes(error.status) || error.status >= 500;
  // Keep transient sends visibly queued while a mobile connection settles.
  // After this threshold the retry control appears, but background retries continue.
  const TRANSIENT_ATTEMPT_LIMIT = 12;
  // A 429 tells us exactly how long to wait. Without it the retry budget burns in
  // milliseconds while the server window is still closed.
  const retryAfterSeconds = (value) => {
    const seconds = Number(String(value ?? '').trim());
    return Number.isFinite(seconds) && seconds > 0 ? Math.min(3600, Math.ceil(seconds)) : 0;
  };

  const { preparedComposerUploadBlobs, requestOutboxJson, sendOutboxItem } = window.TaktOutboxTransport({
    tr, requestJson, waitForClientOperation, retryAfterSeconds, activeUploadRequests, cancelledUploadIds,
    deviceId, deviceLabel, getUploadCredentials: () => ({ csrfToken, devicePublicKey }),
    getUserId: () => serverState?.current_user?.id, isSessionPaused: () => outboxSessionPaused,
    renderOutboxItem, putOutboxItem,
  });

  const scheduleOutboxFlush = (delay = 0) => {
    const target = Date.now() + Math.max(0, delay);
    if (outboxRetryAt && target >= outboxRetryAt) return;
    window.clearTimeout(outboxRetryTimer); outboxRetryAt = target;
    outboxRetryTimer = window.setTimeout(() => {
      outboxRetryAt = 0;
      if (outboxFlushPromise) { outboxFlushRequested = true; outboxFlushWake?.(); return; }
      void flushOutbox().then(() => { outboxStorageErrorShown = false; }).catch(() => {
        if (!outboxStorageErrorShown) showToast(tr('Очередь отправки временно недоступна. Сообщения сохранены; повторим попытку.', 'The outbox is temporarily unavailable. Saved messages will be retried.'));
        outboxStorageErrorShown = true;
        scheduleOutboxFlush(30000);
      });
    }, Math.max(0, delay));
  };

  const withOutboxLock = async (operation) => {
    if (navigator.locks?.request) {
      let result;
      await navigator.locks.request('takt-outbox-flush', { ifAvailable: true }, async (lock) => {
        if (lock) result = await operation(); else scheduleOutboxFlush(250);
      });
      return result;
    }
    const key = 'takt.outbox.lease';
    const now = Date.now();
    try {
      const lease = JSON.parse(localStorage.getItem(key) || 'null');
      if (lease?.expiresAt > now && lease.owner !== outboxTabId) { scheduleOutboxFlush(250); return undefined; }
      localStorage.setItem(key, JSON.stringify({ owner: outboxTabId, expiresAt: now + 120000 }));
      return await operation();
    } finally {
      try { const lease = JSON.parse(localStorage.getItem(key) || 'null'); if (lease?.owner === outboxTabId) localStorage.removeItem(key); } catch {}
    }
  };

  async function flushOutbox() {
    if (outboxFlushPromise) { outboxFlushWake?.(); return outboxFlushPromise; }
    if (outboxSessionPaused || !serverState?.current_user?.id || !canReachServer()) return null;
    const userId = Number(serverState.current_user.id);
    const ownsSession = () => !outboxSessionPaused && Number(serverState?.current_user?.id) === userId;
    outboxFlushPromise = withOutboxLock(async () => {
      let changed = false;
      const blockedChats = new Set();
      const activeChats = new Map();
      const failures = [];
      let activeUploads = 0;
      const send = async (item) => {
        item.status = 'sending'; item.progress = ['attachment', 'album'].includes(item.type) ? Number(item.progress || 0) : 0;
        await putOutboxItem(item, false);
        if (!ownsSession()) return;
        if (item.type !== 'operation') renderOutboxItem(item);
        pendingSendsByChat.set(item.chatId, (pendingSendsByChat.get(item.chatId) || 0) + 1);
        try {
          const response = await sendOutboxItem(item);
          if (!ownsSession()) return;
          markComposerDraftSynced(item, response);
          if (item.type !== 'operation') playSound('sent');
          if (item.type !== 'operation') {
            removeOutboxVisual(item);
            applyConfirmedOutboxResponse(item, response);
          }
          await deleteOutboxItem(item, false); removeOutboxVisual(item); removeOutboxOperation(item); releaseOutboxPreview(item.clientId); changed = true;
        } catch (error) {
          if (!ownsSession()) return;
          if (error.cancelled) return;
          if (['attachment', 'album'].includes(item.type)) {
            recordOperationalMetric('upload_error', uploadErrorDimension(error));
          }
          item.attempts = Number(item.attempts || 0) + 1;
          const retryable = transientOutboxError(error);
          item.autoRetry = retryable;
          if (item.type === 'operation' && !retryable) {
            await deleteOutboxItem(item, false); removeOutboxOperation(item); changed = true;
            showToast(error.message); blockedChats.add(item.chatId); return;
          }
          item.status = retryable && item.attempts < TRANSIENT_ATTEMPT_LIMIT ? 'queued' : 'failed';
          if (item.type === 'operation' && retryable) item.status = 'queued';
          if (item.type === 'attachment') item.uploadState = item.status;
          if (item.type === 'album' && item.attachments?.length) {
            const currentAttachment = item.attachments[Math.max(0, Number(item.uploadIndex || 1) - 1)];
            if (currentAttachment) currentAttachment.uploadState = item.status;
          }
          // Honour the server's Retry-After: a rate-limited upload retried after
          // 800 ms is just another wasted attempt against a closed window.
          const waitMs = Math.max(retryDelay(item.attempts), retryAfterSeconds(error.retryAfter) * 1000);
          item.error = error.message; item.nextAttemptAt = retryable ? Date.now() + waitMs : 0;
          await putOutboxItem(item, false); if (item.type !== 'operation') renderOutboxItem(item);
          if (!retryable) blockedChats.add(item.chatId);
          if (retryable) scheduleOutboxFlush(waitMs);
        } finally {
          const remaining = Math.max(0, (pendingSendsByChat.get(item.chatId) || 1) - 1);
          if (remaining) pendingSendsByChat.set(item.chatId, remaining); else pendingSendsByChat.delete(item.chatId);
        }
      };
      // One ordered lane per chat. Two media uploads leave capacity for text in
      // other chats, including messages queued after this flush already began.
      try {
        while (ownsSession() && !failures.length) {
          let wake;
          const awakened = new Promise((resolve) => { wake = resolve; });
          outboxFlushWake = wake;
          const items = (await listOutboxItems(userId)).sort((left, right) => String(left.createdAt || '').localeCompare(String(right.createdAt || '')));
          if (!ownsSession()) break;
          const visitedChats = new Set(blockedChats);
          for (const item of items) {
            if (cancelledUploadIds.has(item.clientId)) continue;
            if (visitedChats.has(item.chatId) || (item.status === 'failed' && !item.autoRetry)) continue;
            visitedChats.add(item.chatId);
            if (activeChats.has(item.chatId)) continue;
            const retryIn = Number(item.nextAttemptAt || 0) - Date.now();
            if (retryIn > 0) { scheduleOutboxFlush(retryIn); continue; }
            const upload = ['attachment', 'album'].includes(item.type);
            if (activeChats.size >= 4 || (upload && activeUploads >= 2)) continue;
            if (upload) activeUploads += 1;
            const pending = send(item).catch((error) => { failures.push(error); }).finally(() => {
              activeChats.delete(item.chatId);
              if (upload) activeUploads -= 1;
            });
            activeChats.set(item.chatId, pending);
          }
          if (!activeChats.size) break;
          await Promise.race([...activeChats.values(), awakened]);
        }
      } finally {
        outboxFlushWake = null;
        // Do not release the cross-tab lock while a sibling lane still writes.
        await Promise.all(activeChats.values());
      }
      if (failures.length) throw failures[0];
      if (changed && ownsSession()) {
        outboxChannel?.postMessage({ type: 'settled', userId, source: outboxTabId });
        await loadState(true).catch(() => {});
        const refreshChatId = Number(activeChatId);
        if (refreshChatId) await openChat(refreshChatId, true, app.classList.contains('chat-open')).catch(() => {});
      }
    }).finally(() => {
      outboxFlushPromise = null;
      if (outboxFlushRequested) { outboxFlushRequested = false; scheduleOutboxFlush(); }
    });
    return outboxFlushPromise;
  }

  const restoreOutbox = async () => {
    const userId = Number(serverState?.current_user?.id || 0);
    if (!userId) return;
    const token = ++outboxRestoreToken;
    const generation = startupViewGeneration;
    const ownsRestore = () => token === outboxRestoreToken && generation === startupViewGeneration
      && Number(serverState?.current_user?.id || 0) === userId;
    const items = (await listOutboxItems(userId)).sort((left, right) => String(left.createdAt || '').localeCompare(String(right.createdAt || '')));
    if (!ownsRestore()) return;
    optimisticMessagesByChat.clear(); failedSendsByChat.clear(); outboxOperationsByChat.clear();
    for (const item of items) {
      if (item.status === 'sending') { item.status = 'queued'; item.nextAttemptAt = 0; await putOutboxItem(item, false); }
      if (!ownsRestore()) return;
      if (item.type === 'operation' && item.operation === 'draft') {
        const drafts = serverState.drafts || (serverState.drafts = []);
        const draftIndex = drafts.findIndex((draft) => draft.chat_id === item.chatId);
        if (item.method === 'DELETE') { if (draftIndex >= 0) drafts.splice(draftIndex, 1); }
        else {
          const draft = { chat_id: item.chatId, body: item.payload?.body || '', reply_to_id: item.payload?.reply_to_id || null, reply: item.reply || null, updated_at: item.createdAt };
          if (draftIndex >= 0) drafts[draftIndex] = draft; else drafts.push(draft);
        }
      }
      registerOutboxOperation(item);
      if (item.type !== 'operation') renderOutboxItem(item);
    }
  };

  const enqueueOutboxItem = async (item) => {
    // An already running flush can consume a durable item immediately.
    // Publish it only after its first visible frame is ready.
    await prepareOutboxPreviewFrames(item); await putOutboxItem(item);
    if (Number(serverState?.current_user?.id) !== Number(item.userId)) return;
    renderOutboxItem(item, true); scheduleOutboxFlush();
    if (Number(activeChatId) === Number(item.chatId) && conversationCache.get(Number(item.chatId))?.focus_message_id) {
      void openChat(item.chatId, false, true, true, 0);
    }
  };

  const reactionOperationWrites = new Map();
  const enqueueOutboxOperation = async ({ key, chatId, method, url, payload, operation, reply = null, draftRevision = null }) => {
    const userId = Number(serverState.current_user.id);
    const item = {
      clientId: crypto.randomUUID(), coalesceKey: key || '', userId, chatId: Number(chatId || 0),
      type: 'operation', operation, method, url, payload, reply, draftRevision, createdAt: new Date().toISOString(),
      status: 'queued', attempts: 0, nextAttemptAt: 0,
    };
    // Protect the painted reaction from history/SSE while IndexedDB is still writing.
    if (operation === 'reaction') registerOutboxOperation(item);
    const writeKey = `${userId}:${key}`;
    const previous = operation === 'reaction' ? reactionOperationWrites.get(writeKey) : null;
    const persist = async () => {
      if (previous) await previous.catch(() => {});
      if (key) {
        const superseded = (await listOutboxItems(userId)).filter(candidate => candidate.coalesceKey === key && candidate.status !== 'sending');
        await Promise.all(superseded.map(async candidate => { await deleteOutboxItem(candidate, false); removeOutboxOperation(candidate); }));
      }
      await putOutboxItem(item);
      if (Number(serverState?.current_user?.id) !== userId) return;
      if (operation !== 'reaction') registerOutboxOperation(item);
      scheduleOutboxFlush();
    };
    const writing = persist();
    if (operation === 'reaction') reactionOperationWrites.set(writeKey, writing);
    try { await writing; }
    catch (error) { removeOutboxOperation(item); throw error; }
    finally { if (reactionOperationWrites.get(writeKey) === writing) reactionOperationWrites.delete(writeKey); }
  };

  const retryOutboxItem = async (clientId) => {
    cancelledUploadIds.delete(clientId);
    const item = (await listOutboxItems(Number(serverState?.current_user?.id || 0))).find((candidate) => candidate.clientId === clientId);
    if (!item) return;
    item.status = 'queued'; item.attempts = 0; item.nextAttemptAt = 0; item.error = ''; item.progress = 0; item.autoRetry = true;
    item.uploadState = 'queued'; item.uploadProgress = 0;
    item.attachments?.forEach((attachment) => {
      if (attachment.uploadState === 'sent') return;
      attachment.uploadState = 'queued'; attachment.uploadProgress = 0;
    });
    await putOutboxItem(item); renderOutboxItem(item); scheduleOutboxFlush();
  };

  const cancelOutboxItem = async (clientId) => {
    const items = await listOutboxItems(Number(serverState?.current_user?.id || 0));
    const item = items.find((candidate) => candidate.clientId === clientId);
    if (!item) return;
    cancelledUploadIds.add(clientId);
    activeUploadRequests.get(clientId)?.abort();
    item.status = 'failed'; item.autoRetry = false; item.error = tr('Отменено — можно повторить', 'Cancelled — ready to retry'); item.nextAttemptAt = 0;
    item.uploadState = 'failed';
    if (item.attachments?.length) {
      const current = item.attachments[Math.max(0, Number(item.uploadIndex || 1) - 1)];
      if (current) current.uploadState = 'failed';
    }
    await putOutboxItem(item); renderOutboxItem(item);
    void (outboxFlushPromise || Promise.resolve()).finally(() => cancelledUploadIds.delete(clientId)).catch(() => {});
  };

  const discardOutboxItem = async (clientId) => {
    const items = await listOutboxItems(Number(serverState?.current_user?.id || 0));
    const item = items.find((candidate) => candidate.clientId === clientId);
    if (!item) return;
    cancelledUploadIds.add(clientId);
    activeUploadRequests.get(clientId)?.abort();
    await deleteOutboxItem(item); removeOutboxVisual(item); releaseOutboxPreview(clientId);
    void (outboxFlushPromise || Promise.resolve()).finally(() => cancelledUploadIds.delete(clientId)).catch(() => {});
    messageArea.querySelector(`[data-message-id="pending-${clientId}"]`)?.remove();
    if (Number(activeChatId) === Number(item.chatId)) await openChat(item.chatId, true, false).catch(() => {});
  };

  const {
    waitForNotification, requestNotificationJson, ensureServiceWorker, pushSupported,
    nativeNotificationInvoke, nativeNotificationsSupported, nativeFcmBridge, nativeFcmSupported, nativeFcmCanPost,
    storedNativeFcmToken, setStoredNativeFcmToken, nativeNotificationsOptedOut, nativeNotificationPromptNeeded,
    nativeNotificationPermission, pushKeyMatches, currentPushSubscription, syncPushSubscription, disablePushSubscription,
  } = window.TaktPushRegistration({
    clientRelease, requestJson, tr, nativeUpdateState, getUserId: () => serverState?.current_user?.id,
    getSessionEpoch: () => recordingOwnerEpoch, getDeviceId: () => deviceId,
    setPushEnabled: (enabled) => { backgroundPushEnabled = enabled; },
    setDeviceChannel: (channel) => { notificationDeviceChannel = channel; },
  });

  function syncNativeVisibleConversation() {
    const bridge = nativeFcmBridge();
    if (typeof bridge?.setVisibleConversation !== 'function') return;
    const userId = Number(serverState?.current_user?.id || 0);
    const chatId = Number(activeChatId || 0);
    const visible = userId > 0 && chatId > 0 && presenceSurfaceActive()
      && (!mobileLayoutPreference.matches || app.classList.contains('chat-open'));
    try { bridge.setVisibleConversation(String(userId), String(chatId), visible); } catch {}
  }

  const {
    desktopNativeSoundSupported, playNativeNotificationSound,
    showNativeNotification, requireNotificationTestDelivery,
  } = window.TaktNativeNotifications({
    packagedDesktop, packagedMac, getSoundsEnabled: () => soundsEnabled,
    nativeNotificationInvoke, nativeNotificationsSupported, nativeFcmSupported, nativeUpdateState,
    nativeNotificationsOptedOut, nativeNotificationPermission, waitForNotification, showToast, playSound, tr,
  });

  const syncAppBadge = async (explicitCount = null) => {
    const rawCount = explicitCount === null
      ? (serverState?.chats || []).reduce((total, chat) => total
        + ((chat.notification_mode || (chat.feed_key ? 'muted' : 'all')) === 'muted' ? 0 : Number(chat.unread_count || 0)), 0)
      : Math.max(0, Number(explicitCount || 0));
    const count = Math.min(999, Math.max(0, Math.trunc(rawCount)));
    const invoke = window.__TAURI__?.core?.invoke;
    if (typeof invoke === 'function') {
      try { await invoke('set_unread_badge', { count }); } catch { /* Older shells may lack the badge command. */ }
      return;
    }
    try {
      if (count > 0 && typeof navigator.setAppBadge === 'function') await navigator.setAppBadge(count);
      else if (count === 0 && typeof navigator.clearAppBadge === 'function') await navigator.clearAppBadge();
    } catch { /* Badge API is optional and can be blocked by the platform. */ }
  };

  const renderNotificationDeviceState = (state) => {
    notificationDeviceState = state;
    notificationStatus.dataset.state = state;
    const copy = {
      loading: [tr('Проверяем это устройство…', 'Checking this device…'), tr('Сверяем разрешение браузера и подписку Такта.', 'Checking browser permission and the Takt subscription.')],
      enabled: [tr('Включены на этом устройстве', 'Enabled on this device'), notificationDeviceChannel === 'native'
        ? tr('Приложение покажет системное уведомление, когда оно свёрнуто.', 'The app will show a system notification while it is minimized.')
        : notificationDeviceChannel === 'fcm'
          ? tr('FCM доставит сообщение, даже когда Android выгрузил приложение.', 'FCM can deliver messages after Android removes the app from memory.')
        : tr('Сообщения придут, даже когда вкладка Такта закрыта.', 'Messages can arrive even when the Takt tab is closed.')],
      disabled: [tr('Выключены в Такте', 'Disabled in Takt'), tr('Браузер готов — включение займёт одно нажатие.', 'The browser is ready — enabling takes one click.')],
      denied: [tr('Заблокированы системой', 'Blocked by the system'), tr('Разрешите уведомления в настройках приложения или сайта в системе.', 'Allow notifications in the system settings for this app or site.')],
      error: [tr('Не удалось проверить уведомления', 'Could not check notifications'), tr('Проверьте соединение и повторите проверку.', 'Check your connection and retry.')],
      unsupported: [tr('Не поддерживаются', 'Not supported'), tr('Этот браузер не умеет принимать фоновые push-уведомления.', 'This browser cannot receive background push notifications.')],
      unavailable: [tr('Уведомления пока недоступны', 'Notifications are currently unavailable'), tr('Попробуйте позже. Пока уведомления недоступны, новые сообщения можно проверять в Такте.', 'Try again later. Until notifications are available, check new messages in Takt.')],
    }[state] || [];
    notificationStatusTitle.textContent = copy[0] || '';
    notificationStatusCopy.textContent = copy[1] || '';
    notificationToggle.textContent = state === 'enabled' ? tr('Выключить', 'Disable') : tr('Включить', 'Enable');
    notificationToggle.disabled = !['enabled', 'disabled'].includes(state);
    notificationTest.disabled = state !== 'enabled';
    const retry = app.querySelector('[data-action="retry-notification-device"]');
    if (retry) retry.hidden = !['error', 'denied', 'unavailable'].includes(state);
  };

  const renderNotificationPreferences = (payload) => {
    notificationPreferences = payload;
    const settings = payload?.settings || {};
    quietEnabled.checked = Boolean(settings.quiet_enabled);
    quietStart.value = settings.quiet_start || '22:00';
    quietEnd.value = settings.quiet_end || '08:00';
    quietHours.classList.toggle('is-disabled', !quietEnabled.checked);
    quietStart.disabled = quietEnd.disabled = !quietEnabled.checked;
    notificationTimezone.textContent = `${tr('Часовой пояс', 'Time zone')}: ${settings.timezone || 'UTC'}`;
    chatNotificationSettings.hidden = !payload?.chat;
    if (payload?.chat) {
      chatNotificationTitle.textContent = `${tr('Уведомления', 'Notifications')}: ${payload.chat.title}`;
      chatNotificationMode.value = payload.chat.mode || 'all';
    }
  };

  const syncFeedNotificationControl = (chat) => {
    const button = app.querySelector('[data-feed-notifications]');
    if (!button) return;
    button.hidden = !chat || Boolean(chat.saved);
    const mode = chat?.notification_mode || (chat?.feed_key ? 'muted' : 'all');
    const label = mode === 'muted'
      ? tr('Уведомления выключены. Настроить', 'Notifications are off. Configure')
      : mode === 'mentions'
        ? tr('Уведомления только об упоминаниях. Настроить', 'Mention notifications only. Configure')
        : tr('Уведомления включены. Настроить', 'Notifications are on. Configure');
    button.setAttribute('aria-label', label);
    button.title = label;
    button.querySelector('use')?.setAttribute('href', mode === 'muted' ? '#icon-bell-off' : '#icon-bell');
  };

  const chatMessageNotificationAllowed = (chat, event) => {
    if (!chat) return false;
    const mode = chat.notification_mode || (chat.feed_key ? 'muted' : 'all');
    if (mode === 'muted') return false;
    if (mode !== 'mentions') return true;
    if (typeof (event.payload?.mentioned ?? event.mentioned) === 'boolean') return event.payload?.mentioned ?? event.mentioned;
    const username = String(serverState.current_user?.username || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return Boolean(username) && new RegExp(`(?:^|[^\\p{L}\\p{N}_])@${username}(?![\\p{L}\\p{N}_])`, 'iu')
      .test(String(event.payload?.body || event.body || ''));
  };

  const notificationModeCursors = new Map();
  const deferredChatNotifications = new Map();
  const notificationModeKey = (chatId, userId = serverState?.current_user?.id) => `${Number(userId)}:${Number(chatId)}`;
  const applyChatNotificationMode = (chatId, mode, cursor = 0) => {
    if (!['all', 'mentions', 'muted'].includes(mode)) return;
    const id = Number(chatId);
    const committedCursor = typeof stateCommittedEventCursor === 'number' ? stateCommittedEventCursor : 0;
    if (Number(cursor) > 0 && Number(cursor) <= Math.max(notificationModeCursors.get(notificationModeKey(id))?.cursor || 0, committedCursor)) return;
    if (Number(cursor) > 0) notificationModeCursors.set(notificationModeKey(id), { cursor: Number(cursor), mode });
    const chat = serverState?.chats?.find((item) => Number(item.id) === id);
    if (chat) chat.notification_mode = mode;
    const cached = conversationCache.get(id);
    if (cached?.chat) cached.chat.notification_mode = mode;
    if (id === Number(activeChatId)) syncFeedNotificationControl(chat || cached?.chat);
    app.querySelectorAll(`.view-card[data-chat-id="${id}"]`).forEach((card) => {
      card.classList.toggle('has-quiet-unread', Boolean(chat?.feed_key || cached?.chat?.feed_key) || mode === 'muted');
    });
    void syncAppBadge();
    syncTabNotification();
  };
  const preserveAcknowledgedNotificationModes = (nextState) => {
    for (const chat of nextState.chats || []) {
      const saved = notificationModeCursors.get(notificationModeKey(chat.id, nextState.current_user?.id));
      if (saved && Number(nextState.event_cursor || 0) < saved.cursor) chat.notification_mode = saved.mode;
    }
  };
  const flushDeferredChatNotifications = async () => {
    const events = [];
    let deferred = false;
    for (const [key, saved] of deferredChatNotifications) {
      if (saved.userId !== Number(serverState?.current_user?.id)) { deferredChatNotifications.delete(key); continue; }
      if (!serverState?.chats?.some((chat) => Number(chat.id) === Number(saved.event.chat_id))) continue;
      deferredChatNotifications.delete(key);
      events.push(saved.event);
      deferred ||= saved.deferNotification;
    }
    if (!events.length) return;
    const notification = await handleRealtimeEvents(events, { notificationOnly: true, deferNotification: deferred,
      previousNotification: deferred ? realtime.catchupNotification : null });
    if (deferred && notification) {
      realtime.catchupNotification = notification;
      if (!realtime.realtimeCatchingUp && !realtime.catchupNotificationTimer) realtime.catchupNotificationTimer = window.setTimeout(flushCatchupNotification, 2500);
    }
  };

  // Startup registration and manual changes must not overwrite each other.
  let notificationOperation = Promise.resolve();
  const runNotificationOperation = (operation) => {
    const pending = notificationOperation.then(operation, operation);
    notificationOperation = pending.catch(() => {});
    return pending;
  };
  let notificationToggleBusy = false;
  const toggleDeviceNotifications = async () => {
    if (notificationToggleBusy || !['enabled', 'disabled'].includes(notificationDeviceState)) return;
    const previousState = notificationDeviceState;
    ++notificationDeviceRequest;
    notificationToggleBusy = true;
    renderNotificationDeviceState('loading');
    notificationToggle.textContent = previousState === 'enabled' ? tr('Выключаем…', 'Disabling…') : tr('Включаем…', 'Enabling…');
    notificationStatusTitle.textContent = notificationToggle.textContent;
    notificationStatusCopy.textContent = tr('Дождитесь завершения операции.', 'Please wait for the operation to finish.');
    let resultState = previousState;
    let failureMessage = '';
    try {
      const changed = await runNotificationOperation(() => previousState === 'enabled' ? disablePushSubscription() : syncPushSubscription(true));
      resultState = previousState === 'enabled' || changed === false ? 'disabled' : 'enabled';
    } catch (error) {
      failureMessage = error.message;
      showToast(error.message);
    } finally {
      notificationToggleBusy = false;
      renderNotificationDeviceState(resultState);
      if (failureMessage) notificationStatusCopy.textContent = failureMessage;
    }
  };

  const refreshNotificationDeviceState = async (config = null, isCurrent = () => true) => {
    if (nativeNotificationsSupported()) {
      const pushConfig = config || await requestNotificationJson('/api/push/config');
      if (!isCurrent()) return;
      notificationDeviceChannel = nativeFcmSupported() ? 'fcm' : 'native';
      if (nativeFcmSupported() && !pushConfig.native_android_enabled) {
        backgroundPushEnabled = false;
        renderNotificationDeviceState('unavailable');
        return;
      }
      const permission = await nativeNotificationPermission(false);
      if (!isCurrent()) return;
      if (permission === 'denied') { backgroundPushEnabled = false; renderNotificationDeviceState('denied'); return; }
      if (nativeFcmSupported() && !nativeFcmCanPost()) {
        backgroundPushEnabled = false;
        renderNotificationDeviceState('denied');
        return;
      }
      const registered = !nativeFcmSupported() || Boolean(storedNativeFcmToken());
      const enabled = permission === 'granted' && !nativeNotificationsOptedOut() && registered;
      backgroundPushEnabled = enabled;
      renderNotificationDeviceState(enabled ? 'enabled' : 'disabled');
      return;
    }
    if (document.documentElement.dataset.appShell === 'native') {
      backgroundPushEnabled = false;
      renderNotificationDeviceState('unsupported');
      notificationStatusCopy.textContent = tr('Эта оболочка не предоставляет системные уведомления. Установите новую версию приложения со страницы загрузки.', 'This shell has no native notification bridge. Install the latest app from Downloads.');
      return;
    }
    notificationDeviceChannel = 'web';
    if (!pushSupported()) { backgroundPushEnabled = false; renderNotificationDeviceState('unsupported'); return; }
    const pushConfig = config || await requestNotificationJson('/api/push/config');
    if (!isCurrent()) return;
    if (!pushConfig.enabled || !pushConfig.public_key) { backgroundPushEnabled = false; renderNotificationDeviceState('unavailable'); return; }
    if (Notification.permission === 'denied') { backgroundPushEnabled = false; renderNotificationDeviceState('denied'); return; }
    const subscription = await currentPushSubscription();
    if (!isCurrent()) return;
    const enabled = Boolean(subscription && pushKeyMatches(subscription, pushConfig.public_key));
    backgroundPushEnabled = enabled;
    renderNotificationDeviceState(enabled ? 'enabled' : 'disabled');
  };

  let notificationSettingsRequest = 0;
  let notificationDeviceRequest = 0;
  let notificationPreferencesReady = false;
  let notificationSettingsChatId = null;
  const loadNotificationPreferences = async () => {
    const generation = ++notificationSettingsRequest;
    notificationPreferencesReady = false;
    const status = notificationSettingsForm.querySelector('[data-notification-settings-status]');
    const retry = notificationSettingsForm.querySelector('[data-action="retry-notification-settings"]');
    const submit = notificationSettingsForm.querySelector('[data-save-notification-settings]');
    submit.disabled = true;
    notificationSettingsForm.querySelectorAll('fieldset').forEach((field) => { field.disabled = true; });
    status.textContent = tr('Загружаем настройки…', 'Loading settings…');
    retry.textContent = tr('Повторить загрузку настроек', 'Retry loading settings');
    retry.hidden = true;
    try {
      const preferences = await requestNotificationJson(`/api/notifications/settings${notificationSettingsChatId ? `?chat_id=${notificationSettingsChatId}` : ''}`);
      if (generation !== notificationSettingsRequest) return;
      if (!preferences.settings.timezone || preferences.settings.timezone === 'UTC') {
        preferences.settings.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      }
      renderNotificationPreferences(preferences);
      notificationPreferencesReady = true;
      status.textContent = '';
      notificationSettingsForm.querySelectorAll('fieldset').forEach((field) => { field.disabled = false; });
      submit.disabled = false;
    } catch (error) {
      if (generation !== notificationSettingsRequest) return;
      status.textContent = error.message;
      retry.hidden = false;
    }
  };

  const openNotificationSettings = async () => {
    profilePopover.hidden = true;
    if (notificationToggleBusy) { if (!notificationsDialog.open) openAppDialog(notificationsDialog); return; }
    const generation = ++notificationDeviceRequest;
    notificationSettingsChatId = activeChatId;
    renderNotificationDeviceState('loading');
    if (!notificationsDialog.open) openAppDialog(notificationsDialog);
    void loadNotificationPreferences();
    try {
      await refreshNotificationDeviceState(null, () => generation === notificationDeviceRequest);
    } catch (error) {
      if (generation !== notificationDeviceRequest) return;
      renderNotificationDeviceState('error');
      notificationStatusCopy.textContent = error.message;
    }
  };

  let notificationRefreshPending = false;
  const refreshOpenNotificationStatus = async () => {
    if (!notificationsDialog.open || notificationToggleBusy || notificationRefreshPending) return;
    notificationRefreshPending = true;
    const generation = ++notificationDeviceRequest;
    const current = () => generation === notificationDeviceRequest && notificationsDialog.open && !notificationToggleBusy;
    try { await runNotificationOperation(() => refreshNotificationDeviceState(null, current)); }
    catch (error) { if (current()) { renderNotificationDeviceState('error'); notificationStatusCopy.textContent = error.message; } }
    finally { notificationRefreshPending = false; }
  };

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data?.type === 'takt-open-chat' && event.data.chat_id) {
        void navigateToChat(Number(event.data.chat_id));
      } else if (event.data?.type === 'takt-push') {
        if (event.data.payload?.badge_count !== undefined) void syncAppBadge(event.data.payload.badge_count);
        void poll();
      }
    });
  }

  const { formatTime, calendarDateKey, formatConversationDate } = window.TaktDateFormatting({ getLocale: () => currentLocale, tr });

  const { formatPresence, activeRemoteTypers, refreshHeaderStatus, settleRemoteTyping, scheduleTypingExpiry, syncOpenChatChrome } =
    window.TaktConversationPresence({
      app, chatPanel, headerAvatar, headerName, headerStatus, profileTrigger, typingIndicatorLabel, headerMenu,
      remoteTypingByChat, tr, formatTime, setAvatar, getLocale: () => currentLocale,
      getState: () => serverState, getChatId: () => activeChatId, getView: () => currentView,
      syncChatCardStatus: (id) => syncChatCardStatus(id), syncVisibleChatCardStatuses: () => syncVisibleChatCardStatuses(),
      conversationCanMarkRead, closeReadInboxItems: (...args) => closeReadInboxItems(...args),
      syncAppBadge: () => syncAppBadge(), syncTabNotification, syncFeedNotificationControl: (chat) => syncFeedNotificationControl(chat),
    });

  const formatSize = (bytes) => {
    if (!Number.isFinite(bytes)) return '';
    if (bytes < 1024) return `${bytes} ${tr('Б', 'B')}`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} ${tr('КБ', 'KB')}`;
    return `${(bytes / 1024 / 1024).toFixed(1)} ${tr('МБ', 'MB')}`;
  };

  const {
    appendHotsText, hasHotsEmoji, heroStickerBlob, mediaFavoriteKey, favoriteItem, favoriteItemFromControl,
    syncFavoriteButtons, getFavoriteMedia, viewerFavoriteItem, loadFavoriteMedia, toggleMediaFavorite, setMediaFavoritesAccount,
    renderMediaPicker, openMediaPicker, handleMediaPickerClick, handleMediaPickerKey, bindMediaPicker,
  } = window.TaktMediaPicker({
    app, mediaPicker, mediaSearch, mediaResults, mediaTabs, emojiCategories, stickerSources, giphyAttribution,
    messageInput, messageMenu, attachmentPopover, mediaViewer, mediaViewerFavorite, mobileLayoutPreference, motionPreference,
    getLocale: () => currentLocale, getState: () => serverState, getChatId: () => activeChatId,
    getMenuMessage: () => menuMessage, getViewerItem: () => getViewerItem(),
    make, tr, iconMarkup, showToast, requestJson, enqueueOutboxItem,
    dismissMobileKeyboard, showPopover, hidePopover,
  });

  const formatReminder = (value) => {
    if (!value) return '';
    if (value.startsWith('next-session:')) return tr('при следующем открытии Такта', 'when Takt opens again');
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat(currentLocale, {
      day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
    }).format(date);
  };

  const reminderFromOption = (option) => {
    const now = new Date();
    const label = option.querySelector('strong')?.textContent || tr('позже', 'later');
    if (option.dataset.laterNextSession === 'true') {
      return { label, remindAt: `next-session:${now.toISOString()}` };
    }
    const target = new Date(now);
    if (option.dataset.laterMinutes) {
      target.setMinutes(target.getMinutes() + Number(option.dataset.laterMinutes));
    } else if (option.dataset.laterTime === 'evening') {
      target.setHours(19, 0, 0, 0);
      if (target <= now) target.setDate(target.getDate() + 1);
    } else if (option.dataset.laterTime === 'tomorrow') {
      target.setDate(target.getDate() + 1);
      target.setHours(9, 0, 0, 0);
    } else {
      return null;
    }
    return { label, remindAt: target.toISOString() };
  };

  const showAuth = () => {
    ++startupViewGeneration;
    cancelStartupJson();
    stateCommittedSequence = ++stateRequestSequence;
    startupCache?.clear(serverState?.current_user?.id ?? null);
    if (cachedStartupPending) {
      cachedStartupPending = false;
      serverState = null;
      activeChatId = null;
      ++chatRequestToken;
      clearConversationViewCache(); conversationCache.clear(); resetConversationCacheOwner();
      renderNoActiveChat();
    }
    accountSecurityUI?.reset();
    composerSizing.clear();
    writeComposerJournal.last = null;
    cancelVoiceRecording();
    if (typeof disputeAnalysis !== 'undefined') disputeAnalysis?.close();
    outboxSessionPaused = true;
    app.classList.add('is-locked');
    if (!authDialog.open) openAppDialog(authDialog);
    completeInitialBoot();
  };

  const hideAuth = () => {
    app.classList.remove('is-locked');
    composerSizing.schedule();
    if (authDialog.open) authDialog.close();
    authError.hidden = true;
    window.TaktNativeAppState?.persistSession?.();
  };

  const handleStartupFailure = (error) => {
    // Only the session endpoint or an actual 401 may ask for credentials.
    // Network/storage failures must not masquerade as a signed-out session.
    if (authDialog.open) return;
    console.error('Takt startup failed', error);
    if (cachedStartupPending && serverState?.current_user) {
      completeInitialBoot();
      syncStartupConnection();
      return;
    }
    beginInitialBoot();
    const message = document.createElement('p');
    const genericMessage = tr('Не удалось загрузить приложение. Проверьте подключение и повторите попытку.', 'Could not load the app. Check your connection and try again.');
    const nativeReason = document.documentElement?.dataset?.appShell === 'native' && error instanceof Error
      ? String(error.message || '').trim().slice(0, 240)
      : '';
    message.textContent = nativeReason ? `${genericMessage} ${nativeReason}` : genericMessage;
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.dataset.action = 'retry-startup';
    retry.textContent = tr('Повторить', 'Retry');
    bootScreen?.replaceChildren(message, retry);
  };

  const setAuthMode = (mode) => {
    if (mode !== authMode && (mode === 'recover' || authMode === 'recover')) authForm.elements.password.value = '';
    authMode = mode;
    authForm.querySelectorAll('[data-auth-mode]').forEach((button) => button.classList.toggle('is-active', button.dataset.authMode === mode));
    app.querySelector('#auth-title').textContent = mode === 'recover' ? tr('Восстановить доступ', 'Recover account') : mode === 'register' ? tr('Создать аккаунт', 'Create account') : tr('Войти в Такт', 'Sign in to Takt');
    app.querySelector('[data-auth-name]').hidden = mode !== 'register';
    app.querySelector('[data-auth-submit]').textContent = mode === 'recover' ? tr('Восстановить и войти', 'Recover and sign in') : mode === 'register' ? tr('Создать аккаунт', 'Create account') : tr('Войти', 'Sign in');
    authForm.elements.password.autocomplete = mode === 'login' ? 'current-password' : 'new-password';
    const recovery = mode === 'recover';
    app.querySelector('[data-auth-recovery]').hidden = !recovery;
    app.querySelector('[data-auth-recover-link]').hidden = recovery || hostedAuth;
    app.querySelector('[data-auth-password-label]').textContent = recovery ? tr('Новый пароль', 'New password') : tr('Пароль', 'Password');
    authForm.elements.recovery_code.disabled = !recovery;
    authForm.elements.recovery_code.required = recovery;
    if (!recovery) authForm.elements.recovery_code.value = '';
    authForm.scrollTop = 0;
    authError.hidden = true;
  };

  const syncStartupConnection = () => renderConnectionState(navigator.onLine === false ? 'offline' : 'unavailable');
  const restoreCachedStartup = async () => {
    const generation = startupViewGeneration;
    const state = await startupCache?.load();
    if (!state || serverState || authDialog.open || generation !== startupViewGeneration) return false;
    serverState = window.taktNativeNormalizeApiUrls?.(state) || state;
    cachedStartupPending = true;
    cachedStartupLocalReady = false;
    outboxSessionPaused = true;
    syncCurrentUserUI(serverState.current_user);
    switchView(currentView);
    syncAttentionIndicator(); syncTabNotification();
    renderNoActiveChat();
    const viewport = readConversationViewport(state.current_user.id);
    if (viewport && state.chats.some((chat) => Number(chat.id) === Number(viewport.chatId))) {
      activeChatId = Number(viewport.chatId); pendingConversationViewport = viewport;
    }
    completeInitialBoot();
    syncStartupConnection();
    const current = () => cachedStartupPending && generation === startupViewGeneration
      && Number(serverState?.current_user?.id) === Number(state.current_user.id);
    const drafts = Promise.all([restoreOutbox(), restoreComposerDrafts()]).then(() => null, (error) => error);
    await waitForClientOperation(hydrateConversationCache(state.current_user.id, state.chats, { priorityChatId: Number(activeChatId) || 0 }));
    if (!current()) return false;
    if (activeChatId) void openChat(activeChatId, false, !window.matchMedia('(max-width: 820px)').matches).catch(() => {});
    const error = await waitForClientOperation(drafts);
    if (error) throw error;
    if (!current()) return false;
    cachedStartupLocalReady = true;
    if (activeChatId) applyDraft(activeChatId);
    syncComposerState();
    return true;
  };

  const establishFrontendSession = async () => {
    const sessionData = await requestStartupJson('/api/session');
    hostedAuth = Boolean(sessionData.hosted_auth);
    app.querySelector('[data-action="account-security"]').hidden = hostedAuth;
    app.querySelector('[data-auth-recover-link]').hidden = hostedAuth || authMode === 'recover';
    if (demoAuth) demoAuth.hidden = !sessionData.demo_available;
    if (!sessionData.authenticated) {
      csrfToken = '';
      if (sessionData.session_revoked) {
        if (!hostedAuth) setAuthMode('login');
        app.querySelector('[data-renew-session]').hidden = !hostedAuth;
        app.querySelector('[data-auth-submit]').hidden = hostedAuth;
        authError.textContent = tr('Этот сеанс завершён. Войдите заново, чтобы продолжить.', 'This session was ended. Sign in again to continue.');
        authError.hidden = false;
      }
      showAuth();
      return false;
    }
    csrfToken = sessionData.csrf_token || '';
    app.querySelector('[data-renew-session]').hidden = true;
    app.querySelector('[data-auth-submit]').hidden = false;
    hideAuth();
    return true;
  };

  const syncAttentionIndicator = (count = (serverState?.inbox || []).filter((item) => item.status === 'active').length) => {
    app.querySelectorAll('[data-attention-badge]').forEach((badge) => {
      badge.textContent = String(count);
      badge.hidden = count === 0;
    });
  };

  const closeReadInboxItems = (chatId, readThrough) => {
    for (const item of serverState?.inbox || []) {
      if (item.chat_id === chatId && item.status === 'active' && Number(item.message_id || 0) <= readThrough) item.status = 'done';
    }
    syncAttentionIndicator();
  };

  const { renderInbox } = window.TaktInboxList({
    app, list, attention, filterRow, caughtUp, getState: () => serverState,
    getInboxFilter: () => currentInboxFilter, getActiveChatId: () => activeChatId,
    make, tr, formatTime, formatReminder, messageSummaryText, iconMarkup,
    captureListAvatars, reuseListAvatar, syncAttentionIndicator,
  });

  const { renderChats, renderSpaces, renderFeeds, renderCalls, syncChatCardStatus, syncVisibleChatCardStatuses, setFeedShownInChats, subscribeFeed } = window.TaktConversationList({
    list, getState: () => serverState, getCurrentView: () => currentView, getLocale: () => currentLocale,
    getNavigationEpoch: () => historyNavigationEpoch, getActiveChatId: () => activeChatId,
    make, makeAvatar, tr, formatTime, formatPresence, activeRemoteTypers, iconMarkup, chatCardMediaPreview,
    captureListAvatars, reuseListAvatar, syncAttentionIndicator, requestJson, showToast,
    loadState: (renderCurrent) => loadState(renderCurrent), navigateToChat: (chatId) => navigateToChat(chatId),
  });

  const syncNavigationSemantics = () => {
    const settingsOpen = mobileLayoutPreference.matches && (!profilePopover.hidden || settingsDialog.open);
    const update = (button, active) => {
      if (!button) return;
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    };
    app.querySelectorAll('[data-view]').forEach(button => update(button,
      !settingsOpen && !pinterestActive && button.dataset.view === currentView));
    update(app.querySelector('.mobile-settings-button'), settingsOpen);
    update(pinterestEntry, pinterestActive && !settingsOpen);
  };

  const switchView = (view) => {
    const viewChanged = currentView !== view;
    currentView = view;
    listHeader.dataset.listView = view;
    app.querySelectorAll('[data-view]').forEach((button) => button.classList.toggle('is-active', !pinterestActive && button.dataset.view === view));
    syncNavigationSemantics();
    const views = staticViews();
    app.querySelector('.list-panel').setAttribute('aria-label', view === 'inbox' ? tr('Входящие', 'Inbox') : view === 'chats' ? tr('Чаты', 'Chats') : views[view]?.title || tr('Раздел', 'Section'));
    if (view === 'inbox') {
      title.textContent = tr('Входящие', 'Inbox'); eyebrow.textContent = tr('Новые сообщения', 'New messages');
      renderInbox();
    } else if (view === 'chats') {
      title.textContent = tr('Чаты', 'Chats'); eyebrow.textContent = tr('Все разговоры', 'All conversations');
      attention.hidden = true; filterRow.hidden = true; caughtUp.hidden = true; renderChats();
    } else if (view === 'spaces') {
      title.textContent = views.spaces.title; eyebrow.textContent = views.spaces.eyebrow;
      attention.hidden = true; filterRow.hidden = true; caughtUp.hidden = true; renderSpaces();
    } else if (view === 'feeds') {
      title.textContent = views.feeds.title; eyebrow.textContent = views.feeds.eyebrow;
      attention.hidden = true; filterRow.hidden = true; caughtUp.hidden = true; renderFeeds();
    } else {
      title.textContent = views[view].title; eyebrow.textContent = views[view].eyebrow;
      attention.hidden = true; filterRow.hidden = true; caughtUp.hidden = true; renderCalls();
    }
    if (viewChanged) {
      animateCollection(list);
      playMotion(listHeader.firstElementChild, [
        { opacity: .55, transform: 'translateY(3px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ], { duration: 160 });
    }
  };

  const { attachmentUploadState, concealedSpoiler, applyMediaSpoiler, messageAttachment,
    messageAttachmentAlbum, providerMedia, retainMessageMedia } = window.TaktMessageMedia({
    make, tr, iconMarkup, getLocale: () => currentLocale, formatSize, mediaPreviewLayoutCache, revealedSpoilers,
    mediaDimensionKey, knownMediaDimensions, learnMediaDimensions, previewableAttachmentKind,
    attachmentViewUrl, attachmentPreviewUrl, attachmentPlaybackUrl, imageAttachmentType, attachmentPreviewImage,
    mediaFullObserver, loadFullMediaImage, releaseObservedMedia, motionPreference, mediaFavoriteKey, syncFavoriteButtons,
    downloadViewerMedia: (...args) => downloadViewerMedia(...args),
    messageAuthorKey: (message) => messageAuthorKey(message),
  });

  const { mediaItemsIn, mediaItemsInConversation } = window.TaktMediaGallery({
    messageArea, getMessages: () => conversationWindows.get(Number(activeChatId))?.messages, tr,
    previewableAttachmentKind, concealedSpoiler, attachmentPlaybackUrl, attachmentViewUrl, attachmentPreviewUrl, imageAttachmentType,
    mediaFavoriteKey: (media) => mediaFavoriteKey(media),
  });

  const {
    openMediaViewer, openStandaloneMedia, navigateMediaViewer, closeMediaViewer, getViewerItem, getViewerSource,
    toggleViewerVideoPlayback, toggleViewerMute, retryViewerVideo, openViewerVideoFullscreen,
    downloadViewerMedia, streamNativeVideoSource, fetchMacVideoBlobSource, createViewerVideoPlayback, syncVideoQualitySelect,
  } = window.TaktMediaViewer({
    mediaViewer, mediaViewerFavorite, motionPreference, mobileLayoutPreference, packagedAndroid, packagedMac,
    tr, make, showToast, playMotion, motionValue, easingValue, requestJson, waitForClientOperation,
    loadImageSource, isAvatarImage, isNativeApiResource, formatSize, heroStickerBlob, syncFavoriteButtons,
    mediaItemsIn, mediaItemsInConversation, openAppDialog, syncCosmosAnimation,
    stopInlinePlayback: () => stopInlinePlayback(),
  });

  const attachmentContentSignature = (attachment) => {
    if (!attachment) return attachment;
    // Geometry and upload progress are mutable presentation state. Rebuilding
    // the media subtree for every progress event visibly flashes images/video.
    const { width, height, upload_state, upload_progress, ...content } = attachment;
    return content;
  };

  const { safeMessageUrl, extractMessageLinks, firstMessageUrl, replyLinkPresentation, safeInlineVideoUrl,
    youtubeVideoId, youtubeEmbedUrl } = window.TaktMessageLinks({ tr, packagedDesktop, isNativeApiResource, nativeShellDetected });

  const hasSelectedTextWithin = (element) => {
    const selection = window.getSelection?.();
    if (!element || !selection || selection.isCollapsed) return false;
    try { if (!selection.toString()) return false; } catch { return false; }
    for (let index = 0; index < selection.rangeCount; index += 1) {
      try {
        const range = selection.getRangeAt(index);
        if (element.contains(range.commonAncestorContainer)
          || range.intersectsNode?.(element)) return true;
      } catch {}
    }
    return false;
  };

  const clearMobileMessageSelection = () => {
    if (!mobileLayoutPreference.matches) return;
    const selection = window.getSelection?.();
    if (selection && !selection.isCollapsed) selection.removeAllRanges();
  };

  const handleExternalMessageLink = (event) => {
    if (event.defaultPrevented || (event.button !== undefined && ![0, 1].includes(event.button))) return;
    const link = event.target.closest?.('a.message-link, a.message-link-preview, .shared-links a, a.settings-download-link');
    if (!link || link.hasAttribute('download')) return;
    if (typeof hasSelectedTextWithin === 'function' && hasSelectedTextWithin(link.closest?.('.message-row') || link)) return;
    const invoke = window.__TAURI__?.core?.invoke;
    if (typeof invoke !== 'function') return; // Browser links retain normal navigation and modifiers.
    event.preventDefault();
    const url = safeMessageUrl(link.href);
    if (!url || url.username || url.password) { showToast(tr('Эту ссылку открыть нельзя', 'This link cannot be opened')); return; }
    const isDownloadLink = link.matches?.('a.settings-download-link') === true;
    const controller = isDownloadLink ? new AbortController() : null;
    let openingBrowser = false;
    const prepare = isDownloadLink
      ? requestJson('/api/downloads/link', { method: 'POST', body: '{}', signal: controller.signal }).then((grant) => {
          if (typeof grant.token !== 'string' || !grant.token) throw new Error(tr('Не удалось создать ссылку', 'Could not create a link'));
          url.pathname = '/downloads';
          url.hash = grant.token;
          return url.href;
        })
      : Promise.resolve(url.href);
    void waitForClientOperation(prepare.then((externalUrl) => {
      openingBrowser = true;
      return invoke('open_external_url', { url: externalUrl });
    }), 8000, () => controller?.abort())
      .catch((error) => {
        const unsupported = openingBrowser && /not found|unknown command|not allowed|not permitted/i.test(String(error?.message || error));
        showToast(unsupported
          ? tr('Для открытия ссылок обновите приложение «Такт» до 0.8.6 или новее.', 'Update the Takt app to 0.8.6 or newer to open links.')
          : isDownloadLink
            ? tr('Не удалось открыть страницу скачивания. Проверьте соединение и попробуйте ещё раз.', 'Could not open the download page. Check your connection and retry.')
            : tr('Не удалось открыть браузер. Попробуйте ещё раз или скопируйте ссылку.', 'Could not open the browser. Retry or copy the link.'));
      });
  };

  const { youtubePreviewTitle, loadYoutubePreview, messageLinkPreview } = window.TaktLinkPreviews({
    firstMessageUrl, youtubeVideoId, requestJson, loadImageSource, make, tr, messageArea,
  });

  const youtubeDialog = app.querySelector('[data-youtube-dialog]');
  const youtubePlayer = app.querySelector('[data-youtube-player]');
  const youtubePlay = app.querySelector('[data-youtube-play]');
  const youtubeExternal = app.querySelector('[data-youtube-external]');
  const youtubeHint = app.querySelector('[data-youtube-hint]');
  const youtubeRemember = app.querySelector('[data-youtube-remember]');
  const youtubePreference = app.querySelector('[data-youtube-preference]');
  const youtubeTools = app.querySelector('[data-youtube-tools]');
  const youtubeComments = app.querySelector('[data-youtube-comments]');
  const youtubeFullscreen = app.querySelector('[data-youtube-fullscreen]');
  const youtubeSettings = app.querySelector('[data-youtube-settings-dialog]');
  const youtubeSetting = app.querySelector('[data-youtube-setting]');
  const youtubeSettingsStatus = app.querySelector('[data-youtube-settings-status]');
  const readYoutubeChoice = () => {
    try { const value = localStorage.getItem('takt-youtube-opening'); return ['inline', 'external'].includes(value) ? value : 'ask'; }
    catch { return 'ask'; }
  };
  const saveYoutubeChoice = (value, status = youtubeHint) => {
    try { localStorage.setItem('takt-youtube-opening', value); return true; }
    catch { status.textContent = tr('Не удалось запомнить выбор на этом устройстве.', 'Could not save the preference on this device.'); return false; }
  };
  youtubeSetting.addEventListener('change', () => {
    youtubeSettingsStatus.textContent = '';
    if (!saveYoutubeChoice(youtubeSetting.value, youtubeSettingsStatus)) youtubeSetting.value = readYoutubeChoice();
  });
  let selectedYoutubeUrl = null;

  const youtubeFullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement || null;
  const syncYoutubeFullscreenButton = () => {
    const expanded = youtubeDialog.classList.contains('is-app-fullscreen') || Boolean(youtubeFullscreenElement());
    youtubeFullscreen.textContent = expanded ? tr('Свернуть', 'Collapse') : tr('На весь экран', 'Fullscreen');
    youtubeFullscreen.setAttribute('aria-label', expanded ? tr('Свернуть видео', 'Collapse video') : tr('Развернуть видео', 'Expand video'));
  };
  const setYoutubeAppFullscreen = (expanded) => {
    youtubeDialog.classList.toggle('is-app-fullscreen', expanded);
    document.body.classList.toggle('youtube-app-fullscreen-open', expanded);
    syncYoutubeFullscreenButton();
  };
  const clearYoutubePlayer = () => {
    setYoutubeAppFullscreen(false);
    youtubePlayer.replaceChildren();
    youtubePlayer.hidden = true;
    youtubeTools.hidden = true;
    youtubeDialog.classList.remove('is-playing', 'is-short', 'has-open-error');
  };

  const { playYoutubeCard, stopInlinePlayback, closeInlineVideoFullscreen } = window.TaktInlineVideo({
    app, messageArea, mobileLayoutPreference, packagedAndroid, packagedMac, make, tr, iconMarkup, isNativeApiResource,
    safeMessageUrl, youtubeVideoId, youtubeEmbedUrl, youtubePreviewTitle, createViewerVideoPlayback, syncVideoQualitySelect,
    fetchMacVideoBlobSource, streamNativeVideoSource, releaseConversationEnd, openMediaViewer, openViewerVideoFullscreen,
    downloadViewerMedia, getChatId: () => activeChatId,
  });

  const handleYoutubeMessageLink = (event) => {
    if (event.defaultPrevented || (event.button !== undefined && event.button !== 0) || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.('a.message-link, a.message-link-preview, .shared-links a');
    if (!link || link.hasAttribute('download') || link.hasAttribute('data-youtube-external')) return;
    if (typeof hasSelectedTextWithin === 'function' && hasSelectedTextWithin(link.closest?.('.message-row') || link)) return;
    const url = safeMessageUrl(link.href);
    if (url && /\.(mp4|webm|ogv|mov|m4v)$/i.test(url.pathname) && link.closest?.('.message-row')) {
      event.preventDefault(); clearYoutubePlayer();
      const card = link.matches?.('.message-link-preview') ? link : link.closest('.message-bubble')?.querySelector('.message-link-preview') || link;
      playYoutubeCard(card, url, true);
      return;
    }
    if (!youtubeVideoId(url)) return;
    const titleOpensExternally = Boolean(event.target.closest?.('.youtube-preview-title'));
    if (packagedAndroid || titleOpensExternally) {
      const invoke = window.__TAURI__?.core?.invoke;
      if (typeof invoke !== 'function') return; // Browser keeps native link navigation.
      event.preventDefault();
      clearYoutubePlayer();
      stopInlinePlayback();
      void waitForClientOperation(invoke('open_external_url', { url: url.href }), 8000)
        .catch(() => showToast(tr('Не удалось открыть YouTube. Проверьте приложение и повторите попытку.', 'Could not open YouTube. Check the app and retry.')));
      return;
    }
    if (readYoutubeChoice() === 'external') return;
    event.preventDefault();
    clearYoutubePlayer();
    if (link.matches?.('.message-link-preview') && link.closest('.message-row')) {
      playYoutubeCard(link, url);
      return;
    }
    stopInlinePlayback();
    selectedYoutubeUrl = url;
    youtubeExternal.href = url.href;
    youtubeComments.href = `https://www.youtube.com/watch?v=${youtubeVideoId(url)}`;
    youtubePlay.hidden = false;
    youtubeRemember.checked = false;
    youtubePreference.hidden = false;
    youtubeHint.textContent = '';
    openAppDialog(youtubeDialog);
    if (readYoutubeChoice() === 'inline') playYoutube();
  };

  const playYoutube = () => {
    if (!youtubeDialog.open || !selectedYoutubeUrl || youtubePlayer.childElementCount) return;
    const src = youtubeEmbedUrl(selectedYoutubeUrl);
    if (!src) return;
    const frame = make('iframe');
    frame.title = tr('Видеоплеер YouTube', 'YouTube video player');
    frame.referrerPolicy = 'strict-origin';
    frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
    frame.allowFullscreen = true;
    frame.src = src;
    youtubePlayer.append(frame);
    youtubePlayer.hidden = false;
    youtubePlay.hidden = true;
    youtubeTools.hidden = false;
    youtubePreference.hidden = true;
    youtubeDialog.classList.add('is-playing');
    youtubeDialog.classList.toggle('is-short', selectedYoutubeUrl.pathname.startsWith('/shorts/'));
    if (mobileLayoutPreference.matches) setYoutubeAppFullscreen(true);
    youtubeHint.textContent = tr('Управление воспроизведением — в плеере. Комментарии и канал — на YouTube.', 'Playback controls are in the player. Comments and the channel are on YouTube.');
    if (youtubeRemember.checked) saveYoutubeChoice('inline');
  };
  youtubePlay.addEventListener('click', playYoutube);
  const openYoutubeExternal = (event) => {
    if (event.defaultPrevented || (event.button !== undefined && ![0, 1].includes(event.button))) return;
    const link = event.currentTarget;
    const url = safeMessageUrl(link.href);
    if (!url) { event.preventDefault(); return; }
    youtubeHint.textContent = '';
    const remember = !youtubePreference.hidden && youtubeRemember.checked;
    const invoke = window.__TAURI__?.core?.invoke;
    if (typeof invoke !== 'function') {
      if (remember) saveYoutubeChoice('external');
      return; // Keep the browser's synchronous link activation.
    }
    event.preventDefault();
    const failure = (error) => {
      if (!youtubeDialog.open || selectedYoutubeUrl?.href !== activeUrl) return;
      youtubeDialog.classList.add('has-open-error');
      youtubeTools.hidden = false;
      youtubeHint.textContent = /not found|unknown command|not allowed|not permitted/i.test(String(error?.message || error))
        ? tr('Открытие браузера требует оболочки Такта 0.8.6 или новее. Пока можно скопировать ссылку.', 'Opening a browser requires Takt 0.8.6 or newer. You can copy the link instead.')
        : tr('Браузер не открылся. Повторите попытку или скопируйте ссылку.', 'The browser did not open. Retry or copy the link.');
    };
    const activeUrl = selectedYoutubeUrl?.href;
    // Handle this dialog directly; report errors inside the modal, above its backdrop.
    void waitForClientOperation(Promise.resolve().then(() => invoke('open_external_url', { url: url.href })), 8000)
      .then(() => { if (remember) saveYoutubeChoice('external'); }).catch(failure);
  };
  youtubeExternal.addEventListener('click', openYoutubeExternal);
  youtubeExternal.addEventListener('auxclick', openYoutubeExternal);
  youtubeComments.addEventListener('click', openYoutubeExternal);
  youtubeComments.addEventListener('auxclick', openYoutubeExternal);
  app.querySelector('[data-youtube-copy]').addEventListener('click', () => {
    if (!selectedYoutubeUrl) return;
    void navigator.clipboard.writeText(selectedYoutubeUrl.href).then(() => {
      youtubeHint.textContent = tr('Ссылка скопирована', 'Link copied');
    }).catch(() => { youtubeHint.textContent = tr('Не удалось скопировать ссылку.', 'Could not copy the link.'); });
  });
  youtubeFullscreen.addEventListener('click', async () => {
    const frame = youtubePlayer.querySelector('iframe');
    if (!frame) return;
    if (youtubeDialog.classList.contains('is-app-fullscreen')) { setYoutubeAppFullscreen(false); return; }
    if (mobileLayoutPreference.matches) { setYoutubeAppFullscreen(true); return; }
    const activeFullscreen = youtubeFullscreenElement();
    if (activeFullscreen) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (exit) await Promise.resolve(exit.call(document)).catch(() => {});
      syncYoutubeFullscreenButton();
      return;
    }
    const request = youtubePlayer.requestFullscreen || youtubePlayer.webkitRequestFullscreen;
    if (request) {
      try {
        await Promise.race([
          Promise.resolve(request.call(youtubePlayer)),
          new Promise((_, reject) => window.setTimeout(() => reject(new Error('fullscreen-timeout')), 900)),
        ]);
        if (youtubeFullscreenElement()) { syncYoutubeFullscreenButton(); return; }
      } catch { /* Fall back to the application fullscreen surface. */ }
    }
    setYoutubeAppFullscreen(true);
  });
  document.addEventListener('fullscreenchange', syncYoutubeFullscreenButton);
  document.addEventListener('webkitfullscreenchange', syncYoutubeFullscreenButton);
  youtubeDialog.addEventListener('close', () => {
    if (youtubeDialog.open) return;
    clearYoutubePlayer();
    selectedYoutubeUrl = null;
    youtubeExternal.removeAttribute('href');
    youtubeComments.removeAttribute('href');
  });
  const suspendYoutubePlayback = () => {
    stopInlinePlayback();
    if (!youtubePlayer.childElementCount) return;
    clearYoutubePlayer();
    youtubePlay.hidden = false;
    youtubeHint.textContent = tr('Просмотр остановлен. Нажмите «Смотреть в Такте», чтобы запустить снова.', 'Playback stopped. Choose Watch in Takt to start again.');
  };

  const messageBodyElement = (body) => {
    const paragraph = make('p', 'message-body');
    if (globalThis.TaktTextFormatting) return globalThis.TaktTextFormatting.render(paragraph, body, (target, text) => {
      let cursor = 0;
      for (const match of extractMessageLinks(text)) {
        appendHotsText(target, text.slice(cursor, match.index));
        const link = make('a', 'message-link', match.text); link.href = match.href; link.target = '_blank'; link.rel = 'noopener noreferrer';
        target.append(link); cursor = match.end;
      }
      appendHotsText(target, text.slice(cursor));
    });
    const value = String(body || '');
    let cursor = 0;
    for (const match of extractMessageLinks(value)) {
      if (match.index > cursor) {
        const text = value.slice(cursor, match.index);
        if (text.includes(':hots_')) appendHotsText(paragraph, text); else paragraph.append(document.createTextNode(text));
      }
      const link = make('a', 'message-link', match.text);
      link.href = match.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.setAttribute('aria-label', `${tr('Открыть ссылку', 'Open link')}: ${match.text}`);
      paragraph.append(link);
      cursor = match.end;
    }
    if (cursor < value.length) {
      const text = value.slice(cursor);
      if (text.includes(':hots_')) appendHotsText(paragraph, text); else paragraph.append(document.createTextNode(text));
    }
    return paragraph;
  };

  const messageSignature = (message) => JSON.stringify({
    id: message.id, body: message.body, kind: message.kind, mine: message.mine,
    sender_id: message.sender_id, sender: message.sender, avatar: message.avatar,
    edited_at: message.edited_at, deleted_at: message.deleted_at,
    deleted: message.deleted, pending: message.pending, queued: message.queued, failed: message.failed, send_error: message.send_error,
    attachment: attachmentContentSignature(message.attachment),
    attachments: message.attachments?.map(attachmentContentSignature),
    media: message.media ? {
      provider: message.media.provider, provider_id: message.media.provider_id,
      kind: message.media.kind, url: message.media.url, preview_url: message.media.preview_url,
      title: message.media.title,
    } : null,
    reply: message.reply, forward: message.forward, transcript: message.transcript,
  });

  const isSingleEmoji = (value) => /^(?:\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*)$/u.test(String(value || '').trim())
    || (typeof hasHotsEmoji !== 'undefined' && hasHotsEmoji(String(value || '').trim()));
  const isCompactMessage = (message, chatKind, visibleBody) => chatKind === 'direct'
    && !message.deleted && !message.failed && !message.attachment && !message.attachments?.length && !message.media && !message.reply
    && !message.transcript && !message.reactions?.length && !firstMessageUrl(visibleBody) && !String(visibleBody || '').includes('\n')
    && String(visibleBody || '').length <= 72;

  const messageAuthorKey = (message) => String(message.sender_id || `${message.mine ? 'mine' : 'peer'}:${message.sender || ''}`);

  const retainMessageAvatar = (currentRow, nextRow, message) => {
    const current = currentRow?.querySelector?.(':scope > .message-author-avatar');
    const replacement = nextRow?.querySelector?.(':scope > .message-author-avatar');
    if (!current || !replacement || currentRow.dataset.messageAuthorKey !== messageAuthorKey(message)) return;
    current.className = replacement.className;
    current.type = replacement.type;
    for (const name of ['action', 'profileMessageId']) {
      if (replacement.dataset[name]) current.dataset[name] = replacement.dataset[name];
      else delete current.dataset[name];
    }
    const label = replacement.getAttribute('aria-label');
    if (label) current.setAttribute('aria-label', label); else current.removeAttribute('aria-label');
    const senderName = message.mine ? tr('Вы', 'You') : (message.sender || tr('Собеседник', 'Contact'));
    const avatarValue = message.avatar || (message.mine ? serverState?.current_user?.avatar : '') || senderName;
    const avatarFallback = message.mine ? (serverState?.current_user?.display_name || senderName) : senderName;
    setAvatar(current, avatarValue, avatarFallback, message.sender_id);
    replacement.replaceWith(current);
  };

  const { compareMessagesChronologically, combineConversationMessages } = window.TaktMessageOrder();

  const isMessageGroupStart = (message, previousMessage) => {
    if (message?.kind === 'system' || previousMessage?.kind === 'system') return true;
    if (!previousMessage || messageAuthorKey(message) !== messageAuthorKey(previousMessage)) return true;
    if (calendarDateKey(message.created_at) !== calendarDateKey(previousMessage.created_at)) return true;
    const createdAt = Date.parse(message.created_at || '');
    const previousCreatedAt = Date.parse(previousMessage.created_at || '');
    return !Number.isFinite(createdAt) || !Number.isFinite(previousCreatedAt) || createdAt - previousCreatedAt > 5 * 60 * 1000;
  };

  const isMessageGroupStartAfterRow = (message, previousRow) => {
    if (message?.kind === 'system' || previousRow?.classList.contains('is-system')) return true;
    if (!previousRow || previousRow.dataset.messageAuthorKey !== messageAuthorKey(message)) return true;
    if (calendarDateKey(message.created_at) !== calendarDateKey(previousRow.dataset.messageCreatedAt)) return true;
    const createdAt = Date.parse(message.created_at || '');
    const previousCreatedAt = Date.parse(previousRow.dataset.messageCreatedAt || '');
    return !Number.isFinite(createdAt) || !Number.isFinite(previousCreatedAt) || createdAt - previousCreatedAt > 5 * 60 * 1000;
  };

  const messageReactions = (message, existing = null) => {
    if (!message.reactions?.length) return null;
    const reactions = existing || make('div', 'message-reactions');
    const previous = new Map([...reactions.children].map(button => [button.dataset.messageReaction, button]));
    const desired = [];
    message.reactions.forEach((reaction) => {
      const old = previous.get(reaction.emoji);
      if (old?.dataset.reactionSignature === JSON.stringify(reaction)) { desired.push(old); return; }
      const button = old || make('button', 'message-reaction');
      const retainedFaces = new Map([...button.querySelectorAll('.reaction-face')].map(face => [face.dataset.avatarExpectedUserId, face]));
      button.classList.toggle('is-mine', Boolean(reaction.mine));
      button.textContent = `${reaction.emoji} ${reaction.count}`;
      button.title = '';
      button.dataset.reactionSignature = JSON.stringify(reaction);
      button.setAttribute('aria-pressed', String(Boolean(reaction.mine)));
      button.setAttribute('aria-label', `${reaction.emoji} · ${reaction.count}`);
      button.type = 'button'; button.dataset.messageReaction = reaction.emoji; button.dataset.messageId = message.id;
      const users = reaction.users || [];
      if (users.length) {
        button.textContent = reaction.emoji;
        const faces = make('span', 'reaction-faces');
        users.slice(0, 3).forEach(user => {
          const face = setAvatar(retainedFaces.get(String(user.id)) || make('span', 'reaction-face'), user.avatar || user.display_name, user.display_name, user.id);
          face.setAttribute('aria-hidden', 'true'); faces.append(face);
        });
        button.append(faces);
        if (reaction.count > 3) button.append(make('span', 'reaction-count', String(reaction.count)));
        button.title = users.slice(0, 8).map(user => user.display_name).join(', ');
      }
      desired.push(button);
    });
    for (const button of previous.values()) if (!desired.includes(button)) { animateReactionRemoval(button); button.remove(); }
    desired.forEach((button, index) => {
      if (reactions.children[index] !== button) reactions.insertBefore(button, reactions.children[index] || null);
    });
    return reactions;
  };

  const animateReactionRemoval = button => {
    if (motionPreference.matches || !button?.isConnected) return;
    const rect = button.getBoundingClientRect();
    if (!rect.width || rect.bottom < 0 || rect.top > innerHeight) return;
    const ghost = button.cloneNode(true);
    ghost.removeAttribute('data-message-reaction'); ghost.removeAttribute('data-message-id');
    ghost.setAttribute('aria-hidden', 'true'); ghost.tabIndex = -1;
    Object.assign(ghost.style, { position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, margin: '0', pointerEvents: 'none', zIndex: '20', animation: 'none' });
    app.append(ghost);
    const animation = ghost.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.88)' }], { duration: 140, easing: 'ease-out' });
    animation.finished.catch(() => {}).finally(() => ghost.remove());
  };
  let reactionPress = null;
  let suppressReactionClickUntil = 0;
  const showReactionPeople = (button) => {
    const message = messagesById.get(String(button.dataset.messageId));
    const reaction = message?.reactions?.find(item => item.emoji === button.dataset.messageReaction);
    if (!reaction) return;
    const dialog = make('dialog', 'reaction-people-dialog');
    dialog.setAttribute('aria-label', tr('Реакции', 'Reactions'));
    const header = make('div', 'reaction-people-header');
    header.append(make('strong', '', `${reaction.emoji} · ${reaction.count}`));
    const close = make('button', '', '×'); close.type = 'button';
    close.setAttribute('aria-label', tr('Закрыть', 'Close'));
    close.addEventListener('click', () => dialog.close()); header.append(close); dialog.append(header);
    const list = make('div', 'reaction-people-list'); dialog.append(list);
    const users = reaction.users || []; let shown = 0;
    const more = make('button', 'reaction-people-more', tr('Показать ещё', 'Show more')); more.type = 'button';
    const appendPeople = () => {
      users.slice(shown, shown + 50).forEach(user => {
        const row = make('div', 'reaction-person');
        row.append(setAvatar(make('span', 'reaction-person-avatar'), user.avatar || user.display_name, user.display_name, user.id), make('span', '', user.display_name));
        list.append(row);
      });
      shown += 50; more.hidden = shown >= users.length;
    };
    more.addEventListener('click', appendPeople); dialog.append(more); appendPeople();
    if (!users.length) list.append(make('p', '', tr('Список участников пока недоступен', 'Participants are not available yet')));
    dialog.addEventListener('close', () => { releaseObservedMedia(dialog); dialog.remove(); }, { once: true });
    app.append(dialog); dialog.showModal();
  };
  messageArea.addEventListener('pointerdown', event => {
    const button = event.target.closest('.message-reaction');
    if (!button || event.pointerType === 'mouse') return;
    const press = { x: event.clientX, y: event.clientY, timer: 0 };
    reactionPress = press;
    press.timer = window.setTimeout(() => {
      reactionPress = null; suppressReactionClickUntil = Date.now() + 900;
      showReactionPeople(button);
    }, 500);
  });
  const cancelReactionPress = () => { if (reactionPress) window.clearTimeout(reactionPress.timer); reactionPress = null; };
  messageArea.addEventListener('pointermove', event => {
    if (reactionPress && Math.hypot(event.clientX - reactionPress.x, event.clientY - reactionPress.y) > 10) cancelReactionPress();
  });
  for (const name of ['pointerup', 'pointercancel', 'scroll']) messageArea.addEventListener(name, cancelReactionPress);
  messageArea.addEventListener('click', event => {
    if (Date.now() < suppressReactionClickUntil && event.target.closest('.message-reaction')) { event.preventDefault(); event.stopPropagation(); }
  }, true);
  messageArea.addEventListener('contextmenu', event => {
    const button = event.target.closest('.message-reaction');
    if (!button) return;
    event.preventDefault(); event.stopPropagation(); cancelReactionPress();
    if (Date.now() >= suppressReactionClickUntil) showReactionPeople(button);
  });

  const syncMessageQuickActions = (bubble, message) => {
    if (!bubble) return;
    const current = [...bubble.children].find((child) => child.classList.contains('message-quick-actions')) || null;
    const available = !message.pending && !message.failed && !message.deleted;
    if (!available) { current?.remove(); return; }
    if (current) return;
    const actions = make('div', 'message-quick-actions');
    const menuButton = make('button', 'message-menu-trigger');
    const menuLabel = tr('Ещё действия', 'More actions');
    menuButton.innerHTML = iconMarkup('more');
    menuButton.type = 'button';
    menuButton.dataset.action = 'message-menu';
    menuButton.dataset.tooltip = menuLabel;
    menuButton.setAttribute('aria-label', menuLabel);
    actions.append(menuButton);
    bubble.append(actions);
  };

  const syncAttachmentUploadStates = (row, message) => {
    if (!row?.querySelectorAll) return;
    const attachments = message.attachments?.length ? message.attachments : [message.attachment].filter(Boolean);
    const badges = [...row.querySelectorAll('[data-attachment-upload-state]')];
    badges.forEach((badge, index) => {
      const next = attachmentUploadState(attachments[index]);
      if (next) {
        // Preserve the badge's visual state during frequent byte progress events.
        // Replacing the DOM node restarted its transition on every callback.
        if (badge.className !== next.className) badge.className = next.className;
        if (badge.textContent !== next.textContent) badge.textContent = next.textContent;
        if (badge.title !== next.title) { badge.title = next.title; badge.setAttribute('aria-label', next.title); }
      } else badge.remove();
    });
  };

  const messageUploadStatusLabel = (message) => {
    if (message.queued) return typeof navigator === 'undefined' || canReachServer() ? tr('В очереди', 'Queued') : tr('Ждёт сети', 'Waiting for network');
    const value = Math.max(0, Math.min(99, Number(message.upload_progress || 0)));
    return (message.upload_total > 1 ? `${tr('Файл', 'File')} ${message.upload_index}/${message.upload_total} · ` : '') + `${value}%`;
  };

  const syncMessageRowState = (row, message, chatKind = 'direct') => {
    if (!row) return;
    if (!message.pending && !message.failed) messagesById.set(String(message.id), message);
    const signatures = syncMessageRowState.signatures ||= new WeakMap();
    const stateSignature = JSON.stringify([currentLocale, chatKind, typeof navigator === 'undefined' ? true : canReachServer(), message]);
    if (signatures.get(row) === stateSignature) return;
    signatures.set(row, stateSignature);
    const visibleBody = message.body;
    row.dataset.messageId = message.id;
    row.dataset.messageSignature = messageSignature(message);
    row.dataset.messageCreatedAt = message.created_at || row.dataset.messageCreatedAt || '';
    if (message.client_id) row.dataset.outboxClientId = message.client_id;
    row.classList.toggle('is-pending', Boolean(message.pending));
    row.classList.toggle('is-failed', Boolean(message.failed));
    row.classList.toggle('has-reactions', Boolean(message.reactions?.length));
    row.dataset.messageSignature = messageSignature(message);
    row.classList.toggle('is-compact', isCompactMessage(message, chatKind, visibleBody));
    row.classList.toggle('is-hero-sticker', !message.deleted && message.media?.provider === 'takt');
    row.classList.toggle('is-single-emoji', !message.deleted && !message.attachment && !message.attachments?.length && !message.media && !message.reply && !message.forward && isSingleEmoji(visibleBody));
    const bubble = row.querySelector('.message-bubble');
    const bubbleStack = row.querySelector('.message-bubble-stack');
    const meta = row.querySelector('.message-meta');
    const oldFooter = row.querySelector('.message-footer');
    const oldReactions = row.querySelector('.message-reactions');
    const nextReactions = messageReactions(message, oldReactions);
    syncMessageQuickActions(bubble, message);
    syncAttachmentUploadStates(row, message);
    if (nextReactions) {
      const footer = oldFooter || make('div', 'message-footer');
      if (!oldReactions) footer.prepend(nextReactions);
      if (meta && bubble) bubble.insertBefore(meta, bubble.querySelector('.message-quick-actions'));
      if (!oldFooter) bubbleStack?.append(footer);
    } else {
      oldReactions?.querySelectorAll('.message-reaction').forEach(animateReactionRemoval);
      oldReactions?.remove();
      if (meta && bubble && meta.parentElement !== bubble) {
        bubble.insertBefore(meta, bubble.querySelector('.message-quick-actions'));
      }
      oldFooter?.remove();
    }
    const progress = bubble?.querySelector('.message-upload-progress');
    if (progress) {
      const value = Math.max(0, Math.min(99, Number(message.upload_progress || 0)));
      const fill = progress.querySelector('i');
      const label = progress.querySelector('small');
      if (fill) fill.style.width = `${Math.max(3, value)}%`;
      if (label) label.textContent = messageUploadStatusLabel(message);
    }
    const receipt = row.querySelector('.message-receipt');
    if (receipt && message.mine) {
      const receiptStatus = message.failed ? 'failed' : message.queued ? 'queued' : message.pending ? 'sending' : message.read_at ? 'read' : message.delivered_at ? 'delivered' : 'sent';
      const receiptLabel = message.failed ? tr('Ошибка отправки', 'Send failed') : message.queued ? tr('В очереди', 'Queued') : message.pending ? tr('Отправляется', 'Sending') : message.read_at ? tr('Прочитано', 'Read') : message.delivered_at ? tr('Доставлено, не прочитано', 'Delivered, unread') : tr('Отправлено', 'Sent');
      receipt.dataset.status = receiptStatus;
      receipt.textContent = receiptStatus === 'failed' ? '!' : '';
      if (receiptStatus === 'sent' || receiptStatus === 'delivered') receipt.innerHTML = iconMarkup('mail');
      if (receiptStatus === 'read') receipt.innerHTML = iconMarkup('mail-open');
      receipt.setAttribute('aria-label', receiptLabel); receipt.title = receiptLabel;
    }
    if (!message.pending && !message.failed) messagesById.set(String(message.id), message);
  };

  const messageRow = (message, chatKind = 'direct', showIdentity = true) => {
    const visibleBody = message.body;
    if (message.kind === 'system' && String(message.body || '').startsWith('__TAKT_CALL__:')) {
      const [, , mode = 'audio'] = String(message.body).split(':');
      const row = make('article', 'message-row is-system');
      row.dataset.messageId = message.id; row.dataset.messageSignature = messageSignature(message);
      row.dataset.messageAuthorKey = messageAuthorKey(message); row.dataset.messageCreatedAt = message.created_at || '';
      const notice = make('div', 'call-event-message');
      const icon = make('span'); icon.innerHTML = iconMarkup('phone');
      const copy = make('span');
      copy.append(
        make('strong', '', message.mine ? tr('Звонок не состоялся', 'Call not answered') : tr('Пропущенный звонок', 'Missed call')),
        make('small', '', `${mode === 'video' ? tr('Видеозвонок', 'Video call') : tr('Аудиозвонок', 'Audio call')} · ${formatTime(message.created_at)}`),
      );
      notice.append(icon, copy); row.append(notice);
      messagesById.set(String(message.id), message);
      return row;
    }
    if (message.kind === 'system' && String(message.body || '').startsWith('__TAKT_BLOCK__:')) {
      const [, rawBlockerId, action = 'blocked'] = String(message.body).split(':');
      const mine = Number(rawBlockerId) === Number(serverState?.current_user?.id);
      const row = make('article', 'message-row is-system');
      row.dataset.messageId = message.id; row.dataset.messageSignature = messageSignature(message);
      row.dataset.messageAuthorKey = messageAuthorKey(message); row.dataset.messageCreatedAt = message.created_at || '';
      const notice = make('div', 'call-event-message block-event-message');
      const icon = make('span'); icon.innerHTML = iconMarkup('shield');
      const copy = make('span');
      const label = action === 'unblocked'
        ? (mine ? tr('Вы разблокировали пользователя', 'You unblocked this user') : tr('Пользователь разблокировал вас', 'This user unblocked you'))
        : (mine ? tr('Вы заблокировали пользователя', 'You blocked this user') : tr('Пользователь заблокировал вас', 'This user blocked you'));
      copy.append(make('strong', '', label), make('small', '', formatTime(message.created_at)));
      notice.append(icon, copy); row.append(notice);
      messagesById.set(String(message.id), message);
      return row;
    }
    const compactText = isCompactMessage(message, chatKind, visibleBody);
    const visualAttachment = (message.attachments?.length ? message.attachments : [message.attachment])
      .filter(Boolean).some((attachment) => Boolean(previewableAttachmentKind(attachment.content_type)));
    const stateClass = message.pending ? ' is-pending' : message.failed ? ' is-failed' : '';
    const row = make('article', `message-row ${message.mine ? 'outgoing' : 'incoming'}${showIdentity ? ' has-identity' : ' is-continuation'}${message.kind === 'voice' ? ' voice-message' : ''}${message.media || visualAttachment ? ' has-media' : ''}${message.reactions?.length ? ' has-reactions' : ''}${message.deleted ? ' is-deleted' : ''}${compactText ? ' is-compact' : ''}${stateClass}`);
    row.dataset.messageId = message.id;
    row.classList.toggle('is-single-emoji', !message.deleted && !message.attachment && !message.attachments?.length && !message.media && !message.reply && !message.forward && isSingleEmoji(visibleBody));
    row.classList.toggle('is-hero-sticker', !message.deleted && message.media?.provider === 'takt');
    row.dataset.messageSignature = messageSignature(message);
    const senderName = message.mine ? tr('Вы', 'You') : (message.sender || tr('Собеседник', 'Contact'));
    row.dataset.messageSender = senderName;
    row.dataset.messageAuthorKey = messageAuthorKey(message);
    row.dataset.messageGroupStart = String(showIdentity);
    row.dataset.messageCreatedAt = message.created_at || '';
    row.dataset.messageBody = visibleBody || '';
    if (message.client_id && (message.pending || message.failed)) row.dataset.outboxClientId = message.client_id;
    if (message.failed) {
      row.dataset.chatId = message.chat_id;
      row.dataset.retryBody = message.body;
      row.dataset.retryClientId = message.client_id || '';
      if (message.reply?.id) {
        row.dataset.retryReplyId = message.reply.id;
        row.dataset.retryReplySender = message.reply.sender || '';
        row.dataset.retryReplyBody = message.reply.body || '';
      }
    }
    const content = make('div', 'message-content');
    if (showIdentity) {
      const author = make(message.mine ? 'div' : 'button', `message-author${message.mine ? ' is-mine' : ''}`);
      if (!message.mine) {
        author.type = 'button'; author.dataset.action = 'open-peer-profile'; author.dataset.profileMessageId = message.id;
        author.setAttribute('aria-label', `${tr('Открыть профиль', 'Open profile')}: ${senderName}`);
      }
      author.append(make('strong', '', senderName));
      content.append(author);
    }
    const bubbleStack = make('div', 'message-bubble-stack');
    const bubble = make('div', 'message-bubble');
    if (message.forward) {
      const forwarded = make('div', 'message-forwarded-label');
      forwarded.innerHTML = iconMarkup('forward');
      forwarded.append(make('span', '', `${tr('Переслано от', 'Forwarded from')} ${message.forward.sender || tr('пользователя', 'a user')}`));
      bubble.append(forwarded);
    }
    if (message.reply) {
      const quoteWrap = make('div', 'message-quote-wrap');
      const quote = make('button', 'message-quote');
      quote.type = 'button'; quote.dataset.action = 'jump-reply'; quote.dataset.replyId = message.reply.id;
      const replySender = message.reply.sender || tr('Сообщение', 'Message');
      const replyBody = message.reply.body;
      const quotePreview = compactMediaPreview(message.reply, 'message-quote-preview');
      const quoteIcon = make('span', 'message-quote-icon'); quoteIcon.innerHTML = iconMarkup('reply');
      quoteIcon.setAttribute('aria-hidden', 'true');
      const quoteCopy = make('span', 'message-quote-copy');
      const quoteText = message.reply.quote ? compactMessagePreviewText({body: message.reply.quote}) : compactMessagePreviewText({ ...message.reply, body: replyBody });
      const quoteHeading = make('strong', 'message-quote-heading');
      const quoteAuthor = make('span', 'message-quote-author', replySender);
      quoteAuthor.title = replySender;
      quoteHeading.append(quoteIcon, quoteAuthor);
      const quoteContent = make('span', 'message-quote-text'); appendHotsText(quoteContent, quoteText);
      const quoteLink = message.reply.quote ? null : replyLinkPresentation(message.reply);
      if (quoteLink) {
        quote.classList.add('is-link-quote');
        quote.title = quoteLink.original;
        quoteContent.classList.add('message-quote-link');
        quoteContent.replaceChildren(make('span', 'message-quote-link-host', quoteLink.host),
          make('span', 'message-quote-link-label', quoteLink.label));
      }
      quote.setAttribute('aria-label', `${tr('Перейти к исходному сообщению', 'Go to original message')}. ${replySender}: ${quoteLink?.original || quoteText}`);
      quoteCopy.append(quoteHeading, quoteContent);
      quote.append(quoteCopy);
      if (quotePreview) quote.append(quotePreview);
      quoteWrap.append(quote);
      bubble.append(quoteWrap);
    }
    const attachment = messageAttachmentAlbum(message) || messageAttachment(message);
    if (attachment) {
      bubble.append(attachment);
      if (attachment.matches?.('.message-media-album')) bubble.classList.add('has-media-album');
    }
    const media = providerMedia(message);
    if (media) bubble.append(media);
    const visualMedia = media || (attachment?.matches?.('.message-media, .message-media-album') ? attachment : null);
    if (visualMedia?.classList?.contains('attachment-image')) bubbleStack.classList.add('is-image-preview');
    if (visualMedia?.dataset.mediaPreviewWidth) {
      bubbleStack.style.setProperty('--media-preview-width', `${visualMedia.dataset.mediaPreviewWidth}px`);
    }
    if (attachment?.matches?.('.message-media-album')) {
      bubbleStack.style.setProperty('--media-preview-width', '440px');
      if (!attachment.classList.contains('has-video')) bubbleStack.classList.add('is-album-preview');
    }
    const attachmentCount = message.attachments?.length || 0;
    const repeatsAttachmentName = Boolean(
      isGeneratedAlbumBody(message, visibleBody)
      || (attachmentCount <= 1 && message.attachment && visibleBody && visibleBody === message.attachment.name)
    );
    if (!message.media && !repeatsAttachmentName && (visibleBody || !message.reply) && (!message.attachment || (visibleBody && message.attachment.kind !== 'voice'))) {
      const fallback = message.reply_to_id && message.provisional ? tr('Ответ на сообщение', 'Reply to a message') : tr('Сообщение недоступно', 'Message unavailable');
      bubble.append(messageBodyElement(visibleBody || fallback));
      const linkPreview = messageLinkPreview(visibleBody);
      if (linkPreview) bubble.append(linkPreview);
    }
    if (message.pending && message.attachment) {
      const progress = make('div', 'message-upload-progress');
      const track = make('span'); const fill = make('i'); fill.style.width = `${Math.max(3, Number(message.upload_progress || 0))}%`; track.append(fill);
      progress.append(track, make('small', '', messageUploadStatusLabel(message)));
      bubble.append(progress);
    }
    if (message.failed && message.send_error) {
      const error = make('small', 'message-send-error', message.send_error);
      error.setAttribute('role', 'status');
      bubble.append(error);
    }
    if (message.transcript) {
      const toggle = make('button', 'transcript-toggle', tr('Показать расшифровку', 'Show transcript'));
      toggle.type = 'button'; toggle.dataset.action = 'transcript'; toggle.setAttribute('aria-expanded', 'false');
      const transcript = make('div', 'transcript'); transcript.hidden = true; transcript.dataset.transcript = '';
      transcript.append(make('p', '', message.transcript));
      bubble.append(toggle, transcript);
    }
    const reactions = messageReactions(message);
    const meta = make('div', 'message-meta');
    meta.append(make('time', '', formatTime(message.created_at)));
    if (message.edited_at) meta.append(make('span', 'message-edited', tr('изменено', 'edited')));
    if (message.mine) {
      if (message.failed) {
        const retry = make('button', 'message-retry', tr('Повторить', 'Retry'));
        retry.type = 'button';
        retry.dataset.action = 'retry-message';
        const discard = make('button', 'message-discard', tr('Удалить', 'Delete'));
        discard.type = 'button'; discard.dataset.action = 'discard-failed-message';
        meta.append(retry, discard);
      }
      if (message.pending && message.attachment) {
        const cancel = make('button', 'message-cancel-upload', tr('Отменить', 'Cancel'));
        cancel.type = 'button'; cancel.dataset.action = 'cancel-outbox'; meta.append(cancel);
      }
      const receiptStatus = message.failed ? 'failed' : message.queued ? 'queued' : message.pending ? 'sending' : message.read_at ? 'read' : message.delivered_at ? 'delivered' : 'sent';
      const receiptLabel = message.failed ? tr('Ошибка отправки', 'Send failed') : message.queued ? tr('В очереди', 'Queued') : message.pending ? tr('Отправляется', 'Sending') : message.read_at ? tr('Прочитано', 'Read') : message.delivered_at ? tr('Доставлено, не прочитано', 'Delivered, unread') : tr('Отправлено', 'Sent');
      const receipt = make('span', 'message-receipt');
      receipt.dataset.status = receiptStatus;
      if (receiptStatus === 'failed') receipt.textContent = '!';
      if (receiptStatus === 'sent' || receiptStatus === 'delivered') receipt.innerHTML = iconMarkup('mail');
      if (receiptStatus === 'read') receipt.innerHTML = iconMarkup('mail-open');
      receipt.setAttribute('aria-label', receiptLabel);
      receipt.title = receiptLabel;
      meta.append(receipt);
    }
    bubble.append(meta);
    const bubbleLine = make('div', 'message-bubble-line');
    syncMessageQuickActions(bubble, message);
    bubbleStack.append(bubble);
    if (reactions) {
      const footer = make('div', 'message-footer');
      footer.append(reactions);
      bubbleStack.append(footer);
    }
    bubbleLine.append(bubbleStack);
    content.append(bubbleLine);
    if (showIdentity) {
      const avatarValue = message.avatar || (message.mine ? serverState?.current_user?.avatar : '') || senderName;
      const avatarFallback = message.mine ? (serverState?.current_user?.display_name || senderName) : senderName;
      const avatar = setAvatar(make('button', `message-author-avatar${message.mine ? ' is-mine' : ''}`), avatarValue, avatarFallback, message.sender_id);
      avatar.type = 'button';
      if (message.mine) {
        avatar.dataset.action = 'open-own-profile';
        avatar.setAttribute('aria-label', tr('Открыть свой профиль', 'Open your profile'));
      } else {
        avatar.type = 'button'; avatar.dataset.action = 'open-peer-profile'; avatar.dataset.profileMessageId = message.id;
        avatar.setAttribute('aria-label', `${tr('Открыть профиль', 'Open profile')}: ${senderName}`);
      }
      row.append(avatar, content);
    } else row.append(make('span', 'message-author-spacer'), content);
    if (!message.pending && !message.failed) messagesById.set(String(message.id), message);
    return row;
  };

  const syncEarlierMessagesControl = (chatId, hiddenCount, nextBefore = null) => {
    const existing = messageArea.querySelector('.earlier-messages');
    if (!(hiddenCount > 0) && !nextBefore) {
      existing?.remove();
      return null;
    }
    const control = existing || make('button', 'earlier-messages');
    control.type = 'button';
    control.dataset.action = 'load-earlier-messages';
    control.dataset.chatId = String(chatId);
    const pending = nextBefore && historyPageRequests.get(Number(chatId))?.epoch === historyNavigationEpoch;
    control.disabled = Boolean(pending && !hiddenCount);
    control.dataset.loadFailed = String(Boolean(!hiddenCount && nextBefore && historyLoadErrors.has(Number(chatId))));
    control.textContent = hiddenCount > 0 ? tr(
      `Показать предыдущие сообщения · ${hiddenCount}`,
      `Show earlier messages · ${hiddenCount}`,
    ) : pending ? tr('Загружаем историю…', 'Loading history…')
      : historyLoadErrors.has(Number(chatId)) ? tr('Повторить загрузку истории', 'Retry loading history')
        : tr('Загрузить предыдущие сообщения', 'Load earlier messages');
    if (!existing) messageArea.prepend(control);
    return control;
  };

  const syncLaterMessagesControl = (chatId, nextAfter = null) => {
    const existing = messageArea.querySelector('.later-messages');
    if (!nextAfter) { existing?.remove(); return; }
    const control = existing || make('button', 'later-messages');
    control.type = 'button';
    control.dataset.action = 'load-later-messages';
    control.dataset.chatId = String(chatId);
    const pending = laterHistoryPageRequests.get(Number(chatId))?.epoch === historyNavigationEpoch;
    control.disabled = pending;
    control.textContent = pending ? tr('Загружаем следующие сообщения…', 'Loading newer messages…')
      : laterHistoryLoadErrors.has(Number(chatId)) ? tr('Повторить загрузку следующих сообщений', 'Retry loading newer messages')
        : tr('Показать следующие сообщения', 'Show newer messages');
    if (messageArea.lastElementChild !== control) messageArea.append(control);
  };

  const { syncConversationDateDividers, syncConversationDateIndicator } = window.TaktConversationDates({
    messageArea, dateScrollIndicator, getLocale: () => currentLocale, calendarDateKey, formatConversationDate, make,
  });

  const { captureReadingAnchor, restoreReadingAnchor, normalizeConversationWindowStart,
    measureConversationWindow, syncConversationWindowSpacers, scheduleConversationWindow } = window.TaktConversationWindow({
    messageArea, conversationWindows, conversationCache, conversationRenderStart,
    conversationRenderLimit, conversationRenderChunkSize, make, renderMessages: (...args) => renderMessages(...args),
    getActiveChatId: () => activeChatId, getRenderedChatId: () => renderedChatId, isClosing: () => Boolean(chatPanel.finishClose),
    isLoadingEarlier: () => loadingEarlierMessages, setLoadingEarlier: (value) => { loadingEarlierMessages = value; },
  });

  const { renderPinnedList, syncPinnedMessages } = window.TaktPinnedMessages({
    app, pinnedMessageBar, pinnedListDialog, pinnedMessageIds, getPinnedMessages: () => activePinnedMessages,
    setPinnedMessages: messages => { activePinnedMessages = messages; },
    make, compactMessagePreviewText, formatTime, tr,
  });

  const { renderMessages } = window.TaktConversationRender({
    messageArea, messagesById, conversationRenderStart, conversationWindows, conversationRenderLimit, conversationRenderChunkSize,
    getRenderedChatId: () => renderedChatId, setRenderedChatId: value => { renderedChatId = value; },
    getLastMessageId: () => lastMessageId, setLastMessageId: value => { lastMessageId = value; },
    followsEnd: () => conversationFollowsEnd, isLoadingEarlier: () => loadingEarlierMessages,
    syncHistoryActions: (chatId, focusMessageId) => syncHistoryActions(chatId, focusMessageId),
    syncPinnedMessages, applyOutboxOperations, captureReadingAnchor, restoreReadingAnchor, measureConversationWindow,
    combineConversationMessages, optimisticMessagesByChat, failedSendsByChat, normalizeConversationWindowStart,
    captureInlineMessageDraft: (...args) => captureInlineMessageDraft(...args),
    readInlineMessageDraft: (...args) => readInlineMessageDraft(...args),
    restoreInlineMessageDraft: (...args) => restoreInlineMessageDraft(...args), releaseObservedMedia,
    syncEarlierMessagesControl, syncLaterMessagesControl, syncConversationDateDividers, syncConversationWindowSpacers,
    messageRow, isMessageGroupStart, syncMessageRowState, messageSignature, retainMessageAvatar, retainMessageMedia,
    settleRemoteTyping, latestConfirmedMessageId: (messages) => latestConfirmedMessageId(messages),
    restoreStoredConversationViewport, scrollConversationToEnd, observeConversationGeometry, syncConversationJumpBottom,
    animateMessages, recordUiMetric, mobileLayoutPreference, make, tr, iconMarkup,
  });

  const { mergeHistoryPage, mergeFocusedHistoryPage, mergeHistoryDelta, mergeLatestChatSummary, mergePendingMessagePreviews, latestConfirmedMessageId } = window.TaktConversationHistory({
    compareMessagesChronologically, getCurrentUser: () => serverState?.current_user,
  });

  const applyRealtimeMessagePreview = (event, { defer = false } = {}) => {
    // Oversized albums/quotes carry an invalidation instead of a partial media
    // snapshot. The event handler still refreshes history and sends notifications.
    if (event?.payload?.requires_history) return false;
    const chatId = Number(event?.chat_id);
    const messageId = Number(event?.payload?.message_id);
    if (!chatId || !messageId) return false;
    const stateChat = serverState?.chats?.find((chat) => Number(chat.id) === chatId);
    const current = conversationCache.get(chatId) || null;
    // An event can arrive from the durable backlog after a fresher state fetch.
    // Do not put its older attachment/body back into the chat or cache summary.
    if (messageId < Math.max(Number(stateChat?.last_message_id || 0), Number(current?.chat?.last_message_id || 0))) return false;
    const previewChat = {
      ...(stateChat || { id: chatId, kind: 'direct' }),
      last_message_id: messageId,
      last_client_id: event.payload.client_id || null,
      last_message: String(event.payload.body || ''),
      last_kind: String(event.payload.kind || 'text'),
      last_sender_id: Number(event.payload.sender_id) || null,
      last_sender: String(event.payload.sender || ''),
      last_avatar: String(event.payload.avatar || event.payload.avatar_url || ''),
      // A chat summary describes exactly one latest message. Never retain media
      // from the previous summary while the authoritative history is loading.
      last_attachment: event.payload.attachment || null,
      last_attachments: Array.isArray(event.payload.attachments) ? event.payload.attachments : [],
      last_attachment_count: Number(event.payload.attachment_count
        || event.payload.attachments?.length || (event.payload.attachment ? 1 : 0)),
      last_media: event.payload.media || null,
      last_reply: event.payload.reply || null,
      last_reply_to_id: Number(event.payload.reply_to_id) || null,
      updated_at: event.created_at || new Date().toISOString(),
    };
    // A fresh snapshot may already include newer messages from another device.
    // Replaying the durable event backlog must never move its summary backwards.
    if (stateChat && messageId >= Number(stateChat.last_message_id || 0)) Object.assign(stateChat, previewChat);
    const base = current || {
      chat: previewChat, messages: [], next_before: null, focus_message_id: 0,
    };
    const merged = mergeLatestChatSummary(base, previewChat);
    if (!merged.added) return false;
    rememberConversation(merged.payload, { persist: !defer });
    if (!defer && Number(activeChatId) === chatId && Number(renderedChatId) === chatId) {
      renderMessages(merged.payload, true);
    }
    return true;
  };

  const { loadEarlierHistory, loadLaterHistory } = window.TaktConversationPagination({
    getNavigationEpoch: () => historyNavigationEpoch, getActiveChatId: () => activeChatId,
    setLoadingEarlier: (value) => { loadingEarlierMessages = value; }, conversationCache, conversationRenderStart,
    conversationRenderChunkSize, historyPageRequests, historyLoadErrors, laterHistoryPageRequests, laterHistoryLoadErrors,
    syncEarlierMessagesControl, syncLaterMessagesControl, requestStartupJson, mergeHistoryPage, mergeFocusedHistoryPage,
    captureReadingAnchor, restoreReadingAnchor, messageArea, rememberConversation: (...args) => rememberConversation(...args),
    renderMessages, showToast, tr,
  });

  const revealEarlierMessages = () => {
    const chatId = Number(activeChatId);
    const payload = conversationCache.get(chatId);
    const currentStart = conversationRenderStart.get(chatId);
    if (!payload || !Number.isInteger(currentStart) || loadingEarlierMessages) return;
    if (currentStart <= 0) { void loadEarlierHistory(chatId); return; }
    releaseConversationEnd();
    loadingEarlierMessages = true;
    const anchor = captureReadingAnchor();
    const previousHeight = messageArea.scrollHeight;
    const previousTop = messageArea.scrollTop;
    conversationRenderStart.set(chatId, Math.max(0, currentStart - conversationRenderChunkSize));
    renderMessages(payload, true, false);
    restoreReadingAnchor(anchor, previousTop + Math.max(0, messageArea.scrollHeight - previousHeight));
    window.requestAnimationFrame(() => { loadingEarlierMessages = false; });
  };

  const wait = (milliseconds) => new Promise((resolve) => window.setTimeout(resolve, milliseconds));

  const publishTyping = async (chatId, typing) => {
    const targetChatId = Number(chatId);
    if (!targetChatId || !serverState) return;
    const chat = serverState.chats?.find((item) => Number(item.id) === targetChatId);
    if (chat?.read_only || chat?.feed_key) return;
    try {
      await requestJson('/api/chats/' + targetChatId + '/typing', {
        method: 'POST',
        body: JSON.stringify({ typing: Boolean(typing) }),
        keepalive: !typing,
      });
    } catch { /* typing is intentionally best-effort */ }
  };

  const acknowledgeConversationRead = (chatId, through, userId) => {
    if (!through || Number(serverState?.current_user?.id) !== userId || manuallyUnreadChats.has(chatId)) return false;
    const key = `${userId}:${chatId}`;
    if ((typingReadConfirmed.get(key)?.through || 0) > through) return true;
    typingReadConfirmed.set(key, { through, sequence: stateRequestSequence });
    const chat = serverState.chats.find((item) => Number(item.id) === chatId);
    if (chat && Number(chat.last_message_id || 0) <= through) {
      chat.unread_count = 0;
      const card = list.querySelector(`[data-chat-id="${chatId}"]`);
      card?.classList.remove('has-unread');
      card?.querySelector('.view-card-count')?.remove();
    }
    closeReadInboxItems(chatId, through);
    void syncAppBadge();
    syncTabNotification();
    clearNativeReadNotifications(chatId, through);
    return true;
  };

  const confirmConversationRead = (targetChatId, latestId, userId) => {
    if (Number(serverState?.current_user?.id) !== userId || manuallyUnreadChats.has(targetChatId)) return Promise.resolve(false);
    const key = `${userId}:${targetChatId}`;
    if ((typingReadConfirmed.get(key)?.through || 0) >= latestId) return Promise.resolve(true);
    const previous = typingReadPending.get(key);
    if (previous) return previous.then((confirmed) => confirmed && confirmConversationRead(targetChatId, latestId, userId));
    const chat = serverState.chats.find((item) => Number(item.id) === targetChatId);
    if (chat && Number(activeChatId) === targetChatId && Number(chat.last_message_id || 0) <= latestId) {
      chat.unread_count = 0;
      closeReadInboxItems(targetChatId, latestId);
      syncActiveConversationCard(targetChatId, { markRead: true });
      void syncAppBadge();
      syncTabNotification();
    }
    const pending = requestJson(`/api/chats/${targetChatId}/messages?read=1&through=${latestId}&limit=1`, { cache: 'no-store' })
      .then(() => acknowledgeConversationRead(targetChatId, latestId, userId))
      .catch(() => false)
      .finally(() => { if (typingReadPending.get(key) === pending) typingReadPending.delete(key); });
    typingReadPending.set(key, pending);
    return pending;
  };

  const confirmReadWhileComposing = (chatId) => {
    const targetChatId = Number(chatId);
    if (!conversationCanMarkRead(targetChatId) || Number(renderedChatId) !== targetChatId) return Promise.resolve(false);
    const userId = Number(serverState?.current_user?.id);
    // The painted history can already contain a newer message than /api/state.
    let latestId = 0;
    for (const id of messagesById.keys()) latestId = Math.max(latestId, Number(id) || 0);
    return userId && latestId ? confirmConversationRead(targetChatId, latestId, userId) : Promise.resolve(false);
  };

  const stopTyping = (chatId = localTypingChatId) => {
    window.clearTimeout(typingTimer);
    typingTimer = 0;
    if (!chatId) return;
    const targetChatId = Number(chatId);
    if (Number(localTypingChatId) === targetChatId) localTypingChatId = null;
    lastTypingSentAt = 0;
    void publishTyping(targetChatId, false);
  };

  const scheduleTyping = () => {
    const chatId = Number(activeChatId);
    const chat = serverState?.chats.find((item) => Number(item.id) === chatId);
    if (chat?.saved || chat?.read_only || chat?.feed_key) {
      stopTyping();
      return;
    }
    if (!chatId || !messageInput.value.trim()) {
      stopTyping();
      return;
    }
    const now = Date.now();
    if (Number(localTypingChatId) !== chatId || now - lastTypingSentAt > 3000) {
      if (localTypingChatId && Number(localTypingChatId) !== chatId) stopTyping(localTypingChatId);
      localTypingChatId = chatId;
      lastTypingSentAt = now;
      void publishTyping(chatId, true);
      void confirmReadWhileComposing(chatId);
    }
    window.clearTimeout(typingTimer);
    typingTimer = window.setTimeout(() => stopTyping(chatId), 1800);
  };

  const presenceId = (() => {
    const key = 'takt.presence.id';
    try {
      const stored = sessionStorage.getItem(key);
      if (stored) return stored;
      const created = crypto.randomUUID();
      sessionStorage.setItem(key, created);
      return created;
    } catch { return crypto.randomUUID(); }
  })();
  const publishPresence = (active, keepalive = false) => requestJson('/api/presence', {
    method: 'POST', body: JSON.stringify({ active, presence_id: presenceId }), keepalive,
  });
  const heartbeatPresence = async () => {
    window.clearTimeout(presenceTimer);
    presenceTimer = 0;
    window.clearTimeout(presenceInactiveTimer);
    presenceInactiveTimer = 0;
    if (!serverState || presenceHeartbeatBusy) return;
    if (!presenceWindowActive()) { suspendPresence(true); return; }
    presenceHeartbeatBusy = true;
    try {
      await publishPresence(true);
    } catch { /* the realtime reconnect loop also detects connectivity */ }
    finally {
      presenceHeartbeatBusy = false;
      const activeFor = Date.now() - lastPresenceActivityAt;
      const idleRemaining = presenceIdleMs - activeFor;
      if (presenceSurfaceActive() && idleRemaining > 0) {
        presenceTimer = window.setTimeout(heartbeatPresence, Math.min(22000, idleRemaining + 25));
      }
    }
  };
  const notePresenceActivity = (event = null) => {
    if (!presenceSurfaceActive()) return;
    const wasIdle = !presenceRecentlyActive();
    lastPresenceActivityAt = Date.now();
    if (serverState && (wasIdle || (!presenceTimer && !presenceHeartbeatBusy))) void heartbeatPresence();
    if (wasIdle && event?.target?.closest?.('.chat-panel') && conversationCanMarkRead(activeChatId)
      && !manuallyUnreadChats.has(Number(activeChatId))) {
      void openChat(activeChatId, true, true).catch(() => {});
    }
  };
  const suspendPresence = (immediate = false) => {
    window.clearTimeout(presenceTimer);
    presenceTimer = 0;
    window.clearTimeout(presenceInactiveTimer);
    presenceInactiveTimer = 0;
    if (!serverState) return;
    const publishInactive = () => { if (immediate || !presenceWindowActive()) void publishPresence(false, immediate).catch(() => {}); };
    if (immediate) publishInactive();
    else presenceInactiveTimer = window.setTimeout(publishInactive, 1200);
  };

  const { applyRealtimeReceipt, removeConversationMessage } = window.TaktRealtimeMessages({
    messageArea, messagesById, conversationCache, pinnedMessageIds, syncMessageRowState,
    releaseObservedMedia, syncPinnedMessages, renderMessages,
    rememberConversation: (...args) => rememberConversation(...args),
    getState: () => serverState, getChatId: () => activeChatId, getPinnedMessages: () => activePinnedMessages,
    markInlineMessageDraftDeleted: (...args) => markInlineMessageDraftDeleted(...args),
    restoreInlineMessageDraft: (...args) => restoreInlineMessageDraft(...args),
    discardConversationView: (chatId) => discardConversationView(chatId),
  });

  const playIncomingRealtimeSound = () => {
    if (!desktopNativeSoundSupported()) { playSound('incoming'); return; }
    void playNativeNotificationSound().then((played) => { if (!played) playSound('incoming'); })
      .catch(() => playSound('incoming'));
  };

  const handleRealtimeEvents = async (events, { deferNotification = false, previousNotification = null, notificationOnly = false } = {}) => {
    if ((!events.length && !previousNotification) || !serverState) return previousNotification;
    const messageAlertAllowed = (event) => {
      const chat = serverState.chats?.find((item) => Number(item.id) === Number(event.chat_id));
      return chatMessageNotificationAllowed(chat, event);
    };
    const previewChats = new Set();
    let refreshState = false;
    let refreshConversation = false;
    let callSignal = false;
    const notificationCandidates = previousNotification && messageAlertAllowed(previousNotification) ? [previousNotification] : [];
    const incomingConversationVisible = (chatId) => Number(chatId) > 0
      && Number(chatId) === Number(activeChatId)
      && (packagedDesktop || app.classList.contains('chat-open')) && presenceSurfaceActive() && !pinterestActive;
    for (const event of events) {
      if (event.kind === 'message' || (event.kind === 'chat' && ['message-edited', 'message-deleted'].includes(event.payload?.action))) {
        invalidatePeerProfilePages(event.chat_id);
      }
      if (event.kind === 'typing') {
        const chatId = Number(event.chat_id);
        const userId = Number(event.payload?.user_id);
        const entries = remoteTypingByChat.get(chatId) || new Map();
        if (event.payload?.typing) entries.set(userId, { ...event.payload,
          after_message_id: Number(serverState.chats.find((chat) => Number(chat.id) === chatId)?.last_message_id || 0) });
        else entries.delete(userId);
        if (entries.size) remoteTypingByChat.set(chatId, entries);
        else remoteTypingByChat.delete(chatId);
        if (chatId === Number(activeChatId)) refreshHeaderStatus();
        if (currentView === 'chats') syncChatCardStatus(chatId);
        scheduleTypingExpiry();
        continue;
      }
      if (event.kind === 'message' || (event.kind === 'chat' && event.payload?.action === 'reaction-notification')) {
        if (event.kind === 'message' && !notificationOnly && applyRealtimeMessagePreview(event, { defer: true })) previewChats.add(Number(event.chat_id));
        const ownMessage = Number(event.payload?.sender_id) === Number(serverState.current_user?.id);
        if (!ownMessage && !serverState.chats?.some((chat) => Number(chat.id) === Number(event.chat_id))) {
          const key = event.id ? `${Number(serverState.current_user?.id)}:${Number(event.id)}` : Symbol();
          deferredChatNotifications.set(key, { userId: Number(serverState.current_user?.id), event, deferNotification });
          if (deferredChatNotifications.size > 20) deferredChatNotifications.delete(deferredChatNotifications.keys().next().value);
        }
        if (!ownMessage && messageAlertAllowed(event)) {
          latestTabSender = String(event.payload?.sender || '');
          notificationCandidates.push({ ...(event.payload || {}), chat_id: Number(event.chat_id || 0),
            _playSound: !incomingConversationVisible(event.chat_id) });
        }
        if (notificationOnly) continue;
      }
      if (event.kind === 'chat' && event.payload?.action === 'notification-settings-changed') {
        const savedCursor = notificationModeCursors.get(notificationModeKey(event.chat_id))?.cursor || 0;
        const committedCursor = typeof stateCommittedEventCursor === 'number' ? stateCommittedEventCursor : 0;
        if (event.id === undefined || Number(event.id) > Math.max(savedCursor, committedCursor)) {
          applyChatNotificationMode(event.chat_id, event.payload.mode, event.id);
        }
        refreshState = true;
        continue;
      }
      if (event.kind === 'read' && Number(event.payload?.user_id) === Number(serverState.current_user?.id)) {
        acknowledgeConversationRead(Number(event.chat_id), Number(event.payload.last_read_message_id || 0), Number(event.payload.user_id));
      }
      if (event.kind === 'chat' && event.payload?.action === 'draft-changed') {
        const draftChatId = Number(event.chat_id);
        if (!composerDraftEventIsCurrent(draftChatId, event.id)) continue;
        if (event.payload.requires_history) {
          // Older servers may send a shortened body with this flag. Keep the
          // current composer until the ordered state refresh returns full text.
          refreshState = true;
          continue;
        }
        const key = composerKey(draftChatId);
        const local = localComposerDrafts.get(key);
        if (!local?.dirty && !local?.pendingItems && !composerSendLocks.has(key)) {
          const priorReply = (serverState.drafts || []).find(draft => Number(draft.chat_id) === draftChatId)?.reply;
          const drafts = (serverState.drafts || []).filter((draft) => Number(draft.chat_id) !== draftChatId);
          const body = String(event.payload.body || '');
          const replyId = Number(event.payload.reply_to_id || 0);
          const reply = replyId ? [local?.reply, priorReply, ...(conversationCache.get(draftChatId)?.messages || [])].find(message => Number(message?.id) === replyId) : null;
          if (replyId && !reply) refreshState = true;
          if (body.trim() || replyId) drafts.push({ chat_id: draftChatId, body,
            reply_to_id: replyId || null, reply: replyId ? {...reply, id: replyId, quote: String(event.payload.reply_quote || '')} : null,
            reply_quote: String(event.payload.reply_quote || ''),
            updated_at: event.payload.updated_at });
          serverState.drafts = drafts;
          if (draftChatId === Number(activeChatId)) applyDraft(draftChatId);
        }
        // A draft changes only the composer. Do not rebuild the conversation
        // for every keystroke saved on this or another device.
        continue;
      }
      if (event.kind === 'chat' && event.payload?.action === 'message-deleted') {
        removeConversationMessage(event.chat_id, event.payload.message_id);
      }
      if (event.kind === 'chat' && ['message-pinned', 'message-unpinned'].includes(event.payload?.action)) {
        const chatId = Number(event.chat_id);
        const messageId = Number(event.payload?.message_id);
        conversationDirty.add(chatId);
        if (chatId === Number(activeChatId) && messageId) {
          if (event.payload.action === 'message-unpinned') {
            syncPinnedMessages(activePinnedMessages.filter((message) => Number(message.id) !== messageId));
          } else {
            const cachedMessage = messagesById.get(String(messageId))
              || conversationCache.get(chatId)?.messages?.find((message) => Number(message.id) === messageId);
            if (cachedMessage && !pinnedMessageIds.has(String(messageId))) {
              syncPinnedMessages([cachedMessage, ...activePinnedMessages]);
            }
          }
        }
      }
      if (event.kind === 'delivery' || event.kind === 'read') applyRealtimeReceipt(event);
      if (event.chat_id && ['message', 'chat', 'delivery', 'read'].includes(event.kind)) {
        conversationDirty.add(Number(event.chat_id));
      }
      if (event.kind === 'call') {
        callSignal = true;
        if (event.payload?.status === 'ringing') playSound('call');
      }
      refreshState = true;
      if (Number(event.chat_id) === Number(activeChatId) && ['message', 'chat', 'delivery', 'read'].includes(event.kind)) {
        refreshConversation = true;
      }
    }
    // Commit each changed conversation once per event page, rather than
    // rebuilding the DOM and writing the whole cache for every overnight message.
    for (const chatId of previewChats) {
      const payload = conversationCache.get(chatId);
      if (!payload) continue;
      if (!payload.focus_message_id) void persistConversationSnapshot(payload).catch(() => {});
      if (chatId === Number(activeChatId) && chatId === Number(renderedChatId)) renderMessages(payload, true);
    }
    if (previewChats.has(Number(activeChatId)) && conversationCanMarkRead(activeChatId)) {
      void confirmReadWhileComposing(activeChatId);
    }
    scheduleRealtimeRefresh(refreshConversation, refreshState);
    // Settings can change later in the same page. Choose the latest still
    // eligible candidate instead of letting a muted last chat erase another
    // chat's alert. Keep one notification/sound per batch, including catch-up.
    let hasEligibleNotification = false;
    let incomingNotification = null;
    let shouldPlayIncomingSound = false;
    for (const candidate of notificationCandidates) {
      if (!messageAlertAllowed(candidate)) continue;
      hasEligibleNotification = true;
      if (incomingConversationVisible(candidate.chat_id)) continue;
      incomingNotification = candidate;
      shouldPlayIncomingSound ||= Boolean(candidate._playSound);
    }
    if (incomingNotification) incomingNotification = { ...incomingNotification, _playSound: shouldPlayIncomingSound };
    const windowsNativeNotification = packagedDesktop && !packagedMac;
    const useNativeSystemNotification = Boolean(
      incomingNotification && nativeNotificationsSupported() && !nativeFcmSupported()
      // Windows keeps foreground alerts for other conversations. The currently
      // visible conversation was excluded above, including catch-up batches.
      && (windowsNativeNotification || !presenceSurfaceActive() || pinterestActive)
    );
    if (hasEligibleNotification && !deferNotification) {
      // A visible open conversation needs no alert sound. Other chats and a
      // minimized app keep their existing audio path and one sound per batch.
      if (shouldPlayIncomingSound && !useNativeSystemNotification) playIncomingRealtimeSound();
      animateBrandMessage();
    }
    if (useNativeSystemNotification && !deferNotification) {
      const notificationUserId = Number(serverState.current_user?.id);
      const deliveryAllowed = () => Number(serverState?.current_user?.id) === notificationUserId
        && messageAlertAllowed(incomingNotification)
        && !incomingConversationVisible(incomingNotification.chat_id);
      void showNativeNotification(incomingNotification.sender, messageSummaryText(incomingNotification), incomingNotification.avatar_url,
        incomingNotification.chat_id, shouldPlayIncomingSound, deliveryAllowed)
        .then((shown) => {
          if (!shown && shouldPlayIncomingSound && deliveryAllowed()) playIncomingRealtimeSound();
        })
        .catch(() => {
          if (shouldPlayIncomingSound && deliveryAllowed()) playIncomingRealtimeSound();
        });
    }
    if (callSignal && currentCall) void pollCallSignals();
    return incomingNotification;
  };

  const { scheduleRealtimeRefresh } = window.TaktRealtimeRefresh({
    app, getChatId: () => activeChatId, isNavigating: () => Boolean(chatNavigationToken),
    openChat: (...args) => openChat(...args), loadState: (...args) => loadState(...args),
  });

  const { startRealtime, restartRealtime, flushCatchupNotification } = window.TaktRealtimeTransport({
    realtime, packagedDesktop, packagedMac, requestJson, waitForClientOperation, wait, handleRealtimeEvents,
    recordOperationalMetric, getState: () => serverState, isStartupPending: () => cachedStartupPending,
    schedulePoll: () => schedulePoll(), poll: () => poll(),
  });

  const { androidBlobStorage, durableBlobCopy, durableAttachmentCopy, durableOutboxCopy, getDetachedBlobCopy,
    attachmentStorageUnavailable, composerStorageErrorCopy, openComposerDatabase,
    writeComposerRecord, resetComposerStorage,
  } = window.TaktComposerStorage({ tr, openClientDatabase, waitForClientOperation });
  const {
    composerKey, composerDraftEventIsCurrent, preserveAcknowledgedDrafts, writeComposerJournal, captureLocalComposer,
    restoreComposerDrafts, invalidateComposerRestore, markComposerDraftSynced, persistDraft, scheduleDraftSave,
    applyDraft, isApplyingComposerDraft, showComposerSaveError, showVolatileAttachmentWarning,
    composerTextAfterSend, composerEditingDraft, composerFollowingDraft,
  } = window.TaktComposerDrafts({
    app, tr, showToast, messageInput, messageTextLength, messageTextLimit, conversationCache, composerSendLocks,
    localComposerDrafts, composerAttachmentDrafts, draftSyncChains, openComposerDatabase, writeComposerRecord,
    waitForClientOperation, indexedRequest, composerStorageErrorCopy, attachmentStorageUnavailable,
    composerDraftAttachments, showReplyTarget, clearReply, enqueueOutboxOperation,
    isLocalReady: () => cachedStartupLocalReady, getState: () => serverState, getChatId: () => activeChatId,
    getReplyTarget: () => replyTarget, getCommittedCursor: () => stateCommittedEventCursor,
    releaseComposerAttachment: (attachment) => releaseComposerAttachment(attachment),
    renderComposerAttachments: (chatId) => renderComposerAttachments(chatId),
    finishComposerTransfer: (record) => finishComposerTransfer(record),
  });

  const { discardConversationView, clearConversationViewCache, cacheConversationView, restoreConversationView,
    rememberConversation, scheduleConversationWarm, suspendConversationWarm } = window.TaktConversationCache({
    getState: () => serverState, getActiveChatId: () => activeChatId,
    getRenderedChatId: () => renderedChatId, setRenderedChatId: (value) => { renderedChatId = value; },
    followsEnd: () => conversationFollowsEnd, setFollowsEnd: (value) => { conversationFollowsEnd = value; },
    getForegroundRequests: () => foregroundHistoryRequests,
    conversationCache, conversationCacheLimit, conversationDirty, conversationWindows, conversationRenderStart,
    messageArea, mobileLayoutPreference, captureInlineMessageDraft: (editor) => captureInlineMessageDraft(editor),
    captureConversationViewport, releaseObservedMedia, observeFullMedia: (image) => mediaFullObserver?.observe(image),
    scheduleConversationViewportCapture, syncConversationJumpBottom,
    persistConversationSnapshot, requestJson, mergePendingMessagePreviews, mergeHistoryPage,
  });

  const syncActiveConversationCard = (chatId, { markRead = conversationCanMarkRead(chatId) } = {}) => {
    if (currentView === 'inbox') {
      renderInbox();
      return;
    }
    list.querySelectorAll('[data-chat-id]').forEach((card) => {
      card.classList.toggle('is-active', Number(card.dataset.chatId) === Number(chatId));
      if (card.matches('.view-card, .inbox-card')) {
        if (Number(card.dataset.chatId) === Number(chatId)) card.setAttribute('aria-current', 'true');
        else card.removeAttribute('aria-current');
      }
    });
    if (markRead) {
      const active = list.querySelector(`[data-chat-id="${Number(chatId)}"]`);
      active?.classList.remove('has-unread');
      active?.querySelector('.view-card-count')?.remove();
    }
  };

  const renderConversationPlaceholder = (chatId, error = '') => {
    releaseObservedMedia(messageArea);
    messageArea.classList.remove('has-message-content');
    messagesById.clear();
    renderedChatId = Number(chatId);
    lastMessageId = 0;
    const placeholder = make('div', `conversation-placeholder${error ? ' has-error' : ''}`);
    if (error) {
      placeholder.append(make('strong', '', tr('История пока недоступна', 'Conversation is unavailable')), make('span', '', error));
      const retry = make('button', 'shared-more', tr('Повторить загрузку', 'Retry loading'));
      retry.type = 'button';
      retry.addEventListener('click', async () => {
        if (Number(activeChatId) !== Number(chatId)) return;
        retry.disabled = true;
        try { await openChat(chatId, false, false, true); }
        finally { retry.disabled = false; }
      });
      placeholder.append(retry);
    } else {
      placeholder.setAttribute('aria-label', tr('Обновляем сообщения', 'Refreshing messages'));
      placeholder.append(make('i'), make('i'), make('i'));
    }
    messageArea.replaceChildren(placeholder);
  };

  const clearNativeReadNotifications = (chatId, readThrough) => {
    const bridge = nativeFcmBridge();
    if (bridge?.supportsReadSync?.() !== true) return;
    const userId = Number(serverState?.current_user?.id);
    if (!Number.isSafeInteger(userId) || !Number.isSafeInteger(chatId) || !Number.isSafeInteger(readThrough)
      || userId <= 0 || chatId <= 0 || readThrough <= 0) return;
    // Keep the fourth argument for compatibility with 0.8.28, but never ask that
    // build to remove legacy untagged notifications.
    try { bridge.clearReadNotifications(String(userId), String(chatId), String(readThrough), -1); } catch {}
  };

  const renderNoActiveChat = ({ preserveViews = true } = {}) => {
    if (typeof disputeAnalysis !== 'undefined') disputeAnalysis?.close();
    syncPinnedMessages([]);
    chatPanel.classList.remove('is-peer-composing');
    if (chatPanel.finishClose) return;
    ++chatRequestToken;
    if (activeChatId || renderedChatId) ++historyNavigationEpoch;
    if (!preserveViews) clearConversationViewCache();
    messageArea.removeAttribute('aria-busy');
    messageArea.classList.remove('has-message-content');
    activeChatId = null;
    typingIndicatorLabel.textContent = '';
    renderedChatId = null;
    lastMessageId = 0;
    messagesById.clear();
    syncPinnedMessages([]);
    clearReply();
    messageInput.value = '';
    app.querySelector('[data-hots-composer-preview]')?.remove?.();
    messageInput.style.height = 'auto';
    renderComposerAttachments(null);
    syncComposerState();
    chatPanel.classList.add('has-no-chat');
    chatPanel.classList.remove('is-loading');
    conversationJumpBottom?.setAttribute('hidden', '');
    chatPanel.setAttribute('aria-label', tr('Переписка', 'Conversation'));
    setChatPanelOpen(false);
    app.querySelector('[data-group-action]').hidden = true;
    messageArea.innerHTML = `<div class="empty-conversation"><span>${iconMarkup('chat')}</span><strong>${tr('Выберите чат', 'Select a chat')}</strong><p>${tr('Откройте переписку из списка или начните новую.', 'Open a conversation from the list or start a new one.')}</p></div>`;
  };

  const closeActiveConversation = (swipeOffset = 0) => {
    globalThis.TaktMessageSelection?.reset();
    if (!activeChatId) return;
    if (typeof disputeAnalysis !== 'undefined') disputeAnalysis?.close();
    const closingChatId = activeChatId;
    swipeCloseInteractionDeadline = Number(swipeOffset) > 0 ? Date.now() + 1000 : 0;
    stopTyping(activeChatId);
    void persistDraft(activeChatId).catch(() => {});
    pendingConversationViewport = null;
    // Deactivate now so realtime cannot reopen or mark the hidden chat read.
    // Retain its exact geometry until the outgoing transition has finished.
    ++chatRequestToken;
    ++historyNavigationEpoch;
    activeChatId = null;
    try { clearConversationViewport(); } catch {}
    syncActiveConversationCard(null);
    setChatPanelOpen(false, { restoreFocus: false, userInitiated: true });
    // The outgoing surface is decoration only: the list is interactive immediately.
    const closingAnimation = animateConversationClose(closingChatId, swipeOffset);
    if (closingAnimation) chatPanel.classList.add('is-collapsing');
    let timer = 0;
    const finish = () => {
      if (chatPanel.finishClose !== finish) return;
      delete chatPanel.finishClose;
      window.clearTimeout(timer);
      closingAnimation?.cancel();
      chatPanel.classList.remove('is-collapsing');
      cacheConversationView(closingChatId);
      renderNoActiveChat({ preserveViews: true });
    };
    chatPanel.finishClose = finish;
    if (closingAnimation) {
      closingAnimation.addEventListener('finish', finish, { once: true });
      timer = window.setTimeout(finish, motionValue('--motion-surface', 300) + 60);
    } else if (mobileLayoutPreference.matches && !motionPreference.matches) timer = window.setTimeout(finish, motionValue('--motion-panel', 240) + 40);
    else finish();
  };

  const openChat = async (chatId, preserveScroll = false, reveal = true, userInitiated = false, focusMessageId = undefined) => {
    const openStarted = Date.now();
    if (!chatId) return;
    if (!userInitiated && chatNavigationToken) return;
    chatPanel.finishClose?.();
    chatId = Number(chatId);
    if (Number(activeChatId) !== chatId && typeof disputeAnalysis !== 'undefined') disputeAnalysis?.close();
    focusMessageId ??= userInitiated ? 0 : (conversationCache.get(chatId)?.focus_message_id || 0);
    const shouldMarkRead = () => !focusMessageId && conversationCanMarkRead(chatId)
      && (userInitiated || !manuallyUnreadChats.has(chatId));
    const previousChatId = activeChatId;
    const chatChanged = Number(renderedChatId) !== chatId;
    const requestToken = ++chatRequestToken;
    let openMeasured = false;
    const measureOpen = (kind) => {
      if (openMeasured || !userInitiated || !chatChanged) return;
      openMeasured = true;
      if (reveal) animateConversation();
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
        if (requestToken === chatRequestToken) recordUiMetric('chat_open_ms', kind, Date.now() - openStarted);
      }));
    };
    if (userInitiated) chatNavigationToken = requestToken;
    if (userInitiated || chatChanged) ++historyNavigationEpoch;
    let displayedCachedConversation = false;
    let stateChat = null;
    let pinnedHistorySettled = false;
    if (chatChanged) {
      stateChat = serverState?.chats.find((chat) => Number(chat.id) === chatId);
      cancelInlineMessageEdit({ discard: false });
      cacheConversationView(renderedChatId);
      if (previousChatId) stopTyping(previousChatId);
      // A restored selection is not yet a rendered composer. Saving it here
      // would overwrite its recovered draft with the initially empty textarea.
      if (previousChatId && Number(renderedChatId) === Number(previousChatId)) void persistDraft(previousChatId).catch(() => {});
      activeChatId = chatId;
      if (pinnedListDialog.open) pinnedListDialog.close();
      const cachedPins = conversationCache.get(chatId)?.pinned_messages || [];
      syncPinnedMessages(cachedPins);
      void requestJson(`/api/chats/${chatId}/pinned`, { cache: 'no-store' }).then((result) => {
        if (requestToken !== chatRequestToken || pinnedHistorySettled || Number(activeChatId) !== chatId) return;
        const pins = Array.isArray(result.pinned_messages) ? result.pinned_messages : [];
        const cached = conversationCache.get(chatId);
        if (cached) cached.pinned_messages = pins;
        syncPinnedMessages(pins);
      }).catch(() => { /* The full history response remains the compatible fallback. */ });
      conversationFollowsEnd = true;
      if (!pendingConversationViewport || Number(pendingConversationViewport.chatId) !== chatId) {
        writeConversationViewport({ userId: Number(serverState?.current_user?.id), chatId, atEnd: true, messageId: '', offset: 0 });
      }
      messageArea.setAttribute('aria-busy', 'true');
      syncActiveConversationCard(chatId, { markRead: shouldMarkRead() });
      // Show the header/composer before measuring a cached conversation.
      chatPanel.classList.remove('has-no-chat');
      if (stateChat) syncOpenChatChrome(stateChat, { markRead: shouldMarkRead() });
      const cached = conversationCache.get(chatId);
      const summaryBase = cached || (stateChat?.last_message_id
        ? { chat: stateChat, messages: [], next_before: null, focus_message_id: 0 } : null);
      if (summaryBase) {
        const summary = stateChat ? mergeLatestChatSummary(summaryBase, stateChat) : { payload: summaryBase, added: false };
        const visiblePayload = summary.payload;
        if (summary.added) conversationCache.set(chatId, visiblePayload);
        const restoredView = restoreConversationView(chatId);
        if (!restoredView || conversationDirty.has(chatId) || summary.added) renderMessages(visiblePayload, restoredView, !restoredView);
        else {
          syncPinnedMessages(visiblePayload.pinned_messages || []);
          messagesById.clear();
          visiblePayload.messages.forEach((message) => messagesById.set(String(message.id), message));
          restoreInlineMessageDraft(chatId);
          observeConversationGeometry();
          messageArea.removeAttribute('aria-busy');
        }
        displayedCachedConversation = true;
      } else renderConversationPlaceholder(chatId);
      applyDraft(chatId);
      if (reveal) {
        setChatPanelOpen(true, { userInitiated });
        if (!mobileLayoutPreference.matches) focusComposer({ force: true });
        if (displayedCachedConversation) measureOpen('warm');
      }
    } else if (reveal) setChatPanelOpen(true, { userInitiated });
    suspendConversationWarm();
    foregroundHistoryRequests += 1;
    try {
      const markRead = shouldMarkRead();
      const readUserId = Number(serverState?.current_user?.id);
      const readStartedThrough = markRead ? Number(serverState?.chats.find((chat) => Number(chat.id) === chatId)?.last_message_id || 0) : 0;
      if (markRead) manuallyUnreadChats.delete(chatId);
      if (markRead && readStartedThrough) {
        const visibleChat = serverState?.chats.find((chat) => Number(chat.id) === chatId);
        if (visibleChat) visibleChat.unread_count = 0;
        closeReadInboxItems(chatId, readStartedThrough);
        syncActiveConversationCard(chatId, { markRead: true });
        void syncAppBadge();
        syncTabNotification();
      }
      const requestBase = `/api/chats/${chatId}/messages${markRead ? '?read=1' : '?peek=1'}`;
      const readQuery = markRead ? `&through=${readStartedThrough}` : '';
      const confirmHistoryRead = (result) => {
        // A committed read still applies if the user has already left this chat.
        if (markRead) acknowledgeConversationRead(chatId, readStartedThrough, readUserId);
        return result;
      };
      const cachedBeforeRequest = !focusMessageId ? conversationCache.get(chatId) : null;
      const confirmedCached = (cachedBeforeRequest?.messages || []).filter((message) => !message.provisional);
      const newestCachedId = latestConfirmedMessageId(confirmedCached);
      const deltaStartId = confirmedCached[Math.max(0, confirmedCached.length - 21)]?.id || 0;
      const expectedLatestId = Number(serverState?.chats.find((chat) => Number(chat.id) === chatId)?.last_message_id || 0);
      const canFetchDelta = newestCachedId > 0 && expectedLatestId > newestCachedId
        && !conversationDirty.has(chatId) && !cachedBeforeRequest?.focus_message_id;
      let payload = null;
      if (canFetchDelta) {
        const delta = await requestStartupJson(`${requestBase}&after=${deltaStartId}&limit=80&complete=1${readQuery}`).then(confirmHistoryRead);
        if (requestToken !== chatRequestToken) return;
        if (!delta.next_after && delta.messages.length
            && Number(delta.messages.at(-1)?.id || 0) >= expectedLatestId) {
          payload = mergeHistoryDelta(cachedBeforeRequest, delta, deltaStartId);
        }
      }
      if (!payload) payload = await requestStartupJson(`${requestBase}&limit=80${readQuery}${focusMessageId ? `&focus=${focusMessageId}` : ''}`).then(confirmHistoryRead);
      if (requestToken !== chatRequestToken) return;
      activeChatId = chatId;
      chatPanel.classList.remove('has-no-chat');
      if ((preserveScroll || displayedCachedConversation) && !focusMessageId) {
        stateChat ||= serverState?.chats.find((chat) => Number(chat.id) === chatId);
        const current = conversationCache.get(chatId);
        if (current?.messages?.length && Number(current.messages[0].id) < Number(payload.messages[0]?.id)) {
          payload = mergeHistoryPage(current, payload);
        }
        payload = mergePendingMessagePreviews(current, payload, stateChat?.last_message_id);
      }
      if (focusMessageId && preserveScroll) {
        payload = mergeFocusedHistoryPage(conversationCache.get(chatId), payload);
      }
      rememberConversation(payload);
      if (chatChanged) pinnedHistorySettled = true;
      syncOpenChatChrome(payload.chat, { markRead, readThrough: readStartedThrough });
      renderMessages(payload, focusMessageId ? preserveScroll : displayedCachedConversation || preserveScroll, chatChanged && !displayedCachedConversation);
      if (!focusMessageId && conversationCanMarkRead(chatId)) void confirmReadWhileComposing(chatId);
      measureOpen(displayedCachedConversation ? 'warm' : 'cold');
      if (chatChanged) void warmPeerProfilePreview(chatId);
      if (chatChanged && reveal) recordUiMetric('chat_open_ms', 'history', Date.now() - openStarted);
      if (pendingConversationViewport && Number(pendingConversationViewport.chatId) === chatId) {
        pendingConversationViewport = null;
        scrollConversationToEnd(false);
      }
      syncActiveConversationCard(chatId, { markRead: markRead && Number(payload.chat.last_message_id || 0) <= readStartedThrough });
      if (focusMessageId && !preserveScroll) {
        const row = messageArea.querySelector(`[data-message-id="${Number(focusMessageId)}"]`);
        focusConversationMessage(row, false, isSearchSource(chatId, Number(focusMessageId)) ? 'search' : 'reply');
        if (payload.next_after && messageArea.scrollHeight - messageArea.scrollTop - messageArea.clientHeight <= 180) {
          void loadLaterHistory(chatId);
        }
      }
      return payload;
    } catch (error) {
      if (requestToken !== chatRequestToken) return;
      if (error?.name === 'AbortError') return null;
      if (chatChanged && !displayedCachedConversation) renderConversationPlaceholder(chatId, error.message);
      // A background/realtime refresh may briefly fail while a desktop WebView
      // is waking. Keep the usable cached conversation visible and let the
      // connection surface recover automatically instead of asking to reload.
      if (chatChanged && !displayedCachedConversation) showToast(error.message);
      else void checkConnection();
      return null;
    } finally {
      foregroundHistoryRequests = Math.max(0, foregroundHistoryRequests - 1);
      if (!foregroundHistoryRequests && serverState?.chats?.length) scheduleConversationWarm(serverState.chats);
      if (chatNavigationToken === requestToken) {
        chatNavigationToken = 0;
        // A realtime change received during navigation may be newer than this
        // response. Keep its invalidation queued until navigation can finish.
        scheduleRealtimeRefresh(false, false);
      }
      if (requestToken === chatRequestToken) {
        messageArea.removeAttribute('aria-busy');
      }
    }
  };

  const { focusConversationMessage, jumpToReplySource, navigateToSource,
    isSearchSource, syncHistoryActions, getSourceResultsContext, setSourceResultsContext, clearSearchFocus } = window.TaktMessageNavigation({
    app, messageArea, motionPreference, releaseConversationEnd, getActiveChatId: () => activeChatId,
    getRenderedChatId: () => renderedChatId, getCachedFocus: (chatId) => conversationCache.get(chatId)?.focus_message_id,
    isNavigating: () => Boolean(chatNavigationToken), openChat, showToast, tr,
  });

  const navigateToChat = (chatId, preserveScroll = false) => {
    if (pinterestActive) closePinterestSpace();
    clearSearchFocus();
    setSourceResultsContext(null);
    return openChat(chatId, preserveScroll, true, true);
  };

  const syncCurrentUserUI = (user) => {
    if (!user) return;
    profilePopover.querySelector('header strong').textContent = user.display_name;
    profilePopover.querySelector('header span').textContent = `@${user.username}`;
    app.querySelectorAll('.user-avatar').forEach((avatar) => setAvatar(avatar, user.avatar, user.display_name, user.id));
  };

  const { openPeerProfile, resetPeerProfile, loadPeerProfilePreview, warmPeerProfilePreview,
    invalidatePeerProfilePages, togglePeerBlock, getPeerAvatarDetails, getPeerWriteChatId } = window.TaktPeerProfile({
    app, chatPanel, peerProfileDialog, getState: () => serverState, getActiveChatId: () => activeChatId,
    getMediaPreviewEpoch,
    setSourceResultsContext,
    tr, showToast, setAvatar, formatPresence, openAppDialog, requestJson, openChat,
    loadState: (renderCurrent) => loadState(renderCurrent), conversationCache,
    sharedAttachments: (...args) => sharedAttachments(...args), renderSharedItems: (...args) => renderSharedItems(...args),
    attachmentPreviewUrl, cachedMediaPreview, rememberMediaPreview, loadImageSource, downloadViewerMedia,
  });

  const pinterestRect = () => {
    const rect = pinterestSurface.getBoundingClientRect();
    return {x: rect.x, y: rect.y, width: rect.width, height: rect.height, viewportWidth: innerWidth, viewportHeight: innerHeight};
  };
  const syncPinterestSurface = () => {
    if (!packagedMac || !pinterestReady) return;
    if (pinterestActive && Number(serverState?.current_user?.id) !== pinterestUserId) { closePinterestSpace(); return; }
    const visible = pinterestActive && !document.querySelector('dialog[open]') && profilePopover.hidden;
    const rect = visible ? pinterestRect() : null;
    const action = visible ? 'show' : pinterestActive ? 'hide' : 'leave';
    // Temporary modal hiding and leaving the section have different native
    // lifecycles, even though both have no surface rectangle.
    const key = JSON.stringify({action, rect});
    if (key === pinterestSurfaceKey) return;
    pinterestSurfaceKey = key;
    pinterestSurfaceQueue = pinterestSurfaceQueue.catch(() => {}).then(async () => {
      // Discard stale resize/show requests after returning to chat or opening a modal.
      if (pinterestSurfaceKey !== key && action !== 'leave') return;
      await window.__TAURI__.core.invoke('pinterest_control', {action, rect});
    }).catch(error => { pinterestSurfaceKey = ''; pinterestStatus.textContent = String(error); });
  };
  const closePinterestSpace = () => {
    pinterestActive = false;
    pinterestSpace.hidden = true;
    app.querySelector('.app-shell').classList.remove('is-pinterest-open');
    pinterestEntry.classList.remove('is-active');
    app.querySelectorAll('.rail-button[data-view]').forEach(button => button.classList.toggle('is-active', button.dataset.view === currentView));
    syncNavigationSemantics();
    syncPinterestSurface();
  };
  const openPinterestSpace = async (target) => {
    if (!packagedMac || !serverState?.current_user) return;
    pinterestUserId = Number(serverState.current_user.id);
    pinterestActive = true;
    pinterestSpace.hidden = false;
    app.querySelector('.app-shell').classList.add('is-pinterest-open');
    app.querySelectorAll('.rail-button[data-view]').forEach(button => button.classList.remove('is-active'));
    pinterestEntry.classList.add('is-active');
    syncNavigationSemantics();
    pinterestError.textContent = '';
    pinterestStatus.textContent = pinterestReady ? 'pinterest.com' : tr('Загрузка…', 'Loading…');
    target.disabled = true;
    try {
      await window.__TAURI__.core.invoke('pinterest_open', {rect: pinterestRect()});
      pinterestReady = true;
      pinterestSurfaceKey = '';
      syncPinterestSurface();
    } catch (error) { pinterestError.textContent = String(error); pinterestStatus.textContent = tr('Не удалось открыть', 'Could not open'); }
    finally { target.disabled = false; }
  };
  const pinterestPinUrl = (value) => {
    try {
      const url = new URL(String(value));
      if (url.protocol !== 'https:' || url.hostname !== 'www.pinterest.com' || url.username || url.password || !/^\/pin\/\d{1,40}\/$/.test(url.pathname)) return '';
      return `https://www.pinterest.com${url.pathname}`;
    } catch { return ''; }
  };
  const pinterestDraftText = (body, url) => `${body}${body && !body.endsWith('\n') ? '\n' : ''}${url}`;
  const openPinterestShare = async (value) => {
    const url = pinterestPinUrl(value);
    if (!url || !packagedMac || !serverState?.current_user || Number(serverState.current_user.id) !== pinterestUserId) return;
    closePinterestSpace();
    await pinterestSurfaceQueue;
    if (Number(serverState?.current_user?.id) !== pinterestUserId) return;
    pinterestShareUrl = url;
    pinterestShareList.replaceChildren();
    for (const chat of serverState.chats || []) {
      if (chat.read_only || chat.feed_key) continue;
      const button = make('button', 'forward-chat');
      button.type = 'button'; button.dataset.pinterestChatId = chat.id;
      button.disabled = chat.kind === 'direct' && (chat.blocked_by_me || chat.blocked_me);
      button.append(makeAvatar(`avatar avatar-${chat.accent || 'blue'}`, chat.avatar, chat.title), make('strong', '', chat.title));
      pinterestShareList.append(button);
    }
    if (!pinterestShareList.childElementCount) pinterestShareList.append(make('p', '', tr('Сначала создайте чат', 'Create a chat first')));
    openAppDialog(pinterestShareDialog);
  };
  const addPinterestToDraft = async (chatId) => {
    const url = pinterestPinUrl(pinterestShareUrl);
    if (!url || Number(serverState?.current_user?.id) !== pinterestUserId) return;
    const chat = serverState.chats?.find(item => Number(item.id) === chatId);
    if (!chat || chat.read_only || chat.feed_key || (chat.kind === 'direct' && (chat.blocked_by_me || chat.blocked_me))) return;
    pinterestShareList.querySelectorAll('button').forEach(button => { button.disabled = true; });
    try {
      await navigateToChat(chatId);
      if (Number(activeChatId) !== chatId || Number(serverState?.current_user?.id) !== pinterestUserId) return;
      const body = pinterestDraftText(messageInput.value, url);
      if (messageTextLength(body) > messageTextLimit) throw new Error(tr('В черновике недостаточно места для ссылки', 'Not enough room for the link in this draft'));
      // Only change text: keep existing attachments, reply target and local draft.
      messageInput.value = body;
      messageInput.dispatchEvent(new Event('input'));
      scheduleDraftSave();
      pinterestShareDialog.close(); pinterestShareUrl = '';
      messageInput.focus();
      showToast(tr('Пин добавлен в черновик — отправьте, когда будете готовы', 'Pin added to draft — send when ready'));
    } catch (error) { showToast(error.message); }
    finally { pinterestShareList.querySelectorAll('button').forEach(button => { button.disabled = false; }); }
  };
  if (packagedMac && window.__TAURI__?.event?.listen) {
    void window.__TAURI__.event.listen('pinterest-share', event => { void openPinterestShare(event.payload).catch(error => showToast(String(error))); })
      .catch(error => { pinterestError.textContent = String(error); });
    void window.__TAURI__.event.listen('pinterest-load', event => { if (pinterestActive) pinterestStatus.textContent = event.payload ? 'pinterest.com' : tr('Загрузка…', 'Loading…'); }).catch(() => {});
    void window.__TAURI__.event.listen('pinterest-error', event => { pinterestStatus.textContent = String(event.payload); }).catch(() => {});
    new ResizeObserver(syncPinterestSurface).observe(pinterestSurface);
    for (const dialog of app.querySelectorAll('dialog')) {
      new MutationObserver(syncPinterestSurface).observe(dialog, {attributes: true, attributeFilter: ['open']});
    }
    new MutationObserver(syncPinterestSurface).observe(profilePopover, {attributes: true, attributeFilter: ['hidden']});
    window.addEventListener('resize', syncPinterestSurface);
  }

  const { openForwardDialog, closeForwardDialog, forwardToChat } = window.TaktMessageForwarding({
    app, getState: () => serverState, make, makeAvatar, formatPresence, tr, openAppDialog,
    requestJson, loadState: (renderCurrent) => loadState(renderCurrent), navigateToChat, playSound, showToast,
  });

  const clearProfilePreviewUrl = () => {
    if (profilePreviewUrl) URL.revokeObjectURL(profilePreviewUrl);
    profilePreviewUrl = '';
  };

  const { closeAvatarCrop, closeOpenAvatarCrop, applyAvatarCrop } = window.TaktAvatarCrop({
    app, profileAvatarInput, profileError, openAppDialog, tr, showToast,
    setPendingAvatar(file, crop) { pendingProfileAvatarFile = file; pendingProfileAvatarCrop = crop; },
    updatePreview(blob) {
      clearProfilePreviewUrl();
      profilePreviewUrl = URL.createObjectURL(blob);
      setAvatar(profileAvatarPreview, profilePreviewUrl, profileForm.elements.display_name.value);
    },
  });

  const openProfileSettings = () => {
    const user = serverState?.current_user;
    if (!user) return;
    profilePopover.hidden = true;
    clearProfilePreviewUrl();
    pendingProfileAvatarFile = null;
    pendingProfileAvatarCrop = null;
    profileAvatarInput.value = '';
    profileForm.elements.display_name.value = user.display_name || '';
    profileForm.elements.username.value = `@${user.username || ''}`;
    profileForm.elements.bio.value = user.bio || '';
    profileError.hidden = true;
    setAvatar(profileAvatarPreview, user.avatar, user.display_name, user.id);
    app.querySelector('[data-remove-profile-avatar]').hidden = !isAvatarImage(user.avatar);
    openAppDialog(profileDialog);
    if (!mobileLayoutPreference.matches) window.setTimeout(() => {
      if (profileDialog.open) profileForm.elements.display_name.focus();
    }, 30);
  };

  const refreshAfterChatRemoval = async (removedChatId) => {
    discardConversationView(removedChatId);
    conversationCache.delete(Number(removedChatId));
    conversationWindows.delete(Number(removedChatId));
    conversationRenderStart.delete(Number(removedChatId));
    if (Number(activeChatId) === Number(removedChatId)) activeChatId = null;
    await loadState(true);
    if (activeChatId) await openChat(activeChatId, false, !window.matchMedia('(max-width: 820px)').matches);
    else renderNoActiveChat();
  };

  const { openTrash, closeTrash, moveChatToTrash, restoreTrashedChat, deleteTrashedChat } = window.TaktChatTrash({
    app, getLocale: () => currentLocale, getState: () => serverState, profilePopover,
    make, makeAvatar, iconMarkup, tr, requestJson, openAppDialog, showToast,
    closeChatCardMenu: () => closeChatCardMenu(), clearManualUnread: (chatId) => manuallyUnreadChats.delete(chatId),
    refreshAfterChatRemoval, loadState: (renderCurrent) => loadState(renderCurrent),
  });

  const saveProfileSettings = async () => {
    const submit = app.querySelector('[data-profile-save]');
    submit.disabled = true;
    profileError.hidden = true;
    try {
      let payload = await requestJson('/api/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          display_name: profileForm.elements.display_name.value,
          bio: profileForm.elements.bio.value,
        }),
      });
      const avatarFile = pendingProfileAvatarFile;
      if (avatarFile) {
        const form = new FormData(); form.append('file', avatarFile);
        if (avatarFile.type === 'image/gif' && pendingProfileAvatarCrop) {
          form.append('crop_x', pendingProfileAvatarCrop.x.toFixed(4));
          form.append('crop_y', pendingProfileAvatarCrop.y.toFixed(4));
          form.append('crop_size', pendingProfileAvatarCrop.size.toFixed(4));
        }
        payload = await requestJson('/api/profile/avatar', { method: 'PUT', body: form });
      }
      serverState.current_user = payload.user;
      syncCurrentUserUI(payload.user);
      pendingProfileAvatarFile = null;
      pendingProfileAvatarCrop = null;
      clearProfilePreviewUrl();
      profileDialog.close();
      showToast(tr('Настройки сохранены', 'Settings saved'));
    } catch (error) {
      profileError.textContent = error.message;
      profileError.hidden = false;
    } finally { submit.disabled = false; }
  };

  const removeProfileAvatar = async () => {
    const remove = app.querySelector('[data-remove-profile-avatar]');
    remove.disabled = true;
    profileError.hidden = true;
    try {
      const payload = await requestJson('/api/profile/avatar', { method: 'DELETE' });
      serverState.current_user = payload.user;
      syncCurrentUserUI(payload.user);
      pendingProfileAvatarFile = null;
      pendingProfileAvatarCrop = null;
      clearProfilePreviewUrl();
      profileAvatarInput.value = '';
      setAvatar(profileAvatarPreview, payload.user.avatar, payload.user.display_name, payload.user.id);
      remove.hidden = true;
      showToast(tr('Аватар удалён', 'Avatar removed'));
    } catch (error) {
      profileError.textContent = error.message;
      profileError.hidden = false;
    } finally { remove.disabled = false; }
  };

  let stateRequestSequence = 0;
  let stateCommittedSequence = 0;
  let stateCommittedEventCursor = 0;
  const beginStateRequest = () => ++stateRequestSequence;
  const resetStateSynchronization = () => {
    ++startupViewGeneration;
    recordingOwnerEpoch += 1;
    resetSharedContext();
    window.TaktFirebasePush?.clearRegistration?.();
    cancelVoiceRecording();
    stateCommittedSequence = ++stateRequestSequence;
    window.clearTimeout(realtime.catchupNotificationTimer);
    realtime.catchupNotificationTimer = 0;
    realtime.catchupNotification = null;
    realtime.realtimeCursor = 0;
    stateCommittedEventCursor = 0;
    remoteTypingByChat.clear();
    chatPanel.classList.remove('is-peer-composing');
    typingReadConfirmed.clear();
    typingReadPending.clear();
    typingIndicatorLabel.textContent = '';
  };
  const stateSnapshotCanCommit = (requestSequence, eventCursor) => {
    if (requestSequence < stateCommittedSequence) return false;
    if (serverState && Number(eventCursor || 0) < Math.max(realtime.realtimeCursor, stateCommittedEventCursor)) return false;
    stateCommittedSequence = requestSequence;
    stateCommittedEventCursor = Math.max(stateCommittedEventCursor, Number(eventCursor || 0));
    return true;
  };

  const preserveAcknowledgedReads = (nextState, requestSequence) => {
    const userId = Number(nextState.current_user?.id);
    for (const chat of nextState.chats || []) {
      const key = `${userId}:${Number(chat.id)}`;
      const confirmed = typingReadConfirmed.get(key);
      if (!confirmed || Number(chat.last_message_id || 0) > confirmed.through) continue;
      if (requestSequence <= confirmed.sequence) chat.unread_count = 0;
      else if (chat.unread_count) typingReadConfirmed.delete(key);
    }
    for (const item of nextState.inbox || []) {
      const confirmed = typingReadConfirmed.get(`${userId}:${Number(item.chat_id)}`);
      if (confirmed && requestSequence <= confirmed.sequence && item.status === 'active'
          && Number(item.message_id || 0) <= confirmed.through) item.status = 'done';
    }
  };

  const loadState = async (renderCurrent = true) => {
    const requestSequence = beginStateRequest();
    const nextState = await requestStartupJson('/api/state');
    const nextEventCursor = Number(nextState.event_cursor || 0);
    if (!stateSnapshotCanCommit(requestSequence, nextEventCursor)) return serverState;
    if (cachedStartupPending) {
      if (Number(serverState?.current_user?.id) !== Number(nextState.current_user?.id)) {
        ++chatRequestToken; activeChatId = null; renderedChatId = null; pendingConversationViewport = null;
        clearConversationViewCache(); conversationCache.clear(); resetConversationCacheOwner();
        optimisticMessagesByChat.clear(); outboxOperationsByChat.clear(); pendingSendsByChat.clear();
        renderNoActiveChat();
      }
      cachedStartupPending = false;
      ++startupViewGeneration;
    }
    const previousSignature = listStateSignature(serverState);
    // A snapshot can arrive ahead of the event stream. It must not acknowledge
    // unseen messages, receipts or calls while that stream is running/retrying.
    if (!realtime.realtimeRunning) realtime.realtimeCursor = Math.max(realtime.realtimeCursor, nextEventCursor);
    preserveAcknowledgedReads(nextState, requestSequence);
    const activeChatIsVisible = conversationCanMarkRead(activeChatId);
    let acknowledgeVisibleChat = 0;
    if (activeChatIsVisible && !manuallyUnreadChats.has(Number(activeChatId))) {
      const visibleChat = nextState.chats.find((chat) => chat.id === activeChatId);
      if (visibleChat && Number(visibleChat.unread_count || 0) > 0
          && Number(visibleChat.last_sender_id) !== Number(nextState.current_user?.id)
          && messageArea.querySelector(`[data-message-id="${Number(visibleChat.last_message_id)}"]`)) {
        visibleChat.unread_count = 0;
        acknowledgeVisibleChat = Number(activeChatId);
      }
    }
    preserveAcknowledgedDrafts(nextState);
    preserveAcknowledgedNotificationModes(nextState);
    const listChanged = previousSignature !== listStateSignature(nextState);
    if (serverState?.current_user?.id !== nextState.current_user?.id && typeof disputeAnalysis !== 'undefined') disputeAnalysis?.close();
    serverState = nextState;
    void startupCache?.save(nextState).catch(() => {});
    void flushDeferredChatNotifications();
    if (acknowledgeVisibleChat) void confirmReadWhileComposing(acknowledgeVisibleChat);
    if (activeChatId && !composerSendLocks.has(composerKey(activeChatId))) {
      const localDraft = localComposerDrafts.get(composerKey(activeChatId));
      const remoteDraft = (nextState.drafts || []).find((draft) => Number(draft.chat_id) === Number(activeChatId));
      if (!localDraft?.dirty && !localDraft?.pendingItems && !localDraft?.attachments?.length
          && (remoteDraft?.body || '') !== messageInput.value) applyDraft(Number(activeChatId));
    }
    syncAppearanceFromState(nextState.appearance);
    syncAttentionIndicator();
    void syncAppBadge();
    syncTabNotification();
    const currentIds = new Set(serverState.inbox.filter((item) => item.status === 'active').map((item) => `${item.id}:${item.message_id || 0}`));
    if (lastKnownInboxIds.size && document.hidden && !backgroundPushEnabled && 'Notification' in window) {
      const incoming = serverState.inbox.find((item) => item.status === 'active' && !lastKnownInboxIds.has(`${item.id}:${item.message_id || 0}`)
        && chatMessageNotificationAllowed(serverState.chats.find((chat) => Number(chat.id) === Number(item.chat_id)), item));
      if (incoming && Notification.permission === 'granted') new Notification(`Takt · ${incoming.title}`, {
        body: incoming.body ? messageSummaryText(incoming) : tr('Новое сообщение', 'New message'),
        icon: incoming.notification_avatar || appIconUrl,
        badge: appIconUrl,
      });
    }
    lastKnownInboxIds = currentIds;
    if (renderCurrent && listChanged) switchView(currentView);
    syncCurrentUserUI(serverState.current_user);
    checkNativeAppUpdate();
    const sessionCount = settingsDialog.querySelector('[data-action="sessions"] b');
    if (sessionCount) sessionCount.textContent = String(serverState.session_count || 1);
    if (activeChatId && !serverState.chats.some((chat) => Number(chat.id) === Number(activeChatId))) activeChatId = null;
    if (!activeChatId && serverState.chats.length) {
      const savedViewport = readConversationViewport(serverState.current_user?.id);
      const savedChat = savedViewport && serverState.chats.some((chat) => Number(chat.id) === Number(savedViewport.chatId));
      if (savedChat) {
        activeChatId = savedViewport.chatId;
        pendingConversationViewport = savedViewport;
      }
    }
    if (!activeChatId) renderNoActiveChat();
    if (serverState.incoming_call && (!currentCall || currentCall.id !== serverState.incoming_call.id)) showIncomingCall(serverState.incoming_call);
    refreshHeaderStatus();
    if (isConversationCacheOwner(serverState.current_user?.id)) scheduleConversationWarm(serverState.chats);
    return serverState;
  };

  const bootAuthenticated = async () => {
    if (!serverState) beginInitialBoot();
    const state = await loadState(true);
    const generation = startupViewGeneration;
    const ownsBoot = () => generation === startupViewGeneration && !authDialog.open
      && Number(state?.current_user?.id) === Number(serverState?.current_user?.id);
    // Validate the network session independently of local storage. Before
    // enabling writes, let any in-flight restoration of local drafts settle.
    if (!cachedStartupLocalReady && cachedStartupRestoreTask) await waitForClientOperation(cachedStartupRestoreTask).catch(() => {});
    if (!ownsBoot()) return;
    setMediaFavoritesAccount(state.current_user.id);
    // Restore the selected snapshot first; the remaining optional cache must
    // not hold realtime or the UI behind a slow archive/media-metadata read.
    // Drafts and the durable outbox still finish before enabling the composer.
    const localRestore = Promise.all([restoreOutbox(), restoreComposerDrafts()])
      .then(() => null, (error) => error);
    await waitForClientOperation(hydrateConversationCache(state.current_user.id, state.chats, { priorityChatId: Number(activeChatId) || 0 }));
    if (!ownsBoot()) return;
    startRealtime();
    try {
      const restoreError = await waitForClientOperation(localRestore);
      if (restoreError) throw restoreError;
      if (!ownsBoot()) return;
    } catch (error) {
      realtime.realtimeRunning = false;
      realtime.realtimeAbort?.abort();
      throw error;
    }
    void loadFavoriteMedia().catch(() => {});
    if (activeChatId) {
      const revealChat = !window.matchMedia('(max-width: 820px)').matches;
      void openChat(activeChatId, false, revealChat).catch(() => {});
    }
    else { renderNoActiveChat(); scheduleConversationWarm(state.chats); }
    void heartbeatPresence();
    if (nativeNotificationsSupported() || ('Notification' in window && Notification.permission === 'granted')) {
      const promptForNativeNotifications = nativeFcmSupported() && nativeNotificationPromptNeeded();
      void runNotificationOperation(() => syncPushSubscription(promptForNativeNotifications))
        .catch((error) => { if (promptForNativeNotifications) showToast(error.message); });
    }
    completeInitialBoot();
    focusComposer({ force: true });
    cachedStartupLocalReady = true;
    syncComposerState();
    outboxSessionPaused = false;
    scheduleOutboxFlush();
  };

  const { finishComposerTransfer, sendMessage } = window.TaktComposerSend({
    app, tr, showToast, messageInput, conversationCache, composerSendLocks, composerPreparationStates, composerImagePreparations,
    localComposerDrafts, draftSyncChains, outboxMemory, outboxChannel, outboxTabId, composerKey, captureLocalComposer,
    androidBlobStorage, durableBlobCopy, durableOutboxCopy, getDetachedBlobCopy, attachmentStorageUnavailable, composerStorageErrorCopy,
    writeComposerRecord, writeComposerJournal, listOutboxItems, outboxStoreOperation, prepareOutboxPreviewFrames, scheduleOutboxFlush,
    renderOutboxItem, showVolatileAttachmentWarning, showComposerSaveError, composerTextAfterSend, composerEditingDraft, composerFollowingDraft,
    clearReply, stopTyping, persistDraft, scheduleDraftSave, focusComposer, syncComposerState, syncComposerCharacterCount,
    messageTextLength, messageTextLimit, waitForClientOperation, openChat,
    getState: () => serverState, getChatId: () => activeChatId, getCompressUploads: () => compressUploads,
    closeFloatingMenus: () => closeFloatingMenus(),
    prepareAttachmentForUpload: (...args) => prepareAttachmentForUpload(...args),
    renderComposerAttachments: (chatId) => renderComposerAttachments(chatId),
    clearComposerAttachments: (chatId) => clearComposerAttachments(chatId),
    syncHotsComposerPreview: () => syncHotsComposerPreview(),
  });

  const { prepareAttachmentForUpload, uploadAttachment, uploadAttachmentAlbum } = window.TaktAttachmentUpload({
    normalizedImageFile, enqueueOutboxItem, tr, showToast, formatSize, getCompression: () => compressUploads,
    getChatId: () => activeChatId, getUserId: () => serverState?.current_user?.id, getRecordingEpoch: () => recordingOwnerEpoch,
  });

  const { releaseComposerAttachment, renderComposerAttachments, clearComposerAttachments, stageComposerFiles,
    warmComposerImages, syncComposerAttachmentCount } = window.TaktComposerAttachments({
    app, composerAttachments, composerAttachmentCount, composerAttachmentDrafts, composerPreparationStates,
    composerImagePreparations, preparedComposerUploadBlobs, composerDraftAttachments, composerKey, messageInput,
    tr, getLocale: () => currentLocale, getChatId: () => activeChatId, getCompression: () => compressUploads,
    make, iconMarkup, showToast, normalizedImageFile, prepareVideoThumbnail, syncComposerState, persistDraft,
    durableBlobCopy, durableAttachmentCopy, attachmentStorageUnavailable, prepareAttachmentForUpload, androidBlobStorage,
    mobileLayoutPreference, dismissMobileKeyboard, focusComposer,
  });

  const { pasteClipboardFiles } = window.TaktAttachmentIntake({
    attachmentDropZone, chatPanel, messageArea, messageInput, stageComposerFiles, getChatId: () => activeChatId,
  });

  const copyMessageToClipboard = async (message) => {
    if (!message) return;
    const raw = String(message.body || '');
    const body = globalThis.TaktTextFormatting ? globalThis.TaktTextFormatting.plain(globalThis.TaktTextFormatting.parse(raw)) : raw;
    if (body) {
      try {
        await navigator.clipboard.writeText(body);
      } catch {
        const helper = document.createElement('textarea'); helper.value = body; helper.style.position = 'fixed'; helper.style.opacity = '0';
        document.body.append(helper); helper.select(); document.execCommand('copy'); helper.remove();
      }
      showToast(tr('Текст скопирован', 'Text copied'));
      return;
    }
    const mediaUrl = message.media?.url || (previewableAttachmentKind(message.attachment?.content_type) === 'image' ? attachmentViewUrl(message.attachment) : '');
    if (mediaUrl && navigator.clipboard?.write && window.ClipboardItem) {
      try {
        const response = await fetch(mediaUrl, { credentials: 'same-origin' });
        const blob = await response.blob();
        await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })]);
        showToast(tr('Изображение скопировано', 'Image copied'));
        return;
      } catch { /* fall through to a text copy */ }
    }
    const text = message.attachment?.name || mediaUrl;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const helper = document.createElement('textarea'); helper.value = text; helper.style.position = 'fixed'; helper.style.opacity = '0';
      document.body.append(helper); helper.select(); document.execCommand('copy'); helper.remove();
    }
    showToast(tr('Сообщение скопировано', 'Message copied'));
  };

  const { startRecording, cancelVoiceRecording } = window.TaktVoiceRecording({
    app, tr, showToast, uploadAttachment, getChatId: () => activeChatId,
    getState: () => serverState, getEpoch: () => recordingOwnerEpoch, getLocale: () => currentLocale,
  });

  const updateInbox = (itemId, status, note = '', remindAt = '') => requestJson(`/api/inbox/${itemId}`, {
    method: 'PATCH', body: JSON.stringify({ status, note, remind_at: remindAt })
  });

  const openLater = (target) => {
    const card = target.closest('.inbox-card');
    pendingLaterMessageId = Number(target.closest('.message-row')?.dataset.messageId || menuMessage?.id || 0) || null;
    const matchingInbox = pendingLaterMessageId ? serverState?.inbox.find((item) => Number(item.message_id) === pendingLaterMessageId) : null;
    pendingInboxId = Number(card?.dataset.inboxId || matchingInbox?.id || (!pendingLaterMessageId && serverState?.inbox.find((item) => item.chat_id === activeChatId)?.id));
    if (!pendingInboxId && !pendingLaterMessageId) { showToast(tr('Для этого сообщения напоминание уже не нужно', 'This message no longer needs a reminder')); return; }
    const item = serverState?.inbox.find((candidate) => candidate.id === pendingInboxId);
    app.querySelector('[data-later-note]').value = item?.note || '';
    openAppDialog(laterDialog);
  };

  const markDone = async (target) => {
    const card = target.closest('.inbox-card');
    const id = Number(card?.dataset.inboxId || serverState?.inbox.find((item) => item.chat_id === activeChatId)?.id);
    if (!id) { showToast(tr('Всё уже разобрано', 'Everything is already handled')); return; }
    card?.classList.add('is-resolving');
    try { await updateInbox(id, 'done'); await loadState(true); showToast(tr('Отмечено как готовое', 'Marked as done')); }
    catch (error) { card?.classList.remove('is-resolving'); showToast(error.message); }
  };

  const { sharedAttachments, renderSharedItems, openShared, resetSharedMaterials } = window.TaktSharedMaterials({
    app, getState: () => serverState, getLocale: () => currentLocale, getActiveChatId: () => activeChatId,
    make, tr, iconMarkup, requestJson, openAppDialog, closeFloatingMenus: () => closeFloatingMenus(),
    attachmentPreviewUrl, attachmentPreviewImage, attachmentPreviewLabel, previewableAttachmentKind,
    attachmentPlaybackUrl, attachmentViewUrl, imageAttachmentType, mediaFavoriteKey,
    loadImageSource, applyMediaSpoiler, formatSize, extractMessageLinks, downloadViewerMedia,
    navigateToSource: (chatId, messageId, close) => navigateToSource('shared', chatId, messageId, close),
  });

  const resetSharedContext = () => {
    clearSearchFocus();
    setSourceResultsContext(null);
    globalThis.TaktTextFormatting?.reset();
    globalThis.TaktMessageSelection?.reset();
    invalidatePeerProfilePages();
    if (mediaViewer.open && getViewerSource()?.closest('[data-shared-dialog], [data-peer-profile-dialog]')) closeMediaViewer();
    resetSharedMaterials();
    resetPeerProfile();
  };

  const isMessageSearchShortcut = (event) => !event.altKey && !event.shiftKey
    && !event.isComposing && (event.ctrlKey || event.metaKey)
    && (event.code === 'KeyF' || ['f', 'а'].includes(event.key.toLowerCase()));
  const messageSearchChatScope = (chatId) => Number(chatId) || null;
  const { openSearch, closeSearch, resetSearch } = window.TaktMessageSearch({
    app, getState: () => serverState, getLocale: () => currentLocale, getActiveChatId: () => activeChatId,
    make, makeAvatar, tr, requestJson, waitForClientOperation, compactMediaPreview, attachmentPreviewLabel,
    openAppDialog, closeFloatingMenus: () => closeFloatingMenus(),
    navigateToSource: (chatId, messageId, close) => navigateToSource('search', chatId, messageId, close),
  });

  const { addPerson } = window.TaktPeoplePicker({
    app, peopleInput, newChatForm, make, makeAvatar, tr, requestJson, animateCollection, showToast,
  });

  const { positionPopover, openChatCardMenu, closeChatCardMenu, selectedReplyFragment,
    openMessageMenu, closeMessageMenu, closeFloatingMenus, takeMenuReplySelection } = window.TaktConversationMenus({
    app, messageArea, messageInput, chatCardMenu, messageMenu, headerMenu, messagesById, pinnedMessageIds,
    getState: () => serverState, getActiveChatId: () => activeChatId,
    onChatMenu: chatId => { menuChatId = chatId; }, onMessageMenu: message => { menuMessage = message; },
    showPopover, hidePopover, showReplyTarget, scheduleDraftSave, hasSelectedTextWithin,
    isEditableOwnMessage: message => isEditableOwnMessage(message), isFavoriteMedia: media => Boolean(getFavoriteMedia(mediaFavoriteKey(media))),
    mobileLayoutPreference, clearMobileMessageSelection, dismissMobileKeyboard, tr,
  });
  disputeAnalysis = window.TaktDisputeUI?.createController({
    dialog: app.querySelector('[data-dispute-dialog]'), privacy: window.TaktDisputePrivacy,
    context: () => serverState?.current_user?.id && activeChatId ? `${serverState.current_user.id}/${activeChatId}` : null,
    candidates: () => [...messageArea.querySelectorAll('.message-row[data-message-id]')]
      .map((row) => messagesById.get(String(row.dataset.messageId)))
      .filter((message) => message && !message.deleted && !message.pending && !message.failed
        && message.kind !== 'system' && typeof message.body === 'string' && message.body.trim()
        && !(message.media && /^(?:GIF|Стикер|Sticker)$/i.test(message.body.trim()))
        && !(message.voice && /^(?:Голосовое сообщение|Voice message|Аудио|Audio)$/i.test(message.body.trim())))
      .map((message) => ({ id: message.id, kind: message.kind, body: message.body, sender: message.sender,
        sender_id: message.sender_id, sender_username: message.sender_username || message.username })),
    people: () => {
      const chat = serverState?.chats.find((item) => Number(item.id) === Number(activeChatId));
      const people = [serverState?.current_user, ...(chat?.members || []),
        ...[...messagesById.values()].map((message) => ({ id: message.sender_id, name: message.sender, username: message.sender_username || message.username }))]
        .filter(Boolean).map((person) => ({ id: person.id, name: person.display_name || person.name, username: person.username }));
      return [...new Map(people.map((person) => [JSON.stringify([person.id, person.name, person.username]), person])).values()];
    },
    request: requestJson, openDialog: openAppDialog, tr,
  });

  const toggleReaction = async (messageId, emoji) => {
    const current = messagesById.get(String(messageId));
    if (!current) return;
    const active = !current.reactions?.some(reaction => reaction.emoji === emoji && reaction.mine);
    const optimistic = withReactionState(current, emoji, active, serverState?.current_user);
    messagesById.set(String(messageId), optimistic);
    const chatKind = serverState?.chats.find((chat) => chat.id === activeChatId)?.kind || 'direct';
    const row = messageArea.querySelector(`[data-message-id="${messageId}"]`);
    syncMessageRowState(row, optimistic, chatKind);
    playMotion(row?.querySelector('.message-reactions') || row?.querySelector('.message-bubble'), [
      { transform: 'scale(.985)' }, { transform: 'scale(1.012)' }, { transform: 'scale(1)' },
    ], { duration: 170 });
    await enqueueOutboxOperation({
      key: `reaction-${messageId}-${emoji}`, chatId: activeChatId, method: 'PUT',
      url: `/api/messages/${messageId}/reactions`, payload: { emoji, active }, operation: 'reaction',
    }).catch(error => {
      // A failed local write must not leave an unsendable optimistic reaction.
      // A newer tap owns its own state and must never be reverted by this one.
      if (messagesById.get(String(messageId)) === optimistic) {
        const restored = applyOutboxOperations(current, Number(current.chat_id || activeChatId));
        messagesById.set(String(messageId), restored);
        syncMessageRowState(row, restored, chatKind);
      }
      showToast(error.message);
    });
  };

  let pendingMobileMessageTap = null;
  let pressedMobileMessage = null;
  const clearMobileMessagePress = () => {
    pressedMobileMessage?.classList.remove('is-tap-pressed');
    pressedMobileMessage = null;
  };
  const pressMobileMessage = (row) => {
    clearMobileMessagePress();
    pressedMobileMessage = row;
    row?.classList.add('is-tap-pressed');
  };
  const cancelPendingMobileMessageTap = () => {
    if (pendingMobileMessageTap) window.clearTimeout(pendingMobileMessageTap.timer);
    pendingMobileMessageTap = null;
    clearMobileMessagePress();
  };
  messageArea.addEventListener('scroll', cancelPendingMobileMessageTap, { passive: true });
  document.addEventListener('pointerup', clearMobileMessagePress, { passive: true });
  window.addEventListener('blur', cancelPendingMobileMessageTap);
  window.addEventListener('pagehide', cancelPendingMobileMessageTap);
  app.addEventListener('change', (event) => {
    const choice = event.target.closest('[data-feed-show-in-chats]');
    if (!choice) return;
    if (!setFeedShownInChats(choice.dataset.feedShowInChats, choice.checked)) {
      showToast(tr('Выбор сохранится только до закрытия приложения.', 'This choice will last until the app closes.'));
    }
  });

  app.addEventListener('click', (event) => {
    if (!pendingMobileMessageTap) return;
    const sameRow = event.target.closest?.('.message-bubble-stack')?.closest('.message-row[data-message-id]') === pendingMobileMessageTap.row;
    const control = event.target.closest?.('button, a, input, textarea, select, video, audio, [contenteditable="true"], [role="button"]');
    if (!sameRow || control) cancelPendingMobileMessageTap();
  }, true);

  messageArea.addEventListener('dblclick', (event) => {
    if (mobileLayoutPreference.matches || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const target = event.target;
    const row = target.closest?.('.message-row[data-message-id]');
    if (!row || !messageArea.contains(row) || row.matches('.is-system, .is-deleted, .is-pending, .is-failed, .is-editing')) return;
    if (!target.closest('.message-bubble') || target.closest('a, button, input, textarea, select, video, audio, img, figure, [contenteditable="true"], [role="button"], [data-open-media], [data-inline-message-editor]')) return;
    // Do not prevent the browser's word selection; links and media retain
    // their own click and double-click behavior.
    const messageId = Number(row.dataset.messageId);
    const message = messagesById.get(String(messageId));
    if (!messageId || !message || message.deleted || message.pending || message.failed || message.kind === 'system') return;
    if (message.reactions?.some((reaction) => reaction.emoji === '❤️' && reaction.mine)) return;
    void toggleReaction(messageId, '❤️');
  });

  const { readInlineMessageDraft, captureInlineMessageDraft, markInlineMessageDraftDeleted, restoreInlineMessageDraft,
    cancelInlineMessageEdit, isEditableOwnMessage, startInlineMessageEdit, latestEditableOwnMessage, resetInlineEditDrafts } = window.TaktInlineMessageEdit({
    getState: () => serverState, getActiveChatId: () => activeChatId, messageArea, messagesById, mobileLayoutPreference,
    messageTextLength, messageTextLimit, messageBodyElement, messageRow, enqueueOutboxOperation, releaseConversationEnd,
    closeFloatingMenus, make, tr, iconMarkup, showToast,
  });

  const openEditMessage = () => startInlineMessageEdit(menuMessage);

  const updatePinnedMessage = async (message, pinned) => {
    const messageId = Number(message?.id);
    const chatId = Number(message?.chat_id || activeChatId);
    if (!messageId || !chatId || message?.deleted) return;
    const mutation = { url: `/api/messages/${messageId}/pin`, method: pinned ? 'PUT' : 'DELETE' };
    closeFloatingMenus();
    if (!pinned) {
      const userId = Number(serverState?.current_user?.id);
      const confirmed = await requestAppConfirmation({
        title: tr('Открепить сообщение?', 'Unpin message?'),
        message: tr('Оно останется в переписке, но исчезнет из закреплённых у участников.', 'It will remain in the conversation but leave the participants’ pinned messages.'),
        acceptLabel: tr('Открепить', 'Unpin'), cancelLabel: tr('Отмена', 'Cancel'),
      });
      if (!confirmed || Number(serverState?.current_user?.id) !== userId) return;
    }
    try {
      const payload = await requestJson(mutation.url, { method: mutation.method });
      const cached = conversationCache.get(chatId);
      if (cached) rememberConversation({ ...cached, pinned_messages: payload.pinned_messages || [] }, { persist: false });
      if (Number(activeChatId) === chatId) syncPinnedMessages(payload.pinned_messages || []);
      showToast(pinned ? tr('Сообщение закреплено', 'Message pinned') : tr('Сообщение откреплено', 'Message unpinned'));
    } catch (error) { showToast(error.message); }
  };

  const deleteSelectedMessage = async () => {
    const selectedMessage = menuMessage;
    if (!selectedMessage?.mine) return;
    const id = Number(selectedMessage.id); const chatId = Number(activeChatId);
    closeFloatingMenus();
    const confirmed = await requestAppConfirmation({
      title: tr('Удалить сообщение?', 'Delete message?'),
      message: tr('Сообщение исчезнет у всех участников. Это действие нельзя отменить.', 'The message will disappear for everyone. This action cannot be undone.'),
      acceptLabel: tr('Удалить', 'Delete'), cancelLabel: tr('Отмена', 'Cancel'), tone: 'danger',
    });
    if (!confirmed || Number(activeChatId) !== chatId) return;
    const currentMessage = messagesById.get(String(id));
    if (!currentMessage?.mine || currentMessage.deleted) return;
    removeConversationMessage(chatId, id);
    await enqueueOutboxOperation({ key: `delete-${id}`, chatId, method: 'DELETE', url: `/api/messages/${id}`, operation: 'delete' });
  };

  const openReportMessage = () => {
    if (!menuMessage || menuMessage.mine || menuMessage.kind === 'system') return;
    reportingMessage = menuMessage;
    reportForm.reset();
    reportError.hidden = true;
    closeFloatingMenus();
    openAppDialog(reportDialog);
  };

  const { loadGroupModeration, handleReportAction, handleInviteAction } = window.TaktGroupModeration({
    app, groupModeration, getActiveChatId: () => activeChatId, getLocale: () => currentLocale,
    make, tr, formatTime, requestJson, openChat, showToast,
  });

  const { openSummary, closeSummary } = window.TaktChatSummary({
    app, getActiveChatId: () => activeChatId, getUserId: () => serverState?.current_user?.id,
    getLocale: () => currentLocale, make, tr, formatTime, openAppDialog, closeFloatingMenus, requestJson,
  });

  const renderMembers = (payload) => {
    groupPayload = payload; memberList.replaceChildren();
    app.querySelector('#group-title').textContent = payload.chat.title;
    const canManage = payload.current_role === 'admin';
    memberAddForm.hidden = !canManage;
    app.querySelector('[data-action="create-invite"]').hidden = !canManage;
    groupModeration.hidden = !canManage;
    payload.members.forEach((member) => {
      const row = make('div', 'member-row');
      row.append(makeAvatar('avatar avatar-blue', member.avatar, member.display_name));
      const copy = make('div'); copy.append(make('strong', '', member.display_name), make('small', '', `@${member.username} · ${member.role === 'admin' ? tr('администратор', 'admin') : tr('участник', 'member')}`)); row.append(copy);
      if (canManage && member.id !== serverState.current_user.id) {
        const roleButton = make('button', '', member.role === 'admin' ? tr('Сделать участником', 'Make member') : tr('Сделать администратором', 'Make admin'));
        roleButton.type = 'button'; roleButton.dataset.memberAction = 'role'; roleButton.dataset.memberId = member.id; roleButton.dataset.memberRole = member.role === 'admin' ? 'member' : 'admin';
        const remove = make('button', 'danger-action', tr('Убрать', 'Remove')); remove.type = 'button'; remove.dataset.memberAction = 'remove'; remove.dataset.memberId = member.id;
        row.append(roleButton, remove);
      }
      memberList.append(row);
    });
  };

  const openGroup = async () => {
    closeFloatingMenus();
    const error = app.querySelector('[data-group-error]'); error.hidden = true;
    try {
      const payload = await requestJson(`/api/chats/${activeChatId}/members`);
      renderMembers(payload); openAppDialog(groupDialog);
      if (payload.current_role === 'admin') void loadGroupModeration();
    }
    catch (requestError) { showToast(requestError.message); }
  };

  const eraseDeletedAccountRecords = async (userId) => {
    // Only this account's indexed records are removed; other accounts and device
    // keys keep their databases. All normal writers are stopped before this runs.
    await Promise.allSettled([...composerWriteChains.values()]);
    await startupCache?.settled();
    const startupDatabase = await openStartupDatabase();
    const startupDeletion = startupDatabase.transaction('accounts', 'readwrite');
    startupDeletion.objectStore('accounts').delete(Number(userId));
    await waitForClientOperation(new Promise((resolve, reject) => {
      startupDeletion.oncomplete = resolve;
      startupDeletion.onerror = startupDeletion.onabort = () => reject(startupDeletion.error);
    }), 12000, () => startupDeletion.abort());
    const sources = [
      [openConversationDatabase, ['snapshots', 'mediaDimensions']],
      [openOutboxDatabase, ['items']], [openComposerDatabase, ['drafts']],
    ];
    await Promise.all(sources.map(async ([open, stores]) => {
      const database = await open();
      if (!database) return;
      const transaction = database.transaction(stores, 'readwrite');
      const complete = new Promise((resolve, reject) => {
        transaction.oncomplete = resolve;
        transaction.onerror = transaction.onabort = () => reject(transaction.error || new Error('Account cache cleanup failed'));
      });
      for (const name of stores) {
        const cursor = transaction.objectStore(name).index('userId').openCursor(IDBKeyRange.only(userId));
        cursor.onsuccess = () => { if (cursor.result) { cursor.result.delete(); cursor.result.continue(); } };
      }
      await waitForClientOperation(complete, 12000, () => transaction.abort());
    }));
    for (const key of Object.keys(localStorage)) if (key.startsWith(`takt.composer.text.${userId}:`) || key.startsWith(`takt.message-edit.${userId}:`)) localStorage.removeItem(key);
    resetInlineEditDrafts(userId);
    clearConversationViewport();
  };

  const initializeAccountSecurity = () => accountSecurityUI ||= window.TaktAccountUI?.({
    root: app, request: requestJson, user: () => serverState?.current_user, tr,
    setCsrf: (token) => { csrfToken = token; window.TaktNativeAppState?.persistSession?.(); },
    openDialog: openAppDialog, confirm: requestAppConfirmation,
    beforeDelete: async () => {
      outboxSessionPaused = true;
      activeUploadRequests.forEach(request => request.abort());
      realtime.realtimeRunning = false; realtime.realtimeAbort?.abort(); cancelStartupJson();
      if (currentCall) await endCurrentCall();
      cancelVoiceRecording();
    },
    deleteFailed: () => { outboxSessionPaused = false; restartRealtime(); scheduleOutboxFlush(); },
    afterDelete: async (userId) => {
      ++startupViewGeneration; startupCache?.clear(userId); cachedStartupPending = false;
      serverState = null; csrfToken = ''; resetConversationCacheOwner(); invalidateComposerRestore();
      localComposerDrafts.clear(); messageInput.value = ''; clearConversationViewCache(); conversationCache.clear();
      if (nativeFcmSupported()) { nativeFcmBridge()?.clearRegistration?.(); setStoredNativeFcmToken(''); }
      window.TaktNativeAppState?.persistSession?.();
      try { await eraseDeletedAccountRecords(userId); }
      finally { window.location.reload(); }
    },
  });

  let accountSecurityLoading = null;
  const openAccountSecurity = async () => {
    const userId = Number(serverState?.current_user?.id);
    try {
      if (!window.TaktAccountUI) {
        accountSecurityLoading ||= new Promise((resolve, reject) => {
          const script = document.createElement('script');
          script.src = document.querySelector('[data-account-security-script]').dataset.accountSecurityScript;
          script.onload = resolve;
          script.onerror = () => { script.remove(); accountSecurityLoading = null; reject(new Error(tr('Не удалось загрузить настройки. Повторите попытку.', 'Could not load settings. Please retry.'))); };
          document.head.append(script);
        });
        await accountSecurityLoading;
      }
      if (Number(serverState?.current_user?.id) !== userId || !userId) return;
      initializeAccountSecurity();
      settingsDialog.close();
      await accountSecurityUI?.open();
    } catch (error) { showToast(error.message); }
  };

  const { openSessions, closeSessions, endSession } = window.TaktAccountSessions({
    app, profilePopover, settingsDialog, requestJson, openAppDialog, make, tr, formatTime, showToast,
  });

  const exportData = async () => {
    profilePopover.hidden = true;
    try {
      const data = await requestJson('/api/export');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = `takt-export-${new Date().toISOString().slice(0, 10)}.json`; link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 1000); showToast(tr('Экспорт подготовлен', 'Export is ready'));
    } catch (error) { showToast(error.message); }
  };

  const { acquireCallMedia, createRtcPeer, startOutgoingCall, showIncomingCall, acceptIncomingCall, endCurrentCall, cleanupCall, pollCallSignals, processSignal, toggleCallTrack, switchCallDevice, refreshCallDevices, configureCallDialog } = window.TaktCallController({
    state: {
      get currentCall() { return currentCall; }, set currentCall(value) { currentCall = value; },
      get rtcPeer() { return rtcPeer; }, set rtcPeer(value) { rtcPeer = value; },
      get callStream() { return callStream; }, set callStream(value) { callStream = value; },
      get signalTimer() { return signalTimer; }, set signalTimer(value) { signalTimer = value; },
      get lastSignalId() { return lastSignalId; }, set lastSignalId(value) { lastSignalId = value; },
      get pendingIceCandidates() { return pendingIceCandidates; }, set pendingIceCandidates(value) { pendingIceCandidates = value; },
      get activeChatId() { return activeChatId; }, set activeChatId(value) { activeChatId = value; },
      get serverState() { return serverState; }, set serverState(value) { serverState = value; },
      get currentView() { return currentView; }, set currentView(value) { currentView = value; },
    },
    app, headerName, headerAvatar, callAvatar, callStatus, callTitle, localVideo, remoteVideo, callDialog, dismissedCallIds, openAppDialog, setAvatar, showToast, loadState, tr, make, requestJson, waitForClientOperation
  });

  const poll = async () => {
    if (pollBusy || !serverState) return;
    if (cachedStartupPending) { void resumeStartupSession(); return; }
    pollBusy = true;
    try {
      const state = await loadState(true);
      const activeChat = state.chats.find((chat) => chat.id === activeChatId);
      const sentReceipt = activeChat?.last_sent_message_id
        ? messageArea.querySelector(`[data-message-id="${activeChat.last_sent_message_id}"] .message-receipt`)
        : null;
      const receiptNeedsRefresh = Boolean(activeChat?.last_sent_read_at && sentReceipt?.getAttribute('aria-label') !== tr('Прочитано', 'Read'));
      if (!document.hidden && !pendingSendsByChat.has(activeChatId) && ((activeChat?.last_message_id || 0) !== lastMessageId || receiptNeedsRefresh)) {
        await openChat(activeChatId, true, app.classList.contains('chat-open'));
      }
    } catch { /* the next cycle retries */ }
    finally { pollBusy = false; }
  };

  const schedulePoll = () => {
    window.clearTimeout(pollTimer);
    pollTimer = window.setTimeout(async () => {
      await poll();
      schedulePoll();
    }, realtime.realtimeConnected ? (document.hidden ? 60000 : 15000) : (document.hidden ? 10000 : 2500));
  };

  const { currentTheme, setThemePickerOpen, syncThemeControls, setTheme, setMessageColor } = window.TaktAppearanceControls({
    ...appearancePreferences, tr, themeControl, themePicker, themeToggle, themeToggleIcon, themeLabels, themeChoices,
    mobileThemeChoices, messageColorChoices, mobileLayoutPreference, motionPreference, loadCosmosPanorama, loadCosmosCatalog,
    syncCosmosAnimation, resetCosmosParallax, currentAppearance: () => currentAppearance(),
    scheduleAppearanceSave: (options) => scheduleAppearanceSave(options),
  });

  const { currentAppearance, scheduleAppearanceSave, syncAppearanceFromState, resetAppearanceSync } = window.TaktAppearanceSync({
    getState: () => serverState, currentTheme, normalizeMessageColor, themeSequence, messageColorSequence,
    setTheme, setMessageColor, requestJson, showToast, tr,
  });

  const toggleLocale = () => {
    currentLocale = currentLocale === 'ru' ? 'en' : 'ru';
    try { localStorage.setItem('takt.locale', currentLocale); } catch {}
    applyStaticLocale();
    syncThemeControls();
    syncNativeUpdateUI();
    renderConnectionState(connectionState, { refresh: true });
    syncSoundControl();
    syncTabNotification();
    setAuthMode(authMode);
    profilePopover.hidden = true;
    if (serverState) {
      switchView(currentView);
      clearConversationViewCache();
      renderedChatId = null;
      if (activeChatId) void openChat(activeChatId, true, app.classList.contains('chat-open'));
    }
    if (!mediaPicker.hidden) renderMediaPicker();
    showToast(currentLocale === 'en' ? 'English interface enabled' : 'Русский интерфейс включён');
  };

  const measureStaticCacheBytes = async () => {
    if (!window.caches) return null;
    try {
      const names = (await window.caches.keys()).filter((name) => name.startsWith('takt-static-'));
      let total = 0;
      for (const name of names) {
        const cache = await window.caches.open(name);
        for (const request of await cache.keys()) {
          const response = await cache.match(request);
          if (!response) continue;
          const recorded = Number(response.headers.get('x-takt-cache-bytes'));
          total += Number.isFinite(recorded) && recorded >= 0 ? recorded : (await response.blob()).size;
        }
      }
      return total;
    } catch { return null; }
  };

  const refreshCacheSettingsHint = async () => {
    const hint = app.querySelector('[data-cache-settings-hint]');
    const cacheCurrent = app.querySelector('[data-cache-current]');
    if (!hint || !cacheCurrent) return;
    cacheCurrent.textContent = tr('Считаем…', 'Calculating…');
    const native = app.dataset.appShell === 'native';
    const base = native
      ? tr('Лимит медиакэша: 128 МБ на диске и 32 МБ в памяти; быстрые превью — ещё до 16 МБ в памяти. Просроченные файлы удаляются при запуске.', 'Media-cache limit: 128 MB on disk and 32 MB in memory; ready previews use up to another 16 MB in memory. Expired files are removed at startup.')
      : tr('Служебный кэш ограничен 32 МБ; быстрые превью — до 16 МБ в памяти. Дисковым HTTP-кэшем управляет браузер.', 'The static cache is limited to 32 MB; ready previews use up to 16 MB in memory. The browser manages its HTTP disk cache.');
    hint.textContent = base;
    const [estimate, staticCacheBytes, nativeStats] = await Promise.all([
      navigator.storage?.estimate?.().catch(() => null) || null,
      measureStaticCacheBytes(),
      native && typeof window.__TAURI__?.core?.invoke === 'function'
        ? window.__TAURI__.core.invoke('native_cache_stats').catch(() => null)
        : null,
    ]);
    const details = [];
    if (Number.isFinite(Number(estimate?.usage))) details.push(`${tr('Данные сайта сейчас', 'Site data now')}: ${formatSize(Number(estimate.usage))}`);
    if (Number.isFinite(Number(staticCacheBytes))) details.push(`${tr('Служебный кэш', 'Static cache')}: ${formatSize(Number(staticCacheBytes))}`);
    if (Number.isFinite(Number(nativeStats?.diskBytes))) details.push(`${tr('Нативный медиакэш сейчас', 'Native media cache now')}: ${formatSize(Number(nativeStats.diskBytes))}`);
    if (Number.isFinite(Number(nativeStats?.memoryBytes))) details.push(`${tr('В памяти приложения', 'In app memory')}: ${formatSize(Number(nativeStats.memoryBytes))}`);
    const readyMediaPreviewBytes = getMediaPreviewBytes();
    if (readyMediaPreviewBytes) details.push(`${tr('Быстрые превью', 'Ready previews')}: ${formatSize(readyMediaPreviewBytes)}`);
    const cacheParts = [staticCacheBytes, nativeStats?.diskBytes, nativeStats?.memoryBytes, readyMediaPreviewBytes]
      .map(Number).filter((value) => Number.isFinite(value) && value >= 0);
    if (cacheParts.length) {
      const totalBytes = cacheParts.reduce((sum, value) => sum + value, 0);
      cacheCurrent.textContent = formatSize(totalBytes);
    } else cacheCurrent.textContent = tr('Недоступно', 'Unavailable');
    hint.textContent = `${details.length ? `${details.join(' · ')}. ` : ''}${base} ${tr('Очистка сохраняет сообщения и черновики.', 'Clearing keeps messages and drafts.')}`;
  };

  const handleAction = (action, target) => {
    if (action === 'pinterest-open' && packagedMac) {
      void openPinterestSpace(target);
      return;
    }
    if (packagedMac && ['pinterest-back', 'pinterest-forward', 'pinterest-reload', 'pinterest-external', 'pinterest-share'].includes(action)) {
      target.disabled = true;
      void window.__TAURI__.core.invoke('pinterest_control', {action: action.slice('pinterest-'.length), rect: null})
        .catch(error => { pinterestStatus.textContent = String(error); }).finally(() => { target.disabled = false; });
      return;
    }
    if (action === 'close-pinterest-share') { pinterestShareDialog.close(); pinterestShareUrl = ''; }
    if (!action) return;
    if (action === 'subscribe-feed') { void subscribeFeed(target.dataset.feedKey); return; }
    if (action === 'open-feed') { void navigateToChat(Number(target.dataset.chatId)); return; }
    if (['reply', 'reply-message', 'menu-reply', 'cancel-reply'].includes(action) && messageInput.disabled) return;
    if (action === 'retry-composer-save') {
      if (target.dataset.retryKey !== composerKey(activeChatId)) return;
      if (target.dataset.retrySend === 'true') void sendMessage();
      else void persistDraft().catch(() => {});
      return;
    }
    if (action === 'load-earlier-messages') { revealEarlierMessages(); return; }
    if (action === 'load-later-messages') { void loadLaterHistory(Number(activeChatId)); return; }
    if (action === 'jump-to-bottom') {
      if (conversationCache.get(Number(activeChatId))?.focus_message_id) {
        setSourceResultsContext(null);
        void openChat(activeChatId, false, true, true, 0);
      } else scrollConversationToEnd(true);
      return;
    }
    if (action === 'mobile-back') closeActiveConversation();
    if (action === 'search') openSearch();
    if (action === 'search-chat') openSearch(activeChatId);
    if (action === 'shared-materials') openShared();
    if (action === 'peer-shared-materials') { peerProfileDialog.close(); openShared(Number(target.dataset.sharedChatId)); }
    if (action === 'latest-messages') { setSourceResultsContext(null); void openChat(activeChatId, false, true, true, 0); }
    if (action === 'return-to-results' && getSourceResultsContext()?.kind === 'shared') openShared();
    if (action === 'new-chat') { newChatForm.reset(); app.querySelector('[data-group-title]').hidden = true; openAppDialog(newChatDialog); window.setTimeout(() => peopleInput.focus(), 30); }
    if (action === 'close-new-chat') newChatDialog.close();
    if (action === 'set-theme') {
      globalThis.TaktCustomAppearance?.clearTheme?.();
      setTheme(target.dataset.themeChoice || target.dataset.mobileThemeChoice);
    }
    if (action === 'set-message-color') setMessageColor(target.dataset.messageColorChoice);
    if (action === 'set-launcher-icon') setLauncherIcon(target.dataset.launcherIconChoice);
    if (action === 'theme') {
      profilePopover.hidden = true;
      setThemePickerOpen(true);
      themeChoices.find((choice) => choice.classList.contains('is-active'))?.focus({ preventScroll: true });
    }
    if (action === 'profile') {
      closeFloatingMenus(); togglePopover(profilePopover);
      if (!profilePopover.hidden && event.detail === 0) profilePopover.querySelector('button')?.focus({ preventScroll: true });
    }
    if (action === 'close-profile-popover') profilePopover.hidden = true;
    if (action === 'clear-cache') {
      target.disabled = true;
      void (async () => {
        clearReadyMediaPreviews(); clearVideoThumbnails();
        if (window.caches) {
          const names = await caches.keys();
          await Promise.all(names.filter(name => name.startsWith('takt-static-')).map(name => caches.delete(name)));
        }
        await requestOutboxJson('/api/cache/clear', { method: 'POST' });
        await refreshCacheSettingsHint();
        showToast(tr('Кэш очищен. Сообщения и черновики сохранены.', 'Cache cleared. Messages and drafts are kept.'));
      })().catch(error => showToast(error.message)).finally(() => { target.disabled = false; });
    }
    if (action === 'settings') {
      void refreshCacheSettingsHint();
      closeFloatingMenus(); openAppDialog(settingsDialog);
    }
    if (action === 'close-settings') settingsDialog.close();
    if (action === 'install-app') void installApp();
    if (action === 'profile-settings') openProfileSettings();
    if (action === 'open-own-profile') openProfileSettings();
    if (action === 'trash') openTrash();
    if (action === 'close-trash') closeTrash();
    if (action === 'close-profile-settings') { clearProfilePreviewUrl(); profileDialog.close(); }
    if (action === 'choose-profile-avatar') profileAvatarInput.click();
    if (action === 'view-profile-avatar') openStandaloneMedia({
      trigger: profileAvatarPreview,
      url: profilePreviewUrl || serverState?.current_user?.avatar,
      title: tr('Фотография профиля', 'Profile photo'),
      download: `${serverState?.current_user?.username || 'profile'}-avatar`,
    });
    if (action === 'close-avatar-crop') closeAvatarCrop();
    if (action === 'apply-avatar-crop') void applyAvatarCrop();
    if (action === 'remove-profile-avatar') void removeProfileAvatar();
    if (action === 'language') toggleLocale();
    if (action === 'sessions') void openSessions();
    if (action === 'account-security') void openAccountSecurity();
    if (action === 'privacy') { openAppDialog(privacyDialog); }
    if (action === 'close-privacy') privacyDialog.close();
    if (action === 'privacy-sessions') { privacyDialog.close(); void openSessions(); }
    if (action === 'export') void exportData();
    if (action === 'notifications') { closeFloatingMenus(); void openNotificationSettings(); }
    if (action === 'retry-notification-device') void refreshOpenNotificationStatus();
    if (action === 'retry-notification-settings') void loadNotificationPreferences();
    if (action === 'notification-sounds') globalThis.TaktNotificationSounds?.open({app, openDialog: openAppDialog, tr, icon: iconMarkup, notify: showToast});
    if (action === 'sounds') {
      soundsEnabled = !soundsEnabled;
      try { localStorage.setItem('takt.sounds', soundsEnabled ? 'on' : 'off'); } catch {}
      syncSoundControl(); unlockSounds();
      if (soundsEnabled) playSound('incoming');
    }
    if (action === 'retry-connection') void checkConnection({interactive: true});
    if (action === 'copy-diagnostics') {
      const info = JSON.stringify({ web: app.dataset.release, shell: nativeUpdateState()?.installed_version || (document.documentElement.dataset.appShell === 'native' ? 'unknown' : 'browser'), platform: navigator.userAgentData?.platform || navigator.platform, connection: connectionState, nativeConnection: window.taktNativeConnectionInfo || null, viewport: `${window.innerWidth}×${window.innerHeight}` }, null, 2);
      void Promise.resolve().then(() => navigator.clipboard.writeText(info)).then(() => showToast(tr('Техническая информация скопирована', 'Technical information copied'))).catch(() => showToast(tr('Не удалось скопировать информацию', 'Could not copy information')));
    }
    if (action === 'retry-startup') {
      clientDatabases.forEach((database) => database.close());
      window.location.reload();
    }
    if (action === 'reload-app') {
      if (app.classList.contains('is-updating')) return;
      app.classList.add('is-updating');
      const updateButtons = [...app.querySelectorAll('[data-action="reload-app"]')];
      updateButtons.forEach(button => { button.disabled = true; button.setAttribute('aria-label', tr('Сохраняем и обновляем…', 'Saving and updating…')); });
      showToast(tr('Сохраняем черновик и обновляем приложение…', 'Saving your draft and updating…'));
      void new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve))).then(() => waitForClientOperation(persistDraft())).then(() => {
        realtime.realtimeRunning = false;
        realtime.realtimeAbort?.abort();
        window.location.reload();
      }).catch((error) => { app.classList.remove('is-updating'); updateButtons.forEach(button => { button.disabled = false; }); syncNativeUpdateUI(); showComposerSaveError(error); showToast(tr('Перед обновлением нужно сохранить черновик. Нажмите «Повторить».', 'Save the draft before updating. Press Retry.')); });
    }
    if (action === 'native-update') openNativeUpdate();
    if (action === 'close-native-update') nativeUpdateDialog.close();
    if (action === 'apply-native-update') {
      const state = nativeUpdateState();
      if (state) {
        const view = nativeUpdatePresentation(state);
        if (!view.busy) {
          if (view.action === 'download') nativeUpdateBridge().downloadUpdate();
          else if (view.action === 'install') nativeUpdateBridge().installUpdate();
          else checkNativeAppUpdate(true);
        }
      } else if (packagedDesktop && ['downloads', 'desktop-check'].includes(target.dataset.updateAction) && desktopUpdateState.status === 'manual') {
        target.disabled = true;
        void openDesktopDownload().catch(() => showToast(tr('Не удалось открыть страницу скачивания. Проверьте соединение и попробуйте ещё раз.', 'Could not open the download page. Check your connection and retry.'))).finally(() => { target.disabled = false; });
      } else if (packagedDesktop && target.dataset.updateAction === 'downloads') {
        target.disabled = true;
        void openDesktopDownload().catch(() => showToast(tr('Не удалось открыть страницу скачивания. Проверьте соединение и попробуйте ещё раз.', 'Could not open the download page. Check your connection and retry.'))).finally(() => { target.disabled = false; });
      } else if (packagedDesktop) void checkDesktopAppUpdate();
    }
    if (action === 'open-peer-profile') {
      const messageId = target.dataset.profileMessageId;
      openPeerProfile(messageId ? messagesById.get(String(messageId)) : null);
    }
    if (action === 'view-peer-avatar') openStandaloneMedia(getPeerAvatarDetails());
    if (action === 'close-peer-profile') peerProfileDialog.close();
    if (action === 'peer-profile-retry') void loadPeerProfilePreview();
    if (action === 'peer-profile-write') {
      const chatId = getPeerWriteChatId();
      if (chatId && serverState?.chats.some(chat => Number(chat.id) === chatId && !chat.trashed_at && !chat.removed_at)) {
        peerProfileDialog.close();
        if (chatId === Number(activeChatId)) messageInput.focus({preventScroll: true});
        else void navigateToChat(chatId);
      }
    }
    if (action === 'toggle-block') void togglePeerBlock();
    if (action === 'close-forward') closeForwardDialog();
    if (action === 'close-notifications') notificationsDialog.close();
    if (action === 'notification-toggle') {
      void toggleDeviceNotifications();
    }
    if (action === 'notification-test') {
      notificationTest.disabled = true;
      const operation = nativeFcmSupported()
        ? requestNotificationJson('/api/push/native/test', { method: 'POST', body: JSON.stringify({}) })
        : nativeNotificationsSupported()
          ? showNativeNotification(tr('Такт', 'Takt'), tr('Тестовое уведомление работает', 'Test notification works'))
        : currentPushSubscription().then((subscription) => requestNotificationJson('/api/push/test', {
          method: 'POST', body: JSON.stringify({ endpoint: subscription?.endpoint || '' }),
        }));
      void requireNotificationTestDelivery(operation).then(() => showToast(tr('Тестовое уведомление и звук проверены', 'Test notification and sound checked'), { tone: 'success' }))
        .catch((error) => showToast(error.message)).finally(() => { notificationTest.disabled = notificationDeviceState !== 'enabled'; });
    }
    if (action === 'switch-account') {
      if (accountSwitchPending || outboxSessionPaused) return;
      cancelVoiceRecording();
      void waitForClientOperation(persistDraft()).then(() => {
        accountSwitchPending = true;
        profilePopover.hidden = true;
        if (settingsDialog.open) settingsDialog.close();
        setAuthMode('login'); authForm.reset();
        app.querySelector('[data-renew-session]').hidden = true;
        app.querySelector('[data-auth-submit]').hidden = false;
        app.querySelector('[data-cancel-account-switch]').hidden = false;
        showAuth();
        window.setTimeout(() => authForm.elements.username.focus(), 30);
      }).catch((error) => showToast(error.message));
    }
    if (action === 'cancel-account-switch' && accountSwitchPending) {
      accountSwitchPending = false;
      app.querySelector('[data-cancel-account-switch]').hidden = true;
      authForm.reset(); hideAuth();
      if (serverState) void startupCache?.save(serverState).catch(() => {});
      outboxSessionPaused = false; scheduleOutboxFlush();
    }
    if (action === 'logout') {
      if (outboxSessionPaused && !cachedStartupPending) return;
      cancelVoiceRecording();
      clearReadyMediaPreviews(); revealedSpoilers.clear();
      outboxSessionPaused = true;
      activeUploadRequests.forEach(request => request.abort());
      if (currentCall) void endCurrentCall();
      void waitForClientOperation(persistDraft()).then(async () => {
        if (hostedAuth) { window.location.href = '/signout-with-chatgpt?return_to=/'; return; }
        await requestOutboxJson('/api/auth/logout', { method: 'POST' });
        if (nativeFcmSupported()) {
          nativeFcmBridge()?.clearRegistration?.();
          setStoredNativeFcmToken('');
        }
        resetSearch();
        resetSharedMaterials();
        for (const dialog of app.querySelectorAll('dialog[open]')) {
          if (dialog !== authDialog) dialog.close();
        }
        suspendYoutubePlayback();

        realtime.realtimeRunning = false; realtime.realtimeAbort?.abort(); resetStateSynchronization();
        serverState = null; csrfToken = ''; void syncAppBadge(0);
        resetAppearanceSync();
        clearConversationViewCache(); conversationCache.clear(); conversationRenderStart.clear(); conversationWindows.clear(); conversationDirty.clear(); mediaDimensionCache.clear(); resetConversationCacheOwner();
        setMediaFavoritesAccount(null);
        optimisticMessagesByChat.clear(); outboxOperationsByChat.clear(); pendingSendsByChat.clear(); renderedChatId = null;
        composerAttachmentDrafts.forEach((attachments) => attachments.forEach(releaseComposerAttachment)); composerAttachmentDrafts.clear();
        localComposerDrafts.clear(); invalidateComposerRestore(true);
        profilePopover.hidden = true;
        setAuthMode('login'); authForm.reset();
        accountSwitchPending = false;
        app.querySelector('[data-cancel-account-switch]').hidden = true;
        app.querySelector('[data-renew-session]').hidden = true;
        app.querySelector('[data-auth-submit]').hidden = false;
        showAuth();
      }).catch((error) => { outboxSessionPaused = cachedStartupPending; scheduleOutboxFlush(); showToast(error.message); });
    }
    if (action === 'renew-session') void requestJson('/api/sessions/renew', { method: 'POST' }).then(async () => { resetStateSynchronization(); app.querySelector('[data-renew-session]').hidden = true; app.querySelector('[data-auth-submit]').hidden = false; hideAuth(); await bootAuthenticated(); }).catch((error) => { authError.textContent = error.message; authError.hidden = false; });
    if (action === 'demo-login') void requestJson('/api/auth/demo', { method: 'POST' }).then(async (data) => { resetStateSynchronization(); csrfToken = data.csrf_token || ''; hideAuth(); await bootAuthenticated(); }).catch((error) => { authError.textContent = error.message; authError.hidden = false; });
    if (action === 'reply') {
      const card = target.closest('.inbox-card');
      const item = serverState?.inbox.find((candidate) => candidate.id === Number(card?.dataset.inboxId));
      if (card?.dataset.chatId) {
        void navigateToChat(Number(card.dataset.chatId)).then(() => showReplyTarget({
          id: item?.message_id, body: item?.body, sender: item?.title,
        }));
      }
    }
    if (action === 'reply-message') {
      const row = target.closest('.message-row');
      const message = messagesById.get(String(row?.dataset.messageId || ''));
      showReplyTarget(message || { id: row?.dataset.messageId, body: row?.dataset.messageBody, sender: row?.dataset.messageSender });
    }
    if (action === 'jump-reply') {
      const replyId = String(target.closest('[data-reply-id]')?.dataset.replyId || '');
      if (replyId) void jumpToReplySource(replyId, target.closest('[data-reply-id]'));
    }
    if (action === 'toggle-reply-preview') {
      const expanded = replying.classList.toggle('is-expanded');
      target.setAttribute('aria-expanded', String(expanded));
      target.textContent = expanded ? tr('Свернуть', 'Collapse') : tr('Развернуть', 'Expand');
    }
    if (action === 'cancel-reply') { clearReply(); syncComposerState(); scheduleDraftSave(); }
    if (action === 'later') openLater(target);
    if (action === 'restore') {
      const id = Number(target.closest('.inbox-card')?.dataset.inboxId);
      if (id) void updateInbox(id, 'active').then(() => loadState(true)).then(() => showToast(tr('Сообщение возвращено во входящие', 'Message returned to Inbox'))).catch((error) => showToast(error.message));
    }
    if (action === 'done') void markDone(target);
    if (action === 'clear-all') {
      const activeIds = (serverState?.inbox || []).filter((item) => item.status === 'active').map((item) => item.id);
      list.querySelectorAll('.inbox-card').forEach((card) => card.classList.add('is-resolving'));
      void Promise.all(activeIds.map((id) => updateInbox(id, 'done')))
        .then(() => loadState(true)).then(() => showToast(tr('Все входящие разобраны', 'All inbox messages are handled'))).catch((error) => {
          list.querySelectorAll('.inbox-card').forEach((card) => card.classList.remove('is-resolving'));
          showToast(error.message);
        });
    }
    if (action === 'attach') { dismissMobileKeyboard(); hidePopover(mediaPicker); togglePopover(attachmentPopover); }
    if (action === 'emoji') mediaPicker.hidden || mediaPicker.dataset.closing === 'true' ? openMediaPicker('emoji') : hidePopover(mediaPicker);
    if (action === 'media-picker') openMediaPicker('gif');
    if (action === 'send') void sendMessage();
    if (action === 'retry-message') {
      const row = target.closest('.message-row');
      if (row?.dataset.outboxClientId) { void retryOutboxItem(row.dataset.outboxClientId); return; }
      const chatId = Number(row?.dataset.chatId);
      const body = row?.dataset.retryBody || '';
      if (chatId && body) {
        failedSendsByChat.set(chatId, (failedSendsByChat.get(chatId) || []).filter((message) => String(message.id) !== row.dataset.messageId));
        row.remove();
        const replyId = Number(row.dataset.retryReplyId) || null;
        const reply = replyId ? { id: replyId, sender: row.dataset.retryReplySender || '', body: row.dataset.retryReplyBody || '' } : null;
        messageInput.value = body; replyTarget = reply; activeChatId = chatId; void sendMessage();
      }
    }
    if (action === 'cancel-outbox') {
      const clientId = target.closest('.message-row')?.dataset.outboxClientId;
      if (clientId) void cancelOutboxItem(clientId);
    }
    if (action === 'message-menu') openMessageMenu(target);
    if (action === 'chat-card-menu') {
      if (!chatCardMenu.hidden && Number(menuChatId) === Number(target.dataset.chatId)) closeChatCardMenu();
      else openChatCardMenu(target);
    }
    if (action === 'discard-failed-message') {
      const row = target.closest('.message-row');
      if (row?.dataset.outboxClientId) { void discardOutboxItem(row.dataset.outboxClientId); return; }
      const chatId = Number(row?.dataset.chatId || activeChatId);
      failedSendsByChat.set(chatId, (failedSendsByChat.get(chatId) || []).filter((message) => String(message.id) !== row?.dataset.messageId));
      row?.remove();
      if (chatId) void openChat(chatId, true, false);
    }
    if (action === 'open-card-chat') { const chatId = Number(menuChatId); closeChatCardMenu(); if (chatId) void navigateToChat(chatId); }
    if (action === 'open-card-profile') {
      const chat = serverState?.chats.find((item) => Number(item.id) === Number(menuChatId));
      closeChatCardMenu();
      if (chat?.kind === 'direct') openPeerProfile(null, chat);
    }
    if (action === 'mark-chat-unread') {
      const chatId = Number(menuChatId); closeChatCardMenu();
      if (chatId) void requestJson(`/api/chats/${chatId}/unread`, { method: 'POST' }).then(() => {
        manuallyUnreadChats.add(chatId);
        typingReadConfirmed.delete(`${Number(serverState?.current_user?.id)}:${chatId}`);
        const chat = serverState?.chats.find((item) => Number(item.id) === chatId);
        if (chat) chat.unread_count = Math.max(1, Number(chat.unread_count || 0));
        void syncAppBadge();
        syncTabNotification();
        if (currentView === 'chats') renderChats();
        showToast(tr('Диалог отмечен непрочитанным', 'Chat marked as unread'));
      }).catch((error) => showToast(error.message));
    }
    if (action === 'trash-chat') { const chatId = Number(menuChatId); if (chatId) void moveChatToTrash(chatId); }
    if (action === 'restore-chat') { const chatId = Number(target.closest('[data-trash-chat-id]')?.dataset.trashChatId); if (chatId) void restoreTrashedChat(chatId); }
    if (action === 'delete-chat-permanently') { const chatId = Number(target.closest('[data-trash-chat-id]')?.dataset.trashChatId); if (chatId) void deleteTrashedChat(chatId); }
    if (action === 'menu-reply') {
      const message = messagesById.get(String(menuMessage?.id));
      const selected = takeMenuReplySelection();
      closeFloatingMenus();
      if (selected && (selected.body !== message?.body || selected.chatId !== Number(activeChatId) || selected.userId !== Number(serverState?.current_user?.id))) {
        showToast(tr('Сообщение изменилось. Выделите нужный текст ещё раз.', 'The message changed. Select the text again.')); return;
      }
      if (message) { showReplyTarget({...message, quote: selected?.quote || ''}); scheduleDraftSave(); }
    }
    if (action === 'menu-forward') { if (menuMessage) openForwardDialog(menuMessage); closeFloatingMenus(); }
    if (action === 'menu-later') { openLater(target); closeFloatingMenus(); }
    if (action === 'menu-copy') { if (menuMessage) void copyMessageToClipboard(menuMessage); closeFloatingMenus(); }
    if (action === 'menu-dispute-analysis') { const id = menuMessage?.id; closeFloatingMenus(); disputeAnalysis?.open(id); }
    if (action === 'dispute-analysis') { closeFloatingMenus(); disputeAnalysis?.open(); }
    if (action === 'menu-pin' && menuMessage) {
      void updatePinnedMessage(menuMessage, !pinnedMessageIds.has(String(menuMessage.id)));
    }
    if (action === 'open-pinned-list') {
      if (activePinnedMessages.length && activeChatId) {
        pinnedListDialog.dataset.chatId = String(activeChatId);
        renderPinnedList();
        openAppDialog(pinnedListDialog);
      }
    }
    if (action === 'jump-pinned-message') {
      const messageId = Number(target.dataset.messageId);
      if (Number(pinnedListDialog.dataset.chatId) === Number(activeChatId)
          && activePinnedMessages.some((item) => Number(item.id) === messageId)) {
        pinnedListDialog.close();
        void jumpToReplySource(messageId, target);
      }
    }
    if (action === 'unpin-current-message') {
      const messageId = Number(pinnedMessageBar.dataset.messageId);
      const message = activePinnedMessages.find((item) => Number(item.id) === messageId);
      if (message) void updatePinnedMessage(message, false);
    }
    if (action === 'menu-report') openReportMessage();
    if (action === 'menu-favorite' && menuMessage?.media?.provider_id) {
      const stored = getFavoriteMedia(mediaFavoriteKey(menuMessage.media));
      const item = stored || favoriteItem(menuMessage.media);
      closeFloatingMenus(); void toggleMediaFavorite(item);
    }
    if (action === 'menu-edit') openEditMessage();
    if (action === 'inline-edit-cancel') cancelInlineMessageEdit({ restoreFocus: true });
    if (action === 'menu-delete') void deleteSelectedMessage();
    if (action === 'transcript') { const transcript = target.parentElement.querySelector('[data-transcript]'); transcript.hidden = !transcript.hidden; target.setAttribute('aria-expanded', String(!transcript.hidden)); target.textContent = transcript.hidden ? tr('Показать расшифровку', 'Show transcript') : tr('Скрыть расшифровку', 'Hide transcript'); }
    if (action === 'chat-menu') { headerMenu.hidden ? positionPopover(headerMenu, target) : hidePopover(headerMenu); }
    if (action === 'summary' || action === 'refresh-summary') void openSummary();
    if (action === 'group-info') void openGroup();
    if (action === 'call') { if (currentCall) openAppDialog(callDialog); else configureCallDialog(null, false, true); }
    if (action === 'toggle-call-audio') toggleCallTrack('audio');
    if (action === 'toggle-call-video') toggleCallTrack('video');
    if (action === 'video-call') { closeFloatingMenus(); if (currentCall) openAppDialog(callDialog); else configureCallDialog(null, false, true); }
    if (action === 'start-audio-call') void startOutgoingCall('audio');
    if (action === 'start-video-call') void startOutgoingCall('video');
    if (action === 'accept-call') void acceptIncomingCall();
    if (action === 'end-call') void endCurrentCall();
    if (action === 'close-summary') closeSummary();
    if (action === 'close-group') groupDialog.close();
    if (action === 'close-report') { reportingMessage = null; reportDialog.close(); }
    if (action === 'youtube-settings') {
      closeFloatingMenus();
      youtubeSetting.value = readYoutubeChoice();
      youtubeSettingsStatus.textContent = '';
      openAppDialog(youtubeSettings);
    }
    if (action === 'close-sessions') closeSessions();
    if (action === 'close-media-viewer') closeMediaViewer();
    if (action === 'viewer-previous') navigateMediaViewer(-1);
    if (action === 'viewer-next') navigateMediaViewer(1);
    if (action === 'viewer-favorite') { const item = viewerFavoriteItem(); if (item) void toggleMediaFavorite(item); }
    if (action === 'viewer-download') void downloadViewerMedia();
    if (action === 'viewer-toggle-play') toggleViewerVideoPlayback();
    if (action === 'viewer-toggle-mute') toggleViewerMute();
    if (action === 'viewer-video-retry') retryViewerVideo();
    if (action === 'viewer-video-fullscreen') openViewerVideoFullscreen();
    if (action === 'create-invite') void requestJson(`/api/chats/${activeChatId}/invites`, { method: 'POST' }).then((data) => navigator.clipboard.writeText(`${location.origin}${data.url}`).then(() => {
      showToast(tr('Приглашение скопировано', 'Invite link copied'));
      if (groupDialog.open) void loadGroupModeration();
    })).catch((error) => showToast(error.message));
    if (action === 'leave-group') {
      if (window.confirm(tr('Выйти из этой группы?', 'Leave this group?'))) void requestJson(`/api/chats/${activeChatId}/members/${serverState.current_user.id}`, { method: 'DELETE' }).then(async () => { groupDialog.close(); activeChatId = null; await bootAuthenticated(); showToast(tr('Вы вышли из группы', 'You left the group')); }).catch((error) => showToast(error.message));
    }
  };

  const isSwipeGeneratedPreviewClick = (event, row) => Boolean(mobileLayoutPreference.matches
    && event.detail !== 0 && row && messagePointerGesture?.row === row && messagePointerGesture.moved);

  app.addEventListener('click', (event) => {
    const cancelPreparation = event.target.closest('[data-cancel-composer-preparation]');
    if (cancelPreparation) {
      const preparation = composerPreparationStates.get(composerKey(activeChatId));
      if (preparation) {
        preparation.cancelled = true;
        cancelPreparation.disabled = true;
        cancelPreparation.textContent = tr('Отменяем…', 'Cancelling…');
      }
      return;
    }
    const moveAttachment = event.target.closest('[data-move-composer-attachment]');
    if (moveAttachment) {
      if (messageInput.disabled) return;
      const attachments = [...composerDraftAttachments()];
      const from = attachments.findIndex(item => item.id === moveAttachment.dataset.moveComposerAttachment);
      const to = from + Number(moveAttachment.dataset.direction);
      if (from >= 0 && to >= 0 && to < attachments.length) {
        [attachments[from], attachments[to]] = [attachments[to], attachments[from]];
        composerAttachmentDrafts.set(Number(activeChatId), attachments);
        renderComposerAttachments(); void persistDraft().catch(() => {});
        const moved = [...app.querySelectorAll('[data-move-composer-attachment]')].find(button => button.dataset.moveComposerAttachment === moveAttachment.dataset.moveComposerAttachment && !button.disabled);
        moved?.focus({ preventScroll: true });
      }
      return;
    }
    const composerPreview = event.target.closest('[data-preview-composer-attachment]');
    if (composerPreview) {
      const attachment = composerDraftAttachments().find(item => item.id === composerPreview.dataset.previewComposerAttachment);
      if (attachment?.kind === 'image') {
        const url = URL.createObjectURL(attachment.file);
        openStandaloneMedia({ trigger: composerPreview, url, title: attachment.file.name || tr('Изображение', 'Image'), download: attachment.file.name, ownsUrl: true });
      }
      return;
    }
    const spoilerToggle = event.target.closest('[data-toggle-spoiler]');
    if (spoilerToggle) {
      if (messageInput.disabled || composerPreparationStates.has(composerKey(activeChatId))) return;
      const attachment = composerDraftAttachments().find(item => item.id === spoilerToggle.dataset.toggleSpoiler);
      if (attachment) { attachment.spoiler = !attachment.spoiler; renderComposerAttachments(); void persistDraft().catch(() => {}); }
      return;
    }
    const removeComposerAttachment = event.target.closest('[data-remove-composer-attachment]');
    if (removeComposerAttachment) {
      if (messageInput.disabled) return;
      const chatId = Number(activeChatId);
      const attachments = composerDraftAttachments(chatId);
      const removed = attachments.find((attachment) => attachment.id === removeComposerAttachment.dataset.removeComposerAttachment);
      if (removed) releaseComposerAttachment(removed);
      const remaining = attachments.filter((attachment) => attachment !== removed);
      if (remaining.length) composerAttachmentDrafts.set(chatId, remaining); else composerAttachmentDrafts.delete(chatId);
      renderComposerAttachments(chatId);
      void persistDraft(chatId).catch(() => {});
      return;
    }
    const forwardTarget = event.target.closest('[data-forward-chat-id]');
    if (forwardTarget) { void forwardToChat(Number(forwardTarget.dataset.forwardChatId)); return; }
    const favoriteButton = event.target.closest('.giphy-favorite[data-favorite-id]');
    if (favoriteButton) {
      const item = favoriteItemFromControl(favoriteButton);
      if (item) void toggleMediaFavorite(item);
      return;
    }
    const swipedPreview = event.target.closest('[data-open-media], a.message-link-preview');
    const swipedPreviewRow = swipedPreview?.closest('.message-row[data-message-id]');
    if (isSwipeGeneratedPreviewClick(event, swipedPreviewRow)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const mediaTrigger = event.target.closest('[data-open-media]');
    if (mediaTrigger) {
      const mediaRow = mediaTrigger.closest('.message-row[data-message-id]');
      // A horizontal reply gesture can start on the media preview itself. Do
      // not let the compatibility click emitted after that drag open it.
      if (isSwipeGeneratedPreviewClick(event, mediaRow)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.shiftKey && mediaTrigger.dataset.mediaKind === 'video' && mediaTrigger.closest('.message-row') && !mobileLayoutPreference.matches) {
        const url = safeInlineVideoUrl(new URL(mediaTrigger.dataset.mediaUrl, window.location.href).href);
        if (url) { clearYoutubePlayer(); playYoutubeCard(mediaTrigger.closest('figure') || mediaTrigger, url, true); }
      } else openMediaViewer(mediaTrigger);
      return;
    }
    const summarySource = event.target.closest('[data-summary-message-id]');
    if (summarySource) {
      const chatId = Number(summarySource.dataset.chatId);
      const messageId = Number(summarySource.dataset.summaryMessageId);
      void navigateToSource('summary', chatId, messageId, closeSummary);
      return;
    }
    const reaction = event.target.closest('[data-message-reaction]');
    if (reaction) {
      const messageId = Number(reaction.dataset.messageId || menuMessage?.id);
      if (messageId) void toggleReaction(messageId, reaction.dataset.messageReaction);
      closeFloatingMenus(); return;
    }
    const tappedMessage = event.target.closest('.message-bubble-stack')?.closest('.message-row[data-message-id]');
    const messageControl = event.target.closest('button, a, input, textarea, select, video, audio, [contenteditable="true"], [role="button"]');
    const continuingMobileTap = Boolean(pendingMobileMessageTap && tappedMessage && pendingMobileMessageTap.row === tappedMessage
      && Date.now() - pendingMobileMessageTap.at < 350
      && Math.hypot(event.clientX - pendingMobileMessageTap.x, event.clientY - pendingMobileMessageTap.y) < 24);
    if (mobileLayoutPreference.matches && tappedMessage
      && !tappedMessage.matches('.is-system, .is-deleted, .is-pending, .is-failed')
      && !messageControl && (!hasSelectedTextWithin(tappedMessage) || continuingMobileTap)
      && (!messagePointerGesture || (messagePointerGesture.row === tappedMessage && !messagePointerGesture.moved
        && Date.now() - messagePointerGesture.startedAt < 500))) {
      event.preventDefault();
      event.stopPropagation();
      if (continuingMobileTap) {
        cancelPendingMobileMessageTap();
        clearMobileMessageSelection();
        const messageId = Number(tappedMessage.dataset.messageId);
        const message = messagesById.get(String(messageId));
        if (message && !message.reactions?.some((reaction) => reaction.emoji === '❤️' && reaction.mine)) {
          void toggleReaction(messageId, '❤️');
        }
        return;
      }
      cancelPendingMobileMessageTap();
      pressMobileMessage(tappedMessage);
      const tap = { row: tappedMessage, x: event.clientX, y: event.clientY, at: Date.now(), chatId: activeChatId, timer: 0 };
      tap.timer = window.setTimeout(() => {
        if (pendingMobileMessageTap !== tap) return;
        pendingMobileMessageTap = null;
        clearMobileMessagePress();
        if (activeChatId === tap.chatId && messageArea.contains(tap.row)) openMessageMenu(tap.row, { x: tap.x, y: tap.y });
      }, 350);
      pendingMobileMessageTap = tap;
      return;
    }
    const reportAction = event.target.closest('[data-report-action]');
    if (reportAction) { handleReportAction(reportAction); return; }
    const inviteAction = event.target.closest('[data-invite-action]');
    if (inviteAction) { handleInviteAction(inviteAction); return; }
    const memberAction = event.target.closest('[data-member-action]');
    if (memberAction) {
      const memberId = Number(memberAction.dataset.memberId);
      const method = memberAction.dataset.memberAction === 'role' ? 'PATCH' : 'DELETE';
      const body = method === 'PATCH' ? JSON.stringify({ role: memberAction.dataset.memberRole }) : undefined;
      void requestJson(`/api/chats/${activeChatId}/members/${memberId}`, { method, body }).then((payload) => {
        if (method === 'PATCH') renderMembers(payload); else return requestJson(`/api/chats/${activeChatId}/members`).then(renderMembers);
        return null;
      }).catch((error) => showToast(error.message));
      return;
    }
    const sessionButton = event.target.closest('[data-session-id]');
    if (sessionButton) { endSession(sessionButton.dataset.sessionId); return; }
    const viewButton = event.target.closest('[data-view]');
    const pinterestChat = event.target.closest('[data-pinterest-chat-id]');
    if (pinterestChat) { void addPinterestToDraft(Number(pinterestChat.dataset.pinterestChatId)); return; }
    if (viewButton) { if (pinterestActive) closePinterestSpace(); switchView(viewButton.dataset.view); }
    const filter = event.target.closest('[data-filter]');
    if (filter) {
      currentInboxFilter = filter.dataset.filter;
      renderInbox();
      animateCollection(list);
    }
    const chatCard = event.target.closest('.inbox-card[data-chat-id], .view-card[data-chat-id], button[data-chat-id]');
    if (chatCard && !event.target.closest('[data-action]')) {
      closeSearch();
      void navigateToChat(Number(chatCard.dataset.chatId));
    }
    const actionTarget = event.target.closest('[data-action]');
    handleAction(actionTarget?.dataset.action, actionTarget);
    const authTab = event.target.closest('[data-auth-mode]');
    if (authTab) setAuthMode(authTab.dataset.authMode);
    const laterOption = event.target.closest('[data-later-option]');
    if (laterOption) {
      const note = app.querySelector('[data-later-note]').value.trim();
      const reminder = reminderFromOption(laterOption);
      if (!reminder) { showToast(tr('Не удалось определить время напоминания', 'Could not determine the reminder time')); return; }
      laterDialog.close();
      const operation = pendingInboxId
        ? updateInbox(pendingInboxId, 'later', note, reminder.remindAt)
        : requestJson(`/api/messages/${pendingLaterMessageId}/later`, { method: 'POST', body: JSON.stringify({ note, remind_at: reminder.remindAt }) });
      void operation
        .then(() => loadState(true)).then(() => showToast(`${tr('Вернём во входящие', 'Back to Inbox')}: ${reminder.label}`)).catch((error) => showToast(error.message));
      pendingInboxId = null; pendingLaterMessageId = null;
    }
    const attachment = event.target.closest('[data-attachment]');
    if (attachment) {
      attachmentPopover.hidden = true;
      if (attachment.dataset.attachment === 'voice') void startRecording();
      else {
        dismissMobileKeyboard();
        fileInput.dataset.asFile = String(attachment.dataset.attachment === 'file');
        fileInput.accept = attachment.dataset.attachment === 'photo' ? 'image/*,video/*' : '';
        fileInput.click();
      }
    }
    handleMediaPickerClick(event);
    const person = event.target.closest('[data-person-username]');
    if (person) addPerson(person.dataset.personUsername);
  });

  let pressedChatCard = null;
  let fastActivatedChatCard = null;
  const clearPressedChatCard = () => {
    window.clearTimeout(pressedChatCard?.holdTimer);
    pressedChatCard?.card.classList.remove('is-pressed');
    pressedChatCard = null;
  };
  list.addEventListener('pointerdown', (event) => {
    clearPressedChatCard();
    if (!mobileLayoutPreference.matches || !event.isPrimary || event.button !== 0) return;
    const card = event.target.closest('.inbox-card[data-chat-id], .view-card[data-chat-id]');
    if (!card || event.target.closest('[data-action], button, a, input')) return;
    pressedChatCard = { card, x: event.clientX, y: event.clientY };
    card.classList.add('is-pressed');
    if (event.pointerType === 'touch' && card.matches('.view-card:not(.feed-card):not(.is-saved)')) {
      const pressed = pressedChatCard;
      pressed.holdTimer = window.setTimeout(() => {
        if (pressedChatCard !== pressed || !card.isConnected) return;
        pressed.menuOpened = true;
        card.classList.remove('is-pressed');
        openChatCardMenu(card, { x: pressed.x, y: pressed.y });
      }, 500);
    }
  }, { passive: true });
  list.addEventListener('pointermove', (event) => {
    if (pressedChatCard && Math.hypot(event.clientX - pressedChatCard.x, event.clientY - pressedChatCard.y) > 10) clearPressedChatCard();
  }, { passive: true });
  list.addEventListener('pointerup', (event) => {
    const pressed = pressedChatCard;
    if (!pressed || event.pointerType !== 'touch') return;
    if (pressed.menuOpened) {
      fastActivatedChatCard = { x: event.clientX, y: event.clientY, until: Date.now() + 500 };
      clearPressedChatCard();
      return;
    }
    if (Date.now() > swipeCloseInteractionDeadline) return;
    const card = event.target.closest?.('.inbox-card[data-chat-id], .view-card[data-chat-id]');
    if (card !== pressed.card || event.target.closest?.('[data-action], button, a, input')
      || Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 10) return;
    const chatId = Number(card.dataset.chatId);
    if (!chatId) return;
    // Android WebView may defer the compatibility click immediately after a
    // horizontal gesture. Complete this distinct tap at pointerup and consume
    // only the compatibility click that follows it.
    fastActivatedChatCard = { chatId, x: event.clientX, y: event.clientY, until: Date.now() + 500 };
    swipeCloseInteractionDeadline = 0;
    clearPressedChatCard();
    void navigateToChat(chatId);
  });
  app.addEventListener('click', (event) => {
    if (!fastActivatedChatCard) return;
    const activation = fastActivatedChatCard;
    fastActivatedChatCard = null;
    if (Date.now() > activation.until || Math.hypot(event.clientX - activation.x, event.clientY - activation.y) > 12) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  document.addEventListener('pointerup', clearPressedChatCard, { passive: true });
  document.addEventListener('pointercancel', clearPressedChatCard, { passive: true });

  const placeUpdateIndicator = () => {
    const indicator = app.querySelector('[data-update-banner]');
    const destination = app.querySelector(mobileLayoutPreference.matches ? '[data-mobile-update-slot]' : '.rail-bottom');
    if (indicator && destination && indicator.parentElement !== destination) destination.prepend(indicator);
  };
  placeUpdateIndicator();
  mobileLayoutPreference.addEventListener('change', placeUpdateIndicator);

  app.addEventListener('click', handleYoutubeMessageLink);
  app.addEventListener('click', handleExternalMessageLink);
  app.addEventListener('auxclick', handleExternalMessageLink);
  app.addEventListener('contextmenu', (event) => {
    const message = event.target.closest('.message-row[data-message-id]');
    if (message && !event.target.closest('[data-inline-message-editor], input, textarea, select, video, audio, [contenteditable="true"]')) {
      // A right click may extend an existing text selection before the
      // contextmenu event fires. It must still open Takt's message actions;
      // selected text remains available to copy with the keyboard.
      if (mobileLayoutPreference.matches && selectedReplyFragment(messagesById.get(String(message.dataset.messageId)))) return;
      event.preventDefault();
      openMessageMenu(message, { x: event.clientX, y: event.clientY });
      return;
    }
    const card = event.target.closest('.view-card[data-chat-id]');
    if (!card) return;
    event.preventDefault();
    if (pressedChatCard?.card === card && pressedChatCard.holdTimer) {
      window.clearTimeout(pressedChatCard.holdTimer);
      if (pressedChatCard.menuOpened) return;
      pressedChatCard.menuOpened = true;
    }
    openChatCardMenu(card, { x: event.clientX, y: event.clientY });
  });

  app.addEventListener('keydown', (event) => {
    const focusedChatCard = event.target.closest?.('.view-card[data-chat-id]:not(.is-saved)');
    if (!event.defaultPrevented && !event.isComposing && focusedChatCard && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
      event.preventDefault();
      openChatCardMenu(focusedChatCard);
      return;
    }
    const themeChoice = event.target.closest?.('[data-theme-choice], [data-mobile-theme-choice]');
    if (themeChoice && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const choices = themeChoice.matches('[data-mobile-theme-choice]') ? mobileThemeChoices : themeChoices;
      const currentIndex = choices.indexOf(themeChoice);
      const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1
        : (currentIndex + (['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 : -1) + choices.length) % choices.length;
      choices[nextIndex].focus();
      return;
    }
    const messageColorChoice = event.target.closest?.('[data-message-color-choice]');
    if (messageColorChoice && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const currentIndex = messageColorChoices.indexOf(messageColorChoice);
      const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? messageColorChoices.length - 1
        : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + messageColorChoices.length) % messageColorChoices.length;
      messageColorChoices[nextIndex].focus();
      return;
    }
    const launcherIconChoice = event.target.closest?.('[data-launcher-icon-choice]');
    if (launcherIconChoice && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const currentIndex = launcherIconChoices.indexOf(launcherIconChoice);
      const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? launcherIconChoices.length - 1
        : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + launcherIconChoices.length) % launcherIconChoices.length;
      launcherIconChoices[nextIndex].focus();
      return;
    }
    if (handleMediaPickerKey(event)) return;
    const card = event.target.closest?.('.inbox-card[data-chat-id], .view-card[data-chat-id]');
    // Structural chat ids on message rows/editors are not navigation controls.
    // Native buttons retain their own keyboard activation and click handling.
    if (event.defaultPrevented || event.isComposing || !card || event.target !== card
      || event.target.closest('[data-action]') || !['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    void navigateToChat(Number(card.dataset.chatId));
  });

  authForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = app.querySelector('[data-auth-submit]');
    submit.disabled = true; authError.hidden = true;
    const payload = { username: authForm.elements.username.value, password: authForm.elements.password.value };
    if (authMode === 'register') payload.display_name = authForm.elements.display_name.value;
    if (authMode === 'recover') {
      payload.new_password = payload.password; delete payload.password;
      payload.recovery_code = authForm.elements.recovery_code.value;
    }
    try {
      const data = await requestJson(`/api/auth/${authMode}`, { method: 'POST', body: JSON.stringify(payload) });
      accountSwitchPending = false; app.querySelector('[data-cancel-account-switch]').hidden = true;
      resetStateSynchronization(); csrfToken = data.csrf_token || ''; authForm.reset(); hideAuth(); await bootAuthenticated();
    } catch (error) { authError.textContent = error.message; authError.hidden = false; }
    finally { submit.disabled = false; }
  });

  profileForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void saveProfileSettings();
  });

  profileDialog.addEventListener('close', () => {
    closeOpenAvatarCrop();
    pendingProfileAvatarFile = null;
    pendingProfileAvatarCrop = null;
    clearProfilePreviewUrl();
  });

  reportForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!reportingMessage) return;
    const submit = reportForm.querySelector('[type="submit"]');
    submit.disabled = true; reportError.hidden = true;
    try {
      await requestJson(`/api/messages/${reportingMessage.id}/reports`, {
        method: 'POST',
        body: JSON.stringify({
          reason: reportForm.elements.reason.value,
          details: reportForm.elements.details.value.trim(),
        }),
      });
      reportingMessage.reported = true;
      messagesById.set(String(reportingMessage.id), reportingMessage);
      reportDialog.close(); reportingMessage = null;
      showToast(tr('Жалоба отправлена', 'Report sent'));
    } catch (error) { reportError.textContent = error.message; reportError.hidden = false; }
    finally { submit.disabled = false; }
  });

  reportDialog.addEventListener('close', () => { reportingMessage = null; reportError.hidden = true; });

  memberAddForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const errorBox = app.querySelector('[data-group-error]'); errorBox.hidden = true;
    try {
      const payload = await requestJson(`/api/chats/${activeChatId}/members`, { method: 'POST', body: JSON.stringify({ username: memberAddForm.elements.username.value }) });
      memberAddForm.reset(); renderMembers(payload); await loadState(false); showToast(tr('Участник добавлен', 'Member added'));
    } catch (error) { errorBox.textContent = error.message; errorBox.hidden = false; }
  });

  quietEnabled.addEventListener('change', () => {
    quietHours.classList.toggle('is-disabled', !quietEnabled.checked);
    quietStart.disabled = quietEnd.disabled = !quietEnabled.checked;
  });

  notificationSettingsForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!notificationPreferencesReady) return;
    const submit = notificationSettingsForm.querySelector('[data-save-notification-settings]');
    if (submit.disabled) return;
    const generation = notificationSettingsRequest;
    const settingsChatId = notificationPreferences?.chat?.id || notificationSettingsChatId || null;
    const settingsChatMode = chatNotificationMode.value;
    submit.disabled = true;
    try {
      const saved = await requestNotificationJson('/api/notifications/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          quiet_enabled: quietEnabled.checked,
          quiet_start: quietStart.value,
          quiet_end: quietEnd.value,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
          chat_id: settingsChatId,
          chat_mode: settingsChatMode,
        }),
      });
      if (generation !== notificationSettingsRequest) return;
      applyChatNotificationMode(settingsChatId, settingsChatMode, saved.event_cursor);
      notificationsDialog.close();
      showToast(tr('Настройки уведомлений сохранены', 'Notification settings saved'));
    } catch (error) {
      if (generation !== notificationSettingsRequest) return;
      notificationSettingsForm.querySelector('[data-notification-settings-status]').textContent = error.message;
    }
    finally { if (generation === notificationSettingsRequest) submit.disabled = !notificationPreferencesReady; }
  });

  newChatForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const errorBox = app.querySelector('[data-new-chat-error]');
    const button = newChatForm.querySelector('[type="submit"]');
    const usernames = newChatForm.elements.usernames.value.split(',').map((value) => value.trim().replace(/^@/, '')).filter(Boolean);
    button.disabled = true; errorBox.hidden = true;
    try {
      const data = await requestJson('/api/chats', { method: 'POST', body: JSON.stringify({ kind: newChatForm.elements.kind.value, title: newChatForm.elements.title.value, usernames }) });
      newChatDialog.close(); await loadState(false); switchView('chats'); await navigateToChat(data.chat.id); showToast(data.existing ? tr('Этот чат уже существует', 'This chat already exists') : tr('Чат создан', 'Chat created'));
    } catch (error) { errorBox.textContent = error.message; errorBox.hidden = false; }
    finally { button.disabled = false; }
  });

  newChatForm.addEventListener('change', (event) => {
    if (event.target.name === 'kind') {
      app.querySelector('[data-group-title]').hidden = event.target.value !== 'group';
      peopleInput.value = '';
    }
  });

  bindMediaPicker();
  messageInput.addEventListener('input', () => {
    syncHotsComposerPreview();
    composerSizing.schedule();
    syncComposerState();
    if (isApplyingComposerDraft()) return;
    scheduleDraftSave();
    scheduleTyping();
  });
  messageInput.addEventListener('blur', () => stopTyping());
  messageInput.addEventListener('paste', (event) => { pasteClipboardFiles(event); });
  messageInput.addEventListener('compositionstart', () => { composerIsComposing = true; });
  messageInput.addEventListener('compositionend', () => { composerIsComposing = false; composerCompositionEndedAt = Date.now(); });
  messageInput.addEventListener('keydown', (event) => {
    if (event.defaultPrevented) return;
    const compositionJustEnded = typeof composerCompositionEndedAt !== 'undefined' && Date.now() - composerCompositionEndedAt < 80;
    if ((typeof composerIsComposing !== 'undefined' && composerIsComposing) || event.isComposing || event.keyCode === 229 || compositionJustEnded) return;
    if (event.key === 'Escape' && !document.querySelector('dialog[open]')) {
      // ProseMirror consumes Escape at the target. Apply the app's existing
      // back stack first, while selection menus still own document capture.
      if (handleNativeBack()) { event.preventDefault(); event.stopImmediatePropagation(); }
      return;
    }
    if (event.key === 'ArrowUp' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
      && !messageInput.value && !replyTarget && !composerDraftAttachments().length
      && window.matchMedia('(pointer: fine)').matches) {
      const latest = latestEditableOwnMessage();
      if (latest) { event.preventDefault(); event.stopImmediatePropagation(); startInlineMessageEdit(latest); }
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey
      && !(typeof mobileLayoutPreference !== 'undefined' && mobileLayoutPreference.matches)) { event.preventDefault(); event.stopImmediatePropagation(); void sendMessage(); }
  }, true);
  fileInput.addEventListener('change', () => {
    const files = [...(fileInput.files || [])];
    if (files.length) stageComposerFiles(files, { asFile: fileInput.dataset.asFile === 'true' });
    fileInput.value = '';
  });
  const syncCompressionUI = () => {
    const state = app.querySelector('[data-compression-state]'), description = app.querySelector('[data-compression-description]');
    if (state) state.textContent = compressUploads ? tr('включено', 'on') : tr('выключено', 'off');
    if (description) description.textContent = compressUploads
      ? tr('Вправо — сжатие включено. Большие JPEG/HEIC оптимизируются; PNG, GIF и видео не изменяются.', 'Right — compression is on. Large JPEG/HEIC photos are optimized; PNG, GIF and videos stay unchanged.')
      : tr('Влево — сжатие выключено. Фото отправляются без изменений, в исходном качестве.', 'Left — compression is off. Photos are sent unchanged, in their original quality.');
  };
  syncCompressionUI();
  globalThis.TaktTextFormatting?.bind(messageInput, {notify: showToast, owner: () => `${Number(serverState?.current_user?.id)}:${Number(activeChatId)}`});
  compressUploadsInput?.addEventListener('change', () => {
    compressUploads = compressUploadsInput.checked;
    syncCompressionUI();
    const attachments = composerDraftAttachments();
    warmComposerImages(activeChatId, attachments);
    syncComposerAttachmentCount(activeChatId, attachments);
    try { localStorage.setItem('takt.compressUploads', compressUploads ? 'on' : 'off'); } catch {}
  });
  messageArea.addEventListener('wheel', (event) => {
    if (event.deltaY < 0) releaseConversationEnd();
  }, { passive: true });
  messageArea.addEventListener('touchstart', (event) => {
    conversationTouchY = event.touches[0]?.clientY ?? null;
    conversationTouchX = event.touches[0]?.clientX ?? null;
  }, { passive: true });
  messageArea.addEventListener('touchmove', (event) => {
    const touch = event.touches[0];
    if (!touch || conversationTouchY === null) return;
    const dy = touch.clientY - conversationTouchY;
    const dx = conversationTouchX === null ? 0 : touch.clientX - conversationTouchX;
    // Match the swipe direction lock: finger jitter during reply/back must
    // not detach a conversation that is still at the bottom. Keep the start
    // coordinates so a real upward-history gesture survives queued scrolls.
    if (dy >= 9 && Math.abs(dx) <= dy * 1.25) releaseConversationEnd();
  }, { passive: true });
  const blockingConversationSwipeControl = (target) => {
    const control = target.closest?.('button, a, input, textarea, select, video, audio, [contenteditable="true"], [role="button"]');
    const formatted = target.closest?.('.text-format-spoiler, a.text-format-link');
    if (formatted?.closest('.message-body') && formatted.closest('.message-row[data-message-id]')) return null;
    const quote = target.closest?.('.message-quote[data-reply-id]');
    // A quote is a tap target inside the containing message, and its text,
    // icon and passive thumbnail also belong to that message's swipe surface.
    if (quote?.closest('.message-row[data-message-id]')
      && (control === quote || (control?.matches?.('video') && !control.controls
        && control.closest?.('.message-quote-preview')?.closest('.message-quote[data-reply-id]') === quote))) return null;
    const preview = target.closest?.('[data-open-media], a.message-link-preview');
    // Image/video buttons and YouTube link cards are swipe surfaces. A video
    // thumbnail nested inside its opener is not an interactive player; actual
    // playback, retry and download controls remain protected.
    if (preview?.closest('.message-row[data-message-id]')
      && (control === preview || (control?.matches?.('video') && preview.matches?.('[data-open-media]')))) return null;
    return control;
  };
  const classifyConversationSwipe = ({ mode, dx, dy }) => {
    const horizontal = Math.abs(Number(dx) || 0);
    const vertical = Math.abs(Number(dy) || 0);
    if (horizontal <= vertical * 1.25) return null;
    if (dx >= 72) return 'back';
    if (mode === 'message' && dx <= -54) return 'reply';
    return null;
  };
  const resetConversationSwipe = () => {
    const gesture = conversationSwipeGesture;
    if (!gesture) return;
    try { messageArea.releasePointerCapture?.(gesture.pointerId); } catch {}
    gesture.row?.classList.remove('is-reply-swiping');
    gesture.row?.classList.remove('is-reply-ready');
    gesture.row?.style.removeProperty('--message-reply-progress');
    gesture.row?.style.removeProperty('--message-reply-swipe-x');
    app.classList.remove('is-chat-back-swiping');
    app.style.removeProperty('--chat-back-progress');
    chatPanel.style.removeProperty('--chat-back-swipe-x');
    conversationSwipeGesture = null;
  };
  messageArea.addEventListener('click', (event) => {
    const quoteRow = event.target.closest?.('.message-quote[data-reply-id]')?.closest('.message-row[data-message-id]');
    const formattedRow = event.target.closest?.('.text-format-spoiler, a.text-format-link')?.closest('.message-row[data-message-id]');
    if (messagePointerGesture?.pointerType !== 'touch' || !isSwipeGeneratedPreviewClick(event, quoteRow || formattedRow)) return;
    // The touch compatibility click must not jump to the quoted source after
    // replying to the containing message. Taps, mouse and Enter keep the jump.
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  messageArea.addEventListener('pointerdown', (event) => {
    // Native scrollbar gestures target the scrollport, not its message rows.
    if (event.target === messageArea) releaseConversationEnd();
    const row = event.target.closest?.('.message-row[data-message-id]');
    if (typeof mobileLayoutPreference !== 'undefined' && mobileLayoutPreference.matches && row && event.isPrimary && event.button === 0) {
      messagePointerGesture = { row, x: event.clientX, y: event.clientY, pointerType: event.pointerType, startedAt: Date.now(), moved: false };
      if (!row.matches('.is-system, .is-deleted, .is-pending, .is-failed, .is-editing')
        && event.target.closest?.('.message-bubble-stack')
        && !event.target.closest?.('button, a, input, textarea, select, video, audio, [contenteditable="true"], [role="button"]')) pressMobileMessage(row);
    }
    if (event.pointerType !== 'touch' || !event.isPrimary || event.button !== 0
      || !mobileLayoutPreference.matches || !activeChatId || !app.classList.contains('chat-open')) return;
    const fromEdge = event.clientX <= 32;
    const messageControl = blockingConversationSwipeControl(event.target);
    const replyRow = row && !row.matches('.is-system, .is-deleted, .is-pending, .is-failed, .is-editing') ? row : null;
    if (!fromEdge && (messageControl || (row && !replyRow))) return;
    const chat = serverState?.chats?.find((item) => Number(item.id) === Number(activeChatId));
    const canReply = !chat?.read_only && !chat?.feed_key;
    conversationSwipeGesture = {
      pointerId: event.pointerId, mode: replyRow && !fromEdge && canReply ? 'message' : 'back', row: replyRow || null,
      x: event.clientX, y: event.clientY, dx: 0, dy: 0, active: false, rejected: false,
    };
    try { messageArea.setPointerCapture?.(event.pointerId); } catch {}
  });
  messageArea.addEventListener('pointermove', (event) => {
    if (messagePointerGesture && Math.hypot(event.clientX - messagePointerGesture.x, event.clientY - messagePointerGesture.y) > 8) {
      messagePointerGesture.moved = true;
      cancelPendingMobileMessageTap();
    }
    const gesture = conversationSwipeGesture;
    if (!gesture || gesture.pointerId !== event.pointerId || gesture.rejected) return;
    gesture.dx = event.clientX - gesture.x;
    gesture.dy = event.clientY - gesture.y;
    const horizontal = Math.abs(gesture.dx);
    const vertical = Math.abs(gesture.dy);
    if (!gesture.active) {
      if (Math.max(horizontal, vertical) < 9) return;
      const allowedDirection = gesture.dx > 0 || (gesture.dx < 0 && gesture.mode === 'message');
      if (horizontal <= vertical * 1.25 || !allowedDirection) {
        gesture.rejected = true;
        resetConversationSwipe();
        return;
      }
      gesture.active = true;
      gesture.direction = gesture.dx > 0 ? 'back' : 'reply';
    }
    event.preventDefault();
    if (messagePointerGesture?.row === gesture.row) messagePointerGesture.moved = true;
    if (gesture.direction === 'reply') {
      app.classList.remove('is-chat-back-swiping');
      chatPanel.style.removeProperty('--chat-back-swipe-x');
      const replyDistance = Math.max(0, -gesture.dx);
      const offset = -Math.min(72, replyDistance * .72);
      if (!gesture.row.querySelector('.message-reply-indicator')) {
        const indicator = make('span', 'message-reply-indicator');
        indicator.setAttribute('aria-hidden', 'true');
        indicator.innerHTML = iconMarkup('reply');
        gesture.row.querySelector('.message-bubble-stack')?.append(indicator);
      }
      gesture.row.classList.add('is-reply-swiping');
      gesture.row.classList.toggle('is-reply-ready', replyDistance >= 54);
      gesture.row.style.setProperty('--message-reply-progress', String(Math.min(1, replyDistance / 54)));
      gesture.row.style.setProperty('--message-reply-swipe-x', `${offset}px`);
    } else {
      gesture.row?.classList.remove('is-reply-swiping');
      gesture.row?.classList.remove('is-reply-ready');
      gesture.row?.style.removeProperty('--message-reply-progress');
      gesture.row?.style.removeProperty('--message-reply-swipe-x');
      const offset = Math.min(Math.max(0, gesture.dx), window.innerWidth * .72);
      app.classList.add('is-chat-back-swiping');
      app.style.setProperty('--chat-back-progress', String(offset / window.innerWidth));
      chatPanel.style.setProperty('--chat-back-swipe-x', `${offset}px`);
    }
  }, { passive: false });
  messageArea.addEventListener('pointerup', (event) => {
    const gesture = conversationSwipeGesture;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    const candidate = gesture.active ? classifyConversationSwipe(gesture) : null;
    const action = candidate === gesture.direction ? candidate : null;
    const row = gesture.row;
    resetConversationSwipe();
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (action === 'back') {
      closeActiveConversation(Math.min(gesture.dx, window.innerWidth * .72));
      return;
    }
    const message = messagesById.get(String(row?.dataset.messageId || ''));
    if (message) showReplyTarget(message);
  });
  messageArea.addEventListener('pointercancel', () => {
    cancelPendingMobileMessageTap();
    messagePointerGesture = null;
    resetConversationSwipe();
  }, { passive: true });
  messageArea.addEventListener('keydown', (event) => {
    if (event.target.closest?.('input, textarea, [contenteditable="true"]')) return;
    if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey)) releaseConversationEnd();
  });
  window.addEventListener('resize', stabilizeConversationEnd, { passive: true });
  window.addEventListener('pageshow', stabilizeConversationEnd);
  let conversationDateHideTimer = 0;
  let conversationDateFrame = 0;
  messageArea.addEventListener('scroll', () => {
    scheduleConversationWindow();
    const remaining = messageArea.scrollHeight - messageArea.scrollTop - messageArea.clientHeight;
    const focusedCursor = conversationCache.get(Number(activeChatId))?.next_after;
    syncConversationScrollIntent(remaining, focusedCursor);
    if (!conversationDateFrame) conversationDateFrame = window.requestAnimationFrame(() => {
      conversationDateFrame = 0;
      syncConversationJumpBottom();
      syncConversationDateIndicator();
      window.clearTimeout(conversationDateHideTimer);
      conversationDateHideTimer = window.setTimeout(() => { dateScrollIndicator.hidden = true; }, 650);
    });
    scheduleConversationViewportCapture();
    if (focusedCursor && remaining <= 180) void loadLaterHistory(Number(activeChatId));
    const earlierControl = messageArea.querySelector('.earlier-messages');
    if (conversationFollowsEnd || messageArea.scrollTop > 140 || !earlierControl || earlierControl.disabled || earlierControl.dataset?.loadFailed === 'true') return;
    window.cancelAnimationFrame(earlierMessagesFrame);
    earlierMessagesFrame = window.requestAnimationFrame(revealEarlierMessages);
  }, { passive: true });
  document.addEventListener('paste', (event) => {
    if (messageInput.disabled) return;
    if (topAppDialog()) return;
    if (event.target === messageInput || event.target.closest?.('input, textarea, [contenteditable="true"]') || !activeChatId) return;
    if (pasteClipboardFiles(event)) return;
    const text = event.clipboardData?.getData('text/plain') || '';
    if (!text) return;
    event.preventDefault(); messageInput.focus({ preventScroll: true });
    messageInput.setRangeText(text, messageInput.selectionStart, messageInput.selectionEnd, 'end');
    if (!messageInput.isRich) messageInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  document.addEventListener('pointerdown', unlockSounds, { once: true, capture: true });
  document.addEventListener('keydown', unlockSounds, { once: true, capture: true });
  authDialog.addEventListener('cancel', (event) => event.preventDefault());
  callDialog.addEventListener('cancel', (event) => { event.preventDefault(); void endCurrentCall(); });
  callDialog.addEventListener('change', (event) => {
    const select = event.target.closest('[data-call-device]');
    if (select) void switchCallDevice(select.dataset.callDevice, select.value);
  });
  navigator.mediaDevices?.addEventListener?.('devicechange', () => { void refreshCallDevices(); });
  mediaViewer.addEventListener('cancel', (event) => { event.preventDefault(); closeMediaViewer(); });
  backdropDismissibleDialogs.forEach((dialog) => {
    let pressedBackdrop = false;
    dialog.addEventListener('pointerdown', (event) => {
      pressedBackdrop = event.target === dialog;
    });
    dialog.addEventListener('pointerup', (event) => {
      if (event.target !== dialog) pressedBackdrop = false;
    });
    dialog.addEventListener('pointercancel', () => { pressedBackdrop = false; });
    dialog.addEventListener('click', (event) => {
      const shouldClose = pressedBackdrop && event.target === dialog && dialog.open;
      pressedBackdrop = false;
      if (shouldClose) dialog.close();
    });
  });
  const handleNativeBack = () => {
    const choice = globalThis.document?.querySelector('.app-choice-dialog[open]');
    if (choice) { choice.close(); return true; }
    if (globalThis.TaktTextFormatting?.closeMenu?.()) return true;
    if (closeInlineVideoFullscreen()) return true;
    const openDialog = topAppDialog();
    if (openDialog === mediaViewer) { closeMediaViewer(); return true; }
    if (openDialog) {
      if (openDialog === authDialog) return false;
      const cancelEvent = new Event('cancel', { cancelable: true });
      if (openDialog.dispatchEvent(cancelEvent)) openDialog.close();
      return true;
    }
    const floatingSurfaces = [attachmentPopover, mediaPicker, profilePopover, messageMenu, headerMenu, chatCardMenu];
    const hasFloatingSurface = floatingSurfaces.some((surface) => surface && !surface.hidden)
      || Boolean(themeControl?.classList.contains('is-open'));
    if (hasFloatingSurface) {
      hidePopover(attachmentPopover); hidePopover(mediaPicker); hidePopover(profilePopover);
      closeFloatingMenus(); setThemePickerOpen(false, { restoreFocus: true });
      return true;
    }
    if (activeChatId) {
      closeActiveConversation();
      return true;
    }
    return false;
  };
  window.addEventListener('takt-native-back', (event) => {
    if (handleNativeBack()) event.preventDefault();
  });
  window.addEventListener('pointermove', updateCosmosParallax, { passive: true });
  window.addEventListener('resize', scheduleCosmosResize, { passive: true });
  window.addEventListener('resize', syncNativeSafeArea, { passive: true });
  window.addEventListener('takt-native-insets', syncNativeSafeArea);
  window.addEventListener('takt-native-update', syncNativeUpdateUI);
  window.addEventListener('focus', () => checkNativeAppUpdate());
  window.addEventListener('online', () => checkNativeAppUpdate());
  document.addEventListener('visibilitychange', () => checkNativeAppUpdate());
  bindMobileLayout();
  document.documentElement.addEventListener('pointerleave', resetCosmosParallax);
  window.addEventListener('blur', () => setCosmosWindowFocused(false));
  window.addEventListener('focus', () => setCosmosWindowFocused(true));
  app.addEventListener('scroll', pauseCosmosForInteraction, { capture: true, passive: true });
  app.addEventListener('input', pauseCosmosForInteraction, { passive: true });
  document.addEventListener('visibilitychange', syncCosmosAnimation);
  motionPreference.addEventListener?.('change', () => { resetCosmosParallax(); syncCosmosAnimation(); syncConnectionBrandAnimation(); });
  themeControl?.addEventListener('mouseenter', () => setThemePickerOpen(true));
  themeControl?.addEventListener('mouseleave', () => {
    if (!themeControl.contains(document.activeElement)) setThemePickerOpen(false);
  });
  themeControl?.addEventListener('focusin', () => setThemePickerOpen(true));
  themeControl?.addEventListener('focusout', (event) => {
    if (!themeControl.contains(event.relatedTarget)) setThemePickerOpen(false);
  });
  const cosmosThemeChoice = app.querySelector('[data-theme-choice="cosmos"]');
  cosmosThemeChoice?.addEventListener('pointerenter', () => { void loadCosmosPanorama(); }, { once: true });
  cosmosThemeChoice?.addEventListener('focus', () => { void loadCosmosPanorama(); }, { once: true });
  document.addEventListener('click', (event) => {
    // A click keeps its original composed path even when an optimistic update
    // replaces the pressed tile before this document-level handler runs.
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    const clickedWithin = (selector) => path.some((node) => node?.matches?.(selector))
      || Boolean(event.target.closest?.(selector));
    if (!clickedWithin('[data-attachment-popover], [data-action="attach"]')) hidePopover(attachmentPopover);
    if (!clickedWithin('[data-media-picker], [data-action="emoji"], [data-action="media-picker"]')) hidePopover(mediaPicker);
    if (!clickedWithin('[data-profile-popover], [data-action="profile"]')) hidePopover(profilePopover);
    if (!clickedWithin('[data-message-menu], [data-action="message-menu"]')) closeMessageMenu();
    if (!clickedWithin('[data-header-menu], [data-action="chat-menu"]')) hidePopover(headerMenu);
    if (!clickedWithin('[data-chat-card-menu], [data-action="chat-card-menu"]')) closeChatCardMenu();
    if (!clickedWithin('[data-theme-control], [data-action="theme"]')) setThemePickerOpen(false);
  });
  window.addEventListener('takt:search-current-chat', () => {
    if (serverState) openSearch(messageSearchChatScope(activeChatId));
  });
  document.addEventListener('keydown', (event) => {
    if (isMessageSearchShortcut(event) && serverState) {
      event.preventDefault();
      event.stopPropagation();
      openSearch(messageSearchChatScope(activeChatId));
      return;
    }
  }, { capture: true });
  document.addEventListener('keydown', (event) => {
    if (topAppDialog() === mediaViewer) {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
          || mediaViewer.dataset.closing === 'true'
          || event.target.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), video, audio')) return;
        event.preventDefault();
        navigateMediaViewer(event.key === 'ArrowLeft' ? -1 : 1);
        return;
      }
      if (event.target.closest?.('input, select, button, a')) return;
      if (mediaViewer.classList.contains('is-video-viewer') && event.key === ' ') {
        event.preventDefault(); toggleViewerVideoPlayback(); return;
      }
      if (event.key === 'Escape') { event.preventDefault(); closeMediaViewer(); }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && serverState) { event.preventDefault(); openSearch(); }
    if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]')) {
      if (handleNativeBack()) event.preventDefault();
    }
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.key.length !== 1) return;
    if (!activeChatId || messageInput.disabled || document.querySelector('dialog[open]')) return;
    const target = event.target;
    if (target === messageInput || target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    if (event.key === ' ' && target.closest?.('button, [role="button"]')) return;
    event.preventDefault();
    focusComposer({ force: true, immediate: true });
    const start = messageInput.selectionStart ?? messageInput.value.length;
    const end = messageInput.selectionEnd ?? start;
    messageInput.setRangeText(event.key, start, end, 'end');
    if (!messageInput.isRich) messageInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  let foregroundSyncTask = null;
  const suspendForegroundSync = () => {
    foregroundSyncTask = null;
    if (serverState?.current_user) cancelStartupJson();
  };
  const resumeForegroundSync = () => {
    if (!serverState?.current_user || !presenceSurfaceActive()) return foregroundSyncTask;
    if (cachedStartupPending) return resumeStartupSession();
    retryVisibleImages();
    // macOS can deliver visibility, focus and online together. One authoritative
    // refresh is enough; do not abort the replacement realtime request again.
    if (foregroundSyncTask) return foregroundSyncTask;
    restartRealtime();
    schedulePoll();
    scheduleOutboxFlush();
    const task = (async () => {
      const chatId = Number(activeChatId);
      // The selected conversation is known locally. Fetch it immediately;
      // a large chat list or a slow state response must not hold it hostage.
      // A just-cancelled navigation may still be unwinding its microtasks.
      // Retain this refresh until its finally block releases the navigation.
      if (chatId && chatNavigationToken) scheduleRealtimeRefresh(true, false);
      const conversation = chatId ? openChat(chatId, true, app.classList.contains('chat-open')) : Promise.resolve();
      const results = await Promise.allSettled([loadState(true), conversation]);
      if (presenceSurfaceActive() && results.some((result) => result.status === 'rejected' && result.reason?.name !== 'AbortError')) void checkConnection();
    })().catch(() => { void checkConnection(); }).finally(() => {
      if (foregroundSyncTask === task) foregroundSyncTask = null;
    });
    foregroundSyncTask = task;
    return foregroundSyncTask;
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { suspendForegroundSync(); suspendYoutubePlayback(); void persistDraft().catch(() => {}); }
    if (presenceSurfaceActive()) {
      notePresenceActivity();
      void heartbeatPresence();
      void resumeForegroundSync();
      focusComposer();
    } else suspendPresence();
    schedulePoll();
  });
  window.addEventListener('focus', () => {
    void refreshOpenNotificationStatus();
    if (!serverState) return;
    notePresenceActivity();
    void heartbeatPresence();
    void resumeForegroundSync();
  });
  window.addEventListener('blur', () => suspendPresence());
  for (const eventName of ['pointerdown', 'keydown', 'wheel']) {
    document.addEventListener(eventName, notePresenceActivity, { capture: true, passive: true });
  }
  window.addEventListener('takt-native-app-state', (event) => {
    nativeAppForeground = event.detail?.active !== false;
    syncNativeVisibleConversation();
    if (nativeAppForeground) void refreshOpenNotificationStatus();
    if (!nativeAppForeground) {
      suspendForegroundSync();
      suspendYoutubePlayback();
      void persistDraft().catch(() => {});
      stopTyping();
      suspendPresence(true);
      return;
    }
    notePresenceActivity();
    void heartbeatPresence();
    void resumeForegroundSync();
  });
  window.addEventListener('takt-open-chat', (event) => {
    if (!serverState) return;
    if (event.detail?.userId && Number(event.detail.userId) !== Number(serverState.current_user?.id)) return;
    const pendingChatId = Number(nativeFcmBridge()?.consumePendingChatId?.() || 0);
    const chatId = Number(event.detail?.chatId || pendingChatId);
    if (chatId && serverState?.chats.some((chat) => Number(chat.id) === chatId)) void navigateToChat(chatId);
  });
  window.addEventListener('online', () => { ++connectionGeneration; connectionProbe?.abort(); connectionProbe = null; void resumeForegroundSync(); void checkConnection({interactive: true}); void flushOperationalMetrics(); });
  window.addEventListener('offline', () => { suspendForegroundSync(); void checkConnection(); });
  window.setInterval(() => { if (!document.hidden) void checkConnection(); }, 5000);
  let brandMessageTimer = 0;
  const animateBrandMessage = () => {
    if (document.hidden || motionPreference.matches || brandMessageTimer) return;
    const mark = app.querySelector('.brand-mark .takt-brand');
    if (!mark) return;
    mark.classList.add('is-message');
    brandMessageTimer = window.setTimeout(() => {
      mark.classList.remove('is-message'); brandMessageTimer = 0;
    }, 1100);
  };
  const syncBrandVisibility = () => {
    app.classList.toggle('brand-motion-paused', document.hidden);
    syncConnectionBrandAnimation();
    if (document.hidden) {
      window.clearTimeout(brandMessageTimer); brandMessageTimer = 0;
      app.querySelector('.takt-brand.is-message')?.classList.remove('is-message');
    }
  };
  document.addEventListener('visibilitychange', syncBrandVisibility);
  syncBrandVisibility();

  const refreshVisiblePresence = () => {
    if (document.hidden) return;
    syncVisibleChatCardStatuses();
    refreshHeaderStatus();
  };
  window.setInterval(refreshVisiblePresence, 60000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { void checkConnection(); void refreshOpenNotificationStatus(); refreshVisiblePresence(); }
  });
  void checkConnection();
  outboxChannel?.addEventListener('message', (event) => {
    if (event.data?.source === outboxTabId || Number(event.data?.userId) !== Number(serverState?.current_user?.id || 0)) return;
    void restoreOutbox().then(() => activeChatId
      ? openChat(activeChatId, true, app.classList.contains('chat-open')).catch(() => {}) : null).then(() => scheduleOutboxFlush());
  });
  window.addEventListener('pagehide', (event) => {
    suspendForegroundSync();
    suspendYoutubePlayback();
    if (currentCall) cleanupCall('', false);
    captureLocalComposer();
    // A normal navigation closes connections after pending transactions settle.
    // Closing here races with the outbox/draft writes started before navigation.
    if (event.persisted) clientDatabases.forEach((database) => database.close());
    clientDatabases.clear();
    resetConversationDatabase();
    resetOutboxDatabase();
    resetComposerStorage();
    startupDatabasePromise = null;
    captureConversationViewport();
    void flushOperationalMetrics(true);
    stopTyping();
    suspendPresence(true);
    realtime.realtimeRunning = false;
    realtime.realtimeAbort?.abort();
  });
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted || !serverState?.current_user) return;
    if (cachedStartupPending) { void resumeStartupSession(); return; }
    // pagehide closes local databases and stops realtime even for the back/forward cache.
    restartRealtime();
    schedulePoll();
    scheduleOutboxFlush();
    void loadState(true).catch(() => {});
  });

  const syncSettingsNavigation = () => {
    const open = !profilePopover.hidden || settingsDialog.open;
    const settings = app.querySelector('.mobile-settings-button');
    settings?.classList.toggle('is-active', open);
    settings?.setAttribute('aria-expanded', String(open));
    app.querySelectorAll('.rail-button[data-view]').forEach((button) => {
      button.classList.toggle('is-active', (!mobileLayoutPreference.matches || !open) && !pinterestActive && button.dataset.view === currentView);
    });
    syncNavigationSemantics();
  };
  new MutationObserver(syncSettingsNavigation).observe(profilePopover, { attributes: true, attributeFilter: ['hidden'] });
  new MutationObserver(syncSettingsNavigation).observe(settingsDialog, { attributes: true, attributeFilter: ['open'] });
  document.addEventListener('takt:custom-appearance', () => setTheme(currentTheme(), {animate: false, persist: false, sync: false}));
  setTheme(initialTheme, { animate: false, persist: false, sync: false });
  setMessageColor(initialMessageColor, { persist: false, sync: false });
  syncNativeSafeArea();
  syncLauncherIconSettings();
  syncNativeUpdateUI();
  syncInstallAppButton();
  void ensureServiceWorker().catch(() => {});
  syncSoundControl();
  syncComposerState();
  setAuthMode('login');
  const resumeStartupSession = () => {
    if (startupSessionTask) return startupSessionTask;
    const task = waitForClientOperation(prepareDeviceKey()).then(establishFrontendSession)
      .then((authenticated) => authenticated ? bootAuthenticated() : null)
      .catch(handleStartupFailure).finally(() => { if (startupSessionTask === task) startupSessionTask = null; });
    startupSessionTask = task;
    return task;
  };
  window.addEventListener('storage', (event) => {
    if (event.key !== startupCache?.key) return;
    startupCache.invalidate();
    if (serverState?.current_user && Number(event.newValue) !== Number(serverState.current_user.id)) showAuth();
  });
  cachedStartupRestoreTask = restoreCachedStartup().catch((error) => {
    if (cachedStartupPending) { syncStartupConnection(); showComposerSaveError(error); }
  });
  void resumeStartupSession().then(async () => {
    const invite = location.hash.match(/^#invite=([a-zA-Z0-9]+)$/)?.[1];
    if (invite && serverState) {
      try { const data = await requestJson(`/api/invites/${invite}/join`, { method: 'POST' }); history.replaceState(null, '', '/'); await loadState(false); switchView('spaces'); await navigateToChat(data.chat.id); showToast(tr('Вы присоединились к группе', 'You joined the group')); }
      catch (error) { showToast(error.message); }
    }
    const linkedChat = Number(location.hash.match(/^#chat=(\d+)$/)?.[1] || 0);
    if (linkedChat && serverState?.chats.some((chat) => Number(chat.id) === linkedChat)) {
      history.replaceState(null, '', '/');
      await navigateToChat(linkedChat);
    }
    const nativeLinkedChat = Number(nativeFcmBridge()?.consumePendingChatId?.() || 0);
    if (nativeLinkedChat && serverState?.chats.some((chat) => Number(chat.id) === nativeLinkedChat)) {
      await navigateToChat(nativeLinkedChat);
    }
  }).catch(handleStartupFailure);
  void checkForUpdate();
  schedulePoll();
// Keep form controls as the source of truth, but present their choices in the
// app's top layer instead of Android's unthemed native select window.
(() => {
  let picker = null;
  let observer = null;
  const close = () => { if (picker?.open) picker.close(); };
  const open = (select) => {
    if (picker || select.disabled || select.multiple || select.size > 1) return;
    const dialog = document.createElement('dialog');
    picker = dialog; dialog.className = 'app-choice-dialog';
    dialog.setAttribute('aria-labelledby', 'app-choice-title');
    const header = document.createElement('header');
    const title = document.createElement('h2'); title.id = 'app-choice-title';
    const label = select.labels?.[0]?.cloneNode(true);
    label?.querySelectorAll('select').forEach(node => node.remove());
    title.textContent = select.getAttribute('aria-label') || label?.textContent?.trim() || 'Выберите вариант';
    const dismiss = document.createElement('button'); dismiss.type = 'button'; dismiss.textContent = '×';
    dismiss.setAttribute('aria-label', 'Закрыть'); dismiss.addEventListener('click', close);
    header.append(title, dismiss);
    const list = document.createElement('div'); list.className = 'app-choice-list';
    list.setAttribute('role', 'listbox'); list.setAttribute('aria-labelledby', title.id);
    dialog.append(header, list);
    const render = () => {
      const focused = document.activeElement?.dataset.choiceIndex;
      list.replaceChildren();
      [...select.options].forEach((option, index) => {
        if (option.hidden || option.parentElement?.hidden) return;
        const button = document.createElement('button'); button.type = 'button';
        button.setAttribute('role', 'option'); button.setAttribute('aria-selected', String(option.selected));
        button.dataset.choiceIndex = String(index); button.textContent = option.textContent;
        button.disabled = option.disabled || (option.parentElement?.tagName === 'OPTGROUP' && option.parentElement.disabled);
        button.tabIndex = option.selected ? 0 : -1;
        button.addEventListener('click', () => {
          if (select.disabled || !select.isConnected || select.options[index] !== option || button.disabled) return;
          const changed = select.selectedIndex !== index;
          select.selectedIndex = index;
          if (changed) {
            select.dispatchEvent(new Event('input', { bubbles: true }));
            select.dispatchEvent(new Event('change', { bubbles: true }));
          }
          close();
        });
        list.append(button);
      });
      if (focused !== undefined) list.querySelector(`[data-choice-index="${focused}"]`)?.focus();
    };
    render();
    observer = new MutationObserver(render);
    observer.observe(select, { childList: true, subtree: true, attributes: true });
    dialog.addEventListener('click', event => {
      event.stopPropagation();
      if (event.target === dialog) {
        const rect = dialog.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close();
      }
    });
    dialog.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.stopPropagation(); return; }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();event.stopPropagation();
      const items = [...list.querySelectorAll('button:not(:disabled)')];
      if (!items.length) return;
      const index = items.indexOf(document.activeElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
      items[next].focus();
    });
    dialog.addEventListener('close', () => {
      observer?.disconnect(); observer = null; picker = null; dialog.remove();
      if (select.isConnected && !select.disabled) select.focus({ preventScroll: true });
    }, { once: true });
    (document.fullscreenElement || document.body).append(dialog);
    dialog.showModal();
    (list.querySelector('[aria-selected="true"]:not(:disabled)') || list.querySelector('button:not(:disabled)') || dismiss).focus();
  };
  const intercept = event => {
    const select = event.target.closest?.('select');
    if (!select || select.disabled || select.multiple || select.size > 1) return;
    event.preventDefault(); event.stopImmediatePropagation(); open(select);
  };
  document.addEventListener('pointerdown', event => {
    const select = event.target.closest?.('select');
    if (event.button !== 0 || !select || select.disabled || select.multiple || select.size > 1) return;
    event.preventDefault(); event.stopImmediatePropagation();
  }, true);
  document.addEventListener('click', intercept, true);
  document.addEventListener('keydown', event => {
    if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key) && event.target.tagName === 'SELECT') intercept(event);
  }, true);
})();
// End themed choices
})();
