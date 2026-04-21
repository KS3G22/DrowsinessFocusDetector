# DrowsinessFocusDetectoriOS

This folder contains a separate iPhone port of the Android app so the original Android project stays untouched.

Open `ios/DrowsinessFocusDetectoriOS/DrowsinessFocusDetectoriOS.xcodeproj` in Xcode, choose an iPhone simulator or a real iPhone, and run the app.

Notes:

- The app uses `AVFoundation` for the live camera feed.
- The app uses Apple Vision for face landmarks plus pitch/yaw values.
- Eye openness is estimated from landmark geometry, so the threshold may need tuning on a real device.
- A real iPhone is the best test target because simulator camera behavior is limited.
