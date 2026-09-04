package chat.meguneri.takt

import android.webkit.JavascriptInterface
import androidx.core.graphics.Insets

class NativeInsetsBridge {
  @Volatile private var ready = false
  private var top = 0.0
  private var right = 0.0
  private var bottom = 0.0
  private var left = 0.0

  @Synchronized
  fun update(insets: Insets, density: Float) {
    val safeDensity = density.coerceAtLeast(1f).toDouble()
    top = insets.top / safeDensity
    right = insets.right / safeDensity
    bottom = insets.bottom / safeDensity
    left = insets.left / safeDensity
    ready = true
  }

  @JavascriptInterface fun isReady(): Boolean = ready
  @Synchronized @JavascriptInterface fun getTop(): Double = top
  @Synchronized @JavascriptInterface fun getRight(): Double = right
  @Synchronized @JavascriptInterface fun getBottom(): Double = bottom
  @Synchronized @JavascriptInterface fun getLeft(): Double = left
}
