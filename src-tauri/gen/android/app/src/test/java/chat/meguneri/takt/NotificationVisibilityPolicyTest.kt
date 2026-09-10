package chat.meguneri.takt

import org.junit.Assert.*
import org.junit.Test

class NotificationVisibilityPolicyTest {
  @Test fun suppressesOnlyTheConversationActuallyVisibleInTheForeground() {
    assertTrue(NotificationVisibilityPolicy.shouldSuppress(true, false, 3, 7, 3, 7))
    assertFalse(NotificationVisibilityPolicy.shouldSuppress(true, false, 3, 8, 3, 7))
    assertFalse(NotificationVisibilityPolicy.shouldSuppress(true, false, 4, 7, 3, 7))
    assertFalse(NotificationVisibilityPolicy.shouldSuppress(true, false, 3, 7, null, null))
    assertFalse(NotificationVisibilityPolicy.shouldSuppress(false, false, 3, 7, 3, 7))
    assertFalse(NotificationVisibilityPolicy.shouldSuppress(true, true, 3, 7, 3, 7))
  }
}
