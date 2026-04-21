package com.example.drowsinessfocusdetector;

import android.Manifest;
import android.content.pm.PackageManager;
import android.media.AudioManager;
import android.media.ToneGenerator;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.widget.TextView;

import androidx.activity.EdgeToEdge;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.ImageAnalysis;
import androidx.camera.core.ImageProxy;
import androidx.camera.core.Preview;
import androidx.camera.core.CameraInfoUnavailableException;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.camera.view.PreviewView;
import androidx.core.content.ContextCompat;

import com.google.common.util.concurrent.ListenableFuture;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.face.Face;
import com.google.mlkit.vision.face.FaceDetection;
import com.google.mlkit.vision.face.FaceDetector;
import com.google.mlkit.vision.face.FaceDetectorOptions;

import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

public class MainActivity extends AppCompatActivity {

    private PreviewView previewView;
    private TextView tvStatus;
    private TextView tvEyes;
    private TextView tvHead;

    private ExecutorService cameraExecutor;
    private FaceDetector faceDetector;
    private ProcessCameraProvider cameraProvider;
    private final AtomicBoolean isProcessingFrame = new AtomicBoolean(false);

    private long eyesClosedStartTime = -1L;
    private long headDownStartTime = -1L;
    private long lastAlertTime = 0L;

    private static final float EYE_OPEN_THRESHOLD = 0.35f;
    private static final float HEAD_DOWN_THRESHOLD_X = 18f;
    private static final long DROWSY_EYES_DURATION_MS = 1500;
    private static final long DROWSY_HEAD_DURATION_MS = 1500;
    private static final long ALERT_COOLDOWN_MS = 3000;

    private final ActivityResultLauncher<String> cameraPermissionLauncher =
            registerForActivityResult(
                    new ActivityResultContracts.RequestPermission(),
                    isGranted -> {
                        if (isGranted) {
                            startCamera();
                        } else {
                            updateStatus(
                                    "Status: Camera permission denied",
                                    "Eyes: -",
                                    "Head: -"
                            );
                        }
                    });

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        setContentView(R.layout.activity_main);

        previewView = findViewById(R.id.previewView);
        tvStatus = findViewById(R.id.tvStatus);
        tvEyes = findViewById(R.id.tvEyes);
        tvHead = findViewById(R.id.tvHead);

        cameraExecutor = Executors.newSingleThreadExecutor();

        FaceDetectorOptions options =
                new FaceDetectorOptions.Builder()
                        .setPerformanceMode(FaceDetectorOptions.PERFORMANCE_MODE_ACCURATE)
                        .setLandmarkMode(FaceDetectorOptions.LANDMARK_MODE_ALL)
                        .setClassificationMode(FaceDetectorOptions.CLASSIFICATION_MODE_ALL)
                        .enableTracking()
                        .build();

        faceDetector = FaceDetection.getClient(options);

        if (hasCameraPermission()) {
            startCamera();
        } else {
            cameraPermissionLauncher.launch(Manifest.permission.CAMERA);
        }
    }

    private boolean hasCameraPermission() {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
                == PackageManager.PERMISSION_GRANTED;
    }

    private void startCamera() {
        updateStatus("Status: Starting camera...", "Eyes: -", "Head: -");

        ListenableFuture<ProcessCameraProvider> cameraProviderFuture =
                ProcessCameraProvider.getInstance(this);

        cameraProviderFuture.addListener(() -> {
            try {
                cameraProvider = cameraProviderFuture.get();
                bindCameraUseCases();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                updateStatus("Status: Camera start failed: " + e.getMessage(), "Eyes: -", "Head: -");
            } catch (ExecutionException e) {
                updateStatus("Status: Camera start failed: " + e.getMessage(), "Eyes: -", "Head: -");
            }
        }, ContextCompat.getMainExecutor(this));
    }

    private void bindCameraUseCases() {
        if (cameraProvider == null) {
            return;
        }

        Preview preview = new Preview.Builder().build();
        preview.setSurfaceProvider(previewView.getSurfaceProvider());

        ImageAnalysis imageAnalysis =
                new ImageAnalysis.Builder()
                        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                        .build();

        imageAnalysis.setAnalyzer(cameraExecutor, this::analyzeImage);

        CameraSelector cameraSelector = getPreferredCameraSelector();

        try {
            cameraProvider.unbindAll();
            cameraProvider.bindToLifecycle(
                    this,
                    cameraSelector,
                    preview,
                    imageAnalysis
            );
            updateStatus("Status: Camera running", "Eyes: -", "Head: -");
        } catch (IllegalStateException | IllegalArgumentException e) {
            updateStatus("Status: Unable to bind camera: " + e.getMessage(), "Eyes: -", "Head: -");
        }
    }

    private CameraSelector getPreferredCameraSelector() {
        CameraSelector frontCamera =
                new CameraSelector.Builder()
                        .requireLensFacing(CameraSelector.LENS_FACING_FRONT)
                        .build();

        if (cameraProvider == null) {
            return frontCamera;
        }

        try {
            if (cameraProvider.hasCamera(frontCamera)) {
                return frontCamera;
            }
        } catch (CameraInfoUnavailableException e) {
            updateStatus("Status: Front camera check failed, using default camera", "Eyes: -", "Head: -");
        }

        return CameraSelector.DEFAULT_BACK_CAMERA;
    }

    private void analyzeImage(@NonNull ImageProxy imageProxy) {
        if (isProcessingFrame.getAndSet(true)) {
            imageProxy.close();
            return;
        }

        if (imageProxy.getImage() == null) {
            isProcessingFrame.set(false);
            imageProxy.close();
            return;
        }

        InputImage image =
                InputImage.fromMediaImage(
                        imageProxy.getImage(),
                        imageProxy.getImageInfo().getRotationDegrees()
                );

        faceDetector.process(image)
                .addOnSuccessListener(this::handleFaces)
                .addOnFailureListener(e -> updateStatus(
                        "Status: Detection error: " + e.getMessage(),
                        "Eyes: -",
                        "Head: -"
                ))
                .addOnCompleteListener(task -> {
                    isProcessingFrame.set(false);
                    imageProxy.close();
                });
    }

    private void handleFaces(List<Face> faces) {
        if (faces == null || faces.isEmpty()) {
            resetTimers();
            updateStatus("Status: No face detected", "Eyes: -", "Head: -");
            return;
        }

        Face face = faces.get(0);

        Float leftEye = face.getLeftEyeOpenProbability();
        Float rightEye = face.getRightEyeOpenProbability();

        float avgEye = averageEye(leftEye, rightEye);
        float headX = face.getHeadEulerAngleX();
        float headY = face.getHeadEulerAngleY();

        long now = SystemClock.elapsedRealtime();

        boolean eyesClosed = avgEye >= 0 && avgEye < EYE_OPEN_THRESHOLD;
        boolean headDown = headX > HEAD_DOWN_THRESHOLD_X;

        if (eyesClosed) {
            if (eyesClosedStartTime < 0) {
                eyesClosedStartTime = now;
            }
        } else {
            eyesClosedStartTime = -1L;
        }

        if (headDown) {
            if (headDownStartTime < 0) {
                headDownStartTime = now;
            }
        } else {
            headDownStartTime = -1L;
        }

        boolean eyesDrowsy = eyesClosedStartTime > 0
                && (now - eyesClosedStartTime) >= DROWSY_EYES_DURATION_MS;

        boolean headDrowsy = headDownStartTime > 0
                && (now - headDownStartTime) >= DROWSY_HEAD_DURATION_MS;

        String status;
        if (eyesDrowsy || headDrowsy) {
            status = "DROWSY! Wake up!";
            if (now - lastAlertTime > ALERT_COOLDOWN_MS) {
                triggerAlert();
                lastAlertTime = now;
            }
        } else if (eyesClosed || headDown) {
            status = "Warning: signs of fatigue";
        } else {
            status = "Focused";
        }

        String eyesText = String.format(
                Locale.US,
                "Eyes: left=%.2f right=%.2f avg=%.2f",
                leftEye != null ? leftEye : -1f,
                rightEye != null ? rightEye : -1f,
                avgEye
        );

        String headText = String.format(
                Locale.US,
                "Head: pitch(X)=%.1f yaw(Y)=%.1f",
                headX,
                headY
        );

        updateStatus("Status: " + status, eyesText, headText);
    }

    private void updateStatus(String status, String eyes, String head) {
        runOnUiThread(() -> {
            tvStatus.setText(status);
            tvEyes.setText(eyes);
            tvHead.setText(head);
        });
    }

    private float averageEye(Float left, Float right) {
        if (left != null && right != null) {
            return (left + right) / 2f;
        }
        if (left != null) {
            return left;
        }
        if (right != null) {
            return right;
        }
        return -1f;
    }

    private void triggerAlert() {
        ToneGenerator toneGenerator = new ToneGenerator(AudioManager.STREAM_ALARM, 100);
        toneGenerator.startTone(ToneGenerator.TONE_CDMA_ALERT_CALL_GUARD, 800);

        Vibrator vibrator = (Vibrator) getSystemService(VIBRATOR_SERVICE);
        if (vibrator != null) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator.vibrate(
                        VibrationEffect.createOneShot(700, VibrationEffect.DEFAULT_AMPLITUDE)
                );
            } else {
                vibrator.vibrate(700);
            }
        }
    }

    private void resetTimers() {
        eyesClosedStartTime = -1L;
        headDownStartTime = -1L;
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (cameraProvider != null) {
            cameraProvider.unbindAll();
        }
        if (cameraExecutor != null) {
            cameraExecutor.shutdown();
        }
        if (faceDetector != null) {
            faceDetector.close();
        }
    }
}
