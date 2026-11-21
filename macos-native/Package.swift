// swift-tools-version: 5.9
import PackageDescription

let package = Package(name: "TaktMac", platforms: [.macOS(.v13)], products: [
    .executable(name: "TaktMac", targets: ["TaktMac"]),
    .executable(name: "TaktMacChecks", targets: ["TaktMacChecks"]),
    .executable(name: "TaktVaultChecks", targets: ["TaktVaultChecks"])
], targets: [
    .target(name: "TaktClient", path: "Client"),
    .executableTarget(name: "TaktMac", dependencies: ["TaktClient"], path: "App"),
    .executableTarget(name: "TaktMacChecks", dependencies: ["TaktClient"], path: "Checks"),
    .executableTarget(name: "TaktVaultChecks", dependencies: ["TaktClient"], path: "VaultChecks")
])
