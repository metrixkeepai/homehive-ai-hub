// swift-tools-version: 5.9
import PackageDescription

// DO NOT MODIFY THIS FILE - managed by Capacitor CLI commands
let package = Package(
    name: "CapApp-SPM",
    platforms: [.iOS(.v15)],
    products: [
        .library(
            name: "CapApp-SPM",
            targets: ["CapApp-SPM"])
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", exact: "8.6.3"),
        .package(name: "AparajitaCapacitorSecureStorage", path: "../../../mobile/node_modules/@aparajita/capacitor-secure-storage"),
        .package(name: "CapacitorApp", path: "../../../mobile/node_modules/@capacitor/app"),
        .package(name: "CapacitorBrowser", path: "../../../mobile/node_modules/@capacitor/browser"),
        .package(name: "CapacitorCamera", path: "../../../mobile/node_modules/@capacitor/camera"),
        .package(name: "CapacitorFilesystem", path: "../../../mobile/node_modules/@capacitor/filesystem"),
        .package(name: "CapacitorHaptics", path: "../../../mobile/node_modules/@capacitor/haptics"),
        .package(name: "CapacitorKeyboard", path: "../../../mobile/node_modules/@capacitor/keyboard"),
        .package(name: "CapacitorNetwork", path: "../../../mobile/node_modules/@capacitor/network"),
        .package(name: "CapacitorPushNotifications", path: "../../../mobile/node_modules/@capacitor/push-notifications"),
        .package(name: "CapacitorShare", path: "../../../mobile/node_modules/@capacitor/share"),
        .package(name: "CapawesomeCapacitorFilePicker", path: "../../../mobile/node_modules/@capawesome/capacitor-file-picker"),
        .package(name: "CapgoCapacitorAudioRecorder", path: "../../../mobile/node_modules/@capgo/capacitor-audio-recorder"),
        .package(name: "CapgoCapacitorNativeBiometric", path: "../../../mobile/node_modules/@capgo/capacitor-native-biometric")
    ],
    targets: [
        .target(
            name: "CapApp-SPM",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "Cordova", package: "capacitor-swift-pm"),
                .product(name: "AparajitaCapacitorSecureStorage", package: "AparajitaCapacitorSecureStorage"),
                .product(name: "CapacitorApp", package: "CapacitorApp"),
                .product(name: "CapacitorBrowser", package: "CapacitorBrowser"),
                .product(name: "CapacitorCamera", package: "CapacitorCamera"),
                .product(name: "CapacitorFilesystem", package: "CapacitorFilesystem"),
                .product(name: "CapacitorHaptics", package: "CapacitorHaptics"),
                .product(name: "CapacitorKeyboard", package: "CapacitorKeyboard"),
                .product(name: "CapacitorNetwork", package: "CapacitorNetwork"),
                .product(name: "CapacitorPushNotifications", package: "CapacitorPushNotifications"),
                .product(name: "CapacitorShare", package: "CapacitorShare"),
                .product(name: "CapawesomeCapacitorFilePicker", package: "CapawesomeCapacitorFilePicker"),
                .product(name: "CapgoCapacitorAudioRecorder", package: "CapgoCapacitorAudioRecorder"),
                .product(name: "CapgoCapacitorNativeBiometric", package: "CapgoCapacitorNativeBiometric")
            ]
        )
    ]
)
