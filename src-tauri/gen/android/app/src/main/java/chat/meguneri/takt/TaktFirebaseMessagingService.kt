package chat.meguneri.takt

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.media.ThumbnailUtils
import java.util.concurrent.Executor
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.content.ContextCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.URL
import javax.net.ssl.HttpsURLConnection
import android.util.LruCache
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

class TaktFirebaseMessagingService : FirebaseMessagingService() {
  override fun onNewToken(token: String) {
    super.onNewToken(token)
    synchronized(NotificationReadState) {
      preferences(this).edit().putString(KEY_FCM_TOKEN, token).commit()
      PushTokenRefreshJob.enqueue(this)
    }
  }

  override fun onMessageReceived(message: RemoteMessage) {
    super.onMessageReceived(message)
    val data = message.data
    if (data["type"] == CallAlertPolicy.RING || data["type"] == CallAlertPolicy.CANCEL) {
      CallAlerts.receive(this, data)
      return
    }
    val delivery = NotificationAvatarPolicy.Delivery(avatarPool)
    synchronized(NotificationReadState) {
      if (!acceptsAccount(data)) return
      if (data["type"] == "read_sync") {
        val user = ReadNotificationPolicy.id(data["user_id"]) ?: return
        val chat = ReadNotificationPolicy.id(data["chat_id"]) ?: return
        val through = ReadNotificationPolicy.id(data["read_through"]) ?: return
        NotificationReadState.clear(this, user, chat, through, data["badge_count"]?.toIntOrNull() ?: -1)
        return
      }
      val forceShow = data["force_show"] == "true"
      val userId = ReadNotificationPolicy.id(data["user_id"])
      val chatId = ReadNotificationPolicy.id(data["chat_id"])
      val pushPreferences = preferences(this)
      val visibleUserId = pushPreferences.getLong(KEY_VISIBLE_USER_ID, 0L).takeIf { it > 0 }
      val visibleChatId = pushPreferences.getLong(KEY_VISIBLE_CHAT_ID, 0L).takeIf { it > 0 }
      if (NotificationVisibilityPolicy.shouldSuppress(
          appForeground, forceShow, userId, chatId, visibleUserId, visibleChatId,
          quietForeground = pushPreferences.getBoolean(KEY_QUIET_FOREGROUND, false),
        )) return
      if (data["type"] == "reaction") showReactionNotification(data, avatarUpdates = delivery)
      else showNotification(data, avatarUpdates = delivery)
    }
    // Never wait for network or decoding while holding the read-state lock.
    delivery.awaitPortrait()
  }

  override fun onDeletedMessages() {
    preferences(this).edit().putBoolean(KEY_FULL_SYNC_REQUIRED, true).apply()
  }

  private fun showReactionNotification(data: Map<String, String>, avatar: Bitmap? = cachedNotificationAvatar(data),
                                       refresh: Boolean = false, postedAt: Long = System.currentTimeMillis(),
                                       channelId: String = NotificationTone.channelId(this),
                                       avatarUpdates: Executor = avatarPool) {
    if (!acceptsAccount(data) || !canPostNotifications(this)) return
    val user = ReadNotificationPolicy.id(data["user_id"]) ?: return
    val chat = ReadNotificationPolicy.id(data["chat_id"]) ?: return
    val event = ReadNotificationPolicy.id(data["notification_id"]) ?: return
    val messageId = ReadNotificationPolicy.id(data["message_id"])
    if (!refresh && NotificationDeliveryState.alreadyDelivered(this, user, chat, event, "reaction:")) return
    createNotificationChannel(this)
    val intent = Intent(this, MainActivity::class.java).apply {
      action = Intent.ACTION_VIEW
      this.data = android.net.Uri.parse("takt://notification/$user/$chat/reaction/$event")
      flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
      putExtra(NativePushBridge.EXTRA_CHAT_ID, chat.toString())
      putExtra(NativePushBridge.EXTRA_USER_ID, user)
      messageId?.let { putExtra(NativePushBridge.EXTRA_MESSAGE_ID, it) }
    }
    val pending = PendingIntent.getActivity(this, chat.hashCode(), intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    val metadata = android.os.Bundle().apply {
      putLong(NotificationReadState.USER, user)
      putLong(NotificationReadState.CHAT, chat)
      putLong("takt_reaction_event", event)
    }
    // A reaction to an old, already-read message is a new event. Keep it out of
    // message history/watermarks and use a separate tag so it cannot replace messages.
    val builder = NotificationCompat.Builder(this, channelId)
      .addExtras(metadata).setSmallIcon(R.drawable.ic_takt_notification)
      .setContentTitle(data["title"].orEmpty().take(120))
      .setContentText(data["body"].orEmpty().take(500))
      .setStyle(NotificationCompat.BigTextStyle().bigText(data["body"].orEmpty().take(500)))
      .setContentIntent(pending).setAutoCancel(true).setOnlyAlertOnce(refresh)
      .setWhen(postedAt).setPriority(NotificationCompat.PRIORITY_HIGH)
    builder.setLargeIcon(avatar ?: initialsIcon(data["title"].orEmpty()))
    if (Build.VERSION.SDK_INT < 26 && NotificationTone.selected(this) != "system")
      builder.setSound(NotificationTone.soundUri(this, NotificationTone.selected(this)))
    val tag = "takt-reaction-$user-$chat"
    NotificationManagerCompat.from(this).notify(tag, 0, builder.build())
    if (!refresh) NotificationDeliveryState.record(this, user, chat, event, "reaction:")
    val portraitKey = NotificationAvatarPolicy.cacheKey(data)
    if (!refresh && avatar == null && portraitKey != null) avatarUpdates.execute {
      try {
        val loaded = notificationAvatar(data["avatar_url"]) { acceptsAccount(data) } ?: return@execute
        synchronized(NotificationReadState) {
          if (!acceptsAccount(data)) return@synchronized
          val current = getSystemService(NotificationManager::class.java).activeNotifications
            .firstOrNull { it.tag == tag && it.id == 0 } ?: return@synchronized
          if (current.notification.extras.getLong("takt_reaction_event") == event) {
            avatarCache.put(portraitKey, Pair(android.os.SystemClock.elapsedRealtime(), loaded))
            showReactionNotification(data, loaded, true, postedAt, channelId)
          }
        }
      } catch (_: Exception) { /* Optional portrait never delays delivery. */ }
    }
  }

  private fun showNotification(data: Map<String, String>, avatar: Bitmap? = cachedNotificationAvatar(data),
                               refresh: Boolean = false, postedAt: Long = System.currentTimeMillis(),
                               channelId: String = NotificationTone.channelId(this),
                               avatarUpdates: Executor = avatarPool) {
    // Rechecked for asynchronous portrait updates after logout/account switch.
    if (!acceptsAccount(data)) return
    if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
      return
    }
    createNotificationChannel(this)
    if (!canPostNotifications(this)) return
    val chatId = data["chat_id"].orEmpty().takeIf { it.matches(Regex("[1-9][0-9]{0,18}")) }
    val messageId = data["message_id"].orEmpty().toLongOrNull()
    val userId = ReadNotificationPolicy.id(data["user_id"]) ?: 0L
    if (NotificationReadState.alreadyRead(this, userId, chatId?.toLongOrNull() ?: 0L, messageId ?: 0L)) return
    // Durable server retries can arrive after provider acceptance but before its
    // acknowledgement was saved. Do not ring again or resurrect a dismissed
    // notification. Portrait refreshes and explicit test notifications bypass it.
    if (!refresh && data["force_show"] != "true" && NotificationDeliveryState.alreadyDelivered(
        this, userId, chatId?.toLongOrNull() ?: 0L, messageId ?: 0L,
      )) return
    val intent = Intent(this, MainActivity::class.java).apply {
      action = Intent.ACTION_VIEW
      this.data = android.net.Uri.parse("takt://notification/$userId/${chatId ?: "general"}")
      flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
      if (chatId != null) putExtra(NativePushBridge.EXTRA_CHAT_ID, chatId)
      putExtra(NativePushBridge.EXTRA_USER_ID, userId)
    }
    val requestCode = (chatId?.toLongOrNull() ?: messageId ?: System.currentTimeMillis()).hashCode()
    val title = data["title"].orEmpty().ifBlank { "Такт" }.take(120)
    val senderName = data["sender_name"].orEmpty().ifBlank { title }.take(120)
    val group = data["chat_kind"] == "group"
    val body = data["body"].orEmpty().ifBlank { "Новое сообщение" }.take(500)
    val badgeCount = data["badge_count"]?.toIntOrNull()?.coerceIn(0, 999) ?: 0
    val portrait = avatar ?: initialsIcon(senderName)
    val sender = Person.Builder()
      .setName(senderName)
      .setKey("takt-sender-${data["sender_id"] ?: chatId ?: "general"}")
      .setIcon(IconCompat.createWithBitmap(portrait))
      .build()
    val localUser = Person.Builder().setName("Вы").build()
    val incoming = NotificationCompat.MessagingStyle.Message(body, postedAt, sender).apply {
      extras.putLong(NotificationReadState.MESSAGE, messageId ?: 0L)
    }
    val history = ConversationNotifications.history(this, userId, chatId?.toLongOrNull() ?: 0L, incoming)
      .ifEmpty { listOf(incoming) }
    val latestMessage = history.last().extras.getLong(NotificationReadState.MESSAGE, messageId ?: 0L)
    // Keep the long-lived shortcut chat-only. The tap belongs to the newest
    // displayed message, even if FCM delivered an older item out of order.
    val tap = Intent(intent).apply {
      if (chatId != null && latestMessage > 0L) {
        this.data = android.net.Uri.parse("takt://notification/$userId/$chatId/message/$latestMessage")
        putExtra(NativePushBridge.EXTRA_MESSAGE_ID, latestMessage)
      }
    }
    val pendingIntent = PendingIntent.getActivity(this, requestCode, tap,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    val metadata = android.os.Bundle().apply {
      putLong(NotificationReadState.USER, userId)
      putLong(NotificationReadState.CHAT, chatId?.toLongOrNull() ?: 0L)
      putLong(NotificationReadState.MESSAGE, latestMessage)
    }
    val messageStyle = NotificationCompat.MessagingStyle(localUser)
      .setGroupConversation(group)
    if (group) messageStyle.setConversationTitle(data["chat_title"].orEmpty().ifBlank { title }.take(120))
    history.forEach(messageStyle::addMessage)
    val notificationTag = NotificationConversationPolicy.tag(userId, chatId?.toLongOrNull() ?: 0L)
    if (notificationTag != null && messageId != null && latestMessage > messageId) {
      // A delayed group message may belong to a different person. Append it
      // to history without replacing the newest sender, icon or tap target.
      val current = getSystemService(NotificationManager::class.java).activeNotifications
        .firstOrNull { it.tag == notificationTag && it.id == 0 }?.notification ?: return
      if (current.extras.getLong(NotificationReadState.MESSAGE, 0L) != latestMessage) return
      val updated = NotificationCompat.Builder(this, current).setStyle(messageStyle).setOnlyAlertOnce(true).build()
      NotificationManagerCompat.from(this).notify(notificationTag, 0, updated)
      if (!refresh) NotificationDeliveryState.record(this, userId, chatId?.toLongOrNull() ?: 0L, messageId)
      return
    }
    val shortcut = chatId?.let {
      val shortcutId = "takt-user-$userId-chat-$it"
      ShortcutInfoCompat.Builder(this, shortcutId)
        .setActivity(ComponentName(this, MainActivity::class.java))
        .setShortLabel(title.take(40))
        .setLongLabel(title)
        .setIcon(IconCompat.createWithAdaptiveBitmap(portrait))
        .setPerson(sender)
        .setIntent(intent)
        .setIsConversation()
        .build()
    }
    if (shortcut != null) {
      try {
        // Android 11+ requires a published long-lived conversation shortcut
        // to render the sender portrait together with the app's small badge.
        ShortcutManagerCompat.pushDynamicShortcut(this, shortcut)
      } catch (_: IllegalArgumentException) {
        // Keep showing the notification if an OEM rejects shortcut metadata.
      } catch (_: IllegalStateException) {
        // The user may still be locked while an FCM message is delivered.
      }
    }
    val builder = NotificationCompat.Builder(this, channelId)
      .addExtras(metadata)
      .setSmallIcon(R.drawable.ic_takt_notification)
      .setColor(ContextCompat.getColor(this, R.color.takt_notification))
      .setContentTitle(title)
      .setContentText(body)
      .setSubText("Такт")
      .setStyle(messageStyle)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setAutoCancel(true)
      .setOnlyAlertOnce(refresh)
      .setWhen(postedAt)
      .setContentIntent(pendingIntent)
      .setNumber(badgeCount)
    if (Build.VERSION.SDK_INT < 26 && NotificationTone.selected(this) != "system") {
      builder.setSound(NotificationTone.soundUri(this, NotificationTone.selected(this)))
    }
    if (shortcut != null) builder.setShortcutInfo(shortcut)
    // Keep the portrait as the standard large-icon fallback for OEM layouts
    // while the small monochrome Takt icon remains the application badge.
    builder.setLargeIcon(portrait)
    val notification = builder.build()
    val notificationId = if (notificationTag != null) 0 else messageId?.hashCode() ?: requestCode
    NotificationManagerCompat.from(this).notify(notificationTag, notificationId, notification)
    if (!refresh) NotificationDeliveryState.record(this, userId, chatId?.toLongOrNull() ?: 0L, messageId ?: 0L)
    val portraitKey = NotificationAvatarPolicy.cacheKey(data)
    if (!refresh && avatar == null && portraitKey != null) {
      // Portrait I/O must not delay delivery or hold the read-watermark lock.
      avatarUpdates.execute {
        try {
          val avatar = notificationAvatar(data["avatar_url"]) { acceptsAccount(data) } ?: return@execute
          synchronized(NotificationReadState) {
            if (!acceptsAccount(data)) return@synchronized
            val current = getSystemService(NotificationManager::class.java).activeNotifications
              .firstOrNull { it.id == notificationId && it.tag == notificationTag } ?: return@synchronized
            val extras = current.notification.extras
            if (!NotificationAvatarPolicy.canRefresh(userId, chatId?.toLongOrNull() ?: 0L, latestMessage, postedAt,
                extras.getLong(NotificationReadState.USER, 0), extras.getLong(NotificationReadState.CHAT, 0),
                extras.getLong(NotificationReadState.MESSAGE, 0), current.notification.`when`)) return@synchronized
            // showNotification rechecks the read watermark before a silent update.
            avatarCache.put(portraitKey, Pair(android.os.SystemClock.elapsedRealtime(), avatar))
            showNotification(data, avatar, true, postedAt, channelId)
          }
        } catch (_: Exception) {
          // The original message remains delivered if optional portrait work fails.
        }
      }
    }
  }

  private fun acceptsAccount(data: Map<String, String>): Boolean {
    val saved = preferences(this)
    return NotificationAccountPolicy.accepts(saved.getLong(KEY_REGISTERED_USER_ID, 0),
      ReadNotificationPolicy.id(data["user_id"]), !saved.getString(KEY_REGISTRATION_KEY, null).isNullOrEmpty())
  }

  private fun initialsIcon(name: String): Bitmap {
    val size = NotificationAvatarPolicy.ICON_SIZE
    val initial = NotificationAvatarPolicy.initial(name)
    return Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888).also { icon ->
      val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = android.graphics.Color.WHITE
        textSize = size * .43f
        textAlign = Paint.Align.CENTER
        isFakeBoldText = true
      }
      Canvas(icon).apply {
        drawColor(0xff514882.toInt())
        drawText(initial, size / 2f, (size - paint.ascent() - paint.descent()) / 2f, paint)
      }
    }
  }

  private fun decodePortrait(bytes: ByteArray): Bitmap? {
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
    val sample = NotificationAvatarPolicy.sampleSize(options.outWidth, options.outHeight)
    if (sample == 0) return null
    options.inJustDecodeBounds = false
    options.inSampleSize = sample
    val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) ?: return null
    val size = NotificationAvatarPolicy.ICON_SIZE
    return ThumbnailUtils.extractThumbnail(decoded, size, size)
  }

  private fun cachedNotificationAvatar(data: Map<String, String>): Bitmap? {
    val cached = avatarCache.get(NotificationAvatarPolicy.cacheKey(data) ?: return null) ?: return null
    return cached.second.takeIf { android.os.SystemClock.elapsedRealtime() - cached.first < 60_000 }
  }

  private fun notificationAvatar(value: String?, stillCurrent: () -> Boolean): Bitmap? {
    val path = value.orEmpty()
    if (!path.matches(Regex("/api/notification-avatars/[1-9][0-9]{0,18}\\?token=[A-Za-z0-9_.-]{16,512}"))) return null
    return NotificationAvatarPolicy.loadPortrait(stillCurrent) { fetchPortrait(path) }
  }

  private fun fetchPortrait(path: String): Bitmap? {
    var connection: HttpsURLConnection? = null
    return try {
      connection = URL(PRODUCTION_ORIGIN + path).openConnection() as HttpsURLConnection
      connection.instanceFollowRedirects = false
      connection.connectTimeout = 2_000
      connection.readTimeout = 2_000
      connection.setRequestProperty("Accept", "image/*")
      if (connection.responseCode in setOf(408, 500, 502, 503, 504)) throw IOException("Transient portrait error")
      if (connection.responseCode != 200 || connection.contentLength > NotificationAvatarPolicy.MAX_BYTES) return null
      val output = ByteArrayOutputStream()
      connection.inputStream.use { input ->
        val buffer = ByteArray(16 * 1024)
        var total = 0
        while (true) {
          val read = input.read(buffer)
          if (read < 0) break
          total += read
          if (total > NotificationAvatarPolicy.MAX_BYTES) return null
          output.write(buffer, 0, read)
        }
      }
      decodePortrait(output.toByteArray())
    } finally {
      connection?.disconnect()
    }
  }

  companion object {
    private val avatarCache = LruCache<String, Pair<Long, Bitmap>>(32)
    internal fun clearPortraits() = avatarCache.evictAll()
    private val avatarPool = ThreadPoolExecutor(2, 2, 30, TimeUnit.SECONDS,
      ArrayBlockingQueue<Runnable>(32), ThreadPoolExecutor.DiscardOldestPolicy()).apply { allowCoreThreadTimeOut(true) }
    const val KEY_FCM_TOKEN = "fcm_token"
    const val KEY_REGISTERED_USER_ID = "registered_user_id"
    const val KEY_DEVICE_ID = "device_id"
    const val KEY_REGISTRATION_KEY = "registration_key"
    const val KEY_FULL_SYNC_REQUIRED = "full_sync_required"
    const val KEY_QUIET_FOREGROUND = "quiet_foreground"
    const val KEY_VISIBLE_USER_ID = "visible_user_id"
    const val KEY_VISIBLE_CHAT_ID = "visible_chat_id"
    private const val PREFERENCES = "takt_native_push"
    private const val CHANNEL_MESSAGES = "takt_messages"
    internal const val PRODUCTION_ORIGIN = "https://151.243.181.177"
    @Volatile var appForeground = false

    fun preferences(context: Context) = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

    fun canPostNotifications(context: Context): Boolean {
      if (Build.VERSION.SDK_INT >= 33
        && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
      ) return false
      val notifications = NotificationManagerCompat.from(context)
      if (!notifications.areNotificationsEnabled()) return false
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val manager = context.getSystemService(NotificationManager::class.java)
        for (id in setOf(CHANNEL_MESSAGES, NotificationTone.channelId(context))) {
          if (manager.getNotificationChannel(id)?.importance == NotificationManager.IMPORTANCE_NONE) return false
        }
      }
      return true
    }

    fun createNotificationChannel(context: Context) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
      val manager = context.getSystemService(NotificationManager::class.java)
      val channel = NotificationChannel(
        CHANNEL_MESSAGES,
        "Сообщения",
        NotificationManager.IMPORTANCE_HIGH,
      ).apply {
        description = "Новые сообщения в Такте"
        enableVibration(true)
        setShowBadge(true)
      }
      manager.createNotificationChannel(channel)
      NotificationTone.create(context)
    }
  }
}
