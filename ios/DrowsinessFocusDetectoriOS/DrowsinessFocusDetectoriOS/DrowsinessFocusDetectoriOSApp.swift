import SwiftUI

@main
struct DrowsinessFocusDetectoriOSApp: App {
    @StateObject private var cameraManager = CameraSessionManager()

    var body: some Scene {
        WindowGroup {
            ContentView(cameraManager: cameraManager)
        }
    }
}
