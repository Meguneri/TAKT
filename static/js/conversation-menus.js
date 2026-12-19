(() => {
'use strict';

window.TaktConversationMenus = ({
  app, messageArea, messageInput, chatCardMenu, messageMenu, headerMenu, messagesById, pinnedMessageIds,
  getState, getActiveChatId, onChatMenu, onMessageMenu, showPopover, hidePopover, showReplyTarget,
  scheduleDraftSave, hasSelectedTextWithin, isEditableOwnMessage, syncFavoriteMessageMenu, mobileLayoutPreference,
  clearMobileMessageSelection, dismissMobileKeyboard, tr, canSaveMessage, syncSavedAction,
}) => {
  const positionPopover = (popover, anchor) => {
    const rect = anchor.getBoundingClientRect();
    showPopover(popover);
    const menuRect = popover.getBoundingClientRect();
    const width = menuRect.width || 210;
    const height = Math.min(menuRect.height || 280, window.innerHeight - 16);
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width));
    const below = rect.bottom + 6;
    const above = rect.top - height - 6;
    const top = below + height <= window.innerHeight - 8 ? below : Math.max(8, above);
    popover.style.left = `${left}px`; popover.style.top = `${top}px`;
  };

  const positionChatCardMenu = (x, y, alignRight = false) => {
    showPopover(chatCardMenu);
    const { width, height } = chatCardMenu.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, alignRight ? x - width : x));
    const top = Math.max(8, Math.min(window.innerHeight - height - 8, y));
    chatCardMenu.style.left = `${left}px`; chatCardMenu.style.top = `${top}px`;
    chatCardMenu.querySelector('button')?.focus({ preventScroll: true });
  };

  const openChatCardMenu = (target, coordinates = null) => {
    const chatId = Number(target?.dataset.chatId || target?.closest?.('[data-chat-id]')?.dataset.chatId);
    if (!chatId) return;
    app.querySelectorAll('.view-card-menu-button[aria-expanded="true"]').forEach((button) => button.setAttribute('aria-expanded', 'false'));
    onChatMenu(chatId);
    const chat = getState()?.chats.find((item) => Number(item.id) === chatId);
    if (chat?.saved) return;
    const unread = chatCardMenu.querySelector('[data-card-unread]');
    if (unread) {
      unread.hidden = !(chat?.unread_count > 0);
      unread.textContent = unread.hidden ? '' : `${tr('Непрочитанных сообщений', 'Unread messages')}: ${chat.unread_count}`;
    }
    const markRead = chatCardMenu.querySelector('[data-action="mark-chat-read"]');
    const markUnread = chatCardMenu.querySelector('[data-action="mark-chat-unread"]');
    if (markRead && markUnread) {
      markUnread.hidden = chat?.unread_count > 0;
      markRead.hidden = !markUnread.hidden || !chat.last_message_id;
      markRead.dataset.readThrough = markRead.hidden ? '' : String(chat.last_message_id);
    }
    const profileAction = chatCardMenu.querySelector('[data-card-profile-action]');
    if (profileAction) profileAction.hidden = chat?.kind !== 'direct' || !chat.peer_user_id;
    const trigger = target?.matches?.('.view-card-menu-button') ? target : null;
    trigger?.setAttribute('aria-expanded', 'true');
    if (coordinates) positionChatCardMenu(coordinates.x, coordinates.y);
    else {
      const rect = target.getBoundingClientRect();
      positionChatCardMenu(rect.right, rect.bottom + 5, true);
    }
  };

  const closeChatCardMenu = () => {
    hidePopover(chatCardMenu);
    app.querySelectorAll('.view-card-menu-button[aria-expanded="true"]').forEach((button) => button.setAttribute('aria-expanded', 'false'));
  };

  const selectedReplyFragment = (message) => {
    if (!message?.id || message.deleted || message.pending || message.failed) return null;
    const selection = window.getSelection?.();
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
    const body = messageArea.querySelector(`.message-row[data-message-id="${message?.id}"] .message-body`);
    if (!body) return null;
    const range = selection.getRangeAt(0);
    if (!body.contains(range.startContainer) || !body.contains(range.endContainer)) return null;
    if ([...body.querySelectorAll('.text-format-spoiler[aria-expanded="false"]')].some(node => range.intersectsNode(node))) return null;
    const fragment = range.cloneContents();
    fragment.querySelectorAll('img.hots-emoji').forEach(image => image.replaceWith(document.createTextNode(image.alt || '')));
    const text = fragment.textContent || '';
    const formatting = globalThis.TaktTextFormatting;
    const source = formatting ? formatting.plain(formatting.parse(message.body || '')) : String(message.body || '');
    if (!text.trim() || !source.includes(text)) return null;
    const quote = text.replace(/(?:https?:\/\/|mailto:)[^\s<>]+|:(?:hots|takt)_[a-z]+_[a-z]+:|[\\[\]*_~|`>]/g, value => value.length === 1 ? '\\' + value : value);
    return {quote, body: message.body, messageId: String(message.id), chatId: Number(getActiveChatId()), userId: Number(getState()?.current_user?.id)};
  };
  let menuReplySelection = null;
  let nativeReplySelection = null;
  window.TaktMessageSelection = {
    nativeSelectionAvailable() {
      const range = window.getSelection?.();
      const element = range?.anchorNode?.nodeType === 1 ? range.anchorNode : range?.anchorNode?.parentElement;
      const message = messagesById.get(String(element?.closest('.message-row')?.dataset.messageId));
      const chat = getState()?.chats?.find(item => Number(item.id) === Number(getActiveChatId()));
      nativeReplySelection = !messageInput.disabled && !chat?.read_only && !chat?.feed_key && !message?.pending && !message?.deleted
        ? selectedReplyFragment(message) : null;
      return Boolean(nativeReplySelection);
    },
    applyNativeReply() {
      const previous = nativeReplySelection; nativeReplySelection = null;
      const message = messagesById.get(previous?.messageId);
      if (!previous || previous.body !== message?.body || previous.userId !== Number(getState()?.current_user?.id)
        || previous.chatId !== Number(getActiveChatId()) || messageInput.disabled) return false;
      const selected = selectedReplyFragment(message);
      if (!selected || selected.messageId !== previous.messageId) return false;
      showReplyTarget({...message, quote: selected.quote}); scheduleDraftSave(); return true;
    },
    reset() { nativeReplySelection = null; },
  };
  let selectedRow = null;
  document.addEventListener('selectionchange', () => {
    const range = window.getSelection?.();
    const element = range?.anchorNode?.nodeType === 1 ? range.anchorNode : range?.anchorNode?.parentElement;
    const row = range && !range.isCollapsed ? element?.closest('.message-body')?.closest('.message-row') : null;
    // The caret changes on every keystroke. Avoid traversing the timeline,
    // and clear the previous highlight even when its chat has been cached.
    if (row === selectedRow) return;
    selectedRow?.classList.remove('is-text-selected');
    selectedRow = row;
    selectedRow?.classList.add('is-text-selected');
  });
  app.addEventListener('pointerdown', event => {
    const trigger = event.target.closest?.('[data-action="message-menu"]');
    const row = trigger?.closest('.message-row');
    if (row && hasSelectedTextWithin(row)) event.preventDefault();
  }, true);

  const openMessageMenu = (target, coordinates = null) => {
    const row = target.closest('.message-row');
    const message = messagesById.get(String(row?.dataset.messageId));
    if (!message || message.deleted) return;
    messageArea.querySelectorAll('.message-row.has-open-menu').forEach((item) => item.classList.remove('has-open-menu'));
    row.classList.add('has-open-menu');
    onMessageMenu(message);
    menuReplySelection = selectedReplyFragment(message);
    const chat = getState()?.chats?.find((item) => Number(item.id) === Number(getActiveChatId()));
    const readOnly = Boolean(chat?.read_only || chat?.feed_key);
    for (const choice of messageMenu.querySelectorAll('[data-message-reaction]')) {
      const emoji = choice.dataset.messageReaction;
      const mine = Boolean(message.reactions?.some(reaction => reaction.emoji === emoji && reaction.mine));
      choice.setAttribute('aria-pressed', String(mine));
      choice.title = (mine ? tr('Снять реакцию', 'Remove reaction') : tr('Поставить реакцию', 'React with')) + ' ' + emoji;
      choice.setAttribute('aria-label', choice.title);
    }
    const replyAction = messageMenu.querySelector('[data-action="menu-reply"]');
    if (replyAction) replyAction.hidden = readOnly;
    const saveAction = messageMenu.querySelector('[data-action="menu-save"]');
    if (saveAction) {
      saveAction.hidden = !canSaveMessage(message);
      if (!saveAction.hidden) void syncSavedAction(message, saveAction);
    }
    messageMenu.querySelector('[data-edit-own-message]').hidden = !isEditableOwnMessage(message);
    messageMenu.querySelector('[data-delete-own-message]').hidden = !message.mine;
    messageMenu.querySelector('[data-report-message]').hidden = message.mine || message.kind === 'system' || Boolean(message.reported);
    const pinAction = messageMenu.querySelector('[data-menu-pin-label]');
    if (pinAction) pinAction.hidden = readOnly;
    const isPinned = pinnedMessageIds.has(String(message.id));
    pinAction.textContent = isPinned ? tr('Открепить', 'Unpin') : tr('Закрепить', 'Pin');
    pinAction.setAttribute('aria-label', pinAction.textContent);
    const mediaAction = messageMenu.querySelector('[data-media-message]');
    mediaAction.hidden = !message.media?.provider_id;
    if (!mediaAction.hidden) syncFavoriteMessageMenu();
    if (mobileLayoutPreference.matches) {
      clearMobileMessageSelection();
      dismissMobileKeyboard();
      messageMenu.style.removeProperty('left');
      messageMenu.style.removeProperty('top');
      showPopover(messageMenu);
    } else if (coordinates) {
      showPopover(messageMenu);
      const menuRect = messageMenu.getBoundingClientRect();
      const width = menuRect.width || 210;
      const height = Math.min(menuRect.height || 280, window.innerHeight - 16);
      const left = Math.max(8, Math.min(window.innerWidth - width - 8, coordinates.x));
      const top = coordinates.y + height <= window.innerHeight - 8
        ? coordinates.y
        : Math.max(8, coordinates.y - height);
      messageMenu.style.left = `${left}px`; messageMenu.style.top = `${top}px`;
    } else positionPopover(messageMenu, target);
    messageMenu.scrollTop = 0;
  };

  const closeMessageMenu = () => {
    hidePopover(messageMenu);
    messageArea.querySelectorAll('.message-row.has-open-menu').forEach((item) => item.classList.remove('has-open-menu'));
  };

  const closeFloatingMenus = () => {
    closeMessageMenu(); hidePopover(headerMenu); closeChatCardMenu();
  };


  const takeMenuReplySelection = () => {
    const selected = menuReplySelection;
    menuReplySelection = null;
    return selected;
  };

  return { positionPopover, openChatCardMenu, closeChatCardMenu, selectedReplyFragment,
    openMessageMenu, closeMessageMenu, closeFloatingMenus, takeMenuReplySelection };
};
})();
