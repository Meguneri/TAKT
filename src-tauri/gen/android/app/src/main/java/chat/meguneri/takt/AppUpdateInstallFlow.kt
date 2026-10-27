package chat.meguneri.takt

/** User consent survives a background download, but never a cancelled prompt. */
internal class AppUpdateInstallFlow {
  enum class Action { NONE, PERMISSION, INSTALL }
  var requested = false
    private set
  private var permissionOpen = false
  val waitingPermission get() = permissionOpen
  private var installerOpen = false

  fun request(): Boolean {
    if (permissionOpen || installerOpen) return false
    requested = true
    return true
  }

  fun next(resumed: Boolean, permitted: Boolean): Action {
    if (!requested || !resumed || permissionOpen || installerOpen) return Action.NONE
    if (!permitted) {
      permissionOpen = true
      return Action.PERMISSION
    }
    requested = false
    installerOpen = true
    return Action.INSTALL
  }

  fun permissionResult(granted: Boolean) {
    permissionOpen = false
    if (!granted) requested = false
  }

  fun finish() {
    requested = false
    permissionOpen = false
    installerOpen = false
  }
}
