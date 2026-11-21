// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "TaktNativePrototype",
    platforms: [.macOS(.v13)],
    products: [
        .executable(name: "TaktNativePrototype", targets: ["TaktNativePrototype"]),
        .executable(name: "PrototypeCoreChecks", targets: ["PrototypeCoreChecks"])
    ],
    targets: [
        .target(name: "PrototypeCore", path: "Core"),
        .executableTarget(name: "TaktNativePrototype", dependencies: ["PrototypeCore"], path: "Sources"),
        // Command Line Tools do not ship XCTest. These executable regressions need no full Xcode download.
        .executableTarget(name: "PrototypeCoreChecks", dependencies: ["PrototypeCore"], path: "Tests")
    ]
)
