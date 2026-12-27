package chat.meguneri.takt

import android.app.NotificationManager
import android.content.Context

object NotificationReadState {
  const val USER = "takt_user_id"
  const val CHAT = "takt_chat_id"
  const val MESSAGE = "takt_message_id"
  private fun preferences(context: Context) = context.getSharedPreferences("takt_notification_reads", Context.MODE_PRIVATE)
  private fun key(user: Long, chat: Long) = "$user:$chat"

  @Synchronized fun clearAccountNotifications(context: Context, departing: Long) {
    val registered = TaktFirebaseMessagingService.preferences(context)
      .getLong(TaktFirebaseMessagingService.KEY_REGISTERED_USER_ID, 0L)
    if (!NotificationAccountPolicy.canClear(registered, departing)) return
    TaktFirebaseMessagingService.clearPortraits()
    ConversationNotifications.clearShortcuts(context, departing)
    CallAlerts.clear(context)
    val manager = context.getSystemService(NotificationManager::class.java)
    for (item in manager.activeNotifications) {
      // Drop account messages and calls. Installer notifications are unrelated.
      if (item.notification.extras.getLong(USER, 0) > 0) manager.cancel(item.tag, item.id)
    }
  }

  fun alreadyRead(context: Context, user: Long, chat: Long, message: Long): Boolean =
    user > 0 && chat > 0 && message > 0 && message <= preferences(context).getLong(key(user, chat), 0)

  @Suppress("UNUSED_PARAMETER")
  @Synchronized fun clear(context: Context, user: Long, chat: Long, through: Long, unreadTotal: Int) {
    if (user <= 0 || chat <= 0 || through <= 0) return
    val preferences = preferences(context)
    val watermark = maxOf(through, preferences.getLong(key(user, chat), 0))
    val edit = preferences.edit().putLong(key(user, chat), watermark)
    val old = preferences.all.filterKeys { it != key(user, chat) }.entries.sortedByDescending { (it.value as? Long) ?: 0 }
    old.drop(255).forEach { edit.remove(it.key) }
    edit.apply()
    val manager = context.getSystemService(NotificationManager::class.java)
    for (item in manager.activeNotifications) {
      val notification = item.notification
      if (android.os.Build.VERSION.SDK_INT >= 26 && !NotificationTone.isMessageChannel(notification.channelId)) continue
      val extras = notification.extras
      if (extras.getLong("takt_reaction_event", 0) > 0) continue
      val matches = ReadNotificationPolicy.shouldDismiss(user, chat, watermark, extras.getLong(USER, 0),
        extras.getLong(CHAT, 0), extras.getLong(MESSAGE, 0))
      // Untagged notifications may belong to calls, updates or native diagnostics.
      // Only an exact message watermark is safe to dismiss automatically.
      if (matches) manager.cancel(item.tag, item.id)
      else if (extras.getLong(USER, 0) == user && extras.getLong(CHAT, 0) == chat) {
        val remaining = ConversationNotifications.removeRead(context, notification, watermark)
        if (remaining != null) manager.notify(item.tag, item.id, remaining)
        else manager.cancel(item.tag, item.id)
      }
    }
  }
}
