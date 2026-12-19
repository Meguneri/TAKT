package chat.meguneri.takt

object NotificationVisibilityPolicy {
  fun shouldSuppress(
    appForeground: Boolean,
    forceShow: Boolean,
    incomingUserId: Long?,
    incomingChatId: Long?,
    visibleUserId: Long?,
    visibleChatId: Long?,
    quietForeground: Boolean = false,
  ): Boolean = appForeground && !forceShow
    && incomingUserId != null && incomingChatId != null
    && (quietForeground || (incomingUserId == visibleUserId && incomingChatId == visibleChatId))
}
