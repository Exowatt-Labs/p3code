// swift-tools-version:6.0
// P3 Code: the Phonon-2 dictation helper. `Sources/PhononCoreML` and
// `Binaries/PhononTDT.xcframework` are vendored unchanged from upstream
// phonon-coreml (see README.md); only `p3-phonon-helper` is ours.
import PackageDescription

let package = Package(
    name: "p3-phonon-helper",
    platforms: [.macOS(.v15)],
    products: [
        .executable(name: "p3-phonon-helper", targets: ["p3-phonon-helper"]),
    ],
    targets: [
        .binaryTarget(name: "PhononTDT", path: "Binaries/PhononTDT.xcframework"),
        .target(name: "PhononCoreML", dependencies: ["PhononTDT"], path: "Sources/PhononCoreML"),
        .executableTarget(name: "p3-phonon-helper", dependencies: ["PhononCoreML"], path: "Sources/p3-phonon-helper"),
    ]
)
