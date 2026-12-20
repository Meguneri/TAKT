package chat.meguneri.takt

import android.os.Bundle
import android.view.ActionMode
import android.view.View
import android.view.inputmethod.InputMethodManager
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  private var appWebView: WebView? = null
  private var textSelectionMenu: NativeTextSelectionMenu? = null
  private var backRequestPending = false
  private val nativeInsetsBridge = NativeInsetsBridge()
  private val appStateBridge = AppStateBridge()
  private val nativePushBridge = NativePushBridge(this)
  private val appUpdateBridge = AppUpdateBridge(this)
  private val downloadBridge = DownloadBridge(this)
  private val videoLayoutBridge = VideoLayoutBridge(this)

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    downloadBridge.onCreate()
    TaktFirebaseMessagingService.createNotificationChannel(this)
    PushTokenRefreshJob.resume(this)
    nativePushBridge.captureIntent(intent)
    installSystemBarInsets()
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val webView = appWebView
        if (webView == null) {
          isEnabled = false
          onBackPressedDispatcher.onBackPressed()
          isEnabled = true
          return
        }
        // Android can deliver the keyboard's Back to the Activity before the
        // WebView has finished resizing. Consume it as an IME dismissal, not
        // as a request to leave the selected conversation.
        if (ViewCompat.getRootWindowInsets(webView)?.isVisible(WindowInsetsCompat.Type.ime()) == true) {
          (getSystemService(INPUT_METHOD_SERVICE) as? InputMethodManager)
            ?.hideSoftInputFromWindow(webView.windowToken, 0)
          return
        }
        if (backRequestPending) return
        backRequestPending = true
        webView.evaluateJavascript(
          """(() => {
            const event = new CustomEvent('takt-native-back', { cancelable: true });
            window.dispatchEvent(event);
            return event.defaultPrevented;
          })()""".trimIndent()
        ) { handled ->
          backRequestPending = false
          if (handled == "true") return@evaluateJavascript
          if (webView.canGoBack()) {
            webView.goBack()
          } else {
            isEnabled = false
            onBackPressedDispatcher.onBackPressed()
            isEnabled = true
          }
        }
      }
    })
  }

  override fun onResume() {
    super.onResume()
    TaktFirebaseMessagingService.appForeground = true
    AppUpdateReopen.resumed(this)
    appStateBridge.update(true)
    dispatchAppState(true)
    appUpdateBridge.onResume()
  }

  override fun onPause() {
    appUpdateBridge.onPause()
    textSelectionMenu?.close()
    appStateBridge.persistSession()
    TaktFirebaseMessagingService.appForeground = false
    NativePushBridge.clearVisibleConversation(this)
    appStateBridge.update(false)
    dispatchAppState(false)
    super.onPause()
  }

  override fun onDestroy() {
    textSelectionMenu?.close()
    textSelectionMenu = null
    videoLayoutBridge.setFullscreen(false, false)
    downloadBridge.close()
    appUpdateBridge.close()
    super.onDestroy()
  }

  override fun onNewIntent(intent: android.content.Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    nativePushBridge.captureIntent(intent)
  }

  override fun onActionModeStarted(mode: ActionMode) {
    super.onActionModeStarted(mode)
    textSelectionMenu?.started(mode)
  }

  override fun onActionModeFinished(mode: ActionMode) {
    textSelectionMenu?.finished(mode)
    super.onActionModeFinished(mode)
  }

  private fun dispatchAppState(active: Boolean) {
    appWebView?.evaluateJavascript(
      "window.dispatchEvent(new CustomEvent('takt-native-app-state', { detail: { active: $active } }))",
      null,
    )
  }

  private fun installSystemBarInsets() {
    val root = findViewById<View>(android.R.id.content)
    val handledTypes = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()

    ViewCompat.setOnApplyWindowInsetsListener(root) { _, windowInsets ->
      val safeArea = windowInsets.getInsets(handledTypes)
      nativeInsetsBridge.update(safeArea, resources.displayMetrics.density)
      appWebView?.post {
        appWebView?.evaluateJavascript("window.dispatchEvent(new Event('takt-native-insets'))", null)
      }

      // CSS applies this one safe rectangle to both in-flow and fixed panels.
      // Passing zeroes prevents env(safe-area-inset-*) from adding it again.
      WindowInsetsCompat.Builder(windowInsets)
        .setInsets(WindowInsetsCompat.Type.systemBars(), Insets.NONE)
        .setInsets(WindowInsetsCompat.Type.displayCutout(), Insets.NONE)
        .build()
    }
    ViewCompat.requestApplyInsets(root)
  }

  override fun onWebViewCreate(webView: WebView) {
    textSelectionMenu?.close()
    appWebView = webView
    textSelectionMenu = NativeTextSelectionMenu(this, webView)
    webView.addJavascriptInterface(nativeInsetsBridge, "TaktNativeInsets")
    webView.addJavascriptInterface(appStateBridge, "TaktNativeAppState")
    webView.addJavascriptInterface(LauncherIconBridge(this), "TaktLauncherIcons")
    webView.addJavascriptInterface(downloadBridge, "TaktDownloads")
    webView.addJavascriptInterface(videoLayoutBridge, "TaktVideoLayout")
    nativePushBridge.attach(webView)
    webView.addJavascriptInterface(nativePushBridge, "TaktFirebasePush")
    appUpdateBridge.attach(webView)
    webView.addJavascriptInterface(appUpdateBridge, "TaktAppUpdates")
    super.onWebViewCreate(webView)
    // Only the media viewer handles two-finger zoom, through its pointer events.
    webView.settings.setSupportZoom(false)
    webView.settings.builtInZoomControls = false
    ViewCompat.requestApplyInsets(findViewById(android.R.id.content))
  }
}
