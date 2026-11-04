package chat.meguneri.takt

import org.junit.Assert.*
import org.junit.Test

class AppUpdateInstallFlowTest {
  @Test fun availabilityAloneNeverStartsAnInstall() {
    val flow = AppUpdateInstallFlow()
    assertEquals(AppUpdateInstallFlow.Action.NONE, flow.next(true, true))
  }

  @Test fun userStartedBackgroundDownloadContinuesExactlyOnceOnReturn() {
    val flow = AppUpdateInstallFlow()
    assertTrue(flow.request())
    assertEquals(AppUpdateInstallFlow.Action.NONE, flow.next(false, true))
    assertTrue(flow.requested)
    assertEquals(AppUpdateInstallFlow.Action.INSTALL, flow.next(true, true))
    assertEquals(AppUpdateInstallFlow.Action.NONE, flow.next(true, true))
    assertFalse(flow.request())
  }

  @Test fun permissionGrantContinuesWithoutAnotherUpdateButtonOrPrompt() {
    val flow = AppUpdateInstallFlow()
    flow.request()
    assertEquals(AppUpdateInstallFlow.Action.PERMISSION, flow.next(true, false))
    assertEquals(AppUpdateInstallFlow.Action.NONE, flow.next(true, true))
    assertFalse(flow.request())
    flow.permissionResult(true)
    assertEquals(AppUpdateInstallFlow.Action.INSTALL, flow.next(true, true))
    assertEquals(AppUpdateInstallFlow.Action.NONE, flow.next(true, true))
  }

  @Test fun deniedPermissionDoesNotReopenSettingsOnEveryResume() {
    val flow = AppUpdateInstallFlow()
    flow.request()
    flow.next(true, false)
    flow.permissionResult(false)
    repeat(3) { assertEquals(AppUpdateInstallFlow.Action.NONE, flow.next(true, false)) }
    assertTrue(flow.request())
    assertEquals(AppUpdateInstallFlow.Action.PERMISSION, flow.next(true, false))
  }

  @Test fun cancellationAndFailureKeepRetryAnExplicitSingleAction() {
    val flow = AppUpdateInstallFlow()
    flow.request()
    flow.next(true, true)
    flow.finish()
    assertEquals(AppUpdateInstallFlow.Action.NONE, flow.next(true, true))
    assertTrue(flow.request())
    assertEquals(AppUpdateInstallFlow.Action.INSTALL, flow.next(true, true))
    flow.finish()
    assertFalse(flow.requested)
  }

  @Test fun abortedSessionUsesCompatibilityOnlyAfterAnotherUserTapForThatVersion() {
    val flow = AppUpdateInstallFlow()
    val updateCode = 8168L
    assertFalse(AppUpdatePolicy.compatibilityRetry(updateCode, 0))
    assertTrue(flow.request())
    assertEquals(AppUpdateInstallFlow.Action.INSTALL, flow.next(true, true))
    // OS cancellation/abandonment leaves the verified package available.
    val failedCode = updateCode
    flow.finish()
    assertTrue(AppUpdatePolicy.compatibilityRetry(updateCode, failedCode))
    repeat(3) { assertEquals(AppUpdateInstallFlow.Action.NONE, flow.next(true, true)) }
    assertTrue(flow.request())
    assertEquals(AppUpdateInstallFlow.Action.INSTALL, flow.next(true, true))
    assertEquals(AppUpdateInstallFlow.Action.NONE, flow.next(true, true))
    assertFalse(AppUpdatePolicy.compatibilityRetry(updateCode + 1, failedCode))
    assertFalse(AppUpdatePolicy.compatibilityRetry(0, 0))
  }
}
