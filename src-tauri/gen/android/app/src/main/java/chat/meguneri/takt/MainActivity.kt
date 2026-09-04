package chat.meguneri.takt

import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  private var appWebView: WebView? = null
  private var backRequestPending = false

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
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

  private fun installSystemBarInsets() {
    val root = findViewById<View>(android.R.id.content)
    val initialPaddingLeft = root.paddingLeft
    val initialPaddingTop = root.paddingTop
    val initialPaddingRight = root.paddingRight
    val initialPaddingBottom = root.paddingBottom
    val handledTypes = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()

    ViewCompat.setOnApplyWindowInsetsListener(root) { view, windowInsets ->
      val safeArea = windowInsets.getInsets(handledTypes)
      view.setPadding(
        initialPaddingLeft + safeArea.left,
        initialPaddingTop + safeArea.top,
        initialPaddingRight + safeArea.right,
        initialPaddingBottom + safeArea.bottom,
      )

      // The native root has already applied these insets. Pass zeroes to the
      // WebView so CSS safe-area values cannot add the same space twice.
      WindowInsetsCompat.Builder(windowInsets)
        .setInsets(WindowInsetsCompat.Type.systemBars(), Insets.NONE)
        .setInsets(WindowInsetsCompat.Type.displayCutout(), Insets.NONE)
        .build()
    }
    ViewCompat.requestApplyInsets(root)
  }

  override fun onWebViewCreate(webView: WebView) {
    appWebView = webView
    super.onWebViewCreate(webView)
  }
}
