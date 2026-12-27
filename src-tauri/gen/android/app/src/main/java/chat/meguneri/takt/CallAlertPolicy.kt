package chat.meguneri.takt

/** FCM is only a wakeup. Never accept a caller, URL or media action from its data. */
internal object CallAlertPolicy {
  const val RING = "call_ring"
  const val CANCEL = "call_cancel"
  const val LIFETIME = 60_000L
  private val alertPattern = Regex("[0-9a-f]{32}")
  private val callPattern = Regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")

  data class Alert(val user: Long, val id: String, val expires: Long, val cancel: Boolean)

  fun remaining(expires: Long, now: Long): Long =
    if (expires > now && expires <= now + LIFETIME) expires - now else 0L

  fun parse(data: Map<String, String>, now: Long): Alert? {
    val type = data["type"]
    if (type != RING && type != CANCEL) return null
    val user = ReadNotificationPolicy.id(data["user_id"]) ?: return null
    val id = data["alert_id"]?.takeIf { alertPattern.matches(it) } ?: return null
    val expires = data["expires_at_ms"]?.toLongOrNull() ?: return null
    if (remaining(expires, now) == 0L) return null
    return Alert(user, id, expires, type == CANCEL)
  }

  fun validCall(id: String) = callPattern.matches(id)

  fun confirmed(alert: Alert, user: Long, call: String, expires: Long, now: Long): Boolean =
    !alert.cancel && alert.user == user && validCall(call) && alert.expires == expires && remaining(expires, now) > 0
}
