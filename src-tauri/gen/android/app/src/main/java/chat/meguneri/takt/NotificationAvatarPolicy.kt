package chat.meguneri.takt

import java.io.IOException
import java.util.concurrent.Executor
import java.util.concurrent.ExecutorService
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

object NotificationAvatarPolicy {
  const val MAX_BYTES = 4 * 1024 * 1024
  const val ICON_SIZE = 192
  private val portrait = Regex("/api/notification-avatars/([1-9][0-9]{0,18})\\?token=[A-Za-z0-9_.-]{16,512}")

  // In a group the conversation, recipient and actual sender are three
  // different identities. Check ownership before even a cache hit.
  fun cacheKey(data: Map<String, String>): String? {
    val owner = portrait.matchEntire(data["avatar_url"].orEmpty())?.groupValues?.get(1) ?: return null
    if (owner != data["sender_id"] || ReadNotificationPolicy.id(owner) == null) return null
    val recipient = ReadNotificationPolicy.id(data["user_id"]) ?: return null
    return "$recipient:$owner"
  }

  // A short transient outage can clear within onMessageReceived. No permanent
  // errors, malformed portraits or failed second attempts enter a retry loop.
  fun <T> loadPortrait(stillCurrent: () -> Boolean, fetch: () -> T?): T? {
    val start = System.nanoTime()
    if (!stillCurrent()) return null
    try {
      return fetch()
    } catch (_: IOException) {
      if (TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start) > 1200 || !stillCurrent()) return null
    }
    try {
      Thread.sleep(300)
    } catch (_: InterruptedException) {
      Thread.currentThread().interrupt()
      return null
    }
    if (!stillCurrent()) return null
    return try { fetch() } catch (_: IOException) { null }
  }

  fun initial(name: String): String {
    var offset = 0
    while (offset < name.length) {
      val point = Character.codePointAt(name, offset)
      if (Character.isLetterOrDigit(point)) return String(Character.toChars(point)).uppercase()
      offset += Character.charCount(point)
    }
    return "Т"
  }

  fun sampleSize(width: Int, height: Int): Int {
    if (width !in 1..8192 || height !in 1..8192 || width * height > 16 * 1024 * 1024) return 0
    var sample = 1
    while (maxOf(width, height) >= ICON_SIZE * 2 * sample) sample *= 2
    return sample
  }

  // FCM may reclaim a background process as soon as onMessageReceived
  // returns. Give the single optional refresh a short window after posting.
  class Delivery(private val pool: ExecutorService) : Executor {
    private var pending: Future<*>? = null
    override fun execute(task: Runnable) { pending = pool.submit(task) }
    fun awaitPortrait() {
      try { pending?.get(2500, TimeUnit.MILLISECONDS) }
      catch (_: TimeoutException) { /* Keep the already posted notification. */ }
      catch (_: InterruptedException) { Thread.currentThread().interrupt() }
      catch (_: java.util.concurrent.ExecutionException) { /* Optional image only. */ }
    }
  }

  fun canRefresh(user: Long, chat: Long, message: Long, postedAt: Long,
                 currentUser: Long, currentChat: Long, currentMessage: Long, currentPostedAt: Long): Boolean =
    postedAt > 0 && postedAt == currentPostedAt && user == currentUser && chat == currentChat && message == currentMessage
}
