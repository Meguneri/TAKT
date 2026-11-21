import AppKit
import UserNotifications
import TaktClient

@MainActor final class NotificationCoordinator: NSObject, UNUserNotificationCenterDelegate {
    weak var model: ClientModel?
    private var seen: Set<String> = []
    init(model: ClientModel) {
        self.model = model; super.init()
        UNUserNotificationCenter.current().delegate = self
        model.onEvents = { [weak self] events in self?.receive(events) }
    }
    private func receive(_ events: [EventsResponse.Event]) {
        guard let model, !model.preview, let user = model.user else { return }
        for event in events where event.kind == "message" && event.payload.senderId != user.id {
            guard let chatId = event.chatId, let messageId = event.payload.messageId else { continue }
            let key = "\(user.id):\(chatId):\(messageId)"
            guard seen.insert(key).inserted else { continue }
            if seen.count > 2000 { seen = [key] }
            if model.active && model.selectedId == chatId && model.atBottom && !model.showSearch { continue }
            Task { [weak self] in
                do {
                    let permissions = await UNUserNotificationCenter.current().notificationSettings()
                    guard permissions.authorizationStatus == .authorized || permissions.authorizationStatus == .provisional else { return }
                    let settings: NotificationSettingsResponse = try await model.api.request("/api/notifications/settings", query: ["chat_id": String(chatId)])
                    guard model.user?.id == user.id, settings.chat != nil, settings.chat?.mode != "muted", !Self.isQuiet(settings.settings) else { return }
                    if settings.chat?.mode == "mentions", event.payload.mentioned != true { return }
                    guard model.user?.id == user.id else { return }
                    let content = UNMutableNotificationContent()
                    content.title = model.chats.first(where: { $0.id == chatId })?.title ?? event.payload.sender ?? "ТАКТ"
                    content.body = event.payload.body?.isEmpty == false ? event.payload.body! : "Новое вложение"
                    content.sound = .default; content.threadIdentifier = "\(user.id):\(chatId)"
                    content.userInfo = ["account": user.id, "chat": chatId, "message": messageId]
                    try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: key, content: content, trigger: nil))
                } catch { if model.user?.id == user.id { self?.model?.error = "Уведомление не доставлено: \(error.localizedDescription)" } }
            }
        }
    }
    static func isQuiet(_ value: QuietSettings, now: Date = Date()) -> Bool {
        guard value.quietEnabled else { return false }
        var calendar = Calendar(identifier: .gregorian); calendar.timeZone = TimeZone(identifier: value.timezone) ?? .gmt
        func minute(_ text: String) -> Int { let parts = text.split(separator: ":").compactMap { Int($0) }; return parts.count == 2 ? parts[0] * 60 + parts[1] : 0 }
        let current = calendar.component(.hour, from: now) * 60 + calendar.component(.minute, from: now)
        let start = minute(value.quietStart), end = minute(value.quietEnd)
        return start == end || (start < end ? current >= start && current < end : current >= start || current < end)
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        let info = response.notification.request.content.userInfo
        Task { @MainActor [weak self] in
            defer { completionHandler() }
            guard let model = self?.model, let account = info["account"] as? Int, account == model.user?.id,
                  let chat = info["chat"] as? Int, let message = info["message"] as? Int else { return }
            NSApp.activate(ignoringOtherApps: true); NSApp.windows.first?.makeKeyAndOrderFront(nil)
            do { try await model.revealSource(chatId: chat, messageId: message) } catch { model.error = error.localizedDescription }
        }
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound])
    }
}
