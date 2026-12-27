import Foundation

/// The device language is also available before sign-in. Only fixed interface
/// labels can be lookup keys. Display names and message text are never looked up.
public enum InterfaceLanguage {
    public static let key = "takt.uiLanguage"
    public static var current: String {
        UserDefaults.standard.string(forKey: key) == "en" ? "en" : "ru"
    }
    private static let english = Bundle.main.url(forResource: "en", withExtension: "lproj")
        .flatMap { Bundle(url: $0) }

    static func resolve(_ key: StaticString, in bundle: Bundle?) -> String {
        let original = key.description
        return bundle?.localizedString(forKey: original, value: original, table: nil) ?? original
    }
    static func label(_ key: StaticString) -> String {
        resolve(key, in: current == "en" ? english : nil)
    }
}

public func ui(_ label: StaticString) -> String {
    InterfaceLanguage.label(label)
}

public func ui<Value>(_ label: StaticString, _ value: Value) -> String {
    ui(label).replacingOccurrences(of: "%@", with: String(describing: value), options: .literal)
}
