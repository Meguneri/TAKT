package chat.meguneri.takt

import org.junit.Assert.*
import org.junit.Test

class ReadNotificationPolicyTest {
  @Test fun onlyReadMessagesInTheSameAccountAndChatDisappear() {
    assertTrue(ReadNotificationPolicy.shouldDismiss(1,2,10,1,2,10))
    assertTrue(ReadNotificationPolicy.shouldDismiss(1,2,10,1,2,9))
    assertFalse(ReadNotificationPolicy.shouldDismiss(1,2,10,1,2,11))
    assertFalse(ReadNotificationPolicy.shouldDismiss(1,2,10,1,3,9))
    assertFalse(ReadNotificationPolicy.shouldDismiss(1,2,10,3,2,9))
    assertFalse(ReadNotificationPolicy.shouldDismiss(1,2,10,1,2,0))
  }
  @Test fun rejectsMalformedAndUnsafeIdentifiers() {
    for (value in listOf("0", "-1", "NaN", "9007199254740992", "9223372036854775808")) assertNull(ReadNotificationPolicy.id(value))
    assertEquals(42L, ReadNotificationPolicy.id("42"))
  }
}
