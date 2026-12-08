const fs = require("node:fs");
const assert = require("node:assert/strict");

const read = path => fs.readFileSync(path, "utf8");
const server = read("server.js");
const admin = read("form-management.html");
const review = read("final-review.html");
const android = read("android-app/app/src/main/java/com/formfillmitra/android/PortalFillActivity.kt");

// Keep the seeded catalogue and admin template on the same current ServicePlus IDs.
for (const source of [server, admin]) {
  assert.match(source, /serviceId=4640013/, "RO/Block income service ID must remain configured");
  assert.match(source, /serviceId=8900006/, "SDO income service ID must use the current official service list");
  assert.match(source, /serviceId=8950005/, "DM income service ID must remain configured");
}
assert.match(review, /level\.includes\("sub"\) \? "8900006"/, "Final Review must resolve the SDO route consistently");
assert.match(review, /service-details page opens first/i, "Applicants must be told to open Apply from the ServicePlus details page");

// Never show an Autofill action on a ServicePlus description page with no applicant fields.
assert.match(android, /private fun isServiceDescriptionPage/, "Android must identify ServicePlus service-description pages");
assert.match(android, /fillButton\.isEnabled = pageReady && !serviceDetailsOnly/, "Android Fill must wait for the actual application page");
assert.match(android, /Tap Apply \/ Apply Online/, "Android must explain how to reach the application form");

// A failed mobile handoff must not strand Final Review or permanently lock Continue.
assert.match(review, /function launchAndroidHandoff\(token, fallbackUrl\)/);
assert.match(review, /window\.location\.assign\(fallbackUrl\)/);
assert.match(review, /localStorage\.setItem\("finalReviewCompleted", "false"\)/);

// Manual-only forms may publish without pretending Autofill was tested.
assert.match(server, /status === "published" && clean\(body\.portalSupport\) !== "manual_only"/);
assert.match(server, /updates\.status === "published" && clean\(\{ \.\.\.existingFormData, \.\.\.updates \}\.portalSupport\) !== "manual_only"/);
console.log("PASS: ServicePlus routes, Android page readiness, retry fallback, and manual-only publishing");
