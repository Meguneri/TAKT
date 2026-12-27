package chat.meguneri.takt

import org.junit.Assert.*
import org.junit.Test

class NotificationAccountPolicyTest {
  @Test fun aLateRevocationCannotClearAnotherAccountsPortraitsOrShortcuts() {
    assertTrue(NotificationAccountPolicy.canClear(registered = 7, departing = 7))
    // Explicit logout forgets the registration before clearing its notifications.
    assertTrue(NotificationAccountPolicy.canClear(registered = 0, departing = 7))
    assertFalse(NotificationAccountPolicy.canClear(registered = 8, departing = 7))
    assertFalse(NotificationAccountPolicy.canClear(registered = 8, departing = 0))
  }

  @Test fun delayedPushCannotCrossLogoutOrAccountSwitch() {
    assertTrue(NotificationAccountPolicy.accepts(1, 1, true))
    assertFalse(NotificationAccountPolicy.accepts(1, 2, true))
    assertFalse(NotificationAccountPolicy.accepts(2, 1, true))
    assertFalse(NotificationAccountPolicy.accepts(0, 1, false))
    assertFalse(NotificationAccountPolicy.accepts(1, 1, false))
    assertFalse(NotificationAccountPolicy.accepts(1, null, true))
  }
}
