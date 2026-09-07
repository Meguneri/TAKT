package chat.meguneri.takt

import java.io.File

internal object DownloadHandoff {
  const val MAX_AGE_MS = 24L * 60 * 60 * 1000
  private val idPattern = Regex("[A-Za-z0-9_-]{43}")
  private val ownedPattern = Regex("(?:[A-Za-z0-9_-]{43}\\.download|\\.takt-download-[A-Za-z0-9]+\\.part)")

  fun resolve(directory: File, id: String): File? {
    if (!idPattern.matches(id)) return null
    val root = directory.canonicalFile
    val file = File(root, "$id.download").canonicalFile
    return file.takeIf { it.parentFile == root && it.isFile && it.length() <= 100L * 1024 * 1024 }
  }

  fun prune(directory: File, now: Long = System.currentTimeMillis()) {
    val root = directory.canonicalFile
    for (entry in root.listFiles().orEmpty()) {
      if (!ownedPattern.matches(entry.name)) continue
      runCatching {
        // Never follow a symbolic link or recurse into another directory.
        if (entry.canonicalFile == entry.absoluteFile && entry.isFile && now - entry.lastModified() > MAX_AGE_MS) entry.delete()
      }
    }
  }
}
