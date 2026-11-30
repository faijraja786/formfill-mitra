# Form Fill Mitra — Android companion app

The Android app is the mobile companion to the existing Form Fill Mitra website. It reuses the website's current Personal, Professional and Admin workflows rather than rebuilding those features as a separate product.

## Mobile flow

1. Open the Form Fill Mitra workspace from the Android app. The existing responsive website opens in a Chrome Custom Tab, so its sign-in, document upload, OCR, form catalogue, application review and account workflows remain the source of truth.
2. Complete the existing upload and review flow on the website.
3. On Final Review, tap **Open in Form Fill Mitra App & Autofill**. The signed-in website asks the backend for a short-lived, single-use handoff token. Only that token is passed through the formfillmitra://handoff app link.
4. The Android app exchanges the token in an HTTPS POST body (not a URL) with the backend. The backend returns the reviewed application once and atomically deletes the token record. The app stores the temporary handoff in encrypted local preferences and opens the HTTPS official portal.
5. On a supported browser field, choose **Form Fill Mitra** once. Android supplies one dataset containing all matching values it can identify on that page.

## Included

- Native Android companion screen with links to the existing website workspace.
- Chrome Custom Tabs launch, retaining the user's existing browser sign-in session where supported.
- Android Autofill Service registration and settings shortcut.
- Encrypted local storage for the temporary reviewed application handoff.
- Matching for applicant answers and admin-defined field keys/labels, including name, father/mother/guardian, email, phone, date of birth, gender, category, address, village, post office, police station, block, subdivision, district, city, state and PIN/postal code.
- First/last-name handling when the official portal exposes separate fields.
- Temporary handoff expiry after 3 hours and a clear-data control.

## Important limitations

- Android Autofill depends on the browser and official portal exposing compatible Autofill fields. A portal can use custom controls that Android does not expose; such fields need portal-specific integration or manual completion.
- The Autofill suggestion is user-selected. The service fills all matching fields in the selected dataset; it cannot guarantee every field on every portal.
- CAPTCHA, OTP, e-signature, payment and final submission remain manual and on the official portal.
- The app does not claim that a government application has been submitted or approved.
- The handoff token is single-use and expires after 3 minutes. The app's encrypted local copy expires after 3 hours. The handoff payload is limited to 20 KB; if larger, use the website's mobile copy assistant.
- The app link contains only a random token, not applicant details. The token should still be treated as private and should not be shared.
- Website documents remain governed by the existing website storage and privacy flows. Only the temporary reviewed form payload is stored by the Android app.
- This build still requires device/browser testing across target official portals, privacy review and Play Store compliance checks before public release.

## Build

Open android-app in Android Studio, sync Gradle, and run on Android API 26 or later. GitHub Actions also runs gradle assembleDebug and uploads a debug APK artifact for each Android project change.

## Test safely

Use a test application and non-sensitive data first. Verify the app opens the existing website, the Final Review handoff opens the official portal, Form Fill Mitra appears in Android Autofill, and the selected dataset fills the matching fields. Review every value manually; do not submit a real application during initial testing.
