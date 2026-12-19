/* Native popup delivery, portrait conversion and platform sound commands. */
(() => {
'use strict';

// This setting applies to the device, like the native notification sound.
// A single stored value also controls Android FCM when the WebView is idle.
window.TaktForegroundAlerts = ({app, packagedDesktop, packagedMac, packagedAndroid, nativeFcmBridge, tr, showToast}) => {
  if (packagedMac) return () => true;
  const input = app.querySelector('[data-quiet-foreground]');
  const bridge = packagedAndroid ? nativeFcmBridge() : null;
  const key = 'takt.notifications.quietForeground';
  if (!input || (!packagedDesktop && !(bridge?.getQuietForeground && bridge?.setQuietForeground))) return () => false;
  let quiet = false;
  try {
    quiet = bridge ? bridge.getQuietForeground() === true : localStorage.getItem(key) === 'true';
  } catch { return () => false; }
  input.checked = quiet;
  input.closest('label').hidden = false;
  input.addEventListener('change', () => {
    try {
      if (bridge) {
        if (bridge.setQuietForeground(input.checked) !== true) throw new Error('Native preference unavailable');
      } else localStorage.setItem(key, String(input.checked));
      quiet = input.checked;
    } catch {
      input.checked = quiet;
      showToast(tr('Не получилось изменить уведомления на этом устройстве', 'Could not change notifications on this device'));
    }
  });
  return () => quiet;
};

window.TaktNativeNotifications = ({
  packagedDesktop, packagedMac, getSoundsEnabled, nativeNotificationInvoke, nativeNotificationsSupported,
  nativeFcmSupported, nativeUpdateState, nativeNotificationsOptedOut, nativeNotificationPermission,
  waitForNotification, showToast, playSound, tr,
}) => {
  const nativeNotificationAvatar = async (avatarUrl) => {
    if (!avatarUrl) return '';
    const cache = nativeNotificationAvatar.requests || (nativeNotificationAvatar.requests = new Map());
    const key = `${packagedMac ? 'mac' : 'native'}:${avatarUrl}`;
    const existing = cache.get(key);
    if (existing && existing.expires > Date.now()) return existing.promise;
    const promise = (async () => {
      // Reuse a decoded portrait already shown in the app. Native protected
      // images can use blob URLs, so another network request is unnecessary.
      if (packagedDesktop && !packagedMac) {
        const nodes = document.querySelectorAll?.('[data-avatar-value]') || [];
        const node = [...nodes].find(node => node.dataset.avatarValue === avatarUrl && node.dataset.avatarState === 'visible');
        const image = node?.querySelector('img');
        if (image?.complete && image.naturalWidth > 0) {
          try {
            const canvas = document.createElement('canvas'); canvas.width = canvas.height = 192;
            const context = canvas.getContext('2d');
            const size = Math.min(image.naturalWidth, image.naturalHeight);
            if (context) {
              context.drawImage(image, (image.naturalWidth - size) / 2, (image.naturalHeight - size) / 2, size, size, 0, 0, 192, 192);
              return canvas.toDataURL('image/png');
            }
          } catch { /* Cross-origin portraits retain the authenticated fetch path. */ }
        }
      }
      const response = await fetch(avatarUrl, { cache: 'force-cache' });
      if (!response.ok) return '';
      const blob = await response.blob();
      if (!blob.type.startsWith('image/') || blob.size > 768 * 1024) return '';
      const avatar = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => resolve('');
        reader.readAsDataURL(blob);
      });
      if (!avatar) return '';
      // Windows toast images do not support WebP. Keep JPEG/PNG untouched;
      // normalize other browser-decodable portraits before passing them to OS.
      const windowsPortrait = packagedDesktop && !packagedMac && !/^image\/(png|jpeg)$/i.test(blob.type);
      if (!packagedMac && !windowsPortrait) return avatar;
      const loadImage = (source) => new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = reject;
        image.src = source;
      });
      const [portrait, takt] = await Promise.all([
        loadImage(avatar),
        packagedMac ? loadImage('/static/icons/favicon.svg') : null,
      ]);
      const canvas = document.createElement('canvas');
      canvas.width = 192;
      canvas.height = 192;
      const context = canvas.getContext('2d');
      if (!context) return windowsPortrait ? '' : avatar;
      const sourceSize = Math.min(portrait.naturalWidth, portrait.naturalHeight);
      const sourceX = (portrait.naturalWidth - sourceSize) / 2;
      const sourceY = (portrait.naturalHeight - sourceSize) / 2;
      if (windowsPortrait) {
        context.drawImage(portrait, sourceX, sourceY, sourceSize, sourceSize, 0, 0, 192, 192);
        return canvas.toDataURL('image/png');
      }
      context.save();
      context.beginPath();
      context.arc(92, 92, 84, 0, Math.PI * 2);
      context.clip();
      context.drawImage(portrait, sourceX, sourceY, sourceSize, sourceSize, 8, 8, 168, 168);
      context.restore();
      context.beginPath();
      context.arc(150, 150, 37, 0, Math.PI * 2);
      context.fillStyle = '#f7f7fb';
      context.fill();
      context.lineWidth = 6;
      context.strokeStyle = '#ffffff';
      context.stroke();
      context.drawImage(takt, 123, 123, 54, 54);
      return canvas.toDataURL('image/png');
    })();
    const entry = { promise, expires: Date.now() + 60000 };
    cache.delete(key); cache.set(key, entry);
    while (cache.size > 24) cache.delete(cache.keys().next().value);
    const discard = () => { if (cache.get(key) === entry) cache.delete(key); };
    promise.then(value => { if (!value) discard(); else entry.expires = Date.now() + 10 * 60000; }, discard);
    return promise;
  };
  const desktopNativeSoundSupported = () => packagedDesktop
    && nativeNotificationsSupported() && !nativeFcmSupported();
  const playNativeNotificationSound = async () => {
    if (!getSoundsEnabled() || !desktopNativeSoundSupported()) return false;
    await waitForNotification(nativeNotificationInvoke()('play_native_notification_sound', {tone: globalThis.TaktNotificationSounds?.selected() || 'classic'}));
    return true;
  };
  const boundedNativeNotificationAvatar = async (avatarUrl, timeoutMs = 1200) => {
    let timeout = 0;
    try {
      return await Promise.race([
        nativeNotificationAvatar(avatarUrl).catch(() => ''),
        new Promise((resolve) => { timeout = window.setTimeout(() => resolve(''), timeoutMs); }),
      ]);
    } finally {
      if (timeout) window.clearTimeout(timeout);
    }
  };
  const showNativeNotification = async (title, body, avatarUrl = '', chatId = 0, withSound = true,
    deliveryAllowed = () => true) => {
    const installed = nativeUpdateState()?.installed_version;
    if (nativeFcmSupported() && (!installed || /^0\.8\.[0-4]$/.test(installed))) return false;
    const invoke = nativeNotificationInvoke();
    if (typeof invoke !== 'function' || nativeNotificationsOptedOut() || !deliveryAllowed()) return false;
    const permission = await nativeNotificationPermission(false);
    if (permission !== 'granted' || nativeNotificationsOptedOut() || !deliveryAllowed()) return false;
    // A slow or unavailable avatar endpoint must never hold the notification
    // itself. The original request remains cached for the next notification.
    const avatar = packagedDesktop
      ? await boundedNativeNotificationAvatar(avatarUrl)
      : await nativeNotificationAvatar(avatarUrl).catch(() => '');
    // Settings or the active account can change while permission/portrait I/O
    // is pending. Recheck immediately before handing the popup to the OS.
    if (nativeNotificationsOptedOut() || !deliveryAllowed()) return false;
    // Native JSON rejects lone UTF-16 surrogates. Slice Unicode code points,
    // not code units, and repair already-malformed input only in this copy.
    const notificationText = (value, fallback, limit) => Array.from(String(value || fallback),
      (character) => /[\ud800-\udfff]/u.test(character) ? '\ufffd' : character).slice(0, limit).join('');
    const notificationTitle = notificationText(title, tr('Такт', 'Takt'), 120);
    const notificationBody = notificationText(body, tr('Новое сообщение', 'New message'), 500);
    const showVisibleFallback = () => {
      if (deliveryAllowed() && !nativeNotificationsOptedOut() && packagedDesktop && !packagedMac && !document.hidden) {
        showToast(`${notificationTitle}: ${notificationBody}`);
      }
    };
    let systemPopup;
    try {
      for (let attempt = 0; ; attempt += 1) {
        if (nativeNotificationsOptedOut() || !deliveryAllowed()) return false;
        try {
          systemPopup = await waitForNotification(invoke('show_native_notification', {
            title: notificationTitle,
            body: notificationBody,
            avatar,
            sound: getSoundsEnabled() && withSound,
            tone: globalThis.TaktNotificationSounds?.selected() || 'classic',
            chatId: Number(chatId) || null,
          }));
          break;
        } catch (error) {
          // Only the new Windows shell can confirm the post itself failed.
          // A timeout or a legacy error may follow a successful toast: do not
          // replay those or a separate audio failure as a second notification.
          if (!packagedDesktop || packagedMac || attempt >= 2
              || !String(error).includes('notification-show-failed:')) throw error;
          await new Promise((resolve) => window.setTimeout(resolve, attempt === 0 ? 250 : 1000));
        }
      }
    } catch (error) {
      // A failed OS notification must not leave the visible app with sound only.
      // Keep the error for the test button and the caller's existing audio path.
      showVisibleFallback();
      throw error;
    }
    // Windows can accept a toast into its history while suppressing the popup
    // because our own foreground window is considered busy. Keep the system
    // notification and its single sound, but make the message visible here too.
    // Older shells return null: only an explicit fallback request is actionable.
    // The native result already checks our foreground window. WebView focus
    // can lag behind the OS window and must not veto its fallback request.
    if (systemPopup === false || systemPopup?.systemPopup === false) showVisibleFallback();
    if (systemPopup?.soundFailed && getSoundsEnabled() && withSound
        && !nativeNotificationsOptedOut() && deliveryAllowed()) playSound('incoming');
    return true;
  };
  const requireNotificationTestDelivery = async (operation) => {
    const delivered = await operation;
    if (delivered === false) throw new Error(tr('Тестовое уведомление не было отправлено', 'The test notification was not sent'));
    return true;
  };
  return {
    desktopNativeSoundSupported, playNativeNotificationSound,
    showNativeNotification, requireNotificationTestDelivery,
  };
};
})();
