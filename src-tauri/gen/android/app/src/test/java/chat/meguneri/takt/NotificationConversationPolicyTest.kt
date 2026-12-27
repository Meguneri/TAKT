package chat.meguneri.takt

import org.junit.Assert.*
import org.junit.Test

class NotificationConversationPolicyTest {
  @Test fun oneCardPerAccountAndChat() {
    assertEquals("takt-user-1-chat-2", NotificationConversationPolicy.tag(1, 2))
    assertNotEquals(NotificationConversationPolicy.tag(1, 2), NotificationConversationPolicy.tag(3, 2))
    assertNotEquals(NotificationConversationPolicy.tag(1, 2), NotificationConversationPolicy.tag(1, 3))
    assertNull(NotificationConversationPolicy.tag(0, 2))
  }

  @Test fun retireOnlyCanonicalConversationShortcutsOfTheDepartingAccount() {
    val ids = listOf(
      "takt-user-7-chat-1", "takt-user-7-chat-1", "takt-user-7-chat-93",
      "takt-user-8-chat-1", "takt-user-70-chat-1", "takt-user-7-chat-0",
      "takt-user-7-chat-01", "takt-user-7-chat-1-extra", "takt-user-7-chat-+1",
      "LauncherDefault", "LauncherDeep", "LauncherAiry", "takt-user-7", "takt-user-0-chat-1",
    )
    assertEquals(listOf("takt-user-7-chat-1", "takt-user-7-chat-93"),
      NotificationConversationPolicy.shortcutIds(7, ids))
    assertEquals(listOf("takt-user-8-chat-1"), NotificationConversationPolicy.shortcutIds(8, ids))
    assertTrue(NotificationConversationPolicy.shortcutIds(0, ids).isEmpty())
  }

  @Test fun outOfOrderDeliveryAndPortraitRefreshRetainUniqueChronologicalMessages() {
    assertEquals(listOf(2L, 3L, 4L), NotificationConversationPolicy.retain(listOf(4, 2, 3, 4, 0)))
    assertEquals(listOf(5L, 6L, 7L, 8L, 9L, 10L), NotificationConversationPolicy.retain((1L..10L).toList()))
  }

  @Test fun partialReadClearsOnlyCoveredEntriesAndFullReadClearsCard() {
    assertEquals(listOf(9L, 10L), NotificationConversationPolicy.retain(listOf(8, 9, 10), 8))
    assertTrue(NotificationConversationPolicy.retain(listOf(8, 9, 10), 10).isEmpty())
  }
}
