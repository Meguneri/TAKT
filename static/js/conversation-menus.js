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
    const width = popover.offsetWidth || menuRect.width || 210;
    const height = Math.min(popover.offsetHeight || menuRect.height || 280, window.innerHeight - 16);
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

  // One shared tooltip avoids binding listeners to every recycled row.
  let editTip, tipTimer, keyboardAnchor;
  function hideEditTip() {
    clearTimeout(tipTimer);
    editTip?.remove();
    editTip = null;
  }
  function showEditTip(button) {
    hideEditTip();
    const tip = document.createElement('div');
    tip.className = 'message-edit-hint';
    tip.setAttribute('role','tooltip');
    tip.textContent = button.getAttribute('aria-label');
    document.body.append(tip);
    const rect = button.getBoundingClientRect();
    const left = Math.max(8, Math.min(innerWidth-tip.offsetWidth-8, rect.left + (rect.width-tip.offsetWidth)/2));
    tip.style.left = left+'px';
    tip.style.top = (rect.top >= tip.offsetHeight+12 ? rect.top-tip.offsetHeight-6 : rect.bottom+6)+'px';
    editTip = tip;
    tipTimer = setTimeout(hideEditTip, 2400);
  }
  const menuChoices = () => [...messageMenu.querySelectorAll('button:not(:disabled)')].filter(b => b.getClientRects().length);
  const picker = messageMenu?.querySelector('.reaction-picker');
  const actions = messageMenu?.querySelector('.message-menu-actions');
  const toggleReactions = picker?.querySelector('[data-menu-reactions]');
  const more = actions?.querySelector('[data-menu-more]');
  const back = actions?.querySelector('[data-menu-back]');
  let anchorBubble, anchorPoint, placementFrame;

  // The original bubble stays in the timeline. Place just the two glass
  // surfaces around it, inside the visible WebView and its safe insets.
  const placeMessageMenu = () => {
    if (!anchorBubble || messageMenu.hidden) return;
    if (!messageArea.contains(anchorBubble)) return closeMessageMenu();
    const b = anchorBubble.getBoundingClientRect();
    const frame = messageMenu.getBoundingClientRect();
    const view = window.visualViewport;
    const top = Math.max(0, (view?.offsetTop || 0) - frame.top);
    const bottom = Math.min(frame.height, (view ? view.offsetTop + view.height : innerHeight) - frame.top);
    const gap = 8;
    const clamp = (n, low, high) => Math.max(low, Math.min(n, high));
    const end = b.left + b.right > frame.left + frame.right;
    const place = (panel, y) => {
      const x = (end ? b.right - panel.offsetWidth : b.left) - frame.left;
      panel.style.left = clamp(x, 0, frame.width - panel.offsetWidth) + 'px';
      panel.style.top = clamp(y, top, bottom - panel.offsetHeight) + 'px';
      panel.style.transformOrigin = (end ? 'right ' : 'left ') + (y < upper ? 'bottom' : 'top');
    };
    const upper = b.top - frame.top - gap;
    const lower = b.bottom - frame.top + gap;
    const above = upper - top, below = bottom - lower;
    picker.style.maxHeight = Math.max(0, bottom - top) + 'px';
    const strip = picker.offsetHeight;
    if (actions.hidden) {
      place(picker, above >= strip || above > below ? upper - strip : lower);
      return;
    }
    const full = actions.scrollHeight + actions.offsetHeight - actions.clientHeight;
    const down = below >= full || (above < full && below >= above);
    const together = (down ? above : below) < strip || (!down && above >= full + gap + strip);
    const room = (down ? below : above) - (together ? strip + gap : 0);
    const available = Math.max(0, bottom - top - strip - gap);
    // A quote, video or tall message can fill the entire viewport. Keep
    // the controls together near the pointer, not on opposite screen edges.
    const long = room < 150;
    actions.style.maxHeight = Math.min(available, long ? available : room) + 'px';
    const height = actions.offsetHeight;
    if (long || together) {
      const point = anchorPoint?.y ?? (b.top + b.bottom) / 2;
      const start = long ? point - frame.top - strip / 2 : down ? lower : upper - strip - gap - height;
      const y = clamp(start, top, bottom - strip - gap - height);
      place(picker, down ? y : y + height + gap);
      place(actions, down ? y + strip + gap : y);
    } else {
      place(picker, down ? upper - strip : lower);
      place(actions, down ? lower : upper - height);
    }
  };
  const queuePlacement = () => {
    if (!anchorBubble || placementFrame) return;
    placementFrame = requestAnimationFrame(() => { placementFrame = null; placeMessageMenu(); });
  };
  const setMenuPage = (extra, expanded, focus) => {
    actions.classList.toggle('is-expanded', extra);
    actions.hidden = expanded;
    actions.scrollTop = picker.scrollTop = 0;
    picker.classList.toggle('is-expanded', expanded);
    toggleReactions.setAttribute('aria-expanded', String(expanded));
    toggleReactions.setAttribute('aria-label', expanded ? tr('Свернуть реакции', 'Collapse reactions') : tr('Все реакции', 'All reactions'));
    placeMessageMenu();
    focus?.focus({preventScroll:true});
  };
  if (messageArea && messageMenu) {
    window.addEventListener('resize', queuePlacement);
    window.visualViewport?.addEventListener('resize', queuePlacement);
    messageArea.addEventListener('scroll', queuePlacement, {passive:true});
    more.addEventListener('click', () => setMenuPage(true, false, back));
    back.addEventListener('click', () => setMenuPage(false, false, more));
    toggleReactions.addEventListener('click', () => {
      const expanded = !actions.hidden;
      setMenuPage(actions.classList.contains('is-expanded'), expanded, expanded ? picker.querySelector('button') : toggleReactions);
    });
    // Some WebViews capture the pointer for swipe-to-reply and never send
    // contextmenu. Do not steal native text selection, links or a drag.
    let hold, suppressHoldClick = false;
    const cancelHold = () => {
      if (hold) clearTimeout(hold.timer);
      hold = null;
    };
    document.addEventListener('pointerdown', () => { cancelHold(); suppressHoldClick = false; }, true);
    messageArea.addEventListener('pointerdown', event => {
      if (!mobileLayoutPreference.matches || !event.isPrimary || event.pointerType !== 'touch' || event.button !== 0) return;
      const target = event.target;
      const row = target.closest('.message-row[data-message-id]');
      if (!row || !target.closest('.message-bubble') || row.matches('.is-editing,.is-deleted,.is-failed,.is-pending,.is-system')
          || target.closest('button,a,input,textarea,select,video,audio,[role="button"],[contenteditable],[data-open-media]')) return;
      const chat = getActiveChatId();
      hold = {id:event.pointerId, x:event.clientX, y:event.clientY, timer:setTimeout(() => {
        hold = null;
        if (getActiveChatId() !== chat || !messageArea.contains(row) || document.hidden
            || !mobileLayoutPreference.matches || !messageMenu.hidden || hasSelectedTextWithin?.(row)) return;
        openMessageMenu(row);
        if (!messageMenu.hidden) suppressHoldClick = true;
      }, 530)};
    }, {passive:true});
    messageArea.addEventListener('pointermove', event => {
      if (hold && (event.pointerId !== hold.id || Math.hypot(event.clientX-hold.x,event.clientY-hold.y)>8)) cancelHold();
    }, {passive:true});
    for (const type of ['pointercancel','pointerup','contextmenu','visibilitychange']) {
      document.addEventListener(type, cancelHold, true);
    }
    window.addEventListener('blur', cancelHold);
    messageArea.addEventListener('scroll', cancelHold, {passive:true});
    document.addEventListener('click', event => {
      if (!suppressHoldClick) return;
      // Opening the sheet under the finger can retarget touchend's click
      // to an action in the sheet. Any new pointerdown clears this flag.
      suppressHoldClick = false;
      if (event.detail) {
        event.preventDefault();
        event.stopPropagation();
      }
    }, true);

    for (const type of ['pointerover','focusin','click']) messageArea.addEventListener(type, event => {
      if (type === 'pointerover' && event.pointerType === 'touch') return;
      const button = event.target.closest?.('button.message-edited');
      if (button) showEditTip(button);
    });
    messageArea.addEventListener('pointerout', event => {
      if (editTip && event.pointerType !== 'touch' && event.target.closest?.('.message-edited')) hideEditTip();
    });
    messageArea.addEventListener('focusout', hideEditTip);
    messageArea.addEventListener('scroll', () => { if (editTip) hideEditTip(); }, {passive:true});
    window.addEventListener('resize', hideEditTip);
    const actionIcons = {reply:'reply', copy:'copy', forward:'forward', edit:'pencil', save:'star', favorite:'star',
      pin:'pin', later:'clock', 'dispute-analysis':'stars', report:'flag', delete:'trash'};
    for (const button of actions.querySelectorAll('button[data-action]')) {
      const icon = actionIcons[button.dataset.action.slice(5)];
      if (!icon) continue;
      const label = document.createElement('span');
      label.dataset.actionLabel = '';
      label.append(...button.childNodes);
      button.innerHTML = '<svg class="ui-icon" aria-hidden="true"><use href="#icon-'+icon+'"/></svg>';
      button.append(label);
      button.setAttribute('role', 'menuitem');
    }
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && editTip) { hideEditTip(); event.preventDefault(); event.stopPropagation(); }
    }, true);
    messageArea.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
      if (event.target.closest('input,textarea,[contenteditable="true"],video,audio,[data-inline-message-editor]')) return;
      const row = event.target.closest('.message-row[data-message-id]');
      if (!row || !row.querySelector('.message-menu-trigger')) return;
      event.preventDefault();
      openMessageMenu(event.target);
      if (!messageMenu.hidden) {
        keyboardAnchor = event.target;
        menuChoices().find(button => button.dataset.action)?.focus({preventScroll:true});
      }
    });
    messageMenu.addEventListener('keydown', event => {
      if (event.key === 'ArrowRight' && event.target === more) {
        event.preventDefault();
        setMenuPage(true, false, back);
        return;
      }
      if (event.key === 'ArrowLeft' && actions.classList.contains('is-expanded') && actions.contains(event.target)) {
        event.preventDefault();
        setMenuPage(false, false, more);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (actions.hidden) return setMenuPage(actions.classList.contains('is-expanded'), false, toggleReactions);
        if (actions.classList.contains('is-expanded')) return setMenuPage(false, false, more);
        const anchor = keyboardAnchor;
        closeMessageMenu();
        if (anchor?.isConnected) anchor.focus({preventScroll:true});
        return;
      }
      if (event.key === 'Tab') { closeMessageMenu(); return; }
      const keys = ['Home','End','ArrowLeft','ArrowUp','ArrowRight','ArrowDown'];
      if (!keys.includes(event.key)) return;
      event.preventDefault();
      const items = menuChoices();
      const next = items.indexOf(event.target) + (['ArrowUp','ArrowLeft'].includes(event.key) ? -1 : 1);
      items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length-1 : (next+items.length)%items.length]?.focus();
    });
  }

  const openMessageMenu = (target, coordinates = null) => {
    const row = target.closest('.message-row');
    const message = messagesById.get(String(row?.dataset.messageId));
    if (!message || message.deleted) return;
    hideEditTip();
    keyboardAnchor = null;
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
    (pinAction.querySelector('[data-action-label]') || pinAction).textContent = isPinned ? tr('Открепить', 'Unpin') : tr('Закрепить', 'Pin');
    pinAction.setAttribute('aria-label', pinAction.textContent);
    const mediaAction = messageMenu.querySelector('[data-media-message]');
    mediaAction.hidden = !message.media?.provider_id;
    if (!mediaAction.hidden) syncFavoriteMessageMenu();
    more.querySelector('span').textContent = tr('Ещё', 'More');
    back.querySelector('span').textContent = tr('Назад', 'Back');
    if (mobileLayoutPreference.matches) {
      clearMobileMessageSelection();
      dismissMobileKeyboard();
    }
    anchorBubble = row.querySelector('.message-bubble') || row;
    anchorPoint = coordinates;
    showPopover(messageMenu);
    setMenuPage(false, false);
    if (!coordinates && target.matches?.('.message-menu-trigger:focus-visible')) {
      keyboardAnchor = target;
      menuChoices().find(button => button.dataset.action)?.focus({preventScroll:true});
    }
  };

  const closeMessageMenu = () => {
    keyboardAnchor = null;
    anchorBubble = anchorPoint = null;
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
