package chat.meguneri.takt

import java.io.File
import java.io.RandomAccessFile
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class DownloadHandoffTest {
  @get:Rule val temporary = TemporaryFolder()

  @Test fun acceptsOnlyCompleteBoundedFilesInsideThePrivateHandoffDirectory() {
    val directory = temporary.newFolder("takt-downloads")
    val id = "a".repeat(43)
    val original = File(directory, "$id.download").apply { writeBytes(byteArrayOf(1, 2, 3)) }
    assertEquals(original.canonicalFile, DownloadHandoff.resolve(directory, id))
    assertNull(DownloadHandoff.resolve(directory, "../$id"))
    assertNull(DownloadHandoff.resolve(directory, "b".repeat(43)))
    RandomAccessFile(original, "rw").use { it.setLength(100L * 1024 * 1024 + 1) }
    assertNull(DownloadHandoff.resolve(directory, id))
  }

  @Test fun staleCleanupPreservesRecentTransfersAndUnrelatedFiles() {
    val directory = temporary.newFolder("takt-downloads")
    val now = System.currentTimeMillis()
    val old = File(directory, "${"a".repeat(43)}.download").apply { writeText("original"); setLastModified(now - 2 * DownloadHandoff.MAX_AGE_MS) }
    val partial = File(directory, ".takt-download-abc123.part").apply { writeText("partial"); setLastModified(now - 2 * DownloadHandoff.MAX_AGE_MS) }
    val recent = File(directory, "${"b".repeat(43)}.download").apply { writeText("active") }
    val other = File(directory, "photo.download").apply { writeText("keep"); setLastModified(now - 2 * DownloadHandoff.MAX_AGE_MS) }
    val folder = File(directory, "${"c".repeat(43)}.download").apply { mkdir(); setLastModified(now - 2 * DownloadHandoff.MAX_AGE_MS) }
    DownloadHandoff.prune(directory, now)
    assertFalse(old.exists()); assertFalse(partial.exists())
    assertEquals("active", recent.readText()); assertEquals("keep", other.readText()); assertTrue(folder.isDirectory)
  }
}
