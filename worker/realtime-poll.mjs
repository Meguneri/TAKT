async function deliverEventPage(db, messageIds, recipientId, deliveredAt) {
  if (!messageIds.length) return [];
  const statements = [];
  const batchSize = 80;
  for (let offset = 0; offset < messageIds.length; offset += batchSize) {
    const ids = messageIds.slice(offset, offset + batchSize);
    const values = ids.map((_, index) => `(?, ${index})`).join(', ');
    const placeholders = ids.map(() => '?').join(', ');
    // The receipt selects only the still-undelivered rows the paired
    // UPDATE will mark. D1 commits every pair in one transaction.
    statements.push(
      db.prepare(`
        WITH delivered_ids(id, event_order) AS (VALUES ${values})
        INSERT INTO realtime_events (user_id, chat_id, kind, payload, created_at)
        SELECT m.sender_id, m.chat_id, 'delivery',
          json_object('message_id', m.id, 'delivered_at', ?), ?
        FROM delivered_ids JOIN messages m ON m.id = delivered_ids.id
        WHERE m.sender_id != ? AND m.delivered_at IS NULL
        ORDER BY delivered_ids.event_order
      `).bind(...ids, deliveredAt, deliveredAt, recipientId),
      db.prepare(`
        UPDATE messages SET delivered_at = ?
        WHERE id IN (${placeholders}) AND sender_id != ? AND delivered_at IS NULL
        RETURNING id, created_at
      `).bind(deliveredAt, ...ids, recipientId),
    );
  }
  const results = await db.batch(statements);
  return results.flatMap((result, index) => index % 2 === 1 ? result.results : []);
}

export function createRealtimePoll({ json, consumeRateLimit, rateLimitResponse, recordDeliveryLatencyBatch, sessionRevoked }) {
  async function boundedRealtimeEvents(db, url, user, feedsEnabled = false, deviceId = null) {
    const budget = await consumeRateLimit(db, 'events-start', `user:${user.id}`, 480, 60);
    if (!budget.allowed) return rateLimitResponse(budget);
    const now = Date.now(), id = crypto.randomUUID();
    await db.prepare('DELETE FROM realtime_poll_leases WHERE user_id = ? AND expires_at <= ?').bind(user.id, now).run();
    const lease = await db.prepare(`INSERT INTO realtime_poll_leases(id, user_id, expires_at)
      SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM realtime_poll_leases WHERE user_id = ? AND expires_at > ?) < 16`)
      .bind(id, user.id, now + 30000, user.id, now).run();
    if (!lease.meta.changes) return json({error: 'Слишком много одновременных подключений', code: 'RATE_LIMITED'}, 429, {'retry-after': '2'});
    try { return await realtimeEvents(db, url, user, feedsEnabled, deviceId); }
    finally { await db.prepare('DELETE FROM realtime_poll_leases WHERE id = ?').bind(id).run(); }
  }

  async function realtimeEvents(db, url, user, feedsEnabled = false, deviceId = null) {
    const after = Math.max(0, Number.parseInt(url.searchParams.get('after') || '0', 10) || 0);
    const waitMs = Math.min(25000, Math.max(0, Number.parseInt(url.searchParams.get('wait') || '20000', 10) || 0));
    const deadline = Date.now() + waitMs;
    let rows;
    do {
      rows = await db.prepare(`
        SELECT e.id, e.chat_id, e.kind, e.payload, e.created_at,
          (SELECT c.feed_key FROM chats c WHERE c.id = e.chat_id) AS feed_key,
          EXISTS(SELECT 1 FROM chat_members cm WHERE cm.chat_id = e.chat_id AND cm.user_id = e.user_id
            AND cm.trashed_at IS NULL AND cm.removed_at IS NULL) AS chat_access
        FROM realtime_events e WHERE e.user_id = ? AND e.id > ? ORDER BY e.id LIMIT 100
      `).bind(user.id, after).all();
      const remaining = deadline - Date.now();
      if (rows.results.length || remaining <= 0) break;
      await new Promise(resolve => setTimeout(resolve, Math.min(remaining, 250)));
    } while (true);
    // Recheck after waiting and before any receipt. The outer query must
    // return no row for a revoked device, even when its event stream is empty.
    // Receipts below belong to other users and never advance this cursor.
    const latest = deviceId
      ? await db.prepare(`SELECT COALESCE((SELECT MAX(id) FROM realtime_events WHERE user_id = s.user_id), 0) AS id
          FROM app_sessions s WHERE s.id = ? AND s.user_id = ? AND s.revoked_at IS NULL`)
        .bind(deviceId, user.id).first()
      : await db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM realtime_events WHERE user_id = ?').bind(user.id).first();
    if (deviceId && !latest) return sessionRevoked();
    const events = rows.results.filter((row) => feedsEnabled || row.feed_key == null).map((row) => {
      if (row.chat_id != null && row.chat_access === 0) return {
        id: row.id, chat_id: row.chat_id, kind: 'chat', payload: { action: 'access-revoked' }, created_at: row.created_at,
      };
      let payload = {};
      try {
        payload = JSON.parse(row.payload || '{}');
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Invalid event payload');
      } catch {
        return { id: row.id, chat_id: row.chat_id, kind: 'chat',
          payload: { action: 'resync', requires_history: true }, created_at: row.created_at };
      }
      return { id: row.id, chat_id: row.chat_id, kind: row.kind, payload, created_at: row.created_at };
    });
    const deliveredAt = new Date().toISOString();
    const messageIds = [...new Set(events
      .filter((event) => event.kind === 'message' && Number.isInteger(event.payload?.message_id))
      .map((event) => event.payload.message_id))];
    const newlyDelivered = await deliverEventPage(db, messageIds, user.id, deliveredAt);
    if (newlyDelivered.length) await recordDeliveryLatencyBatch(db, newlyDelivered, deliveredAt);
    return json({ events, cursor: rows.results.at(-1)?.id || after, latest_cursor: Number(latest?.id || 0), connected: true });
  }
  return { realtimeEvents, boundedRealtimeEvents };
}
