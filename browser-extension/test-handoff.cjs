const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const APP_ORIGIN = "https://form-fill-mitra.web.app";
const listeners = new Map();
const writes = [];
const posted = [];
const fakeWindow = {
  addEventListener(type, handler) {
    if (!listeners.has(type)) listeners.set(type, []);
    listeners.get(type).push(handler);
  },
  postMessage(message, targetOrigin) {
    posted.push({ message, targetOrigin });
  }
};
const context = {
  window: fakeWindow,
  chrome: {
    storage: {
      local: {
        async set(value) { writes.push(value); }
      }
    }
  }
};
vm.runInNewContext(fs.readFileSync("browser-extension/bridge.js", "utf8"), context);

const onMessage = (listeners.get("message") || [])[0];
assert.equal(typeof onMessage, "function", "bridge must register a message listener");

async function run() {
  const payload = {
    formName: "FFM integration test",
    officialLink: "https://test.example/apply",
    portalEntryUrl: "https://test.example/apply",
    applicant: { fullName: "Test Applicant" },
    answers: { district: "Test District" },
    fields: [{ key: "fullName", label: "Applicant name" }],
    portalSupport: "needs_testing",
    autofillVerifiedForDevice: false,
    allowUnverifiedAttempt: true
  };

  // Messages from an untrusted origin and a different window must be ignored.
  await onMessage({ source: fakeWindow, origin: "https://attacker.example",
    data: { type: "FFM_AUTOFILL_HANDOFF", version: 1, payload } });
  await onMessage({ source: {}, origin: APP_ORIGIN,
    data: { type: "FFM_AUTOFILL_HANDOFF", version: 1, payload } });
  assert.equal(writes.length, 0, "untrusted origin/source must not write application data");

  await onMessage({ source: fakeWindow, origin: APP_ORIGIN,
    data: { type: "FFM_AUTOFILL_HANDOFF", version: 1, payload } });
  assert.equal(writes.length, 1, "trusted Final Review handoff must write once");
  const saved = writes[0].ffmPendingAutofill;
  assert.equal(saved.formName, payload.formName);
  assert.equal(saved.officialLink, payload.officialLink);
  assert.equal(saved.portalEntryUrl, payload.portalEntryUrl);
  assert.equal(saved.portalSupport, "needs_testing");
  assert.equal(saved.autofillVerifiedForDevice, false);
  assert.equal(saved.allowUnverifiedAttempt, true);
  assert.equal(saved.applicant.fullName, "Test Applicant");
  assert.equal(saved.answers.district, "Test District");
  assert.deepEqual(JSON.parse(JSON.stringify(saved.fields)), payload.fields);
  assert.ok(Number.isFinite(saved.createdAt), "handoff must have a creation timestamp");
  assert.equal(posted.at(-1).message.type, "FFM_AUTOFILL_ACK");
  assert.equal(posted.at(-1).message.status, "stored");
  assert.equal(posted.at(-1).targetOrigin, APP_ORIGIN);

  const review = fs.readFileSync("final-review.html", "utf8");
  assert.match(review, /id="openOfficialPortal"/, "official portal CTA must be present");
  assert.match(review, /openPortalButton\.addEventListener\("click",\s*\(\)\s*=>\s*completeReview\(\)\)/,
    "portal CTA must use the same review/consent/handoff workflow");
  assert.doesNotMatch(review, /<a href="\$\{escapeHTML\(validURL\)\}" target="_blank"/,
    "there must not be a bypass link that opens the portal without Final Review");
  assert.match(review, /const desktopVerified = isSelectedPortalVerified\(selectedForm, "desktop", portal\)/,
    "verified portals must still be identified per device");
  assert.match(review, /const desktopTrialConsent = document\.getElementById\("desktopTrialConsent"\)\?\.checked === true/,
    "unverified desktop Autofill must require explicit applicant consent");
  assert.match(review, /support !== "manual_only" && desktopTrialConsent/,
    "manual-only portals must never enter unverified Autofill test mode");
  console.log("PASS Final Review CTA -> trusted extension bridge -> temporary storage -> ACK");
}
run().catch(error => { console.error(error); process.exitCode = 1; });
