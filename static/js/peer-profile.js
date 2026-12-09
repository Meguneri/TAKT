(() => {
'use strict';

window.TaktPeerProfile = ({
  app, chatPanel, peerProfileDialog, getState, getActiveChatId, getMediaPreviewEpoch, setSourceResultsContext,
  tr, showToast, setAvatar, formatPresence, openAppDialog, requestJson, openChat, loadState,
  conversationCache, sharedAttachments, renderSharedItems, attachmentPreviewUrl, cachedMediaPreview,
  rememberMediaPreview, loadImageSource, downloadViewerMedia,
}) => {
  const peerProfileAvatar = app.querySelector('[data-peer-profile-avatar]');
  const peerProfileName = app.querySelector('[data-peer-profile-name]');
  const peerProfileDisplayName = app.querySelector('[data-peer-profile-display-name]');
  const peerProfileUsername = app.querySelector('[data-peer-profile-username]');
  const peerProfilePresence = app.querySelector('[data-peer-profile-presence]');
  const peerProfileBio = app.querySelector('[data-peer-profile-bio]');
  const peerProfileMaterials = app.querySelector('[data-peer-profile-materials]');
  const peerProfileResults = app.querySelector('[data-peer-profile-results]');
  const peerProfileStatus = app.querySelector('[data-peer-profile-status]');
  const peerProfileRetry = app.querySelector('[data-peer-profile-retry]');
  const peerProfileWrite = app.querySelector('[data-peer-profile-write]');
  const peerBlockButton = app.querySelector('[data-peer-block-action]');

  let peerProfileUser = null;
  let peerProfilePreview = null;
  let peerProfilePreviewRevision = 0;
  const peerProfilePages = new Map();
  let peerProfileWarm = null;
  let peerProfileCacheEpoch = 0;

  const peerProfilePanelGeometry = (chat, viewport) => {
    const x = Number(viewport.offsetLeft) || 0, y = Number(viewport.offsetTop) || 0;
    const width = Math.max(0, Number(viewport.width) || 0), height = Math.max(0, Number(viewport.height) || 0);
    const gap = width <= 820 ? 8 : 12;
    const visible = chat?.width > 0 && chat.right > x + gap && chat.left < x + width - gap
      && chat.bottom > y + gap && chat.top < y + height - gap;
    const right = Math.min(x + width - gap, visible ? chat.right - gap : Infinity);
    const left = Math.max(x + gap, visible ? chat.left + gap : -Infinity);
    const top = Math.max(y + gap, visible ? chat.top + gap : -Infinity);
    const bottom = Math.min(y + height - gap, visible ? chat.bottom - gap : Infinity);
    const panelWidth = Math.max(0, Math.min(360, right - left));
    return {left: right - panelWidth, top, width: panelWidth, height: Math.max(0, bottom - top)};
  };

  const positionPeerProfilePanel = () => {
    const viewport = window.visualViewport;
    const bounds = peerProfilePanelGeometry(chatPanel.getBoundingClientRect(), {
      width: viewport?.width || window.innerWidth, height: viewport?.height || window.innerHeight,
      offsetLeft: viewport?.offsetLeft, offsetTop: viewport?.offsetTop,
    });
    for (const [key, value] of Object.entries(bounds)) peerProfileDialog.style.setProperty(`--peer-profile-${key}`, `${value}px`);
  };

  const peerProfilePageKey = (chatId, kind) => `${Number(getState()?.current_user?.id)}:${Number(chatId)}:${kind}`;
  const cachedPeerProfilePage = (chatId, kind) => {
    const key = peerProfilePageKey(chatId, kind), cached = peerProfilePages.get(key);
    const latest = Number(getState()?.chats.find(chat => Number(chat.id) === Number(chatId))?.last_message_id || 0);
    if (!cached || cached.latest !== latest || Date.now() - cached.at > 60000) return null;
    peerProfilePages.delete(key); peerProfilePages.set(key, cached);
    return cached.payload;
  };
  const rememberPeerProfilePage = (chatId, kind, payload) => {
    const key = peerProfilePageKey(chatId, kind); peerProfilePages.delete(key);
    peerProfilePages.set(key, {payload, at: Date.now(),
      latest: Number(getState()?.chats.find(chat => Number(chat.id) === Number(chatId))?.last_message_id || 0)});
    while (peerProfilePages.size > 12) peerProfilePages.delete(peerProfilePages.keys().next().value);
  };
  const invalidatePeerProfilePages = (chatId = null) => {
    if (!chatId) ++peerProfileCacheEpoch;
    const prefix = `${Number(getState()?.current_user?.id)}:${Number(chatId)}:`;
    for (const key of peerProfilePages.keys()) if (!chatId || key.startsWith(prefix)) peerProfilePages.delete(key);
    if (!chatId || Number(peerProfileWarm?.chatId) === Number(chatId)) { peerProfileWarm?.controller.abort(); peerProfileWarm = null; }
    if (chatId && peerProfileDialog.open && Number(peerProfilePreview?.chatId) === Number(chatId)) void loadPeerProfilePreview();
  };
  const warmPeerProfilePreview = (chatId) => {
    if (cachedPeerProfilePage(chatId, 'media')) return Promise.resolve();
    const key = peerProfilePageKey(chatId, 'media');
    if (peerProfileWarm?.key === key) return peerProfileWarm.promise;
    peerProfileWarm?.controller.abort();
    const controller = new AbortController(), epoch = peerProfileCacheEpoch, userId = Number(getState()?.current_user?.id);
    const request = {key, chatId, controller, promise: null}; peerProfileWarm = request;
    const timeout = window.setTimeout(() => controller.abort(), 12000);
    request.promise = requestJson(`/api/chats/${chatId}/shared?kind=media&limit=6`, {signal: controller.signal}).then(payload => {
      if (controller.signal.aborted || epoch !== peerProfileCacheEpoch || userId !== Number(getState()?.current_user?.id)) return null;
      rememberPeerProfilePage(chatId, 'media', payload);
      // Only six small authenticated thumbnails for the selected conversation;
      // never prefetch provider originals, videos or all chats in the account.
      let budget = 6;
      for (const message of payload.messages || []) for (const attachment of sharedAttachments(message, 'media')) {
        if (budget-- <= 0) break;
        const url = attachmentPreviewUrl(attachment, 'thumb');
        if (!/\/api\/attachments\/\d+/.test(url) || cachedMediaPreview(url)) continue;
        const image = new Image(), previewEpoch = getMediaPreviewEpoch();
        image.decoding = 'async'; image.addEventListener('load', () => {
          if (!controller.signal.aborted && epoch === peerProfileCacheEpoch) rememberMediaPreview(url, image, previewEpoch);
        }, {once: true}); loadImageSource(image, url, {retries: 0});
      }
      return payload;
    }).catch(() => null).finally(() => { window.clearTimeout(timeout); if (peerProfileWarm === request) peerProfileWarm = null; });
    return request.promise;
  };

  const resetPeerProfilePreview = (clear = false) => {
    ++peerProfilePreviewRevision;
    peerProfilePreview?.controller?.abort(); peerProfilePreview = null;
    peerProfileResults.removeAttribute('aria-busy');
    if (clear) { peerProfileResults.replaceChildren(); peerProfileStatus.textContent = ''; peerProfileRetry.hidden = true; }
  };

  const loadPeerProfilePreview = async () => {
    const owner = peerProfilePreview;
    if (!owner || !peerProfileDialog.open || owner.userId !== Number(getState()?.current_user?.id)) return;
    const revision = ++peerProfilePreviewRevision;
    owner.controller?.abort(); const controller = new AbortController(); owner.controller = controller;
    const kind = owner.kind, limit = kind === 'media' ? 6 : 3;
    const current = () => peerProfilePreview === owner && revision === peerProfilePreviewRevision
      && peerProfileDialog.open && Number(getState()?.current_user?.id) === owner.userId;
    peerProfileDialog.querySelectorAll('[data-peer-profile-kind]').forEach(button => {
      button.setAttribute('aria-selected', String(button.dataset.peerProfileKind === kind));
    });
    peerProfileResults.setAttribute('aria-labelledby', `peer-profile-tab-${kind}`);
    peerProfileResults.classList.toggle('is-media', kind === 'media');
    const previousKind = peerProfileResults.dataset.kind;
    if (previousKind !== kind) peerProfileResults.replaceChildren();
    peerProfileResults.dataset.kind = kind; peerProfileResults.setAttribute('aria-busy', 'true');
    peerProfileRetry.hidden = true;
    const show = (payload) => {
      const retained = new Map([...peerProfileResults.children].map(card => [card.dataset.sharedPreviewKey, card]));
      const cards = [];
      for (const message of payload.messages || []) {
        if (cards.length >= limit) break;
        const attachments = sharedAttachments(message, kind).slice(0, limit - cards.length);
        const bounded = {...message, attachments, attachment: attachments[0] || null};
        const items = renderSharedItems(bounded, kind, owner.chatId, {compact: kind === 'media', eager: true}).slice(0, limit - cards.length);
        cards.push(...items.map(card => retained.get(card.dataset.sharedPreviewKey) || card));
      }
      peerProfileResults.replaceChildren(...cards);
      peerProfileStatus.textContent = cards.length ? '' : payload.next_before
        ? tr('Остальные материалы доступны в полном разделе.', 'More items are available in the full shared section.')
        : tr('Здесь пока ничего нет.', 'Nothing shared here yet.');
    };
    const cached = cachedPeerProfilePage(owner.chatId, kind);
    if (cached) { show(cached); peerProfileResults.removeAttribute('aria-busy'); owner.controller = null; return; }
    if (kind === 'media') {
      const recent = conversationCache.get(owner.chatId);
      const messages = (recent?.messages || []).filter(message => !message.deleted && (sharedAttachments(message, kind).length || message.media)).slice().reverse();
      if (messages.length) show({messages});
    }
    peerProfileStatus.textContent = peerProfileResults.childElementCount ? '' : tr('Загружаем материалы…', 'Loading shared items…');
    const timeout = window.setTimeout(() => controller.abort(), 12000);
    const epoch = peerProfileCacheEpoch;
    try {
      const warming = kind === 'media' && peerProfileWarm?.key === peerProfilePageKey(owner.chatId, kind) ? peerProfileWarm : null;
      if (warming) controller.signal.addEventListener('abort', () => warming.controller.abort(), {once: true});
      const payload = warming ? await warming.promise : await requestJson(`/api/chats/${owner.chatId}/shared?kind=${kind}&limit=${limit}`, {signal: controller.signal});
      if (!current()) return;
      if (!payload || controller.signal.aborted) throw new Error('Preview request cancelled');
      if (epoch === peerProfileCacheEpoch) rememberPeerProfilePage(owner.chatId, kind, payload);
      show(payload);
    } catch {
      if (!current()) return;
      peerProfileStatus.textContent = tr('Не удалось загрузить материалы.', 'Could not load shared items.');
      peerProfileRetry.hidden = false;
    } finally {
      window.clearTimeout(timeout);
      if (current()) { peerProfileResults.removeAttribute('aria-busy'); owner.controller = null; }
    }
  };

  const startPeerProfilePreview = (chat, profile) => {
    resetPeerProfilePreview(true);
    const entry = peerProfileDialog.querySelector('[data-peer-shared-materials]');
    peerProfileMaterials.hidden = !entry || entry.hidden;
    const direct = getState()?.chats.find(item => item.kind === 'direct' && Number(item.peer_user_id) === Number(profile.id)
      && !item.trashed_at && !item.removed_at);
    peerProfileWrite.hidden = !direct || Number(profile.id) === Number(getState()?.current_user?.id);
    peerProfileWrite.dataset.peerChatId = peerProfileWrite.hidden ? '' : String(direct.id);
    peerProfileWrite.querySelector('span').textContent = tr('Написать', 'Message');
    peerProfileRetry.textContent = tr('Повторить', 'Retry');
    const labels = {media: tr('Медиа', 'Media'), files: tr('Файлы', 'Files'), links: tr('Ссылки', 'Links')};
    peerProfileDialog.querySelectorAll('[data-peer-profile-kind]').forEach(button => { button.textContent = labels[button.dataset.peerProfileKind]; });
    peerProfileDialog.querySelector('.peer-profile-shell').scrollTop = 0;
    if (peerProfileMaterials.hidden) return;
    peerProfilePreview = {userId: Number(getState().current_user.id), peerId: Number(profile.id), chatId: Number(chat.id), kind: 'media', controller: null};
    void loadPeerProfilePreview();
  };

  peerProfileDialog.addEventListener('close', () => { if (!peerProfileDialog.open) resetPeerProfilePreview(); });
  peerProfileDialog.addEventListener('click', event => {
    if (!peerProfilePreview || peerProfilePreview.userId !== Number(getState()?.current_user?.id) || !peerProfileDialog.open) return;
    const tab = event.target.closest('[data-peer-profile-kind]');
    if (tab && peerProfilePreview && tab.dataset.peerProfileKind !== peerProfilePreview.kind) {
      peerProfilePreview.kind = tab.dataset.peerProfileKind; void loadPeerProfilePreview();
    }
    const source = event.target.closest('[data-shared-message-id]');
    if (source && peerProfilePreview) {
      setSourceResultsContext({kind: 'shared', chatId: Number(source.dataset.sharedChatId), messageId: Number(source.dataset.sharedMessageId)});
      peerProfileDialog.close();
      void openChat(Number(source.dataset.sharedChatId), false, true, true, Number(source.dataset.sharedMessageId));
    }
    const download = event.target.closest('[data-shared-download]');
    if (download && peerProfilePreview) void downloadViewerMedia({url: download.dataset.downloadUrl, download: download.dataset.downloadName,
      title: download.dataset.downloadName, mime: download.dataset.downloadMime, kind: 'file'}, download);
  });
  peerProfileDialog.addEventListener('keydown', event => {
    const tab = event.target.closest('[data-peer-profile-kind]');
    if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const tabs = [...peerProfileDialog.querySelectorAll('[data-peer-profile-kind]')];
    const index = tabs.indexOf(tab), next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    event.preventDefault(); event.stopPropagation(); tabs[next]?.focus({preventScroll: true}); tabs[next]?.click();
  });
  const repositionPeerProfile = () => { if (peerProfileDialog.open) positionPeerProfilePanel(); };
  window.addEventListener('resize', repositionPeerProfile, {passive: true});
  window.visualViewport?.addEventListener('resize', repositionPeerProfile, {passive: true});
  window.visualViewport?.addEventListener('scroll', repositionPeerProfile, {passive: true});

  const openPeerProfile = (message = null, chatOverride = null) => {
    const chat = chatOverride || getState()?.chats.find((item) => Number(item.id) === Number(getActiveChatId()));
    const profile = message && !message.mine
      ? {
          id: message.sender_id, display_name: message.sender, username: message.username,
          avatar: chat?.kind === 'direct' && Number(chat.peer_user_id) === Number(message.sender_id) ? chat.avatar : message.avatar,
          bio: message.bio, online: message.online, last_seen: message.last_seen,
          blocked_by_me: chat?.kind === 'direct' ? chat.blocked_by_me : false,
          blocked_me: chat?.kind === 'direct' ? chat.blocked_me : false,
        }
      : chat?.kind === 'direct'
        ? {
            id: chat.peer_user_id, display_name: chat.title, username: chat.peer_username,
            avatar: chat.avatar, bio: chat.peer_bio, online: chat.online, last_seen: chat.last_seen,
            blocked_by_me: chat.blocked_by_me, blocked_me: chat.blocked_me,
          }
        : null;
    if (!profile?.id) { showToast(tr('Откройте профиль участника по его имени в переписке', 'Open a member profile from their name in the conversation')); return; }
    setAvatar(peerProfileAvatar, profile.avatar, profile.display_name || '?', profile.id);
    peerProfileName.textContent = profile.display_name || tr('Собеседник', 'Contact');
    peerProfileDisplayName.textContent = profile.display_name || tr('Собеседник', 'Contact');
    peerProfileUsername.textContent = profile.username ? `@${profile.username}` : '';
    peerProfileUser = profile;
    peerProfilePresence.textContent = profile.blocked_me
      ? tr('Этот пользователь заблокировал вас', 'This user blocked you')
      : profile.blocked_by_me
        ? tr('Вы заблокировали этого пользователя', 'You blocked this user')
        : formatPresence({ kind: 'direct', online: profile.online, last_seen: profile.last_seen });
    peerProfileBio.textContent = profile.bio || tr('Пользователь пока ничего о себе не написал.', 'This user has not added a bio yet.');
    const sharedEntry = peerProfileDialog.querySelector('[data-peer-shared-materials]');
    if (sharedEntry) {
      sharedEntry.hidden = !chat?.id || Boolean(chat.trashed_at || chat.removed_at)
        || Number(profile.id) === Number(getState()?.current_user?.id)
        || (chat.kind === 'direct' && Number(chat.peer_user_id) !== Number(profile.id));
      sharedEntry.dataset.sharedChatId = sharedEntry.hidden ? '' : String(chat.id);
      const label = sharedEntry.querySelector('span');
      if (label) label.textContent = tr('Медиа, файлы и ссылки', 'Media, files and links');
    }
    peerBlockButton.textContent = profile.blocked_by_me ? tr('Разблокировать', 'Unblock') : tr('Заблокировать', 'Block');
    peerBlockButton.classList.toggle('is-unblock', Boolean(profile.blocked_by_me));
    peerProfileDialog.classList?.remove('is-immediate-close');
    positionPeerProfilePanel();
    openAppDialog(peerProfileDialog);
    startPeerProfilePreview(chat, profile);
  };

  const togglePeerBlock = async () => {
    if (!peerProfileUser?.id) return;
    const blocking = !peerProfileUser.blocked_by_me;
    if (blocking && !window.confirm(tr(
      `Заблокировать ${peerProfileUser.display_name}? Вы не сможете писать и звонить друг другу.`,
      `Block ${peerProfileUser.display_name}? You will not be able to message or call each other.`,
    ))) return;
    peerBlockButton.disabled = true;
    try {
      await requestJson(`/api/users/${peerProfileUser.id}/block`, { method: blocking ? 'PUT' : 'DELETE' });
      peerProfileDialog.close();
      await loadState(true);
      const chatId = getActiveChatId();
      if (chatId) await openChat(chatId, true, false);
      showToast(blocking ? tr('Пользователь заблокирован', 'User blocked') : tr('Пользователь разблокирован', 'User unblocked'));
    } catch (error) {
      showToast(error.message);
    } finally {
      peerBlockButton.disabled = false;
    }
  };

  const resetPeerProfile = () => {
    resetPeerProfilePreview(true);
    peerProfileDialog.classList?.add('is-immediate-close');
    if (peerProfileDialog.open) peerProfileDialog.close();
    peerProfileUser = null;
    const entry = peerProfileDialog.querySelector('[data-peer-shared-materials]');
    if (entry) { entry.hidden = true; entry.dataset.sharedChatId = ''; }
  };

  const getPeerAvatarDetails = () => ({
    trigger: peerProfileAvatar,
    url: peerProfileUser?.avatar,
    title: peerProfileUser?.display_name || tr('Фотография профиля', 'Profile photo'),
    download: `${peerProfileUser?.username || 'profile'}-avatar`,
  });

  const getPeerWriteChatId = () => Number(peerProfileWrite.dataset.peerChatId);

  return { openPeerProfile, resetPeerProfile, loadPeerProfilePreview, warmPeerProfilePreview, invalidatePeerProfilePages, togglePeerBlock, getPeerAvatarDetails, getPeerWriteChatId };
};
})();
