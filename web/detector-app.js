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
const DETECTION_INTERVAL_MS = 120;

const LEFT_EYE_INDICES = [33, 133, 159, 145];
const RIGHT_EYE_INDICES = [362, 263, 386, 374];
const NOSE_TIP_INDEX = 1;
const FOREHEAD_INDEX = 10;
const CHIN_INDEX = 152;

let mediaStream = null;
let animationFrameId = null;
let faceLandmarker = null;
let faceLandmarkerPromise = null;
let audioContext = null;
let lastDetectionTime = 0;
let eyesClosedStartTime = -1;
let headDownStartTime = -1;
let lastAlertTime = 0;
let visionModule = null;

initialize();

startButton.addEventListener("click", startCameraFlow);
stopButton.addEventListener("click", stopCameraFlow);
window.addEventListener("beforeunload", stopTracks);

function initialize() {
    startButton.disabled = false;
    startButton.textContent = "Start Camera";
    stopButton.disabled = true;

    if (!window.isSecureContext) {
        supportNote.textContent = "Camera access requires HTTPS or localhost. Open this page from a secure URL on iPhone.";
    } else {
        supportNote.textContent = "Version 7: the page now loads the detector lazily and reports model-loading errors clearly.";
    }

    updateStatus(
        "Version 7 Ready",
        "Tap Start Camera",
        "-",
        "-",
        "Version 7 is active. The camera starts first, then the detector loads. If that load fails, the page will show a direct error."
    );
}

async function startCameraFlow() {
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

    if (!navigator.mediaDevices?.getUserMedia) {
        updateStatus(
            "Unsupported browser",
            "Camera API unavailable",
            "-",
            "-",
            "This browser does not support getUserMedia."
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

        stopButton.disabled = false;
        startButton.textContent = "Camera On";
        resizeOverlay();

        updateStatus(
            "Camera running",
            "Live preview active",
            "loading detector",
            "starting analysis",
            "Camera is live. Loading face detection in the background."
        );

        await ensureAudioContext();
        await ensureFaceLandmarker();

        resetTimers();
        lastDetectionTime = 0;
        startRenderLoop();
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

async function ensureFaceLandmarker() {
    if (faceLandmarker) {
        return faceLandmarker;
    }

    if (!faceLandmarkerPromise) {
        faceLandmarkerPromise = createFaceLandmarker();
    }

    try {
        faceLandmarker = await faceLandmarkerPromise;
        updateStatus(
            "Detector ready",
            "Looking for face",
            "-",
            "-",
            "Face tracking is active. Keep your face centered in the frame."
        );
        return faceLandmarker;
    } catch (error) {
        faceLandmarkerPromise = null;
        throw error;
    }
}

async function createFaceLandmarker() {
    updateStatus(
        "Loading detector...",
        "Preparing analysis",
        "-",
        "-",
        "Loading the detector library and model. If this fails, an error will appear here."
    );

    try {
        if (!visionModule) {
            visionModule = await import("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22/+esm");
        }
    } catch (error) {
        updateStatus(
            "Detector import failed",
            "Library load error",
            "-",
            "-",
            "Safari could not load the MediaPipe library from jsDelivr. This is a network/privacy restriction issue, not a camera issue."
        );
        throw error;
    }

    try {
        const { FaceLandmarker, FilesetResolver } = visionModule;
        const filesetResolver = await FilesetResolver.forVisionTasks(
            "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22/wasm"
        );

        return FaceLandmarker.createFromOptions(filesetResolver, {
            baseOptions: {
                modelAssetPath: "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
                delegate: "CPU"
            },
            runningMode: "VIDEO",
            numFaces: 1,
            outputFaceBlendshapes: true,
            minFaceDetectionConfidence: 0.5,
            minFacePresenceConfidence: 0.5,
            minTrackingConfidence: 0.5
        });
    } catch (error) {
        updateStatus(
            "Detector model failed",
            "Model load error",
            "-",
            "-",
            "The MediaPipe library loaded, but the face model or WASM files could not be initialized."
        );
        throw error;
    }
}

function startRenderLoop() {
    if (animationFrameId) {
        cancelAnimationFrame(animationFrameId);
    }

    const render = () => {
        resizeOverlay();
        clearOverlay();

        if (
            faceLandmarker &&
            video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
            performance.now() - lastDetectionTime >= DETECTION_INTERVAL_MS
        ) {
            lastDetectionTime = performance.now();

            try {
                const results = faceLandmarker.detectForVideo(video, lastDetectionTime);
                handleResults(results);
            } catch (error) {
                console.error(error);
                updateStatus(
                    "Detection error",
                    "Face analysis failed",
                    "-",
                    "-",
                    "The camera is running, but the browser hit an error during face analysis."
                );
            }
        } else if (!faceLandmarker) {
            drawGuide("Loading detector...");
        }

        animationFrameId = requestAnimationFrame(render);
    };

    render();
}

function handleResults(results) {
    const faceLandmarks = results.faceLandmarks?.[0];
    const blendshapeCategories = results.faceBlendshapes?.[0]?.categories ?? [];

    if (!faceLandmarks) {
        resetTimers();
        drawGuide("No face detected");
        updateStatus(
            "No face",
            "No face detected",
            "-",
            "-",
            "Move closer and keep your face centered with good lighting."
        );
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
        if (eyesClosedStartTime < 0) eyesClosedStartTime = now;
    } else {
        eyesClosedStartTime = -1;
    }

    if (headDown) {
        if (headDownStartTime < 0) headDownStartTime = now;
    } else {
        headDownStartTime = -1;
    }

    const eyesDrowsy = eyesClosedStartTime > 0 && (now - eyesClosedStartTime) >= DROWSY_EYES_DURATION_MS;
    const headDrowsy = headDownStartTime > 0 && (now - headDownStartTime) >= DROWSY_HEAD_DURATION_MS;

    let status = "Focused";
    let note = "Face tracked successfully.";

    if (eyesDrowsy || headDrowsy) {
        status = "DROWSY! Wake up!";
        note = "The app sees prolonged eye closure or a head-down posture.";
        if (now - lastAlertTime > ALERT_COOLDOWN_MS) {
            triggerAlert();
            lastAlertTime = now;
        }
    } else if (eyesClosed || headDown) {
        status = "Warning: signs of fatigue";
        note = "The app sees early fatigue signs, but not long enough to trigger a drowsy alert.";
    }

    updateStatus(
        status,
        status,
        formatEyes(leftEyeOpen, rightEyeOpen, averageEyeOpen),
        formatHead(headDownRatio),
        note
    );
}

function stopCameraFlow() {
    if (animationFrameId) {
        cancelAnimationFrame(animationFrameId);
        animationFrameId = null;
    }

    clearOverlay();
    stopTracks();
    resetTimers();

    startButton.disabled = false;
    startButton.textContent = "Start Camera";
    stopButton.disabled = true;

    updateStatus("Stopped", "Camera stopped", "-", "-", "You can start the camera again at any time.");
}

function stopTracks() {
    if (!mediaStream) return;
    mediaStream.getTracks().forEach((track) => track.stop());
    mediaStream = null;
}

function resetTimers() {
    eyesClosedStartTime = -1;
    headDownStartTime = -1;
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

function drawGuide(label) {
    overlayContext.save();
    overlayContext.strokeStyle = "rgba(94, 234, 212, 0.95)";
    overlayContext.lineWidth = 3;
    overlayContext.strokeRect(
        overlay.width * 0.2,
        overlay.height * 0.14,
        overlay.width * 0.6,
        overlay.height * 0.72
    );
    overlayContext.fillStyle = "rgba(94, 234, 212, 0.92)";
    overlayContext.font = "600 18px Avenir Next, sans-serif";
    overlayContext.fillText(label, 20, 32);
    overlayContext.restore();
}

function resizeOverlay() {
    const width = video.videoWidth || video.clientWidth;
    const height = video.videoHeight || video.clientHeight;
    if (!width || !height) return;
    if (overlay.width !== width || overlay.height !== height) {
        overlay.width = width;
        overlay.height = height;
    }
}

function clearOverlay() {
    overlayContext.clearRect(0, 0, overlay.width, overlay.height);
}

function getBlendshapeScore(categories, name) {
    const category = categories.find((item) => item.categoryName === name);
    return category ? category.score : -1;
}

function averageEye(left, right) {
    if (left >= 0 && right >= 0) return (left + right) / 2;
    if (left >= 0) return left;
    if (right >= 0) return right;
    return -1;
}

function computeHeadDownRatio(landmarks) {
    const nose = landmarks[NOSE_TIP_INDEX];
    const forehead = landmarks[FOREHEAD_INDEX];
    const chin = landmarks[CHIN_INDEX];

    const leftEyeCenter = averagePoint(LEFT_EYE_INDICES.map((index) => landmarks[index]));
    const rightEyeCenter = averagePoint(RIGHT_EYE_INDICES.map((index) => landmarks[index]));
    const eyeMidpoint = averagePoint([leftEyeCenter, rightEyeCenter]);

    if (!nose || !forehead || !chin || !eyeMidpoint) return -1;
    const faceHeight = Math.max(chin.y - forehead.y, 0.0001);
    return (nose.y - eyeMidpoint.y) / faceHeight;
}

function averagePoint(points) {
    const validPoints = points.filter(Boolean);
    if (!validPoints.length) return null;
    const sum = validPoints.reduce(
        (accumulator, point) => ({ x: accumulator.x + point.x, y: accumulator.y + point.y }),
        { x: 0, y: 0 }
    );
    return { x: sum.x / validPoints.length, y: sum.y / validPoints.length };
}

async function ensureAudioContext() {
    if (!audioContext) audioContext = new AudioContext();
    if (audioContext.state === "suspended") await audioContext.resume();
}

function triggerAlert() {
    playAlertTone();
    if ("vibrate" in navigator) navigator.vibrate([220, 140, 220]);
    document.body.animate(
        [{ filter: "brightness(1)" }, { filter: "brightness(1.22)" }, { filter: "brightness(1)" }],
        { duration: 420, iterations: 1 }
    );
}

function playAlertTone() {
    if (!audioContext) return;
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

function describeCameraError(error) {
    if (error?.name === "NotAllowedError") {
        return "Camera permission was denied. Check Safari site permissions and iPhone Settings > Safari > Camera.";
    }
    if (error?.name === "NotReadableError") return "The camera is already being used by another app or browser tab.";
    if (error?.name === "NotFoundError") return "No compatible camera was found on this device.";
    if (error?.name === "AbortError") return "Camera startup was interrupted. Try again.";
    if (error?.name === "OverconstrainedError") return "The requested camera settings are not supported by this device.";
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

    if (/drowsy/i.test(status) || /error/i.test(status) || /blocked/i.test(status) || /failed/i.test(status)) {
        statusChip.style.background = "rgba(190, 24, 93, 0.82)";
    } else if (/warning/i.test(status)) {
        statusChip.style.background = "rgba(180, 83, 9, 0.82)";
    } else if (/running/i.test(status) || /ready/i.test(status) || /focused/i.test(status)) {
        statusChip.style.background = "rgba(6, 95, 70, 0.88)";
    } else {
        statusChip.style.background = "rgba(0, 0, 0, 0.58)";
    }
}
