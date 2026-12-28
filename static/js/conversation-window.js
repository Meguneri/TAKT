(() => {
'use strict';

window.TaktConversationWindow = ({
  messageArea, conversationWindows, conversationCache, conversationRenderStart,
  conversationRenderLimit, conversationRenderChunkSize, make, renderMessages,
  getActiveChatId, getRenderedChatId, isLoadingEarlier, setLoadingEarlier, isClosing, followsEnd, hasActiveEndMotion,
}) => {
  let conversationWindowFrame = 0;

  // Only mounted rows can supply a reading anchor. A full id -> index map
  // for a long chat wastes memory and has to be rebuilt after every page.
  const mountedIndexes = (state) => {
    const indexes = new Map();
    const add = index => indexes.set(String(state.messages[index].id), index);
    if (state.visibleIndexes) state.visibleIndexes.forEach(add);
    else for (let i = state.start; i < state.end; i++) add(i);
    return indexes;
  };

  // Cache sums for complete blocks and measure the two partial edges directly.
  // New lists and width changes invalidate all sums. A resized row only
  // invalidates its own block. This cache must not keep old snapshots alive.
  const blockSize = 128;
  const heightBlocks = new WeakMap();
  const blockHeight = (state, start) => {
    let blocks = heightBlocks.get(state);
    if (!blocks || blocks.messages !== state.messages || blocks.width !== state.width) {
      blocks = {messages: state.messages, width: state.width, sums: new Float64Array(Math.ceil(state.messages.length / blockSize))};
      heightBlocks.set(state, blocks);
    }
    const block = start / blockSize;
    if (!blocks.sums[block]) {
      let height = 0;
      for (let i = start; i < start + blockSize; i++) height += conversationMessageHeight(state, state.messages[i]);
      blocks.sums[block] = height;
    }
    return blocks.sums[block];
  };

  const rangeHeight = (state, from, to) => {
    let size = 0;
    while (from < to && from % blockSize) size += conversationMessageHeight(state, state.messages[from++]);
    for (; from + blockSize <= to; from += blockSize) size += blockHeight(state, from);
    while (from < to) size += conversationMessageHeight(state, state.messages[from++]);
    return size;
  };

  // Opening the mobile chat scales the panel. Client rects include that
  // transform, while scrollTop and virtual spacer heights use layout pixels.
  const panelScale = () => {
    const panel = messageArea.closest?.('.chat-panel');
    if (!panel || typeof DOMMatrixReadOnly !== 'function') return 1;
    const transform = getComputedStyle(panel).transform;
    return transform && transform !== 'none' ? new DOMMatrixReadOnly(transform).m22 || 1 : 1;
  };

  const captureReadingAnchor = (geometry) => {
    const area = geometry?.area ?? messageArea.getBoundingClientRect();
    const rows = geometry?.rows ?? messageArea.querySelectorAll('.message-row[data-message-id]:not(.is-window-retained)');
    for (let index = 0; index < rows.length; index++) {
      const row = rows[index];
      if (row.dataset.messageId == null) continue;
      const rect = geometry?.rects?.[index] ?? row.getBoundingClientRect();
      if (rect.bottom > area.top + 1 && rect.top < area.bottom) {
        return { id: row.dataset.messageId, clientId: row.dataset.outboxClientId, offset: (rect.top - area.top) / (geometry?.scale ?? panelScale()) };
      }
    }
    return null;
  };

  const restoreReadingAnchor = (anchor, fallbackTop) => {
    const anchorId = anchor?.id ? CSS.escape(String(anchor.id)) : '';
    const clientId = anchor?.clientId ? CSS.escape(String(anchor.clientId)) : '';
    const row = (anchorId && messageArea.querySelector(`.message-row[data-message-id="${anchorId}"]:not(.is-window-retained)`))
      || (clientId && messageArea.querySelector(`.message-row[data-outbox-client-id="${clientId}"]:not(.is-window-retained)`));
    // Use the current position, not an old scrollTop: browser clamping or a
    // concurrent layout adjustment may already have moved the scrollport.
    messageArea.scrollTop = row
      ? messageArea.scrollTop + (row.getBoundingClientRect().top - messageArea.getBoundingClientRect().top) / panelScale() - anchor.offset
      : fallbackTop;
  };

  const measureConversationWindow = (chatId, keepAnchor = false) => {
    const state = conversationWindows.get(chatId);
    if (!state) return keepAnchor ? captureReadingAnchor() : null;
    const width = messageArea.clientWidth;
    if (state.width !== width) {
      state.heights.clear();
      state.width = width;
      state.rowSpacing = state.typicalHeight = 0;
      delete state.bufferLimit;
      delete state.prependLimit;
      delete state.prependCount;
    }
    const rows = [...messageArea.querySelectorAll('.message-row:not(.is-window-retained)')];
    const scale = panelScale();
    const rects = rows.map((row) => row.getBoundingClientRect());
    if (rects.length >= 4) {
      // Use the lower quartile so a few tall attachments do not leave a
      // viewport of shorter messages without enough rows on either side.
      const heights = rects.map(rect => (rect.bottom - rect.top) / scale).sort((a,b) => a-b);
      state.typicalHeight = Math.min(100, Math.max(48, heights[Math.floor(heights.length / 4)]));
    }
    const indexes = mountedIndexes(state);
    const blocks = heightBlocks.get(state);
    const spacing = [];
    rows.forEach((row, index) => {
      const consecutive = rows[index + 1] && indexes.get(rows[index + 1].dataset.messageId) === indexes.get(row.dataset.messageId) + 1;
      const span = (consecutive ? rects[index + 1].top : rects[index].bottom) - rects[index].top;
      const height = Math.max(1, span / scale + (consecutive ? 0 : 4));
      if (consecutive && span > 0) spacing.push(height);
      const id = row.dataset.messageId;
      if (state.heights.get(id) === height) return;
      state.heights.set(id, height);
      if (blocks && indexes.has(id)) blocks.sums[Math.floor(indexes.get(id) / blockSize)] = 0;
    });
    // Distances between adjacent rows include day labels and list gaps.
    // Skip retained editors and players separated by a virtual spacer.
    if (spacing.length >= 4) {
      spacing.sort((a,b) => a-b);
      state.rowSpacing = Math.min(150, Math.max(48, spacing[Math.floor(spacing.length / 4)]));
    }
    // Share only this synchronous measurement. Re-read the anchor after
    // DOM updates, including when the type size changes at the same width.
    return keepAnchor ? captureReadingAnchor({rows,rects,scale}) : null;
  };

  const conversationMessageHeight = (state, message) => state.heights.get(String(message.id))
    || (message.attachment || message.media ? 320 : 90 + Math.ceil(String(message.body || '').length / 40) * 18);

  const syncConversationWindowSpacers = (state) => {
    // A short focused page may never request a full block. Release the long
    // history immediately even in that case.
    const previousBlocks = heightBlocks.get(state);
    if (previousBlocks && previousBlocks.messages !== state.messages) heightBlocks.delete(state);
    const rows = new Map([...messageArea.querySelectorAll('.message-row[data-message-id]')].map((row) => [row.dataset.messageId, row]));
    // A refresh with the same visible rows must leave their scroll geometry intact.
    const spacers = messageArea.querySelectorAll('.conversation-window-spacer');
    let used = 0;
    const insert = (from, to, before = null) => {
      const size = rangeHeight(state, from, to);
      if (!size) return;
      const edge = from === 0 ? 'top' : before ? 'middle' : 'bottom';
      const className = `conversation-window-spacer is-${edge}`;
      const spacer = spacers[used++] || make('div', className);
      if (spacer.className !== className) spacer.className = className;
      if (!spacer.parentElement) spacer.setAttribute('aria-hidden', 'true');
      if (spacer.style.height !== `${size}px`) spacer.style.height = `${size}px`;
      if (before?.previousElementSibling?.classList.contains('date-divider')) before = before.previousElementSibling;
      if (!before && messageArea.lastElementChild?.classList.contains('later-messages')) before = messageArea.lastElementChild;
      if (!spacer.parentElement || spacer.nextElementSibling !== before) messageArea.insertBefore(spacer, before);
    };
    let previous = 0;
    state.visibleIndexes.forEach((index) => {
      insert(previous, index, rows.get(String(state.messages[index].id)));
      previous = index + 1;
    });
    insert(previous, state.messages.length);
    for (; used < spacers.length; used++) spacers[used].remove();
  };

  // Keep enough rows for the viewport even when the last batch was costly.
  // Never walk the entire history to size a paint.
  const viewportRows = (state, index, atEnd, maximum, rowSpacing) => {
    let count = 0;
    let remaining = messageArea.clientHeight;
    let i = atEnd ? state.messages.length - 1 : Math.max(0, index);
    while (remaining > 0 && count < maximum && state.messages[i]) {
      remaining -= state.heights.get(String(state.messages[i].id)) || rowSpacing || Math.min(72, state.typicalHeight || 52);
      i += atEnd ? -1 : 1;
      count++;
    }
    // A partially visible first row and a little room above the anchor.
    return Math.min(maximum, count + (index < 0 || atEnd ? 1 : 3));
  };

  const paintBudget = (state, maximum) => state.recentRowCost > 0
    ? Math.min(maximum, Math.max(4, Math.floor(16 / state.recentRowCost)))
    : maximum;

  const measuredEndRows = (state, maximum) => {
    // Keep a full viewport of measured history above the visible tail.
    // One tall photo must not stand in for an entire screen of short replies.
    if (!state.width || state.width !== messageArea.clientWidth) return maximum;
    const viewport = messageArea.clientHeight;
    let remaining = viewport + Math.max(600, viewport);
    for (let count = 1; count < maximum && count <= state.messages.length; count++) {
      const height = state.heights.get(String(state.messages[state.messages.length - count].id));
      if (!(height > 0)) return maximum;
      remaining -= Math.min(150, height);
      if (remaining <= 0) return count + 1;
    }
    return maximum;
  };

  const updateConversationWindow = (frameTime) => {
    conversationWindowFrame = 0;
    const chatId = Number(getActiveChatId()), state = conversationWindows.get(chatId);
    if (!state || isLoadingEarlier() || Number(getRenderedChatId()) !== chatId || isClosing()) return;
    // Native arrival scrolling already targets mounted rows. Recentring
    // them here would write scrollTop and cancel the browser's animation.
    if (state.end === state.messages.length && hasActiveEndMotion?.(chatId)) return;
    // Rows are direct children. Check only the edges that can reveal more
    // history, skipping controls, retained players and protected selections.
    const selector = '.message-row:not(.is-window-retained):not(.is-window-protected)';
    let first = state.start > 0 ? messageArea.firstElementChild : null;
    let last = state.end < state.messages.length ? messageArea.lastElementChild : null;
    while (first && !first.matches(selector)) first = first.nextElementSibling;
    while (last && !last.matches(selector)) last = last.previousElementSibling;
    if (!first && !last) return;
    const area = messageArea.getBoundingClientRect();
    if (!(first && first.getBoundingClientRect().top > area.top - 450)
        && !(last && last.getBoundingClientRect().bottom < area.bottom + 600)) return;
    const anchor = captureReadingAnchor({area});
    // A page response may have filled the viewport after this frame began.
    // Yield its extra overscan to the following frame. A jump into a blank
    // spacer still takes priority and must be painted immediately.
    if (anchor && state.lastHistoryPaint >= frameTime) {
      scheduleConversationWindow();
      return;
    }
    const top = messageArea.scrollTop;
    // A fling can land in any spacer. Paint the viewport first instead of
    // constructing and laying out the entire buffer in the same frame.
    // A costly chat only needs enough overscan for the two edge checks.
    // Keep room to prepend an entire earlier page chunk without losing the
    // viewport. Fast chats retain the usual 36/48/72-row buffer.
    const adaptive = state.typicalHeight > 0 && state.recentRowCost >= 1;
    const spacing = adaptive && state.recentRowCost > 2 ? state.rowSpacing : 0;
    const visible = adaptive ? Math.ceil(messageArea.clientHeight / (spacing || state.typicalHeight)) + 2 : 0;
    const guard = adaptive ? Math.ceil(600 / state.typicalHeight) + 2 : conversationRenderChunkSize;
    // A fetched page can be merged in full without mounting 18 costly rows
    // synchronously. Use the same paint budget for cached and fetched rows.
    const increment = spacing ? paintBudget(state, conversationRenderChunkSize) : conversationRenderChunkSize;
    // Keep recent messages available for editing and replies at the live
    // end. At the oldest edge we only need to prefetch in one direction.
    const oldest = adaptive && top <= 140;
    const newest = adaptive && messageArea.scrollHeight - top - messageArea.clientHeight <= 2;
    let capacity = conversationRenderLimit;
    if (spacing) {
      // A burst of one-line replies may follow a long run of daily messages.
      // Keep enough rows at the live edge even if the older ones were tall.
      const liveRows = newest ? measuredEndRows(state, Math.ceil(messageArea.clientHeight / 40) + 2) : 0;
      capacity = Math.min(capacity, Math.max(liveRows, visible + (oldest ? 3 : 2 * increment)));
    } else if (adaptive) {
      capacity = Math.min(capacity, oldest
        ? Math.max(conversationRenderChunkSize, visible + guard)
        : visible + Math.max(conversationRenderChunkSize, 2 * guard));
    }
    const leading = adaptive ? Math.max(1, Math.floor((capacity - visible) / 2)) : conversationRenderChunkSize;
    const jumped = !anchor && state.messages.length > capacity;
    const atStart = jumped && top <= 140;
    const atEnd = (jumped || (followsEnd?.() && !conversationCache.get(chatId)?.next_after))
      && messageArea.scrollHeight - top - messageArea.clientHeight <= 2;
    let index = anchor ? (mountedIndexes(state).get(anchor.id) ?? -1) : -1;
    if (index < 0 && !atStart && !atEnd) {
      let position = messageArea.querySelector('.earlier-messages')?.offsetHeight || 0;
      index = 0;
      while (index + blockSize <= state.messages.length) {
        const height = blockHeight(state, index);
        if (position + height > top) break;
        position += height;
        index += blockSize;
      }
      while (index < state.messages.length && (position += conversationMessageHeight(state, state.messages[index])) <= top) index++;
      index = Math.min(index, state.messages.length - 1);
    }
    const fullStart = atStart ? 0 : atEnd ? state.messages.length - capacity
      : Math.max(0, Math.min(index - leading, state.messages.length - capacity));
    // A selected message or active editor can remain mounted outside the
    // normal window. Landing there is a jump even with a valid anchor.
    const distantAnchor = anchor && (index < state.start || index >= state.end);
    // A short page can have almost the same rows at both ends. Do not
    // discard that overlap and recreate it as the buffer expands.
    const paints = state.slowRenderUntil > Date.now() ? 3 : 2;
    const slice = Math.ceil(capacity / paints);
    const budget = paintBudget(state, slice);
    const coverViewport = spacing > 0 || budget < slice;
    const firstPaint = coverViewport ? Math.max(budget, viewportRows(state, index, atEnd, capacity, newest ? 0 : spacing)) : slice;
    const overlap = Math.max(0, Math.min(state.end, fullStart + capacity) - Math.max(state.start, fullStart));
    const missing = capacity - overlap;
    const needsSlices = (jumped || distantAnchor) && missing > firstPaint
      && (!overlap || missing > conversationRenderChunkSize);
    const limit = needsSlices && capacity - firstPaint > 1 ? firstPaint : capacity;
    // Put the estimated first visible row near the top of the smaller window.
    // It must be inside both ranges so the second frame can restore the anchor.
    const lastStart = fullStart + capacity - limit;
    const before = coverViewport ? 2 : Math.floor(limit / 4);
    const start = atEnd ? lastStart : Math.max(fullStart, Math.min(index - before, lastStart));
    if (start === state.start && state.end === Math.min(state.messages.length, start + limit)) return;
    state.bufferLimit = capacity;
    state.prependCount = increment;
    // A page arriving at the top should keep the rows we just painted
    // below the anchor. Dropping that edge rebuilds it on the next scroll.
    const keep = spacing && oldest ? capacity : visible;
    state.prependLimit = Math.min(conversationRenderLimit, Math.max(capacity, keep + increment));
    setLoadingEarlier(true);
    // Replacing the estimated bottom spacer can change the height below a
    // still-mounted anchor. Recheck intent before every slice so scrolling
    // back into history immediately releases the live edge.
    const paintSlice = (size, readingAnchor, scrollTop, jumpedToEnd = false) => {
      const payload = conversationCache.get(chatId);
      const keepEnd = followsEnd?.() && !payload?.next_after
        && messageArea.scrollHeight - scrollTop - messageArea.clientHeight <= 2;
      renderMessages(payload, true, false, size);
      if (jumpedToEnd || keepEnd) messageArea.scrollTop = Math.max(0, messageArea.scrollHeight - messageArea.clientHeight);
      else restoreReadingAnchor(readingAnchor, scrollTop);
    };
    conversationRenderStart.set(chatId, start);
    paintSlice(limit, anchor, top, atEnd);
    const mounted = state.messages;
    let previousStart = start, count = limit, settledTop = messageArea.scrollTop;
    const expand = () => {
      let more = false;
      try {
        // A new render, navigation or chat switch supersedes unfinished work.
        if (count === capacity || Number(getActiveChatId()) !== chatId
            || Number(getRenderedChatId()) !== chatId || isClosing()
            || conversationWindows.get(chatId) !== state || state.messages !== mounted
            || state.start !== previousStart || state.end !== previousStart + count || !conversationCache.has(chatId)) return;
        const currentAnchor = captureReadingAnchor(), currentTop = messageArea.scrollTop;
        if (!currentAnchor && Math.abs(currentTop - settledTop) > 1) {
          // The user has already moved into another spacer. Yield this
          // expansion so the new viewport takes priority.
          scheduleConversationWindow();
          return;
        }
        // At the start of a cached page the scroll handler is waiting for
        // this frame to finish before fetching older messages. Avoid laying
        // out rows below the viewport just to move them on the next prepend.
        // Check the actual last row in the slice, not a retained editor or
        // the spacer. A short first paint or a reversed fling still expands.
        if (atStart && spacing && currentAnchor && currentTop <= 140 && previousStart === 0
            && conversationCache.get(chatId)?.next_before) {
          const edge = CSS.escape(String(mounted[count - 1].id));
          const row = messageArea.querySelector(`.message-row[data-message-id="${edge}"]:not(.is-window-retained)`);
          if (row && row.getBoundingClientRect().bottom >= messageArea.getBoundingClientRect().bottom) {
            state.prependLimit = Math.min(conversationRenderLimit, count + increment);
            return;
          }
        }
        const extra = Math.min(paintBudget(state, slice), capacity - count);
        count += extra;
        previousStart = Math.max(fullStart, previousStart - extra);
        conversationRenderStart.set(chatId, previousStart);
        paintSlice(count, currentAnchor, currentTop);
        settledTop = messageArea.scrollTop;
        more = count < capacity;
        if (more) window.requestAnimationFrame(expand);
      } finally { if (!more) setLoadingEarlier(false); }
    };
    window.requestAnimationFrame(expand);
  };

  const scheduleConversationWindow = () => {
    if (!conversationWindowFrame) conversationWindowFrame = window.requestAnimationFrame(updateConversationWindow);
  };

  const normalizeConversationWindowStart = (start, messageCount) => {
    // A refreshed bounded page can contain fewer messages than the previous
    // cached window. Never render only a spacer with no actual message rows.
    if (!Number.isInteger(start) || start >= messageCount) {
      return Math.max(0, messageCount - conversationRenderChunkSize);
    }
    return Math.max(0, start);
  };

  return { captureReadingAnchor, restoreReadingAnchor, normalizeConversationWindowStart,
    measureConversationWindow, syncConversationWindowSpacers, scheduleConversationWindow };
};
})();
