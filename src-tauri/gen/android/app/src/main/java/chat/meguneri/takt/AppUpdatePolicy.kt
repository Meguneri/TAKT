package chat.meguneri.takt

internal object AppUpdatePolicy {
  const val ORIGIN = "https://151.243.181.177"
  const val MAX_BYTES = 150L * 1024 * 1024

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
