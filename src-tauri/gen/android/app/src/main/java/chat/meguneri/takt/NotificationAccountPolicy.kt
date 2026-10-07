package chat.meguneri.takt

internal object NotificationAccountPolicy {
  fun accepts(registered: Long, recipient: Long?, hasRegistration: Boolean): Boolean =
    hasRegistration && registered > 0 && recipient == registered
}
