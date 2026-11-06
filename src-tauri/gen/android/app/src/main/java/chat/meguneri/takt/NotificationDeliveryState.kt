package chat.meguneri.takt

import android.content.Context

/** Contains IDs and timestamps only, isolated from the active account's token. */
object NotificationDeliveryState {
  private fun preferences(context: Context) =
    context.getSharedPreferences("takt_notification_deliveries", Context.MODE_PRIVATE)

  fun alreadyDelivered(context: Context, user: Long, chat: Long, message: Long, namespace: String = ""): Boolean {
    val key = NotificationDeliveryPolicy.key(user, chat, message)?.let { namespace + it } ?: return false
    return NotificationDeliveryPolicy.seen(preferences(context).getLong(key, 0), System.currentTimeMillis())
  }

  fun record(context: Context, user: Long, chat: Long, message: Long, namespace: String = "") {
    val key = NotificationDeliveryPolicy.key(user, chat, message)?.let { namespace + it } ?: return
    val saved = preferences(context)
    val entries = saved.all.mapNotNull { (name, value) -> (value as? Long)?.let { name to it } }.toMap()
    val now = System.currentTimeMillis()
    val retained = NotificationDeliveryPolicy.remember(entries, key, now)
    val editor = saved.edit().putLong(key, now)
    for (expired in entries.keys - retained.keys) editor.remove(expired)
    // Post first, then persist without blocking foreground navigation on disk.
    editor.apply()
  }
}
