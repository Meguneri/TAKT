package chat.meguneri.takt

object NotificationAvatarPolicy {
  fun canRefresh(user: Long, chat: Long, message: Long, postedAt: Long,
                 currentUser: Long, currentChat: Long, currentMessage: Long, currentPostedAt: Long): Boolean =
    postedAt > 0 && postedAt == currentPostedAt && user == currentUser && chat == currentChat && message == currentMessage
}
