import AppKit
import SwiftUI

/// One composition keeps the app mark connected to the welcome copy at every window height.
struct LoginBrandPanel: View {
    private static let icon = Bundle.main.url(forResource: "app-icon-512", withExtension: "png")
        .flatMap { NSImage(contentsOf: $0) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Spacer(minLength: 48)
            VStack(alignment: .leading, spacing: 32) {
                HStack(spacing: 13) {
                    if let icon = Self.icon {
                        Image(nsImage: icon)
                            .resizable()
                            .frame(width: 56, height: 56)
                            .accessibilityHidden(true)
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        Text("ТАКТ")
                            .font(.system(size: 24, weight: .semibold))
                            .tracking(1.8)
                        Text("для Mac")
                            .font(.system(size: 12))
                            .foregroundColor(Atelier.muted)
                    }
                }
                .accessibilityElement(children: .combine)

                VStack(alignment: .leading, spacing: 20) {
                    Text("Ближе.\nВ своём ритме.")
                        .font(.system(size: 37, weight: .medium))
                        .tracking(-1.6)
                        .lineSpacing(3)
                    Text("Разговоры, которым\nхочется уделить внимание.")
                        .font(.system(size: 14))
                        .lineSpacing(5)
                        .foregroundColor(Atelier.muted)
                }
            }
            Spacer(minLength: 48)
        }
        .padding(.horizontal, 38)
        .padding(.vertical, 40)
        .frame(width: 340)
        .frame(maxHeight: .infinity)
        .background {
            ZStack {
                Atelier.sidebar
                RadialGradient(
                    colors: [Atelier.violet.opacity(0.13), .clear],
                    center: UnitPoint(x: 0.12, y: 0.38),
                    startRadius: 0, endRadius: 310
                )
                RadialGradient(
                    colors: [Atelier.color(0x65CFD6, 0x5CCBD5).opacity(0.12), .clear],
                    center: UnitPoint(x: 0.95, y: 0.75),
                    startRadius: 0, endRadius: 250
                )
            }
        }
        .foregroundColor(Atelier.ink)
    }
}
