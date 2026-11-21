import SwiftUI
import TaktClient

/// Keep TAKT's envelope language shared with the web client.
enum MessageReceipt: Equatable {
    case sent, delivered, read

    init(_ message: Message) {
        self = message.readAt != nil ? .read : message.deliveredAt != nil ? .delivered : .sent
    }
    var symbol: String { self == .read ? "envelope.open" : "envelope" }
    var label: String {
        switch self {
        case .sent: return "Отправлено"
        case .delivered: return "Доставлено, не прочитано"
        case .read: return "Прочитано"
        }
    }
}

struct ReceiptIcon: View {
    let receipt: MessageReceipt
    var overMedia = false
    private var tint: Color {
        if overMedia {
            return receipt == .read ? Color(red: 0.396, green: 0.918, blue: 0.839) : .white
        }
        return receipt == .read ? Atelier.color(0x087A6D, 0x65EAD6) : Atelier.color(0x315DA8, 0x8FC5FF)
    }
    var body: some View {
        Image(systemName: receipt.symbol)
            .font(.system(size: 12, weight: .medium))
            .foregroundColor(tint)
            .frame(width: 16, height: 15)
            .accessibilityLabel(receipt.label)
            .help(receipt.label)
    }
}
