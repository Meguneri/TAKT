import Foundation

/// In-memory only. Tokens contain no message, account, URL or file identifiers.
struct SupportTimings {
    enum Action: CaseIterable { case history, acknowledgement }
    struct Token {
        fileprivate let action: Action
        fileprivate let start: UInt64
        fileprivate let period: UInt64
    }
    struct Sample: Equatable {
        var count = 0
        var maximumMS: UInt64 = 0
    }
    private var buckets: [UInt64: [Action: Sample]] = [:]
    private var period: UInt64 = 0
    private var foreground = true
    private static let second: UInt64 = 1_000_000_000

    mutating func setForeground(_ value: Bool) {
        guard foreground != value else { return }
        foreground = value
        period &+= 1
    }
    mutating func clear() {
        period &+= 1
        buckets.removeAll()
    }
    func begin(_ action: Action, now: UInt64 = DispatchTime.now().uptimeNanoseconds) -> Token? {
        foreground ? Token(action: action, start: now, period: period) : nil
    }
    private mutating func expire(_ second: UInt64) {
        buckets = buckets.filter { $0.key <= second && second - $0.key < 60 }
    }
    mutating func finish(_ token: Token?, now: UInt64 = DispatchTime.now().uptimeNanoseconds) {
        guard foreground, let token, token.period == period, now >= token.start else { return }
        let second = now / Self.second
        expire(second)
        var value = buckets[second]?[token.action] ?? .init()
        value.count += 1
        value.maximumMS = max(value.maximumMS,(now - token.start) / 1_000_000)
        buckets[second,default:[:]][token.action] = value
    }
    mutating func summary(now: UInt64 = DispatchTime.now().uptimeNanoseconds) -> [Action: Sample] {
        expire(now / Self.second)
        return buckets.values.reduce(into: [:]) { result, bucket in
            for (action, sample) in bucket {
                var total = result[action] ?? Sample()
                total.count += sample.count
                total.maximumMS = max(total.maximumMS, sample.maximumMS)
                result[action] = total
            }
        }
    }
}

extension Workspace {
    public func supportSnapshot() -> String {
        guard active, account.id > 0 else { return "" }
        let samples = supportTimings.summary()
        guard !samples.isEmpty else { return "" }
        var lines = [ui("Задержки на Mac за последнюю минуту")]
        for action in SupportTimings.Action.allCases {
            guard let sample = samples[action] else { continue }
            let title = action == .history ? ui("Загрузка истории") : ui("Отправка до ответа сервера")
            lines.append(title + " · " + ui("операций %@", sample.count) + " · " + ui("максимум %@ мс", sample.maximumMS))
        }
        return lines.joined(separator:"\n")
    }
}

public enum SupportDetails {
    public static func compose(_ raw: String, kind: String, snapshot: String, include: Bool) -> String {
        let text = raw.trimmed
        guard kind == "bug", include, !snapshot.isEmpty, !text.isEmpty else { return text }
        return text + "\n\n" + snapshot
    }
}
