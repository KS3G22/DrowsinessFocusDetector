import AVFoundation
import AudioToolbox
import Foundation
import ImageIO
import SwiftUI
import UIKit
import Vision

final class CameraSessionManager: NSObject, ObservableObject {
    @Published var statusText = "Status: Waiting..."
    @Published var eyesText = "Eyes: -"
    @Published var headText = "Head: -"
    @Published var permissionMessage: String?

    let session = AVCaptureSession()

    private let sessionQueue = DispatchQueue(label: "camera.session.queue")
    private let videoOutputQueue = DispatchQueue(label: "camera.video.output.queue")

    private var isConfigured = false
    private var isRunning = false
    private var isProcessingFrame = false
    private let previewMode: Bool
    private var imageOrientation: CGImagePropertyOrientation = .leftMirrored

    private var eyesClosedStartTime: Date?
    private var headDownStartTime: Date?
    private var lastAlertTime: Date = .distantPast

    private let eyeOpenThreshold: CGFloat = 0.18
    private let headDownThresholdDegrees: Double = 18.0
    private let drowsyEyesDuration: TimeInterval = 1.5
    private let drowsyHeadDuration: TimeInterval = 1.5
    private let alertCooldown: TimeInterval = 3.0

    init(previewMode: Bool = false) {
        self.previewMode = previewMode
        super.init()

        if previewMode {
            statusText = "Status: Preview"
            eyesText = "Eyes: left=0.32 right=0.35 avg=0.34"
            headText = "Head: pitch=5.0 yaw=0.0"
            permissionMessage = "Live camera is available when run on iPhone."
        }
    }

    func start() {
        guard !previewMode else { return }

        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            permissionMessage = nil
            configureAndStartSessionIfNeeded()
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
                DispatchQueue.main.async {
                    if granted {
                        self?.permissionMessage = nil
                        self?.configureAndStartSessionIfNeeded()
                    } else {
                        self?.permissionMessage = "Camera permission was denied."
                        self?.statusText = "Status: Camera permission denied"
                    }
                }
            }
        case .denied, .restricted:
            permissionMessage = "Enable camera access in Settings to start detection."
            statusText = "Status: Camera permission denied"
        @unknown default:
            permissionMessage = "Camera permission status is unavailable."
            statusText = "Status: Camera unavailable"
        }
    }

    func stop() {
        guard !previewMode else { return }

        sessionQueue.async { [weak self] in
            guard let self, self.isRunning else { return }
            self.session.stopRunning()
            self.isRunning = false
        }
    }

    private func configureAndStartSessionIfNeeded() {
        sessionQueue.async { [weak self] in
            guard let self else { return }

            if !self.isConfigured {
                self.configureSession()
            }

            guard self.isConfigured, !self.isRunning else { return }
            self.session.startRunning()
            self.isRunning = true
            self.updateUI(
                status: "Status: Camera running",
                eyes: "Eyes: -",
                head: "Head: -"
            )
        }
    }

    private func configureSession() {
        session.beginConfiguration()
        session.sessionPreset = .high

        defer {
            session.commitConfiguration()
        }

        guard let camera = preferredCamera() else {
            updateUI(
                status: "Status: No camera available",
                eyes: "Eyes: -",
                head: "Head: -"
            )
            return
        }

        do {
            let input = try AVCaptureDeviceInput(device: camera)
            if session.canAddInput(input) {
                session.addInput(input)
                imageOrientation = camera.position == .front ? .leftMirrored : .right
                if camera.position != .front {
                    DispatchQueue.main.async {
                        self.permissionMessage = "Front camera was unavailable, so the app is using the back camera."
                    }
                }
            } else {
                updateUI(
                    status: "Status: Failed to add camera input",
                    eyes: "Eyes: -",
                    head: "Head: -"
                )
                return
            }
        } catch {
            updateUI(
                status: "Status: Camera input error: \(error.localizedDescription)",
                eyes: "Eyes: -",
                head: "Head: -"
            )
            return
        }

        let videoOutput = AVCaptureVideoDataOutput()
        videoOutput.alwaysDiscardsLateVideoFrames = true
        videoOutput.videoSettings = [
            kCVPixelBufferPixelFormatTypeKey as String: Int(kCVPixelFormatType_32BGRA)
        ]
        videoOutput.setSampleBufferDelegate(self, queue: videoOutputQueue)

        if session.canAddOutput(videoOutput) {
            session.addOutput(videoOutput)
        } else {
            updateUI(
                status: "Status: Failed to add video output",
                eyes: "Eyes: -",
                head: "Head: -"
            )
            return
        }

        if let connection = videoOutput.connection(with: .video) {
            if connection.isVideoMirroringSupported, camera.position == .front {
                connection.isVideoMirrored = true
            }
            if connection.isVideoRotationAngleSupported(90) {
                connection.videoRotationAngle = 90
            }
        }

        isConfigured = true
    }

    private func preferredCamera() -> AVCaptureDevice? {
        let deviceTypes: [AVCaptureDevice.DeviceType] = [
            .builtInTrueDepthCamera,
            .builtInWideAngleCamera
        ]

        let frontDiscovery = AVCaptureDevice.DiscoverySession(
            deviceTypes: deviceTypes,
            mediaType: .video,
            position: .front
        )

        if let frontCamera = frontDiscovery.devices.first {
            return frontCamera
        }

        let backDiscovery = AVCaptureDevice.DiscoverySession(
            deviceTypes: [.builtInWideAngleCamera],
            mediaType: .video,
            position: .back
        )
        return backDiscovery.devices.first
    }

    private func analyze(buffer: CMSampleBuffer) {
        guard !isProcessingFrame else { return }
        isProcessingFrame = true

        let request = VNDetectFaceLandmarksRequest { [weak self] request, error in
            defer { self?.isProcessingFrame = false }

            guard let self else { return }

            if let error {
                self.updateUI(
                    status: "Status: Detection error: \(error.localizedDescription)",
                    eyes: "Eyes: -",
                    head: "Head: -"
                )
                return
            }

            let faces = request.results as? [VNFaceObservation] ?? []
            self.handleFaceObservations(faces)
        }

        do {
            let handler = VNImageRequestHandler(
                cmSampleBuffer: buffer,
                orientation: imageOrientation,
                options: [:]
            )
            try handler.perform([request])
        } catch {
            isProcessingFrame = false
            updateUI(
                status: "Status: Vision error: \(error.localizedDescription)",
                eyes: "Eyes: -",
                head: "Head: -"
            )
        }
    }

    private func handleFaceObservations(_ faces: [VNFaceObservation]) {
        guard let face = faces.first else {
            eyesClosedStartTime = nil
            headDownStartTime = nil
            updateUI(
                status: "Status: No face detected",
                eyes: "Eyes: -",
                head: "Head: -"
            )
            return
        }

        let leftEyeOpen = eyeOpenness(for: face.landmarks?.leftEye, in: face.boundingBox)
        let rightEyeOpen = eyeOpenness(for: face.landmarks?.rightEye, in: face.boundingBox)
        let averageEyeOpen = averageEye(leftEyeOpen, rightEyeOpen)

        let pitchDegrees = face.pitch.map { $0.doubleValue * 180.0 / .pi }
        let yawDegrees = face.yaw.map { $0.doubleValue * 180.0 / .pi }

        let now = Date()
        let eyesClosed = averageEyeOpen >= 0 && averageEyeOpen < eyeOpenThreshold
        let headDown = (pitchDegrees ?? -.greatestFiniteMagnitude) > headDownThresholdDegrees

        if eyesClosed {
            eyesClosedStartTime = eyesClosedStartTime ?? now
        } else {
            eyesClosedStartTime = nil
        }

        if headDown {
            headDownStartTime = headDownStartTime ?? now
        } else {
            headDownStartTime = nil
        }

        let eyesDrowsy = eyesClosedStartTime.map { now.timeIntervalSince($0) >= drowsyEyesDuration } ?? false
        let headDrowsy = headDownStartTime.map { now.timeIntervalSince($0) >= drowsyHeadDuration } ?? false

        let status: String
        if eyesDrowsy || headDrowsy {
            status = "Status: DROWSY! Wake up!"
            if now.timeIntervalSince(lastAlertTime) > alertCooldown {
                triggerAlert()
                lastAlertTime = now
            }
        } else if eyesClosed || headDown {
            status = "Status: Warning: signs of fatigue"
        } else {
            status = "Status: Focused"
        }

        let eyesText = String(
            format: "Eyes: left=%.2f right=%.2f avg=%.2f",
            leftEyeOpen,
            rightEyeOpen,
            averageEyeOpen
        )

        let headText: String
        if let pitchDegrees, let yawDegrees {
            headText = String(format: "Head: pitch=%.1f yaw=%.1f", pitchDegrees, yawDegrees)
        } else {
            headText = "Head: pitch=- yaw=-"
        }

        updateUI(status: status, eyes: eyesText, head: headText)
    }

    private func eyeOpenness(for landmark: VNFaceLandmarkRegion2D?, in boundingBox: CGRect) -> CGFloat {
        guard let landmark, landmark.pointCount > 1 else { return -1 }

        let points = landmark.normalizedPoints.map { point -> CGPoint in
            CGPoint(
                x: boundingBox.origin.x + CGFloat(point.x) * boundingBox.width,
                y: boundingBox.origin.y + CGFloat(point.y) * boundingBox.height
            )
        }

        guard
            let minX = points.map(\.x).min(),
            let maxX = points.map(\.x).max(),
            let minY = points.map(\.y).min(),
            let maxY = points.map(\.y).max()
        else {
            return -1
        }

        let width = max(maxX - minX, 0.0001)
        let height = max(maxY - minY, 0.0)
        return height / width
    }

    private func averageEye(_ left: CGFloat, _ right: CGFloat) -> CGFloat {
        if left >= 0, right >= 0 {
            return (left + right) / 2.0
        }
        if left >= 0 {
            return left
        }
        if right >= 0 {
            return right
        }
        return -1
    }

    private func triggerAlert() {
        DispatchQueue.main.async {
            let generator = UINotificationFeedbackGenerator()
            generator.notificationOccurred(.warning)
            AudioServicesPlaySystemSound(1114)
            AudioServicesPlayAlertSound(SystemSoundID(kSystemSoundID_Vibrate))
        }
    }

    private func updateUI(status: String, eyes: String, head: String) {
        DispatchQueue.main.async {
            self.statusText = status
            self.eyesText = eyes
            self.headText = head
        }
    }
}

extension CameraSessionManager: AVCaptureVideoDataOutputSampleBufferDelegate {
    func captureOutput(
        _ output: AVCaptureOutput,
        didOutput sampleBuffer: CMSampleBuffer,
        from connection: AVCaptureConnection
    ) {
        analyze(buffer: sampleBuffer)
    }
}
