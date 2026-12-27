/* Browser push subscriptions and Android FCM registration. */
(() => {
'use strict';

const webOptOutKey = user => `takt.web-push.disabled.${user}`;
const webOptedOut = user => {
  try { return localStorage.getItem(webOptOutKey(user)) === 'yes'; } catch { return false; }
};
let sendCurrentOwner;
const informPushWorker = (user, previous = 0) => {
  const worker = window.navigator?.serviceWorker;
  if (!worker || document.documentElement?.dataset.appShell === 'native') return;
  // A pre-upgrade controller can ignore this message. Repeat the most recent
  // binding when the new worker takes control, including a completed logout.
  if (!sendCurrentOwner) worker.addEventListener?.('controllerchange', () => sendCurrentOwner(worker.controller));
  const send = target => {
    if (send !== sendCurrentOwner) return;
    try {
      target?.postMessage({type:'takt-push-account',user_id:Number(user),
        previous_user_id:Number(previous),disabled:Boolean(user && webOptedOut(user))});
    } catch { /* replaced between controller lookup and delivery */ }
  };
  sendCurrentOwner = send;
  if (worker.controller) send(worker.controller);
  else void worker.ready?.then(registration => send(registration.active)).catch(() => {});
};

window.TaktPushRegistration = ({
  clientRelease, requestJson, tr, nativeUpdateState, getUserId, getSessionEpoch, getDeviceId, setPushEnabled, setDeviceChannel,
}) => {
  let serviceWorkerRegistration = null;
  let registering = null;

  const waitForNotification = (operation, timeoutMs = 10000, onTimeout = () => {}) => new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(tr('Не удалось дождаться ответа. Проверьте подключение и повторите попытку.', 'No response in time. Check your connection and try again.')));
      onTimeout();
    }, timeoutMs);
    Promise.resolve(operation).then(resolve, reject).finally(() => window.clearTimeout(timer));
  });
  const requestNotificationJson = (url, options = {}) => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (options.signal?.aborted) abort();
    else options.signal?.addEventListener('abort', abort, {once:true});
    return waitForNotification(requestJson(url, { ...options, signal: controller.signal }), 10000, abort)
      .finally(() => options.signal?.removeEventListener('abort', abort));
  };

  const pushKeyBytes = (value) => {
    const source = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
    const padded = source + '='.repeat((4 - source.length % 4) % 4);
    return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
  };

  const ensureServiceWorker = async () => {
    if (!('serviceWorker' in navigator) || document.documentElement?.dataset.appShell === 'native') return null;
    if (!serviceWorkerRegistration) {
      if (!registering) {
        registering = navigator.serviceWorker.register(`/service-worker.js?v=${encodeURIComponent(clientRelease)}`,
          { scope: '/', updateViaCache:'none' }).finally(() => { registering = null; });
      }
      serviceWorkerRegistration = await registering;
    }
    return serviceWorkerRegistration;
  };
  const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const nativeNotificationInvoke = () => window.__TAURI__?.core?.invoke;
  const nativeNotificationsSupported = () => typeof nativeNotificationInvoke() === 'function';
  const nativeFcmBridge = () => window.TaktFirebasePush;
  const nativeFcmSupported = () => {
    try { return nativeFcmBridge()?.isConfigured?.() === true; } catch { return false; }
  };
  const nativeFcmCanPost = () => {
    try { return nativeFcmBridge()?.canPostNotifications?.() !== false; } catch { return false; }
  };
  const storedNativeFcmToken = () => {
    try { return localStorage.getItem('takt.native-fcm-token') || ''; } catch { return ''; }
  };
  const setStoredNativeFcmToken = (token = '') => {
    try {
      if (token) localStorage.setItem('takt.native-fcm-token', token);
      else localStorage.removeItem('takt.native-fcm-token');
    } catch {}
  };
  const requestNativeFcmToken = () => new Promise((resolve, reject) => {
    const bridge = nativeFcmBridge();
    if (!nativeFcmSupported() || typeof bridge?.requestToken !== 'function') {
      reject(new Error(tr('FCM недоступен в этой сборке', 'FCM is unavailable in this build')));
      return;
    }
    let timeout = 0;
    const finish = (event) => {
      window.clearTimeout(timeout);
      window.removeEventListener('takt-fcm-token', finish);
      const token = String(event?.detail?.token || '').trim();
      if (token) resolve(token);
      else reject(new Error(String(event?.detail?.error || tr('Не удалось получить FCM-токен', 'Could not obtain an FCM token'))));
    };
    window.addEventListener('takt-fcm-token', finish);
    timeout = window.setTimeout(() => finish({ detail: { error: tr('Firebase не ответил вовремя', 'Firebase did not respond in time') } }), 12000);
    try {
      if (bridge.requestToken() !== true) finish({ detail: { error: tr('FCM недоступен в этой сборке', 'FCM is unavailable in this build') } });
    } catch (error) {
      finish({ detail: { error: error.message } });
    }
  });
  const syncNativeFcmSubscription = async (config = null) => {
    const ownerId = getUserId();
    const ownerEpoch = getSessionEpoch(); // changes at every authenticated session boundary
    if (!ownerId) throw new Error(tr('Сначала войдите в аккаунт', 'Sign in first'));
    const pushConfig = config || await requestNotificationJson('/api/push/config');
    if (getUserId() !== ownerId || getSessionEpoch() !== ownerEpoch) return false;
    if (!pushConfig.native_android_enabled) {
      throw new Error(tr('FCM ещё не подключён на сервере', 'FCM is not configured on the server yet'));
    }
    if (!nativeFcmCanPost()) {
      throw new Error(tr('Уведомления Такта заблокированы в настройках Android', 'Takt notifications are blocked in Android settings'));
    }
    const token = await requestNativeFcmToken();
    if (getUserId() !== ownerId || getSessionEpoch() !== ownerEpoch) return false;
    const bridge = nativeFcmBridge();
    const readSync = bridge?.supportsReadSync?.() === true;
    const callAlerts = bridge?.supportsCallAlerts?.() === true;
    const registration = await requestNotificationJson('/api/push/native', {
      method: 'PUT', body: JSON.stringify({ platform: 'android', token, read_sync: readSync, ...(callAlerts && {call_alerts: true}) }),
    });
    if (getUserId() !== ownerId || getSessionEpoch() !== ownerEpoch) return false;
    // A shared phone can receive a new server binding on an account switch.
    const remembered = bridge?.rememberRegistration?.(registration.device_id || getDeviceId(), token, registration.registration_key, String(ownerId));
    if (remembered !== true) throw new Error(tr('Не удалось сохранить FCM-регистрацию', 'Could not save the FCM registration'));
    setStoredNativeFcmToken(token);
    return true;
  };
  const nativeNotificationsOptedOut = () => {
    try { return localStorage.getItem('takt.native-notifications') === 'off'; } catch { return false; }
  };
  const setNativeNotificationsOptedOut = (disabled) => {
    try { localStorage.setItem('takt.native-notifications', disabled ? 'off' : 'on'); } catch {}
  };
  const nativeNotificationPromptNeeded = () => {
    if (nativeNotificationsOptedOut()) return false;
    try {
      if (localStorage.getItem('takt.native-notification-prompted-v2') === 'yes') return false;
      localStorage.setItem('takt.native-notification-prompted-v2', 'yes');
      return true;
    } catch { return false; }
  };
  const nativeNotificationPermission = async (interactive = false) => {
    // 0.8.4 and older execute these plugin calls on the native UI thread.
    // A JS timeout cannot unblock that thread: never enter the broken command.
    const installed = nativeUpdateState()?.installed_version;
    if (nativeFcmSupported() && (!installed || /^0\.8\.[0-4]$/.test(installed))) {
      if (storedNativeFcmToken()) return 'granted';
      if (interactive) throw new Error(tr('Обновите приложение до 0.8.5, чтобы включить уведомления.', 'Update the app to 0.8.5 to enable notifications.'));
      return 'default';
    }
    const invoke = nativeNotificationInvoke();
    if (typeof invoke !== 'function') return 'unsupported';
    // Android's plugin leaves requestPermissions unresolved when permission
    // is already granted. Disabling in Takt does not revoke that OS permission.
    const permission = await waitForNotification(invoke('native_notification_permission'));
    if (!interactive || permission === 'granted') return permission;
    if (permission === 'denied' && globalThis.document?.documentElement?.dataset?.nativePlatform === 'macos') {
      throw new Error(tr('Разрешите уведомления для Такта в системных настройках macOS → Уведомления.',
        'Allow Takt in macOS System Settings → Notifications.'));
    }
    return waitForNotification(invoke('request_native_notification_permission'), 60000);
  };
  const pushKeyMatches = (subscription, publicKey) => {
    const current = subscription?.options?.applicationServerKey;
    if (!current) return true;
    const expected = pushKeyBytes(publicKey);
    const actual = new Uint8Array(current);
    return actual.length === expected.length && actual.every((byte, index) => byte === expected[index]);
  };

  const currentPushSubscription = async () => {
    if (!pushSupported() || webOptedOut(getUserId())) return null;
    if (!serviceWorkerRegistration) serviceWorkerRegistration = await waitForNotification(navigator.serviceWorker.getRegistration('/')) || await waitForNotification(ensureServiceWorker());
    return waitForNotification(serviceWorkerRegistration?.pushManager.getSubscription() || null);
  };

  const syncPushSubscription = async (interactive = false) => {
    if (!nativeNotificationsSupported() && document.documentElement.dataset.appShell === 'native') {
      if (interactive) throw new Error(tr('Для уведомлений Windows установите новую версию приложения со страницы загрузки.', 'Install the latest app from Downloads to use Windows notifications.'));
      return false;
    }
    if (nativeNotificationsSupported()) {
      if (!interactive && nativeNotificationsOptedOut()) return false;
      const owner = getUserId(), epoch = getSessionEpoch();
      if (!owner) return false;
      const current = () => getUserId() === owner && getSessionEpoch() === epoch;
      const permission = await nativeNotificationPermission(interactive);
      if (!current()) return false;
      if (permission !== 'granted') {
        if (interactive) throw new Error(tr('Разрешение на уведомления не выдано', 'Notification permission was not granted'));
        return false;
      }
      if (nativeFcmSupported()) {
        if (!nativeFcmCanPost()) {
          if (interactive) throw new Error(tr('Уведомления Такта заблокированы в настройках Android', 'Takt notifications are blocked in Android settings'));
          return false;
        }
        if (await syncNativeFcmSubscription() === false || !current()) return false;
        setDeviceChannel('fcm');
      } else setDeviceChannel('native');
      setNativeNotificationsOptedOut(false);
      setPushEnabled(true);
      return true;
    }
    if (!pushSupported()) {
      if (interactive) throw new Error(tr('Фоновые уведомления не поддерживаются этим браузером', 'Background notifications are not supported by this browser'));
      return false;
    }
    const user = getUserId(), epoch = getSessionEpoch();
    const current = () => user && getUserId() === user && getSessionEpoch() === epoch && (interactive || !webOptedOut(user));
    if (!current()) return false;
    // iOS Home Screen apps require permission to be requested within the
    // original user gesture, before a network round trip loses activation.
    let permission = Notification.permission;
    if (interactive && permission === 'default') permission = await waitForNotification(Notification.requestPermission(), 60000);
    if (!current()) return false;
    if (permission !== 'granted') {
      if (interactive) throw new Error(tr('Разрешение на уведомления не выдано', 'Notification permission was not granted'));
      return false;
    }
    const config = await requestNotificationJson('/api/push/config');
    if (!current()) return false;
    if (!config.enabled || !config.public_key) {
      if (interactive) throw new Error(tr('Фоновые уведомления ещё не подключены на сервере', 'Background notifications are not configured on the server yet'));
      return false;
    }
    if (!serviceWorkerRegistration) serviceWorkerRegistration = await waitForNotification(ensureServiceWorker());
    await waitForNotification(navigator.serviceWorker.ready);
    let subscription = await waitForNotification(serviceWorkerRegistration.pushManager.getSubscription());
    if (!current()) return false;
    if (subscription && !pushKeyMatches(subscription, config.public_key)) {
      await requestNotificationJson('/api/push/subscription', {
        method: 'DELETE', body: JSON.stringify({ endpoint: subscription.endpoint }),
      }).catch(() => {});
      if (!current()) return false;
      await waitForNotification(subscription.unsubscribe());
      subscription = null;
    }
    if (!current()) return false;
    if (!subscription) {
      subscription = await waitForNotification(serviceWorkerRegistration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: pushKeyBytes(config.public_key),
      }));
    }
    if (!current()) return false;
    await requestNotificationJson('/api/push/subscription', {
      method: 'PUT',
      body: JSON.stringify({ subscription: subscription.toJSON() }),
    });
    if (!current()) return false;
    if (interactive) { try { localStorage.removeItem(webOptOutKey(user)); } catch {} }
    informPushWorker(user);
    setPushEnabled(true);
    return true;
  };

  const disablePushSubscription = async () => {
    const user = getUserId(), epoch = getSessionEpoch();
    if (!user) return;
    const current = () => user === getUserId() && epoch === getSessionEpoch();
    if (nativeNotificationsSupported()) {
      if (nativeFcmSupported()) {
        await requestNotificationJson('/api/push/native', { method: 'DELETE', body: JSON.stringify({}) });
        // The Android binding and opt-out storage are shared across logins.
        if (!current()) return;
        nativeFcmBridge()?.clearRegistration?.();
        setStoredNativeFcmToken('');
      }
      setNativeNotificationsOptedOut(true);
      setPushEnabled(false);
      return;
    }
    const subscription = await currentPushSubscription();
    if (!current()) return;
    if (subscription) {
      await requestNotificationJson('/api/push/subscription', {
        method: 'DELETE', body: JSON.stringify({ endpoint: subscription.endpoint }),
      });
      if (!current()) return;
    }
    try { localStorage.setItem(webOptOutKey(user), 'yes'); } catch {}
    informPushWorker(0, user);
    setPushEnabled(false);
    // Server revocation and the local opt-out remain authoritative even if
    // the browser has lost its connection to the push service.
    if (subscription) await waitForNotification(subscription.unsubscribe()).catch(() => {});
  };

  return {
    waitForNotification, requestNotificationJson, ensureServiceWorker, pushSupported,
    nativeNotificationInvoke, nativeNotificationsSupported, nativeFcmBridge, nativeFcmSupported, nativeFcmCanPost,
    storedNativeFcmToken, setStoredNativeFcmToken, nativeNotificationsOptedOut, nativeNotificationPromptNeeded,
    nativeNotificationPermission, pushKeyMatches, currentPushSubscription, syncPushSubscription, disablePushSubscription,
  };
};
window.TaktPushRegistration.setAccount = informPushWorker;
})();
