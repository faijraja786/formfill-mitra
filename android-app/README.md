# Form Fill Mitra — Android companion app

The Android app is the mobile companion to the existing Form Fill Mitra website. It reuses the website's Personal, Professional and Admin workflows.

## Mobile flow

1. Open the Form Fill Mitra workspace from the Android app. The existing responsive website opens in a Chrome Custom Tab.
2. Complete the upload and single review flow on the website.
3. On Final Review, tap **Open in Form Fill Mitra App & Autofill**. The website requests a short-lived, single-use handoff token.
4. The Android app exchanges the token over HTTPS, stores the reviewed payload in encrypted local preferences, and opens the administrator-approved HTTPS portal in the in-app browser.
5. If the opened page is only a service/landing page, choose the actual application option first (for PAN, select the official new/individual PAN application path; for ServicePlus, tap Apply / Apply Online). Wait for the editable application form to load.
6. The in-app browser automatically checks and fills supported empty fields after the actual application form loads. The **Fill supported fields now** button is only a retry if the page finishes loading later. Chrome is not the automatic-fill path: Android's Chrome Autofill UI may only show a user-selected suggestion and cannot silently fill an external page.
7. Existing non-empty values are preserved. Review all filled values before continuing.

## Included

- Native Android companion screen and Chrome Custom Tabs launch for the website workspace.
- Administrator-approved HTTPS domain checks for the in-app portal browser.
- Automatic paced field filling in the in-app browser after the actual application form loads, with a manual retry button.
- Dynamic form-control wait, Hindi/English alias matching, admin-defined field mapping and post-fill verification.
- Encrypted local storage for the temporary reviewed application handoff.
- Optional Android Autofill Service for the Chrome fallback.
- Temporary handoff expiry after 3 hours and a clear-data control.

## Important limitations

- In-app filling works only on approved HTTPS domains and standard visible form controls. Custom widgets, cross-origin iframes, unusual labels, dependent dropdowns and portal-specific scripts may need manual completion or portal-specific mapping.
- Some government portals show only a landing page before the actual application route, or place fields in cross-origin frames that Android WebView cannot inspect. The app waits up to 12 seconds for dynamic fields. Protected or cross-origin fields still require manual completion; Chrome's Android Autofill suggestion is not silent automatic filling.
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

Use dummy data only. Verify the Final Review handoff opens the portal inside the app, wait for the actual editable form, and check that the automatic report shows visible, matched, filled and verified counts. If the portal displays fields inside a protected/cross-origin frame or reports zero matched fields, mark that portal unsupported until its specific integration is implemented. Never submit a real government application during testing.
