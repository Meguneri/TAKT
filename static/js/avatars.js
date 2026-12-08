(() => {
'use strict';

window.TaktAvatars = ({
  app, list, make, canReachServer, loadImageSource, isAvatarImage, avatarUserId, loadYoutubePreview,
}) => {
  const avatarInitials = (value) => {
    const name = String(value || '?').trim();
    if (!name) return '?';
    if (!/\s/.test(name) && name.length <= 2) return name.toUpperCase();
    return name.split(/\s+/).slice(0, 2).map((word) => word[0] || '').join('').toUpperCase() || '?';
  };
  const decodedAvatarCopies = new WeakMap();
  const setAvatar = (node, value, fallback = '?', expectedUserId = 0) => {
    if (!node) return node;
    const safeFallback = avatarInitials(fallback);
    const avatarValue = isAvatarImage(value) ? String(value) : String(value || safeFallback);
    const imageValue = isAvatarImage(avatarValue);
    const sourceUserId = avatarUserId(avatarValue);
    const ownerUserId = Number(expectedUserId) || 0;
    if (ownerUserId) node.dataset.avatarExpectedUserId = String(ownerUserId);
    else delete node.dataset.avatarExpectedUserId;
    if (sourceUserId) node.dataset.avatarUserId = String(sourceUserId);
    else delete node.dataset.avatarUserId;
    if (node.dataset.avatarValue === avatarValue && (!ownerUserId || !sourceUserId || ownerUserId === sourceUserId)) {
      node.classList.toggle('has-avatar-image', node.dataset.avatarState === 'visible');
      return node;
    }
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
    const loadOriginalAvatar = () => loadImageSource(image, avatarValue, { protectedBlob: true, retainAvatar: Boolean(sourceUserId), onError: () => {
      if (node.dataset.avatarLoadToken !== token) return;
      delete node.dataset.avatarValue;
      node.dataset.avatarRetryValue = avatarValue;
      node.classList.remove('has-avatar-image');
      node.dataset.avatarState = 'error';
      commitFallback();
    } });
    if (reusableAvatar) {
      image.addEventListener('error', () => {
        if (node.dataset.avatarLoadToken === token) loadOriginalAvatar();
      }, { once: true });
      image.src = reusableAvatar;
    } else loadOriginalAvatar();
    if (!node.childNodes.length) commitFallback();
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
  const makeAvatar = (className, value, fallback = '?') => setAvatar(make('div', className), value, fallback);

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
