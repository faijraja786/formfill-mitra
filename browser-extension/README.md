# Form Fill Mitra Portal Autofill

This is a user-controlled Chromium extension for transferring a reviewed application from Form Fill Mitra and matching visible fields on a compatible official portal.

## Install for testing
1. Use desktop Chrome or another Chromium browser with Manifest V3 extension support. Chrome on Android generally cannot install this unpacked extension.
2. Open \`chrome://extensions\`, enable **Developer mode**, and choose **Load unpacked**.
3. Select this \`browser-extension\` folder.
4. Sign in to Form Fill Mitra in the same browser, complete the application and Final Review.
5. Final Review hands off the application locally and opens the selected official portal.
6. On the portal, click the extension and choose **Fill & Verify This Portal**. The browser asks permission for that portal origin; grant only if the page is the official site you intended.
7. On that approved origin, the extension can run on later page loads. A redirect to a different origin requires the user to open the extension and approve that site manually.

## How filling works
- Waits briefly for dynamically rendered visible form controls to settle (bounded wait).
- Matches labels, names, IDs, placeholders, Hindi/English aliases, and admin-defined field keys.
- Fills only matching fields. Existing non-empty values are preserved rather than silently overwritten.
- Uses a short fixed pause between field updates so dependent controls and page event handlers can settle. This is not intended to disguise automation or bypass anti-bot controls.
- Re-reads the page values and reports filled, verified, mismatched, required-unmatched, and validation-warning counts.
- The user can stop the filling process. No form is submitted.

## Data flow
- Final Review sends applicant details, answers, and admin-defined field descriptors to the extension bridge on the Form Fill Mitra origin.
- The extension stores the handoff in local \`chrome.storage.local\`; it expires after 3 hours.
- **Clear Saved Application** removes the stored handoff from extension storage.

## Safety and limitations
- Compatibility is portal-specific; this heuristic matcher is not a guarantee or a universal integration.
- Unusual labels, masked fields, iframes, custom widgets, and dependent dropdowns may need portal-specific mapping or manual completion.
- It never clicks final submit and does not automate CAPTCHA, OTP, e-signature, payment, or access controls.
- Review every field on the official portal before continuing.
- Applicant data is sensitive. Use a trusted private browser profile and clear extension data after use. Extension storage is not encrypted by the Form Fill Mitra account password.
- The extension is not published to the Chrome Web Store and is not part of the live website deployment.


## Unverified desktop portal test
- A portal that is not marked verified can only be attempted when the applicant explicitly checks the unverified-portal Autofill consent in Final Review.
- Portals marked `manual_only` are never attempted.
- The extension popup labels an unverified attempt as **UNVERIFIED TEST**. It requests permission for the currently open origin and shows a compatibility report; this does not certify the portal.
- If a portal redirects to another origin, the applicant must review the hostname and explicitly grant that origin in the extension popup.
