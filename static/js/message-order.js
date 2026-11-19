(() => {
'use strict';

window.TaktMessageOrder = () => {
  const compareMessagesChronologically = (left, right) => {
    // Server IDs define history order. An unacknowledged local send has no
    // server clock yet, and must not precede messages already received.
    const leftId = Number(left?.sort_id || left?.id);
    const rightId = Number(right?.sort_id || right?.id);
    const leftConfirmed = Number.isSafeInteger(leftId) && leftId > 0;
    const rightConfirmed = Number.isSafeInteger(rightId) && rightId > 0;
    if (leftConfirmed && rightConfirmed && leftId !== rightId) return leftId - rightId;
    if (leftConfirmed !== rightConfirmed) return leftConfirmed ? -1 : 1;
    const leftTime = Date.parse(left?.created_at || '');
    const rightTime = Date.parse(right?.created_at || '');
    if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) return leftTime - rightTime;
    return String(left?.client_id || left?.id || '').localeCompare(String(right?.client_id || right?.id || ''));
  };

  const combineConversationMessages = (confirmed, optimistic, failed) => {
    if (!optimistic.length && !failed.length) {
      // Most refreshes already carry canonical order and need no temporary
      // client-ID maps or sorted copy. Still handle locally reordered data.
      for (let index = 1; index < confirmed.length; index++) {
        if (compareMessagesChronologically(confirmed[index - 1], confirmed[index]) > 0) {
          return confirmed.slice().sort(compareMessagesChronologically);
        }
      }
      return confirmed;
    }
    const localMessages = [...optimistic, ...failed];
    const localByClientId = new Map();
    for (const message of localMessages) {
      if (message.client_id) localByClientId.set(message.client_id, message);
    }
    const settledClientIds = new Set();
    const serverIds = new Map();
    const ordered = [];
    for (const message of confirmed) {
      const clientId = message.mine && message.client_id;
      const local = clientId && localByClientId.get(clientId);
      if (clientId) serverIds.set(clientId, message.id);
      // An event can beat its POST response; an album is announced after its
      // first file. Keep the complete local bubble/progress until it settles.
      if (local && (message.provisional || (local.pending || local.failed) && local.attachments?.length)) continue;
      ordered.push(message);
      if (clientId) settledClientIds.add(clientId);
    }
    const comparisonKeys = new Map();
    for (const message of localMessages) {
      if (settledClientIds.has(message.client_id)) continue;
      ordered.push(message);
    }
    // Compute order overrides once per item. Keep the original message
    // objects so decoded previews and existing rows can still be reused.
    for (const message of ordered) {
      if (!serverIds.has(message.client_id)) continue;
      const sortId = serverIds.get(message.client_id);
      if (Number(sortId || message.id) !== Number(message.sort_id || message.id)) {
        comparisonKeys.set(message, { ...message, sort_id: sortId });
      }
    }
    if (!comparisonKeys.size) return ordered.sort(compareMessagesChronologically);
    return ordered.sort((left, right) => compareMessagesChronologically(
      comparisonKeys.get(left) || left, comparisonKeys.get(right) || right,
    ));
  };

  return { compareMessagesChronologically, combineConversationMessages };
};
})();
