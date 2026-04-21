# Web Camera Version

This folder contains a browser version of the drowsiness detector intended for Safari on iPhone.

## Files

- `index.html` - the page layout
- `styles.css` - styling
- `app.js` - camera access, face tracking, and alert logic

## Important for iPhone Safari

The camera API only works on secure pages. That means:

- `https://...` works
- `http://localhost:...` works on the same machine
- plain `http://<your-mac-ip>:...` usually will not work for iPhone camera access

## Suggested way to test on iPhone

1. Put the `web/` folder on any HTTPS static host.
2. Open the hosted URL in Safari on your iPhone.
3. Tap `Start Camera`.
4. Allow camera access.

## Notes

- The app uses MediaPipe Face Landmarker from a CDN.
- Eye closure uses MediaPipe blendshape scores.
- Head-down detection uses a face-geometry proxy in screen space, so you may want to tune the threshold in `app.js` after testing on your phone.
