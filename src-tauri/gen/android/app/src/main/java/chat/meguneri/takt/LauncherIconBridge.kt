package chat.meguneri.takt

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.webkit.JavascriptInterface

class LauncherIconBridge(private val context: Context) {
  private val preferences = context.getSharedPreferences("takt-launcher-icon", Context.MODE_PRIVATE)
  private val aliases = linkedMapOf(
    "default" to "LauncherDefault",
    "deep" to "LauncherDeep",
    "airy" to "LauncherAiry",
  )

  @JavascriptInterface
  fun getCurrent(): String {
    val saved = preferences.getString("selected", "default") ?: "default"
    return if (aliases.containsKey(saved)) saved else "default"
  }

  @JavascriptInterface
  fun setCurrent(icon: String?): Boolean {
    val selected = icon?.takeIf(aliases::containsKey) ?: return false
    val packageManager = context.packageManager
    return try {
      // Enabling the new entry first keeps at least one launcher component
      // available while launchers refresh their cached home-screen icon.
      setAliasState(packageManager, aliases.getValue(selected), PackageManager.COMPONENT_ENABLED_STATE_ENABLED)
      aliases.forEach { (key, alias) ->
        if (key != selected) setAliasState(packageManager, alias, PackageManager.COMPONENT_ENABLED_STATE_DISABLED)
      }
      preferences.edit().putString("selected", selected).apply()
      true
    } catch (_: RuntimeException) {
      false
    }
  }

  private fun setAliasState(packageManager: PackageManager, alias: String, state: Int) {
    packageManager.setComponentEnabledSetting(
      ComponentName(context.packageName, "${context.packageName}.$alias"),
      state,
      PackageManager.DONT_KILL_APP,
    )
  }
}
