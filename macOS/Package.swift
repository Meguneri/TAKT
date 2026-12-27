// swift-tools-version: 5.9
import PackageDescription
import Foundation

let withPrivateRooms = ProcessInfo.processInfo.environment["TAKT_PRIVATE_REVIEW"] == "1"
let roomSettings: [SwiftSetting] = withPrivateRooms ? [.define("PRIVATE_REVIEW")] : []

var products: [Product] = [
    .library(name:"TaktCore",targets:["TaktCore"]),
    .executable(name:"TaktContract",targets:["TaktContract"])
]
var targets: [Target] = [
    .systemLibrary(name:"TaktPrivate",path:"PrivateBridge"),
    .target(name:"TaktCore",dependencies:withPrivateRooms ? ["TaktPrivate"] : [],swiftSettings:roomSettings),
    .testTarget(name:"TaktCoreTests",dependencies:["TaktCore"]),
    .executableTarget(name:"TaktContract",dependencies:["TaktCore"],path:"Checks",swiftSettings:roomSettings)
]

#if os(macOS)
products.append(.executable(name:"TaktMac",targets:["TaktMac"]))
targets += [
    .binaryTarget(name:"WebRTC",
        url:"https://github.com/stasel/WebRTC/releases/download/159.0.0/WebRTC-M159.xcframework.zip",
        checksum:"34c3be7fbb40818e1f56215d58998811771692c8324d4583a1237ecc6fbaffa7"),
    .binaryTarget(name:"Sparkle",
        url:"https://github.com/sparkle-project/Sparkle/releases/download/2.11.1/Sparkle-for-Swift-Package-Manager.zip",
        checksum:"a2117a9371eae8058cee212525e16c0613b553ab068e66e70642e3b0a3ef9628"),
    .executableTarget(name:"TaktMac",dependencies:["TaktCore","WebRTC","Sparkle"],
        swiftSettings:roomSettings,
        linkerSettings:[.linkedFramework("Security"),.linkedFramework("AVFoundation"),
                        .linkedFramework("VideoToolbox"),.linkedFramework("CoreMedia"),
                        .linkedFramework("AudioToolbox"),.linkedLibrary("c++")])
]
#endif
let package = Package(name:"TaktNative",platforms:[.macOS(.v14)],products:products,targets:targets,swiftLanguageVersions:[.v5])
