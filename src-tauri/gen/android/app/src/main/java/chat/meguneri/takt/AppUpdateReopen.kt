package chat.meguneri.takt

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat

/** Survives the process kill during replacement; only a user-started self-update may reopen. */
internal object AppUpdateReopen {
  private const val CHANNEL = "takt_updates"
  private const val NOTIFICATION = 815900

  fun rememberLegacy(context: Context, code: Long) {
    context.getSharedPreferences("app-update-reopen-legacy", Context.MODE_PRIVATE).edit().clear()
      .putLong("code", code).putLong("reopen_at", System.currentTimeMillis())
      .putString("status", "installing").commit()
  }

  fun clearLegacy(context: Context) {
    context.getSharedPreferences("app-update-reopen-legacy", Context.MODE_PRIVATE).edit().clear().commit()
  }

  @Synchronized fun complete(context: Context) {
    val session = context.getSharedPreferences("app-update-install", Context.MODE_PRIVATE)
    val legacy = context.getSharedPreferences("app-update-reopen-legacy", Context.MODE_PRIVATE)
    @Suppress("DEPRECATION")
    val info = context.packageManager.getPackageInfo(context.packageName, 0)
    @Suppress("DEPRECATION")
    val installed = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
    val store = if (session.getLong("code", 0) == installed) session else legacy
    if (!AppUpdatePolicy.shouldReopen(store.getString("status", "").orEmpty(), store.getLong("code", 0),
        installed, store.getLong("reopened_code", 0), store.getLong("reopen_at", 0), System.currentTimeMillis())) return
    // Consume before launching: callback and package-replaced can arrive in either order.
    if (!store.edit().putLong("reopened_code", installed).commit()) return
    if (TaktFirebaseMessagingService.appForeground) return
    val launch = Intent(context, MainActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    // Android/OEMs may silently deny a background activity launch. Keep a quiet,
    // direct Open action available; MainActivity removes it as soon as it resumes.
    runCatching {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (Build.VERSION.SDK_INT >= 26) manager.createNotificationChannel(
        NotificationChannel(CHANNEL, "Обновления приложения", NotificationManager.IMPORTANCE_LOW).apply { setSound(null, null) })
      val pending = PendingIntent.getActivity(context, NOTIFICATION, launch,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
      manager.notify(NOTIFICATION, NotificationCompat.Builder(context, CHANNEL)
        .setSmallIcon(R.drawable.ic_takt_notification).setContentTitle("Такт обновлён")
        .setContentText("Нажмите, чтобы вернуться в приложение")
        .setContentIntent(pending).setAutoCancel(true).setSilent(true).build())
    }
    runCatching { context.startActivity(launch) }
  }

  fun resumed(context: Context) {
    (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(NOTIFICATION)
  }
}

/** MY_PACKAGE_REPLACED is a protected system broadcast, sent only to this package. */
class AppUpdateReplacedReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) AppUpdateReopen.complete(context)
  }
}
