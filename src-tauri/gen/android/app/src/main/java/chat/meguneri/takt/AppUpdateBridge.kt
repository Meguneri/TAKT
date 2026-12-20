package chat.meguneri.takt

import android.content.ActivityNotFoundException
import android.content.ClipData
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
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.Lifecycle
import org.json.JSONObject
import org.json.JSONArray
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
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
  private val wake = AppUpdateWakeRetry()
  private val installFlow = AppUpdateInstallFlow()
  private val installer by lazy { AppUpdateInstaller(activity.applicationContext) }
  private var legacyInstallerOpened = false
  private var pendingLegacyInstaller = false
  private var installAfterCheck = false
  private var permissionContinuationCode = 0L
  @Volatile private var apkReady = false
  private val permissionLauncher = activity.activityResultRegistry.register(
    "takt.app-update.permission", activity, ActivityResultContracts.StartActivityForResult()) {
    val granted = installationPermitted()
    installFlow.permissionResult(granted)
    if (!granted) installer.forgetPermission()
    onPage {
      installer.forgetPermission()
      if (granted) installUpdate() else publish("permission")
    }
  }
  private val installLauncher = activity.activityResultRegistry.register(
    "takt.app-update.install", activity, ActivityResultContracts.StartActivityForResult()) { result ->
    installer.setPromptOpen(false)
    if (!legacyInstallerOpened) installer.promptReturned()
    onPage {
      if (legacyInstallerOpened) {
        legacyInstallerOpened = false
        AppUpdateReopen.clearLegacy(activity)
        finishInstallation(if (result.resultCode == android.app.Activity.RESULT_FIRST_USER) "installer" else "cancelled")
      } else {
        handleInstallerState()
      }
    }
  }
  @Volatile private var bundledPage = false
  private val directory get() = File(activity.cacheDir, "app-updates")
  private val apk get() = File(directory, "update.apk")
  private val flags get() = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
  @Suppress("DEPRECATION") private fun installed() = activity.packageManager.getPackageInfo(activity.packageName, flags)
  @Suppress("DEPRECATION") private fun versionCode(info: PackageInfo): Long =
    if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()

  fun attach(view: WebView) {
    webView = view
    installer.observe { onPage { handleInstallerState() } }
  }

  @Synchronized @JavascriptInterface
  fun getState(): String = JSONObject().apply {
    put("status", status); put("error", error); put("progress", progress)
    put("installed_version", BuildConfig.VERSION_NAME)
    put("version", candidate?.version ?: installer.version); put("size", candidate?.size ?: 0)
    put("apk_ready", apkReady)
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

  private fun open(path: String, offset: Long = 0): HttpURLConnection {
    val url = AppUpdatePolicy.ORIGIN + path
    val request = URL(url).openConnection() as HttpURLConnection
    connection = request
    request.instanceFollowRedirects = false
    request.connectTimeout = 15_000; request.readTimeout = 30_000
    request.setRequestProperty("Accept-Encoding", "identity")
    request.setRequestProperty("Cache-Control", "no-cache")
    if (offset > 0) request.setRequestProperty("Range", "bytes=$offset-")
    val cookie = if (bundledPage) nativeSessionCookie() else CookieManager.getInstance().getCookie(AppUpdatePolicy.ORIGIN)
    cookie?.let { request.setRequestProperty("Cookie", it) }
    val code = request.responseCode
    if (code == 401 || code == 403) throw UpdateFailure("auth")
    if (code != 200 && !(offset > 0 && code == 206)) throw UpdateFailure("network")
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
  private fun resumeTransfer() {
    wake.takeRetry()?.invoke()
  }

  private fun work(action: () -> Unit) {
    wake.start()
    executor.execute {
      try { action() }
      catch (failure: Exception) {
        // Keep the existing progress and install intent if Android suspended the
        // network. A late socket timeout after unlock must also resume once.
        val interrupted = failure is AppUpdateTransfer.Incomplete ||
          (failure is IOException && failure !is AppUpdateTransfer.InvalidSize) ||
          (failure is UpdateFailure && failure.reason == "network")
        if (!closed && interrupted && status in setOf("checking", "downloading") && wake.defer { work(action) }) {
          onPage { resumeTransfer() }
          return@execute
        }
        installFlow.finish()
        installAfterCheck = false
        permissionContinuationCode = 0L
        if (failure is UpdateFailure && failure.reason == "auth") lastCheck = 0L
        if (!closed) publish("error", when (failure) {
          is UpdateFailure -> failure.reason
          is AppUpdateTransfer.Incomplete -> "network"
          is AppUpdateTransfer.InvalidSize -> "invalid"
          else -> "network"
        })
      } finally { connection?.disconnect(); connection = null }
    }
  }

  @JavascriptInterface fun checkForUpdate(force: Boolean): Unit = onPage {
    installer.recover(versionCode(installed()))
    if (installer.active || (status == "installing" && installer.status.isNotEmpty())) { handleInstallerState(); return@onPage }
    if (busy()) return@onPage
    if (installFlow.requested || (apkReady && status == "ready" && !force)) return@onPage
    val now = SystemClock.elapsedRealtime()
    if (!force && lastCheck != 0L && now - lastCheck < 300_000) return@onPage
    lastCheck = now
    publish("checking")
    work {
      val request = open("/api/app-updates/android")
      val bytes = try {
        val declared = request.contentLengthLong
        val response = request.inputStream.use { it.readBytesBounded(16_384) }
        if (response.isEmpty() || response.size.toLong() < declared) throw AppUpdateTransfer.Incomplete()
        response
      } finally { request.disconnect(); connection = null }
      val record = JSONObject(String(bytes, Charsets.UTF_8)).optJSONObject("update")
      if (record == null) {
        installAfterCheck = false; permissionContinuationCode = 0L
        synchronized(this) { candidate = null }; apkReady = false; installer.clear(); publish("current"); return@work
      }
      val next = Candidate(record.getString("version"), record.getLong("version_code"), record.getLong("size"),
        record.getString("sha256").lowercase(), record.getString("url"))
      if (!AppUpdatePolicy.validMetadata(next.version, next.code, next.size, next.hash, next.path)) throw UpdateFailure("invalid")
      if (next.code <= versionCode(installed())) {
        installAfterCheck = false; permissionContinuationCode = 0L
        synchronized(this) { candidate = null }; apkReady = false; installer.clear(); apk.delete(); publish("current"); return@work
      }
      synchronized(this) { candidate = next }
      // An older package may remain after a failed download of this candidate.
      val ready = try { verify(apk, next); true } catch (_: Exception) { false }
      apkReady = ready
      // Stage the signed APK without requesting permission or starting an
      // installer. Only a previous explicit install action may continue.
      if (!ready && !installAfterCheck) {
        installer.clear()
        downloadPackage(next, false)
        return@work
      }
      publish(if (ready) "ready" else "available")
      onPage {
        if (installAfterCheck) {
          installAfterCheck = false
          val sameRequest = permissionContinuationCode == 0L || permissionContinuationCode == next.code
          permissionContinuationCode = 0L
          if (sameRequest) { if (ready) installUpdate() else downloadUpdate() }
        }
      }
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

  @JavascriptInterface fun downloadUpdate(): Unit = onPage {
    if (busy()) return@onPage
    val update = synchronized(this) { candidate }
    if (update == null) { installAfterCheck = true; checkForUpdate(true); return@onPage }
    if (!installFlow.request()) return@onPage
    installer.clear()
    publish("downloading")
    work { downloadPackage(update, true) }
  }

  private fun downloadPackage(update: Candidate, install: Boolean) {
    apkReady = false
    if (!directory.isDirectory && !directory.mkdirs()) throw UpdateFailure("storage")
    val partial = AppUpdateTransfer.partial(directory, update.hash)
    val offset = partial.length()
    try {
      if (offset > update.size) throw UpdateFailure("invalid")
      if (directory.usableSpace < update.size * 2 - offset) throw UpdateFailure("storage")
      if (offset < update.size) {
        publish("downloading", percent = (offset * 100 / update.size).toInt())
        val request = open(update.path, offset)
        val start = AppUpdateTransfer.startOffset(offset, update.size, request.responseCode,
          request.getHeaderField("Content-Range"), request.contentLengthLong)
        request.inputStream.use { input -> FileOutputStream(partial, start > 0).use { output ->
          AppUpdateTransfer.copy(input, output, update.size,
            { closed || Thread.currentThread().isInterrupted }, { publish("downloading", percent = it) }, start)
        } }
      }
      publish("verifying")
      verify(partial, update)
      if (apk.exists() && !apk.delete()) throw UpdateFailure("storage")
      if (!partial.renameTo(apk)) throw UpdateFailure("storage")
      apkReady = true
      publish("ready")
      if (install) onPage { showInstaller() }
    } catch (failure: Exception) {
      // Preserve only resumable data. Invalid packages must be fetched afresh.
      if ((failure is UpdateFailure && failure.reason == "invalid") ||
          (failure is AppUpdateTransfer.InvalidSize && failure !is AppUpdateTransfer.Incomplete)) partial.delete()
      throw failure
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

  @JavascriptInterface fun installUpdate(): Unit = onPage {
    if (busy()) return@onPage
    val update = synchronized(this) { candidate }
    if (update == null) {
      installAfterCheck = true
      checkForUpdate(true)
      return@onPage
    }
    if (!installFlow.request()) return@onPage
    installer.clear()
    publish("verifying")
    work { verify(apk, update); apkReady = true; publish("ready"); onPage { showInstaller() } }
  }

  private fun installationPermitted() = Build.VERSION.SDK_INT < 26 || activity.packageManager.canRequestPackageInstalls()

  private fun showInstaller() {
    val update = synchronized(this) { candidate } ?: return
    try {
      when (installFlow.next(activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED), installationPermitted())) {
        AppUpdateInstallFlow.Action.NONE -> return
        AppUpdateInstallFlow.Action.PERMISSION -> {
          installer.rememberPermission(update.code)
          publish("permission")
          try { permissionLauncher.launch(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}"))) }
          catch (_: ActivityNotFoundException) { permissionLauncher.launch(Intent(Settings.ACTION_SECURITY_SETTINGS)) }
        }
        AppUpdateInstallFlow.Action.INSTALL -> {
          publish("installing")
          work {
            // Recheck after the app-specific permission screen as well.
            verify(apk, update)
            if (installer.prefersCompatibility(update.code)) {
              onPage {
                pendingLegacyInstaller = true
                if (activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) openLegacyInstaller()
              }
              return@work
            }
            try { installer.start(apk, update.version, update.code) }
            catch (failure: AppUpdateInstaller.StartFailure) {
              if (!failure.fallbackAllowed) throw UpdateFailure("installer")
              installer.clear()
              onPage {
                pendingLegacyInstaller = true
                if (activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) openLegacyInstaller()
              }
            }
          }
        }
      }
    } catch (_: Exception) { installFlow.finish(); publish("error", "installer") }
  }

  @Suppress("DEPRECATION")
  private fun openLegacyInstaller() {
    pendingLegacyInstaller = false
    try {
      val update = synchronized(this) { candidate } ?: return
      AppUpdateReopen.rememberLegacy(activity, update.code)
      val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.updates", apk)
      val intent = Intent(Intent.ACTION_INSTALL_PACKAGE).setDataAndType(uri, "application/vnd.android.package-archive")
        // Without RETURN_RESULT some older installers immediately return to
        // Takt while their UI is still running, falsely offering Install again.
        .putExtra(Intent.EXTRA_RETURN_RESULT, true)
        .apply { clipData = ClipData.newRawUri("Takt update", uri) }
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      legacyInstallerOpened = true
      publish("installing")
      installLauncher.launch(intent)
    } catch (_: Exception) { AppUpdateReopen.clearLegacy(activity); legacyInstallerOpened = false; installFlow.finish(); publish("error", "installer") }
  }

  private fun finishInstallation(incompleteReason: String = "") {
    installFlow.finish()
    publish("verifying")
    work {
      val expected = candidate?.code ?: installer.code
      if (expected > 0 && versionCode(installed()) >= expected) {
        synchronized(this) { candidate = null }; apkReady = false; installer.clear(); publish("current")
      } else if (incompleteReason == "installer") publish("error", "installer")
      else publish("ready", incompleteReason)
    }
  }

  private fun handleInstallerState() {
    when (installer.status) {
      "preparing", "installing", "confirming" -> publish("installing")
      "confirmation" -> {
        publish("installing")
        if (!activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return
        val prompt = installer.takeConfirmation() ?: return
        try { installer.setPromptOpen(true); installLauncher.launch(prompt) }
        catch (_: Exception) { installer.setPromptOpen(false); installer.promptFailed(); installFlow.finish(); publish("error", "installer") }
      }
      "success" -> if (status != "verifying") finishInstallation()
      "ready" -> { installFlow.finish(); publish("ready", installer.error) }
      "error" -> { installFlow.finish(); publish("error", installer.error) }
    }
  }

  fun onPause() = wake.pause()

  fun onResume() {
    wake.resume()
    onPage {
      resumeTransfer()
      if (status != "checking" && status != "downloading") recoverInstaller()
    }
  }

  private fun recoverInstaller() {
    if (legacyInstallerOpened) return
    if (pendingLegacyInstaller) { openLegacyInstaller(); return }
    installer.recover(versionCode(installed()))
    if (installFlow.requested && status == "permission" && !installFlow.waitingPermission && installationPermitted()) {
      installer.forgetPermission()
      installUpdate()
      return
    }
    val continuation = installer.pendingPermission(versionCode(installed()))
    if (!installer.active && !installFlow.requested && continuation > 0) {
      installer.forgetPermission()
      if (installationPermitted()) {
        permissionContinuationCode = continuation
        installAfterCheck = true
        checkForUpdate(true)
        return
      }
    }
    if (installer.status.isNotEmpty()) handleInstallerState()
    else if (installFlow.requested && status == "ready") installUpdate()
  }

  fun close() { closed = true; installer.close(); connection?.disconnect(); executor.shutdownNow(); webView = null }
}
