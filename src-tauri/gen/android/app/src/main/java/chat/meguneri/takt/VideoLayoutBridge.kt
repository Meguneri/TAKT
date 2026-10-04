package chat.meguneri.takt

import android.app.Activity
import android.content.pm.ActivityInfo
import android.webkit.JavascriptInterface

/** Own only the orientation override for an explicitly expanded video. */
class VideoLayoutBridge(private val activity: Activity) {
  private var previousOrientation: Int? = null

  @JavascriptInterface
  fun setFullscreen(expanded: Boolean, landscape: Boolean) {
    activity.runOnUiThread {
      if (activity.isFinishing || activity.isDestroyed) return@runOnUiThread
      if (expanded && landscape) {
        if (previousOrientation == null) previousOrientation = activity.requestedOrientation
        activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
      } else {
        previousOrientation?.let { activity.requestedOrientation = it }
        previousOrientation = null
      }
    }
  }
}
