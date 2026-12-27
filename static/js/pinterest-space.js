(() => {
'use strict';

window.TaktPinterestSpace = ({
  app, packagedMac, pinterestEntry, profilePopover, messageInput, messageTextLimit,
  getState, getChatId, getSessionGeneration, syncNavigationSemantics, navigateToChat, make, makeAvatar, openAppDialog,
  messageTextLength, scheduleDraftSave, tr, showToast,
}) => {
  const shell = app.querySelector('.app-shell');
  const pinterestSpace = app.querySelector('[data-pinterest-space]');
  const pinterestSurface = app.querySelector('[data-pinterest-surface]');
  const pinterestShareDialog = app.querySelector('[data-pinterest-share-dialog]');
  const pinterestShareList = app.querySelector('[data-pinterest-share-list]');
  const pinterestStatus = app.querySelector('[data-pinterest-status]');
  const pinterestError = app.querySelector('[data-pinterest-error]');
  const pinInput = app.querySelector('[data-pinterest-url]');
  let embedded = false;
  let pinterestOwner = null;
  let pendingShare = null;
  let pinterestActive = false;
  let pinterestReady = false;
  let pinterestSurfaceQueue = Promise.resolve();
  let pinterestSurfaceKey = '';
  const getUserId = () => Number(getState()?.current_user?.id || 0);
  const ownsPinterestSession = (owner = pinterestOwner) => Boolean(owner && owner.userId === getUserId() && owner.generation === getSessionGeneration());

  const pinterestRect = () => {
    const rect = pinterestSurface.getBoundingClientRect();
    return {x: rect.x, y: rect.y, width: rect.width, height: rect.height, viewportWidth: innerWidth, viewportHeight: innerHeight};
  };
  const syncPinterestSurface = () => {
    if (!packagedMac) return;
    if (pinterestOwner && !ownsPinterestSession()) { resetPinterestSession(); return; }
    if (!pinterestReady) return;
    const visible = pinterestActive && embedded && !document.querySelector('dialog[open]') && profilePopover.hidden;
    const rect = visible ? pinterestRect() : null;
    const action = visible ? 'show' : pinterestActive && embedded ? 'hide' : 'leave';
    // Temporary modal hiding and leaving the section have different native
    // lifecycles, even though both have no surface rectangle.
    const request = {action, rect, ...pinterestOwner};
    const key = JSON.stringify(request);
    if (key === pinterestSurfaceKey) return;
    pinterestSurfaceKey = key;
    pinterestSurfaceQueue = pinterestSurfaceQueue.catch(() => {}).then(async () => {
      // Discard stale resize/show requests after returning to chat or opening a modal.
      if (pinterestSurfaceKey !== key && action !== 'leave') return;
      await window.__TAURI__.core.invoke('pinterest_control', request);
    }).catch(error => {
      if (pinterestSurfaceKey === key) { pinterestSurfaceKey = ''; pinterestStatus.textContent = String(error); }
    });
  };
  const closePinterestSpace = () => {
    pinterestActive = false;
    embedded = false;
    pinInput.value = '';
    pinterestSpace.hidden = true;
    shell.classList.remove('is-pinterest-open');
    pinterestEntry.classList.remove('is-active');
    syncNavigationSemantics();
    syncPinterestSurface();
  };
  const resetPinterestSession = () => {
    if (!packagedMac || !pinterestOwner) return;
    const owner = pinterestOwner;
    const retire = pinterestReady;
    pinterestOwner = null;
    pinterestReady = false;
    pinterestSurfaceKey = '';
    pendingShare = null;
    if (pinterestShareDialog.open) pinterestShareDialog.close();
    pinterestShareList.replaceChildren();
    if (pinterestActive) closePinterestSpace();
    if (retire) pinterestSurfaceQueue = pinterestSurfaceQueue.catch(() => {}).then(() =>
      window.__TAURI__.core.invoke('pinterest_control', {action: 'reset', rect: null, ...owner})).catch(() => {});
  };
  const openPinterestSpace = () => {
    if (!packagedMac) return;
    if (!getUserId()) {
      resetPinterestSession();
      showToast(tr('Дождитесь подтверждения входа', 'Wait for the sign-in check to finish'));
      return;
    }
    if (pinterestOwner && !ownsPinterestSession()) resetPinterestSession();
    pinterestOwner = {userId: getUserId(), generation: getSessionGeneration()};
    pendingShare = null;
    pinterestActive = true;
    pinterestSpace.hidden = false;
    shell.classList.add('is-pinterest-open');
    pinterestEntry.classList.add('is-active');
    syncNavigationSemantics();
    pinterestError.textContent = '';
    embedded = false;
    pinterestSpace.classList.add('is-pin-launcher');
    pinterestStatus.textContent = 'pinterest.com';
    syncPinterestSurface();
  };
  const openEmbedded = async (target) => {
    if (!pinterestActive || embedded || !ownsPinterestSession()) return;
    const owner = pinterestOwner;
    embedded = true;
    pinterestSpace.classList.remove('is-pin-launcher');
    pinterestStatus.textContent = pinterestReady ? 'pinterest.com' : tr('Загрузка…', 'Loading…');
    target.disabled = true;
    try {
      // Serialize opens with leave/reset so an old child can never replace a new one.
      const opening = pinterestSurfaceQueue.catch(() => {}).then(async () => {
        if (owner !== pinterestOwner || !embedded || !ownsPinterestSession(owner)) return;
        await window.__TAURI__.core.invoke('pinterest_open', {rect: pinterestRect(), ...owner});
        if (owner !== pinterestOwner || !ownsPinterestSession(owner)) {
          await window.__TAURI__.core.invoke('pinterest_control', {action: 'reset', rect: null, ...owner});
          return;
        }
        pinterestReady = true;
        pinterestSurfaceKey = '';
        syncPinterestSurface();
      });
      pinterestSurfaceQueue = opening;
      await opening;
    } catch (error) {
      if (owner === pinterestOwner && pinterestActive && embedded && ownsPinterestSession()) {
        openPinterestSpace();
        pinterestError.textContent = String(error);
      }
    }
    finally { target.disabled = false; }
  };
  const pinterestPinUrl = (value) => {
    try {
      const url = new URL(String(value));
      if (url.protocol !== 'https:' || !/^(?:[a-z]{2}|www)\.pinterest\.com$/.test(url.hostname) || url.port || url.username || url.password || !/^\/pin\/\d{1,40}\/?$/.test(url.pathname)) return '';
      return `https://www.pinterest.com/pin/${url.pathname.split('/')[2]}/`;
    } catch { return ''; }
  };
  const pinterestDraftText = (body, url) => `${body}${body && !body.endsWith('\n') ? '\n' : ''}${url}`;
  const destinationKey = chat => {
    if (!chat || chat.read_only || chat.feed_key || chat.peer_deleted || chat.current_role === 'restricted'
      || (chat.kind === 'direct' && (chat.blocked_by_me || chat.blocked_me))) return null;
    return JSON.stringify([Number(chat.id), chat.kind, Number(chat.peer_user_id || 0),
      Number(chat.events_after || 0), Number(chat.history_after || 0)]);
  };
  const openPinterestShare = async (value) => {
    const url = pinterestPinUrl(value);
    if (!url || !packagedMac || !pinterestActive || !ownsPinterestSession()) return;
    const share = { url, destinations: new Map(), ...pinterestOwner };
    pendingShare = share;
    const fromEmbedded = embedded;
    closePinterestSpace();
    if (fromEmbedded) await pinterestSurfaceQueue;
    if (pendingShare !== share || !ownsPinterestSession(share)) return;
    const buttons = [];
    for (const chat of getState().chats || []) {
      if (chat.read_only || chat.feed_key) continue;
      const button = make('button', 'forward-chat');
      button.type = 'button'; button.dataset.pinterestChatId = chat.id;
      const destination = destinationKey(chat);
      button.disabled = !destination;
      if (destination) share.destinations.set(Number(chat.id), destination);
      const peerId = chat.kind === 'direct' && !chat.saved ? chat.peer_user_id : 0;
      button.append(makeAvatar(`avatar avatar-${chat.accent || 'blue'}`, chat.avatar, chat.title, peerId), make('strong', '', chat.title));
      buttons.push(button);
    }
    if (!buttons.length) buttons.push(make('p', '', tr('Сначала создайте чат', 'Create a chat first')));
    pinterestShareList.replaceChildren(...buttons);
    openAppDialog(pinterestShareDialog);
  };
  const closePinterestShare = () => { pendingShare = null; pinterestShareDialog.close(); };

  const addPinterestToDraft = async (chatId) => {
    const share = pendingShare;
    if (!share || share.adding || !ownsPinterestSession(share)) return;
    const destination = share.destinations.get(chatId);
    const currentDestination = () => destinationKey(getState()?.chats?.find(item => Number(item.id) === chatId));
    if (!destination || currentDestination() !== destination) return;
    share.adding = true;
    const enabled = [...pinterestShareList.querySelectorAll('button:not(:disabled)')];
    enabled.forEach(button => { button.disabled = true; });
    try {
      const result = await navigateToChat(chatId);
      if (Number(getChatId()) !== chatId || pendingShare !== share || !ownsPinterestSession(share)) return;
      if (destinationKey(result?.chat) !== destination || currentDestination() !== destination) {
        showToast(tr('Не удалось добавить пин. Откройте список чатов заново.', 'Could not add the pin. Open the chat list again.'));
        return;
      }
      const body = pinterestDraftText(messageInput.value, share.url);
      if (messageTextLength(body) > messageTextLimit) throw new Error(tr('В черновике недостаточно места для ссылки', 'Not enough room for the link in this draft'));
      messageInput.value = body;
      messageInput.dispatchEvent(new Event('input'));
      scheduleDraftSave();
      closePinterestShare();
      messageInput.focus();
      showToast(tr('Пин добавлен в черновик — отправьте, когда будете готовы', 'Pin added to draft — send when ready'));
    } catch (error) {
      if (pendingShare === share && ownsPinterestSession(share)) showToast(error.message);
    } finally {
      share.adding = false;
      enabled.forEach(button => { button.disabled = false; });
    }
  };

  const toolbarActions = new Set(['pinterest-back', 'pinterest-forward', 'pinterest-reload', 'pinterest-external', 'pinterest-share']);
  const handlePinterestAction = (action, target) => {
    if (!packagedMac) return false;
    if (action === 'pinterest-close' || (action === 'pinterest-open' && pinterestActive)) {
      closePinterestSpace(); pinterestEntry.focus(); return true;
    }
    if (action === 'pinterest-open') { openPinterestSpace(); return true; }
    if (action === 'pinterest-embed') { void openEmbedded(target); return true; }
    if (action === 'pinterest-browser') {
      if (!pinterestActive || !ownsPinterestSession()) return true;
      void window.__TAURI__.core.invoke('open_external_url', { url: 'https://www.pinterest.com/' })
        .catch(error => { pinterestError.textContent = String(error); });
      return true;
    }
    if (action === 'close-pinterest-share') { closePinterestShare(); return true; }
    if (!toolbarActions.has(action)) return false;
    if (!pinterestActive || !embedded || !pinterestReady || !ownsPinterestSession()) return true;
    const owner = pinterestOwner;
    const current = () => owner === pinterestOwner && embedded && ownsPinterestSession(owner);
    target.disabled = true;
    void window.__TAURI__.core.invoke('pinterest_control', { action: action.slice('pinterest-'.length), rect: null, ...owner })
      .then(url => { if (action === 'pinterest-share' && current()) return openPinterestShare(url); })
      .catch(error => { if (current()) pinterestStatus.textContent = String(error); }).finally(() => { target.disabled = false; });
    return true;
  };

  const bindPinterestSpace = () => {
    if (pinterestEntry) pinterestEntry.hidden = !packagedMac;
    if (!packagedMac) return;
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !pinterestActive || document.querySelector('dialog[open]') || !profilePopover.hidden) return;
      event.preventDefault();
      closePinterestSpace();
      pinterestEntry.focus();
    }, true);
    app.querySelector('[data-pinterest-form]').addEventListener('submit', event => {
      event.preventDefault();
      const url = pinterestPinUrl(pinInput.value);
      if (!url) {
        pinterestError.textContent = tr('Скопируйте полный адрес пина из адресной строки браузера.', 'Copy the full pin URL from the browser address bar.');
        return;
      }
      void openPinterestShare(url).catch(error => showToast(String(error)));
    });
    pinterestShareDialog.addEventListener('close', () => { if (!pinterestShareDialog.open) pendingShare = null; });
    // Pasting a link and leaving the launcher need no native event stream.
    if (!window.__TAURI__?.event?.listen) {
      app.querySelector('[data-action="pinterest-embed"]').disabled = true;
      return;
    }
    void window.__TAURI__.event.listen('pinterest-load', event => { if (pinterestActive && embedded) pinterestStatus.textContent = event.payload ? 'pinterest.com' : tr('Загрузка…', 'Loading…'); }).catch(() => {});
    void window.__TAURI__.event.listen('pinterest-error', event => { pinterestStatus.textContent = String(event.payload); }).catch(() => {});
    let resizeFrame = 0;
    const scheduleSurfaceResize = () => {
      if (!pinterestActive || resizeFrame) return;
      resizeFrame = window.requestAnimationFrame(() => { resizeFrame = 0; syncPinterestSurface(); });
    };
    new ResizeObserver(scheduleSurfaceResize).observe(pinterestSurface);
    const modalObserver = new MutationObserver(syncPinterestSurface);
    for (const dialog of app.querySelectorAll('dialog')) modalObserver.observe(dialog, { attributes: true, attributeFilter: ['open'] });
    modalObserver.observe(profilePopover, { attributes: true, attributeFilter: ['hidden'] });
    window.addEventListener('resize', scheduleSurfaceResize);
  };

  return { isPinterestActive: () => pinterestActive, closePinterestSpace, resetPinterestSession, addPinterestToDraft, handlePinterestAction, bindPinterestSpace };
};
})();
