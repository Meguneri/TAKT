package chat.meguneri.takt

object NotificationConversationPolicy {
  const val LIMIT = 6

  fun tag(user: Long, chat: Long): String? = if (user > 0 && chat > 0) "takt-user-$user-chat-$chat" else null

  // Message IDs are ordered by server commit, not by potentially reordered FCM delivery.
  fun retain(ids: List<Long>, through: Long = 0): List<Long> =
    ids.filter { it > through && it > 0 }.distinct().sorted().takeLast(LIMIT)
}
