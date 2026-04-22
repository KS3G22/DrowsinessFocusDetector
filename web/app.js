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

let mediaStream = null;
let animationFrameId = null;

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
        supportNote.textContent = "This simplified version tests Safari camera access before adding face detection back.";
    }

    updateStatus(
        "Camera test ready",
        "Tap Start Camera",
        "-",
        "-",
        "This version does not load a face model. It only checks whether Safari can open the camera."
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
        startOverlayLoop();

        updateStatus(
            "Camera running",
            "Live preview active",
            "camera=open",
            "source=front-preferred",
            "Safari camera access works. Once you confirm this, I can add face detection back."
        );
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

    clearOverlay();
    stopTracks();

    startButton.disabled = false;
    startButton.textContent = "Start Camera";
    stopButton.disabled = true;

    updateStatus(
        "Stopped",
        "Camera stopped",
        "-",
        "-",
        "You can start the camera again at any time."
    );
}

function stopTracks() {
    if (!mediaStream) {
        return;
    }

    mediaStream.getTracks().forEach((track) => track.stop());
    mediaStream = null;
}

function startOverlayLoop() {
    const draw = () => {
        resizeOverlay();
        clearOverlay();

        if (overlay.width > 0 && overlay.height > 0) {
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
            overlayContext.fillText("Camera Test Mode", 20, 32);
            overlayContext.restore();
        }

        animationFrameId = requestAnimationFrame(draw);
    };

    draw();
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

function clearOverlay() {
    overlayContext.clearRect(0, 0, overlay.width, overlay.height);
}

function describeCameraError(error) {
    if (error?.name === "NotAllowedError") {
        return "Camera permission was denied. Check Safari site permissions and iPhone Settings > Safari > Camera.";
    }
    if (error?.name === "NotReadableError") {
        return "The camera is already being used by another app or browser tab.";
    }
    if (error?.name === "NotFoundError") {
        return "No compatible camera was found on this device.";
    }
    if (error?.name === "AbortError") {
        return "Camera startup was interrupted. Try again.";
    }
    if (error?.name === "OverconstrainedError") {
        return "The requested camera settings are not supported by this device.";
    }
    return error?.message || "Unknown camera error.";
}

function updateStatus(chip, status, eyes, head, notes) {
    statusChip.textContent = chip;
    statusText.textContent = status;
    eyesText.textContent = eyes;
    headText.textContent = head;
    notesText.textContent = notes;

    if (/error/i.test(status) || /blocked/i.test(status)) {
        statusChip.style.background = "rgba(190, 24, 93, 0.82)";
    } else if (/running/i.test(status)) {
        statusChip.style.background = "rgba(6, 95, 70, 0.88)";
    } else {
        statusChip.style.background = "rgba(0, 0, 0, 0.58)";
    }
}
