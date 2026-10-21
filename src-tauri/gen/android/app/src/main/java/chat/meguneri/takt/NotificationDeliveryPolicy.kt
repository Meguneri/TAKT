package chat.meguneri.takt

/** Exact, account-scoped IDs: a later push must not hide an earlier message. */
object NotificationDeliveryPolicy {
  const val LIMIT = 2048
  const val MAX_AGE_MS = 48L * 60 * 60 * 1000

  fun key(user: Long, chat: Long, message: Long): String? =
    if (user > 0 && chat > 0 && message > 0) "$user:$chat:$message" else null

  fun seen(postedAt: Long, now: Long): Boolean = postedAt > 0 && postedAt >= now - MAX_AGE_MS

  fun remember(entries: Map<String, Long>, key: String, now: Long): Map<String, Long> =
    (entries + (key to now)).filterValues { seen(it, now) }.entries
      .sortedByDescending { it.value }.take(LIMIT).associate { it.key to it.value }
}
