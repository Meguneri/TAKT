package chat.meguneri.takt

/** Coordinates asynchronous WebView replies without retaining a finished ActionMode. */
internal class TextSelectionFormattingSession<Mode : Any>(
  private val allowed: () -> Boolean,
  private val evaluate: (String, (Boolean) -> Unit) -> Unit,
  private val install: (Mode, List<Action>, (String) -> Boolean) -> Unit,
  private val remove: (Mode) -> Unit,
  private val finish: (Mode) -> Unit,
) {
  internal data class Action(val kind: String, val russian: String, val english: String)

  private var active: Mode? = null
  private var generation = 0L
  private var applying = false
  private var available = false

  fun started(mode: Mode) {
    active?.let(remove)
    active = mode
    applying = false
    available = false
    val request = ++generation
    if (!allowed()) return
    evaluate("window.TaktTextFormatting?.nativeSelectionAvailable?.() === true") { selected ->
      if (!current(mode, request)) return@evaluate
      available = selected
      if (selected) install(mode, actions) { kind -> apply(mode, request, kind) }
      else remove(mode)
    }
  }

  fun finished(mode: Mode) {
    if (active !== mode) return
    active = null
    applying = false
    available = false
    ++generation
  }

  fun close() {
    active?.let(remove)
    active = null
    applying = false
    available = false
    ++generation
  }

  private fun current(mode: Mode, request: Long): Boolean =
    active === mode && generation == request && allowed()

  private fun apply(mode: Mode, request: Long, kind: String): Boolean {
    if (!current(mode, request) || !available || applying || actions.none { it.kind == kind }) return false
    applying = true
    // Only a fixed allowlisted command is interpolated. The JS implementation
    // checks its captured input/owner/value and reads the current handle range.
    evaluate("window.TaktTextFormatting?.applyNativeSelection?.(\"$kind\") === true") { applied ->
      if (!current(mode, request)) return@evaluate
      applying = false
      if (applied) {
        available = false
        finish(mode)
      } else {
        available = false
        remove(mode)
      }
    }
    return true
  }

  companion object {
    val actions = listOf(
      Action("bold", "Жирный", "Bold"),
      Action("italic", "Курсив", "Italic"),
      Action("underline", "Подчёркнутый", "Underline"),
      Action("strike", "Зачёркнутый", "Strikethrough"),
      Action("quote", "Цитата", "Quote"),
      Action("code", "Моноширинный", "Monospace"),
      Action("pre", "Блок кода", "Code block"),
      Action("spoiler", "Скрытый текст", "Spoiler"),
      Action("link", "Добавить ссылку", "Add link"),
      Action("clear", "Без форматирования", "Clear formatting"),
    )
  }
}
