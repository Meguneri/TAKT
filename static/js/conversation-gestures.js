(() => {
'use strict';

const swipeControlSelector = 'button, a, input, textarea, select, video, audio, [contenteditable="true"], [role="button"]';
const unavailableRowSelector = '.is-system, .is-deleted, .is-pending, .is-failed, .is-editing';
const swipeDirectionRatio = 1.25;

const blockingConversationSwipeControl = (target) => {
  const control = target.closest?.(swipeControlSelector);
  const formatted = target.closest?.('.text-format-spoiler, a.text-format-link');
  if (formatted?.closest('.message-body') && formatted.closest('.message-row[data-message-id]')) return null;
  const quote = target.closest?.('.message-quote[data-reply-id]');
  // A quote is a tap target inside the containing message, and its text,
  // icon and passive thumbnail also belong to that message's swipe surface.
  if (quote?.closest('.message-row[data-message-id]')
    && (control === quote || (control?.matches?.('video') && !control.controls
      && control.closest?.('.message-quote-preview')?.closest('.message-quote[data-reply-id]') === quote))) return null;
  const preview = target.closest?.('[data-open-media], a.message-link-preview');
  // Image/video buttons and YouTube link cards are swipe surfaces. A video
  // thumbnail nested inside its opener is not an interactive player; actual
  // playback, retry and download controls remain protected.
  if (preview?.closest('.message-row[data-message-id]')
    && (control === preview || (control?.matches?.('video') && preview.matches?.('[data-open-media]')))) return null;
  return control;
};
const classifyConversationSwipe = ({ mode, dx, dy }) => {
  const horizontal = Math.abs(Number(dx) || 0);
  const vertical = Math.abs(Number(dy) || 0);
  if (horizontal <= vertical * swipeDirectionRatio) return null;
  if (dx >= 72) return 'back';
  if (mode === 'message' && dx <= -54) return 'reply';
  return null;
};
window.TaktConversationGestures = ({
  app, messageArea, chatPanel, listPanel, mobileLayoutPreference, getActiveChatId, canReplyInChat, replyToRow,
  releaseConversationEnd, pressMobileMessage, cancelPendingMobileMessageTap, closeActiveConversation, make, iconMarkup,
}) => {
  let messagePointerGesture = null;
  let conversationSwipeGesture = null;
  let conversationTouchY = null;
  let conversationTouchX = null;

  const isSwipeGeneratedPreviewClick = (event, row) => Boolean(mobileLayoutPreference.matches
    && event.detail !== 0 && row && messagePointerGesture?.row === row && messagePointerGesture.moved);

  const allowsMobileMessageTap = (row) => !messagePointerGesture
    || (messagePointerGesture.row === row && !messagePointerGesture.moved && Date.now() - messagePointerGesture.startedAt < 500);

  const clearReplySwipe = (row) => {
    if (!row) return;
    row.classList.remove('is-reply-swiping', 'is-reply-ready');
    row.style.removeProperty('--message-reply-progress');
    row.style.removeProperty('--message-reply-swipe-x');
  };
  const paintBackSwipe = (gesture) => {
    const width = window.innerWidth;
    const offset = Math.min(Math.max(0, gesture.dx), width * .72);
    listPanel.style.setProperty('--chat-back-progress', String(offset / width));
    chatPanel.style.setProperty('--chat-back-swipe-x', `${offset}px`);
  };
  const resetConversationSwipe = () => {
    const gesture = conversationSwipeGesture;
    if (!gesture) return;
    try { messageArea.releasePointerCapture?.(gesture.pointerId); } catch {}
    if (gesture.direction === 'back') {
      if (gesture.frame != null) window.cancelAnimationFrame(gesture.frame);
      app.classList.remove('is-chat-back-swiping');
      listPanel.style.removeProperty('--chat-back-progress');
      chatPanel.style.removeProperty('--chat-back-swipe-x');
    } else clearReplySwipe(gesture.row);
    conversationSwipeGesture = null;
  };

  const bindConversationGestures = () => {
    messageArea.addEventListener('wheel', (event) => {
      if (event.deltaY < 0) releaseConversationEnd();
    }, { passive: true });
    messageArea.addEventListener('touchstart', (event) => {
      conversationTouchY = event.touches[0]?.clientY ?? null;
      conversationTouchX = event.touches[0]?.clientX ?? null;
    }, { passive: true });
    messageArea.addEventListener('touchmove', (event) => {
      const touch = event.touches[0];
      if (!touch || conversationTouchY === null) return;
      const dy = touch.clientY - conversationTouchY;
      const dx = conversationTouchX === null ? 0 : touch.clientX - conversationTouchX;
      // Match the swipe direction lock: finger jitter during reply/back must
      // not detach a conversation that is still at the bottom. Keep the start
      // coordinates so a real upward-history gesture survives queued scrolls.
      if (dy >= 9 && Math.abs(dx) <= dy * swipeDirectionRatio) releaseConversationEnd();
    }, { passive: true });
    messageArea.addEventListener('click', (event) => {
      const quoteRow = event.target.closest?.('.message-quote[data-reply-id]')?.closest('.message-row[data-message-id]');
      const formattedRow = event.target.closest?.('.text-format-spoiler, a.text-format-link')?.closest('.message-row[data-message-id]');
      if (messagePointerGesture?.pointerType !== 'touch' || !isSwipeGeneratedPreviewClick(event, quoteRow || formattedRow)) return;
      // The touch compatibility click must not jump to the quoted source after
      // replying to the containing message. Taps, mouse and Enter keep the jump.
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
    messageArea.addEventListener('pointerdown', (event) => {
      // Native scrollbar gestures target the scrollport, not its message rows.
      if (event.target === messageArea) releaseConversationEnd();
      if (!mobileLayoutPreference.matches || !event.isPrimary || event.button !== 0) return;
      const row = event.target.closest?.('.message-row[data-message-id]');
      const availableRow = row && !row.matches(unavailableRowSelector) ? row : null;
      if (row) {
        messagePointerGesture = { row, x: event.clientX, y: event.clientY, pointerType: event.pointerType, startedAt: Date.now(), moved: false };
        if (availableRow
          && event.target.closest?.('.message-bubble-stack')
          && !event.target.closest?.(swipeControlSelector)) pressMobileMessage(row);
      }
      if (event.pointerType !== 'touch' || !app.classList.contains('chat-open')) return;
      const chatId = getActiveChatId();
      if (!chatId) return;
      const fromEdge = event.clientX <= 32;
      if (!fromEdge && ((row && !availableRow) || blockingConversationSwipeControl(event.target))) return;
      const canReply = availableRow && !fromEdge && canReplyInChat(chatId);
      if (conversationSwipeGesture) resetConversationSwipe();
      conversationSwipeGesture = {
        pointerId: event.pointerId, mode: canReply ? 'message' : 'back', row: availableRow,
        x: event.clientX, y: event.clientY, dx: 0, dy: 0, active: false,
      };
      try { messageArea.setPointerCapture?.(event.pointerId); } catch {}
    });
    messageArea.addEventListener('pointermove', (event) => {
      if (messagePointerGesture && Math.hypot(event.clientX - messagePointerGesture.x, event.clientY - messagePointerGesture.y) > 8) {
        messagePointerGesture.moved = true;
        cancelPendingMobileMessageTap();
      }
      const gesture = conversationSwipeGesture;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      gesture.dx = event.clientX - gesture.x;
      gesture.dy = event.clientY - gesture.y;
      const horizontal = Math.abs(gesture.dx);
      const vertical = Math.abs(gesture.dy);
      const starting = !gesture.active;
      if (starting) {
        if (Math.max(horizontal, vertical) < 9) return;
        const allowedDirection = gesture.dx > 0 || (gesture.dx < 0 && gesture.mode === 'message');
        if (horizontal <= vertical * swipeDirectionRatio || !allowedDirection) {
          resetConversationSwipe();
          return;
        }
        gesture.active = true;
        gesture.direction = gesture.dx > 0 ? 'back' : 'reply';
      }
      event.preventDefault();
      if (messagePointerGesture?.row === gesture.row) messagePointerGesture.moved = true;
      if (gesture.direction === 'reply') {
        const replyDistance = Math.max(0, -gesture.dx);
        const offset = -Math.min(72, replyDistance * .72);
        if (!gesture.row.querySelector('.message-reply-indicator')) {
          const indicator = make('span', 'message-reply-indicator');
          indicator.setAttribute('aria-hidden', 'true');
          indicator.innerHTML = iconMarkup('reply');
          gesture.row.querySelector('.message-bubble-stack')?.append(indicator);
        }
        gesture.row.classList.add('is-reply-swiping');
        gesture.row.classList.toggle('is-reply-ready', replyDistance >= 54);
        gesture.row.style.setProperty('--message-reply-progress', String(Math.min(1, replyDistance / 54)));
        gesture.row.style.setProperty('--message-reply-swipe-x', `${offset}px`);
      } else if (starting) {
        // Reveal the list immediately. Further samples only need one paint
        // per frame, while the release decision always uses the latest dx.
        paintBackSwipe(gesture);
        app.classList.add('is-chat-back-swiping');
      } else if (gesture.frame == null) {
        gesture.frame = window.requestAnimationFrame(() => {
          gesture.frame = null;
          paintBackSwipe(gesture);
        });
      }
    }, { passive: false });
    messageArea.addEventListener('pointerup', (event) => {
      const gesture = conversationSwipeGesture;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      const candidate = gesture.active ? classifyConversationSwipe(gesture) : null;
      const action = candidate === gesture.direction ? candidate : null;
      const row = gesture.row;
      const swipeLimit = action === 'back' ? window.innerWidth * .72 : 0;
      resetConversationSwipe();
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      if (action === 'back') {
        closeActiveConversation(Math.min(gesture.dx, swipeLimit));
        return;
      }
      replyToRow(row);
    });
    messageArea.addEventListener('pointercancel', () => {
      cancelPendingMobileMessageTap();
      messagePointerGesture = null;
      resetConversationSwipe();
    }, { passive: true });
    messageArea.addEventListener('keydown', (event) => {
      if (event.target.closest?.('input, textarea, [contenteditable="true"]')) return;
      if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey)) releaseConversationEnd();
    });
  };

  return { bindConversationGestures, isSwipeGeneratedPreviewClick, allowsMobileMessageTap };
};

window.TaktChatCardGestures = ({ app, list, mobileLayoutPreference, openChatCardMenu, navigateToChat, openInboxSource }) => {
  let swipeCloseInteractionDeadline = 0;
  const noteConversationClose = (swipeOffset) => {
    swipeCloseInteractionDeadline = Number(swipeOffset) > 0 ? Date.now() + 1000 : 0;
  };
  const claimChatCardContextMenu = (card) => {
    if (pressedChatCard?.card === card && pressedChatCard.holdTimer) {
      window.clearTimeout(pressedChatCard.holdTimer);
      if (pressedChatCard.menuOpened) return false;
      pressedChatCard.menuOpened = true;
    }
    return true;
  };

  let pressedChatCard = null;
  let fastActivatedChatCard = null;
  const clearPressedChatCard = () => {
    window.clearTimeout(pressedChatCard?.holdTimer);
    pressedChatCard?.card.classList.remove('is-pressed');
    pressedChatCard = null;
  };
  list.addEventListener('pointerdown', (event) => {
    clearPressedChatCard();
    if (!mobileLayoutPreference.matches || !event.isPrimary || event.button !== 0) return;
    const card = event.target.closest('.inbox-card[data-chat-id], .view-card[data-chat-id]');
    if (!card || event.target.closest('[data-action], button, a, input, details')) return;
    pressedChatCard = { card, x: event.clientX, y: event.clientY };
    card.classList.add('is-pressed');
    if (event.pointerType === 'touch' && card.matches('.view-card:not(.feed-card):not(.is-saved)')) {
      const pressed = pressedChatCard;
      pressed.holdTimer = window.setTimeout(() => {
        if (pressedChatCard !== pressed || !card.isConnected) return;
        pressed.menuOpened = true;
        card.classList.remove('is-pressed');
        openChatCardMenu(card, { x: pressed.x, y: pressed.y });
      }, 500);
    }
  }, { passive: true });
  list.addEventListener('pointermove', (event) => {
    if (pressedChatCard && Math.hypot(event.clientX - pressedChatCard.x, event.clientY - pressedChatCard.y) > 10) clearPressedChatCard();
  }, { passive: true });
  list.addEventListener('pointerup', (event) => {
    const pressed = pressedChatCard;
    if (!pressed || event.pointerType !== 'touch') return;
    if (pressed.menuOpened) {
      fastActivatedChatCard = { x: event.clientX, y: event.clientY, until: Date.now() + 500 };
      clearPressedChatCard();
      return;
    }
    if (Date.now() > swipeCloseInteractionDeadline) return;
    const card = event.target.closest?.('.inbox-card[data-chat-id], .view-card[data-chat-id]');
    if (card !== pressed.card || event.target.closest?.('[data-action], button, a, input, details')
      || Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 10) return;
    const chatId = Number(card.dataset.chatId);
    if (!chatId) return;
    // Android WebView may defer the compatibility click immediately after a
    // horizontal gesture. Complete this distinct tap at pointerup and consume
    // only the compatibility click that follows it.
    fastActivatedChatCard = { x: event.clientX, y: event.clientY, until: Date.now() + 500 };
    swipeCloseInteractionDeadline = 0;
    clearPressedChatCard();
    if (card.dataset.inboxMessageId) void openInboxSource(card);
    else void navigateToChat(chatId);
  });
  app.addEventListener('click', (event) => {
    if (!fastActivatedChatCard) return;
    const activation = fastActivatedChatCard;
    fastActivatedChatCard = null;
    if (Date.now() > activation.until || Math.hypot(event.clientX - activation.x, event.clientY - activation.y) > 12) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  document.addEventListener('pointerup', clearPressedChatCard, { passive: true });
  document.addEventListener('pointercancel', clearPressedChatCard, { passive: true });

  return { noteConversationClose, claimChatCardContextMenu };
};
})();
