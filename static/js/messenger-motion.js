(() => {
'use strict';

window.TaktMessengerMotion = ({ app, list, chatPanel, messageArea, motionPreference, mobileLayoutPreference }) => {
  const activeAnimations = new WeakMap();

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
      // Group opacity breaks WebKit backdrop sampling until the animation ends.
      { transform: 'translateY(6px)' },
      { transform: 'translateY(0)' },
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
    const easing = easingValue('--ease-panel-exit', 'cubic-bezier(.32, 0, .2, 1)');
    const panes = chatPanel.parentElement?.querySelectorAll(':scope > .list-panel, :scope > .nav-rail') || [];
    const reveals = Array.from(panes, pane => ({ pane, left: pane.offsetLeft }));
    const slide = playMotion(chatPanel, [
      { transform: `translate3d(${startX}px, 0, 0)`, opacity: 1 },
      { transform: `translate3d(${endX}px, 0, 0)`, opacity: 1 },
    ], { duration, easing, fill: 'both' });
    // The wallpaper is stationary. Reveal list content only up to the
    // moving edge so it cannot show through the transparent conversation.
    if (slide) {
      for (const { pane, left } of reveals) {
        const clip = x => ({ clipPath: `inset(0 calc(100% - ${x - left}px) 0 0)` });
        const reveal = pane.animate([clip(startX), clip(endX)], { duration, easing });
        slide.addEventListener('cancel', () => reveal.cancel(), { once: true });
      }
    }
    return slide;
  };

  const sendTiming = { duration: 210, easing: 'cubic-bezier(.2,.7,.25,1)' };
  const animateMessage = (row) => {
    if (!mobileLayoutPreference.matches) {
      // Clip the arriving content to its final row so the motion cannot
      // increase scrollHeight and trigger another end-position correction.
      return playMotion(row, [
        { opacity: .8, overflow: 'clip' }, { opacity: 1, overflow: 'clip' },
      ], sendTiming);
    }
    const transformOrigin = 'right center';
    return playMotion(row, [
      { opacity: .65, transform: 'translateY(7px) scale(.97)', transformOrigin },
      { opacity: 1, transform: 'translateY(0) scale(1)', transformOrigin },
    ], { duration: 210, easing: 'ease-out' });
  };

  // Measure before the reply preview and multiline input collapse. The
  // scrollport stays pinned to its real end throughout the visual movement.
  const captureSendMotion = () => {
    if (mobileLayoutPreference.matches || motionPreference.matches || document.hidden
        || app.classList.contains('is-initializing')) return;
    const anchor = messageArea.lastElementChild;
    if (!anchor?.matches('.message-row') || !anchor.lastElementChild) return;
    const bounds = messageArea.getBoundingClientRect();
    const start = anchor.lastElementChild.getBoundingClientRect();
    if (start.bottom < bounds.top || start.bottom > bounds.bottom + 2) return;
    const visible = [];
    for (let row = anchor; row && visible.length < 36; row = row.previousElementSibling) {
      if (row.getBoundingClientRect().bottom < bounds.top) break;
      if (row.matches('.message-row, .date-divider')) visible.push(row);
    }
    return () => {
      const next = messageArea.lastElementChild;
      if (anchor.parentElement !== messageArea || next === anchor || !next?.matches('.message-row')) return;
      // A rapid second send takes over at the previous visual position.
      activeAnimations.get(anchor.lastElementChild)?.cancel();
      const shift = start.top - anchor.lastElementChild.getBoundingClientRect().top;
      if (shift < 1 || shift > Math.min(220, bounds.height * .65)) return;
      const frames = [{transform: `translateY(${shift}px)`}, {transform: 'translateY(0)'}];
      const divider = next.previousElementSibling;
      if (divider?.matches('.date-divider')) playMotion(divider, frames, sendTiming);
      for (const row of [...visible, next]) {
        if (row.classList.contains('date-divider')) {
          playMotion(row, frames, sendTiming);
          continue;
        }
        for (const child of row.children) {
          if (!child.classList.contains('message-author-spacer')) playMotion(child, frames, sendTiming);
        }
      }
    };
  };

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
    visibleRows.forEach((row) => playMotion(row, [
      { opacity: 0, transform: `translateY(8px) translateX(${row.classList.contains('incoming') ? '-3px' : '3px'}) scale(.985)` },
      { opacity: 1, transform: 'translateY(0) translateX(0) scale(1)' },
    ], timing));
  };

  const brandMark = app.querySelector('.brand-mark .takt-brand');
  const still = brandMark?.nextElementSibling;
  if (still?.matches('.brand-still')) {
    const showStill = () => {
      if (still.naturalWidth) brandMark.classList.add('has-still');
    };
    if (still.complete) showStill();
    else still.addEventListener('load', showStill, {once: true});
  }
  let brandMessageTimer = 0;
  const animateBrandMessage = () => {
    if (document.hidden || motionPreference.matches || brandMessageTimer) return;
    if (!brandMark) return;
    brandMark.classList.add('is-message');
    brandMessageTimer = window.setTimeout(() => {
      brandMark.classList.remove('is-message'); brandMessageTimer = 0;
    }, 1100);
  };
  const syncBrandVisibility = () => {
    app.classList.toggle('brand-motion-paused', document.hidden);
    if (document.hidden) {
      window.clearTimeout(brandMessageTimer); brandMessageTimer = 0;
      brandMark?.classList.remove('is-message');
    }
  };

  return { motionValue, easingValue, playMotion, animateCollection, animateConversation,
    animateConversationClose, captureSendMotion, animateMessage, animateMessages, animateBrandMessage, syncBrandVisibility, cancelMotion: (element) => activeAnimations.get(element)?.cancel() };
};
})();
