package chat.meguneri.takt

import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import androidx.core.app.NotificationCompat
import androidx.core.content.pm.ShortcutManagerCompat

/** History lives only in the existing OS notification, never in a second plaintext disk cache. */
object ConversationNotifications {
  fun clearShortcuts(context: Context, user: Long) {
    if (user <= 0) return
    try {
      // Android 11+ can keep a conversation portrait after the shortcut
      // falls out of the dynamic list. Never touch launcher or other IDs.
      val flags = ShortcutManagerCompat.FLAG_MATCH_DYNAMIC or ShortcutManagerCompat.FLAG_MATCH_CACHED
      val published = ShortcutManagerCompat.getShortcuts(context, flags)
      val ids = NotificationConversationPolicy.shortcutIds(user, published.map { it.id })
      if (ids.isNotEmpty()) ShortcutManagerCompat.removeLongLivedShortcuts(context, ids)
    } catch (_: RuntimeException) {
      // A locked user or unavailable launcher must not prevent logout.
    }
  }

  fun history(context: Context, user: Long, chat: Long, incoming: NotificationCompat.MessagingStyle.Message): List<NotificationCompat.MessagingStyle.Message> {
    val tag = NotificationConversationPolicy.tag(user, chat) ?: return listOf(incoming)
    val manager = context.getSystemService(NotificationManager::class.java)
    val previous = manager.activeNotifications.firstOrNull { it.tag == tag && it.id == 0 }?.notification
    val older = previous?.let { NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(it)?.messages }.orEmpty()
    val candidates = (older + incoming).filterNot {
      NotificationReadState.alreadyRead(context, user, chat, it.extras.getLong(NotificationReadState.MESSAGE, 0))
    }.associateBy { it.extras.getLong(NotificationReadState.MESSAGE, 0) }
    return NotificationConversationPolicy.retain(candidates.keys.toList()).mapNotNull(candidates::get)
  }

  /** Remove only read entries; a partial read must retain newer messages without ringing again. */
  fun removeRead(context: Context, notification: Notification, through: Long): Notification? {
    val previous = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(notification) ?: return notification
    // Notifications posted by older APKs have no per-message watermark. Their
    // top-level watermark is still handled by clear(); do not discard an unread card.
    if (previous.messages.any { it.extras.getLong(NotificationReadState.MESSAGE, 0) <= 0 }) return notification
    val byId = previous.messages.associateBy { it.extras.getLong(NotificationReadState.MESSAGE, 0) }
    val remaining = NotificationConversationPolicy.retain(byId.keys.toList(), through).mapNotNull(byId::get)
    if (remaining.isEmpty()) return null
    val style = NotificationCompat.MessagingStyle(previous.user)
      .setGroupConversation(previous.isGroupConversation).setConversationTitle(previous.conversationTitle)
    remaining.forEach(style::addMessage)
    return NotificationCompat.Builder(context, notification)
      .setStyle(style).setOnlyAlertOnce(true).build()
  }
}
