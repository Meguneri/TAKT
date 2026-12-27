(() => {
'use strict';

window.TaktRealtimeTransport = ({
  realtime, packagedDesktop, packagedMac, requestJson, waitForClientOperation, wait, handleRealtimeEvents,
  recordOperationalMetric, getState, isStartupPending, schedulePoll, poll, deliveryReceipts, recoverRealtime,
}) => {
  let realtimeGeneration = 0;
  const staleWindowsMessageBatch = (events, now = Date.now()) => packagedDesktop && !packagedMac
    && events.some((event) => event.kind === 'message'
      && Number(event.payload?.sender_id) !== Number(getState()?.current_user?.id)
      && now - Date.parse(event.created_at || '') > 15000);
  const flushCatchupNotification = () => {
    realtime.catchupNotificationTimer = 0;
    const latest = realtime.catchupNotification;
    realtime.catchupNotification = null;
    if (latest && getState()?.current_user) void handleRealtimeEvents([], { previousNotification: latest });
  };
  const startRealtime = () => {
    if (isStartupPending()) return;
    if (realtime.realtimeRunning) return;
    const generation = ++realtimeGeneration;
    realtime.realtimeRunning = true;
    deliveryReceipts?.resume();
    void (async () => {
      while (generation === realtimeGeneration && realtime.realtimeRunning && getState()) {
        const requestController = new AbortController();
        realtime.realtimeAbort = requestController;
        try {
          const explicit = getState()?.receipt === 'client-v1' && Boolean(deliveryReceipts);
          const url = '/api/events?after=' + realtime.realtimeCursor + '&wait=20000' + (explicit ? '&receipt=client-v1' : '');
          const payload = await waitForClientOperation(requestJson(url, {
            signal: requestController.signal,
            cache: 'no-store',
          }), 30000, () => requestController.abort());
          if (generation !== realtimeGeneration || !realtime.realtimeRunning) break;
          if (explicit && payload.resync_required) {
            const current = () => generation === realtimeGeneration && realtime.realtimeRunning;
            const next = await recoverRealtime(Number(payload.cursor), current);
            if (!current()) break;
            if (!Number.isSafeInteger(next) || next < Number(payload.cursor)) throw new Error('Incomplete history snapshot');
            realtime.realtimeCursor = next;
            realtime.realtimeCatchingUp = false;
            window.clearTimeout?.(realtime.catchupNotificationTimer);
            realtime.catchupNotification = null;
            realtime.catchupNotificationTimer = 0;
            continue;
          }
          const wasConnected = realtime.realtimeConnected;
          const events = payload.events || [];
          const pageCursor = Number(payload.cursor || 0);
          const catchingUp = Number(payload.latest_cursor || 0) > pageCursor;
          realtime.realtimeCatchingUp = catchingUp;
          // Windows can receive old messages in separate responses with no
          // advertised next page. Coalesce those after sleep until they quiet.
          const staleWindowsBatch = staleWindowsMessageBatch(events);
          if (realtime.catchupNotificationTimer && catchingUp) {
            window.clearTimeout(realtime.catchupNotificationTimer);
            realtime.catchupNotificationTimer = 0;
          }
          const deferNotification = catchingUp || (packagedDesktop && !packagedMac
            && (staleWindowsBatch || Boolean(realtime.catchupNotification)));
          const notification = await handleRealtimeEvents(events, {
            deferNotification,
            previousNotification: realtime.catchupNotification,
          });
          if (generation !== realtimeGeneration || !realtime.realtimeRunning) break;
          if (explicit && payload.receipt === 'client-v1') deliveryReceipts.events(events);
          realtime.catchupNotification = deferNotification ? notification : null;
          // Once the backlog is drained, keep a bounded coalescing deadline.
          // Typing/read/empty responses must not restart it forever.
          if (deferNotification && !catchingUp && realtime.catchupNotification && !realtime.catchupNotificationTimer) {
            realtime.catchupNotificationTimer = window.setTimeout(flushCatchupNotification, 2500);
          }
          realtime.realtimeCursor = Math.max(realtime.realtimeCursor, pageCursor);
          if (realtime.realtimeReconnectPending) recordOperationalMetric('realtime_reconnect', 'events');
          realtime.realtimeReconnectPending = false;
          realtime.realtimeEverConnected = true;
          realtime.realtimeConnected = true;
          realtime.realtimeRetryMs = 500;
          if (!wasConnected) schedulePoll();
        } catch (error) {
          if (generation !== realtimeGeneration || !realtime.realtimeRunning) break;
          const fallbackJustActivated = realtime.realtimeConnected;
          realtime.realtimeConnected = false;
          if (realtime.realtimeEverConnected) realtime.realtimeReconnectPending = true;
          if (fallbackJustActivated) {
            schedulePoll();
            void poll();
          }
          const retryCap = navigator.onLine === false || document.hidden ? 10000 : 4000;
          await wait(Math.min(realtime.realtimeRetryMs, retryCap) + Math.round(Math.random() * 250));
          if (generation !== realtimeGeneration || !realtime.realtimeRunning) break;
          realtime.realtimeRetryMs = Math.min(retryCap, realtime.realtimeRetryMs * 2);
        }
      }
      if (generation === realtimeGeneration) {
        realtime.realtimeConnected = false;
        realtime.realtimeAbort = null;
        realtime.realtimeRunning = false;
      }
    })();
  };

  const restartRealtime = () => {
    if (!getState()) return;
    realtime.realtimeRunning = false;
    realtime.realtimeAbort?.abort();
    startRealtime();
  };

  return { startRealtime, restartRealtime, flushCatchupNotification };
};
})();
