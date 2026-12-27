(() => {
'use strict';

window.TaktNotificationPreferences = ({
  app, tr, getChatId, getSessionGeneration, notificationDevice, profilePopover, notificationsDialog, notificationStatus, notificationStatusTitle,
  notificationStatusCopy, notificationToggle, notificationTest, notificationSettingsForm, quietEnabled, quietHours,
  quietStart, quietEnd, notificationTimezone, chatNotificationSettings, chatNotificationTitle, chatNotificationMode, openAppDialog,
  showToast, requestNotificationJson, nativeNotificationsSupported, nativeFcmSupported, nativeFcmCanPost, nativeNotificationPermission,
  storedNativeFcmToken, nativeNotificationsOptedOut, pushSupported, currentPushSubscription, pushKeyMatches, disablePushSubscription,
  syncPushSubscription, requireNotificationTestDelivery, showNativeNotification, applyChatNotificationMode,
}) => {
  let notificationPreferences = null;
  let notificationDeviceState = 'loading';
  const renderNotificationDeviceState = (state) => {
    notificationDeviceState = state;
    notificationStatus.dataset.state = state;
    const copy = {
      loading: [tr('Проверяем это устройство…', 'Checking this device…'), tr('Проверяем разрешение на уведомления.', 'Checking notification permission.')],
      enabled: [tr('Включены на этом устройстве', 'Enabled on this device'), notificationDevice.channel === 'native'
        ? tr('Уведомления приходят из других чатов и при свёрнутом окне. Для этого оставьте Такт запущенным.', 'Keep Takt running for alerts from other chats and while minimized.')
        : notificationDevice.channel === 'fcm'
          ? tr('FCM доставит сообщение, даже когда Android выгрузил приложение.', 'FCM can deliver messages after Android removes the app from memory.')
        : tr('Сообщения придут, даже когда вкладка Такта закрыта.', 'Messages can arrive even when the Takt tab is closed.')],
      disabled: [tr('Выключены в Такте', 'Disabled in Takt'), tr('Нажмите «Включить», чтобы получать уведомления на этом устройстве.', 'Choose Enable to get notifications on this device.')],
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

  // Startup registration and manual changes must not overwrite each other.
  let notificationOperation = Promise.resolve();
  const runNotificationOperation = (operation) => {
    // A toggle can sit behind an OS permission prompt through logout.
    // Take ownership when it is queued, before a different session starts.
    const owner = getSessionGeneration();
    const run = () => owner === getSessionGeneration() ? operation() : false;
    const pending = notificationOperation.then(run, run);
    notificationOperation = pending.catch(() => {});
    return pending;
  };
  let notificationToggleBusy = null;
  const toggleDeviceNotifications = async () => {
    if (notificationToggleBusy || !['enabled', 'disabled'].includes(notificationDeviceState)) return;
    const previousState = notificationDeviceState;
    ++notificationDeviceRequest;
    const toggle = {owner: getSessionGeneration()};
    notificationToggleBusy = toggle;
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
      if (toggle.owner !== getSessionGeneration()) return;
      failureMessage = error.message;
      showToast(error.message);
    } finally {
      if (notificationToggleBusy === toggle) notificationToggleBusy = null;
      if (toggle.owner === getSessionGeneration()) {
        renderNotificationDeviceState(resultState);
        if (failureMessage) notificationStatusCopy.textContent = failureMessage;
      }
    }
  };

  const refreshNotificationDeviceState = async (config = null, isCurrent = () => true) => {
    if (nativeNotificationsSupported()) {
      const pushConfig = config || await requestNotificationJson('/api/push/config');
      if (!isCurrent()) return;
      notificationDevice.channel = nativeFcmSupported() ? 'fcm' : 'native';
      if (nativeFcmSupported() && !pushConfig.native_android_enabled) {
        notificationDevice.enabled = false;
        renderNotificationDeviceState('unavailable');
        return;
      }
      const permission = await nativeNotificationPermission(false);
      if (!isCurrent()) return;
      if (permission === 'denied') { notificationDevice.enabled = false; renderNotificationDeviceState('denied'); return; }
      if (nativeFcmSupported() && !nativeFcmCanPost()) {
        notificationDevice.enabled = false;
        renderNotificationDeviceState('denied');
        return;
      }
      const registered = !nativeFcmSupported() || Boolean(storedNativeFcmToken());
      const enabled = permission === 'granted' && !nativeNotificationsOptedOut() && registered;
      notificationDevice.enabled = enabled;
      renderNotificationDeviceState(enabled ? 'enabled' : 'disabled');
      return;
    }
    if (document.documentElement.dataset.appShell === 'native') {
      notificationDevice.enabled = false;
      renderNotificationDeviceState('unsupported');
      notificationStatusCopy.textContent = tr('Эта оболочка не предоставляет системные уведомления. Установите новую версию приложения со страницы загрузки.', 'This shell has no native notification bridge. Install the latest app from Downloads.');
      return;
    }
    notificationDevice.channel = 'web';
    if (!pushSupported()) { notificationDevice.enabled = false; renderNotificationDeviceState('unsupported'); return; }
    const pushConfig = config || await requestNotificationJson('/api/push/config');
    if (!isCurrent()) return;
    if (!pushConfig.enabled || !pushConfig.public_key) { notificationDevice.enabled = false; renderNotificationDeviceState('unavailable'); return; }
    if (Notification.permission === 'denied') { notificationDevice.enabled = false; renderNotificationDeviceState('denied'); return; }
    const subscription = await currentPushSubscription();
    if (!isCurrent()) return;
    const enabled = Boolean(subscription && pushKeyMatches(subscription, pushConfig.public_key));
    notificationDevice.enabled = enabled;
    renderNotificationDeviceState(enabled ? 'enabled' : 'disabled');
  };

  let notificationSettingsRequest = 0;
  let notificationDeviceRequest = 0;
  let notificationPreferencesReady = false;
  let notificationSettingsChatId = null;
  const readPreferences = (chatId, signal) => requestNotificationJson(
    `/api/notifications/settings${chatId ? `?chat_id=${chatId}` : ''}`, {signal});
  const loadNotificationPreferences = async (initial) => {
    const generation = ++notificationSettingsRequest;
    notificationPreferencesReady = false;
    const status = notificationSettingsForm.querySelector('[data-notification-settings-status]');
    const retry = notificationSettingsForm.querySelector('[data-action="retry-notification-settings"]');
    const submit = notificationSettingsForm.querySelector('[data-save-notification-settings]');
    submit.disabled = true;
    notificationSettingsForm.querySelectorAll('fieldset').forEach((field) => { field.disabled = true; });
    status.textContent = initial ? '' : tr('Загружаем настройки…', 'Loading settings…');
    retry.textContent = tr('Повторить загрузку настроек', 'Retry loading settings');
    retry.hidden = true;
    try {
      if (initial?.status === 'rejected') throw initial.reason;
      const preferences = initial?.value || await readPreferences(notificationSettingsChatId);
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

  const openNotificationSettings = async (initial) => {
    profilePopover.hidden = true;
    const owner = getSessionGeneration();
    if (notificationToggleBusy?.owner !== owner) notificationToggleBusy = null;
    if (notificationToggleBusy) { if (!notificationsDialog.open) openAppDialog(notificationsDialog); return; }
    const generation = ++notificationDeviceRequest;
    const current = () => generation === notificationDeviceRequest && owner === getSessionGeneration();
    notificationSettingsChatId = getChatId();
    renderNotificationDeviceState('loading');
    if (!notificationsDialog.open) openAppDialog(notificationsDialog);
    void loadNotificationPreferences(initial?.preferences);
    try {
      if (initial?.config.status === 'rejected') throw initial.config.reason;
      await refreshNotificationDeviceState(initial?.config.value, current);
    } catch (error) {
      if (!current()) return;
      renderNotificationDeviceState('error');
      notificationStatusCopy.textContent = error.message;
    }
  };

  openNotificationSettings.prepare = async signal => {
    const supported = nativeNotificationsSupported() ||
      (document.documentElement.dataset.appShell !== 'native' && pushSupported());
    // Independent failures: a push configuration error must not block quiet hours.
    const [preferences, config] = await Promise.allSettled([
      readPreferences(getChatId(), signal), supported ? requestNotificationJson('/api/push/config', {signal}) : null,
    ]);
    return {preferences, config};
  };
  let notificationRefreshPending = false;
  const refreshOpenNotificationStatus = async () => {
    if (!notificationsDialog.open || notificationToggleBusy || notificationRefreshPending) return;
    notificationRefreshPending = true;
    const generation = ++notificationDeviceRequest;
    const owner = getSessionGeneration();
    const current = () => generation === notificationDeviceRequest && owner === getSessionGeneration() && notificationsDialog.open && !notificationToggleBusy;
    try { await runNotificationOperation(() => refreshNotificationDeviceState(null, current)); }
    catch (error) { if (current()) { renderNotificationDeviceState('error'); notificationStatusCopy.textContent = error.message; } }
    finally { notificationRefreshPending = false; }
  };

  const testDeviceNotification = () => {
    notificationTest.disabled = true;
    const operation = nativeFcmSupported()
      ? requestNotificationJson('/api/push/native/test', { method: 'POST', body: JSON.stringify({}) })
      : nativeNotificationsSupported()
        ? showNativeNotification(tr('Такт', 'Takt'), tr('Тестовое уведомление работает', 'Test notification works'))
      : currentPushSubscription().then((subscription) => requestNotificationJson('/api/push/test', {
        method: 'POST', body: JSON.stringify({ endpoint: subscription?.endpoint || '' }),
      }));
    void requireNotificationTestDelivery(operation).then(() => showToast(tr('Тестовое уведомление отправлено', 'Test notification sent'), { tone: 'success' }))
      .catch((error) => showToast(error.message)).finally(() => { notificationTest.disabled = notificationDeviceState !== 'enabled'; });
  };

  const bindNotificationSettings = () => {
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
  };

  return { renderNotificationDeviceState, runNotificationOperation, toggleDeviceNotifications, testDeviceNotification,
    loadNotificationPreferences, openNotificationSettings, refreshOpenNotificationStatus, bindNotificationSettings };
};
})();
