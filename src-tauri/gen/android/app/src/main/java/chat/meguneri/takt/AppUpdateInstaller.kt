package chat.meguneri.takt

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import java.io.File
import java.util.UUID

/** User-started self-update; Android decides whether another confirmation is needed. */
internal class AppUpdateInstaller(context: Context) {
  class StartFailure(val fallbackAllowed: Boolean, cause: Exception) : Exception(cause)
  private val context = context.applicationContext
  private val store = this.context.getSharedPreferences(STORE, Context.MODE_PRIVATE)
  // Keep the route across activity/process recreation and clear() before an
  // explicit retry. A different update still starts with the normal session.
  private val retryStore = this.context.getSharedPreferences("app-update-retry", Context.MODE_PRIVATE)
  private val packages get() = context.packageManager.packageInstaller
  private var observer: (() -> Unit)? = null
  val status get() = store.getString("status", "").orEmpty()
  val error get() = store.getString("error", "").orEmpty()
  val version get() = store.getString("version", "").orEmpty()
  val code get() = store.getLong("code", 0)
  val active get() = status in setOf("preparing", "installing", "confirmation", "confirming")

  fun observe(callback: () -> Unit) { observer = callback; changed = callback }
  fun close() { if (changed === observer) changed = null; observer = null }

  fun prefersCompatibility(expectedCode: Long): Boolean =
    AppUpdatePolicy.compatibilityRetry(expectedCode, retryStore.getLong("failed_code", 0))

  fun rememberCompatibility(expectedCode: Long = code) {
    if (expectedCode > 0) retryStore.edit().putLong("failed_code", expectedCode).commit()
  }

  fun start(file: File, version: String, code: Long) {
    abandonRecorded()
    var commitAttempted = false
    try {
      val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
        setAppPackageName(context.packageName)
        setSize(file.length())
        // Explicitly approved for our signed self-updates. Android can still
        // require confirmation; STATUS_PENDING_USER_ACTION remains supported.
        if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
      }
      val id = packages.createSession(params)
      preparingId = id
      val token = UUID.randomUUID().toString().replace("-", "")
      val persisted = store.edit().clear().putInt("id", id).putString("token", token)
        .putLong("reopen_at", System.currentTimeMillis())
        .putString("version", version).putLong("code", code).putString("status", "preparing").commit()
      if (!persisted) { packages.abandonSession(id); throw IllegalStateException("Install state unavailable") }
      packages.openSession(id).use { session ->
        session.openWrite("base.apk", 0, file.length()).use { output ->
          file.inputStream().use { input -> input.copyTo(output, 64 * 1024) }
          session.fsync(output)
        }
        // Mutable extras are required for the OS status. The receiver/component
        // and unguessable callback URI are explicit, and the receiver is private.
        val callback = Intent(context, AppUpdateInstallReceiver::class.java)
          .setAction(ACTION_RESULT).setData(Uri.parse("takt-update://result/$token"))
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or
          (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
        val sender = PendingIntent.getBroadcast(context, id, callback, flags).intentSender
        setStatus("installing")
        commitAttempted = true
        session.commit(sender)
      }
    } catch (failure: Exception) {
      rememberCompatibility(code)
      abandonRecorded()
      setStatus("error", "installer")
      // Do not launch another installer after an uncertain commit. A real OS
      // failure/cancellation also never launches the compatibility route.
      throw StartFailure(!commitAttempted, failure)
    } finally { preparingId = -1 }
  }

  fun takeConfirmation(): Intent? {
    if (status != "confirmation") return null
    val current = confirmation ?: return null
    confirmation = null
    setStatus("confirming")
    return current
  }

  fun promptReturned() {
    if (status != "confirming") return
    // OEM confirmation activities may return RESULT_CANCELED even after the
    // user accepted. Only PackageInstaller's authenticated final callback can
    // decide success/cancellation; keep the committed session alive meanwhile.
    setStatus("installing")
  }

  fun promptFailed() { rememberCompatibility(); abandonRecorded(); setStatus("error", "installer") }

  fun recover(installedCode: Long) {
    if (!active) return
    if (code > 0 && installedCode >= code) { abandonRecorded(); setStatus("success"); return }
    val id = store.getInt("id", -1)
    val info = if (id >= 0) packages.getSessionInfo(id) else null
    // Interrupted preparation or a lost confirmation after process death is
    // retryable from the cached APK; never reconstruct an OS confirmation Intent.
    if (AppUpdatePolicy.interruptedSession(status, info != null, preparingId == id, confirmation != null, promptOpen)) {
      rememberCompatibility(); abandonRecorded(); setStatus("ready", "interrupted")
    }
  }

  fun setPromptOpen(open: Boolean) { promptOpen = open }
  fun rememberPermission(expectedCode: Long) {
    store.edit().putLong("permission_code", expectedCode).putLong("permission_at", SystemClock.elapsedRealtime()).commit()
  }
  fun pendingPermission(installedCode: Long): Long {
    val expected = store.getLong("permission_code", 0)
    return if (AppUpdatePolicy.pendingPermission(expected, installedCode, store.getLong("permission_at", 0), SystemClock.elapsedRealtime())) expected else 0
  }
  fun forgetPermission() { store.edit().remove("permission_code").remove("permission_at").commit() }
  fun clear() { abandonRecorded(); store.edit().clear().commit(); confirmation = null }

  private fun abandonRecorded() {
    val id = store.getInt("id", -1)
    if (id >= 0) runCatching {
      val info = packages.getSessionInfo(id)
      if (info?.installerPackageName == context.packageName) packages.abandonSession(id)
    }
    store.edit().remove("id").remove("token").commit()
    confirmation = null
    promptOpen = false
  }

  private fun setStatus(value: String, reason: String = "") {
    store.edit().putString("status", value).putString("error", reason).commit()
  }

  companion object {
    const val ACTION_RESULT = "chat.meguneri.takt.UPDATE_INSTALL_RESULT"
    private const val STORE = "app-update-install"
    @Volatile private var changed: (() -> Unit)? = null
    @Volatile private var confirmation: Intent? = null
    @Volatile private var promptOpen = false
    @Volatile private var preparingId = -1

    fun receive(context: Context, intent: Intent) {
      if (intent.action != ACTION_RESULT || intent.data?.scheme != "takt-update" || intent.data?.host != "result") return
      val installer = AppUpdateInstaller(context)
      if (!AppUpdatePolicy.validSessionCallback(installer.store.getInt("id", -1), installer.store.getString("token", "").orEmpty(),
          intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1), intent.data?.lastPathSegment.orEmpty())) return
      when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
        PackageInstaller.STATUS_PENDING_USER_ACTION -> {
          @Suppress("DEPRECATION")
          val prompt = if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
            else intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
          if (prompt == null) installer.promptFailed()
          else { confirmation = prompt; installer.setStatus("confirmation") }
        }
        PackageInstaller.STATUS_SUCCESS -> {
          AppUpdateReopen.complete(context)
          installer.abandonRecorded(); installer.setStatus("success")
        }
        PackageInstaller.STATUS_FAILURE_ABORTED -> {
          // Aborted can mean an OEM-abandoned session as well as a user cancel.
          // Never reopen automatically; the next user tap uses the cached APK
          // with the system file installer instead of repeating the same route.
          installer.rememberCompatibility(); installer.abandonRecorded(); installer.setStatus("ready", "cancelled")
        }
        else -> {
          val reason = when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_FAILURE_STORAGE -> "storage"
            PackageInstaller.STATUS_FAILURE_BLOCKED -> "blocked"
            PackageInstaller.STATUS_FAILURE_INCOMPATIBLE -> "incompatible"
            else -> "installer"
          }
          if (reason == "installer") installer.rememberCompatibility()
          installer.abandonRecorded(); installer.setStatus("error", reason)
        }
      }
      changed?.invoke()
    }
  }
}

/** Explicit, non-exported status receiver survives activity/process recreation. */
class AppUpdateInstallReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) { AppUpdateInstaller.receive(context, intent) }
}
