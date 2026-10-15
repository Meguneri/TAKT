package chat.meguneri.takt

import android.app.DownloadManager
import android.content.Context
import android.content.ContentValues
import android.content.Intent
import android.os.Build
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebSettings
import android.util.Base64
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import java.io.File
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

class DownloadBridge(private val activity: ComponentActivity) {
  // The bridge is constructed before Activity.attach(); resolve its context later.
  private val appContext by lazy { activity.applicationContext }
  private val results = ConcurrentHashMap<String, String>()
  private val writer = ThreadPoolExecutor(1, 1, 0, TimeUnit.MILLISECONDS, ArrayBlockingQueue<Runnable>(4))
  private var choosing: Pair<String, File>? = null
  @Volatile private var closed = false
  private val chooser = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
    val pending = choosing
    choosing = null
    if (pending != null) {
      val uri = if (result.resultCode == android.app.Activity.RESULT_OK) result.data?.data else null
      if (uri == null) { pending.second.delete(); results[pending.first] = "cancelled" }
      else copyToUri(pending.first, pending.second, uri)
    }
  }

  private fun handoffFile(id: String): File? {
    return DownloadHandoff.resolve(File(appContext.cacheDir, "takt-downloads"), id)
  }

  fun onCreate() {
    writer.execute { runCatching { DownloadHandoff.prune(File(appContext.cacheDir, "takt-downloads")) } }
  }

  fun close() {
    closed = true
    choosing?.let { it.second.delete(); results[it.first] = "cancelled" }
    choosing = null
    // Already scheduled writes finish before the thread exits.
    writer.shutdown()
  }

  // Validate the handoff and schedule the large file copy outside the WebView thread.
  @JavascriptInterface
  fun publish(id: String, fileName: String, mimeType: String): Boolean {
    return try {
      if (closed) { handoffFile(id)?.delete(); return false }
      val source = handoffFile(id) ?: return false
      if (results.putIfAbsent(id, "pending") != null) return true
      if (results.size > 32) results.entries.removeIf { it.key != id && it.value != "pending" }
      val name = fileName.replace(Regex("[\\p{Cntrl}<>:\"/\\\\|?*]"), "_").trim(' ', '.').take(180).ifBlank { "takt-file" }
      val mime = mimeType.takeIf { Regex("[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+").matches(it) } ?: "application/octet-stream"
      if (Build.VERSION.SDK_INT >= 29) {
        writer.execute {
          var uri: Uri? = null
          try {
            val values = ContentValues().apply {
              put(MediaStore.Downloads.DISPLAY_NAME, name)
              put(MediaStore.Downloads.MIME_TYPE, mime)
              put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Такт")
              put(MediaStore.Downloads.IS_PENDING, 1)
            }
            uri = appContext.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
              ?: throw IllegalStateException("Download destination unavailable")
            writeOriginal(source, uri)
            if (appContext.contentResolver.update(uri, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null) != 1) {
              throw IllegalStateException("Download could not be published")
            }
            results[id] = "saved"
          } catch (_: Exception) {
            uri?.let { runCatching { appContext.contentResolver.delete(it, null, null) } }
            results[id] = "failed"
          } finally { source.delete() }
        }
      } else activity.runOnUiThread {
        if (closed || choosing != null) { source.delete(); results[id] = "failed"; return@runOnUiThread }
        choosing = id to source
        try {
          chooser.launch(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE); type = mime; putExtra(Intent.EXTRA_TITLE, name)
          })
        } catch (_: Exception) { choosing = null; source.delete(); results[id] = "failed" }
      }
      true
    } catch (_: Exception) { results.remove(id); runCatching { handoffFile(id)?.delete() }; false }
  }

  private fun writeOriginal(source: File, uri: Uri) {
    appContext.contentResolver.openOutputStream(uri, "w")?.use { output ->
      source.inputStream().use { input -> input.copyTo(output, 64 * 1024) }
    } ?: throw IllegalStateException("Download destination unavailable")
  }

  private fun copyToUri(id: String, source: File, uri: Uri) {
    try {
      writer.execute {
        try { writeOriginal(source, uri); results[id] = "saved" }
        catch (_: Exception) {
          // ACTION_CREATE_DOCUMENT creates a new entry; discard partial output.
          runCatching { appContext.contentResolver.delete(uri, null, null) }
          results[id] = "failed"
        } finally { source.delete() }
      }
    } catch (_: Exception) {
      runCatching { appContext.contentResolver.delete(uri, null, null) }
      source.delete(); results[id] = "failed"
    }
  }

  @JavascriptInterface
  fun saveStickerPng(encoded: String, fileName: String): String {
    if (closed || encoded.length > StickerPng.MAX_BASE64) return ""
    return try {
      val bytes = Base64.decode(encoded, Base64.DEFAULT)
      if (!StickerPng.accepts(bytes)) return ""
      val id = Base64.encodeToString(java.security.SecureRandom().generateSeed(32), Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
      val root = File(appContext.cacheDir, "takt-downloads").canonicalFile
      if (!root.isDirectory && !root.mkdirs()) return ""
      val source = File(root, "$id.download")
      source.writeBytes(bytes)
      if (publish(id, fileName.removeSuffix(".png") + ".png", "image/png")) id
      else { source.delete(); "" }
    } catch (_: Exception) { "" }
  }

  @JavascriptInterface
  fun takeStatus(id: String): String {
    val status = results[id] ?: return "missing"
    if (status != "pending") results.remove(id, status)
    return status
  }

  @JavascriptInterface
  fun download(url: String, fileName: String, mimeType: String): Boolean {
    return try {
      val uri = Uri.parse(url)
      if (uri.scheme != "https" || uri.host != "151.243.181.177") return false
      val safeName = fileName
        .replace(Regex("[^\\p{L}\\p{N}._ -]"), "-")
        .trim(' ', '.', '-')
        .take(120)
        .ifBlank { "takt-media" }
      val request = DownloadManager.Request(uri)
        .setTitle(safeName)
        .setDescription("Такт")
        .setMimeType(mimeType.ifBlank { "application/octet-stream" })
        .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
        .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, safeName)
      CookieManager.getInstance().getCookie(url)?.takeIf { it.isNotBlank() }?.let {
        request.addRequestHeader("Cookie", it)
      }
      request.addRequestHeader("User-Agent", WebSettings.getDefaultUserAgent(appContext))
      val manager = appContext.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
      manager.enqueue(request)
      true
    } catch (_: Exception) {
      false
    }
  }
}
