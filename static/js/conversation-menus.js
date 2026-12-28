(() => {
'use strict';

window.TaktConversationMenus = ({
  app, messageArea, messageInput, chatCardMenu, messageMenu, headerMenu, messagesById, pinnedMessageIds,
  getState, getActiveChatId, onChatMenu, onMessageMenu, showPopover, hidePopover, showReplyTarget,
  scheduleDraftSave, hasSelectedTextWithin, isEditableOwnMessage, syncFavoriteMessageMenu, mobileLayoutPreference,
  clearMobileMessageSelection, dismissMobileKeyboard, tr, canSaveMessage, syncSavedAction,
}) => {
  let headerMenuSource = null;
  const closeHeaderMenu = (options) => {
    const source = headerMenuSource;
    headerMenuSource = null;
    const restore = options?.restoreFocus && source?.userId && !headerMenu.hidden
      && headerMenu.contains(document.activeElement);
    source?.anchor.setAttribute('aria-expanded', 'false');
    hidePopover(headerMenu);
    if (restore && source.anchor.isConnected && source.userId === getState()?.current_user?.id
        && source.chatId === getActiveChatId()) source.anchor.focus({ preventScroll: true });
  };

  const toggleHeaderMenu = (anchor, event) => {
    if (!headerMenu.hidden && headerMenu.dataset.closing !== 'true') return closeHeaderMenu();
    headerMenuSource = { anchor, userId: getState()?.current_user?.id, chatId: getActiveChatId() };
    anchor.setAttribute('aria-expanded', 'true');
    const rect = anchor.getBoundingClientRect();
    showPopover(headerMenu);
    const menuRect = headerMenu.getBoundingClientRect();
    const width = headerMenu.offsetWidth || menuRect.width || 210;
    const height = Math.min(headerMenu.offsetHeight || menuRect.height || 280, window.innerHeight - 16);
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width));
    const below = rect.bottom + 6;
    const above = rect.top - height - 6;
    const top = below + height <= window.innerHeight - 8 ? below : Math.max(8, above);
    headerMenu.style.left = `${left}px`; headerMenu.style.top = `${top}px`;
    if (event?.detail === 0) {
      // Wallpaper and call controls may be absent in this theme or conversation.
      headerMenu.scrollTop = 0;
      const first = [...headerMenu.querySelectorAll('button:not(:disabled)')].find(button =>
        button.getClientRects().length && getComputedStyle(button).visibility === 'visible');
      first?.focus({ preventScroll: true });
    }
  };

  const positionChatCardMenu = (x, y, alignRight = false) => {
    showPopover(chatCardMenu);
    const { width, height } = chatCardMenu.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, alignRight ? x - width : x));
    const top = Math.max(8, Math.min(window.innerHeight - height - 8, y));
    chatCardMenu.style.left = `${left}px`; chatCardMenu.style.top = `${top}px`;
    chatCardMenu.querySelector('button')?.focus({ preventScroll: true });
  };

  let cardMenuSource = null;
  const openChatCardMenu = (target, coordinates = null) => {
    const chatId = Number(target?.dataset.chatId || target?.closest?.('[data-chat-id]')?.dataset.chatId);
    if (!chatId) return;
    app.querySelectorAll('.view-card-menu-button[aria-expanded="true"]').forEach((button) => button.setAttribute('aria-expanded', 'false'));
    onChatMenu(chatId);
    const state = getState();
    const chat = state?.chats.find((item) => Number(item.id) === chatId);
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
    cardMenuSource = { chatId, userId: state?.current_user?.id, button: Boolean(trigger) };
    trigger?.setAttribute('aria-expanded', 'true');
    if (coordinates) positionChatCardMenu(coordinates.x, coordinates.y);
    else {
      const rect = target.getBoundingClientRect();
      positionChatCardMenu(rect.right, rect.bottom + 5, true);
    }
  };

  const closeChatCardMenu = (options) => {
    const source = cardMenuSource;
    cardMenuSource = null;
    const restore = options?.restoreFocus && source?.userId && !chatCardMenu.hidden
      && chatCardMenu.contains(document.activeElement);
    hidePopover(chatCardMenu);
    app.querySelectorAll('.view-card-menu-button[aria-expanded="true"]').forEach((button) => button.setAttribute('aria-expanded', 'false'));
    if (restore && source.userId === getState()?.current_user?.id) {
      // Realtime updates may have replaced the opener while the menu was open.
      const card = app.querySelector(`.view-card[data-chat-id="${source.chatId}"]`);
      const button = source.button && card?.querySelector('.view-card-menu-button');
      (button && button.getClientRects().length ? button : card)?.focus({ preventScroll: true });
    }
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
  const stack = messageMenu?.querySelector('.message-menu-stack');
  const picker = messageMenu?.querySelector('.reaction-picker');
  const actions = messageMenu?.querySelector('.message-menu-actions');
  const toggleReactions = picker?.querySelector('[data-menu-reactions]');
  const reactionMenu = actions?.querySelector('[data-message-action="more-reactions"]');
  const choices = [...(picker?.querySelectorAll('[data-message-reaction]') || [])];
  const more = actions?.querySelector('[data-menu-more]');
  const back = actions?.querySelector('[data-menu-back]');
  let anchorBubble, anchorPoint, placementFrame, leaveTimer, flyoutTarget;
  let resetPickerScroll = false, resetActionScroll = false;
  const clamp = (n, low, high) => Math.max(low, Math.min(n, high));
  const isMobileMenu = () => stack.classList.contains('is-mobile');
  const reactionsOpen = () => picker.classList.contains('is-expanded');
  const cancelLeave = () => {
    clearTimeout(leaveTimer);
    flyoutTarget = null;
  };
  const setExpanded = expanded => {
    cancelLeave();
    if (!expanded && isMobileMenu() && reactionsOpen()) {
      choices.forEach((button, index) => { button.hidden = index > 0; });
    }
    picker.classList.toggle('is-expanded', expanded);
    reactionMenu.setAttribute('aria-expanded', String(expanded));
    toggleReactions.setAttribute('aria-expanded', String(expanded));
    toggleReactions.setAttribute('aria-label', expanded ? tr('Свернуть реакции', 'Collapse reactions') : tr('Все реакции', 'All reactions'));
    resetPickerScroll = true;
  };

  const setMenuMode = mobile => {
    if (mobile === isMobileMenu()) return false;
    stack.classList.toggle('is-mobile', mobile);
    actions.classList.remove('is-expanded');
    if (mobile) stack.style.setProperty('--reaction-columns', 2);
    picker.style.removeProperty('left');
    picker.style.removeProperty('top');
    picker.setAttribute('role', mobile ? 'group' : 'menu');
    // Hide the extra rows before showing the stack. Fit the first row to the
    // measured width in placePhoneMenu once the viewport bounds are known.
    choices.forEach((button, index) => { button.hidden = mobile && index > 0; });
    return true;
  };

  // Keep the entire phone menu on one side of the selected message. Once
  // placed, expanding either section must not move the first row of emoji.
  const placePhoneMenu = (bubble, bounds, width, keepOrigin) => {
    const {top, bottom, left, right} = bounds;
    const gap = 8;
    const columns = Math.max(2, Math.floor((width - 12) / 44));
    const expanded = reactionsOpen();
    const fitChoices = () => {
      stack.style.setProperty('--reaction-columns', columns);
      choices.forEach((button, index) => {
        const hidden = !expanded && index >= columns - 1;
        if (button.hidden !== hidden) button.hidden = hidden;
      });
    };
    const edge = anchorBubble.closest('.outgoing') ? bubble.right - width : bubble.left;
    const above = bubble.top - gap - top;
    const below = bottom - bubble.bottom - gap;
    const room = Math.max(above, below);
    // At least a row of reactions and two actions. Tall media can fill the
    // entire viewport, in which case anchor the stack near the touch point.
    const beside = room >= 160;
    const limit = beside ? Math.min(room, bottom - top) : bottom - top;
    // A collapsed strip always measures one row. On initial opening, finish
    // reading all panel heights before writing the column count and position.
    if (expanded) {
      fitChoices();
      picker.style.maxHeight = Math.max(52, limit - 100) + 'px';
    }
    const strip = picker.offsetHeight + gap;
    let origin;
    if (keepOrigin) {
      origin = bounds.y + stack.offsetTop;
    } else if (beside) {
      const fullHeight = actions.scrollHeight + actions.offsetHeight - actions.clientHeight + strip;
      origin = below >= fullHeight || below >= above
        ? bubble.bottom + gap : bubble.top - gap - Math.min(limit, fullHeight);
    } else {
      const point = anchorPoint?.y ?? (bubble.top + bubble.bottom) / 2;
      origin = point - strip / 2;
    }
    if (!beside && !keepOrigin) origin = Math.min(origin, bottom - strip - actions.scrollHeight - 2);
    origin = clamp(origin, top, bottom - strip - 52);
    if (!expanded) fitChoices();
    stack.style.left = clamp(edge, left, right - width) - bounds.x + 'px';
    stack.style.top = origin - bounds.y + 'px';
    const end = beside && origin < bubble.top ? Math.min(bottom, bubble.top - gap) : bottom;
    actions.style.maxHeight = Math.max(0, end - origin - strip) + 'px';
  };

  const placeDesktopMenu = (bubble, bounds, width) => {
    const {top, bottom, left, right} = bounds;
    actions.style.maxHeight = Math.max(0, bottom - top) + 'px';
    const px = anchorPoint?.x ?? bubble.right;
    const y = clamp(anchorPoint?.y ?? bubble.top, top, bottom - actions.offsetHeight);
    let x = clamp(px + width <= right ? px : px - width, left, right - width);
    if (reactionsOpen()) {
      picker.style.maxHeight = Math.max(0,Math.min(bottom - top, 365)) + 'px';
      const flyWidth = picker.offsetWidth;
      const toLeft = x + width + flyWidth > right;
      if (toLeft) x = Math.max(left + flyWidth, x);
      picker.style.left = (toLeft ? -flyWidth : width) + 'px';
      const row = reactionMenu.offsetTop - actions.scrollTop;
      picker.style.top = clamp(row, top - y, bottom - y - picker.offsetHeight) + 'px';
    }
    stack.style.left = x - bounds.x + 'px';
    stack.style.top = y - bounds.y + 'px';
  };

  const placeMessageMenu = (keepOrigin = false) => {
    if (!anchorBubble || messageMenu.hidden) return;
    if (!messageArea.contains(anchorBubble)) return closeMessageMenu();
    const bubble = anchorBubble.getBoundingClientRect();
    const frame = messageMenu.getBoundingClientRect();
    const view = window.visualViewport;
    const bounds = {
      x:frame.left, y:frame.top,
      top:Math.max(frame.top, view?.offsetTop || 0),
      left:Math.max(frame.left, view?.offsetLeft || 0),
      bottom:Math.min(frame.bottom, view ? view.offsetTop + view.height : innerHeight),
      right:Math.min(frame.right, view ? view.offsetLeft + view.width : innerWidth),
    };
    const available = Math.max(0, bounds.right - bounds.left);
    const mobile = mobileLayoutPreference.matches || available < 530;
    if (setMenuMode(mobile)) {
      setExpanded(false);
      keepOrigin = false;
    }
    stack.style.maxWidth = available < frame.width ? available + 'px' : '';
    const width = stack.offsetWidth;
    // Setting scrollTop can force layout. Batch both resets with the first
    // width measurement and preserve user scroll on viewport-only changes.
    if (resetPickerScroll) picker.scrollTop = 0;
    if (resetActionScroll) actions.scrollTop = 0;
    resetPickerScroll = resetActionScroll = false;
    if (mobile) placePhoneMenu(bubble, bounds, width, keepOrigin);
    else placeDesktopMenu(bubble, bounds, width);
  };
  const queuePlacement = () => {
    if (!anchorBubble || placementFrame) return;
    placementFrame = requestAnimationFrame(() => { placementFrame = null; placeMessageMenu(); });
  };
  const setMenuPage = (extra, focus) => {
    actions.classList.toggle('is-expanded', extra);
    resetActionScroll = true;
    setExpanded(false);
    placeMessageMenu(Boolean(focus));
    focus?.focus({preventScroll:true});
  };
  const togglePicker = (expanded, focus) => {
    if (!anchorBubble) return;
    setExpanded(expanded);
    placeMessageMenu(true);
    if (focus) {
      const trigger = isMobileMenu() ? toggleReactions : reactionMenu;
      (expanded ? choices[0] : trigger).focus({preventScroll:true});
    }
  };
  if (messageArea && messageMenu) {
    window.addEventListener('resize', queuePlacement);
    window.visualViewport?.addEventListener('resize', queuePlacement);
    window.visualViewport?.addEventListener('scroll', queuePlacement);
    messageArea.addEventListener('scroll', queuePlacement, {passive:true});
    more.addEventListener('click', () => setMenuPage(true, back));
    back.addEventListener('click', () => setMenuPage(false, more));
    toggleReactions.addEventListener('click', () => togglePicker(!reactionsOpen(), true));
    const quick = actions.querySelector('.desktop-reactions');
    for (const emoji of ['👎', '❤️', '👍', '😂']) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.quickReaction = emoji;
      button.textContent = emoji;
      quick.append(button);
    }
    reactionMenu.addEventListener('click', () => togglePicker(true, true));
    reactionMenu.addEventListener('pointerenter', event => {
      if (event.pointerType === 'mouse' && !isMobileMenu()) togglePicker(true, false);
    });
    const armLeave = () => {
      clearTimeout(leaveTimer);
      leaveTimer = setTimeout(() => togglePicker(false, false), 230);
    };
    const scheduleLeave = event => {
      if (event.pointerType !== 'mouse' || isMobileMenu() || !reactionsOpen()) return;
      cancelLeave();
      if (event.currentTarget === reactionMenu) {
        const {left, right, top, bottom} = picker.getBoundingClientRect();
        flyoutTarget = {left, right, top:Math.min(top, event.clientY) - 8, bottom:Math.max(bottom, event.clientY) + 8,
          distance:Math.max(0, left - event.clientX, event.clientX - right)};
      }
      armLeave();
    };
    // A slow diagonal to a distant emoji can cross several other action rows.
    // Extend the grace period only while the pointer approaches the flyout.
    messageMenu.addEventListener('pointermove', event => {
      if (!flyoutTarget || event.pointerType !== 'mouse') return;
      const {left, right, top, bottom, distance} = flyoutTarget;
      const next = Math.max(0, left - event.clientX, event.clientX - right);
      if (next < distance && event.clientY >= top && event.clientY <= bottom) {
        flyoutTarget.distance = next;
        armLeave();
      }
    });
    picker.addEventListener('pointerenter', cancelLeave);
    picker.addEventListener('pointerleave', scheduleLeave);
    reactionMenu.addEventListener('pointerleave', scheduleLeave);
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !anchorBubble || !reactionsOpen()) return;
      event.preventDefault();
      event.stopPropagation();
      togglePicker(false, true);
    }, true);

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
      if (event.key === 'ArrowRight' && event.target === reactionMenu) {
        event.preventDefault();
        togglePicker(true, true);
        return;
      }
      if (event.key === 'ArrowLeft' && !isMobileMenu() && reactionsOpen()) {
        event.preventDefault();
        togglePicker(false, true);
        return;
      }
      if (event.key === 'ArrowRight' && event.target === more) {
        event.preventDefault();
        setMenuPage(true, back);
        return;
      }
      if (event.key === 'ArrowLeft' && actions.classList.contains('is-expanded') && actions.contains(event.target)) {
        event.preventDefault();
        setMenuPage(false, more);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (actions.classList.contains('is-expanded')) return setMenuPage(false, more);
        const anchor = keyboardAnchor;
        closeMessageMenu();
        if (anchor?.isConnected) anchor.focus({preventScroll:true});
        return;
      }
      if (event.key === 'Tab') { closeMessageMenu(); return; }
      const keys = ['Home','End','ArrowLeft','ArrowUp','ArrowRight','ArrowDown'];
      if (!keys.includes(event.key)) return;
      event.preventDefault();
      const items = !isMobileMenu() && reactionsOpen() ? choices : menuChoices();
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
    const restricted = chat?.current_role === 'restricted';
    picker.hidden = restricted;
    reactionMenu.hidden = restricted;
    const desktopReactions = actions.querySelector('.desktop-reactions');
    if (desktopReactions) desktopReactions.hidden = restricted;
    for (const choice of messageMenu.querySelectorAll('[data-message-reaction], [data-quick-reaction]')) {
      const emoji = choice.dataset.messageReaction || choice.dataset.quickReaction;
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
    messageMenu.querySelector('[data-edit-own-message]').hidden = restricted || !isEditableOwnMessage(message);
    messageMenu.querySelector('[data-delete-own-message]').hidden = restricted || !message.mine;
    messageMenu.querySelector('[data-report-message]').hidden = message.mine || message.kind === 'system' || Boolean(message.reported);
    const pinAction = messageMenu.querySelector('[data-menu-pin-label]');
    if (pinAction) pinAction.hidden = readOnly;
    const isPinned = pinnedMessageIds.has(String(message.id));
    (pinAction.querySelector('[data-action-label]') || pinAction).textContent = isPinned ? tr('Открепить', 'Unpin') : tr('Закрепить', 'Pin');
    pinAction.setAttribute('aria-label', pinAction.textContent);
    const mediaAction = messageMenu.querySelector('[data-media-message]');
    mediaAction.hidden = !message.media?.provider_id;
    if (!mediaAction.hidden) syncFavoriteMessageMenu();
    reactionMenu.querySelector('span').textContent = tr('Добавить реакцию', 'Add reaction');
    more.querySelector('span').textContent = tr('Ещё', 'More');
    back.querySelector('span').textContent = tr('Назад', 'Back');
    if (mobileLayoutPreference.matches) {
      clearMobileMessageSelection();
      dismissMobileKeyboard();
    }
    anchorBubble = row.querySelector('.message-bubble') || row;
    anchorPoint = coordinates;
    setMenuMode(mobileLayoutPreference.matches);
    showPopover(messageMenu);
    setMenuPage(false);
    if (!coordinates && target.matches?.('.message-menu-trigger:focus-visible')) {
      keyboardAnchor = target;
      menuChoices().find(button => button.dataset.action)?.focus({preventScroll:true});
    }
  };

  const closeMessageMenu = (options) => {
    keyboardAnchor = null;
    cancelLeave();
    anchorBubble = anchorPoint = null;
    // A native modal immediately makes the rest of the document inert.
    // Remove its source menu before that style pass instead of animating
    // the whole list of reactions underneath the confirmation.
    if (options?.beforeDialog && messageMenu) messageMenu.hidden = true;
    else hidePopover(messageMenu);
    messageArea.querySelectorAll('.message-row.has-open-menu').forEach((item) => item.classList.remove('has-open-menu'));
  };

  const closeFloatingMenus = (options) => {
    closeMessageMenu(options); closeHeaderMenu(options); closeChatCardMenu(options);
  };


  const takeMenuReplySelection = () => {
    const selected = menuReplySelection;
    menuReplySelection = null;
    return selected;
  };

  return { toggleHeaderMenu, closeHeaderMenu, openChatCardMenu, closeChatCardMenu, selectedReplyFragment,
    openMessageMenu, closeMessageMenu, closeFloatingMenus, takeMenuReplySelection };
};
})();
