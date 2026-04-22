import vision from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22/+esm";

const { FaceLandmarker, FilesetResolver } = vision;

const video = document.getElementById("video");
const overlay = document.getElementById("overlay");
const overlayContext = overlay.getContext("2d");
const startButton = document.getElementById("startButton");
const stopButton = document.getElementById("stopButton");
const statusChip = document.getElementById("statusChip");
const statusText = document.getElementById("statusText");
const eyesText = document.getElementById("eyesText");
const headText = document.getElementById("headText");
const notesText = document.getElementById("notesText");
const supportNote = document.getElementById("supportNote");

const EYE_OPEN_THRESHOLD = 0.35;
const HEAD_DOWN_THRESHOLD = 0.34;
const DROWSY_EYES_DURATION_MS = 1500;
const DROWSY_HEAD_DURATION_MS = 1500;
const ALERT_COOLDOWN_MS = 3000;

const LEFT_EYE_INDICES = [33, 133, 159, 145];
const RIGHT_EYE_INDICES = [362, 263, 386, 374];
const NOSE_TIP_INDEX = 1;
const FOREHEAD_INDEX = 10;
const CHIN_INDEX = 152;

let faceLandmarker = null;
let mediaStream = null;
let animationFrameId = null;
let lastVideoTime = -1;
let audioContext = null;
let modelReady = false;

let eyesClosedStartTime = -1;
let headDownStartTime = -1;
let lastAlertTime = 0;

startButton.addEventListener("click", startCameraFlow);
stopButton.addEventListener("click", stopCameraFlow);

window.addEventListener("beforeunload", stopTracks);

initialize();

async function initialize() {
    startButton.disabled = true;
    startButton.textContent = "Loading...";

    if (!window.isSecureContext) {
        supportNote.textContent = "Camera access requires HTTPS or localhost. Open this page from a secure URL on iPhone.";
    }

    try {
        updateStatus("Loading model...", "Waiting to start", "-", "-", "Preparing MediaPipe face tracking...");
        faceLandmarker = await createFaceLandmarker();
        modelReady = true;
        startButton.disabled = false;
        startButton.textContent = "Start Camera";
        updateStatus("Ready", "Tap Start Camera", "-", "-", "Model loaded. Safari may ask for permission when you start.");
    } catch (error) {
        console.error(error);
        modelReady = false;
        updateStatus(
            "Model failed",
            "Could not load face model",
            "-",
            "-",
            "Check your internet connection or reload the page. Safari may also block the GPU path on some devices."
        );
        startButton.disabled = true;
        startButton.textContent = "Model Failed";
    }
}

async function createFaceLandmarker() {
    const filesetResolver = await FilesetResolver.forVisionTasks(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22/wasm"
    );

    const sharedOptions = {
        runningMode: "VIDEO",
        numFaces: 1,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: false,
        minFaceDetectionConfidence: 0.5,
        minFacePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5
    };

    try {
        return await FaceLandmarker.createFromOptions(filesetResolver, {
            baseOptions: {
                modelAssetPath: "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
                delegate: "GPU"
            },
            ...sharedOptions
        });
    } catch (gpuError) {
        console.warn("GPU face landmarker failed, retrying with CPU.", gpuError);
        updateStatus(
            "Retrying model...",
            "Preparing fallback",
            "-",
            "-",
            "GPU initialization failed, so the app is retrying with a CPU model."
        );

        return FaceLandmarker.createFromOptions(filesetResolver, {
            baseOptions: {
                modelAssetPath: "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
                delegate: "CPU"
            },
            ...sharedOptions
        });
    }
}

async function startCameraFlow() {
    if (!modelReady || !faceLandmarker) {
        updateStatus(
            "Model not ready",
            "Please wait",
            "-",
            "-",
            "The face model is still loading. If this does not change, reload the page."
        );
        return;
    }

    if (!window.isSecureContext) {
        updateStatus(
            "HTTPS required",
            "Camera blocked by browser",
            "-",
            "-",
            "Safari only grants camera access on secure pages."
        );
        return;
    }

    startButton.disabled = true;
    startButton.textContent = "Starting...";

    try {
        mediaStream = await navigator.mediaDevices.getUserMedia({
            video: {
                facingMode: "user",
                width: { ideal: 1280 },
                height: { ideal: 720 }
            },
            audio: false
        });

        video.srcObject = mediaStream;
        await video.play();

        await ensureAudioContext();

        stopButton.disabled = false;
        resetTimers();
        lastVideoTime = -1;
        startButton.textContent = "Camera On";
        updateStatus("Camera running", "Looking for face...", "-", "-", "Front camera active.");
        resizeOverlay();
        loop();
    } catch (error) {
        console.error(error);
        startButton.disabled = false;
        startButton.textContent = "Start Camera";
        updateStatus(
            "Camera error",
            "Could not start camera",
            "-",
            "-",
            describeCameraError(error)
        );
    }
}

function stopCameraFlow() {
    if (animationFrameId) {
        cancelAnimationFrame(animationFrameId);
        animationFrameId = null;
    }

    stopTracks();
    resetTimers();
    clearOverlay();
    lastVideoTime = -1;

    startButton.disabled = false;
    startButton.textContent = "Start Camera";
    stopButton.disabled = true;
    updateStatus("Stopped", "Camera stopped", "-", "-", "You can start the camera again at any time.");
}

function stopTracks() {
    if (!mediaStream) {
        return;
    }

    mediaStream.getTracks().forEach((track) => track.stop());
    mediaStream = null;
}

function loop() {
    animationFrameId = requestAnimationFrame(loop);

    if (!faceLandmarker || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        return;
    }

    if (video.currentTime === lastVideoTime) {
        return;
    }

    lastVideoTime = video.currentTime;
    resizeOverlay();

    const now = performance.now();
    const results = faceLandmarker.detectForVideo(video, now);

    handleResults(results);
}

function handleResults(results) {
    clearOverlay();

    const faceLandmarks = results.faceLandmarks?.[0];
    const blendshapeCategories = results.faceBlendshapes?.[0]?.categories ?? [];

    if (!faceLandmarks) {
        resetTimers();
        updateStatus("No face", "No face detected", "-", "-", "Make sure your face is visible and well lit.");
        return;
    }

    drawLandmarks(faceLandmarks);

    const blinkLeft = getBlendshapeScore(blendshapeCategories, "eyeBlinkLeft");
    const blinkRight = getBlendshapeScore(blendshapeCategories, "eyeBlinkRight");
    const leftEyeOpen = blinkLeft >= 0 ? 1 - blinkLeft : -1;
    const rightEyeOpen = blinkRight >= 0 ? 1 - blinkRight : -1;
    const averageEyeOpen = averageEye(leftEyeOpen, rightEyeOpen);

    const headDownRatio = computeHeadDownRatio(faceLandmarks);
    const now = performance.now();

    const eyesClosed = averageEyeOpen >= 0 && averageEyeOpen < EYE_OPEN_THRESHOLD;
    const headDown = headDownRatio >= 0 && headDownRatio > HEAD_DOWN_THRESHOLD;

    if (eyesClosed) {
        if (eyesClosedStartTime < 0) {
            eyesClosedStartTime = now;
        }
    } else {
        eyesClosedStartTime = -1;
    }

    if (headDown) {
        if (headDownStartTime < 0) {
            headDownStartTime = now;
        }
    } else {
        headDownStartTime = -1;
    }

    const eyesDrowsy = eyesClosedStartTime > 0 && (now - eyesClosedStartTime) >= DROWSY_EYES_DURATION_MS;
    const headDrowsy = headDownStartTime > 0 && (now - headDownStartTime) >= DROWSY_HEAD_DURATION_MS;

    let status = "Focused";
    let note = "Face tracked successfully.";

    if (eyesDrowsy || headDrowsy) {
        status = "DROWSY! Wake up!";
        note = "Alert triggered. Lift your head and reopen your eyes.";
        if (now - lastAlertTime > ALERT_COOLDOWN_MS) {
            triggerAlert();
            lastAlertTime = now;
        }
    } else if (eyesClosed || headDown) {
        status = "Warning: signs of fatigue";
        note = "The detector is seeing early fatigue signs.";
    }

    updateStatus(
        status,
        status,
        formatEyes(leftEyeOpen, rightEyeOpen, averageEyeOpen),
        formatHead(headDownRatio),
        note
    );
}

function drawLandmarks(landmarks) {
    overlayContext.save();
    overlayContext.strokeStyle = "rgba(94, 234, 212, 0.95)";
    overlayContext.lineWidth = 1.5;
    overlayContext.fillStyle = "rgba(94, 234, 212, 0.85)";

    for (const landmark of landmarks) {
        const x = landmark.x * overlay.width;
        const y = landmark.y * overlay.height;
        overlayContext.beginPath();
        overlayContext.arc(x, y, 1.4, 0, Math.PI * 2);
        overlayContext.fill();
    }

    overlayContext.restore();
}

function clearOverlay() {
    overlayContext.clearRect(0, 0, overlay.width, overlay.height);
}

function resizeOverlay() {
    const width = video.videoWidth || video.clientWidth;
    const height = video.videoHeight || video.clientHeight;

    if (!width || !height) {
        return;
    }

    if (overlay.width !== width || overlay.height !== height) {
        overlay.width = width;
        overlay.height = height;
    }
}

function getBlendshapeScore(categories, name) {
    const category = categories.find((item) => item.categoryName === name);
    return category ? category.score : -1;
}

function averageEye(left, right) {
    if (left >= 0 && right >= 0) {
        return (left + right) / 2;
    }
    if (left >= 0) {
        return left;
    }
    if (right >= 0) {
        return right;
    }
    return -1;
}

function computeHeadDownRatio(landmarks) {
    const nose = landmarks[NOSE_TIP_INDEX];
    const forehead = landmarks[FOREHEAD_INDEX];
    const chin = landmarks[CHIN_INDEX];

    const leftEyeCenter = averagePoint(LEFT_EYE_INDICES.map((index) => landmarks[index]));
    const rightEyeCenter = averagePoint(RIGHT_EYE_INDICES.map((index) => landmarks[index]));
    const eyeMidpoint = averagePoint([leftEyeCenter, rightEyeCenter]);

    if (!nose || !forehead || !chin || !eyeMidpoint) {
        return -1;
    }

    const faceHeight = Math.max(chin.y - forehead.y, 0.0001);
    return (nose.y - eyeMidpoint.y) / faceHeight;
}

function averagePoint(points) {
    const validPoints = points.filter(Boolean);
    if (!validPoints.length) {
        return null;
    }

    const sum = validPoints.reduce(
        (accumulator, point) => ({
            x: accumulator.x + point.x,
            y: accumulator.y + point.y
        }),
        { x: 0, y: 0 }
    );

    return {
        x: sum.x / validPoints.length,
        y: sum.y / validPoints.length
    };
}

async function ensureAudioContext() {
    if (!audioContext) {
        audioContext = new AudioContext();
    }

    if (audioContext.state === "suspended") {
        await audioContext.resume();
    }
}

function triggerAlert() {
    playAlertTone();

    if ("vibrate" in navigator) {
        navigator.vibrate([220, 140, 220]);
    }

    document.body.animate(
        [
            { filter: "brightness(1)" },
            { filter: "brightness(1.22)" },
            { filter: "brightness(1)" }
        ],
        { duration: 420, iterations: 1 }
    );
}

function playAlertTone() {
    if (!audioContext) {
        return;
    }

    const oscillator = audioContext.createOscillator();
    const gain = audioContext.createGain();

    oscillator.type = "square";
    oscillator.frequency.value = 880;
    gain.gain.setValueAtTime(0.001, audioContext.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.08, audioContext.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, audioContext.currentTime + 0.45);

    oscillator.connect(gain);
    gain.connect(audioContext.destination);

    oscillator.start();
    oscillator.stop(audioContext.currentTime + 0.46);
}

function resetTimers() {
    eyesClosedStartTime = -1;
    headDownStartTime = -1;
}

function describeCameraError(error) {
    if (error?.name === "NotAllowedError") {
        return "Camera permission was denied.";
    }
    if (error?.name === "NotReadableError") {
        return "The camera is already being used by another app or browser tab.";
    }
    if (error?.name === "NotFoundError") {
        return "No compatible camera was found.";
    }
    if (error?.name === "AbortError") {
        return "Camera startup was interrupted. Try pressing Start Camera again.";
    }
    return error?.message || "Unknown camera error.";
}

function formatEyes(left, right, avg) {
    return `left=${formatNumber(left)} right=${formatNumber(right)} avg=${formatNumber(avg)}`;
}

function formatHead(ratio) {
    return `down-ratio=${formatNumber(ratio)} threshold=${HEAD_DOWN_THRESHOLD.toFixed(2)}`;
}

function formatNumber(value) {
    return Number.isFinite(value) ? value.toFixed(2) : "-";
}

function updateStatus(chip, status, eyes, head, notes) {
    statusChip.textContent = chip;
    statusText.textContent = status;
    eyesText.textContent = eyes;
    headText.textContent = head;
    notesText.textContent = notes;

    if (/drowsy/i.test(status)) {
        statusChip.style.background = "rgba(190, 24, 93, 0.82)";
    } else if (/warning/i.test(status)) {
        statusChip.style.background = "rgba(180, 83, 9, 0.82)";
    } else {
        statusChip.style.background = "rgba(0, 0, 0, 0.58)";
    }
}
