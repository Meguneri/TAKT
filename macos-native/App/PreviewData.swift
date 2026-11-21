import AppKit
import TaktClient

enum PreviewData {
    @MainActor static func install(in model: ClientModel) {
        let state = """
        {"current_user":{"id":1,"username":"preview","display_name":"Алексей"},"chats":[
        {"id":10,"title":"Избранное","kind":"saved","saved":true},
        {"id":20,"title":"Мира","kind":"direct","online":true,"last_message":"Вот ради таких моментов ☀️","updated_at":"2026-10-22T08:42:00Z"},
        {"id":30,"title":"Саша","kind":"direct","last_message":"Встретимся у воды?","unread_count":2,"updated_at":"2026-10-22T08:35:00Z"},
        {"id":40,"title":"Студия","kind":"group","member_count":5,"last_message":"Катя: забрала новые эскизы","unread_count":4,"updated_at":"2026-10-22T08:18:00Z"},
        {"id":50,"title":"Оля","kind":"direct","last_message":"Давай оставим вечер свободным","updated_at":"2026-10-22T07:50:00Z"},
        {"id":60,"title":"За город","kind":"group","member_count":8,"last_message":"Маршрут уже готов","updated_at":"2026-10-22T07:12:00Z"}]}
        """
        var history = """
        {"chat":{"id":20,"title":"Мира","kind":"direct","online":true},"messages":[
        {"id":101,"chat_id":20,"body":"Кажется, я нашла место для наших выходных.","kind":"text","mine":false,"sender":"Мира","created_at":"2026-10-22T08:35:00Z"},
        {"id":102,"chat_id":20,"body":"Там почти никого. Только море и этот свет.","kind":"image","mine":false,"sender":"Мира","created_at":"2026-10-22T08:36:00Z","attachments":[{"id":1,"name":"Утро у моря.jpg","content_type":"image/jpeg","size":79000,"url":"/api/attachments/1"}]},
        {"id":103,"chat_id":20,"body":"Давай поедем. Я возьму кофе, ты — плейлист.","kind":"text","mine":true,"sender":"Алексей","created_at":"2026-10-22T08:41:00Z","read_at":"2026-10-22T08:41:30Z","reply":{"id":101,"sender":"Мира","body":"Кажется, я нашла место для наших выходных."}},
        {"id":104,"chat_id":20,"body":"Договорились. И никуда не торопимся ☀️","kind":"text","mine":false,"sender":"Мира","created_at":"2026-10-22T08:42:00Z"}]}
        """
        if CommandLine.arguments.contains("--fixture-layout") {
            var rows: [[String: Any]] = [
                ["id": 201, "body": "Привет!", "mine": false],
                ["id": 202, "body": "Проверим длинное сообщение: оно должно аккуратно переноситься, сохранять привычный размер шрифта и оставлять достаточно места для времени.", "mine": false],
                ["id": 203, "body": "Да, посмотрел", "mine": true],
                ["id": 204, "body": "image.png", "mine": true, "attachments": [["id": 901, "name": "image.png", "content_type": "image/png", "size": 724000, "width": 600, "height": 800, "url": "/api/attachments/901"]]],
                ["id": 205, "body": "И документ с комментариями", "mine": false, "attachments": [["id": 902, "name": "Комментарии к макету.pdf", "content_type": "application/pdf", "size": 217000, "url": "/api/attachments/902"]]]
            ]
            rows.insert(["id": 206, "body": "☀️", "mine": false], at: 3)
            if CommandLine.arguments.contains("--fixture-group") {
                rows[5]["reply"] = ["id": 201, "sender": "Мира", "body": "Оставим фотографии в исходном качестве. Подписи должны переноситься полностью, а документы — сохраняться отдельными файлами."]
                rows[5]["reactions"] = [["emoji": "👍", "count": 2, "mine": false]]
            }
            let messages = rows.enumerated().map { index, row -> [String: Any] in
                var item = row; item["chat_id"] = 20; item["sender"] = row["mine"] as? Bool == true ? "Алексей" : "Мира"; item["kind"] = "text"; item["transcript"] = ""; if item["reactions"] == nil { item["reactions"] = [] }; item["created_at"] = "2026-10-22T08:4\(index):00Z"; return item
            }
            history = String(data: try! JSONSerialization.data(withJSONObject: ["chat": ["id": 20, "title": "Мира", "kind": CommandLine.arguments.contains("--fixture-group") ? "group" : "direct"], "messages": messages]), encoding: .utf8)!
        }
        let decoder = JSONDecoder(); decoder.keyDecodingStrategy = .convertFromSnakeCase
        do { model.installPreview(state: try decoder.decode(StateResponse.self, from: Data((CommandLine.arguments.contains("--fixture-group") ? state.replacingOccurrences(of: "\"kind\":\"direct\"", with: "\"kind\":\"group\"") : state).utf8)), history: try decoder.decode(HistoryResponse.self, from: Data(history.utf8))) }
        catch { fatalError("Invalid bundled design fixture: \(error)") }
    }
    static func portraitFixture() -> NSImage {
        NSImage(size: NSSize(width: 600, height: 800), flipped: false) { bounds in
            NSGradient(starting: NSColor(red: 0.24, green: 0.19, blue: 0.43, alpha: 1), ending: NSColor(red: 0.63, green: 0.70, blue: 0.68, alpha: 1))!.draw(in: bounds, angle: 70)
            NSColor.white.withAlphaComponent(0.75).setFill()
            NSBezierPath(ovalIn: NSRect(x: 340, y: 520, width: 130, height: 130)).fill()
            NSColor(red: 0.12, green: 0.18, blue: 0.27, alpha: 1).setFill()
            let hill = NSBezierPath(); hill.move(to: .zero); hill.line(to: NSPoint(x: 0, y: 290)); hill.curve(to: NSPoint(x: 600, y: 270), controlPoint1: NSPoint(x: 240, y: 590), controlPoint2: NSPoint(x: 350, y: 130)); hill.line(to: NSPoint(x: 600, y: 0)); hill.close(); hill.fill()
            return true
        }
    }
}
