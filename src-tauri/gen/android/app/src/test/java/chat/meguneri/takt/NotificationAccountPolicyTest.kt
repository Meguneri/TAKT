package chat.meguneri.takt

import org.junit.Assert.*
import org.junit.Test

class NotificationAccountPolicyTest {
  @Test fun delayedPushCannotCrossLogoutOrAccountSwitch() {
    assertTrue(NotificationAccountPolicy.accepts(1, 1, true))
    assertFalse(NotificationAccountPolicy.accepts(1, 2, true))
    assertFalse(NotificationAccountPolicy.accepts(2, 1, true))
    assertFalse(NotificationAccountPolicy.accepts(0, 1, false))
    assertFalse(NotificationAccountPolicy.accepts(1, 1, false))
    assertFalse(NotificationAccountPolicy.accepts(1, null, true))
  }
}
