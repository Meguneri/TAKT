package chat.meguneri.takt

object NotificationConversationPolicy {
  const val LIMIT = 6

  fun tag(user: Long, chat: Long): String? = if (user > 0 && chat > 0) "takt-user-$user-chat-$chat" else null

  fun shortcutIds(user: Long, ids: List<String>): List<String> {
    if (user <= 0) return emptyList()
    val prefix = "takt-user-$user-chat-"
    return ids.filter { id ->
      val chat = id.removePrefix(prefix).toLongOrNull()
      chat != null && tag(user, chat) == id
    }.distinct()
  }

  // Message IDs are ordered by server commit, not by potentially reordered FCM delivery.
  fun retain(ids: List<Long>, through: Long = 0): List<Long> =
    ids.filter { it > through && it > 0 }.distinct().sorted().takeLast(LIMIT)
}
