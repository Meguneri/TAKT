(() => {
'use strict';

window.TaktSettingsCommands = ({
  app, tr, profilePopover, settingsDialog, privacyDialog, themeChoices, realtime, iconMarkup, showToast,
  setTheme, setMessageColor, setLauncherIcon, setThemePickerOpen, closeFloatingMenus, togglePopover, refreshCacheSettingsHint, clearCache,
  openAppDialog, installApp, openProfileSettings, closeProfileSettings, chooseProfileAvatar, viewProfileAvatar,
  closeAvatarCrop, applyAvatarCrop, removeProfileAvatar, toggleLocale, openSessions, openAccountSecurity, exportData,
  openNotificationSettings, refreshOpenNotificationStatus, loadNotificationPreferences, toggleSounds, checkConnection,
  nativeUpdateState, getConnectionState, releaseClientDatabases, waitForClientOperation, persistDraft, syncNativeUpdateUI,
  showComposerSaveError, openNativeUpdate, closeNativeUpdate, applyNativeUpdate, notificationsDialog, toggleDeviceNotifications,
  testDeviceNotification, switchAccount, cancelAccountSwitch, logout, renewSession, demoLogin, closeSessions, getSessionGeneration,
}) => ({
    'set-theme': (target) => {
      globalThis.TaktCustomAppearance?.clearTheme?.();
      setTheme(target.dataset.themeChoice || target.dataset.mobileThemeChoice);
    },
    'set-message-color': (target) => { setMessageColor(target.dataset.messageColorChoice); },
    'set-launcher-icon': (target) => { setLauncherIcon(target.dataset.launcherIconChoice); },
    'theme': () => {
      profilePopover.hidden = true;
      setThemePickerOpen(true);
      themeChoices.find((choice) => choice.classList.contains('is-active'))?.focus({ preventScroll: true });
    },
    'profile': (target, event) => {
      closeFloatingMenus(); togglePopover(profilePopover);
      if (!profilePopover.hidden && event?.detail === 0) profilePopover.querySelector('button')?.focus({ preventScroll: true });
    },
    'close-profile-popover': () => { profilePopover.hidden = true; },
    'clear-cache': (target) => { void clearCache(target); },
    'settings': () => {
      void refreshCacheSettingsHint();
      closeFloatingMenus(); openAppDialog(settingsDialog);
    },
    'close-settings': () => { settingsDialog.close(); },
    'install-app': () => { void installApp(); },
    'profile-settings': () => { openProfileSettings(); },
    'open-own-profile': () => { openProfileSettings(); },
    'close-profile-settings': () => { closeProfileSettings(); },
    'choose-profile-avatar': () => { chooseProfileAvatar(); },
    'view-profile-avatar': () => { viewProfileAvatar(); },
    'close-avatar-crop': () => { closeAvatarCrop(); },
    'apply-avatar-crop': () => { void applyAvatarCrop(); },
    'remove-profile-avatar': () => { void removeProfileAvatar(); },
    'language': () => { toggleLocale(); },
    'sessions': () => { void openSessions(); },
    'account-security': () => { void openAccountSecurity(); },
    'privacy': () => { openAppDialog(privacyDialog); },
    'close-privacy': () => { privacyDialog.close(); },
    'privacy-sessions': () => { privacyDialog.close(); void openSessions(); },
    'export': () => { void exportData(); },
    'notifications': () => { closeFloatingMenus(); void openNotificationSettings(); },
    'retry-notification-device': () => { void refreshOpenNotificationStatus(); },
    'retry-notification-settings': () => { void loadNotificationPreferences(); },
    'notification-sounds': () => { globalThis.TaktNotificationSounds?.open({app, openDialog: openAppDialog, tr, icon: iconMarkup, notify: showToast}); },
    'sounds': toggleSounds,
    'retry-connection': () => { void checkConnection({interactive: true}); },
    'copy-diagnostics': () => {
      const info = JSON.stringify({ web: app.dataset.release, shell: nativeUpdateState()?.installed_version || (document.documentElement.dataset.appShell === 'native' ? 'unknown' : 'browser'), platform: navigator.userAgentData?.platform || navigator.platform, connection: getConnectionState(), nativeConnection: window.taktNativeConnectionInfo || null, viewport: `${window.innerWidth}×${window.innerHeight}` }, null, 2);
      void Promise.resolve().then(() => navigator.clipboard.writeText(info)).then(() => showToast(tr('Техническая информация скопирована', 'Technical information copied'))).catch(() => showToast(tr('Не удалось скопировать информацию', 'Could not copy information')));
    },
    'retry-startup': () => {
      releaseClientDatabases(true);
      window.location.reload();
    },
    'reload-app': () => {
      if (app.classList.contains('is-updating')) return;
      const generation = getSessionGeneration();
      app.classList.add('is-updating');
      const updateButtons = [...app.querySelectorAll('[data-action="reload-app"]')];
      updateButtons.forEach(button => { button.disabled = true; button.setAttribute('aria-label', tr('Сохраняем и обновляем…', 'Saving and updating…')); });
      showToast(tr('Сохраняем черновик и обновляем приложение…', 'Saving your draft and updating…'));
      const releaseUpdateUi = () => {
        app.classList.remove('is-updating');
        updateButtons.forEach(button => { button.disabled = false; });
        syncNativeUpdateUI();
      };
      void new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve))).then(() =>
        generation === getSessionGeneration() && waitForClientOperation(persistDraft())
      ).then(() => {
        if (generation !== getSessionGeneration()) { releaseUpdateUi(); return; }
        realtime.realtimeRunning = false;
        realtime.realtimeAbort?.abort();
        window.location.reload();
      }).catch((error) => { releaseUpdateUi(); if (generation !== getSessionGeneration()) return; showComposerSaveError(error); showToast(tr('Перед обновлением нужно сохранить черновик. Нажмите «Повторить».', 'Save the draft before updating. Press Retry.')); });
    },
    'native-update': () => { openNativeUpdate(); },
    'close-native-update': () => { closeNativeUpdate(); },
    'apply-native-update': (target) => { applyNativeUpdate(target); },
    'close-notifications': () => { notificationsDialog.close(); },
    'notification-toggle': () => {
      void toggleDeviceNotifications();
    },
    'notification-test': () => { testDeviceNotification(); },
    'switch-account': () => { switchAccount(); },
    'cancel-account-switch': () => { cancelAccountSwitch(); },
    'logout': () => { logout(); },
    'renew-session': () => { void renewSession(); },
    'demo-login': () => { void demoLogin(); },
    'close-sessions': () => { closeSessions(); },
});
})();
