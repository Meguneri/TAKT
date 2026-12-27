import Foundation

public extension Value {
    /// News feeds are read-only for publishing, but support reactions.
    var canReact:Bool {
        guard id > 0, self["current_role"].string != "restricted",
              !self["blocked_by_me"].flag, !self["blocked_me"].flag, !self["peer_deleted"].flag else { return false }
        return isFeed || !readOnly
    }
}
