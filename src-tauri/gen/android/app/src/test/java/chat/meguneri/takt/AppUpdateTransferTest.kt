package chat.meguneri.takt

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import org.junit.Assert.*
import org.junit.Test

class AppUpdateTransferTest {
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
