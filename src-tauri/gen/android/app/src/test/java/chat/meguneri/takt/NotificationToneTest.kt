package chat.meguneri.takt

import org.junit.Assert.*
import org.junit.Test

class NotificationToneTest {
  @Test fun fixedToneChannelsRemainRecognizableForReadSync() {
    val ids = setOf("system", "classic", "drop", "crystal", "velvet", "orbit", "pulse",
      "north", "dew", "dusk", "spark")
    assertEquals(ids.size, ids.map(NotificationTone::channelId).toSet().size)
    for (id in ids) {
      assertTrue(NotificationTone.valid(id))
      assertTrue(NotificationTone.isMessageChannel(NotificationTone.channelId(id)))
      if (id != "system") assertEquals("takt_messages_${id}_v1", NotificationTone.channelId(id))
    }
    assertEquals("takt_messages", NotificationTone.channelId("system"))
    for (id in listOf("", "../sound", "https://sound", "PULSE", "unknown")) {
      assertFalse(NotificationTone.valid(id))
      assertEquals("takt_messages", NotificationTone.channelId(id))
    }
    for (id in listOf(null, "takt_messages_unknown_v1", "calls", "updates")) {
      assertFalse(NotificationTone.isMessageChannel(id))
    }
  }
}
