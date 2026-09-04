package chat.meguneri.takt

import android.app.DownloadManager
import android.content.Context
import android.net.Uri
import android.os.Environment
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebSettings

class DownloadBridge(context: Context) {
  private val appContext = context.applicationContext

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
