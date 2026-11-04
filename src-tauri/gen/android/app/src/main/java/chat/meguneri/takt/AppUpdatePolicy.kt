package chat.meguneri.takt

internal object AppUpdatePolicy {
  const val ORIGIN = "https://151.243.181.177"
  const val MAX_BYTES = 150L * 1024 * 1024

  fun shouldReopen(status: String, expectedCode: Long, installedCode: Long, consumedCode: Long,
                   requestedAt: Long, now: Long): Boolean =
    expectedCode > 0 && expectedCode == installedCode && consumedCode != expectedCode
      && status in setOf("installing", "confirmation", "confirming", "success")
      && (if (requestedAt == 0L) status != "success" // Upgrade from the previous installer.
          else now >= requestedAt && now - requestedAt <= 30 * 60_000)

  fun validSessionCallback(expectedId: Int, expectedToken: String, receivedId: Int, receivedToken: String): Boolean =
    expectedId >= 0 && expectedId == receivedId && expectedToken.matches(Regex("[0-9a-f]{32}")) && expectedToken == receivedToken

  fun interruptedSession(status: String, exists: Boolean, preparing: Boolean, hasPrompt: Boolean, promptOpen: Boolean): Boolean =
    !exists || (status == "preparing" && !preparing)
      || (status in setOf("confirmation", "confirming") && !hasPrompt && !promptOpen)

  fun pendingPermission(code: Long, installedCode: Long, requestedAt: Long, now: Long): Boolean =
    code > installedCode && requestedAt > 0 && now >= requestedAt && now - requestedAt <= 10 * 60_000

  fun compatibilityRetry(expectedCode: Long, failedCode: Long): Boolean =
    expectedCode > 0 && expectedCode == failedCode

  fun isBundledPage(value: String): Boolean = try {
    val uri = java.net.URI(value)
    uri.userInfo == null && uri.host == "tauri.localhost"
      && ((uri.scheme == "http" && uri.port in listOf(-1, 80)) || (uri.scheme == "https" && uri.port in listOf(-1, 443)))
      && uri.rawPath in listOf("", "/", "/index.html")
  } catch (_: Exception) { false }

  fun isUpdatePage(value: String): Boolean = isBundledPage(value) || try {
    val uri = java.net.URI(value)
    uri.userInfo == null && uri.scheme == "https" && uri.host == "151.243.181.177"
      && uri.port in listOf(-1, 443) && uri.rawPath in listOf("/", "/messenger")
  } catch (_: Exception) { false }

  fun sessionCookie(raw: String, domain: String, path: String, expiresAt: Long?, now: Long): String? {
    if (domain != "151.243.181.177" || path != "/" || (expiresAt != null && expiresAt <= now)) return null
    val pair = raw.substringBefore(';').trim()
    return pair.takeIf { it.matches(Regex("session=[A-Za-z0-9_.-]{1,16384}")) }
  }

  fun validMetadata(version: String, code: Long, size: Long, sha256: String, path: String): Boolean {
    if (!version.matches(Regex("[0-9]{1,3}\\.[0-9]{1,3}\\.[0-9]{1,3}"))) return false
    val parts = version.split('.').map(String::toLong)
    return code == parts[0] * 1_000_000 + parts[1] * 1_000 + parts[2]
      && size in 1..MAX_BYTES && sha256.matches(Regex("[0-9a-fA-F]{64}"))
      && path == "/api/app-updates/android/Takt-$version-android-universal-release.apk"
  }

  fun canInstall(ownPackage: String, candidatePackage: String, installedCode: Long, candidateCode: Long,
                 expectedCode: Long, ownSigners: Set<String>, candidateSigners: Set<String>): Boolean =
    candidatePackage == ownPackage && candidateCode > installedCode && candidateCode == expectedCode
      && ownSigners.isNotEmpty() && candidateSigners == ownSigners
}
