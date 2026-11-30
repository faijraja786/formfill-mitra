# Form Fill Mitra — Android Autofill MVP

This is the first native Android project scaffold for Form Fill Mitra.

## Included in this starter
- Native Android app shell
- On-device profile editor
- Encrypted local profile storage with AndroidX Security Crypto
- Android Autofill Service registration
- Initial matching for name, email, phone, address, city, state and PIN/postal code
- User-controlled choice to enable the service in Android Settings

## Limitations
- This is a starter scaffold, not a release-ready app.
- Autofill is offered only when Android and the target browser/app expose compatible fields.
- Heuristic matching can misidentify fields; the user must review each value.
- CAPTCHA, OTP, payment, e-signature and final submission are not automated.
- Website account data is not imported yet; this profile is entered manually.
- Build, device testing, portal-specific testing, privacy-policy review and Play Store compliance checks remain.

## Build
Open the android-app folder in Android Studio, sync Gradle, then run the app on an Android device (API 26+).

## Initial test
1. Enter test-only profile data and save.
2. Enable Form Fill Mitra Autofill.
3. Select Form Fill Mitra in Android Autofill settings.
4. Open a test form in a browser that supports Android Autofill.
5. Tap a compatible field and check the offered dataset.
6. Verify values manually; do not submit a real application during initial testing.
