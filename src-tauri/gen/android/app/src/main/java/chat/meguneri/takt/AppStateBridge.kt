package chat.meguneri.takt

import android.webkit.JavascriptInterface
import android.webkit.CookieManager
import kotlin.concurrent.thread

class AppStateBridge {
  @JavascriptInterface
  fun persistSession() {
    // Disk I/O must not block either WebView's JS bridge or the activity.
    thread(name = "takt-cookie-flush", isDaemon = true) {
      CookieManager.getInstance().flush()
    }
  }
  @Volatile private var foreground = false

  fun update(active: Boolean) {
    foreground = active
  }

  @JavascriptInterface
  fun isForeground(): Boolean = foreground
}
