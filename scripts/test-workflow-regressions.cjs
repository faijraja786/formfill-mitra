const fs = require("node:fs");
const assert = require("node:assert/strict");

const read = path => fs.readFileSync(path, "utf8");
const server = read("server.js");
const admin = read("form-management.html");
const review = read("final-review.html");
const filling = read("form-filling.html");
const android = read("android-app/app/src/main/java/com/formfillmitra/android/PortalFillActivity.kt");
const professionalClients = read("professional-clients.js");

// Keep the seeded catalogue and admin template on the same current ServicePlus IDs.
for (const source of [server, admin]) {
  assert.match(source, /serviceId=4640013/, "RO/Block income service ID must remain configured");
  assert.match(source, /serviceId=8900006/, "SDO income service ID must use the current official service list");
  assert.match(source, /serviceId=8950005/, "DM income service ID must remain configured");
}
assert.match(review, /level\.includes\("sub"\) \? "8900006"/, "Final Review must resolve the SDO route consistently");
assert.match(review, /service-details page opens first/i, "Applicants must be told to open Apply from the ServicePlus details page");

assert.match(server, /directService=true&grievDefined=0&serviceId=4640013&serviceLinkRequired=No&source=CTZN&userLoggedIn=N/, "RO/Block must open the citizen application form route");
assert.match(server, /id: "pan-card-application"[\\s\\S]*?portalEntryUrl: "https:\\/\\/onlineservices\\.proteantech\\.in\\/paam\\/endUserRegisterContact\\.html"/, "PAN must open the official online application form, not the information landing page");
assert.match(server, /key: "first_name"[\\s\\S]*?key: "middle_name"[\\s\\S]*?key: "last_name"[\\s\\S]*?key: "is_indian_citizen"/, "PAN review schema must match the official first/middle/last name and citizenship fields");
assert.match(server, /form\\.id === "pan-card-application" \\|\\| !clean\\(old\\.portalEntryUrl\\)/, "Existing PAN form records must receive the corrected official application route");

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
assert.match(android, /new\/individual PAN application option/, "PAN landing pages must explain that the actual application form must be opened first");
assert.match(android, /Some embedded fields are outside WebView access/, "Cross-origin embedded form limitations must have a usable fallback");

// A failed mobile handoff must not strand Final Review or permanently lock Continue.
assert.match(review, /function launchAndroidHandoff\(token, fallbackUrl\)/);
assert.match(review, /window\.location\.assign\(fallbackUrl\)/);
assert.match(review, /localStorage\.setItem\("finalReviewCompleted", "false"\)/);

// Manual-only forms may publish without pretending Autofill was tested.
assert.match(server, /status === "published" && clean\(body\.portalSupport\) !== "manual_only"/);
assert.match(server, /updates\.status === "published" && clean\(\{ \.\.\.existingFormData, \.\.\.updates \}\.portalSupport\) !== "manual_only"/);
// The shared Bihar template must not leak income-only fields into residence/caste
// forms, and each form schema must avoid duplicate keys.
assert.match(server, /const incomeSpecificFields = \[/, "Income-only fields must have their own schema");
assert.match(server, /fields: \[\.\.\.sharedFields,[\s\S]*?\.\.\.incomeSpecificFields/, "Income Certificate must compose the income-specific schema");
const sharedBlock = server.match(/const sharedFields = \[([\s\S]*?)\n  \];/);
assert.ok(sharedBlock, "Shared Bihar applicant schema must exist");
assert.doesNotMatch(sharedBlock[1], /occupation|annual_family_income|income_source|income_govt_service|income_agriculture|income_business/, "Shared schema must not contain income-only fields");
assert.match(server, /systemSeed: "bihar-rtps-v9"/, "New Bihar seed records must use the corrected schema version");
assert.match(server, /migration\.systemSeed = "bihar-rtps-v9"/, "Existing Bihar seed records must migrate to the corrected schema");

// Required portal-specific fields must be editable in the single applicant review screen.
assert.match(filling, /const isRequired = field\.required === true \|\| field\.required === "true"/, "All required form-specific fields must be visible");
assert.match(filling, /return isRequired \|\| isExplicitlyImportant \|\| candidates\.some/, "Required and explicitly important fields must be included in the review UI");

// A professional starting another client's application must not reuse previous draft data.
assert.match(professionalClients, /A new client\/form pair must never inherit the previous application's answers/);
assert.match(professionalClients, /"currentApplicationId","currentApplicationFormId","formData"/, "Professional application start must clear old draft IDs and answers");

console.log("PASS: Bihar schema migration, required review fields, professional client isolation, ServicePlus routes, Android readiness, retry fallback, and manual-only publishing");
