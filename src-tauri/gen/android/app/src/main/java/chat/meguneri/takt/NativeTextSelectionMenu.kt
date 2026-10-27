package chat.meguneri.takt

import android.app.Activity
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.webkit.WebView

/** Adds to WebView's native selection menu, leaving Android editing actions intact. */
internal class NativeTextSelectionMenu(private val activity: Activity, private val webView: WebView) {
  private val session = TextSelectionFormattingSession<ActionMode>(
    allowed = { !activity.isFinishing && !activity.isDestroyed && activity.hasWindowFocus()
      && AppUpdatePolicy.isBundledPage(webView.url.orEmpty()) },
    evaluate = { script, reply -> webView.evaluateJavascript(script) { result -> reply(result == "true") } },
    install = { mode, actions, apply ->
      val menu = mode.menu
      menu.removeGroup(FORMATTING_GROUP)
      val russian = activity.resources.configuration.locales[0].language == "ru"
      if (actions.size == 1 && actions[0].kind == "reply") {
        menu.add(FORMATTING_GROUP, FORMATTING_ITEM, Menu.CATEGORY_SECONDARY,
          if (russian) "Ответить" else "Reply")
          .setShowAsActionFlags(MenuItem.SHOW_AS_ACTION_IF_ROOM)
          .setOnMenuItemClickListener { apply("reply") }
      } else {
        val submenu = menu.addSubMenu(FORMATTING_GROUP, FORMATTING_ITEM, Menu.CATEGORY_SECONDARY,
          if (russian) "Форматирование" else "Formatting")
        submenu.item.setShowAsAction(MenuItem.SHOW_AS_ACTION_NEVER)
        actions.forEachIndexed { index, action ->
          submenu.add(FORMATTING_GROUP, FORMATTING_ITEM + index + 1, index,
            if (russian) action.russian else action.english)
            .setOnMenuItemClickListener { apply(action.kind) }
        }
      }
      mode.invalidate()
    },
    remove = { mode ->
      if (mode.menu.findItem(FORMATTING_ITEM) != null) {
        mode.menu.removeGroup(FORMATTING_GROUP)
        if (!activity.isFinishing && !activity.isDestroyed && activity.hasWindowFocus()) mode.invalidate()
      }
    },
    // Finish only after JS applies the selection. Closing first clears WebView's
    // range on Android, and can dismiss the keyboard or lose the intended text.
    finish = { mode -> mode.finish() },
  )

  fun started(mode: ActionMode) = session.started(mode)
  fun finished(mode: ActionMode) = session.finished(mode)
  fun close() = session.close()

  private companion object {
    const val FORMATTING_GROUP = 0x54414B54
    const val FORMATTING_ITEM = 0x54414B00
  }
}
