// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "PowerboxiOS",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "PowerboxApp", targets: ["PowerboxApp"]),
    ],
    targets: [
        .target(
            name: "PowerboxApp",
            path: "Sources/PowerboxApp"
        ),
    ]
)
