import Foundation
import TaktCore

#if DEBUG
// Keep the disposable local fixture session in memory to simulate a restart.
final class SavedCredentials:@unchecked Sendable {
    private let lock = NSLock()
    private var session = DeviceSession()
    func store(_ value:DeviceSession) {
        lock.lock()
        session = value
        lock.unlock()
    }
    func read() -> DeviceSession {
        lock.lock()
        defer { lock.unlock() }
        return session
    }
}

extension Contract {
    static func checkSaved(_ first:TaktAPI,other:TaktAPI,port:UInt16,credentials:DeviceSession,
                           source:Int,destination:Int,copy:Int) async throws {
        let owner = credentials.owner
        let restart = TaktAPI(fixturePort:port,credentials:credentials)
        try require(try await restart.send("session")["user"].id == owner,"Restarted Saved session")
        let seen = try await restart.savedAction(source,owner:owner)
        try require(seen.copyID == copy && seen.removes,"Restored removal label after restart")
        do {
            try await other.removeSaved(seen)
            throw ServiceError("Foreign saved command")
        } catch is CancellationError {}
        let duplicate = try await restart.sendMessage(Outgoing(owner:owner,chat:destination,forward:source))
        try require(duplicate.id == copy,"Repeated forward returns the existing private copy")
        try await restart.removeSaved(seen)
        let empty = try await first.savedAction(source,owner:owner)
        try require(!empty.removes && empty.copyID == nil,"Removed the displayed copy")
        let replacement = try await first.sendMessage(Outgoing(owner:owner,chat:destination,forward:source))
        try require(replacement.id != copy,"New saved copy")
        do {
            try await restart.removeSaved(seen)
            throw ServiceError("Stale command removed the replacement")
        } catch let error as ServiceError where error.status == 409 {}
        let current = try await restart.savedAction(source,owner:owner)
        try require(current.copyID == replacement.id,"New copy survived old menu command")
        try await restart.removeSaved(current)
        try require(try await first.savedAction(source,owner:owner).copyID == nil,"Removed newly confirmed copy")
        await restart.invalidate()
        print("Saved Messages restart, repeated forward, owner and stale removal OK")
    }
}
#endif
