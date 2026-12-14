(() => {
'use strict';

window.TaktConversationHistory = ({
  compareMessagesChronologically, getCurrentUser,
}) => {
  // Compact only fresh JSON, before it becomes a shared snapshot. Scope the
  // string table to a single response so it cannot retain past accounts.
  const empty = Object.freeze([]);
  const historyRequest = request => async (...args) => {
    const page = await request(...args);
    if (!Array.isArray(page?.messages)) return page;
    const strings = new Map();
    const intern = text => {
      if (!strings.has(text)) strings.set(text, text);
      return strings.get(text);
    };
    for (const message of page.messages) {
      if (message.attachments?.length === 0 && Array.isArray(message.attachments)) message.attachments = empty;
      if (message.reactions?.length === 0 && Array.isArray(message.reactions)) message.reactions = empty;
      if (message.sender) message.sender = intern(message.sender);
      if (message.avatar) message.avatar = intern(message.avatar);
    }
    return page;
  };

  const hasOrderedServerIds = (messages) => {
    let previous = 0;
    for (const message of messages) {
      if (message.sort_id || !Number.isSafeInteger(message.id) || message.id <= previous) return false;
      previous = message.id;
    }
    return true;
  };

  const mergeMessageLists = (current, incoming) => {
    // Server history already arrives in ID order. Preserve replacement by the
    // newer page and fall back to the canonical comparator for older snapshots.
    if (!hasOrderedServerIds(current) || !hasOrderedServerIds(incoming)) {
      const byId = new Map();
      for (const message of current) byId.set(Number(message.id), message);
      for (const message of incoming) byId.set(Number(message.id), message);
      return [...byId.values()].sort(compareMessagesChronologically);
    }
    // Pagination normally prepends a disjoint page. Native concatenation
    // retains the objects for edits, media navigation and read indicators.
    if (!current.length || !incoming.length || current[current.length - 1].id < incoming[0].id) return current.concat(incoming);
    if (incoming[incoming.length - 1].id < current[0].id) return incoming.concat(current);
    const messages = [];
    let left = 0, right = 0;
    while (left < current.length && right < incoming.length) {
      const retained = current[left], newest = incoming[right];
      if (retained.id < newest.id) {
        messages.push(retained);
        left++;
      } else {
        messages.push(newest);
        if (retained.id === newest.id) left++;
        right++;
      }
    }
    while (left < current.length) messages.push(current[left++]);
    while (right < incoming.length) messages.push(incoming[right++]);
    return messages;
  };

  // A deletion can arrive while a refresh is in flight. Track only IDs
  // mentioned by the response, including pins and quoted sources. Never
  // interpret a paged-out prefix or a provisional preview as a deletion.
  const suppressRemoved = (before, current, incoming) => {
    if (!before || before.focus_message_id || before.messages === current.messages) return incoming;
    const candidates = new Set();
    for (const rows of [incoming.messages, incoming.pinned_messages || []]) {
      for (const row of rows) {
        candidates.add(Number(row.id));
        if (row.reply) candidates.add(Number(row.reply.id));
      }
    }
    for (const row of current.messages) candidates.delete(Number(row.id));
    if (!candidates.size) return incoming;
    const removed = new Set();
    const lowerBound = current.next_before !== before.next_before ? Number(current.next_before || 0) : 0;
    for (const row of before.messages) {
      if (!row.provisional && row.id >= lowerBound && candidates.has(Number(row.id))) removed.add(Number(row.id));
    }
    if (!removed.size) return incoming;
    const clean = rows => rows.filter(row => !removed.has(Number(row.id))).map(row =>
      removed.has(Number(row.reply?.id)) ? {...row, reply:null, reply_to_id:null} : row);
    return {...incoming, messages:clean(incoming.messages), pinned_messages:clean(incoming.pinned_messages || [])};
  };

  // A fresh latest page is authoritative within its range. Unioning it with
  // the cache would resurrect deletions after a missed realtime event. Keep
  // older pages only across an overlap, and keep sends acknowledged in flight.
  const refreshLatest = (current, incoming, before) => {
    const first = Number(incoming.messages[0]?.id);
    const keepOlder = incoming.next_before && Number(current.messages[0]?.id) < first
      && latestConfirmedMessageId(current.messages) >= first;
    const inFlight = current !== before;
    if (!keepOlder && !inFlight) return incoming;
    const through = Math.max(latestConfirmedMessageId(before?.messages), Number(incoming.messages.at(-1)?.id) || 0);
    const retained = current.messages.filter(message => !message.provisional
      && ((keepOlder && Number(message.id) < first) || (inFlight && Number(message.id) > through)));
    if (!retained.length) return incoming;
    return { ...incoming, messages: mergeMessageLists(retained, incoming.messages),
      next_before: keepOlder ? current.next_before : incoming.next_before };
  };

  const mergeHistoryPage = (current, incoming, {refreshFrom} = {}) => {
    if (!current || Number(current.chat.id) !== Number(incoming.chat.id)
        || (current.focus_message_id || 0) !== (incoming.focus_message_id || 0)) return incoming;
    if (refreshFrom !== undefined && !incoming.focus_message_id && !incoming.next_after) {
      return refreshLatest(current, suppressRemoved(refreshFrom, current, incoming), refreshFrom);
    }
    // A bounded latest page can be entirely newer than an old offline cache.
    // Keeping both would silently skip the messages between them while making
    // the "load earlier" cursor point past that gap.
    if (current.messages.length && incoming.messages.length && incoming.next_before) {
      const firstId = Number(incoming.messages[0].id);
      if (firstId > 0 && !current.messages.some(message => !message.provisional && Number(message.id) >= firstId)) return incoming;
    }
    const keepsEarlierCursor = current.messages.length && incoming.messages.length
      && Number(current.messages[0].id) < Number(incoming.messages[0].id);
    return { ...incoming, messages: mergeMessageLists(current.messages, incoming.messages),
      next_before: keepsEarlierCursor ? current.next_before : incoming.next_before };
  };

  const mergeFocusedHistoryPage = (current, incoming) => {
    if (!current || Number(current.chat.id) !== Number(incoming.chat.id)
        || !current.focus_message_id || Number(current.focus_message_id) !== Number(incoming.focus_message_id)) return incoming;
    const keepsEarlier = current.messages.length && incoming.messages.length
      && Number(current.messages[0].id) < Number(incoming.messages[0].id);
    const keepsLater = current.messages.length && incoming.messages.length
      && Number(current.messages.at(-1).id) > Number(incoming.messages.at(-1).id);
    return { ...incoming, messages: mergeMessageLists(current.messages, incoming.messages),
      next_before: keepsEarlier ? current.next_before : incoming.next_before,
      next_after: keepsLater ? current.next_after : incoming.next_after };
  };

  const mergeHistoryDelta = (current, incoming, afterId) => {
    if (!current?.chat || Number(current.chat.id) !== Number(incoming?.chat?.id)
        || current.focus_message_id || incoming.next_after) return null;
    // An "after" page is complete only when the server says there is no next
    // page. Until then, keep the older cached conversation visible; do not
    // silently display a discontinuous history around the latest preview.
    // Reconcile the small overlapping tail too: edits and deletions made on
    // the other device must not be resurrected from a stale local snapshot.
    const retained = current.messages.filter((message) => !message.provisional && Number(message.id) <= afterId);
    const ordered = mergeMessageLists(retained, incoming.messages);
    const bounded = ordered.length > 500 ? ordered.slice(-500) : ordered;
    return { ...incoming, messages: bounded,
      next_before: ordered.length > bounded.length ? bounded[0].id : current.next_before };
  };

  const mergeLatestChatSummary = (payload, chat, currentUser = getCurrentUser()) => {
    const messageId = Number(chat?.last_message_id);
    if (!payload?.chat || !(messageId > 0)) return { payload, added: false };
    let ordered = Number.isSafeInteger(messageId);
    let previousId = 0;
    for (const message of payload.messages) {
      if (Number(message.id) >= messageId) return { payload, added: false };
      if (ordered && (message.sort_id || !Number.isSafeInteger(message.id) || message.id <= previousId)) ordered = false;
      previousId = message.id;
    }
    const mine = Number(chat.last_sender_id) === Number(currentUser?.id);
    const attachment = chat.last_attachment || null;
    const attachments = Array.isArray(chat.last_attachments) && chat.last_attachments.length
      ? chat.last_attachments : attachment ? [attachment] : [];
    const message = {
      id: messageId, chat_id: Number(chat.id), body: String(chat.last_message || ''),
      client_id: chat.last_client_id || null,
      kind: chat.last_kind || 'text', created_at: chat.updated_at, mine,
      sender_id: chat.last_sender_id, sender: mine ? currentUser?.display_name : chat.last_sender,
      avatar: mine ? currentUser?.avatar : chat.kind === 'direct' ? chat.avatar : (chat.last_avatar || ''),
      attachment, attachments, media: chat.last_media || null,
      reactions: [], reply: chat.last_reply || null, reply_to_id: chat.last_reply_to_id || null,
      forward: null, provisional: true,
    };
    const messages = [...payload.messages, message];
    if (!ordered) messages.sort(compareMessagesChronologically);
    return { payload: { ...payload, chat: { ...payload.chat, ...chat }, messages }, added: true };
  };

  const mergePendingMessagePreviews = (current, incoming, expectedLatestMessageId = 0) => {
    if (!current?.chat || !incoming?.chat || Number(current.chat.id) !== Number(incoming.chat.id)) return incoming;
    const latestExpectedId = Number(expectedLatestMessageId) || 0;
    const newestIncomingId = incoming.messages.reduce((latest, message) => Math.max(latest, Number(message.id) || 0), 0);
    const previews = current.messages.filter((message) => {
      const messageId = Number(message.id) || 0;
      return message.provisional && messageId > newestIncomingId
        && (!latestExpectedId || messageId <= latestExpectedId);
    });
    if (!previews.length) return incoming;
    return { ...incoming, messages: mergeMessageLists(incoming.messages, previews) };
  };

  // The delta cursor overlaps recent edits. On a short page stop at the
  // oldest confirmed message instead of requesting from the beginning.
  const latestConfirmedMessageId = (messages = [], lookback = 0) => {
    let cursor = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].provisional || !Number(messages[i].id)) continue;
      cursor = Number(messages[i].id);
      if (lookback-- === 0) break;
    }
    return cursor;
  };

  return { historyRequest, mergeHistoryPage, mergeFocusedHistoryPage, mergeHistoryDelta, mergeLatestChatSummary, mergePendingMessagePreviews, latestConfirmedMessageId };
};
})();
