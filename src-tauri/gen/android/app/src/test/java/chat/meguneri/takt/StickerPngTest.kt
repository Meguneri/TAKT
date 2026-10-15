package chat.meguneri.takt

import org.junit.Assert.*
import org.junit.Test

class StickerPngTest {
  private fun sample() = byteArrayOf(137.toByte(),80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,
    0,0,2,0,0,0,2,0) + ByteArray(13) + byteArrayOf(73,69,78,68,174.toByte(),66,96,130.toByte())
  @Test fun boundedStickerEnvelopeIsAccepted() { assertTrue(StickerPng.accepts(sample())) }
  @Test fun wrongTypeDimensionsAndTruncationAreRejected() {
    assertFalse(StickerPng.accepts(sample().apply { this[0] = 0 }))
    assertFalse(StickerPng.accepts(sample().apply { this[19] = 1 }))
    assertFalse(StickerPng.accepts(sample().dropLast(1).toByteArray()))
  }
  @Test fun oversizedAndEmptyPayloadsAreRejected() {
    assertFalse(StickerPng.accepts(ByteArray(0)))
    assertFalse(StickerPng.accepts(ByteArray(StickerPng.MAX_BYTES + 1)))
  }
}
