package chat.meguneri.takt

import android.content.Context
import android.content.Intent
import android.webkit.JavascriptInterface
import android.webkit.WebView
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import org.json.JSONObject

class NativePushBridge(private val context: Context) {
  private var webView: WebView? = null

  fun attach(webView: WebView) {
    this.webView = webView
  }

  private var tonePreview: android.media.Ringtone? = null

  @JavascriptInterface
  fun getNotificationTone(): String = NotificationTone.selected(context)

  @JavascriptInterface
  fun setNotificationTone(id: String): Boolean = runCatching { NotificationTone.select(context, id) }.getOrDefault(false)

  @JavascriptInterface
  fun getQuietForeground(): Boolean = TaktFirebaseMessagingService.preferences(context)
    .getBoolean(TaktFirebaseMessagingService.KEY_QUIET_FOREGROUND, false)

  @JavascriptInterface
  fun setQuietForeground(enabled: Boolean): Boolean = runCatching {
    TaktFirebaseMessagingService.preferences(context).edit()
      .putBoolean(TaktFirebaseMessagingService.KEY_QUIET_FOREGROUND, enabled).apply()
    true
  }.getOrDefault(false)

  @JavascriptInterface
  fun previewSystemNotificationTone(): Boolean = try {
    tonePreview?.stop()
    val uri = NotificationTone.soundUri(context, "system")
    tonePreview = uri?.let { android.media.RingtoneManager.getRingtone(context, it) }
    tonePreview?.play()
    val playing = tonePreview
    android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
      if (tonePreview === playing) stopNotificationTonePreview()
    }, 2000)
    tonePreview != null
  } catch (_: Exception) { false }

  @JavascriptInterface
  fun stopNotificationTonePreview() { tonePreview?.stop(); tonePreview = null }

  @JavascriptInterface
  fun supportsReadSync(): Boolean = true

  @JavascriptInterface
  fun supportsCallAlerts(): Boolean = true

  @JavascriptInterface
  fun consumePendingCallId(userId: String): String {
    val user = ReadNotificationPolicy.id(userId) ?: return ""
    return CallAlerts.consume(context, user)
  }

  @JavascriptInterface
  fun claimCallSound(userId: String, callId: String): Boolean {
    val user = ReadNotificationPolicy.id(userId) ?: return false
    return CallAlerts.claimInApp(context, user, callId)
  }

  @JavascriptInterface
  fun canPostNotifications(): Boolean = TaktFirebaseMessagingService.canPostNotifications(context)

  @JavascriptInterface
  fun setVisibleConversation(userId: String, chatId: String, visible: Boolean): Boolean {
    val user = ReadNotificationPolicy.id(userId)
    val chat = ReadNotificationPolicy.id(chatId)
    val editor = TaktFirebaseMessagingService.preferences(context).edit()
    if (visible && user != null && chat != null) {
      editor.putLong(TaktFirebaseMessagingService.KEY_VISIBLE_USER_ID, user)
        .putLong(TaktFirebaseMessagingService.KEY_VISIBLE_CHAT_ID, chat)
    } else {
      editor.remove(TaktFirebaseMessagingService.KEY_VISIBLE_USER_ID)
        .remove(TaktFirebaseMessagingService.KEY_VISIBLE_CHAT_ID)
    }
    editor.apply()
    return !visible || (user != null && chat != null)
  }

  @JavascriptInterface
  fun clearReadNotifications(userId: String, chatId: String, readThrough: String, unreadTotal: Int) {
    val user = ReadNotificationPolicy.id(userId) ?: return
    val chat = ReadNotificationPolicy.id(chatId) ?: return
    val through = ReadNotificationPolicy.id(readThrough) ?: return
    webView?.post {
      if (AppUpdatePolicy.isUpdatePage(webView?.url ?: "")) NotificationReadState.clear(context, user, chat, through, unreadTotal)
    }
  }

  @JavascriptInterface
  fun isConfigured(): Boolean = BuildConfig.TAKT_FCM_CONFIGURED && FirebaseApp.getApps(context).isNotEmpty()

  @JavascriptInterface
  fun requestToken(): Boolean {
    if (!isConfigured()) {
      dispatchToken(null, "Firebase не настроен в этой сборке")
      return false
    }
    FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
      if (!task.isSuccessful || task.result.isNullOrBlank()) {
        dispatchToken(null, "Не удалось получить FCM-токен")
        return@addOnCompleteListener
      }
      synchronized(NotificationReadState) {
        TaktFirebaseMessagingService.preferences(context).edit()
          .putString(TaktFirebaseMessagingService.KEY_FCM_TOKEN, task.result)
          .commit()
        PushTokenRefreshJob.enqueue(context)
      }
      dispatchToken(task.result, null)
    }
    return true
  }

  @JavascriptInterface
  fun rememberRegistration(deviceId: String, token: String, registrationKey: String, userId: String): Boolean {
    val user = ReadNotificationPolicy.id(userId) ?: return false
    if (!deviceId.matches(Regex("[A-Za-z0-9_-]{16,80}")) || token.length !in 32..4096 || registrationKey.length !in 32..160) {
      return false
    }
    synchronized(NotificationReadState) {
      val preferences = TaktFirebaseMessagingService.preferences(context)
      val currentToken = preferences.getString(TaktFirebaseMessagingService.KEY_FCM_TOKEN, null) ?: token
      PushTokenRefreshJob.cancel(context)
      if (preferences.getLong(TaktFirebaseMessagingService.KEY_REGISTERED_USER_ID, 0) != user) {
        NotificationReadState.clearAccountNotifications(context)
        preferences.edit().remove(KEY_PENDING_CHAT_ID).apply()
      }
      preferences.edit()
        .putLong(TaktFirebaseMessagingService.KEY_REGISTERED_USER_ID, user)
        .putString(TaktFirebaseMessagingService.KEY_DEVICE_ID, deviceId)
        .putString(TaktFirebaseMessagingService.KEY_FCM_TOKEN, currentToken)
        .putString(TaktFirebaseMessagingService.KEY_REGISTRATION_KEY, registrationKey)
        .commit()
      // onNewToken may have raced the authenticated registration response.
      if (currentToken != token) PushTokenRefreshJob.enqueue(context)
    }
    return true
  }

  @JavascriptInterface
  fun clearRegistration(): Boolean {
    synchronized(NotificationReadState) {
      PushTokenRefreshJob.cancel(context)
      TaktFirebaseMessagingService.preferences(context).edit()
        .remove(TaktFirebaseMessagingService.KEY_REGISTERED_USER_ID)
        .remove(TaktFirebaseMessagingService.KEY_VISIBLE_USER_ID)
        .remove(TaktFirebaseMessagingService.KEY_VISIBLE_CHAT_ID)
        .remove(KEY_PENDING_CHAT_ID)
        .remove(TaktFirebaseMessagingService.KEY_DEVICE_ID)
        .remove(TaktFirebaseMessagingService.KEY_REGISTRATION_KEY)
        .apply()
      NotificationReadState.clearAccountNotifications(context)
    }
    return true
  }

  @JavascriptInterface
  fun consumePendingChatId(): String {
    synchronized(NotificationReadState) {
    val preferences = TaktFirebaseMessagingService.preferences(context)
    val chatId = preferences.getString(KEY_PENDING_CHAT_ID, "").orEmpty()
    if (chatId.isNotEmpty()) preferences.edit().remove(KEY_PENDING_CHAT_ID).apply()
    return chatId
    }
  }

  fun captureIntent(intent: Intent?) {
    synchronized(NotificationReadState) {
    val saved = TaktFirebaseMessagingService.preferences(context)
    val recipient = intent?.getLongExtra(EXTRA_USER_ID, 0)?.takeIf { it > 0 }
    if (!NotificationAccountPolicy.accepts(saved.getLong(TaktFirebaseMessagingService.KEY_REGISTERED_USER_ID, 0),
        recipient, !saved.getString(TaktFirebaseMessagingService.KEY_REGISTRATION_KEY, null).isNullOrEmpty())) return
    val call = intent?.getStringExtra(CallAlerts.EXTRA_CALL_ID)
    if (call != null) {
      if (!CallAlerts.capture(context, recipient!!, call)) return
      saved.edit().remove(KEY_PENDING_CHAT_ID).apply()
      intent?.removeExtra(CallAlerts.EXTRA_CALL_ID)
      evaluate("window.dispatchEvent(new CustomEvent('takt-open-call', { detail: { userId: $recipient } }))")
      return
    }
    val chatId = intent?.getStringExtra(EXTRA_CHAT_ID).orEmpty()
    if (!chatId.matches(Regex("[1-9][0-9]{0,18}"))) return
    TaktFirebaseMessagingService.preferences(context).edit().putString(KEY_PENDING_CHAT_ID, chatId).apply()
    dispatchPendingChat(chatId, recipient!!)
    }
  }

  private fun dispatchToken(token: String?, error: String?) {
    val detail = JSONObject().apply {
      if (token != null) put("token", token)
      if (error != null) put("error", error)
    }
    evaluate("window.dispatchEvent(new CustomEvent('takt-fcm-token', { detail: $detail }))")
  }

  private fun dispatchPendingChat(chatId: String, userId: Long) {
    evaluate("window.dispatchEvent(new CustomEvent('takt-open-chat', { detail: { chatId: $chatId, userId: $userId } }))")
  }

  private fun evaluate(script: String) {
    webView?.post { webView?.evaluateJavascript(script, null) }
  }

  companion object {
    const val EXTRA_CHAT_ID = "takt_chat_id"
    const val EXTRA_USER_ID = "takt_user_id"
    private const val KEY_PENDING_CHAT_ID = "pending_chat_id"

    fun clearVisibleConversation(context: Context) {
      TaktFirebaseMessagingService.preferences(context).edit()
        .remove(TaktFirebaseMessagingService.KEY_VISIBLE_USER_ID)
        .remove(TaktFirebaseMessagingService.KEY_VISIBLE_CHAT_ID)
        .apply()
    }
  }
}
