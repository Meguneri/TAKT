package chat.meguneri.takt

/** IDs are compared within one account and chat; newer notifications survive. */
object ReadNotificationPolicy {
  fun id(value: String?): Long? = value?.toLongOrNull()?.takeIf { it in 1..9007199254740991L }
  fun shouldDismiss(user: Long, chat: Long, through: Long, notificationUser: Long, notificationChat: Long, message: Long) =
    user > 0 && chat > 0 && through > 0 && notificationUser == user && notificationChat == chat && message in 1..through
}
