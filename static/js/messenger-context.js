(() => {
'use strict';

window.TaktMessengerContext = (app, runtime) => {
  const ui = {
    replyTarget: null,
    nativeAppForeground: true,
    recordingOwnerEpoch: 0,
    menuMessage: null,
    menuChatId: null,
    activePinnedMessages: [],
    soundsEnabled: (() => {
      try { return localStorage.getItem('takt.sounds') !== 'off'; }
      catch { return true; }
    })(),
  };

  const { bootScreen, beginInitialBoot, completeInitialBoot } = window.TaktBootUI({ app });
  const appearancePreferences = window.TaktAppearancePreferences();
  const { themeSequence, messageColorSequence, normalizeMessageColor, initialTheme, initialMessageColor } = appearancePreferences;

  const appIconUrl = document.querySelector('link[rel="apple-touch-icon"]')?.href
    || document.querySelector('link[rel="icon"]')?.href;
  const clientRelease = String(app.dataset.release || 'dev');
  const { tr, getLocale, toggleLocale, formatSize } = window.TaktLocalization({
    app, showToast: (...args) => runtime.shell.showToast(...args),
    onLocaleChange: () => {
      runtime.account.syncThemeControls();
      runtime.shell.syncNativeUpdateUI();
      runtime.shell.renderConnectionState(runtime.shell.getConnectionState(), { refresh: true });
      runtime.shell.syncSoundControl();
      runtime.data.syncTabNotification();
      runtime.account.setAuthMode(session.authMode);
      profilePopover.hidden = true;
      if (session.serverState) {
        runtime.conversations.switchView(navigation.currentView);
        runtime.conversations.clearConversationViewCache();
        navigation.renderedChatId = null;
        if (navigation.activeChatId) void runtime.conversations.openChat(navigation.activeChatId, true, app.classList.contains('chat-open'));
      }
      if (!runtime.shell.mediaPicker.hidden) runtime.shell.renderMediaPicker();
    },
  });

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
  const replying = app.querySelector('[data-replying]');
  const toast = app.querySelector('[data-toast]');
  const laterDialog = app.querySelector('[data-later-dialog]');
  const attachmentPopover = app.querySelector('[data-attachment-popover]');
  const profilePopover = app.querySelector('[data-profile-popover]');
  const settingsDialog = app.querySelector('[data-settings-dialog]');
  const privacyDialog = app.querySelector('[data-privacy-dialog]');
  const installAppButton = app.querySelector('[data-install-app]');
  const chatCardMenu = app.querySelector('[data-chat-card-menu]');
  const peerProfileDialog = app.querySelector('[data-peer-profile-dialog]');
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
  const launcherIconChoices = [...app.querySelectorAll('[data-launcher-icon-choice]')];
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
  const { openAppDialog, topAppDialog, requestAppConfirmation, bindBackdropDismissal } = window.TaktAppDialogs({
    app, confirmDialog, confirmTitle, confirmMessage, confirmCancel, confirmAccept,
  });

  const session = {
    serverState: null,
    cachedStartupPending: false,
    cachedStartupLocalReady: true,
    cachedStartupRestoreTask: null,
    startupViewGeneration: 0,
    outboxSessionPaused: false,
    csrfToken: '',
    hostedAuth: false,
    authMode: 'login',
    accountSwitchPending: false,
  };

  const navigation = {
    activeChatId: null,
    renderedChatId: null,
    lastMessageId: 0,
    chatRequestToken: 0,
    chatNavigationToken: 0,
    historyNavigationEpoch: 0,
    pendingConversationViewport: null,
    conversationFollowsEnd: true,
    foregroundHistoryRequests: 0,
    currentView: 'chats',
    currentInboxFilter: 'all',
  };

  const callState = {
    currentCall: null,
    rtcPeer: null,
    callStream: null,
    signalTimer: 0,
    lastSignalId: 0,
    pendingIceCandidates: [],
    get activeChatId() { return navigation.activeChatId; },
    get serverState() { return session.serverState; },
    get currentView() { return navigation.currentView; },
  };

  const getState = () => session.serverState;
  const getCurrentUser = () => session.serverState?.current_user;
  const getUserId = () => session.serverState?.current_user?.id;
  const getSessionGeneration = () => session.startupViewGeneration;
  const getActiveChatId = () => navigation.activeChatId;
  const getRenderedChatId = () => navigation.renderedChatId;
  const getNavigationEpoch = () => navigation.historyNavigationEpoch;
  const getView = () => navigation.currentView;
  const getInboxFilter = () => navigation.currentInboxFilter;

  const conversationCache = new Map();
  const conversationCacheLimit = 12;
  const conversationRenderStart = new Map();
  const conversationWindows = new Map();
  const conversationDirty = new Set();

  const notificationDevice = { enabled: false, channel: 'web' };
  const { nativeShellDetected, packagedAndroid, packagedDesktop, packagedMac, deviceId, deviceLabel } = window.TaktClientPlatform();
  const pinterestEntry = app.querySelector('[data-action="pinterest-open"]');

  const dismissedCallIds = new Set();
  const messagesById = new Map();
  const pinnedMessageIds = new Set();

  const manuallyUnreadChats = new Set();
  const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');

  const mobileLayoutPreference = window.matchMedia('(max-width: 820px), (pointer: coarse) and (max-height: 520px)');

  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const iconMarkup = (name) => `<svg class="ui-icon" aria-hidden="true"><use href="#icon-${name}"></use></svg>`;

  const wait = (milliseconds) => new Promise((resolve) => window.setTimeout(resolve, milliseconds));

  return {
    app, profilePopover, clientRelease, packagedDesktop, packagedMac, getCurrentUser, openAppDialog, tr,
    installAppButton, launcherIconSettings, launcherIconChoices, mobileLayoutPreference, navRail, listPanel,
    chatPanel, list, getActiveChatId, getState, ui, messageInput, navigation, manuallyUnreadChats, conversationCache,
    session, mediaViewer, motionPreference, messageArea, messageMenu, attachmentPopover, make, iconMarkup,
    formatSize, packagedAndroid, nativeShellDetected, getLocale, getUserId, conversationWindows,
    conversationJumpBottom, getRenderedChatId, toast, topAppDialog, soundsLabel, authError, deviceId, deviceLabel,
    wait, getSessionGeneration, conversationDirty, replying, messagesById, conversationCacheLimit,
    conversationRenderStart, notificationDevice, getView, callState, pinnedMessageIds, notificationsDialog,
    notificationStatus, notificationStatusTitle, notificationStatusCopy, notificationToggle, notificationTest,
    notificationSettingsForm, quietEnabled, quietHours, quietStart, quietEnd, notificationTimezone,
    chatNotificationSettings, chatNotificationTitle, chatNotificationMode, headerAvatar, headerName, headerStatus,
    profileTrigger, typingIndicatorLabel, headerMenu, laterDialog, attention, filterRow, caughtUp, getInboxFilter,
    getNavigationEpoch, listHeader, title, eyebrow, settingsDialog, pinterestEntry, pinnedMessageBar,
    pinnedListDialog, dateScrollIndicator, peerProfileDialog, peopleInput, newChatForm, newChatDialog, chatCardMenu,
    requestAppConfirmation, reportForm, reportError, reportDialog, groupModeration, groupDialog, memberList,
    memberAddForm, callAvatar, callStatus, callTitle, localVideo, remoteVideo, callDialog, dismissedCallIds,
    authDialog, authForm, demoAuth, bootScreen, beginInitialBoot, completeInitialBoot, appIconUrl,
    appearancePreferences, themeControl, themePicker, themeToggle, themeToggleIcon, themeLabels, themeChoices,
    mobileThemeChoices, messageColorChoices, normalizeMessageColor, themeSequence, messageColorSequence,
    privacyDialog, toggleLocale, fileInput, bindBackdropDismissal, initialTheme, initialMessageColor,
  };
};
})();
