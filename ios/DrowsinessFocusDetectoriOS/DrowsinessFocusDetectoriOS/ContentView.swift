import SwiftUI

struct ContentView: View {
    @ObservedObject var cameraManager: CameraSessionManager

    var body: some View {
        ZStack(alignment: .top) {
            CameraPreviewView(session: cameraManager.session)
                .ignoresSafeArea()
                .background(Color.black)

            VStack(alignment: .leading, spacing: 8) {
                Text(cameraManager.statusText)
                    .font(.headline)
                    .fontWeight(.bold)

                Text(cameraManager.eyesText)
                    .font(.subheadline)

                Text(cameraManager.headText)
                    .font(.subheadline)

                if let message = cameraManager.permissionMessage {
                    Text(message)
                        .font(.footnote)
                        .foregroundStyle(.yellow)
                }
            }
            .foregroundStyle(.white)
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.black.opacity(0.55))
        }
        .onAppear {
            cameraManager.start()
        }
        .onDisappear {
            cameraManager.stop()
        }
    }
}

#Preview {
    ContentView(cameraManager: CameraSessionManager(previewMode: true))
}
