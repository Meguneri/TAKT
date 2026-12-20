package chat.meguneri.takt

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import org.junit.Assert.*
import org.junit.Test

class AppUpdateTransferTest {
  @Test fun acceptsOnlyExactRangesAndRestartsWhenServerIgnoresRange() {
    assertEquals(4L, AppUpdateTransfer.startOffset(4, 10, 206, "bytes 4-9/10", 6))
    assertEquals(0L, AppUpdateTransfer.startOffset(4, 10, 200, null, 10))
    for (range in listOf(null, "bytes 0-9/10", "bytes 4-8/10", "bytes 4-9/11")) {
      assertThrows(AppUpdateTransfer.InvalidSize::class.java) { AppUpdateTransfer.startOffset(4, 10, 206, range, -1) }
    }
    assertThrows(AppUpdateTransfer.InvalidSize::class.java) { AppUpdateTransfer.startOffset(4, 10, 206, "bytes 4-9/10", 10) }
    assertThrows(AppUpdateTransfer.InvalidSize::class.java) { AppUpdateTransfer.startOffset(0, 10, 206, "bytes 0-9/10", 10) }
  }

  @Test fun resumesShortReadAcrossRestartsOnlyForTheSamePackage() {
    val dir = java.nio.file.Files.createTempDirectory("takt-update").toFile()
    try {
      val hash = AppUpdateTransfer.sha256("abcdefghij".byteInputStream())
      val file = AppUpdateTransfer.partial(dir, hash)
      assertThrows(AppUpdateTransfer.Incomplete::class.java) {
        file.outputStream().use { AppUpdateTransfer.copy("abcd".byteInputStream(), it, 10, { false }, {}) }
      }
      val resumed = AppUpdateTransfer.partial(dir, hash)
      assertEquals(4L, resumed.length())
      val progress = mutableListOf<Int>()
      java.io.FileOutputStream(resumed, true).use {
        AppUpdateTransfer.copy("efghij".byteInputStream(), it, 10, { false }, { n -> progress.add(n) }, resumed.length())
      }
      assertEquals(100, progress.last())
      assertTrue(AppUpdateTransfer.matches(resumed, 10, hash))
      assertFalse(AppUpdateTransfer.partial(dir, "b".repeat(64)).exists())
      assertFalse(file.exists())
    } finally { dir.deleteRecursively() }
  }

  @Test fun aScreenLockAllowsOneRetryIncludingWhenTheSocketFailsAfterWake() {
    val wake = AppUpdateWakeRetry()
    assertFalse(wake.defer {})
    wake.pause()
    assertTrue(wake.defer {})
    assertNull(wake.takeRetry())
    wake.resume()
    assertNotNull(wake.takeRetry())
    assertNull(wake.takeRetry())
    assertFalse(wake.defer {})
    wake.pause()
    wake.resume()
    assertTrue(wake.defer {})
    assertNotNull(wake.takeRetry())
    wake.pause()
    wake.resume()
    wake.start()
    assertFalse(wake.defer {})
  }
  @Test fun oldPackageIsNotReadyForANewCandidateEvenWithTheSameSize() {
    val file = java.io.File.createTempFile("takt-package-test", ".apk")
    try {
      file.writeBytes("version A".toByteArray())
      val oldHash = AppUpdateTransfer.sha256("version A".byteInputStream())
      val newHash = AppUpdateTransfer.sha256("version B".byteInputStream())
      assertTrue(AppUpdateTransfer.matches(file, file.length(), oldHash))
      assertFalse(AppUpdateTransfer.matches(file, file.length(), newHash))
      assertFalse(AppUpdateTransfer.matches(file, file.length() + 1, oldHash))
      file.writeBytes("version B".toByteArray())
      assertTrue(AppUpdateTransfer.matches(file, file.length(), newHash))
    } finally { file.delete() }
  }
  @Test fun copiesCompletePackagesAndReportsBoundedProgress() {
    val bytes = ByteArray(200_000) { (it % 251).toByte() }
    val output = ByteArrayOutputStream()
    val progress = mutableListOf<Int>()
    AppUpdateTransfer.copy(bytes.inputStream(), output, bytes.size.toLong(), { false }, { progress.add(it) })
    assertArrayEquals(bytes, output.toByteArray())
    assertEquals(100, progress.last())
    assertTrue(progress.all { it in 0..100 })
    assertEquals(progress.sorted().distinct(), progress)
  }

  @Test fun rejectsTruncatedOversizedAndInterruptedTransfers() {
    for (size in listOf(2L, 4L)) {
      assertThrows(AppUpdateTransfer.InvalidSize::class.java) {
        AppUpdateTransfer.copy(byteArrayOf(1, 2, 3).inputStream(), ByteArrayOutputStream(), size, { false }, {})
      }
    }
    assertThrows(IOException::class.java) {
      AppUpdateTransfer.copy(byteArrayOf(1).inputStream(), ByteArrayOutputStream(), 1, { true }, {})
    }
    val broken = object : InputStream() { override fun read(): Int = throw IOException("offline") }
    assertThrows(IOException::class.java) { AppUpdateTransfer.copy(broken, ByteArrayOutputStream(), 100, { false }, {}) }
  }

  @Test fun hashesTheActualBytesAndDetectsAlteredContent() {
    assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      AppUpdateTransfer.sha256("abc".byteInputStream()))
    assertNotEquals(AppUpdateTransfer.sha256("abc".byteInputStream()), AppUpdateTransfer.sha256("abd".byteInputStream()))
  }
}
