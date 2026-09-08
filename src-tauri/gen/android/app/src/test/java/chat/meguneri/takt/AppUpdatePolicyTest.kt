package chat.meguneri.takt

import org.junit.Assert.*
import org.junit.Test

class AppUpdatePolicyTest {
  @Test fun allowsOnlyTrustedUpdatePagesIncludingTheBundledClient() {
    for (url in listOf("http://tauri.localhost/", "https://tauri.localhost/index.html", "https://151.243.181.177/", "https://151.243.181.177/messenger?source=native")) {
      assertTrue(url, AppUpdatePolicy.isUpdatePage(url))
    }
    for (url in listOf("http://151.243.181.177/", "https://tauri.localhost.evil.test/", "https://evil.test/", "https://tauri.localhost:9000/", "https://user@tauri.localhost/", "https://tauri.localhost/api/state", "https://151.243.181.177/downloads")) {
      assertFalse(url, AppUpdatePolicy.isUpdatePage(url))
    }
    assertFalse(AppUpdatePolicy.isBundledPage("https://151.243.181.177/"))
  }

  @Test fun nativeUpdateSessionKeepsCookieScopeExpiryAndHeaderSafety() {
    assertEquals("session=.signed_value-123", AppUpdatePolicy.sessionCookie("session=.signed_value-123; Secure; HttpOnly; Path=/", "151.243.181.177", "/", 2000, 1000))
    assertNotNull(AppUpdatePolicy.sessionCookie("session=valid", "151.243.181.177", "/", null, 1000))
    assertNull(AppUpdatePolicy.sessionCookie("session=valid", "evil.test", "/", 2000, 1000))
    assertNull(AppUpdatePolicy.sessionCookie("session=valid", "151.243.181.177", "/other", 2000, 1000))
    assertNull(AppUpdatePolicy.sessionCookie("session=valid", "151.243.181.177", "/", 1000, 1000))
    assertNull(AppUpdatePolicy.sessionCookie("session=x\r\nInjected: yes", "151.243.181.177", "/", 2000, 1000))
    assertNull(AppUpdatePolicy.sessionCookie("other=valid", "151.243.181.177", "/", 2000, 1000))
  }
  private val hash = "a".repeat(64)
  private val path = "/api/app-updates/android/Takt-0.8.5-android-universal-release.apk"

  @Test fun acceptsOnlyTheExpectedVersionAndDownloadPath() {
    assertTrue(AppUpdatePolicy.validMetadata("0.8.5", 8005, 24_000_000, hash, path))
    for (badPath in listOf("https://evil.example/app.apk", "//evil.example/app.apk", "$path?redirect=1", "$path/../private", "/downloads/app.apk")) {
      assertFalse(AppUpdatePolicy.validMetadata("0.8.5", 8005, 24_000_000, hash, badPath))
    }
    assertFalse(AppUpdatePolicy.validMetadata("0.8.5", 8006, 24_000_000, hash, path))
    assertFalse(AppUpdatePolicy.validMetadata("../0.8.5", 8005, 24_000_000, hash, path))
  }

  @Test fun rejectsUnboundedSizeAndMalformedHashes() {
    for (size in listOf(-1L, 0L, AppUpdatePolicy.MAX_BYTES + 1)) {
      assertFalse(AppUpdatePolicy.validMetadata("0.8.5", 8005, size, hash, path))
    }
    for (badHash in listOf("", "a".repeat(63), "g".repeat(64))) {
      assertFalse(AppUpdatePolicy.validMetadata("0.8.5", 8005, 12, badHash, path))
    }
  }

  @Test fun requiresTheSameApplicationSigningIdentityAndANewerVersion() {
    val packageName = "chat.meguneri.takt"
    val signer = setOf("production-key")
    assertTrue(AppUpdatePolicy.canInstall(packageName, packageName, 8004, 8005, 8005, signer, signer))
    assertFalse(AppUpdatePolicy.canInstall(packageName, "another.app", 8004, 8005, 8005, signer, signer))
    assertFalse(AppUpdatePolicy.canInstall(packageName, packageName, 8004, 8005, 8005, signer, setOf("attacker-key")))
    assertFalse(AppUpdatePolicy.canInstall(packageName, packageName, 8004, 8005, 8005, emptySet(), emptySet()))
    assertFalse(AppUpdatePolicy.canInstall(packageName, packageName, 8004, 8004, 8004, signer, signer))
    assertFalse(AppUpdatePolicy.canInstall(packageName, packageName, 8004, 8003, 8003, signer, signer))
    assertFalse(AppUpdatePolicy.canInstall(packageName, packageName, 8004, 8005, 8006, signer, signer))
  }
}
