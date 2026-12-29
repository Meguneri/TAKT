(() => {
'use strict';

window.TaktMessageRows = ({
  make, tr, iconMarkup, getLocale, getCurrentUser, getMessageChat = () => null, isSavedChat = () => false, setAvatar, formatTime, calendarDateKey,
  extractMessageLinks, firstMessageUrl, replyLinkPresentation, appendHotsText, hasHotsEmoji,
  compactMediaPreview, compactMessagePreviewText, messageAttachmentAlbum, messageAttachment, providerMedia,
  previewableAttachmentKind, isGeneratedAlbumBody, messageLinkPreview, attachmentUploadState, canReachServer,
  messagesById, conversationWindows, messageReactions, animateReactionRemoval,
}) => {
  const attachmentContentSignature = (attachment) => {
    if (!attachment) return attachment;
    // Geometry and upload progress are mutable presentation state. Rebuilding
    // the media subtree for every progress event visibly flashes images/video.
    const { width, height, upload_state, upload_progress, ...content } = attachment;
    return content;
  };

  const messageBodyElement = (body) => {
    const paragraph = make('p', 'message-body');
    const appendInline = (node, text) => {
      // Keep skin tones, flags and joined emoji together. Links and code bypass this renderer.
      let cursor = 0;
      const emoji = /\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3|(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F)\uFE0F?\p{Emoji_Modifier}?(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*/gu;
      for (const match of text.matchAll(emoji)) {
        if (match.index > cursor) appendHotsText(node, text.slice(cursor, match.index));
        node.append(make('span', 'inline-emoji', match[0]));
        cursor = match.index + match[0].length;
      }
      if (cursor < text.length) appendHotsText(node, text.slice(cursor));
    };
    if (globalThis.TaktTextFormatting) return globalThis.TaktTextFormatting.render(paragraph, body, (target, text) => {
      let cursor = 0;
      for (const match of extractMessageLinks(text)) {
        appendInline(target, text.slice(cursor, match.index));
        const link = make('a', 'message-link', match.text); link.href = match.href; link.target = '_blank'; link.rel = 'noopener noreferrer';
        target.append(link); cursor = match.end;
      }
      appendInline(target, text.slice(cursor));
    });
    const value = String(body || '');
    let cursor = 0;
    for (const match of extractMessageLinks(value)) {
      if (match.index > cursor) {
        const text = value.slice(cursor, match.index);
        if (text.includes(':hots_') || text.includes(':takt_')) appendHotsText(paragraph, text); else paragraph.append(document.createTextNode(text));
      }
      const link = make('a', 'message-link', match.text);
      link.href = match.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.setAttribute('aria-label', `${tr('Открыть ссылку', 'Open link')}: ${match.text}`);
      paragraph.append(link);
      cursor = match.end;
    }
    if (cursor < value.length) {
      const text = value.slice(cursor);
      if (text.includes(':hots_') || text.includes(':takt_')) appendHotsText(paragraph, text); else paragraph.append(document.createTextNode(text));
    }
    return paragraph;
  };

  // Only official feed chats get publication cards. Shared posts remain
  // ordinary messages, preserving their selectable text and original URL.
  const feedPublication = (message) => {
    const body = message.body;
    if (!body?.includes('\n\nИсточник: ') || message.deleted || message.forward) return null;
    const key = getMessageChat(message.chat_id)?.feed_key;
    if (key !== 'news' && key !== 'memes') return null;
    const source = key === 'news' ? 'Коммерсантъ' : 'Пикабу';
    const marker = '\n\nИсточник: ' + source + '\n';
    const boundary = body.lastIndexOf(marker);
    if (boundary < 1) return null;
    const url = body.slice(boundary + marker.length);
    const allowed = key === 'news' ? /^https:\/\/(?:www\.)?kommersant\.ru\/[^\s]*$/ :
      /^https:\/\/(?:www\.)?pikabu\.ru\/story\/[^/\s]+_\d+\/?$/;
    if (!allowed.test(url)) return null;
    const [title, ...excerpt] = body.slice(0, boundary).split('\n\n');
    const article = make('div', 'message-body feed-publication');
    const heading = messageBodyElement(title);
    heading.className = 'feed-publication-title';
    article.append(heading);
    if (excerpt.length) {
      const text = messageBodyElement(excerpt.join('\n\n'));
      text.className = 'feed-publication-excerpt';
      article.append(text);
    }
    const link = make('a', 'message-link feed-publication-source', source);
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.setAttribute('aria-label', tr('Открыть оригинал', 'Open original') + ' · ' + source);
    const arrow = make('span');
    arrow.innerHTML = iconMarkup('external-link');
    arrow.setAttribute('aria-hidden', 'true');
    link.append(arrow);
    article.append(link);
    return { article, previewBody: body.slice(0, boundary) };
  };

  // The reply payload has a display name, not an identity. Only a matching
  // original from this conversation may supply a portrait or a "You" label.
  const replySource = message => {
    const id = Number(message.reply?.id), chatId = Number(message.chat_id);
    if (!chatId || !(id > 0) || id <= Number(getMessageChat(chatId)?.history_after || 0)) return null;
    let original = messagesById?.get(String(id));
    if (!original) {
      // A source may be outside the mounted rows. Search the ordered local
      // history without indexing a whole conversation or requesting old pages.
      const items = conversationWindows?.get(chatId)?.messages;
      let lo = 0, hi = items?.length || 0;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const key = Number(items[mid].id);
        if (key === id) { original = items[mid]; break; }
        if (key < id) lo = mid + 1;
        else hi = mid;
      }
    }
    if (!original || Number(original.chat_id) !== chatId || Number(original.id) !== id ||
        original.deleted || original.deleted_at || original.failed || original.pending || original.provisional) return null;
    return original;
  };

  const replyIdentity = message => {
    const source = replySource(message);
    return source && [source.sender_id, source.mine, source.avatar];
  };

  const authorTone = (name, mine) => {
    if (mine) return 'mint';
    let tone = 0;
    for (const c of name) tone = (tone * 31 + c.codePointAt(0)) >>> 0;
    return ['peach', 'lilac', 'sky'][tone % 3];
  };

  const messageSignature = (message) => JSON.stringify({
    id: message.id, body: message.body, kind: message.kind, mine: message.mine,
    sender_id: message.sender_id, sender: message.sender, avatar: message.avatar,
    edited_at: message.edited_at, deleted_at: message.deleted_at,
    // Queue and transfer progress update the existing receipt in place.
    deleted: message.deleted, pending: message.pending, failed: message.failed, send_error: message.send_error,
    attachment: attachmentContentSignature(message.attachment),
    attachments: message.attachments?.map(attachmentContentSignature),
    media: message.media ? {
      provider: message.media.provider, provider_id: message.media.provider_id,
      kind: message.media.kind, url: message.media.url, preview_url: message.media.preview_url,
      title: message.media.title,
    } : null,
    // POST and history serialize the same quote fields in different orders.
    reply: message.reply && Object.keys(message.reply).sort().map(key => [key, message.reply[key]]),
    replyIdentity: message.reply && replyIdentity(message),
    forward: message.forward, transcript: message.transcript,
  });

  const isSingleEmoji = (value) => /^(?:\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*)$/u.test(String(value || '').trim())
    || (hasHotsEmoji(String(value || '').trim()));
  const isCompactMessage = (message, chatKind, visibleBody) => (chatKind === 'direct' || chatKind === 'group')
    && !message.deleted && !message.failed && !message.attachment && !message.attachments?.length && !message.media && !message.reply
    && !message.transcript && !message.forward && !firstMessageUrl(visibleBody) && !String(visibleBody || '').includes('\n')
    && String(visibleBody || '').length <= 72;

  const messageAuthorKey = (message) => String(message.sender_id || `${message.mine ? 'mine' : 'peer'}:${message.sender || ''}`);

  const messagePortrait = (message, senderName) => {
    const avatarValue = message.avatar || (message.mine ? getCurrentUser()?.avatar : '') || senderName;
    const avatarFallback = message.mine ? (getCurrentUser()?.display_name || senderName) : senderName;
    const avatar = setAvatar(make('button', `message-author-avatar${message.mine ? ' is-mine' : ''}`), avatarValue, avatarFallback, message.sender_id);
    avatar.type = 'button';
    if (message.mine) {
      avatar.dataset.action = 'open-own-profile';
      avatar.setAttribute('aria-label', tr('Открыть свой профиль', 'Open your profile'));
    } else {
      avatar.dataset.action = 'open-peer-profile'; avatar.dataset.profileMessageId = message.id;
      avatar.setAttribute('aria-label', `${tr('Открыть профиль', 'Open profile')}: ${senderName}`);
    }
    return avatar;
  };

  const retainMessageAvatar = (currentRow, nextRow, message) => {
    const current = currentRow?.querySelector?.(':scope > .message-author-avatar');
    const replacement = nextRow?.querySelector?.(':scope > .message-author-avatar');
    if (!current || !replacement || currentRow.dataset.messageAuthorKey !== messageAuthorKey(message)) return;
    current.className = replacement.className;
    current.type = replacement.type;
    for (const name of ['action', 'profileMessageId']) {
      if (replacement.dataset[name]) current.dataset[name] = replacement.dataset[name];
      else delete current.dataset[name];
    }
    const label = replacement.getAttribute('aria-label');
    if (label) current.setAttribute('aria-label', label); else current.removeAttribute('aria-label');
    const senderName = message.mine ? tr('Вы', 'You') : (message.sender || tr('Собеседник', 'Contact'));
    const avatarValue = message.avatar || (message.mine ? getCurrentUser()?.avatar : '') || senderName;
    const avatarFallback = message.mine ? (getCurrentUser()?.display_name || senderName) : senderName;
    setAvatar(current, avatarValue, avatarFallback, message.sender_id);
    replacement.replaceWith(current);
  };

  const isMessageGroupStart = (message, previousMessage) => {
    if (message?.kind === 'system' || previousMessage?.kind === 'system') return true;
    if (!previousMessage || messageAuthorKey(message) !== messageAuthorKey(previousMessage)) return true;
    if (calendarDateKey(message.created_at) !== calendarDateKey(previousMessage.created_at)) return true;
    const createdAt = Date.parse(message.created_at || '');
    const previousCreatedAt = Date.parse(previousMessage.created_at || '');
    return !Number.isFinite(createdAt) || !Number.isFinite(previousCreatedAt) || createdAt - previousCreatedAt > 5 * 60 * 1000;
  };

  const isMessageGroupStartAfterRow = (message, previousRow) => {
    if (message?.kind === 'system' || previousRow?.classList.contains('is-system')) return true;
    if (!previousRow || previousRow.dataset.messageAuthorKey !== messageAuthorKey(message)) return true;
    if (calendarDateKey(message.created_at) !== calendarDateKey(previousRow.dataset.messageCreatedAt)) return true;
    const createdAt = Date.parse(message.created_at || '');
    const previousCreatedAt = Date.parse(previousRow.dataset.messageCreatedAt || '');
    return !Number.isFinite(createdAt) || !Number.isFinite(previousCreatedAt) || createdAt - previousCreatedAt > 5 * 60 * 1000;
  };

  const syncMessageQuickActions = (bubble, message) => {
    if (!bubble) return;
    const current = [...bubble.children].find((child) => child.classList.contains('message-quick-actions')) || null;
    const available = !message.pending && !message.failed && !message.deleted;
    if (!available) { current?.remove(); return; }
    if (current) return;
    const actions = make('div', 'message-quick-actions');
    const menuButton = make('button', 'message-menu-trigger');
    const menuLabel = tr('Ещё действия', 'More actions');
    menuButton.innerHTML = iconMarkup('more');
    menuButton.type = 'button';
    menuButton.dataset.action = 'message-menu';
    menuButton.dataset.tooltip = menuLabel;
    menuButton.setAttribute('aria-haspopup','menu');
    menuButton.setAttribute('aria-keyshortcuts','Shift+F10');
    menuButton.setAttribute('aria-label', menuLabel);
    actions.append(menuButton);
    bubble.append(actions);
  };

  const syncAttachmentUploadStates = (row, message) => {
    if (!row?.querySelectorAll) return;
    const attachments = message.attachments?.length ? message.attachments : [message.attachment].filter(Boolean);
    const badges = [...row.querySelectorAll('[data-attachment-upload-state]')];
    badges.forEach((badge, index) => {
      const next = attachmentUploadState(attachments[index]);
      if (next) {
        // Preserve the badge's visual state during frequent byte progress events.
        // Replacing the DOM node restarted its transition on every callback.
        if (badge.className !== next.className) badge.className = next.className;
        if (badge.textContent !== next.textContent) badge.textContent = next.textContent;
        if (badge.title !== next.title) { badge.title = next.title; badge.setAttribute('aria-label', next.title); }
      } else badge.remove();
    });
  };

  const messageUploadStatusLabel = (message) => {
    if (message.queued) {
      if (typeof navigator !== 'undefined' && !canReachServer()) return tr('Ждёт сети', 'Waiting for network');
      const current = message.attachments?.[(message.upload_index || 1) - 1] || message.attachment;
      if (message.send_error && current?.kind === 'image') return tr('Повторим отправку', 'Will retry');
      return tr('В очереди', 'Queued');
    }
    const value = Math.max(0, Math.min(99, Number(message.upload_progress || 0)));
    return (message.upload_total > 1 ? `${tr('Файл', 'File')} ${message.upload_index}/${message.upload_total} · ` : '') + `${value}%`;
  };

  const rowStateSignatures = new WeakMap();
  const rowStateSignature = (message, chatKind) =>
    JSON.stringify([getLocale(), chatKind, canReachServer(), message]);
  const syncReceipt = (receipt, message) => {
    const saved = isSavedChat(message.chat_id);
    const receiptStatus = message.failed ? 'failed' : message.queued ? 'queued' : message.pending ? 'sending' : saved ? 'saved' : message.read_at ? 'read' : message.delivered_at ? 'delivered' : 'sent';
    const receiptLabel = message.failed ? tr('Ошибка отправки', 'Send failed') : message.queued ? tr('В очереди', 'Queued') : message.pending ? tr('Отправляется', 'Sending') : saved ? tr('В избранном', 'Saved') : message.read_at ? tr('Прочитано', 'Read') : message.delivered_at ? tr('Доставлено, не прочитано', 'Delivered, unread') : tr('Отправлено', 'Sent');
    if (receipt.dataset.status === receiptStatus && receipt.title === receiptLabel) return;
    receipt.dataset.status = receiptStatus;
    receipt.textContent = receiptStatus === 'failed' ? '!' : '';
    if (receiptStatus === 'sent' || receiptStatus === 'delivered') receipt.innerHTML = iconMarkup('mail');
    if (receiptStatus === 'read') receipt.innerHTML = iconMarkup('mail-open');
    if (receiptStatus === 'saved') receipt.innerHTML = iconMarkup('star');
    receipt.setAttribute('aria-label', receiptLabel); receipt.title = receiptLabel;
  };

  const syncMessageRowState = (row, message, chatKind = 'direct', contentSignature) => {
    if (!row) return;
    if (!message.pending && !message.failed) messagesById.set(String(message.id), message);
    const stateSignature = rowStateSignature(message, chatKind);
    if (rowStateSignatures.get(row) === stateSignature) return;
    rowStateSignatures.set(row, stateSignature);
    const visibleBody = message.body;
    const signature = contentSignature ?? messageSignature(message);
    if (row.dataset.messageId !== String(message.id)) row.dataset.messageId = message.id;
    if (row.dataset.messageSignature !== signature) row.dataset.messageSignature = signature;
    if (message.created_at && row.dataset.messageCreatedAt !== message.created_at) row.dataset.messageCreatedAt = message.created_at;
    if (message.client_id && row.dataset.outboxClientId !== message.client_id) row.dataset.outboxClientId = message.client_id;
    row.classList.toggle('is-pending', Boolean(message.pending));
    row.classList.toggle('is-failed', Boolean(message.failed));
    row.classList.toggle('has-reactions', Boolean(message.reactions?.length));
    row.classList.toggle('is-direct', chatKind === 'direct');
    row.classList.toggle('is-compact', isCompactMessage(message, chatKind, visibleBody));
    row.classList.toggle('is-hero-sticker', !message.deleted && message.media?.provider === 'takt');
    row.classList.toggle('is-single-emoji', !message.deleted && !message.attachment && !message.attachments?.length && !message.media && !message.reply && !message.forward && isSingleEmoji(visibleBody));
    const bubble = row.querySelector('.message-bubble');
    const bubbleStack = row.querySelector('.message-bubble-stack');
    const meta = row.querySelector('.message-meta');
    const oldFooter = row.querySelector('.message-footer');
    const oldReactions = row.querySelector('.message-reactions');
    const nextReactions = messageReactions(message, oldReactions);
    syncMessageQuickActions(bubble, message);
    syncAttachmentUploadStates(row, message);
    if (nextReactions) {
      const footer = oldFooter || make('div', 'message-footer');
      if (!oldReactions) footer.prepend(nextReactions);
      if (meta && bubble && meta.parentElement !== bubble) bubble.insertBefore(meta, bubble.querySelector('.message-quick-actions'));
      if (!oldFooter) bubbleStack?.append(footer);
    } else {
      oldReactions?.querySelectorAll('.message-reaction').forEach(animateReactionRemoval);
      oldReactions?.remove();
      if (meta && bubble && meta.parentElement !== bubble) {
        bubble.insertBefore(meta, bubble.querySelector('.message-quick-actions'));
      }
      oldFooter?.remove();
    }
    const progress = bubble?.querySelector('.message-upload-progress');
    if (progress) {
      const value = Math.max(0, Math.min(99, Number(message.upload_progress || 0)));
      const fill = progress.querySelector('i');
      const label = progress.querySelector('small');
      if (fill) fill.style.width = `${Math.max(3, value)}%`;
      if (label) label.textContent = messageUploadStatusLabel(message);
    }
    const receipt = row.querySelector('.message-receipt');
    if (receipt && message.mine) syncReceipt(receipt, message);
  };

  const messageRow = (message, chatKind = 'direct', showIdentity = true, contentSignature = messageSignature(message)) => {
    const visibleBody = message.body;
    if (message.kind === 'system' && String(message.body || '').startsWith('__TAKT_CALL__:')) {
      const [, , mode = 'audio'] = String(message.body).split(':');
      const row = make('article', 'message-row is-system');
      row.dataset.messageId = message.id; row.dataset.messageSignature = contentSignature;
      row.dataset.messageAuthorKey = messageAuthorKey(message); row.dataset.messageCreatedAt = message.created_at || '';
      const notice = make('div', 'call-event-message');
      const icon = make('span'); icon.innerHTML = iconMarkup('phone');
      const copy = make('span');
      copy.append(
        make('strong', '', message.mine ? tr('Звонок не состоялся', 'Call not answered') : tr('Пропущенный звонок', 'Missed call')),
        make('small', '', `${mode === 'video' ? tr('Видеозвонок', 'Video call') : tr('Аудиозвонок', 'Audio call')} · ${formatTime(message.created_at)}`),
      );
      notice.append(icon, copy); row.append(notice);
      messagesById.set(String(message.id), message);
      return row;
    }
    if (message.kind === 'system' && String(message.body || '').startsWith('__TAKT_BLOCK__:')) {
      const [, rawBlockerId, action = 'blocked'] = String(message.body).split(':');
      const mine = Number(rawBlockerId) === Number(getCurrentUser()?.id);
      const row = make('article', 'message-row is-system');
      row.dataset.messageId = message.id; row.dataset.messageSignature = contentSignature;
      row.dataset.messageAuthorKey = messageAuthorKey(message); row.dataset.messageCreatedAt = message.created_at || '';
      const notice = make('div', 'call-event-message block-event-message');
      const icon = make('span'); icon.innerHTML = iconMarkup('shield');
      const copy = make('span');
      const label = action === 'unblocked'
        ? (mine ? tr('Вы разблокировали пользователя', 'You unblocked this user') : tr('Пользователь разблокировал вас', 'This user unblocked you'))
        : (mine ? tr('Вы заблокировали пользователя', 'You blocked this user') : tr('Пользователь заблокировал вас', 'This user blocked you'));
      copy.append(make('strong', '', label), make('small', '', formatTime(message.created_at)));
      notice.append(icon, copy); row.append(notice);
      messagesById.set(String(message.id), message);
      return row;
    }
    const compactText = isCompactMessage(message, chatKind, visibleBody);
    const visualAttachment = (message.attachments?.length ? message.attachments : [message.attachment])
      .filter(Boolean).some((attachment) => Boolean(previewableAttachmentKind(attachment.content_type)));
    const stateClass = message.pending ? ' is-pending' : message.failed ? ' is-failed' : '';
    const row = make('article', `message-row ${message.mine ? 'outgoing' : 'incoming'}${showIdentity ? ' has-identity' : ' is-continuation'}${message.kind === 'voice' ? ' voice-message' : ''}${message.media || visualAttachment ? ' has-media' : ''}${message.reactions?.length ? ' has-reactions' : ''}${message.deleted ? ' is-deleted' : ''}${compactText ? ' is-compact' : ''}${stateClass}`);
    row.dataset.messageId = message.id;
    row.classList.toggle('is-direct', chatKind === 'direct');
    row.classList.toggle('is-single-emoji', !message.deleted && !message.attachment && !message.attachments?.length && !message.media && !message.reply && !message.forward && isSingleEmoji(visibleBody));
    row.classList.toggle('is-hero-sticker', !message.deleted && message.media?.provider === 'takt');
    row.dataset.messageSignature = contentSignature;
    const senderName = message.mine ? tr('Вы', 'You') : (message.sender || tr('Собеседник', 'Contact'));
    row.dataset.messageSender = senderName;
    row.dataset.messageAuthorKey = messageAuthorKey(message);
    row.dataset.messageGroupStart = String(showIdentity);
    row.dataset.messageCreatedAt = message.created_at || '';
    row.dataset.messageBody = visibleBody || '';
    if (message.client_id) row.dataset.outboxClientId = message.client_id;
    if (message.failed) {
      row.dataset.chatId = message.chat_id;
      row.dataset.retryBody = message.body;
      row.dataset.retryClientId = message.client_id || '';
      if (message.reply?.id) {
        row.dataset.retryReplyId = message.reply.id;
        row.dataset.retryReplySender = message.reply.sender || '';
        row.dataset.retryReplyBody = message.reply.body || '';
      }
    }
    const content = make('div', 'message-content');
    const dialogue = chatKind === 'direct' && !isSavedChat(message.chat_id);
    row.classList.toggle('is-dialogue', dialogue);
    const bubble = make('div', 'message-bubble');
    if (showIdentity && dialogue) row.setAttribute('aria-label', senderName);
    let answerAuthor;
    if ((showIdentity || message.reply) && chatKind !== 'direct') {
      const author = make(message.mine ? 'div' : 'button', `message-author${message.mine ? ' is-mine' : ''}`);
      if (!message.mine) {
        author.type = 'button'; author.dataset.action = 'open-peer-profile'; author.dataset.profileMessageId = message.id;
        author.setAttribute('aria-label', `${tr('Открыть профиль', 'Open profile')}: ${senderName}`);
      }
      author.append(make('strong', '', senderName));
      author.title = senderName;
      if (message.reply) {
        author.dataset.authorTone = authorTone(senderName, message.mine);
        answerAuthor = author;
      } else content.append(author);
    }
    const bubbleStack = make('div', 'message-bubble-stack');
    if (message.forward) {
      const hasSource = Boolean(message.forward.chat_id && !message.deleted);
      const forwarded = make(hasSource ? 'button' : 'div', 'message-forwarded-label');
      const byline = `${tr('Переслано от', 'Forwarded from')} ${message.forward.sender || tr('пользователя', 'a user')}`;
      if (hasSource) {
        forwarded.type = 'button';
        forwarded.dataset.action = 'open-saved-source';
        forwarded.title = tr('Перейти к оригиналу', 'Go to original');
        forwarded.setAttribute('aria-label', `${byline}. ${forwarded.title}`);
        forwarded.innerHTML = iconMarkup('chevron-right');
        forwarded.prepend(make('span', '', byline));
      } else {
        forwarded.innerHTML = iconMarkup('forward');
        forwarded.append(make('span', '', byline));
      }
      bubble.append(forwarded);
    }
    if (message.reply) {
      const quoteWrap = make('div', 'message-quote-wrap');
      const quote = make('button', 'message-quote');
      quote.type = 'button'; quote.dataset.action = 'jump-reply'; quote.dataset.replyId = message.reply.id;
      const source = replySource(message);
      const replySender = source?.mine ? tr('Вы', 'You') : (message.reply.sender || tr('Сообщение', 'Message'));
      const quotePreview = compactMediaPreview(message.reply, 'message-quote-preview');
      const quoteCopy = make('span', 'message-quote-copy');
      const quoteText = message.reply.quote ? compactMessagePreviewText({body: message.reply.quote}) : compactMessagePreviewText(message.reply);
      const quoteHeading = make('strong', 'message-quote-heading');
      const portrait = make('span', 'message-quote-avatar');
      portrait.setAttribute('aria-hidden', 'true');
      setAvatar(portrait, source?.avatar || '', source?.sender || message.reply.sender || '?', source?.sender_id);
      quoteHeading.append(portrait, make('span', 'message-quote-author', replySender));
      quoteWrap.dataset.authorTone = authorTone(replySender, source?.mine);
      if (message.reply.quote) quote.classList.add('is-fragment');
      if (quotePreview) quote.append(quotePreview);
      else if (!message.reply.quote) {
        const quoteIcon = make('span', 'message-quote-icon');
        quoteIcon.setAttribute('aria-hidden', 'true');
        quote.append(quoteIcon);
      }
      const quoteContent = make('span', 'message-quote-text'); appendHotsText(quoteContent, quoteText);
      const quoteLink = message.reply.quote ? null : replyLinkPresentation(message.reply);
      if (quoteLink) {
        quote.classList.add('is-link-quote');
        quote.title = quoteLink.original;
        quoteContent.classList.add('message-quote-link');
        quoteContent.replaceChildren(make('span', 'message-quote-link-host', quoteLink.host),
          make('span', 'message-quote-link-label', quoteLink.label));
      }
      quote.setAttribute('aria-label', `${tr('Перейти к исходному сообщению', 'Go to original message')}. ${replySender}: ${quoteLink?.original || quoteText}`);
      quoteCopy.append(quoteHeading, quoteContent);
      quote.append(quoteCopy);
      quoteWrap.append(quote);
      bubble.append(quoteWrap);
      if (answerAuthor) bubble.append(answerAuthor);
    }
    const attachment = messageAttachmentAlbum(message) || messageAttachment(message);
    if (attachment) {
      bubble.append(attachment);
      if (attachment.matches?.('.message-media-album')) bubble.classList.add('has-media-album');
    }
    const media = providerMedia(message);
    if (media) bubble.append(media);
    const visualMedia = media || (attachment?.matches?.('.message-media, .message-media-album') ? attachment : null);
    if (visualMedia?.classList?.contains('attachment-image')) bubbleStack.classList.add('is-image-preview');
    if (visualMedia?.dataset.mediaPreviewWidth) {
      bubbleStack.style.setProperty('--media-preview-width', `${visualMedia.dataset.mediaPreviewWidth}px`);
    }
    if (attachment?.matches?.('.message-media-album')) {
      bubbleStack.style.setProperty('--media-preview-width', '440px');
      if (!attachment.classList.contains('has-video')) bubbleStack.classList.add('is-album-preview');
    }
    const attachmentCount = message.attachments?.length || 0;
    const repeatsAttachmentName = Boolean(
      isGeneratedAlbumBody(message, visibleBody)
      || (attachmentCount <= 1 && message.attachment && visibleBody && visibleBody === message.attachment.name)
    );
    if (!message.media && !repeatsAttachmentName && (visibleBody || !message.reply) && (!message.attachment || (visibleBody && message.attachment.kind !== 'voice'))) {
      const fallback = message.reply_to_id && message.provisional ? tr('Ответ на сообщение', 'Reply to a message') : tr('Сообщение недоступно', 'Message unavailable');
      const publication = feedPublication(message);
      bubble.append(publication?.article || messageBodyElement(visibleBody || fallback));
      const linkPreview = messageLinkPreview(publication?.previewBody ?? visibleBody);
      if (linkPreview) bubble.append(linkPreview);
    }
    if (message.pending && message.attachment) {
      const progress = make('div', 'message-upload-progress');
      const track = make('span'); const fill = make('i'); fill.style.width = `${Math.max(3, Number(message.upload_progress || 0))}%`; track.append(fill);
      const label = messageUploadStatusLabel(message);
      progress.append(track, make('small', '', label));
      bubble.append(progress);
    }
    const photoFailure = message.mine && message.failed && (message.attachments?.length ? message.attachments : [message.attachment])
      .some(part => part?.kind === 'image' || part?.content_type?.startsWith('image/'));
    if (message.failed && message.send_error && !photoFailure) {
      const error = make('small', 'message-send-error', message.send_error);
      error.setAttribute('role', 'status');
      bubble.append(error);
    }
    if (message.transcript) {
      const toggle = make('button', 'transcript-toggle', tr('Показать расшифровку', 'Show transcript'));
      toggle.type = 'button'; toggle.dataset.action = 'transcript'; toggle.setAttribute('aria-expanded', 'false');
      const transcript = make('div', 'transcript'); transcript.hidden = true; transcript.dataset.transcript = '';
      transcript.append(make('p', '', message.transcript));
      bubble.append(toggle, transcript);
    }
    const reactions = messageReactions(message);
    const meta = make('div', 'message-meta');
    meta.append(make('time', '', formatTime(message.created_at)));
    if (message.edited_at) {
      const edited = make('button', 'message-edited');
      edited.type = 'button';
      edited.setAttribute('aria-label', tr('Сообщение изменено', 'Message edited'));
      edited.innerHTML = iconMarkup('pencil');
      meta.append(edited);
    }
    if (message.mine) {
      if (photoFailure) {
        row.classList.add('has-photo-failure');
        window.TaktPhotoSurface.appendFailure(meta,message.send_error,tr);
      } else if (message.failed) {
        const retry = make('button', 'message-retry', tr('Повторить', 'Retry'));
        retry.type = 'button';
        retry.dataset.action = 'retry-message';
        const discard = make('button', 'message-discard', tr('Удалить', 'Delete'));
        discard.type = 'button'; discard.dataset.action = 'discard-failed-message';
        meta.append(retry, discard);
      }
      if (message.pending && message.attachment) {
        const cancel = make('button', 'message-cancel-upload', tr('Отменить', 'Cancel'));
        cancel.type = 'button'; cancel.dataset.action = 'cancel-outbox'; meta.append(cancel);
      }
      if (!photoFailure) {
        const receipt = make('span', 'message-receipt');
        syncReceipt(receipt, message);
        meta.append(receipt);
      }
    }
    bubble.append(meta);
    const bubbleLine = make('div', 'message-bubble-line');
    syncMessageQuickActions(bubble, message);
    bubbleStack.append(bubble);
    if (reactions) {
      const footer = make('div', 'message-footer');
      footer.append(reactions);
      bubbleStack.append(footer);
    }
    bubbleLine.append(bubbleStack);
    content.append(bubbleLine);
    if (showIdentity && (dialogue || chatKind !== 'direct')) row.append(messagePortrait(message, senderName));
    else if (chatKind !== 'direct') row.append(make('span', 'message-author-spacer'));
    row.append(content);
    if (!message.pending && !message.failed) {
      messagesById.set(String(message.id), message);
      // The first overlapping scroll slice can reuse the controls we just
      // created. Upload badges still need their initial progress sync.
      if (!message.attachment && !message.attachments?.length && !message.media) {
        rowStateSignatures.set(row, rowStateSignature(message, chatKind));
      }
    }
    return row;
  };

  return { messageBodyElement, messageSignature, messageAuthorKey, retainMessageAvatar,
    isMessageGroupStart, isMessageGroupStartAfterRow, syncMessageRowState, messageRow };
};
})();
