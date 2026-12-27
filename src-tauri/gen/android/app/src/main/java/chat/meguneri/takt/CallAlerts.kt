package chat.meguneri.takt

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.net.URL
import javax.net.ssl.HttpsURLConnection

internal object CallAlerts {
  const val EXTRA_CALL_ID = "takt_call_id"
  private const val CHANNEL = "takt_calls"
  private const val PENDING = "pending"
  private fun state(context: Context) = context.getSharedPreferences("takt_call_alerts", Context.MODE_PRIVATE)
  private fun key(user: Long, id: String) = "$user:$id"
  private fun tag(alert: CallAlertPolicy.Alert) = "takt_call:" + key(alert.user, alert.id)

  // All state changes share the existing account lock. No network access under it.
  fun clear(context: Context) { state(context).edit().clear().commit() }

  private fun remember(context: Context, user: Long, expires: Long, vararg ids: String): Boolean {
    val saved = state(context)
    val now = System.currentTimeMillis()
    val edit = saved.edit()
    saved.all.forEach { (name, value) -> if (value is Long && value <= now) edit.remove(name) }
    for (id in ids) edit.putLong(key(user, id), expires)
    return edit.commit()
  }

  private fun seen(context: Context, user: Long, id: String) =
    state(context).getLong(key(user, id), 0L) > System.currentTimeMillis()

  private fun device(context: Context, user: Long): String? {
    val saved = TaktFirebaseMessagingService.preferences(context)
    if (!NotificationAccountPolicy.accepts(saved.getLong(TaktFirebaseMessagingService.KEY_REGISTERED_USER_ID, 0),
        user, !saved.getString(TaktFirebaseMessagingService.KEY_REGISTRATION_KEY, null).isNullOrEmpty())) return null
    return saved.getString(TaktFirebaseMessagingService.KEY_DEVICE_ID, null)?.takeIf { it.isNotEmpty() }
  }

  fun receive(context: Context, data: Map<String, String>) {
    val alert = CallAlertPolicy.parse(data, System.currentTimeMillis()) ?: return
    val owner = synchronized(NotificationReadState) {
      val owner = device(context, alert.user) ?: return
      if (alert.cancel) {
        // A cancellation can precede an earlier provider retry, even across process death.
        remember(context, alert.user, alert.expires, alert.id)
        context.getSystemService(NotificationManager::class.java).cancel(tag(alert), 0)
        return
      }
      if (TaktFirebaseMessagingService.appForeground || seen(context, alert.user, alert.id)
        || !TaktFirebaseMessagingService.canPostNotifications(context)) return
      owner
    }
    val call = confirm(alert, owner) ?: return
    synchronized(NotificationReadState) {
      if (device(context, alert.user) != owner || TaktFirebaseMessagingService.appForeground
        || seen(context, alert.user, alert.id) || seen(context, alert.user, call)
        || !TaktFirebaseMessagingService.canPostNotifications(context)) return
      if (!remember(context, alert.user, alert.expires, alert.id, call)) return
      val left = CallAlertPolicy.remaining(alert.expires, System.currentTimeMillis())
      if (left == 0L) return
      try { post(context, alert, call, left) }
      catch (_: SecurityException) { /* Permission changed between the check and the system call. */ }
    }
  }

  private fun confirm(alert: CallAlertPolicy.Alert, device: String): String? = runCatching {
    val url = URL(TaktFirebaseMessagingService.PRODUCTION_ORIGIN + "/api/push/native/call-alert")
    val connection = url.openConnection() as HttpsURLConnection
    try {
      connection.requestMethod = "POST"
      connection.instanceFollowRedirects = false
      connection.useCaches = false
      connection.connectTimeout = 2500
      connection.readTimeout = 2500
      connection.doOutput = true
      connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
      val body = JSONObject().put("device_id", device).put("alert_id", alert.id).toString().toByteArray(Charsets.UTF_8)
      connection.setFixedLengthStreamingMode(body.size)
      connection.outputStream.use { it.write(body) }
      if (connection.responseCode != 200) return@runCatching null
      val result = JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
      val call = result.getString("call_id")
      call.takeIf { CallAlertPolicy.confirmed(alert, result.getLong("user_id"), it,
        result.getLong("expires_at_ms"), System.currentTimeMillis()) }
    } finally { connection.disconnect() }
  }.getOrNull()

  private fun post(context: Context, alert: CallAlertPolicy.Alert, call: String, left: Long) {
    val manager = context.getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= 26) {
      manager.createNotificationChannel(NotificationChannel(CHANNEL, "Звонки", NotificationManager.IMPORTANCE_HIGH).apply {
        enableVibration(true)
        setShowBadge(false)
      })
      if (manager.getNotificationChannel(CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE) return
    }
    val uri = Uri.parse("takt://call/${alert.user}/${alert.id}")
    val intent = Intent(context, MainActivity::class.java).apply {
      data = uri
      flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
      putExtra(NativePushBridge.EXTRA_USER_ID, alert.user)
      putExtra(EXTRA_CALL_ID, call)
    }
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    val open = PendingIntent.getActivity(context, 0, intent, flags)
    val metadata = Bundle().apply {
      putLong(NotificationReadState.USER, alert.user)
      putString(EXTRA_CALL_ID, call)
    }
    val notification = NotificationCompat.Builder(context, CHANNEL)
      .addExtras(metadata).setSmallIcon(R.drawable.ic_takt_notification)
      .setContentTitle("Входящий звонок").setContentText("Откройте Такт, чтобы ответить или отклонить")
      .setContentIntent(open).setAutoCancel(true).setOnlyAlertOnce(true).setTimeoutAfter(left)
      .setCategory(NotificationCompat.CATEGORY_CALL).setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPriority(NotificationCompat.PRIORITY_HIGH).setDefaults(NotificationCompat.DEFAULT_ALL).build()
    if (Build.VERSION.SDK_INT < 26) {
      // Android 7 ignores Notification.timeoutAfter. The OS can stop this process at any time.
      val expiry = Intent(context, CallAlertExpiry::class.java).setData(uri).putExtra("tag", tag(alert))
      val pending = PendingIntent.getBroadcast(context, 0, expiry, flags)
      context.getSystemService(AlarmManager::class.java).setExactAndAllowWhileIdle(
        AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + left, pending)
    }
    manager.notify(tag(alert), 0, notification)
  }

  fun capture(context: Context, user: Long, call: String): Boolean {
    if (!CallAlertPolicy.validCall(call) || !seen(context, user, call)) return false
    return state(context).edit().putString(PENDING, call).commit()
  }

  fun consume(context: Context, user: Long): String = synchronized(NotificationReadState) {
    val call = state(context).getString(PENDING, null) ?: return@synchronized ""
    if (device(context, user) == null || !seen(context, user, call)) return@synchronized ""
    state(context).edit().remove(PENDING).apply()
    call
  }

  fun claimInApp(context: Context, user: Long, call: String): Boolean = synchronized(NotificationReadState) {
    if (!CallAlertPolicy.validCall(call) || !TaktFirebaseMessagingService.appForeground) return@synchronized false
    val prefs = TaktFirebaseMessagingService.preferences(context)
    val registered = prefs.getLong(TaktFirebaseMessagingService.KEY_REGISTERED_USER_ID, 0)
    if (registered != 0L && registered != user) return@synchronized false
    val manager = context.getSystemService(NotificationManager::class.java)
    for (item in manager.activeNotifications) {
      val extras = item.notification.extras
      if (extras.getLong(NotificationReadState.USER) == user && extras.getString(EXTRA_CALL_ID) == call)
        manager.cancel(item.tag, item.id)
    }
    if (seen(context, user, call)) return@synchronized false
    remember(context, user, System.currentTimeMillis() + CallAlertPolicy.LIFETIME, call)
    val blocked = Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE
    !blocked && !prefs.getBoolean(TaktFirebaseMessagingService.KEY_QUIET_FOREGROUND, false)
  }
}

class CallAlertExpiry : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val tag = intent.getStringExtra("tag")?.takeIf { it.startsWith("takt_call:") } ?: return
    context.getSystemService(NotificationManager::class.java).cancel(tag, 0)
  }
}
