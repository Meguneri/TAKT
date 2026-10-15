package chat.meguneri.takt

// Only the bounded 512px PNG exported by the bundled sticker renderer may use
// this bridge. Original attachments retain the existing native streaming path.
internal object StickerPng {
  const val MAX_BYTES = 2 * 1024 * 1024
  const val MAX_BASE64 = ((MAX_BYTES + 2) / 3) * 4
  fun accepts(bytes: ByteArray): Boolean {
    if (bytes.size !in 45..MAX_BYTES) return false
    val signature = byteArrayOf(137.toByte(), 80, 78, 71, 13, 10, 26, 10)
    val end = byteArrayOf(73, 69, 78, 68, 174.toByte(), 66, 96, 130.toByte())
    return bytes.copyOfRange(0, 8).contentEquals(signature) &&
      bytes.copyOfRange(8, 16).contentEquals(byteArrayOf(0, 0, 0, 13, 73, 72, 68, 82)) &&
      bytes.copyOfRange(16, 24).contentEquals(byteArrayOf(0, 0, 2, 0, 0, 0, 2, 0)) &&
      bytes.copyOfRange(bytes.size - 8, bytes.size).contentEquals(end)
  }
}
