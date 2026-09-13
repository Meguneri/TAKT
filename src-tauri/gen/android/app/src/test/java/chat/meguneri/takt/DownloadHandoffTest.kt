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

  @Test fun cleanupBoundsRecentAbandonedTransfersWithoutTouchingUnrelatedFiles() {
    val directory = temporary.newFolder("bounded-takt-downloads")
    val now = System.currentTimeMillis()
    val owned = (0..DownloadHandoff.MAX_ENTRIES).map { index ->
      File(directory, "${('a'.code + index).toChar().toString().repeat(43)}.download").apply {
        RandomAccessFile(this, "rw").use { it.setLength(40L * 1024 * 1024) }
        setLastModified(now - (DownloadHandoff.MAX_ENTRIES - index) * 1_000L)
      }
    }
    val unrelated = File(directory, "keep-me.bin").apply { writeText("user file") }

    DownloadHandoff.prune(directory, now)

    val remaining = owned.filter(File::exists)
    assertTrue(remaining.size <= DownloadHandoff.MAX_ENTRIES)
    assertTrue(remaining.sumOf(File::length) <= DownloadHandoff.MAX_TOTAL_BYTES)
    assertFalse(owned.first().exists())
    assertEquals("user file", unrelated.readText())
  }
}
