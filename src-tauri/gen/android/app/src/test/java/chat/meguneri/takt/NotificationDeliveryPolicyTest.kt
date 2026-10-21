package chat.meguneri.takt

import org.junit.Assert.*
import org.junit.Test

class NotificationDeliveryPolicyTest {
  @Test fun exactKeysPreserveOutOfOrderMessagesAndSeparateAccounts() {
    assertNotEquals(NotificationDeliveryPolicy.key(1, 2, 10), NotificationDeliveryPolicy.key(1, 2, 9))
    assertNotEquals(NotificationDeliveryPolicy.key(1, 2, 10), NotificationDeliveryPolicy.key(3, 2, 10))
    assertNull(NotificationDeliveryPolicy.key(0, 2, 10))
    assertNull(NotificationDeliveryPolicy.key(1, 2, 0))
    assertFalse(NotificationDeliveryPolicy.seen(0, 100))
  }

  @Test fun persistedLedgerSurvivesRestartAndRetiresOldEntries() {
    val now = NotificationDeliveryPolicy.MAX_AGE_MS + 1000
    val key = NotificationDeliveryPolicy.key(1, 2, 10)!!
    val beforeRestart = NotificationDeliveryPolicy.remember(mapOf("1:2:9" to 1), key, now)
    val afterRestart = beforeRestart.toMap()
    assertTrue(NotificationDeliveryPolicy.seen(afterRestart[key]!!, now + 1))
    assertFalse(afterRestart.containsKey("1:2:9"))
  }

  @Test fun ledgerIsBoundedAndRetainsNewMessage() {
    val entries = (1..2100).associate { "1:2:$it" to it.toLong() }
    val retained = NotificationDeliveryPolicy.remember(entries, "2:2:3000", 3000)
    assertEquals(NotificationDeliveryPolicy.LIMIT, retained.size)
    assertTrue(retained.containsKey("2:2:3000"))
    assertFalse(retained.containsKey("1:2:1"))
  }
}
