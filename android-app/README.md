# Form Fill Mitra — Android companion app

The Android app is the mobile companion to the existing Form Fill Mitra website. It reuses the website's Personal, Professional and Admin workflows.

## Mobile flow

1. Open the Form Fill Mitra workspace from the Android app. The existing responsive website opens in a Chrome Custom Tab.
2. Complete the upload and single review flow on the website.
3. On Final Review, tap **Open in Form Fill Mitra App & Autofill**. The website requests a short-lived, single-use handoff token.
4. The Android app exchanges the token over HTTPS, stores the reviewed payload in encrypted local preferences, and opens the administrator-approved HTTPS portal in the in-app browser.
5. If the opened page is only a service/landing page, choose the actual application option first (for PAN, select the official new/individual PAN application path; for ServicePlus, tap Apply / Apply Online). Wait for the editable application form to load.
6. Tap **Fill supported fields** for ordinary visible fields in the in-app browser. If fields are embedded in a cross-origin frame or WebView cannot see them, open the same page in Chrome, enable Form Fill Mitra under Android Autofill settings, focus a form field and select Form Fill Mitra from the Android Autofill suggestion.
7. Existing non-empty values are preserved. Review all filled values before continuing.

## Included

- Native Android companion screen and Chrome Custom Tabs launch for the website workspace.
- Administrator-approved HTTPS domain checks for the in-app portal browser.
- User-triggered paced field filling in the in-app browser.
- Dynamic form-control wait, Hindi/English alias matching, admin-defined field mapping and post-fill verification.
- Encrypted local storage for the temporary reviewed application handoff.
- Optional Android Autofill Service for the Chrome fallback.
- Temporary handoff expiry after 3 hours and a clear-data control.

## Important limitations

- In-app filling works only on approved HTTPS domains and standard visible form controls. Custom widgets, cross-origin iframes, unusual labels, dependent dropdowns and portal-specific scripts may need manual completion or portal-specific mapping.
- Some government portals show only a landing page before the actual application route, or place fields in cross-origin frames that Android WebView cannot inspect. The app now explains this case and provides a Chrome handoff plus a button to open Android Autofill settings. The Android Autofill service must be enabled by the user and the browser must expose the portal fields to Android.
- The field-filling pause is for page stability and dependent controls. It is not intended to disguise automation or bypass portal restrictions.
- CAPTCHA, OTP, passwords, e-signature, payment and final submission remain manual. The app never submits the application.
- The app does not claim that a government application has been submitted or approved.
- The handoff token is single-use and expires after 3 minutes. The encrypted local copy expires after 3 hours. The handoff payload is limited to 20 KB.
- The app link contains only a random token, not applicant details. The token should still be treated as private and should not be shared.
- Website documents remain governed by the existing website storage and privacy flows. Only the temporary reviewed form payload is stored by the Android app.
- Real-device and portal compatibility checks, privacy review and Play Store compliance checks are still required before public release.

## Build

Open \`android-app\` in Android Studio, sync Gradle, and run on Android API 26 or later. GitHub Actions also runs \`gradle assembleDebug\` and uploads a debug APK artifact for Android project changes.

## Test safely

Use a non-sensitive test application first. Verify the app opens the existing website, the Final Review handoff opens only the approved portal, the Fill supported fields action fills matching fields, and the verification report matches the page. Review every value manually; do not submit a real application during initial testing.
