package chat.meguneri.takt

import org.junit.Assert.*
import org.junit.Test

class TextSelectionFormattingSessionTest {
  private class Mode {
    val actions = mutableListOf("cut", "copy", "paste")
    var click: ((String) -> Boolean)? = null
    var finished = false
  }
  private class Harness {
    val pending = mutableListOf<Pair<String, (Boolean) -> Unit>>()
    var trusted = true
    val session = TextSelectionFormattingSession<Mode>(
      allowed = { trusted },
      evaluate = { script, reply -> pending.add(script to reply) },
      install = { mode, actions, click ->
        mode.actions.removeAll { it.startsWith("format:") }
        mode.actions.addAll(actions.map { "format:${it.kind}" })
        mode.click = click
      },
      remove = { mode -> mode.actions.removeAll { it.startsWith("format:") } },
      finish = { mode -> mode.finished = true },
    )
    fun reply(available: Boolean) = pending.removeAt(0).second(available)
  }

  @Test fun selectedComposerAddsFormattingWithoutReplacingSystemActions() {
    val h = Harness()
    val mode = Mode()
    h.session.started(mode)
    assertEquals(listOf("cut", "copy", "paste"), mode.actions)
    h.reply(true)
    assertEquals(listOf("cut", "copy", "paste"), mode.actions.take(3))
    assertEquals(10, mode.actions.count { it.startsWith("format:") })
    assertTrue(mode.actions.contains("format:link"))
    assertTrue(mode.actions.contains("format:clear"))
  }

  @Test fun selectedMessageAddsOnlyReplyAndKeepsTheNativeCopyAction() {
    val h = Harness()
    val mode = Mode()
    h.session.started(mode)
    h.reply(false)
    assertTrue(h.pending.single().first.contains("TaktMessageSelection"))
    h.reply(true)
    assertEquals(listOf("cut", "copy", "paste", "format:reply"), mode.actions)
    assertFalse(mode.click!!("bold"))
    assertTrue(mode.click!!("reply"))
    assertTrue(h.pending.single().first.contains("applyNativeReply"))
    h.reply(true)
    assertTrue(mode.finished)
  }

  @Test fun unrelatedOrCollapsedSelectionsKeepOnlyTheNativeMenu() {
    val h = Harness()
    val mode = Mode()
    h.session.started(mode)
    h.reply(false)
    assertEquals(listOf("cut", "copy", "paste"), mode.actions)
    assertNull(mode.click)
    assertFalse(mode.finished)
  }

  @Test fun oldAvailabilityCannotInstallActionsIntoANewerModeOrClosedActivity() {
    val h = Harness()
    val old = Mode()
    val current = Mode()
    h.session.started(old)
    h.session.started(current)
    h.reply(true)
    assertEquals(3, old.actions.size)
    h.reply(true)
    assertEquals(13, current.actions.size)
    h.session.finished(old)
    assertTrue(current.click!!("bold"))
    h.session.close()
    h.reply(true)
    assertFalse(old.finished)
    assertFalse(current.finished)
  }

  @Test fun appliesBeforeFinishingAndRejectsChangedSelectionOrUntrustedPage() {
    val h = Harness()
    val mode = Mode()
    h.session.started(mode)
    h.reply(true)
    assertTrue(mode.click!!("underline"))
    assertFalse(mode.finished)
    assertTrue(h.pending.single().first.contains("applyNativeSelection?.(\"underline\")"))
    h.reply(false)
    assertFalse(mode.finished)
    assertEquals(3, mode.actions.size)
    assertFalse(mode.click!!("javascript:alert(1)"))
    h.session.started(mode)
    h.reply(true)
    assertTrue(mode.click!!("bold"))
    h.trusted = false
    h.reply(true)
    assertFalse(mode.finished)
  }

  @Test fun doubleTapsDoNotApplyTwiceAndOnlyASuccessClosesTheActiveMode() {
    val h = Harness()
    val mode = Mode()
    h.session.started(mode)
    h.reply(true)
    assertTrue(mode.click!!("bold"))
    assertFalse(mode.click!!("italic"))
    assertEquals(1, h.pending.size)
    h.reply(true)
    assertTrue(mode.finished)
  }
}
