# RideNSync for Android

The Android app opens the hosted RideNSync site using Google's Android Browser Helper. Sign-in, ride booking, and foreground location sharing use the existing HTTPS web flows. The browser handles sign-in and location permissions. Version 1.1.0 retains the initial package ID and signing key for upgrades, and declares both the legacy Render origin and `https://ridensync.in` as trusted origins. Keep the Render subdomain enabled during the [custom domain transition](../docs/runbooks/custom-domain.md).

Driver navigation uses the live hosted itinerary and opens Google Maps using supported Maps URLs. If switching apps suspends the browser's geolocation watcher, the app marks stale location data and requests a new fix on return. This TWA does not contain a native foreground GPS service or promise continuous background location updates while another app is in use.

## Build a signed APK

Install JDK 17 or newer and the Android SDK with SDK Platform 36 and Build Tools 36.0.0. Point `ANDROID_HOME` to the SDK. Set `SAFAR_ANDROID_KEYSTORE` to the path of the release keystore and `SAFAR_ANDROID_KEY_PASSWORD` to its password in your build environment. The signing configuration expects a PKCS12 keystore with the alias `safarsathi` and the same password for the keystore and key. Keep both the keystore and password outside Git.

From this directory, run `./gradlew assembleRelease` on macOS or Linux or `./gradlew.bat assembleRelease` on Windows. The APK is written to `app/build/outputs/apk/release/app-release.apk`.

_For the existing Windows build, the signing material is under `%LOCALAPPDATA%\SafarSathi\android-signing`. Windows DPAPI protects the saved password for the Windows account that created it. Back up the keystore and its password separately before distributing the APK. Future direct-install updates use the same signing key and a higher Android version code._

## Verify an APK

1. Run `apksigner verify --print-certs app/build/outputs/apk/release/app-release.apk` using the Android SDK Build Tools. Check that its SHA-256 signing fingerprint matches the [hosted Digital Asset Links file](https://safar-sathi-iqtm.onrender.com/.well-known/assetlinks.json).
2. Install the APK on an Android device or emulator with Chrome, then launch **RideNSync**. Confirm it opens the live site full screen.
3. Test Google sign-in, finding a ride by date, and the location picker. Test publishing, booking, and tracking in a separate test environment with controlled journeys.

The [website guide](../docs/website-guide.md) describes the shared booking workflows. A Play Store release would need its own submission, installation test, and signing verification.
