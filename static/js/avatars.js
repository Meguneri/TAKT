(() => {
'use strict';

window.TaktAvatars = ({
  app, list, make, canReachServer, loadImageSource, isAvatarImage, avatarUserId, loadYoutubePreview, getUserId, mobileLayoutPreference,
}) => {
  const avatarInitials = (value) => {
    const name = String(value || '?').replace(/[\uD800-\uDFFF\uFFFD]/gu, '').trim();
    if (/^[\p{L}\p{N}]{1,2}$/u.test(name)) return name.toUpperCase();
    // Server initials may predate emoji-safe labels. Do not turn a decorative
    // prefix into the user's portrait while the real image is in flight.
    const initials = name.split(/\s+/).map(word => word.match(/[\p{L}\p{N}]/u)?.[0])
      .filter(Boolean).slice(0, 2).join('');
    return initials.toUpperCase() || '?';
  };
  const decodedAvatarCopies = new WeakMap();
  const hiddenPortraits = new WeakMap();
  let portraitObserver;
  // Only failed portraits need observation. A chat may be parked in a
  // DocumentFragment or scrolled off screen when the network comes back.
  const recoveryDelays = [2000, 8000, 30000];
  const recoveries = new WeakMap();
  let visibilityObserver;
  const cancelRecovery = node => {
    const pending = recoveries.get(node);
    if (!pending) return;
    window.clearTimeout(pending.timer);
    visibilityObserver?.unobserve(node);
    recoveries.delete(node);
  };
  const recoverAvatar = node => {
    const pending = recoveries.get(node);
    if (!pending) return;
    cancelRecovery(node);
    if (!node.isConnected || document.hidden || app.classList.contains('is-locked') || !canReachServer()
        || pending.user !== getUserId?.() || !node.dataset.avatarRetryValue) return;
    setAvatar(node, node.dataset.avatarRetryValue, pending.fallback, node.dataset.avatarExpectedUserId, pending.attempt);
  };
  const scheduleRecovery = (node, fallback, attempt, user) => {
    if (attempt >= recoveryDelays.length) return;
    const timer = window.setTimeout(() => {
      if (typeof IntersectionObserver !== 'function') {
        if (node.getClientRects().length) recoverAvatar(node);
        return;
      }
      if (!visibilityObserver) visibilityObserver = new IntersectionObserver(entries => {
        for (const entry of entries) if (entry.isIntersecting) recoverAvatar(entry.target);
      });
      visibilityObserver.observe(node);
    }, recoveryDelays[attempt]);
    recoveries.set(node, {timer, fallback, attempt: attempt + 1, user});
  };
  const setAvatar = (node, value, fallback = '?', expectedUserId = 0, recoveryAttempt = 0) => {
    if (!node) return node;
    const safeFallback = avatarInitials(fallback);
    const imageValue = isAvatarImage(value);
    const avatarValue = !imageValue && (!value || value === fallback
        || (Number(expectedUserId) > 0 && /[^\p{L}\p{N}]/u.test(value))
        || /[\uD800-\uDFFF\uFFFD]|^(?:\/api\/|https?:|takt-api:)/iu.test(value))
      ? safeFallback : String(value);
    const sourceUserId = avatarUserId(avatarValue);
    const ownerUserId = Number(expectedUserId) || 0;
    const previousOwner = Number(node.dataset.avatarExpectedUserId || node.dataset.avatarUserId);
    if (ownerUserId) node.dataset.avatarExpectedUserId = String(ownerUserId);
    else delete node.dataset.avatarExpectedUserId;
    if (sourceUserId) node.dataset.avatarUserId = String(sourceUserId);
    else delete node.dataset.avatarUserId;
    if (node.dataset.avatarValue === avatarValue && node.dataset.avatarState !== 'mismatch'
        && (!ownerUserId || !sourceUserId || ownerUserId === sourceUserId)) {
      node.classList.toggle('has-avatar-image', node.dataset.avatarState === 'visible');
      return node;
    }
    cancelRecovery(node);
    if (hiddenPortraits.delete(node)) portraitObserver.unobserve(node);
    const retry = node.dataset.avatarRetryValue === avatarValue;
    node.dataset.avatarValue = avatarValue;
    delete node.dataset.avatarRetryValue;
    const token = crypto.randomUUID();
    node.dataset.avatarLoadToken = token;
    const currentDot = () => [...node.children].find((child) => child.classList.contains('online-dot')) || null;
    const commitFallback = () => {
      if (node.dataset.avatarLoadToken !== token) return;
      const dot = currentDot();
      node.classList.remove('has-avatar-image');
      node.replaceChildren(document.createTextNode(imageValue ? safeFallback : avatarValue));
      if (dot) node.append(dot);
    };
    if (!imageValue) {
      node.dataset.avatarState = 'fallback';
      commitFallback();
      return node;
    }
    if (ownerUserId && sourceUserId && ownerUserId !== sourceUserId) {
      node.dataset.avatarState = 'mismatch';
      commitFallback();
      return node;
    }
    // Phone layouts hide the whole author column. Keep the accessible button
    // and initials, but wait for a wide viewport before decoding its image.
    // Observation also covers a parked chat restored after a window resize.
    if (mobileLayoutPreference?.matches && node.classList.contains('message-author-avatar')
        && typeof IntersectionObserver === 'function') {
      node.dataset.avatarState = 'deferred';
      commitFallback();
      if (!portraitObserver) portraitObserver = new IntersectionObserver(entries => {
        for (const {target, isIntersecting} of entries) {
          if (!isIntersecting || mobileLayoutPreference.matches) continue;
          const pending = hiddenPortraits.get(target);
          portraitObserver.unobserve(target);
          hiddenPortraits.delete(target);
          if (!pending || pending.user !== getUserId?.() || target.dataset.avatarLoadToken !== pending.token) continue;
          delete target.dataset.avatarValue;
          setAvatar(target, pending.value, pending.fallback, pending.owner);
        }
      });
      hiddenPortraits.set(node, {user:getUserId?.(), token, value:avatarValue, fallback:safeFallback, owner:ownerUserId});
      portraitObserver.observe(node);
      return node;
    }
    // A displayed image may outlive its revoked blob URL. Copy its decoded
    // pixels, never its src; cache by image identity so revisions stay isolated.
    let reusableAvatar = '';
    if (node.classList.contains('reaction-face')) {
      const warm = [...app.querySelectorAll('[data-avatar-state="visible"]')].find(candidate =>
        candidate !== node && candidate.dataset.avatarValue === avatarValue
        && (!ownerUserId || Number(candidate.dataset.avatarExpectedUserId || candidate.dataset.avatarUserId) === ownerUserId)
        && candidate.querySelector('img')?.complete && candidate.querySelector('img')?.naturalWidth > 0);
      const decoded = warm?.querySelector('img');
      if (decoded) {
        try {
          reusableAvatar = decodedAvatarCopies.get(decoded) || '';
          if (!reusableAvatar) {
            const canvas = document.createElement('canvas');
            canvas.width = decoded.naturalWidth; canvas.height = decoded.naturalHeight;
            canvas.getContext('2d').drawImage(decoded, 0, 0);
            reusableAvatar = canvas.toDataURL('image/png');
            decodedAvatarCopies.set(decoded, reusableAvatar);
          }
        } catch { /* Tainted or unavailable pixels use the authenticated loader. */ }
      }
    }
    node.dataset.avatarState = 'loading';
    const image = document.createElement('img');
    image.alt = '';
    image.decoding = 'async';
    image.addEventListener('load', () => {
      if (node.dataset.avatarLoadToken !== token) return;
      const dot = currentDot();
      if (reusableAvatar && image.src === reusableAvatar) decodedAvatarCopies.set(image, reusableAvatar);
      node.classList.add('has-avatar-image');
      node.dataset.avatarState = 'visible';
      node.replaceChildren(image);
      if (dot) node.append(dot);
    }, { once: true });
    const user = getUserId?.();
    const failed = error => {
      if (node.dataset.avatarLoadToken !== token) return;
      delete node.dataset.avatarValue;
      node.dataset.avatarRetryValue = avatarValue;
      node.classList.remove('has-avatar-image');
      node.dataset.avatarState = 'error';
      commitFallback();
      if (sourceUserId && error?.name !== 'AbortError' && ![401, 403, 404].includes(error?.status) && user === getUserId?.()) {
        scheduleRecovery(node, safeFallback, recoveryAttempt, user);
      }
    };
    const loadOriginalAvatar = () => loadImageSource(image, avatarValue, {
      protectedBlob: true, retainAvatar: Boolean(sourceUserId), reload: retry,
      retries: recoveryAttempt ? 0 : 2, onError: failed,
    });
    if (reusableAvatar) {
      image.addEventListener('error', () => {
        if (node.dataset.avatarLoadToken === token) loadOriginalAvatar();
      }, { once: true });
      image.src = reusableAvatar;
    } else loadOriginalAvatar();
    if (!node.childNodes.length || (node.childNodes.length === 1 && currentDot())
        || (previousOwner && previousOwner !== (ownerUserId || sourceUserId))) commitFallback();
    return node;
  };
  let lastImageRecoveryAt = -Infinity;
  const retryVisibleImages = () => {
    if (document.hidden || !canReachServer() || Date.now() - lastImageRecoveryAt < 1000) return;
    lastImageRecoveryAt = Date.now();
    const visible = (node) => {
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0
        && rect.top < window.innerHeight && rect.left < window.innerWidth;
    };
    // Do not wait for state/history to change: unchanged rows are deliberately
    // retained during sync, including images which failed while offline.
    app.querySelectorAll('[data-avatar-retry-value]').forEach((node) => {
      if (visible(node)) setAvatar(node, node.dataset.avatarRetryValue, node.textContent, node.dataset.avatarExpectedUserId);
    });
    app.querySelectorAll('.message-media.is-unavailable .media-load-retry, .message-media.is-preview-retry .media-load-retry').forEach((button) => {
      if (visible(button) && !button.closest('.is-spoiler')) button.click();
    });
    app.querySelectorAll('.youtube-preview-media.is-unavailable').forEach((media) => {
      if (visible(media)) loadYoutubePreview(media);
    });
  };
  const makeAvatar = (className, value, fallback = '?', expectedUserId = 0) =>
    setAvatar(make('div', className), value, fallback, expectedUserId);

  const captureListAvatars = (cardSelector) => {
    const retained = new Map();
    list.querySelectorAll(cardSelector).forEach((card) => {
      const avatar = [...card.children].find((child) => child.classList.contains('avatar'));
      if (!avatar || !card.dataset.chatId) return;
      const key = String(card.dataset.chatId);
      const avatars = retained.get(key) || [];
      avatars.push(avatar);
      retained.set(key, avatars);
    });
    return retained;
  };

  const reuseListAvatar = (retained, chatId, className, value, fallback = '?', expectedUserId = 0) => {
    const avatars = retained.get(String(chatId));
    const avatar = avatars?.shift() || make('div');
    avatar.querySelector('.online-dot')?.remove();
    avatar.className = className;
    return setAvatar(avatar, value, fallback, expectedUserId);
  };

  return { setAvatar, makeAvatar, captureListAvatars, reuseListAvatar, retryVisibleImages };
};
})();
