package chat.meguneri.takt

object PushTokenRefreshPolicy {
  data class Registration(val user: Long, val device: String, val secret: String, val token: String, val generation: String, val version: Long = 0)
  enum class Result { DONE, RETRY, INVALIDATED, STOP }

  fun current(expected: Registration, actual: Registration?): Boolean = actual == expected

  fun result(status: Int): Result = when {
    status in 200..299 -> Result.DONE
    status == 404 -> Result.INVALIDATED
    status == 0 || status in listOf(408, 425, 429) || status in 500..599 -> Result.RETRY
    else -> Result.STOP
  }
}
