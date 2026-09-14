package chat.meguneri.takt

import org.junit.Assert.*
import org.junit.Test

class NotificationAvatarPolicyTest {
  @Test fun latePortraitOnlyUpdatesTheExactOriginalNotification() {
    assertTrue(NotificationAvatarPolicy.canRefresh(1,2,3,100,1,2,3,100))
    assertFalse(NotificationAvatarPolicy.canRefresh(1,2,3,100,1,2,3,101))
    assertFalse(NotificationAvatarPolicy.canRefresh(1,2,3,100,9,2,3,100))
    assertFalse(NotificationAvatarPolicy.canRefresh(1,2,3,100,1,9,3,100))
    assertFalse(NotificationAvatarPolicy.canRefresh(1,2,3,100,1,2,9,100))
    assertFalse(NotificationAvatarPolicy.canRefresh(1,2,3,0,1,2,3,0))
  }
}
