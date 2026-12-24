const fs = require("node:fs");
const assert = require("node:assert/strict");

const read = path => fs.readFileSync(path, "utf8");
const server = read("server.js");
const admin = read("form-management.html");
const review = read("final-review.html");
const catalog = read("form-catalog.html");
const details = read("form-details.html");
const filling = read("form-filling.html");
const ocr = read("ocr-processing.html");
const android = read("android-app/app/src/main/java/com/formfillmitra/android/PortalFillActivity.kt");
const androidService = read("android-app/app/src/main/java/com/formfillmitra/android/FormFillAutofillService.kt");
const mainActivity = read("android-app/app/src/main/java/com/formfillmitra/android/MainActivity.kt");
const extension = read("browser-extension/portal-autofill.js");
const background = read("browser-extension/background.js");
const popup = read("browser-extension/popup.js");
const manifest = JSON.parse(read("browser-extension/manifest.json"));
const professionalClients = read("professional-clients.js");
const shell = read("app-shell.js");
const resetPassword = read("reset-password.html");
assert.match(shell, /\.ffm-menu-bars i\{[^}]*background:#fff\}/, "Hamburger bars must contrast against the black menu button");

// Professional client association must survive both draft creation and draft updates.
assert.match(filling, /clientId: role === "professional" \? \(localStorage\.getItem\("currentClientId"\) \|\| ""\) : ""/, "Professional draft create/update must carry the selected client ID");
assert.match(review, /clientId: localStorage\.getItem\("loginType"\) === "professional" \? \(localStorage\.getItem\("currentClientId"\) \|\| ""\) : ""/, "Final Review must preserve the selected Professional client ID");
assert.match(server, /const applicantEdit = body\.answers !== undefined \|\| body\.applicant !== undefined \|\| body\.clientId !== undefined/, "Client association changes must follow draft-owner edit rules");
assert.match(server, /updates\.clientId = clientId \|\| null/, "Backend must persist the selected client ID when updating a draft");
assert.match(resetPassword, /verifyPasswordResetCode/ , "Password reset page must verify Firebase action codes");
assert.match(resetPassword, /confirmPasswordReset/ , "Password reset page must update the password through Firebase Auth");
assert.equal(resetPassword.includes("api/reset-password.php"), false, "Password reset must not call a missing PHP endpoint");

// Keep the seeded catalogue and admin template on the same current ServicePlus IDs.
assert.match(admin, /\$\("portalEntryUrl"\)\.value="https:\/\/serviceonline\.bihar\.gov\.in\/renderApplicationForm\.do\?serviceId=4640013/, "Admin Income template must prefill the exact official RO application URL");
for (const key of ["service_type","applicant_name_hindi","father_name_hindi","mother_name_hindi","residence_type","income_govt_service","income_agriculture","income_business","income_other_sources"]) {
  assert.match(admin, new RegExp('key:"' + key + '"'), "Admin Income template must include " + key);
}
assert.match(admin, /Self-attested Photograph of Applicant",required:true/, "Admin Income template must mark the applicant photograph as required");

for (const source of [server, admin]) {
  assert.match(source, /serviceId=4640013/, "RO/Block income service ID must remain configured");
  assert.match(source, /serviceId=8900006/, "SDO income service ID must use the current official service list");
  assert.match(source, /serviceId=8950005/, "DM income service ID must remain configured");
}
assert.match(review, /level\.includes\("sub"\) \? "8900006"/, "Final Review must resolve the SDO route consistently");
assert.match(review, /directService=true&grievDefined=0&serviceId=4640013&serviceLinkRequired=No&source=CTZN&userLoggedIn=N/, "Final Review must use the verified direct RO/Block citizen application route");
assert.match(review, /serviceId === "4640013"/, "Final Review must resolve RO/Block Income Certificate to service 4640013");
assert.doesNotMatch(review, /serviceId=4630012/, "Final Review must not route Income Certificate users to Residence Certificate");

assert.match(review, /service-details page opens first/i, "Applicants must be told to open Apply from the ServicePlus details page");

assert.match(server, /serviceId=4640013&directService=true&grievDefined=0&serviceLinkRequired=No&userLoggedIn=N&source=CTZN/, "RO/Block must use the confirmed Anchal income service route without session-bound tokens");
assert.match(server, /portalEntryUrl: "https:\/\/serviceonline\.bihar\.gov\.in\/renderApplicationForm\.do\?serviceId=4640013&directService=true/, "Income Certificate verification must target the actual RO/Block application route, not the ServicePlus homepage");
assert.match(server, /systemSeed: "bihar-rtps-v14"/, "The route correction must migrate existing seeded Income Certificate records");
assert.ok(["pan_application_type","applicant_category"].every(key => server.includes('key: "' + key + '"')), "PAN preparation must capture the official application type and individual applicant category");
assert.match(server, /key: "pan_application_type"[^\n]*options: \["Form 93 — Individual \(Citizen of India\)"\]/, "PAN preparation must use the current Form 93 route, not the retired generic New option");
assert.match(server, /form\.id === "pan-card-application"[\s\S]*?panFields/, "Existing PAN records must receive the new application-choice fields during migration");
assert.match(android, /pan_application_type:\["pan_application_type","application_type","pan_type"\]/, "Android must map the PAN application-type selector");
assert.match(android, /applicant_category:\["applicant_category","applicant_type","pan_applicant_category"\]/, "Android must map the individual applicant-category selector");
assert.match(android, /is_indian_citizen:\["is_indian_citizen","citizen_of_india","whether_citizen_of_india","indian_citizen"\]/, "Android must map the official citizenship selector");
assert.match(android, /hasPanNumberClue/, "Android must keep PAN-number fields excluded from Autofill");
assert.match(android, /candidate === normalizedKey/, "Android field matching must be exact to avoid filling relatives' names into applicant fields");
assert.match(android, /relativeNameTokens = \["father","mother","guardian","husband","spouse","parent"/, "Android WebView must detect relative-name labels");
assert.match(android, /hasRelativeNameClue && candidates\.some\(candidate => applicantNameKeys\.has\(candidate\)\)/, "Android WebView must block generic applicant-name attributes on relative-name fields");
const relativeGuard = android.match(/const relativeNameTokens = \[[\s\S]*?if \(hasRelativeNameClue && candidates\.some\(candidate => applicantNameKeys\.has\(candidate\)\)\) return undefined;/);
assert.ok(relativeGuard, "Android WebView relative-name guard must be extractable for behavior tests");
const relativeGuardBody = relativeGuard[0].replace(
  /if \(hasRelativeNameClue && candidates\.some\(candidate => applicantNameKeys\.has\(candidate\)\)\) return undefined;/,
  "return hasRelativeNameClue && candidates.some(candidate => applicantNameKeys.has(candidate));"
);
const relativeGuardBlocks = new Function("clues", "candidates", relativeGuardBody);
assert.equal(relativeGuardBlocks("father_s_first_name", ["first_name"]), true, "generic first_name must be blocked for a father's first-name field");
assert.equal(relativeGuardBlocks("mother_s_given_name", ["given_name"]), true, "generic given_name must be blocked for a mother's name field");
assert.equal(relativeGuardBlocks("applicant_first_name", ["first_name"]), false, "applicant first-name field must remain eligible");
assert.equal(relativeGuardBlocks("father_name", ["father_name"]), false, "the correct father_name field must remain eligible");
assert.match(extension, /candidate === normalizedKey/, "Desktop field matching must be exact to avoid filling relatives' names into applicant fields");
assert.match(background, /pending\.portalSupport === "manual_only"/, "Desktop background must never auto-inject for manual-only forms");
assert.match(background, /pending\.autofillVerifiedForDevice !== true && pending\.allowUnverifiedAttempt !== true/, "Desktop background must require device verification or explicit test consent");
assert.match(background, /canonical\(parsed\.href\) !== canonical\(target\.href\)/, "Desktop background must inject only on the exact verified route, not any same-origin page");
assert.match(popup, /canonical\(current\.href\) !== canonical\(intended\.href\)/, "Desktop popup must reject same-origin route changes");
assert.match(extension, /current\.toString\(\) !== intended\.toString\(\)/, "Desktop filler must independently reject unverified route redirects");
assert.match(android, /return allowedDomains\.any \{ host == it \}/, "Android WebView must trust only exact administrator-approved hosts");
assert.match(androidService, /allowed\.any \{ domain == it \}/, "Android Autofill service must trust only exact administrator-approved hosts");
assert.match(mainActivity, /allowed\.isNotBlank\(\) && host == allowed/, "Android handoff must trust only exact administrator-approved hosts");
assert.ok(!mainActivity.includes('host.endsWith(".$allowed")'), "Android handoff must not accept unapproved subdomains");
assert.match(android, /private fun isVerifiedRoute\(raw: String\)/, "Android must compare every page against the exact verified route");
assert.match(android, /isVerifiedRoute\(webView\.url\.orEmpty\(\)\)/, "Android fill action must re-check the exact current route");
assert.match(extension, /payload\.portalSupport === "manual_only"/, "Desktop filler must independently block manual-only forms");
assert.match(extension, /payload\.autofillVerifiedForDevice !== true && payload\.allowUnverifiedAttempt !== true/, "Desktop filler must independently require verification or explicit test consent");
assert.match(background, /parsed\.protocol !== "https:"/, "Desktop background must refuse insecure HTTP pages");
assert.match(popup, /!\/\^https:\/\.test\(tab\.url/, "Desktop popup must only run on HTTPS portals");
assert.match(extension, /window\.location\.protocol !== "https:"/, "Desktop filler must independently refuse HTTP pages");
assert.ok(manifest.optional_host_permissions.includes("https://*/*"), "Desktop extension must request HTTPS host permissions only");
assert.ok(!manifest.optional_host_permissions.includes("http://*/*"), "Desktop extension must never request insecure HTTP host permissions");
assert.match(androidService, /hasPanNumberClue/, "Android system Autofill must also exclude PAN-number fields");
for (const [label, source] of [["Android WebView", android], ["Desktop extension", extension], ["Android system Autofill", androidService]]) {
  for (const token of ["payment", "upi_id", "signature", "cardholder"]) {
    assert.ok(source.includes(token), label + " must keep " + token + " fields manual");
  }
}
assert.match(android, /optionValues\.includes\(item\)/, "Android WebView radio and checkbox choices must use exact option matches");
assert.doesNotMatch(android, /optionClues\.includes\(item\)/, "Android WebView must not use substring matching for radio choices");
assert.doesNotMatch(android, /norm\(o\.text\)\.includes\(wanted\)/, "Android WebView select choices must not use substring matching");
assert.match(android, /const negative = \[false, "false", "no", "0"/, "Android WebView must recognize explicit false checkbox values");
assert.match(android, /booleanChoice \? affirmative/, "Android WebView must not check a checkbox for a false value");
const normalizeOption = value => String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
const exactOptionValues = values => values.map(normalizeOption).filter(Boolean);
assert.equal(exactOptionValues(["F", "Female"]).includes(normalizeOption("Male")), false, "Female must never match Male by substring");
assert.equal(exactOptionValues(["M", "Male"]).includes(normalizeOption("Male")), true, "Male must match its exact label");
const checkboxShouldCheck = value => {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : value;
  const yes = [true, "true", "yes", "1", "हाँ", "हां"].includes(normalized);
  const no = [false, "false", "no", "0", "नहीं", "नही"].includes(normalized);
  return (yes || no) ? yes : false;
};
assert.equal(checkboxShouldCheck(false), false, "false must not check a checkbox");
assert.equal(checkboxShouldCheck(true), true, "true may check a checkbox");
assert.match(androidService, /hasRelativeNameClue/, "Android system Autofill must distinguish applicant names from relatives' names");
assert.match(androidService, /if \(hasRelativeNameClue && isApplicantNameGroup\) continue/, "Android system Autofill must not copy applicant first/last names into relatives' fields");
assert.ok(server.includes('portalEntryUrl: "https://tinpan.proteantech.in/services/pan/pan-index"'), "PAN must open the official current Form 93 services page, not the legacy registration form");
assert.match(server, /portalSupport: "manual_only"[\s\S]*?The exact Form 93 application URL/, "PAN must stay manual-only until the actual Form 93 route is verified");
assert.match(server, /function isPanInfoLandingPage\(form, rawUrl\)/, "PAN information landing page must be identified separately from the application form");
assert.match(server, /if \(isPanInfoLandingPage\(form, targetUrl\)\) return false/, "PAN information landing page must never be treated as device-verified");
assert.match(review, /panUrl\.pathname === "\/services\/pan\/pan-index"\) return false/, "Final Review must not display a landing-page scan as verified PAN Autofill");
assert.match(server, /approvedRedirectDomains: \["tinpan\.proteantech\.in", "onlineservices\.proteantech\.in"\]/, "PAN must allow only the official Protean landing and application hosts");
assert.match(server, /Proof of Date of Birth \(Aadhaar alone is not accepted as DOB proof/, "PAN checklist must explain the current Form 93 DOB proof requirement");
assert.match(server, /key: "parent_name_to_print"/, "PAN preparation must include the Form 93 parent-name selection");
assert.match(server, /key: "source_of_income"/, "PAN preparation must include the Form 93 source-of-income step");
assert.match(server, /key: "ao_code"/, "PAN preparation must include the Form 93 AO code step");
assert.ok(["first_name", "middle_name", "last_name", "is_indian_citizen"].every(key => server.includes('key: "' + key + '"')), "PAN review schema must match the official first/middle/last name and citizenship fields");
assert.match(server, /refreshSystemPanRoute[\s\S]*?migration\.portalEntryUrl = form\.portalEntryUrl/, "Existing PAN seed records must migrate to the official Form 93 services page");
assert.match(server, /if \(refreshSystemPanRoute\)[\s\S]*?migration\.portalVerification = null/, "All old PAN seed verification must be cleared because Form 93 replaced the previous process");
assert.match(server, /migration\.portalSupport = form\.portalSupport \|\| "needs_testing"/, "PAN seed migration must preserve manual-only until the current Form 93 route is tested");
assert.match(server, /refreshSystemIncomeRoute[\s\S]*?migration\.portalEntryUrl = form\.portalEntryUrl/, "Existing untouched Bihar Income Certificate seed records must migrate to the correct income service route");
assert.match(server, /migration\.portalVerification = null/, "Changing an official route must invalidate old device test evidence");

// Income Certificate's required issuing-level selector must be rendered on the
// single review/edit screen, even when an older server record lacks the field.
assert.match(filling, /selectedForm\.id === "bihar-income-certificate"/, "Income Certificate compatibility fallback must be active");
assert.match(filling, /key: "issuing_level"[\s\S]*?type: "select"[\s\S]*?RO \/ Block \/ Anchal Level[\s\S]*?Sub-Division Level[\s\S]*?District Level/, "Income Certificate must offer RO/Block, SDO and DM levels");
assert.match(filling, /essentialGroups = \["issuing_level"/, "Issuing level must be included in the visible review fields");
assert.match(filling, /fields\.unshift\(levelField\)/, "Issuing-level selector must appear first");

// Never show an Autofill action on a ServicePlus description page with no applicant fields.
assert.match(android, /private fun isServiceDescriptionPage/, "Android must identify ServicePlus service-description pages");
assert.match(android, /fillButton\.isEnabled = pageReady && !isServiceDescriptionPage\(webView\.url\.orEmpty\(\)\)/, "Android Fill must stay disabled on ServicePlus description pages");
assert.match(android, /Tap Apply \/ Apply Online/, "Android must explain how to reach the application form");
assert.match(android, /ACTION_REQUEST_SET_AUTOFILL_SERVICE/, "Android must offer a system Autofill service setup action");
assert.ok(android.includes('setPackage("com.android.chrome")'), "Android must provide an explicit Chrome handoff for embedded portal fields");
assert.match(android, /official Form 93 application for an Indian citizen/, "PAN landing pages must direct users to current Form 93");
assert.match(mainActivity, /connectTimeout = 45000/, "Android handoff must tolerate Render cold-start latency");
assert.match(mainActivity, /readTimeout = 45000/, "Android handoff must tolerate Render cold-start latency");
assert.match(android, /Some embedded fields are outside WebView access/, "Cross-origin embedded form limitations must have a usable fallback");


// Aadhaar-referenced name labels are ordinary name fields, not Aadhaar-number
// credentials. Keep Aadhaar numbers, OTPs and other security fields blocked.
for (const source of [androidService, android, extension]) {
  assert.match(source, /hasNameClue/, "Autofill must recognize name labels that mention Aadhaar");
  assert.match(source, /hasAadhaarNumberClue/, "Autofill must continue blocking Aadhaar-number identifiers");
  assert.match(source, /aadhaarOnlyClue/, "Aadhaar-only labels must remain protected without blocking name fields");
}
const shouldBlockSensitiveClue = value => {
  const clues = String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const hasNameClue = /(^|_)(name|first_name|middle_name|last_name|full_name)(_|$)/.test(clues);
  const hasAadhaarNumberClue = /(^|_)(aadhaar|aadhar)_(number|no|id)(_|$)|(^|_)(uid|uidai)_(number|no|id)(_|$)/.test(clues);
  const aadhaarOnlyClue = /(^|_)(aadhaar|aadhar)(_|$)/.test(clues) && !hasNameClue;
  const hasPanNumberClue = /(^|_)(pan)_(number|no|id)(_|$)/.test(clues);
  return hasAadhaarNumberClue || aadhaarOnlyClue || hasPanNumberClue ||
    /(^|_)(captcha|otp|one_time_code|password|ekyc|e_kyc)(_|$)/.test(clues);
};
assert.equal(shouldBlockSensitiveClue("First Name as per Aadhaar"), false, "PAN first-name label must be eligible for Autofill");
assert.equal(shouldBlockSensitiveClue("Middle Name as per Aadhaar"), false, "PAN middle-name label must be eligible for Autofill");
assert.equal(shouldBlockSensitiveClue("Last Name / Surname as per Aadhaar"), false, "PAN surname label must be eligible for Autofill");
assert.equal(shouldBlockSensitiveClue("Aadhaar Number"), true, "Aadhaar number must never be autofilled");
assert.equal(shouldBlockSensitiveClue("PAN Number"), true, "PAN number must never be autofilled");
assert.equal(shouldBlockSensitiveClue("PAN No"), true, "PAN number aliases must remain protected");
assert.equal(shouldBlockSensitiveClue("OTP"), true, "OTP must never be autofilled");


// Android's portal CTA must use the single Confirm & Continue flow.
// The user must review details and consent before any verified Android handoff.
assert.match(review, /androidButton\.addEventListener\("click",\s*\(\)\s*=>\s*completeReview\(\)\)/, "Android CTA must use the common reviewed confirmation flow");
assert.match(review, /if\(!checkbox\.checked\)[\s\S]*?Please confirm that you have reviewed all information/, "Final Review must require applicant confirmation");
assert.match(review, /if \(device === "android" && !document\.getElementById\("androidHandoffConsent"\)\.checked\)/, "Every Android handoff must require explicit consent");
assert.match(review, /canAttemptAndroidTrial = selectedForm\.portalSupport !== "manual_only" && androidTrialConsent/, "Unverified Android trial must require explicit consent and must exclude manual-only forms");
assert.match(review, /reviewConfirmed: true,[\s\S]*?androidHandoffConsent: androidTrialConsent,[\s\S]*?allowUnverifiedAttempt: !androidVerified && !sandboxTest && canAttemptAndroidTrial/, "Android handoff payload must include review, consent and explicit trial state");
assert.match(review, /window\.location\.assign\(fallbackUrl\)/);
assert.match(review, /localStorage\.setItem\("finalReviewCompleted", "false"\)/);
assert.match(server, /payload\.reviewConfirmed !== true \|\| payload\.androidHandoffConsent !== true/, "Backend must reject handoffs without explicit review and consent");
assert.match(server, /payload\.allowUnverifiedAttempt === true && payload\.androidHandoffConsent === true/, "Backend unverified trial must require explicit user consent");
assert.match(server, /approvedRedirectDomains: \["serviceonline\.bihar\.gov\.in"\]/, "Bihar ServicePlus host must be explicitly approved");

// Unverified forms may run only a manually triggered trial after explicit consent; manual-only forms remain blocked.
assert.ok(server.includes("function isAutofillVerifiedForDevice(form, device)"));
const adminPanel = read("admin-panel.html");
assert.ok(adminPanel.includes("async function scanPortalForAutofill()"), "Admin must be able to scan the exact official application URL");
assert.match(adminPanel, /\/api\/admin\/forms\/scan-url/, "Admin portal scan must use the secured backend scanner");
assert.ok(adminPanel.includes("portalVerification:testDevice?{device:testDevice,testedFields,testNotes:portalSupportNote}:undefined"), "Admin must submit device-specific test evidence");
assert.ok(adminPanel.includes("scannedPortalData||((editingIndex>=0)"), "A verified status must require a stored portal scan");
assert.match(adminPanel, /Not tested — manual continuation only/, "Untested forms must be clearly labelled for manual continuation");

assert.match(server, /function portalScanMatchesUrl\(scan, targetUrl\)/, "Existing and canonical scan hashes must be checked against the configured URL");
assert.match(server, /!portalScanMatchesUrl\(scan, targetUrl\)/, "Device verification must reject a scan for a different URL");
assert.match(server, /!portalScanMatchesUrl\(nextData\.portalScan, targetUrl\)/, "Publishing must require a scan for the configured URL");
assert.doesNotMatch(server, /Number\(scan\.fieldCount\) > 0|Number\(nextData\.portalScan\.fieldCount\) > 0/, "Static HTML field counts must not block a form after a successful real device Autofill test");
assert.match(server, /verification\.testedFields\) < 1/);
assert.match(server, /form\.status === "published" && \([\s\S]*?isAutofillVerifiedForDevice\(form, device\)[\s\S]*?isAutofillSandboxForm\(form\)/);
assert.match(server, /function isAutofillSandboxForm\(form\)/, "Only the fixed test fixture or an explicitly consented trial may bypass exact-route verification");
assert.match(server, /isAutofillVerifiedForDevice\(form, device\)/, "Exact-route verification must still require device-specific verification");
assert.match(server, /function normalizePortalVerificationUrl\(value\)/, "Portal verification hashes must use canonical HTTPS URLs");
assert.match(server, /function isVerifiedPortalUrlForDevice\(form, device, requestedUrl\)/, "Backend must bind device verification to the requested application route");
assert.match(server, /const verifiedAndroidRoute = isVerifiedPortalUrlForDevice\(form, "android", payload\.portalEntryUrl\)/, "Android handoff creation must check exact-route verification");
assert.match(server, /const verifiedAndroidRoute = isVerifiedPortalUrlForDevice\(exchangeForm, "android", payload\.portalEntryUrl\)/, "Android token exchange must recheck the exact route");
assert.match(review, /function isSelectedPortalVerified\(form, device, portalUrl\)/, "Final Review must verify the selected route before showing Autofill as available");
assert.match(review, /isSelectedPortalVerified\(selectedForm, "android", portal\)/, "Android handoff must use the selected route verification");
assert.match(review, /isSelectedPortalVerified\(selectedForm, "desktop", portal\)/, "Desktop handoff must use the selected route verification");
const normalizePortalTestUrl = input => {
  const url = new URL(input);
  url.hash = "";
  url.searchParams.sort();
  return url.toString();
};
assert.equal(
  normalizePortalTestUrl("https://serviceonline.bihar.gov.in/renderApplicationForm.do?serviceId=4640013&directService=true&source=CTZN#top"),
  normalizePortalTestUrl("https://serviceonline.bihar.gov.in/renderApplicationForm.do?source=CTZN&directService=true&serviceId=4640013"),
  "Equivalent query ordering must resolve to the same tested application route"
);
assert.notEqual(
  normalizePortalTestUrl("https://serviceonline.bihar.gov.in/renderApplicationForm.do?serviceId=4640013"),
  normalizePortalTestUrl("https://serviceonline.bihar.gov.in/getServiceDesc.html?serviceId=4640013"),
  "A service description page must not inherit verification from the application route"
);
assert.notEqual(
  normalizePortalTestUrl("https://example.gov.in/form?choice=first&choice=second"),
  normalizePortalTestUrl("https://example.gov.in/form?choice=second&choice=first"),
  "Repeated query parameter order must remain significant"
);
assert.match(server, /const verifiedAndroidRoute = isVerifiedPortalUrlForDevice\(exchangeForm, "android", payload\.portalEntryUrl\)/, "One-time token exchange must recheck the exact Android route");
assert.match(server, /const consentedUnverifiedAndroidTrial = payload\.allowUnverifiedAttempt === true && payload\.androidHandoffConsent === true/, "One-time token exchange must revalidate explicit unverified-trial consent");
assert.match(server, /!verifiedAndroidRoute && !consentedUnverifiedAndroidTrial && !isAutofillSandboxForm\(exchangeForm\)/, "One-time token exchange must reject unverified routes without explicit consent");
assert.match(catalog, /No published forms are currently available/);
assert.match(catalog, /forms=\(data\.forms\|\|\[\]\)\.filter\(f=>f\.status==="published"\)/, "All published forms, including manual-only forms, must be listed");
assert.match(catalog, /Start guided application/, "Manual-only forms must have a guided preparation path");
assert.match(details, /apiRequest\("\/api\/forms\?device=" \+ device\)/, "Document upload must revalidate support for the current device");
assert.match(details, /autofill-unverified/, "Stale unsupported form selections must return to the filtered catalogue");
assert.match(review, /supportedForms = await apiRequest\("\/api\/forms\?device=" \+ device\)/);
assert.match(review, /const desktopTrialConsent = document\.getElementById\("desktopTrialConsent"\)\?\.checked === true/, "Unverified desktop Autofill requires explicit consent");
assert.match(review, /support !== "manual_only" && desktopTrialConsent/, "Manual-only portals must remain blocked from Autofill");
assert.match(review, /allowUnverifiedAttempt: !desktopVerified && canAttemptUnverified/, "Unverified test consent must travel with the extension handoff");

// Manual-only forms may publish in admin records and appear with manual continuation status.

assert.match(server, /status === "published" && clean\(body\.portalSupport\) !== "manual_only"/);
assert.match(server, /updates\.status === "published" && clean\(\{ \.\.\.existingFormData, \.\.\.updates \}\.portalSupport\) !== "manual_only"/);
// The shared Bihar template must not leak income-only fields into residence/caste
// forms, and each form schema must avoid duplicate keys.
assert.match(server, /const incomeSpecificFields = \[/, "Income-only fields must have their own schema");
assert.match(server, /fields: \[\.\.\.sharedFields,[\s\S]*?\.\.\.incomeSpecificFields/, "Income Certificate must compose the income-specific schema");
const sharedBlock = server.match(/const sharedFields = \[([\s\S]*?)\n  \];/);
assert.ok(sharedBlock, "Shared Bihar applicant schema must exist");
assert.doesNotMatch(sharedBlock[1], /occupation|annual_family_income|income_source|income_govt_service|income_agriculture|income_business/, "Shared schema must not contain income-only fields");
assert.match(server, /systemSeed: "bihar-rtps-v14"/, "New Bihar seed records must use the corrected schema version");
assert.match(server, /migration\.systemSeed = "bihar-rtps-v14"/, "Existing Bihar seed records must migrate to the corrected schema");
assert.match(server, /key: "service_type"[^\n]*options: \["General", "Tatkal"\]/, "Income Certificate must include the official General/Tatkal service choice");
assert.match(server, /key: "residence_type"[^\n]*options: \["Permanent", "Temporary"\]/, "Income Certificate must include the official residence type choice");
assert.match(server, /key: "applicant_name_hindi"/, "Income Certificate preparation must include the Hindi applicant-name field");
assert.match(server, /key: "photograph"[^\n]*required: true/, "Income Certificate checklist must include the required self-attested applicant photograph");
assert.match(server, /form\.id === "bihar-income-certificate"[\s\S]*?old\.updatedBy === "system"[\s\S]*?migration\.portalEntryUrl = form\.portalEntryUrl/, "Untouched existing Bihar Income Certificate seed records must receive the corrected official service route");
assert.match(server, /portalEntryUrl: "https:\/\/serviceonline\.bihar\.gov\.in\/renderApplicationForm\.do\?serviceId=4640013/, "Income Certificate RO route must use official service ID 4640013");
assert.doesNotMatch(server, /serviceId=4630012/, "Residence Certificate service ID must never be used for the Income Certificate seed");


// Required portal-specific fields must be editable in the single applicant review screen.
assert.match(filling, /const isRequired = field\.required === true \|\| field\.required === "true"/, "All required form-specific fields must be visible");
assert.match(filling, /return isRequired \|\| isExplicitlyImportant \|\| candidates\.some/, "Required and explicitly important fields must be included in the review UI");

// A professional starting another client's application must not reuse previous draft data.
assert.match(professionalClients, /A new client\/form pair must never inherit the previous application's answers/);
assert.match(professionalClients, /"currentApplicationId","currentApplicationFormId","formData"/, "Professional application start must clear old draft IDs and answers");

// Availability labels must reflect the current device, including unsupported iOS/tablet browsers.
assert.match(review, /function getAutofillDevice\(\)/, "Final Review must identify Android, desktop, and unsupported touch devices");
assert.match(review, /device === "desktop" && \["verified_extension","verified_both"\]\.includes\(support\)/, "Desktop verification must not be shown as available on unsupported touch devices");
assert.match(review, /Autofill उपलब्ध नहीं है/, "Manual-only websites must clearly say Autofill is unavailable");
assert.match(catalog, /f\.autofillVerifiedForDevice/, "Catalogue availability must use the server's device-specific verification result");
assert.match(catalog, /इस डिवाइस पर Autofill उपलब्ध नहीं है/, "Catalogue must explicitly show when Autofill is unavailable on this device");

// Admin category selection should discover currently listed forms without requiring a search phrase.
assert.match(admin, /\$\("aiFormCategory"\)\.addEventListener\("change",\(\)=>\{if\(\$\("aiFormCategory"\)\.value\)discoverAiForms\(\)/, "Selecting a category must automatically discover forms");
assert.doesNotMatch(admin, /if\(!query\)return aiStatus\(/, "Category-only discovery must work without a typed query");
assert.match(admin, /visible for guided preparation/, "Manual-only services must remain available for guided preparation and be labelled accurately");

// AI document extraction must return per-field confidence estimates and display them before applicant review.
assert.match(server, /fieldConfidence/, "Document AI must return per-field confidence metadata");
assert.match(server, /normalizeConfidenceLevel/, "Confidence values must be restricted to known levels");
assert.match(server, /Confidence is an AI estimate, not a guarantee/, "The API must disclose that confidence is not a guarantee");
assert.match(ocr, /fieldConfidence: payload\.fieldConfidence/, "The OCR page must receive per-field confidence metadata");
assert.match(ocr, /Extracted applicant fields · AI confidence estimate/, "Applicants must see extracted values with their AI confidence estimate");
assert.match(ocr, /Verify against the original document/, "Every AI-extracted value must be explicitly reviewed against its source");

// Radio choices use exact value/label matching; substring matching can turn Male into Female.
const radioBranch = extension.match(/if \(el\.type === "radio"\) \{([\s\S]*?)\n      \} else \{/);
assert.ok(radioBranch, "Radio-specific matching branch must exist");
assert.match(radioBranch[1], /optionValue === desiredNorm \|\| optionLabel === desiredNorm/,
  "Radio options must use exact value/label matches");
assert.doesNotMatch(radioBranch[1], /optionText\.includes\(desiredNorm\)/,
  "Radio options must never use substring matching");
const radioOptionMatches = (value, label, desired) => {
  const normalize = input => String(input ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const wanted = normalize(desired), optionValue = normalize(value), optionLabel = normalize(label);
  const yes = ["true", "yes", "1", "हाँ", "हां"], no = ["false", "no", "0", "नहीं", "नही"];
  return optionValue === wanted || optionLabel === wanted ||
    (yes.includes(wanted) && (yes.includes(optionValue) || yes.includes(optionLabel))) ||
    (no.includes(wanted) && (no.includes(optionValue) || no.includes(optionLabel)));
};
assert.equal(radioOptionMatches("M", "Male", "Male"), true, "Male radio must match its exact label");
assert.equal(radioOptionMatches("F", "Female", "Male"), false, "Female radio must not match Male by substring");
assert.equal(radioOptionMatches("Yes", "Yes", "true"), true, "Boolean true may match an explicit Yes radio");
assert.equal(radioOptionMatches("No", "No", "true"), false, "Boolean true must not match a No radio");

console.log("PASS: verified-only catalogue, device gates, Android handoff revalidation, Bihar schema migration, required review fields, professional client isolation, ServicePlus routes, and retry fallback");

const androidPortal = read("android-app/app/src/main/java/com/formfillmitra/android/PortalFillActivity.kt");
assert.match(androidPortal, /unverifiedTrialAllowed = payload\.optBoolean\("allowUnverifiedAttempt", false\)/, "Android must require the explicit trial flag");
assert.match(androidPortal, /Try filling supported fields \(unverified\)/, "Unverified route filling must be manually triggered");
assert.match(androidPortal, /isServiceDescriptionPage\(currentUrl\)/, "Service description pages must never be filled");
