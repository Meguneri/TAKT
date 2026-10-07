package chat.meguneri.takt

import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.io.File
import java.security.MessageDigest

internal object AppUpdateTransfer {
  class InvalidSize : IOException()

  fun matches(file: File, expected: Long, hash: String): Boolean =
    file.isFile && file.length() == expected && file.inputStream().use(::sha256) == hash

  fun copy(input: InputStream, output: OutputStream, expected: Long, stopped: () -> Boolean, progress: (Int) -> Unit) {
    if (expected !in 1..AppUpdatePolicy.MAX_BYTES) throw InvalidSize()
    val buffer = ByteArray(64 * 1024)
    var received = 0L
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
    if (received != expected) throw InvalidSize()
  }

  fun sha256(input: InputStream): String {
    val hash = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(64 * 1024)
    while (true) { val count = input.read(buffer); if (count < 0) break; hash.update(buffer, 0, count) }
    return hash.digest().joinToString("") { "%02x".format(it) }
  }
}
