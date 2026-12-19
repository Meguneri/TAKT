package chat.meguneri.takt

import org.junit.Assert.*
import org.junit.Test

class NotificationVisibilityPolicyTest {
  @Test fun optionalQuietForegroundPreservesTestPushAndBackgroundDelivery() {
    fun suppress(active: Boolean, force: Boolean) = NotificationVisibilityPolicy.shouldSuppress(
      active, force, 3, 8, 3, 7, quietForeground = true,
    )
    assertTrue(suppress(true, false))
    assertFalse(suppress(false, false))
    assertFalse(suppress(true, true))
    assertTrue(NotificationVisibilityPolicy.shouldSuppress(true, false, 3, 8, null, null, true))
    assertFalse(NotificationVisibilityPolicy.shouldSuppress(true, false, null, null, null, null, true))
  }

  @Test fun suppressesOnlyTheConversationActuallyVisibleInTheForeground() {
    assertTrue(NotificationVisibilityPolicy.shouldSuppress(true, false, 3, 7, 3, 7))
    assertFalse(NotificationVisibilityPolicy.shouldSuppress(true, false, 3, 8, 3, 7))
    assertFalse(NotificationVisibilityPolicy.shouldSuppress(true, false, 4, 7, 3, 7))
    assertFalse(NotificationVisibilityPolicy.shouldSuppress(true, false, 3, 7, null, null))
    assertFalse(NotificationVisibilityPolicy.shouldSuppress(false, false, 3, 7, 3, 7))
    assertFalse(NotificationVisibilityPolicy.shouldSuppress(true, true, 3, 7, 3, 7))
  }
}
