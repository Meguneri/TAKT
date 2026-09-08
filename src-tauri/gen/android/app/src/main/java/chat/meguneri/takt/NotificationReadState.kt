package chat.meguneri.takt

import android.app.NotificationManager
import android.content.Context

object NotificationReadState {
  const val USER = "takt_user_id"
  const val CHAT = "takt_chat_id"
  const val MESSAGE = "takt_message_id"
  private const val CHANNEL = "takt_messages"
  private fun preferences(context: Context) = context.getSharedPreferences("takt_notification_reads", Context.MODE_PRIVATE)
  private fun key(user: Long, chat: Long) = "$user:$chat"

  fun alreadyRead(context: Context, user: Long, chat: Long, message: Long): Boolean =
    user > 0 && chat > 0 && message > 0 && message <= preferences(context).getLong(key(user, chat), 0)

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
      if (android.os.Build.VERSION.SDK_INT >= 26 && notification.channelId != CHANNEL) continue
      val extras = notification.extras
      val notificationUser = extras.getLong(USER, 0)
      val matches = ReadNotificationPolicy.shouldDismiss(user, chat, watermark, notificationUser,
        extras.getLong(CHAT, 0), extras.getLong(MESSAGE, 0))
      // Older APKs did not tag notifications with chat IDs. They can safely be
      // removed when the whole account is read, never just because one chat is.
      if (matches || (unreadTotal == 0 && notificationUser == 0L)) manager.cancel(item.tag, item.id)
    }
  }
}
