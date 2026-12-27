package chat.meguneri.takt

import org.junit.Assert.*
import org.junit.Test

class CallAlertPolicyTest {
  private val now = 1700000000000L
  private val call = "81f8774e-2bae-4c55-bb22-4ac062b67c46"
  private val data = mapOf("type" to "call_ring", "user_id" to "2", "alert_id" to "a".repeat(32),
    "expires_at_ms" to (now + 45_000L).toString())

  @Test fun delayedOrMalformedWakeupCannotRestartAnExpiredCall() {
    val alert = CallAlertPolicy.parse(data, now)!!
    assertEquals(45000L, CallAlertPolicy.remaining(alert.expires, now))
    assertEquals(1L, CallAlertPolicy.remaining(alert.expires, now + 44999))
    assertNull(CallAlertPolicy.parse(data, now + 45000))
    assertNull(CallAlertPolicy.parse(data, now - 60000))
    assertNull(CallAlertPolicy.parse(data + ("expires_at_ms" to Long.MAX_VALUE.toString()), now))
    assertNull(CallAlertPolicy.parse(data + ("alert_id" to "invalid"), now))
    assertNull(CallAlertPolicy.parse(data + ("user_id" to "0"), now))
    assertNull(CallAlertPolicy.parse(data + ("type" to "message"), now))
  }

  @Test fun preflightMustMatchAccountAndOriginalDeadlineAndCannotAuthorizeCancellation() {
    val alert = CallAlertPolicy.parse(data, now)!!
    assertTrue(CallAlertPolicy.confirmed(alert, 2, call, alert.expires, now))
    assertFalse(CallAlertPolicy.confirmed(alert, 1, call, alert.expires, now))
    assertFalse(CallAlertPolicy.confirmed(alert, 2, call, alert.expires + 1, now))
    assertFalse(CallAlertPolicy.confirmed(alert, 2, call, alert.expires, alert.expires))
    assertFalse(CallAlertPolicy.confirmed(alert, 2, "../other", alert.expires, now))
    val cancel = CallAlertPolicy.parse(data + ("type" to "call_cancel"), now)!!
    assertTrue(cancel.cancel)
    assertFalse(CallAlertPolicy.confirmed(cancel, 2, call, alert.expires, now))
  }
}
