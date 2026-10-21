package chat.meguneri.takt

import org.junit.Assert.*
import org.junit.Test

class PushTokenRefreshPolicyTest {
  private val registration = PushTokenRefreshPolicy.Registration(7, "device", "secret", "token", "generation")

  @Test fun unavailableNetworkAndProviderErrorsRetryWithoutLosingRegistration() {
    for (status in listOf(0, 408, 425, 429, 500, 503)) {
      assertEquals(PushTokenRefreshPolicy.Result.RETRY, PushTokenRefreshPolicy.result(status))
    }
    assertEquals(PushTokenRefreshPolicy.Result.DONE, PushTokenRefreshPolicy.result(200))
    assertEquals(PushTokenRefreshPolicy.Result.INVALIDATED, PushTokenRefreshPolicy.result(404))
    for (status in listOf(301, 400, 401, 403)) {
      assertEquals(PushTokenRefreshPolicy.Result.STOP, PushTokenRefreshPolicy.result(status))
    }
  }

  @Test fun obsoleteRefreshNeverChangesAnotherAccountOrNewTokenOrRegistration() {
    assertTrue(PushTokenRefreshPolicy.current(registration, registration.copy()))
    assertFalse(PushTokenRefreshPolicy.current(registration, null))
    assertFalse(PushTokenRefreshPolicy.current(registration, registration.copy(user = 8)))
    assertFalse(PushTokenRefreshPolicy.current(registration, registration.copy(device = "new")))
    assertFalse(PushTokenRefreshPolicy.current(registration, registration.copy(secret = "new")))
    assertFalse(PushTokenRefreshPolicy.current(registration, registration.copy(token = "new")))
    assertFalse(PushTokenRefreshPolicy.current(registration, registration.copy(generation = "new")))
    assertFalse(PushTokenRefreshPolicy.current(registration, registration.copy(version = 2)))
  }
}
