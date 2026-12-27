import Foundation

public enum CallCamera {
    public static func resolve(_ preference:String, available:[String]) -> String? {
        if preference.isEmpty { return available.first }
        return available.contains(preference) ? preference : nil
    }
}

public struct CallLink:Equatable,Sendable {
    public let id:String
    public let chat:Int
    public let origin:Int
    public let video:Bool
    public let status:String
    public let created:Date
    public let lifetime:TimeInterval
    public let routesAvailable:Bool
    public init?(_ value:Value) {
        let key = value["id"].string
        let state = value["status"].string
        guard UUID(uuidString:key) != nil, value["chat_id"].int > 0, value["initiator_id"].int > 0,
              ["video","audio"].contains(value["mode"].string),
              ["ringing","active","declined","ended"].contains(state),
              let date = value["created_at"].string.taktDate else { return nil }
        id = key
        routesAvailable = value["ice_routes"].flag
        chat = value["chat_id"].int
        origin = value["initiator_id"].int
        video = value["mode"].string == "video"
        status = state
        created = date
        let timeout = value["ring_timeout"].int
        lifetime = (15...120).contains(timeout) ? Double(timeout) : 60
    }
    public var ended:Bool { status == "declined" || status == "ended" }
    public func expired(at instant:Date = Date()) -> Bool {
        status == "ringing" && instant.timeIntervalSince(created) >= lifetime
    }
}

public struct Route: Equatable, Sendable {
    public let urls:[String]
    public let username:String?
    public let password:String?
    public let relay:Bool
    public init?(_ value:Value) {
        let list = value["urls"].string.nilIfEmpty.map { [$0] } ?? value["urls"].items.map(\.string)
        guard (1...8).contains(list.count) else { return nil }
        let isRelay = list[0].hasPrefix("turn")
        for url in list {
            guard url.utf8.count <= 360, isRelay == url.hasPrefix("turn"),
                  url.range(of:#"^(?:turns?|stuns?):(?:[a-zA-Z0-9\-\.]+|\[[a-fA-F0-9:]+\])(?::[0-9]{1,5})?(?:\?transport=(?:tcp|udp))?\z"#,options:.regularExpression) != nil
            else { return nil }
        }
        let user = value["username"].string, pass = value["credential"].string
        guard !isRelay || ((1...180).contains(user.utf8.count) && (1...1024).contains(pass.utf8.count)) else { return nil }
        username = isRelay ? user : nil
        password = isRelay ? pass : nil
        urls = list
        relay = isRelay
    }
}

public enum CallSignal:Equatable, Sendable {
    case offer(String), answer(String), candidate(String,Int32,String?), restart
    public init?(_ payload:Value) {
        switch payload["type"].string {
        case "offer","answer":
            let description = payload["description"], sdp = description["sdp"].string
            guard description["type"] == payload["type"], (1...24000).contains(sdp.utf8.count) else { return nil }
            self = payload["type"].string == "offer" ? .offer(sdp) : .answer(sdp)
        case "candidate":
            let value = payload["candidate"], sdp = value["candidate"].string
            let index = value["sdpMLineIndex"].int
            guard sdp.hasPrefix("candidate:"), sdp.utf8.count <= 4096, (0...255).contains(index),
                  value["sdpMid"].string.utf8.count <= 128 else { return nil }
            self = .candidate(sdp,Int32(index),value["sdpMid"].string.nilIfEmpty)
        case "restart": self = .restart
        default: return nil
        }
    }
    public var payload:Value {
        switch self {
        case .offer(let sdp): return ["type":"offer","description":["type":"offer","sdp":.text(sdp)]]
        case .answer(let sdp): return ["type":"answer","description":["type":"answer","sdp":.text(sdp)]]
        case .candidate(let text,let index,let mid):
            return ["type":"candidate","candidate":["candidate":.text(text),"sdpMLineIndex":.integer(Int(index)),
                                                     "sdpMid":mid.map(Value.text) ?? .none]]
        case .restart: return ["type":"restart"]
        }
    }
}

public extension TaktAPI {
    func dial(_ chat:Int,video:Bool) async throws -> CallLink {
        let data = try await send("chats/\(chat)/calls",.post,["mode":video ? "video" : "audio"])
        guard let link = CallLink(data["call"]), link.chat == chat, link.origin == ownerID else {
            throw ServiceError(ui("Сервер не подтвердил звонок"))
        }
        return link
    }
    func checkCall(_ link:CallLink) async throws -> CallLink {
        let reply = try await send("calls/\(link.id)")
        guard let fresh = CallLink(reply["call"]), fresh.id == link.id, fresh.chat == link.chat else {
            throw ServiceError(ui("Звонок недоступен"))
        }
        return fresh
    }
    func callRoutes(_ link:CallLink) async throws -> [Route] {
        guard link.routesAvailable else {
            // Compatibility with Takt 0.8.209 and earlier.
            return [Route(["urls":"stun:stun.l.google.com:19302"])].compactMap { $0 }
        }
        let result = try await send("calls/\(link.id)/ice")
        return result["ice_servers"].items.prefix(8).compactMap(Route.init)
    }
    func callStatus(_ link:CallLink,_ status:String) async throws {
        guard ["active","declined","ended"].contains(status) else { throw ServiceError(ui("Неизвестный статус")) }
        let reply = try await send("calls/\(link.id)",.patch,["status":.text(status)])
        if status == "active" && reply["status"].string != "active" { throw ServiceError(ui("Звонок уже завершён")) }
    }
    func signal(_ link:CallLink,_ signal:CallSignal) async throws {
        try await send("calls/\(link.id)/signals",.post,signal.payload)
    }
    func signals(_ link:CallLink,after cursor:Int) async throws -> [Value] {
        let page = try await send("calls/\(link.id)/signals",query:["after":String(max(0,cursor))])
        return page["signals"].items.filter { $0.id > cursor && $0["sender_id"].int != ownerID }
    }
}

/// Per-call state. A restarted ICE offer belongs to the same call. A duplicate
/// POST must not replace the peer or request camera consent a second time.
public struct Negotiation:Sendable {
    public enum Step:Equatable,Sendable {
        case respond(String), repeatAnswer(String), accept(String), reconnect, add(CallSignal), ignore
    }
    public let outgoing:Bool
    public private(set) var cursor = 0
    public private(set) var lastOffer:String?
    public private(set) var lastAnswer:String?
    public private(set) var pendingOffer:String?
    public private(set) var buffered:[CallSignal] = []
    private var connected = false
    private var answered = false
    public init(outgoing:Bool) { self.outgoing = outgoing }
    // Until we create a local answer, an active incoming call belongs to
    // another device. A subsequent ICE restart keeps the original owner.
    public func answeredElsewhere(_ status:String) -> Bool {
        status == "active" && !outgoing && !answered
    }
    public mutating func sentOffer(_ sdp:String) { pendingOffer = sdp }
    public mutating func setOffer(_ sdp:String) {
        lastOffer = sdp
        lastAnswer = nil
    }
    public mutating func setAnswer(_ sdp:String) {
        lastAnswer = sdp
        pendingOffer = nil
        answered = true
    }
    public mutating func advance(_ id:Int) { cursor = max(cursor,id) }
    public mutating func readyForIce() -> [CallSignal] {
        connected = true
        let batch = buffered
        buffered = []
        return batch
    }
    public mutating func receive(_ input:CallSignal) -> Step {
        switch input {
        case .offer(let sdp):
            guard !outgoing else { return .ignore }
            if sdp == lastOffer, let answer = lastAnswer { return .repeatAnswer(answer) }
            return .respond(sdp)
        case .answer(let sdp):
            guard outgoing, pendingOffer != nil, lastAnswer != sdp else { return .ignore }
            return .accept(sdp)
        case .candidate:
            if connected && pendingOffer == nil { return .add(input) }
            if buffered.count < 128 && !buffered.contains(input) { buffered.append(input) }
            return .ignore
        case .restart:
            return outgoing && answered ? .reconnect : .ignore
        }
    }
}
