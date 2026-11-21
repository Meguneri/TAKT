import SwiftUI
import TaktClient

struct ConversationExtras: View {
    @ObservedObject var model: ClientModel
    let mode: String
    let chatId: Int?
    @Environment(\.dismiss) private var dismiss
    @ViewState private var summary: Summary?
    @ViewState private var feeds: [Feed] = []
    @ViewState private var reports: [ModerationReport] = []
    @ViewState private var error: String?
    @ViewState private var busy = false
    struct Summary: Decodable {
        var sourceCount: Int; var decisions: [Item]; var actions: [Item]; var files: [Item]
        struct Item: Decodable, Identifiable { var messageId: Int; var text: String; var sender: String; var id: Int { messageId } }
    }
    struct Feed: Decodable, Identifiable { var key: String; var title: String; var sourceName: String; var chatId: Int; var subscribed: Bool; var id: String { key } }
    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack { Text(mode == "summary" ? "Важное в разговоре" : mode == "feeds" ? "Ленты" : mode == "reports" ? "Мои жалобы" : "Звонки").font(.system(size: 21, weight: .semibold)); Spacer(); IconButton(symbol: "xmark", label: "Закрыть") { dismiss() } }
            if let error { Text(error).font(.system(size: 12)).foregroundColor(.red) }
            if busy { ProgressView().controlSize(.small) }
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if let summary {
                        Text("Фрагменты из последних \(summary.sourceCount) сообщений, отобранные по ключевым словам. Открывайте источник для полного контекста.").font(.system(size: 12)).foregroundColor(Atelier.muted)
                        section("Договорённости", items: summary.decisions); section("Вопросы и просьбы", items: summary.actions); section("Файлы", items: summary.files)
                    } else if mode == "feeds" {
                        ForEach(feeds) { feed in
                            HStack { VStack(alignment: .leading) { Text(feed.title); Text(feed.sourceName).font(.system(size: 11)).foregroundColor(Atelier.muted) }; Spacer()
                                Button(feed.subscribed ? "Открыть" : "Подписаться") { run {
                                    if !feed.subscribed { let _: ChatResponse = try await model.api.request("/api/feeds/\(feed.key)/subscribe", method: "POST", body: [:]); await model.refreshChats() }
                                    await model.select(feed.chatId); dismiss()
                                } }.disabled(busy)
                            }.padding(10)
                        }
                        if feeds.isEmpty, !busy { Text("На сервере пока нет доступных лент").foregroundColor(Atelier.muted) }
                    } else if mode == "reports" {
                        ForEach(reports) { report in
                            VStack(alignment: .leading, spacing: 5) { Text(report.messageExcerpt ?? "Сообщение").lineLimit(4); Text(report.status == "open" ? "На рассмотрении" : "Рассмотрена").font(.system(size: 11)).foregroundColor(Atelier.muted) }.padding(10)
                        }
                        if reports.isEmpty, !busy { Text("Вы ещё не отправляли жалобы").foregroundColor(Atelier.muted) }
                    } else if mode == "calls" {
                        ForEach(model.calls) { call in
                            HStack {
                                Image(systemName: call.mode == "video" ? "video" : "phone")
                                VStack(alignment: .leading, spacing: 5) { Text(call.title ?? "Звонок"); Text(call.status == "active" ? "Идёт звонок" : call.status == "ringing" ? "Ожидание ответа" : call.status == "declined" ? "Отклонён" : "Завершён").font(.system(size: 11)).foregroundColor(Atelier.muted) }
                                Spacer()
                                Button("Открыть диалог") { Task { await model.select(call.chatId); dismiss() } }
                            }.padding(10)
                        }
                        if model.calls.isEmpty { Text("Звонков пока нет").foregroundColor(Atelier.muted) }
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
        }.padding(24).frame(width: 510, height: 480).background(Atelier.paper).foregroundColor(Atelier.ink)
            .task { guard !model.preview else { return }; run {
                if mode == "summary", let chatId { summary = try await model.api.request("/api/chats/\(chatId)/summary") }
                if mode == "feeds" { struct Response: Decodable { var feeds: [Feed] }; let response: Response = try await model.api.request("/api/feeds"); feeds = response.feeds }
                if mode == "reports" { struct Response: Decodable { var reports: [ModerationReport] }; let response: Response = try await model.api.request("/api/reports"); reports = response.reports }
            } }
    }
    private func section(_ title: String, items: [Summary.Item]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title).font(.headline)
            if items.isEmpty { Text("Нет подходящих фрагментов").font(.system(size: 12)).foregroundColor(Atelier.muted) }
            ForEach(items) { item in
                Button { run { if let chatId { try await model.revealSource(chatId: chatId, messageId: item.messageId); dismiss() } } } label: {
                    VStack(alignment: .leading, spacing: 5) { Text(item.sender).font(.system(size: 11, weight: .semibold)); Text(item.text).font(.system(size: 13)).multilineTextAlignment(.leading) }.padding(12).frame(maxWidth: .infinity, alignment: .leading).background(Atelier.surface, in: RoundedRectangle(cornerRadius: 12))
                }.buttonStyle(.plain)
            }
        }
    }
    private func run(_ operation: @escaping () async throws -> Void) { guard !busy else { return }; busy = true; Task { defer { busy = false }; do { try await operation() } catch { self.error = error.localizedDescription } } }
}
