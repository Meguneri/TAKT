package chat.meguneri.takt

import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.io.File
import java.security.MessageDigest

internal object AppUpdateTransfer {
  open class InvalidSize : IOException()
  class Incomplete : InvalidSize()

  // The caller has validated metadata. Never reuse bytes from another release.
  fun partial(directory: File, hash: String): File {
    require(hash.matches(Regex("[0-9a-f]{64}")))
    val file = File(directory, "update-$hash.part")
    val oldPart = Regex("update(-[0-9a-f]{64})?[.]part")
    directory.listFiles()?.forEach { if (it != file && it.isFile && oldPart.matches(it.name)) it.delete() }
    return file
  }

  fun startOffset(offset: Long, size: Long, status: Int, range: String?, length: Long): Long {
    val start = when {
      status == 200 -> 0L // Server ignored Range. Replace, never append.
      status == 206 && offset in 1 until size && range == "bytes $offset-${size - 1}/$size" -> offset
      else -> throw InvalidSize()
    }
    if (length >= 0 && length != size - start) throw InvalidSize()
    return start
  }

  fun matches(file: File, expected: Long, hash: String): Boolean =
    file.isFile && file.length() == expected && file.inputStream().use(::sha256) == hash

  fun copy(input: InputStream, output: OutputStream, expected: Long, stopped: () -> Boolean, progress: (Int) -> Unit, offset: Long = 0) {
    if (expected !in 1..AppUpdatePolicy.MAX_BYTES || offset !in 0 until expected) throw InvalidSize()
    val buffer = ByteArray(64 * 1024)
    var received = offset
    var previous = -1
    while (true) {
      if (stopped()) throw IOException("Cancelled")
      val count = input.read(buffer)
      if (count < 0) break
      received += count
      if (received > expected) throw InvalidSize()
      output.write(buffer, 0, count)
      val percent = (received * 100 / expected).toInt()
      if (percent != previous) { previous = percent; progress(percent) }
    }
    if (received != expected) throw Incomplete()
  }

  fun sha256(input: InputStream): String {
    val hash = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(64 * 1024)
    while (true) { val count = input.read(buffer); if (count < 0) break; hash.update(buffer, 0, count) }
    return hash.digest().joinToString("") { "%02x".format(it) }
  }
}

/** A socket can fail before or after onResume. Allow one retry per background
 * transition, and never block the worker waiting for the activity. */
internal class AppUpdateWakeRetry {
  private var paused = false
  private var interrupted = false
  private var pending: (() -> Unit)? = null

  @Synchronized fun start() { interrupted = paused }
  @Synchronized fun pause() { paused = true; interrupted = true }
  @Synchronized fun resume() { paused = false }
  @Synchronized fun defer(retry: () -> Unit): Boolean {
    if (!interrupted) return false
    pending = retry
    return true
  }
  @Synchronized fun takeRetry(): (() -> Unit)? {
    if (paused || pending == null) return null
    interrupted = false
    return pending.also { pending = null }
  }
}
