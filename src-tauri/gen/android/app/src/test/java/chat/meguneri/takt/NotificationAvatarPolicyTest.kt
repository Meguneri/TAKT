package chat.meguneri.takt

import org.junit.Assert.*
import org.junit.Test

class NotificationAvatarPolicyTest {
  @Test fun cacheAndDownloadRequireTheActualSenderNotTheGroupOrRecipient() {
    val payload = mapOf("sender_id" to "12", "user_id" to "5", "chat_id" to "7",
      "avatar_url" to "/api/notification-avatars/12?token=abcdefghijklmnop")
    assertEquals("5:12", NotificationAvatarPolicy.cacheKey(payload))
    assertEquals("9:12", NotificationAvatarPolicy.cacheKey(payload + ("user_id" to "9")))
    for (owner in listOf("5", "7", "120", "012", "12/other")) {
      val url = "/api/notification-avatars/$owner?token=abcdefghijklmnop"
      assertNull(NotificationAvatarPolicy.cacheKey(payload + ("avatar_url" to url)))
    }
    assertNull(NotificationAvatarPolicy.cacheKey(payload - "sender_id"))
    assertNull(NotificationAvatarPolicy.cacheKey(payload - "user_id"))
    assertNull(NotificationAvatarPolicy.cacheKey(payload + ("avatar_url" to "https://example.invalid/photo")))
  }

  @Test fun oneFastRetryRecoversWithoutRetryingDeletedImagesOrCrossingAccounts() {
    var attempts = 0
    val recovered = NotificationAvatarPolicy.loadPortrait({ true }) {
      if (++attempts == 1) throw java.io.IOException()
      "portrait"
    }
    assertEquals("portrait", recovered)
    assertEquals(2, attempts)
    attempts = 0
    assertNull(NotificationAvatarPolicy.loadPortrait<String>({ true }) { attempts++; null })
    assertEquals(1, attempts)
    attempts = 0
    assertNull(NotificationAvatarPolicy.loadPortrait<String>({ attempts == 0 }) { attempts++; throw java.io.IOException() })
    assertEquals(1, attempts)
    attempts = 0
    assertNull(NotificationAvatarPolicy.loadPortrait<String>({ true }) { attempts++; throw java.io.IOException() })
    assertEquals(2, attempts)
  }

  @Test fun latePortraitOnlyUpdatesTheExactOriginalNotification() {
    assertTrue(NotificationAvatarPolicy.canRefresh(1,2,3,100,1,2,3,100))
    assertFalse(NotificationAvatarPolicy.canRefresh(1,2,3,100,1,2,3,101))
    assertFalse(NotificationAvatarPolicy.canRefresh(1,2,3,100,9,2,3,100))
    assertFalse(NotificationAvatarPolicy.canRefresh(1,2,3,100,1,9,3,100))
    assertFalse(NotificationAvatarPolicy.canRefresh(1,2,3,100,1,2,9,100))
    assertFalse(NotificationAvatarPolicy.canRefresh(1,2,3,0,1,2,3,0))
  }

  @Test fun fallbackUsesFirstCodePointOfSenderName() {
    assertEquals("Я", NotificationAvatarPolicy.initial(" яна"))
    assertEquals("Т", NotificationAvatarPolicy.initial(" "))
    assertEquals("М", NotificationAvatarPolicy.initial("🎧 Музыка"))
    assertEquals("С", NotificationAvatarPolicy.initial("🌴Следопыт"))
    assertEquals("Т", NotificationAvatarPolicy.initial("🧑🏽‍💻"))
  }

  @Test fun largePortraitsAreSampledBeforeAllocatingPixels() {
    assertEquals(1, NotificationAvatarPolicy.sampleSize(96, 96))
    assertEquals(4, NotificationAvatarPolicy.sampleSize(1024, 768))
    assertEquals(16, NotificationAvatarPolicy.sampleSize(4096, 4096))
    assertEquals(32, NotificationAvatarPolicy.sampleSize(8192, 20))
    assertEquals(0, NotificationAvatarPolicy.sampleSize(0, 90))
    assertEquals(0, NotificationAvatarPolicy.sampleSize(8192, 8192))
    assertEquals(0, NotificationAvatarPolicy.sampleSize(99999, 1))
  }

  @Test fun coldDeliveryWaitsForPortraitOutsideThePostingLock() {
    val pool = java.util.concurrent.Executors.newSingleThreadExecutor()
    try {
      val delivery = NotificationAvatarPolicy.Delivery(pool)
      val lock = Any()
      var updated = false
      synchronized(lock) {
        delivery.execute { synchronized(lock) { updated = true } }
        assertFalse(updated)
      }
      delivery.awaitPortrait()
      assertTrue(updated)
    } finally { pool.shutdownNow() }
  }
}
