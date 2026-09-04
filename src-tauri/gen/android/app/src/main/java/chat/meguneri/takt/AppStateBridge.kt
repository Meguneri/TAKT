package chat.meguneri.takt

import android.webkit.JavascriptInterface

class AppStateBridge {
  @Volatile private var foreground = false

  fun update(active: Boolean) {
    foreground = active
  }

  @JavascriptInterface
  fun isForeground(): Boolean = foreground
}
