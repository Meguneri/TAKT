import Foundation

struct OfflineSnapshot: Codable {
    var user: User
    var chats: [Chat]
    var histories: [Int: [Message]]
    var selected: Int?
    var savedAt: Date
}
