package chat.meguneri.takt

internal object NotificationAccountPolicy {
  fun canClear(registered: Long, departing: Long): Boolean =
    registered == 0L || registered == departing

  fun accepts(registered: Long, recipient: Long?, hasRegistration: Boolean): Boolean =
    hasRegistration && registered > 0 && recipient == registered
}
