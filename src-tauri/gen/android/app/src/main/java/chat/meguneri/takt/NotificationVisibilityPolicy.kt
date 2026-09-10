package chat.meguneri.takt

object NotificationVisibilityPolicy {
  fun shouldSuppress(
    appForeground: Boolean,
    forceShow: Boolean,
    incomingUserId: Long?,
    incomingChatId: Long?,
    visibleUserId: Long?,
    visibleChatId: Long?,
  ): Boolean = appForeground && !forceShow
    && incomingUserId != null && incomingChatId != null
    && incomingUserId == visibleUserId && incomingChatId == visibleChatId
}
