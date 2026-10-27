package chat.meguneri.takt

import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.content.FileProvider
import androidx.lifecycle.Lifecycle
import org.json.JSONObject
import org.json.JSONArray
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors

/** Only self-updates from our authenticated HTTPS endpoint can reach the installer. */
class AppUpdateBridge(private val activity: MainActivity) {
  private data class Candidate(val version: String, val code: Long, val size: Long, val hash: String, val path: String)
  private val executor = Executors.newSingleThreadExecutor()
  private var webView: WebView? = null
  @Volatile private var closed = false
  @Volatile private var connection: HttpURLConnection? = null
  private var status = "idle"
  private var error = ""
  private var progress = 0
  private var candidate: Candidate? = null
  @Volatile private var lastCheck = 0L
  private var awaitingPermission = false
  private var installerOpened = false
  @Volatile private var bundledPage = false
  private val directory get() = File(activity.cacheDir, "app-updates")
  private val apk get() = File(directory, "update.apk")
  private val flags get() = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
  @Suppress("DEPRECATION") private fun installed() = activity.packageManager.getPackageInfo(activity.packageName, flags)
  @Suppress("DEPRECATION") private fun versionCode(info: PackageInfo): Long =
    if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()

  fun attach(view: WebView) { webView = view }

  @Synchronized @JavascriptInterface
  fun getState(): String = JSONObject().apply {
    put("status", status); put("error", error); put("progress", progress)
    put("installed_version", BuildConfig.VERSION_NAME)
    put("version", candidate?.version ?: ""); put("size", candidate?.size ?: 0)
  }.toString()

  @Synchronized private fun busy() = status in setOf("checking", "downloading", "verifying", "installing")
  @Synchronized private fun publish(next: String, failure: String = "", percent: Int = 0) {
    status = next; error = failure; progress = percent
    webView?.post {
      if (!closed) webView?.evaluateJavascript("window.dispatchEvent(new Event('takt-native-update'))", null)
    }
  }

  private fun onPage(action: () -> Unit) {
    webView?.post {
      if (closed || activity.isFinishing || activity.isDestroyed) return@post
      val page = webView?.url ?: ""
      if (AppUpdatePolicy.isUpdatePage(page)) {
        bundledPage = AppUpdatePolicy.isBundledPage(page)
        action()
      }
    }
  }

  private fun open(path: String): HttpURLConnection {
    val url = AppUpdatePolicy.ORIGIN + path
    val request = URL(url).openConnection() as HttpURLConnection
    connection = request
    request.instanceFollowRedirects = false
    request.connectTimeout = 15_000; request.readTimeout = 30_000
    request.setRequestProperty("Accept-Encoding", "identity")
    request.setRequestProperty("Cache-Control", "no-cache")
    val cookie = if (bundledPage) nativeSessionCookie() else CookieManager.getInstance().getCookie(AppUpdatePolicy.ORIGIN)
    cookie?.let { request.setRequestProperty("Cookie", it) }
    val code = request.responseCode
    if (code == 401 || code == 403) throw UpdateFailure("auth")
    if (code != 200) throw UpdateFailure("network")
    return request
  }

  private class UpdateFailure(val reason: String) : Exception()

  /** Read the same atomically persisted cookie jar as Rust, never exposing it to JS.
   * Tauri Android getDataDir resolves to applicationInfo.dataDir, not filesDir.
   * No fallback to the old WebView session: logout must remain effective.
   */
  private fun nativeSessionCookie(): String? = try {
    val file = File(activity.applicationInfo.dataDir, "native-session-cookies.json")
    if (!file.isFile || file.length() > 256 * 1024) null else {
      val records = JSONArray(file.readText(Charsets.UTF_8))
      val now = System.currentTimeMillis()
      val dateFormat = java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", java.util.Locale.ROOT).apply {
        timeZone = java.util.TimeZone.getTimeZone("UTC"); isLenient = false
      }
      var cookie: String? = null
      for (index in 0 until records.length()) {
        val record = records.optJSONObject(index) ?: continue
        val domain = record.optJSONObject("domain") ?: continue
        val expires = record.optJSONObject("expires")
        val expiry = if (expires != null) {
          val text = expires.optString("AtUtc")
          val position = java.text.ParsePosition(0)
          val parsed = dateFormat.parse(text, position)
          if (parsed == null || position.index != text.length) continue
          parsed.time
        } else {
          if (record.optString("expires") != "SessionEnd") continue
          null
        }
        val candidate = AppUpdatePolicy.sessionCookie(record.optString("raw_cookie"),
          domain.optString("HostOnly", domain.optString("Suffix")), record.optJSONArray("path")?.optString(0) ?: "", expiry, now)
        if (candidate != null) cookie = candidate
      }
      cookie
    }
  } catch (_: Exception) { null }
  private fun work(action: () -> Unit) {
    executor.execute {
      try { action() }
      catch (failure: Exception) {
        if (failure is UpdateFailure && failure.reason == "auth") lastCheck = 0L
        if (!closed) publish("error", when (failure) {
          is UpdateFailure -> failure.reason
          is AppUpdateTransfer.InvalidSize -> "invalid"
          else -> "network"
        })
      } finally { connection?.disconnect(); connection = null }
    }
  }

  @JavascriptInterface fun checkForUpdate(force: Boolean) = onPage {
    if (busy()) return@onPage
    val now = SystemClock.elapsedRealtime()
    if (!force && lastCheck != 0L && now - lastCheck < 300_000) return@onPage
    lastCheck = now
    publish("checking")
    work {
      val request = open("/api/app-updates/android")
      val bytes = request.inputStream.use { it.readBytesBounded(16_384) }
      val record = JSONObject(String(bytes, Charsets.UTF_8)).optJSONObject("update")
      if (record == null) {
        synchronized(this) { candidate = null }; publish("current"); return@work
      }
      val next = Candidate(record.getString("version"), record.getLong("version_code"), record.getLong("size"),
        record.getString("sha256").lowercase(), record.getString("url"))
      if (!AppUpdatePolicy.validMetadata(next.version, next.code, next.size, next.hash, next.path)) throw UpdateFailure("invalid")
      if (next.code <= versionCode(installed())) {
        synchronized(this) { candidate = null }; apk.delete(); publish("current"); return@work
      }
      synchronized(this) { candidate = next }
      // An older package may remain after a failed download of this candidate.
      val ready = try { verify(apk, next); true } catch (_: Exception) { false }
      publish(if (ready) "ready" else "available")
    }
  }

  private fun java.io.InputStream.readBytesBounded(limit: Int): ByteArray {
    val output = java.io.ByteArrayOutputStream()
    val buffer = ByteArray(4096)
    while (true) {
      val count = read(buffer)
      if (count < 0) break
      if (output.size() + count > limit) throw UpdateFailure("invalid")
      output.write(buffer, 0, count)
    }
    return output.toByteArray()
  }

  @JavascriptInterface fun downloadUpdate() = onPage {
    if (busy()) return@onPage
    val update = synchronized(this) { candidate } ?: return@onPage
    publish("downloading")
    work {
      if (!directory.isDirectory && !directory.mkdirs()) throw UpdateFailure("storage")
      if (directory.usableSpace < update.size * 2) throw UpdateFailure("storage")
      val partial = File(directory, "update.part")
      try {
        val request = open(update.path)
        val declared = request.contentLengthLong
        if (declared >= 0 && declared != update.size) throw UpdateFailure("invalid")
        request.inputStream.use { input -> partial.outputStream().use { output ->
          AppUpdateTransfer.copy(input, output, update.size,
            { closed || Thread.currentThread().isInterrupted }, { publish("downloading", percent = it) })
        } }
        publish("verifying")
        verify(partial, update)
        if (apk.exists() && !apk.delete()) throw UpdateFailure("storage")
        if (!partial.renameTo(apk)) throw UpdateFailure("storage")
        publish("ready")
        onPage { if (activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) showInstaller() }
      } finally { partial.delete() }
    }
  }

  @Suppress("DEPRECATION") private fun signers(info: PackageInfo): Set<String> {
    val signatures = if (Build.VERSION.SDK_INT >= 28) info.signingInfo?.apkContentsSigners else info.signatures
    return signatures.orEmpty().map { signature -> digest(signature.toByteArray()) }.toSet()
  }
  private fun digest(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

  @Suppress("DEPRECATION") private fun verify(file: File, update: Candidate) {
    if (!AppUpdateTransfer.matches(file, update.size, update.hash)) throw UpdateFailure("invalid")
    val proposed = activity.packageManager.getPackageArchiveInfo(file.absolutePath, flags) ?: throw UpdateFailure("invalid")
    val current = installed()
    if (!AppUpdatePolicy.canInstall(activity.packageName, proposed.packageName, versionCode(current), versionCode(proposed),
        update.code, signers(current), signers(proposed))) throw UpdateFailure("invalid")
  }

  @JavascriptInterface fun installUpdate() = onPage {
    if (busy()) return@onPage
    val update = synchronized(this) { candidate } ?: return@onPage
    publish("verifying")
    work { verify(apk, update); publish("ready"); onPage { showInstaller() } }
  }

  @Suppress("DEPRECATION")
  private fun showInstaller() {
    if (!activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return
    try {
      if (Build.VERSION.SDK_INT >= 26 && !activity.packageManager.canRequestPackageInstalls()) {
        awaitingPermission = true
        publish("permission")
        activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}")))
        return
      }
      val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.updates", apk)
      // Request installation, rather than letting an OEM's generic APK file
      // viewer/browser become an intermediate step. Keep the verified local
      // provider URI and Android's permission/confirmation flow unchanged.
      val intent = Intent(Intent.ACTION_INSTALL_PACKAGE).setDataAndType(uri, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      installerOpened = true
      publish("installing")
      activity.startActivity(intent)
    } catch (_: Exception) { installerOpened = false; publish("error", "installer") }
  }

  fun onResume() {
    if (awaitingPermission) {
      awaitingPermission = false
      if (Build.VERSION.SDK_INT < 26 || activity.packageManager.canRequestPackageInstalls()) installUpdate()
    } else if (installerOpened) {
      installerOpened = false
      publish("ready") // A cancelled system prompt can be opened again.
    }
  }

  fun close() { closed = true; connection?.disconnect(); executor.shutdownNow(); webView = null }
}
