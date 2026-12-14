package chat.meguneri.takt

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build

/** Stable, bounded channel IDs: never recreate a channel to override OS settings. */
object NotificationTone {
  const val LEGACY_CHANNEL = "takt_messages"
  private const val KEY = "notification_tone"
  private val names = mapOf("classic" to "Такт", "drop" to "Капля", "crystal" to "Кристалл",
    "velvet" to "Бархат", "orbit" to "Орбита", "pulse" to "Пульс",
    "north" to "Север", "dew" to "Капля росы", "dusk" to "Сумерки", "spark" to "Искра")
  fun valid(id: String) = id == "system" || names.containsKey(id)
  fun channelId(id: String) = if (names.containsKey(id)) "takt_messages_${id}_v1" else LEGACY_CHANNEL
  fun isMessageChannel(id: String?) = id == LEGACY_CHANNEL || names.keys.any { channelId(it) == id }
  fun selected(context: Context): String = TaktFirebaseMessagingService.preferences(context)
    .getString(KEY, "system").orEmpty().takeIf(::valid) ?: "system"
  fun channelId(context: Context) = channelId(selected(context))
  fun soundUri(context: Context, id: String): Uri? = if (id == "system") {
    if (Build.VERSION.SDK_INT >= 26) context.getSystemService(NotificationManager::class.java)
      .getNotificationChannel(LEGACY_CHANNEL)?.sound else RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
  } else if (names.containsKey(id)) {
    // Resource names, not numeric IDs, survive resource-table reordering on update.
    Uri.parse("android.resource://${context.packageName}/raw/takt_${id}_v1")
  } else null

  fun create(context: Context, id: String = selected(context)) {
    if (Build.VERSION.SDK_INT < 26 || !names.containsKey(id)) return
    val manager = context.getSystemService(NotificationManager::class.java)
    val channel = NotificationChannel(channelId(id), "Сообщения · ${names[id]}", NotificationManager.IMPORTANCE_HIGH).apply {
      description = "Новые сообщения в Такте"
      enableVibration(true); setShowBadge(true)
      setSound(soundUri(context, id), AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
    }
    manager.createNotificationChannel(channel)
  }

  fun select(context: Context, id: String): Boolean {
    if (!valid(id)) return false
    // Changing a tone must not bypass a channel the user disabled in Android.
    if (Build.VERSION.SDK_INT >= 26) {
      val manager = context.getSystemService(NotificationManager::class.java)
      for (channel in setOf(LEGACY_CHANNEL, channelId(context))) {
        if (manager.getNotificationChannel(channel)?.importance == NotificationManager.IMPORTANCE_NONE) return false
      }
    }
    create(context, id)
    return TaktFirebaseMessagingService.preferences(context).edit().putString(KEY, id).commit()
  }
}
