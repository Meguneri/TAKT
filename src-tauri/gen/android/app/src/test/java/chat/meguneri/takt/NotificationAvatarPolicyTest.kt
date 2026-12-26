package chat.meguneri.takt

import org.junit.Assert.*
import org.junit.Test

class NotificationAvatarPolicyTest {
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
