const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const multer = require("multer");
const rateLimit = require("express-rate-limit");
const { initializeApp, cert } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, FieldPath, FieldValue } = require("firebase-admin/firestore");
const crypto = require("crypto");
const dns = require("node:dns/promises");
const net = require("node:net");
const { createClient } = require("@supabase/supabase-js");

const app = express();
const PORT = process.env.PORT || 10000;
const ADMIN_EMAIL = "faijraja28@gmail.com";
const allowedOrigins = new Set([
  "https://form-fill-mitra.web.app",
  "https://form-fill-mitra.firebaseapp.com",
  "https://faijraja786.github.io"
]);

app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) return callback(null, true);
    return callback(new Error("Origin not allowed by CORS"));
  },
  methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"]
}));
app.use(express.json({ limit: "1mb" }));
app.use(rateLimit({ windowMs: 60 * 1000, limit: 300, standardHeaders: "draft-7", legacyHeaders: false }));

let firebaseReady = false;
let db = null;
let supabaseStorage = null;
const SUPABASE_URL = String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const SUPABASE_SERVICE_ROLE_KEY = String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
if (SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY) {
  supabaseStorage = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false }
  });
}
try {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (raw) {
    const serviceAccount = JSON.parse(raw);
    initializeApp({ credential: cert(serviceAccount) });
    db = getFirestore();
    firebaseReady = true;
  }
} catch (error) {
  console.error("Firebase Admin initialization failed:", error.message);
}

const now = () => new Date().toISOString();
const clean = value => String(value == null ? "" : value).trim();
const fail = (res, status, message) => res.status(status).json({ error: message });

// Verification is bound to the exact application URL, not merely its host.
// Query parameter order and URL fragments do not change the requested page.
function normalizePortalVerificationUrl(value) {
  const parsed = new URL(clean(value));
  if (parsed.protocol !== "https:" || !parsed.hostname || parsed.username || parsed.password) {
    throw new Error("Only credential-free HTTPS portal URLs can be verified.");
  }
  parsed.hostname = parsed.hostname.toLowerCase();
  parsed.hash = "";
  // URLSearchParams.sort() is stable: repeated values keep their original order.
  parsed.searchParams.sort();
  return parsed.toString();
}
function portalVerificationHash(value) {
  return crypto.createHash("sha256").update(normalizePortalVerificationUrl(value)).digest("hex");
}

// Accept existing scan records made by the previous exact-URL hash format.
// This preserves already-tested forms while all new scans use canonical hashes.
function portalScanMatchesUrl(scan, targetUrl) {
  if (!scan || scan.status !== "scanned") return false;
  try {
    const parsed = new URL(clean(targetUrl));
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return false;
    const legacyHash = crypto.createHash("sha256").update(parsed.toString()).digest("hex");
    return scan.urlHash === portalVerificationHash(parsed.toString()) || scan.urlHash === legacyHash;
  } catch (_) {
    return false;
  }
}

const safeDoc = snap => ({ id: snap.id, ...snap.data() });

// Short-lived in-process catalogue cache avoids repeating Firestore reads on every page.
let formsCache = { expiresAt: 0, value: null, pending: null };
function invalidateFormsCache() {
  formsCache.expiresAt = 0;
  formsCache.value = null;
  formsCache.pending = null;
}
async function getCachedForms() {
  if (formsCache.value && formsCache.expiresAt > Date.now()) return formsCache.value;
  if (formsCache.pending) return formsCache.pending;
  formsCache.pending = db.collection("forms").get().then(snapshot => {
    const value = snapshot.docs.map(safeDoc);
    formsCache = { expiresAt: Date.now() + 15000, value, pending: null };
    return value;
  }).catch(error => {
    formsCache.pending = null;
    throw error;
  });
  return formsCache.pending;
}

async function getAllApplicationDocumentSnapshots(applicationRef) {
  const snapshots = [];
  let query = applicationRef.collection("documents")
    .orderBy(FieldPath.documentId())
    .limit(100);
  while (true) {
    const page = await query.get();
    snapshots.push(...page.docs);
    if (page.size < 100) break;
    query = query.startAfter(page.docs[page.docs.length - 1]);
  }
  return snapshots;
}

async function requireUser(req, res, next) {
  if (!firebaseReady || !db) return fail(res, 503, "Backend authentication is not configured. Ask the administrator to configure Firebase service credentials.");
  const match = (req.headers.authorization || "").match(/^Bearer\s+(.+)$/i);
  if (!match) return fail(res, 401, "Authentication required.");
  try {
    req.user = await getAuth().verifyIdToken(match[1]);
    if (req.user.email_verified !== true) return fail(res, 403, "Verify your email address before using this service.");
    const profileSnap = await db.collection("profiles").doc(req.user.uid).get();
    req.profile = profileSnap.exists ? profileSnap.data() : null;
    return next();
  } catch (error) {
    console.error("Authentication failed:", error.message);
    return fail(res, 401, "Invalid or expired sign-in session.");
  }
}

function requireProfile(req, res, next) {
  if (!req.profile) return fail(res, 403, "Complete account setup before using this feature.");
  if (req.profile.status === "disabled") return fail(res, 403, "This account has been disabled. Contact support.");
  return next();
}
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.profile || !roles.includes(req.profile.role)) return fail(res, 403, "You do not have permission to perform this action.");
    next();
  };
}
async function writeAudit(actor, action, entityType, entityId, metadata = {}) {
  if (!db) return;
  await db.collection("auditLogs").add({
    actorUid: actor.uid,
    actorEmail: actor.email || "",
    actorRole: actor.role || "unknown",
    action, entityType, entityId: entityId || null,
    metadata, createdAt: now()
  });
}
function validFields(fields) {
  const allowedTypes = new Set(["text", "email", "tel", "number", "date", "textarea", "select"]);
  if (!Array.isArray(fields) || fields.length < 1 || fields.length > 150) return false;
  const seen = new Set();
  return fields.every(field => {
    if (!field || typeof field !== "object" ||
      !clean(field.label) || clean(field.label).length > 160 ||
      !allowedTypes.has(clean(field.type)) ||
      !/^[a-zA-Z0-9_-]{1,100}$/.test(clean(field.key)) ||
      seen.has(clean(field.key)) ||
      (field.type === "select" && (!Array.isArray(field.options) || field.options.length < 1 || field.options.length > 100))) return false;
    seen.add(clean(field.key));
    return true;
  });
}
function isPublicAddress(address) {
  const version = net.isIP(address);
  if (version === 4) {
    const parts = address.split(".").map(Number);
    const [a, b] = parts;
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)));
  }
  if (version === 6) {
    const value = address.toLowerCase();
    return !(value === "::" || value === "::1" || value.startsWith("fc") ||
      value.startsWith("fd") || /^fe[89ab]/.test(value) ||
      value.startsWith("::ffff:"));
  }
  return false;
}

async function validatePublicHttpsUrl(value) {
  let url;
  try { url = new URL(clean(value)); } catch (_) { throw new Error("Enter a valid HTTPS URL."); }
  if (url.protocol !== "https:" || url.username || url.password ||
      !url.hostname || url.hostname === "localhost" ||
      url.hostname.endsWith(".localhost") || net.isIP(url.hostname)) {
    throw new Error("Only public HTTPS website URLs are allowed.");
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  const addresses = await dns.lookup(hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(item => !isPublicAddress(item.address))) {
    throw new Error("This website resolves to a private or restricted network address.");
  }
  return url;
}

async function readLimitedResponse(response, maxBytes) {
  const reader = response.body && response.body.getReader ? response.body.getReader() : null;
  if (!reader) return Buffer.from(await response.arrayBuffer());
  const chunks = [];
  let total = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    total += part.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error("The website response is too large to scan safely.");
    }
    chunks.push(Buffer.from(part.value));
  }
  return Buffer.concat(chunks, total);
}

function scanHtmlFields(html) {
  const decode = value => String(value || "").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  const attr = (source, name) => {
    const values = {};
    for (const match of source.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      values[match[1].toLowerCase()] = decode(match[2] ?? match[3] ?? match[4] ?? "");
    }
    return values[String(name || "").toLowerCase()] || "";
  };
  const labels = new Map();
  for (const match of html.matchAll(/<label\b([^>]*)>([\s\S]*?)<\/label\s*>/gi)) {
    const target = attr(match[1], "for");
    const text = decode(match[2]);
    if (target && text) labels.set(target, text);
  }
  const fields = [];
  for (const match of html.matchAll(/<(input|select|textarea)\b([^>]*)>(?:([\s\S]*?)<\/\1\s*>)?/gi)) {
    const tag = match[1].toLowerCase(), attributes = match[2] || "";
    const type = (attr(attributes, "type") || (tag === "select" ? "select" : tag === "textarea" ? "textarea" : "text")).toLowerCase();
    if (["hidden", "submit", "button", "reset", "image", "file"].includes(type)) continue;
    const id = attr(attributes, "id"), name = attr(attributes, "name");
    const label = attr(attributes, "aria-label") || attr(attributes, "placeholder") ||
      labels.get(id) || labels.get(name) || attr(attributes, "title") || name || id;
    if (!label) continue;
    const fieldType = ["email", "tel", "number", "date"].includes(type) ? type :
      tag === "select" ? "select" : tag === "textarea" ? "textarea" : "text";
    const options = tag === "select"
      ? [...String(match[3] || "").matchAll(/<option\b[^>]*>([\s\S]*?)<\/option\s*>/gi)]
        .map(option => decode(option[1])).filter(Boolean).slice(0, 30)
      : [];
    fields.push({
      key: (name || id || "field_" + (fields.length + 1)).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 100),
      label: label.slice(0, 160), type: fieldType,
      required: /(?:^|\s)required(?:\s|=|$)/i.test(attributes),
      options
    });
    if (fields.length >= 150) break;
  }
  return {
    formCount: (html.match(/<form\b/gi) || []).length,
    fieldCount: fields.length,
    fields,
    iframeCount: (html.match(/<iframe\b/gi) || []).length,
    captchaHints: /captcha|recaptcha|hcaptcha|one-time password|otp/i.test(html)
  };
}

async function scanPublicPortal(inputUrl) {
  let current = await validatePublicHttpsUrl(inputUrl);
  const originalHash = portalVerificationHash(current.toString());
  let response = null;
  for (let hop = 0; hop <= 4; hop++) {
    response = await fetch(current, {
      method: "GET", redirect: "manual",
      headers: { "User-Agent": "FormFillMitra-PortalScanner/1.0 (+https://form-fill-mitra.web.app)", "Accept": "text/html,application/xhtml+xml;q=0.9" },
      signal: AbortSignal.timeout(10000)
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      if (!location || hop === 4) throw new Error("The official portal redirects too many times or has an incomplete redirect.");
      current = await validatePublicHttpsUrl(new URL(location, current).toString());
      continue;
    }
    break;
  }
  if (!response || !response.ok) throw new Error("The official portal returned HTTP " + (response ? response.status : "no response") + ".");
  const contentType = String(response.headers.get("content-type") || "").toLowerCase();
  if (!contentType.includes("text/html") && !contentType.includes("application/xhtml+xml")) {
    throw new Error("This URL does not return an HTML page. Scan the actual application page, not a PDF or download.");
  }
  const declaredLength = Number(response.headers.get("content-length") || 0);
  if (declaredLength > 1024 * 1024) throw new Error("The official portal page is larger than the 1 MB scanner limit.");
  const html = (await readLimitedResponse(response, 1024 * 1024)).toString("utf8");
  const result = scanHtmlFields(html);
  return {
    status: "scanned", scannedAt: now(), scannedUrl: current.toString(),
    urlHash: originalHash, httpStatus: response.status, contentType,
    title: (() => {
      const lower = html.toLowerCase();
      const start = lower.indexOf("<title");
      const openingEnd = start >= 0 ? lower.indexOf(">", start) : -1;
      const closingStart = openingEnd >= 0 ? lower.indexOf("</title", openingEnd) : -1;
      return openingEnd >= 0 && closingStart > openingEnd
        ? html.slice(openingEnd + 1, closingStart).replace(/<[^>]*>/g, " ").trim().slice(0, 180)
        : "";
    })(),
    ...result,
    autofillStatus: "needs_device_test",
    note: "HTML scanning detects visible fields only. It does not verify login-only, dynamic, iframe, CAPTCHA, or device-specific Autofill behavior."
  };
}

function validDocuments(documents) {
  if (!Array.isArray(documents) || documents.length > 50) return false;
  const seen = new Set();
  return documents.every((item) => {
    if (typeof item === "string") return clean(item).length > 0 && clean(item).length <= 160;
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    const key = clean(item.key);
    const label = clean(item.label);
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(key) || !label || label.length > 160) return false;
    if (item.required !== undefined && typeof item.required !== "boolean") return false;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function applicationAccess(req, appData) {
  if (req.profile.role === "admin") return true;
  if (req.profile.role === "personal") return appData.userId === req.user.uid;
  if (req.profile.role === "professional") return appData.professionalId === req.user.uid;
  if (req.profile.role === "staff") return appData.assignedStaffId === req.user.uid;
  return false;
}

async function seedBiharRtpsForms() {
  if (!db) return;
  const sharedFields = [
    { key: "service_type", label: "Service Type", type: "select", required: true, options: ["General", "Tatkal"] },
    { key: "full_name", label: "Applicant Full Name (English, as per records)", type: "text", required: true, options: [] },
    { key: "applicant_name_hindi", label: "Applicant Name (Hindi; verify the official portal conversion)", type: "text", required: true, options: [] },
    { key: "salutation", label: "Salutation (choose the exact official option)", type: "text", required: true, options: [] },
    { key: "father_name", label: "Father Name", type: "text", required: true, options: [] },
    { key: "father_name_hindi", label: "Father Name (Hindi; verify the official portal conversion)", type: "text", required: true, options: [] },
    { key: "mother_name", label: "Mother Name", type: "text", required: true, options: [] },
    { key: "mother_name_hindi", label: "Mother Name (Hindi; verify the official portal conversion)", type: "text", required: true, options: [] },
    { key: "husband_name", label: "Husband Name (if applicable)", type: "text", required: false, options: [] },
    { key: "husband_name_hindi", label: "Husband Name (Hindi, if applicable)", type: "text", required: false, options: [] },
    { key: "gender", label: "Gender", type: "select", required: true, options: ["Male", "Female", "Third Gender"] },
    { key: "mobile", label: "Mobile Number", type: "tel", required: false, options: [] },
    { key: "email", label: "Email Address", type: "email", required: false, options: [] },
    { key: "state", label: "State", type: "text", required: true, options: [] },
    { key: "district", label: "District", type: "text", required: true, options: [] },
    { key: "subdivision", label: "Sub-Division", type: "text", required: true, options: [] },
    { key: "block", label: "Block / Anchal", type: "text", required: true, options: [] },
    { key: "local_body_type", label: "Type of Local Body", type: "select", required: false, options: ["Village Panchayat", "Municipal Corporation", "Municipality", "Town Panchayat"] },
    { key: "ward_no", label: "Ward Number", type: "text", required: false, options: [] },
    { key: "village", label: "Village / Mohalla", type: "text", required: true, options: [] },
    { key: "post_office", label: "Post Office", type: "text", required: true, options: [] },
    { key: "police_station", label: "Police Station", type: "text", required: true, options: [] },
    { key: "pincode", label: "PIN Code", type: "text", required: false, options: [] },
    { key: "residence_type", label: "Type of Residence", type: "select", required: true, options: ["Permanent", "Temporary"] },
  ];
  const incomeSpecificFields = [
    { key: "occupation", label: "Profession / Occupation", type: "text", required: true, options: [] },
    { key: "occupation_other", label: "Specify Profession (if Other)", type: "text", required: false, options: [] },
    { key: "application_purpose", label: "Purpose of Income Certificate", type: "textarea", required: false, options: [] },
    { key: "income_govt_service", label: "Annual Income from Government Service", type: "number", required: false, options: [] },
    { key: "income_agriculture", label: "Annual Income from Agriculture", type: "number", required: false, options: [] },
    { key: "income_business", label: "Annual Income from Business", type: "number", required: false, options: [] },
    { key: "income_other_sources", label: "Annual Income from Other Sources", type: "number", required: false, options: [] },
    { key: "annual_family_income", label: "Total Annual Family Income", type: "number", required: true, options: [] }
  ];
  const definitions = [
    {
      id: "bihar-income-certificate",
      name: "Bihar Income Certificate",
      category: "Bihar RTPS",
      description: "Guided preparation for the Bihar Income Certificate service. Select the correct issuing level and verify current requirements on the official ServicePlus portal before applying.",
      officialLink: "https://serviceonline.bihar.gov.in/",
      // Bind verification to the exact RO / Block / Anchal application route.
      portalEntryUrl: "https://serviceonline.bihar.gov.in/renderApplicationForm.do?serviceId=4640013&directService=true&grievDefined=0&serviceLinkRequired=No&userLoggedIn=N&source=CTZN",
      approvedRedirectDomains: ["serviceonline.bihar.gov.in"],
      portalRoutes: {
        "RO / Block / Anchal Level": "https://serviceonline.bihar.gov.in/renderApplicationForm.do?serviceId=4640013&directService=true&grievDefined=0&serviceLinkRequired=No&userLoggedIn=N&source=CTZN",
        "Sub-Division Level": "https://serviceonline.bihar.gov.in/getServiceDesc.html?serviceId=8900006",
        "District Level": "https://serviceonline.bihar.gov.in/getServiceDesc.html?serviceId=8950005"
      },
      portalRouteField: "issuing_level",
      documents: [
        { key: "identity_proof", label: "Applicant Identity Document (as listed by ServicePlus)", required: false },
        { key: "photograph", label: "Self-attested Photograph of Applicant", required: true },
        { key: "form_xvii_affidavit", label: "Form-XVII Self-Declaration / Affidavit (if applicable)", required: false },
        { key: "salary_pension_slip", label: "Salary / Pension Slip (if applicable)", required: false },
        { key: "income_tax_return", label: "Income Tax Return (if applicable)", required: false },
        { key: "completed_application", label: "Completed Application Form with Enclosures (prepare on official portal)", required: false },
        { key: "other_records", label: "Other Supporting Records (if requested)", required: false }
      ],
      fields: [...sharedFields, { key: "issuing_level", label: "Certificate Issuing Level", type: "select", required: true, options: ["RO / Block / Anchal Level", "Sub-Division Level", "District Level"] }, ...incomeSpecificFields, { key: "income_source", label: "Main Source of Income", type: "textarea", required: true, options: [] }]
    },
    {
      id: "bihar-residential-certificate",
      name: "Bihar Residential Certificate — Circle / Block / Anchal Level",
      category: "Bihar RTPS",
      description: "Guided preparation for the Bihar Residential Certificate at Circle / Block / Anchal level. Confirm the current document requirements on the official ServicePlus portal before applying.",
      portalSupport: "manual_only",
      compatibilityNotes: "Circle / Block / Anchal service template. Exact live portal field mapping and device Autofill have not been verified; complete the application manually on ServicePlus.",
      officialLink: "https://serviceonline.bihar.gov.in/",
      documents: [
        { key: "identity_proof", label: "Identity Proof", required: false },
        { key: "photograph", label: "Recent Photograph", required: false },
        { key: "address_proof", label: "Address / Residence Proof", required: false },
        { key: "residence_record", label: "Residence Supporting Record", required: false },
        { key: "self_declaration", label: "Self-declaration / Other Supporting Record", required: false }
      ],
      fields: [...sharedFields, { key: "issuing_level", label: "Certificate Issuing Level", type: "select", required: true, options: ["RO / Block / Anchal Level"] }, { key: "residence_since", label: "Since when have you lived at this address?", type: "text", required: true, options: [] }, { key: "residence_proof_type", label: "Available Residence Proof", type: "text", required: false, options: [] }]
    },
    {
      id: "bihar-caste-certificate",
      name: "Bihar Caste Certificate — Circle / Block / Anchal Level",
      category: "Bihar RTPS",
      description: "Guided preparation for the Bihar Caste Certificate at Circle / Block / Anchal level. Confirm the eligible category and current supporting-document list on the official portal.",
      portalSupport: "manual_only",
      compatibilityNotes: "Circle / Block / Anchal service template. Exact live portal field mapping and device Autofill have not been verified; complete the application manually on ServicePlus.",
      officialLink: "https://serviceonline.bihar.gov.in/",
      documents: [
        { key: "identity_proof", label: "Identity Proof", required: false },
        { key: "photograph", label: "Recent Photograph", required: false },
        { key: "address_proof", label: "Address Proof", required: false },
        { key: "caste_record", label: "Caste / Community Supporting Record", required: false },
        { key: "self_declaration", label: "Self-declaration / Other Supporting Record", required: false }
      ],
      fields: [...sharedFields, { key: "issuing_level", label: "Certificate Issuing Level", type: "select", required: true, options: ["RO / Block / Anchal Level"] }, { key: "caste_community", label: "Caste / Community Name (as recorded)", type: "text", required: true, options: [] }, { key: "category", label: "Category", type: "select", required: true, options: ["BC", "EBC", "SC", "ST", "Other / As per official list"] }, { key: "caste_proof_type", label: "Available Supporting Record", type: "text", required: false, options: [] }]
    },
    {
      id: "pan-card-application",
      name: "PAN Card / e-PAN Application Preparation",
      category: "Central Government",
      description: "Preparation checklist for a new Indian-citizen PAN application under Form 93 (effective 1 April 2026). This is not a complete reproduction of Form 93. Confirm whether a PAN has already been allotted before applying; existing PAN holders must use the official PAN CR correction/reprint route instead of applying for another PAN. Complete every mandatory section on the official Protean portal.",
      officialLink: "https://tinpan.proteantech.in/services/pan/pan-index",
      portalEntryUrl: "https://tinpan.proteantech.in/services/pan/pan-index",
      approvedRedirectDomains: ["tinpan.proteantech.in", "onlineservices.proteantech.in"],
      portalSupport: "manual_only",
      compatibilityNotes: "The current Form 93 landing page is not the interactive application form. The exact Form 93 application URL and device-specific field flow are not verified. Guided preparation only; continue manually on the official Protean site. CAPTCHA, OTP, e-KYC, payment, e-sign and final submission remain manual.",
      documents: [
        { key: "identity_proof", label: "Proof of Identity (choose from the current official Form 93 accepted list)", required: true },
        { key: "address_proof", label: "Proof of Address (choose from the current official Form 93 accepted list)", required: true },
        { key: "dob_proof", label: "Proof of Date of Birth (Aadhaar alone is not accepted as DOB proof under the current Form 93 list)", required: true },
        { key: "photograph", label: "Photograph / signature (only if required by the selected official submission mode)", required: false }
      ],
      fields: [
        { key: "pan_application_type", label: "PAN Application Form", type: "select", required: true, options: ["Form 93 — Individual (Citizen of India)"] },
        { key: "applicant_category", label: "Applicant Category", type: "select", required: true, options: ["Individual"] },
        { key: "first_name", label: "First Name (as per Aadhaar / official instructions)", type: "text", required: true },
        { key: "middle_name", label: "Middle Name (if applicable)", type: "text", required: false },
        { key: "last_name", label: "Last Name / Surname (as per Aadhaar / official instructions)", type: "text", required: true },
        { key: "dob", label: "Date of Birth (must match accepted DOB proof)", type: "date", required: true },
        { key: "email", label: "Email Address", type: "email", required: true },
        { key: "mobile", label: "Mobile Number", type: "tel", required: true },
        { key: "is_indian_citizen", label: "Whether Citizen of India", type: "select", required: true, options: ["Yes"] },
        { key: "father_name", label: "Father's Name (as required by Form 93)", type: "text", required: true },
        { key: "mother_name", label: "Mother's Name (as required by Form 93)", type: "text", required: true },
        { key: "parent_name_to_print", label: "Parent Name to be Printed on PAN", type: "select", required: true, options: ["Father", "Mother"] },
        { key: "source_of_income", label: "Source of Income (select the applicable option(s) on the official form)", type: "text", required: true },
        { key: "ao_code", label: "AO Code (as confirmed from the official AO search)", type: "text", required: true },
        { key: "passport_number", label: "Passport Number (if applicable to NRI / RNOR applicant)", type: "text", required: false },
        { key: "country_tax_identification_number", label: "Tax Identification Number in Country of Residence (if applicable)", type: "text", required: false }
      ]
    },
    {
      id: "voter-registration",
      name: "Voter Registration / Electoral Services",
      category: "Central Government",
      description: "Prepare details for voter registration or electoral services. Select the correct service on the Election Commission portal and verify age, eligibility and documents there.",
      officialLink: "https://voters.eci.gov.in/",
      portalEntryUrl: "https://voters.eci.gov.in/form6",
      documents: [
        { key: "age_proof", label: "Age Proof", required: false },
        { key: "address_proof", label: "Address Proof", required: false },
        { key: "photograph", label: "Recent Photograph", required: false },
        { key: "identity_proof", label: "Identity Proof (if requested)", required: false }
      ],
      fields: [
        { key: "full_name", label: "Full Name", type: "text", required: true },
        { key: "dob", label: "Date of Birth", type: "date", required: true },
        { key: "father_name", label: "Father / Guardian Name", type: "text", required: true },
        { key: "mobile", label: "Mobile Number", type: "tel", required: false },
        { key: "state", label: "State", type: "text", required: true },
        { key: "district", label: "District", type: "text", required: true },
        { key: "full_address", label: "Residential Address", type: "textarea", required: true }
      ]
    },
    {
      id: "passport-application-preparation",
      name: "Passport Application Preparation",
      category: "Central Government",
      description: "Prepare applicant details for Passport Seva. Requirements differ by application type, age and case; confirm the current checklist and appointment process on the official portal.",
      officialLink: "https://www.passportindia.gov.in/",
      portalEntryUrl: "https://www.passportindia.gov.in/psp/ApplyPassport",
      documents: [
        { key: "identity_proof", label: "Identity Proof (as required)", required: false },
        { key: "address_proof", label: "Address Proof (as required)", required: false },
        { key: "dob_proof", label: "Date of Birth Proof", required: false },
        { key: "photograph", label: "Photograph (only if portal requests)", required: false }
      ],
      fields: [
        { key: "full_name", label: "Full Name", type: "text", required: true },
        { key: "dob", label: "Date of Birth", type: "date", required: true },
        { key: "gender", label: "Gender", type: "select", required: true, options: ["Male", "Female", "Other"] },
        { key: "father_name", label: "Parent / Guardian Name", type: "text", required: false },
        { key: "mobile", label: "Mobile Number", type: "tel", required: true },
        { key: "email", label: "Email Address", type: "email", required: false },
        { key: "full_address", label: "Current Address", type: "textarea", required: true }
      ]
    },
    {
      id: "national-scholarship-application",
      name: "National Scholarship Application Preparation",
      category: "Scholarship",
      description: "Organize common scholarship application information. Scheme eligibility, dates, institution verification and document requirements vary each academic year; check the current scheme on the official portal.",
      officialLink: "https://scholarships.gov.in/",
      documents: [
        { key: "identity_proof", label: "Identity Proof (if required by scheme)", required: false },
        { key: "education_proof", label: "Previous Class / Education Record", required: false },
        { key: "income_proof", label: "Income Certificate (if required)", required: false },
        { key: "bank_details", label: "Bank Account Details / Passbook (if required)", required: false },
        { key: "photograph", label: "Recent Photograph", required: false }
      ],
      fields: [
        { key: "full_name", label: "Student Full Name", type: "text", required: true },
        { key: "dob", label: "Date of Birth", type: "date", required: true },
        { key: "mobile", label: "Student / Parent Mobile Number", type: "tel", required: true },
        { key: "email", label: "Email Address", type: "email", required: false },
        { key: "school_name", label: "School / Institution Name", type: "text", required: true },
        { key: "class_course", label: "Class / Course", type: "text", required: true },
        { key: "academic_year", label: "Academic Year", type: "text", required: true },
        { key: "district", label: "District", type: "text", required: true }
      ]
    },
    {
      id: "bihar-bcst-talent-search-admit-card",
      name: "Bihar BCST Talent Search Test Admit Card",
      category: "Bihar Exams",
      description: "Prepare your details for the Bihar Council on Science & Technology (BCST) Srinivasa Ramanujan Mathematics / Sir C. V. Raman Science Talent Search Test admit-card service. Keep your registration number and date of birth ready. Only the registration slip is listed as a document. Continue to the official BCST website to find the current admit-card login.",
      officialLink: "https://bcstpatna.bihar.gov.in/",
      portalSupport: "manual_only",
      compatibilityNotes: "Official BCST department website. The current admit-card login path and automated filling have not been verified; use the admit-card link published by BCST and complete login there.",
      documents: [
        { key: "bcst_registration_slip", label: "BCST Exam Registration Slip / Registration Proof", required: true }
      ],
      fields: [
        { key: "full_name", label: "Student Full Name (as registered)", type: "text", required: true, options: [] },
        { key: "registration_number", label: "BCST Registration Number", type: "text", required: true, options: [] },
        { key: "dob", label: "Date of Birth", type: "date", required: true, options: [] },
        { key: "class_course", label: "Class", type: "select", required: true, options: ["6", "7", "8", "9", "10", "11", "12"] },
        { key: "bcst_test_name", label: "Talent Search Test", type: "select", required: true, options: ["Sir C. V. Raman Talent Search Test in Science", "Srinivasa Ramanujan Talent Search Test in Mathematics"] }
      ]
    },
    {
      id: "ffm-autofill-sandbox",
      name: "TEST ONLY — Autofill Demo",
      category: "Autofill Test",
      description: "A controlled Form Fill Mitra test page. Use fictional sample values only. This is not a government service and does not submit an application.",
      officialLink: "https://form-fill-mitra.web.app/autofill-test.html",
      portalEntryUrl: "https://form-fill-mitra.web.app/autofill-test.html",
      approvedRedirectDomains: ["form-fill-mitra.web.app"],
      portalSupport: "needs_testing",
      compatibilityNotes: "Sandbox fixture only. Device verification must be recorded separately; this entry is never presented as a verified government portal.",
      testOnly: true,
      documents: [],
      fields: [
        { key: "full_name", label: "Applicant Full Name", type: "text", required: true },
        { key: "father_name", label: "Father Name", type: "text", required: false },
        { key: "mobile", label: "Mobile Number", type: "tel", required: false },
        { key: "email", label: "Email Address", type: "email", required: false },
        { key: "dob", label: "Date of Birth", type: "date", required: false },
        { key: "gender", label: "Gender", type: "select", required: false },
        { key: "state", label: "State", type: "select", required: false },
        { key: "district", label: "District", type: "text", required: false },
        { key: "occupation", label: "Occupation", type: "text", required: false },
        { key: "pincode", label: "PIN Code", type: "text", required: false },
        { key: "address", label: "Full Address", type: "textarea", required: false },
        { key: "notes", label: "Additional Notes", type: "textarea", required: false }
      ]
    },
    {
      id: "learner-driving-licence-preparation",
      name: "Learner / Driving Licence Preparation",
      category: "State Government",
      description: "Prepare information for the Sarathi driving licence service. Select your state and service, and verify eligibility, fees, documents and appointment requirements on the official portal.",
      officialLink: "https://sarathi.parivahan.gov.in/",
      documents: [
        { key: "age_proof", label: "Age Proof", required: false },
        { key: "address_proof", label: "Address Proof", required: false },
        { key: "identity_proof", label: "Identity Proof (if required)", required: false },
        { key: "photograph", label: "Photograph / Signature (if requested)", required: false }
      ],
      fields: [
        { key: "full_name", label: "Full Name", type: "text", required: true },
        { key: "dob", label: "Date of Birth", type: "date", required: true },
        { key: "mobile", label: "Mobile Number", type: "tel", required: true },
        { key: "state", label: "State", type: "text", required: true },
        { key: "district", label: "District", type: "text", required: true },
        { key: "full_address", label: "Address", type: "textarea", required: true }
      ]
    }
  ];

  // Official Bihar RTPS lists these certificate services at Sub-Division / District level.
  // The live portal uses session-bound pages, so these entries deliberately open the
  // official ServicePlus portal and remain manual-only until each exact route + field map
  // is tested on the real portal. Never infer a serviceId from an unrelated session URL.
  const higherLevelServices = [
    { id: "residence", title: "Residential Certificate", details: [
      { key: "residence_since", label: "Since when have you lived at this address?", type: "text", required: true, options: [] },
      { key: "residence_proof_type", label: "Available Residence Proof", type: "text", required: false, options: [] }
    ], documents: [
      { key: "identity_proof", label: "Identity Proof (if requested)", required: false },
      { key: "address_proof", label: "Residence / Address Supporting Record (if requested)", required: false },
      { key: "photograph", label: "Recent Photograph (if requested)", required: false }
    ]},
    { id: "caste", title: "Caste Certificate", details: [
      { key: "caste_community", label: "Caste / Community Name (as recorded)", type: "text", required: true, options: [] },
      { key: "category", label: "Category", type: "select", required: true, options: ["BC", "EBC", "SC", "ST", "Other / As per official list"] }
    ], documents: [
      { key: "identity_proof", label: "Identity Proof (if requested)", required: false },
      { key: "caste_record", label: "Caste / Community Supporting Record (if requested)", required: false },
      { key: "photograph", label: "Recent Photograph (if requested)", required: false }
    ]},
    { id: "income", title: "Income Certificate", details: incomeSpecificFields, documents: [
      { key: "identity_proof", label: "Identity Proof (if requested)", required: false },
      { key: "income_record", label: "Income Supporting Record (if requested)", required: false },
      { key: "self_declaration", label: "Self-Declaration (if requested)", required: false }
    ]},
    { id: "bc-ebc-ncl", title: "BC / EBC (NCL) Certificate", details: [
      { key: "caste_community", label: "Caste / Community Name (as recorded)", type: "text", required: true, options: [] },
      { key: "category", label: "Category", type: "select", required: true, options: ["BC", "EBC"] },
      { key: "annual_family_income", label: "Annual Family Income (if required)", type: "number", required: false, options: [] }
    ], documents: [
      { key: "identity_proof", label: "Identity Proof (if requested)", required: false },
      { key: "caste_record", label: "Caste / Community Supporting Record (if requested)", required: false },
      { key: "income_record", label: "Income Supporting Record (if requested)", required: false }
    ]},
    { id: "obc-ncl", title: "OBC (NCL) Certificate", details: [
      { key: "caste_community", label: "Caste / Community Name (as recorded)", type: "text", required: true, options: [] },
      { key: "annual_family_income", label: "Annual Family Income (if required)", type: "number", required: false, options: [] }
    ], documents: [
      { key: "identity_proof", label: "Identity Proof (if requested)", required: false },
      { key: "caste_record", label: "Caste / Community Supporting Record (if requested)", required: false },
      { key: "income_record", label: "Income Supporting Record (if requested)", required: false }
    ]},
    { id: "ews", title: "EWS Certificate", details: [
      { key: "annual_family_income", label: "Annual Family Income", type: "number", required: true, options: [] },
      { key: "property_details", label: "Family Property / Asset Details (as requested)", type: "textarea", required: false, options: [] }
    ], documents: [
      { key: "identity_proof", label: "Identity Proof (if requested)", required: false },
      { key: "income_record", label: "Income Supporting Record (if requested)", required: false },
      { key: "asset_record", label: "Property / Asset Supporting Record (if requested)", required: false }
    ]}
  ];
  for (const service of higherLevelServices) {
    for (const level of ["Sub-Division", "District"]) {
      const isDistrict = level === "District";
      const id = "bihar-" + service.id + "-certificate-" + level.toLowerCase().replace(/[^a-z]+/g, "-");
      definitions.push({
        id,
        name: "Bihar " + service.title + " — " + level + " Level",
        category: "Bihar RTPS",
        description: "Guided preparation for the " + service.title + " at " + level + " level. Bihar ServicePlus states that higher-level applications use the corresponding previous-level application reference and applicant details. Confirm the current portal route and document checklist before continuing.",
        officialLink: "https://serviceonline.bihar.gov.in/",
        portalSupport: "manual_only",
        compatibilityNotes: "Official service family is listed by Bihar ServicePlus. Exact session-bound route and live field mapping are not verified; continue manually on the official portal. CAPTCHA, OTP, payment, Aadhaar authentication and final submission remain manual.",
        documents: service.documents,
        fields: [
          ...sharedFields,
          { key: "previous_application_reference", label: isDistrict ? "Previous Sub-Division / eligible application reference number" : "Previous Circle / Block application reference number", type: "text", required: true, options: [] },
          { key: "previous_applicant_name", label: "Applicant Name on Previous Application", type: "text", required: true, options: [] },
          { key: "previous_application_token", label: "Previous Application Token Number (if issued)", type: "text", required: false, options: [] },
          ...service.details
        ],
        systemSeed: "bihar-rtps-higher-level-v1"
      });
    }
  }

  for (const form of definitions) {
    const ref = db.collection("forms").doc(form.id);
    const existing = await ref.get();
    if (!existing.exists) {
      await ref.create({
        ...form, documents: form.documents || [], portalSupport: form.portalSupport || "needs_testing", portalSupportNote: form.compatibilityNotes || "No real device Autofill test has been recorded. Manual portal continuation is available.", status: "published", version: 1,
        systemSeed: "bihar-rtps-v14", createdBy: "system",
        updatedBy: "system", createdAt: now(), updatedAt: now()
      });
      continue;
    }
    // Read existing records before applying a one-time, non-destructive schema migration.
    const old = existing.data() || {};
    const isSystemSeed = String(old.systemSeed || "").startsWith("bihar-rtps-") ||
      old.createdBy === "system" || old.updatedBy === "system";
    const migration = {};
    const refreshSystemPanRoute = form.id === "pan-card-application" && isSystemSeed;
    const refreshSystemIncomeRoute = form.id === "bihar-income-certificate" && isSystemSeed && old.updatedBy === "system";
    if (form.portalEntryUrl && (
      refreshSystemPanRoute || refreshSystemIncomeRoute || !clean(old.portalEntryUrl)
    )) {
      if (clean(old.portalEntryUrl) !== clean(form.portalEntryUrl)) {
        migration.portalEntryUrl = form.portalEntryUrl;
        migration.portalSupport = "needs_testing";
        migration.portalSupportNote = form.compatibilityNotes || "The official application route changed. Complete a new device test before Autofill can be enabled.";
        migration.portalScan = null;
        migration.portalVerification = null;
      }
    }
    if (refreshSystemIncomeRoute && Array.isArray(form.approvedRedirectDomains)) {
      migration.approvedRedirectDomains = form.approvedRedirectDomains;
    }
    if (refreshSystemPanRoute) {
      if (clean(old.officialLink) !== clean(form.officialLink)) migration.officialLink = form.officialLink;
      migration.approvedRedirectDomains = form.approvedRedirectDomains || [];
      // Form 93 replaced the previous new-PAN process from 1 April 2026.
      // No old scan or device test can verify this new official workflow.
      migration.portalSupport = form.portalSupport || "needs_testing";
      migration.portalSupportNote = form.compatibilityNotes || "The current Form 93 flow needs a fresh device test.";
      migration.portalScan = null;
      migration.portalVerification = null;
    }
    if (refreshSystemPanRoute && Array.isArray(form.approvedRedirectDomains)) {
      migration.approvedRedirectDomains = form.approvedRedirectDomains;
    }
    if (Array.isArray(form.approvedRedirectDomains) && form.approvedRedirectDomains.length &&
        (!Array.isArray(old.approvedRedirectDomains) || !old.approvedRedirectDomains.length)) {
      migration.approvedRedirectDomains = form.approvedRedirectDomains;
    }
    if (form.portalRoutes && Object.keys(form.portalRoutes).length &&
        ((form.id === "bihar-income-certificate" && refreshSystemIncomeRoute) ||
         !old.portalRoutes || !Object.keys(old.portalRoutes).length)) migration.portalRoutes = form.portalRoutes;
    if (form.portalRouteField && !clean(old.portalRouteField)) migration.portalRouteField = form.portalRouteField;
    if (isSystemSeed && !clean(old.portalSupport)) {
      migration.portalSupport = form.portalSupport || "needs_testing";
      migration.portalSupportNote = form.compatibilityNotes || "No real device Autofill test has been recorded. Manual portal continuation is available.";
    }
    if (isSystemSeed && old.systemSeed !== "bihar-rtps-v14") {
      // Untouched system templates can be refreshed from the corrected source.
      // Admin-customized templates keep their custom fields; only known seed defects
      // (duplicate keys and misplaced default income fields) are repaired.
      if (old.updatedBy === "system") {
        migration.fields = form.fields || [];
        migration.documents = form.documents || [];
        migration.description = form.description || old.description || "";
      } else {
        const incomeOnlyKeys = new Set([
          "occupation", "occupation_other", "application_purpose", "income_govt_service",
          "income_agriculture", "income_business", "income_other_sources", "annual_family_income", "income_source"
        ]);
        let fields = Array.isArray(old.fields) ? old.fields : [];
        if (form.id !== "bihar-income-certificate") {
          const seedIncomeLabels = new Set([
            "Profession / Occupation", "Specify Profession (if Other)", "Purpose of Income Certificate",
            "Annual Income from Government Service", "Annual Income from Agriculture",
            "Annual Income from Business", "Annual Income from Other Sources", "Total Annual Family Income"
          ]);
          fields = fields.filter(field => !(incomeOnlyKeys.has(clean(field.key)) && seedIncomeLabels.has(clean(field.label))));
        }
        const byKey = new Map();
        for (const field of fields) {
          const key = clean(field && field.key);
          if (key) byKey.set(key, field);
        }
        fields = [...byKey.values()];
        if (form.id === "bihar-income-certificate") {
          const requiredIncomeKeys = new Set([
            "issuing_level", "service_type", "applicant_name_hindi", "salutation",
            "father_name_hindi", "mother_name_hindi", "husband_name_hindi", "residence_type"
          ]);
          const missingIncomeFields = (form.fields || []).filter(field =>
            requiredIncomeKeys.has(clean(field.key)) &&
            !fields.some(existingField => clean(existingField.key) === clean(field.key))
          );
          fields.push(...missingIncomeFields);
        }
        if (form.id === "pan-card-application") {
          const panFields = (form.fields || []).filter(field =>
            ["pan_application_type", "applicant_category", "first_name", "middle_name", "last_name",
             "dob", "email", "mobile", "is_indian_citizen", "father_name", "mother_name",
             "parent_name_to_print", "source_of_income", "ao_code", "passport_number",
             "country_tax_identification_number"].includes(clean(field.key))
          );
          for (const field of panFields.reverse()) {
            if (!fields.some(existingField => clean(existingField.key) === clean(field.key))) fields.unshift(field);
          }
        }
        migration.fields = fields;
      }
      if (form.portalRouteField) migration.portalRouteField = form.portalRouteField;
      migration.systemSeed = "bihar-rtps-v14";
      migration.updatedAt = now();
      if (old.updatedBy === "system") migration.updatedBy = "system";
    }
    if (Object.keys(migration).length) {
      migration.updatedAt = now();
      await ref.update(migration);
    }
  }
  invalidateFormsCache();
}

app.get("/", (_req, res) => res.json({ name: "Form Fill Mitra API", status: "ok", health: "/health" }));
app.get("/health", async (_req, res) => {
  let database = "not-configured";
  let storage = supabaseStorage ? "checking" : "not-configured";
  if (firebaseReady && db) {
    try {
      await db.collection("_healthChecks").doc("connectivity").get();
      database = "connected";
    } catch (error) {
      database = "unavailable";
    }
  }
  if (supabaseStorage) {
    try {
      const { data: buckets, error } = await supabaseStorage.storage.listBuckets();
      if (error) throw error;
      storage = (buckets || []).some(item => item.name === "applicant-documents") ? "connected" : "bucket-missing";
    } catch (error) {
      console.error("Supabase Storage health check failed:", error.message);
      storage = "unavailable";
    }
  }
  const documentAiConfigured = Boolean(String(process.env.GEMINI_API_KEY || "").trim());
  const healthy = firebaseReady && database === "connected" && storage === "connected" && documentAiConfigured;
  return res.status(healthy ? 200 : 503).json({
    status: healthy ? "ok" : "degraded",
    service: "form-fill-mitra-api",
    firebaseAdminConfigured: firebaseReady,
    documentAiConfigured,
    database, storage
  });
});

// Account role is assigned once on first authenticated use. The administrator identity is fixed server-side.
app.post("/api/profile/bootstrap", requireUser, async (req, res) => {
  try {
    const ref = db.collection("profiles").doc(req.user.uid);
    const existing = await ref.get();
    const email = clean(req.user.email).toLowerCase();
    if (existing.exists) {
      const oldProfile = existing.data();
      if (email === ADMIN_EMAIL) {
        if (oldProfile.role !== "admin") {
          await ref.set({ role: "admin", status: "active", email, updatedAt: now() }, { merge: true });
        }
        await seedBiharRtpsForms();
        const refreshed = await ref.get();
        return res.json({ profile: { id: req.user.uid, ...refreshed.data() } });
      }
      // Ensure the public catalogue exists for regular users too. Seeding only
      // during the administrator's login left newly deployed system forms absent
      // until the admin happened to sign in again.
      await seedBiharRtpsForms();
      return res.json({ profile: { id: req.user.uid, ...oldProfile } });
    }
    const requested = clean(req.body && req.body.role).toLowerCase();
    const role = email === ADMIN_EMAIL ? "admin" : (["personal", "professional"].includes(requested) ? requested : "");
    if (!role) return fail(res, 400, "Choose Personal or Professional account type before continuing.");
    const profile = {
      uid: req.user.uid, email, name: clean(req.body && req.body.name) || clean(req.user.name),
      role, status: "active", createdAt: now(), updatedAt: now()
    };
    await ref.create(profile);
    await writeAudit({ ...req.user, role }, "account.created", "profile", req.user.uid);
    // Initialize system catalogue for the first applicant as well as the admin.
    await seedBiharRtpsForms();
    return res.status(201).json({ profile: { id: req.user.uid, ...profile } });
  } catch (error) {
    console.error("Profile bootstrap failed:", error.message);
    return fail(res, 500, "Could not initialize account.");
  }
});

const DEFAULT_SITE_CONTENT = {
  eyebrow: "A smarter way to manage applications",
  heroTitle: "Every form. Every document.",
  heroHighlight: "One organized workspace.",
  heroDescription: "Manage applications, keep important documents organized, and simplify your form-filling workflow with Form Fill Mitra.",
  personalTitle: "Personal Workspace",
  personalDescription: "Keep your applications, personal documents and progress organized in one place.",
  professionalTitle: "Professional Workspace",
  professionalDescription: "Manage client applications, organize work, and coordinate your professional workflow.",
  featureHeading: "Everything in its place",
  featureSubheading: "Tools designed to make application management clearer and easier.",
  feature1Title: "Application Management",
  feature1Description: "Track your applications and keep important details accessible.",
  feature2Title: "Document Organization",
  feature2Description: "Keep essential documents organized for your application workflow.",
  feature3Title: "Professional Workspace",
  feature3Description: "Coordinate tasks and manage client work through a dedicated workspace."
};
const SITE_CONTENT_KEYS = Object.keys(DEFAULT_SITE_CONTENT);
function sanitizeSiteContent(input) {
  const out = {};
  for (const key of SITE_CONTENT_KEYS) {
    const value = input && input[key] !== undefined ? clean(input[key]) : DEFAULT_SITE_CONTENT[key];
    out[key] = value.slice(0, key.toLowerCase().includes("description") || key === "heroDescription" ? 500 : 180);
  }
  return out;
}
app.get("/api/site-content", async (_req, res) => {
  try {
    if (!db) return res.json({ content: DEFAULT_SITE_CONTENT });
    const snap = await db.collection("siteContent").doc("public").get();
    return res.json({ content: sanitizeSiteContent(snap.exists ? snap.data() : DEFAULT_SITE_CONTENT) });
  } catch (error) {
    console.error("Public site content read failed:", error.message);
    return res.json({ content: DEFAULT_SITE_CONTENT });
  }
});
app.get("/api/admin/site-content", requireUser, requireProfile, requireRole("admin"), async (_req, res) => {
  try {
    const snap = await db.collection("siteContent").doc("public").get();
    return res.json({ content: sanitizeSiteContent(snap.exists ? snap.data() : DEFAULT_SITE_CONTENT) });
  } catch (error) {
    console.error("Admin site content read failed:", error.message);
    return fail(res, 500, "Could not load website content.");
  }
});
app.patch("/api/admin/site-content", requireUser, requireProfile, requireRole("admin"), async (req, res) => {
  const content = sanitizeSiteContent(req.body && req.body.content);
  if (SITE_CONTENT_KEYS.some(key => !content[key].trim())) return fail(res, 400, "Every website content field must contain text.");
  try {
    await db.collection("siteContent").doc("public").set({ ...content, updatedAt: now(), updatedBy: req.user.uid }, { merge: true });
    await writeAudit(req.profile, "site_content.updated", "site_content", "public", { fields: SITE_CONTENT_KEYS });
    return res.json({ content });
  } catch (error) {
    console.error("Website content update failed:", error.message);
    return fail(res, 500, "Could not publish website content.");
  }
});
const siteAiLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 10, standardHeaders: "draft-7", legacyHeaders: false });
app.post("/api/admin/site-content/ai-draft", siteAiLimiter, requireUser, requireProfile, requireRole("admin"), async (req, res) => {
  const apiKey = String(process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) return fail(res, 503, "AI editing is not configured. Set GEMINI_API_KEY in the backend environment.");
  const request = clean(req.body && req.body.request).slice(0, 1500);
  if (!request) return fail(res, 400, "Describe the website content change you want.");
  const current = sanitizeSiteContent(req.body && req.body.current);
  const model = String(process.env.GEMINI_MODEL || "gemini-3.8-flash").trim();
  const prompt = [
    "You are an editor for Form Fill Mitra's homepage text only.",
    "Return a single JSON object containing exactly these keys and string values: " + SITE_CONTENT_KEYS.join(", "),
    "Keep the content accurate, concise, professional, English, and safe for a public Indian application-preparation website.",
    "Do not create or change code, HTML, scripts, links, login, permissions, payment, privacy/security claims, official requirements, or government branding.",
    "Do not claim that Form Fill Mitra submits government forms or guarantees approval. Explain preparation and user review only.",
    "Preserve current content unless the administrator's request asks to change it.",
    "Current homepage content JSON: " + JSON.stringify(current),
    "Administrator request: " + request
  ].join("\n");
  try {
    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { responseMimeType: "application/json", maxOutputTokens: 1200, temperature: 0.3 } })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      console.error("Gemini site editor request failed:", response.status, data.error && data.error.message);
      return fail(res, response.status === 429 ? 429 : 502, response.status === 429 ? "AI usage limit reached. Try later or review your Gemini usage." : "AI could not prepare a draft. Check the Gemini model and API key settings.");
    }
    const textOutput = data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts && data.candidates[0].content.parts.map(part => part.text || "").join("");
    const draft = sanitizeSiteContent(JSON.parse(String(textOutput || "").trim()));
    if (SITE_CONTENT_KEYS.some(key => !draft[key].trim())) return fail(res, 502, "AI returned an incomplete content draft.");
    return res.json({ draft, reviewRequired: true, message: "Review the draft and publish it manually." });
  } catch (error) {
    console.error("AI website content draft failed:", error.message);
    return fail(res, 502, "AI draft could not be created. You can edit website content manually.");
  }
});

app.get("/api/me", requireUser, requireProfile, (req, res) => res.json({
  profile: { id: req.user.uid, email: req.user.email, ...req.profile }
}));

app.patch("/api/me", requireUser, requireProfile, async (req, res) => {
  const allowed = ["name", "phone", "address", "dateOfBirth", "education"];
  const updates = {};
  for (const key of allowed) if (req.body && req.body[key] !== undefined) updates[key] = req.body[key];
  if (updates.name !== undefined && clean(updates.name).length > 120) return fail(res, 400, "Name is too long.");
  updates.updatedAt = now();
  try {
    await db.collection("profiles").doc(req.user.uid).set(updates, { merge: true });
    await writeAudit(req.profile, "profile.updated", "profile", req.user.uid, { fields: Object.keys(updates) });
    return res.json({ ok: true });
  } catch (error) {
    console.error("Profile update failed:", error.message);
    return fail(res, 500, "Could not update profile.");
  }
});

// Applicants only see forms with a recorded Autofill verification for their device.
// Manual-only and untested forms remain available to administrators for maintenance,
// but are intentionally excluded from every applicant catalogue.
function isPanInfoLandingPage(form, rawUrl) {
  if (clean(form && form.id) !== "pan-card-application") return false;
  try {
    const parsed = new URL(clean(rawUrl));
    return parsed.hostname === "tinpan.proteantech.in" &&
      parsed.pathname === "/services/pan/pan-index";
  } catch (_) {
    return false;
  }
}

function isAutofillVerifiedForDevice(form, device) {
  const targetUrl = clean(form && (form.portalEntryUrl || form.officialLink));
  if (isPanInfoLandingPage(form, targetUrl)) return false;
  const support = clean(form && form.portalSupport).toLowerCase();
  const verification = form && form.portalVerification || {};
  const scan = form && form.portalScan || {};
  if (!portalScanMatchesUrl(scan, targetUrl) ||
      !Number.isInteger(Number(verification.testedFields)) ||
      Number(verification.testedFields) < 1) return false;
  const testedOn = clean(verification.device).toLowerCase();
  if (device === "android") {
    return ["verified_android", "verified_both"].includes(support) && ["android", "both"].includes(testedOn);
  }
  if (device === "desktop") {
    return ["verified_extension", "verified_both"].includes(support) && ["desktop", "both"].includes(testedOn);
  }
  if (device === "any") {
    return ["verified_android", "verified_extension", "verified_both"].includes(support) &&
      ["android", "desktop", "both"].includes(testedOn);
  }
  return false;
}

function isVerifiedPortalUrlForDevice(form, device, requestedUrl) {
  if (!isAutofillVerifiedForDevice(form, device)) return false;
  try {
    const configuredUrl = clean(form && (form.portalEntryUrl || form.officialLink));
    const requested = new URL(clean(requestedUrl));
    // The PAN services page is an information/choice landing page, not the
    // actual Form 93 application route. It can never certify the later form.
    if (clean(form && form.id) === "pan-card-application" &&
        requested.hostname === "tinpan.proteantech.in" &&
        requested.pathname === "/services/pan/pan-index") return false;
    return Boolean(configuredUrl) &&
      portalVerificationHash(requested.toString()) === portalVerificationHash(configuredUrl);
  } catch (_) {
    return false;
  }
}

function isAutofillSandboxForm(form) {
  return Boolean(form && form.testOnly === true &&
    clean(form.id) === "ffm-autofill-sandbox" &&
    clean(form.officialLink) === "https://form-fill-mitra.web.app/autofill-test.html" &&
    clean(form.portalEntryUrl) === "https://form-fill-mitra.web.app/autofill-test.html" &&
    clean(form.portalSupport).toLowerCase() === "needs_testing");
}

app.get("/api/forms", requireUser, requireProfile, async (req, res) => {
  try {
    const allForms = await getCachedForms();
    const device = clean(req.query.device).toLowerCase() || "any";
    const forms = allForms
      .filter(form => req.profile.role === "admin" || (
        form.status === "published" && (
          isAutofillVerifiedForDevice(form, device) ||
          ["manual_only", "needs_testing"].includes(clean(form.portalSupport).toLowerCase()) ||
          (device === "android" && isAutofillSandboxForm(form))
        )
      ))
      .map(form => req.profile.role === "admin"
        ? form
        : {
            ...form,
            autofillVerifiedForDevice: isAutofillVerifiedForDevice(form, device),
            manualContinuationAvailable: ["manual_only", "needs_testing"].includes(clean(form.portalSupport).toLowerCase()),
            autofillTestOnly: isAutofillSandboxForm(form),
            requestedDevice: device
          })
      .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
    return res.json({ forms });
  } catch (error) {
    console.error("Forms read failed:", error.message);
    return fail(res, 500, "Could not load forms.");
  }
});

const portalScanLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: "draft-7", legacyHeaders: false });
app.post("/api/admin/forms/scan-url", portalScanLimiter, requireUser, requireProfile, requireRole("admin"), async (req, res) => {
  const body = req.body || {};
  const formId = clean(body.formId);
  const url = clean(body.url);
  const name = clean(body.name).slice(0, 180);
  const category = clean(body.category).slice(0, 100);
  const officialLink = clean(body.officialLink || url).slice(0, 1000);
  if (formId && !/^[a-zA-Z0-9_-]{1,160}$/.test(formId)) return fail(res, 400, "The selected form is invalid.");
  if (!url) return fail(res, 400, "Enter the official application page URL.");
  if (!formId && (!name || !category)) return fail(res, 400, "Choose a form name and category before scanning.");
  try {
    const scan = await scanPublicPortal(url);
    const ref = formId ? db.collection("forms").doc(formId) : db.collection("forms").doc();
    const snap = await ref.get();
    if (formId && !snap.exists) return fail(res, 404, "The selected form no longer exists. Refresh the catalogue.");
    const timestamp = now();
    if (snap.exists) {
      await ref.update({
        portalScan: scan, portalEntryUrl: url,
        portalSupport: "needs_testing", portalSupportNote: "",
        portalVerification: null,
        status: "draft", updatedAt: timestamp, updatedBy: req.user.uid,
        version: Number(snap.data().version || 1) + 1
      });
    } else {
      await ref.create({
        name, category, description: clean(body.description).slice(0, 2000),
        officialLink, portalEntryUrl: url, portalRoutes: {}, portalRouteField: "",
        fields: [], documents: [], portalScan: scan, portalSupport: "needs_testing",
        portalSupportNote: "", status: "draft", version: 1,
        createdAt: timestamp, updatedAt: timestamp, createdBy: req.user.uid, updatedBy: req.user.uid
      });
    }
    invalidateFormsCache();
    await writeAudit(req.profile, "form.portal_scanned", "form", ref.id, {
      fieldCount: scan.fieldCount, formCount: scan.formCount, httpStatus: scan.httpStatus
    });
    return res.json({ scan, formId: ref.id, draftCreated: !snap.exists });
  } catch (error) {
    console.error("Portal URL scan failed:", error.message);
    return fail(res, 422, error.message || "The portal could not be scanned safely.");
  }
});


const formAiLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 8, standardHeaders: "draft-7", legacyHeaders: false });
const formAnalysisUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024, files: 1 },
  fileFilter(_req, file, callback) {
    const allowed = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);
    if (!allowed.has(String(file.mimetype || "").toLowerCase())) return callback(new Error("Upload a PDF, JPG, PNG or WEBP form file."));
    callback(null, true);
  }
});
function extractGeminiJson(value) {
  const textValue = String(value || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const parsed = JSON.parse(textValue);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("AI response was not a JSON object.");
  return parsed;
}
app.post("/api/admin/forms/ai-analyze", formAiLimiter, requireUser, requireProfile, requireRole("admin"), formAnalysisUpload.single("formFile"), async (req, res) => {
  const file = req.file;
  if (!file) return fail(res, 400, "Choose a PDF or image of the official form first.");
  const detectedMime = detectDocumentMime(file.buffer);
  if (!detectedMime || detectedMime !== file.mimetype) return fail(res, 400, "The uploaded file type could not be verified.");
  const apiKey = String(process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) return fail(res, 503, "AI form analysis is not configured. Set GEMINI_API_KEY on the backend.");
  const model = String(process.env.GEMINI_MODEL || "gemini-3.8-flash").trim();
  const prompt = [
    "You are a careful form-schema analyst for Form Fill Mitra, an Indian form preparation platform.",
    "Analyze the attached official form document/image and return ONLY one JSON object.",
    "Required keys: name, category, description, officialLink, fields, documents, analysisNotes.",
    "fields: array of {key,label,type,required,options,autofill}; type must be text/email/tel/number/date/textarea/select; options must be explicit visible options only.",
    "documents: array of {key,label,required}, based only on explicit visible instructions.",
    "Extract officialLink only if an exact URL is printed in the upload; otherwise empty string. Never invent URLs.",
    "Do not guess missing requirements, fees, deadlines, eligibility, portal routes, or dropdown choices. Explain unreadable/uncertain details in analysisNotes.",
    "Do not claim portal autofill compatibility from a PDF. Compatibility must remain needs_testing until the actual portal is tested.",
    "Use concise professional English. Maximum 100 fields and 40 documents. Keys must be unique ASCII snake_case.",
    "If upload is not an application form, return empty fields and explain why."
  ].join("\n");
  try {
    const result = await requestGeminiDocumentWithFallback(apiKey, model, prompt, {
      mimetype: detectedMime, buffer: file.buffer
    });
    const response = result.response;
    const data = response ? await response.json().catch(() => ({})) : {};
    if (!response || !response.ok) {
      const status = response ? response.status : 502;
      const detail = clean(data.error && data.error.message);
      console.error("Gemini form analysis failed:", status, detail, "model:", result.modelUsed);
      if (/location.*not supported|user location.*not supported/i.test(detail)) {
        return res.status(503).json({ error: "Google is rejecting the Render request location. AI form analysis cannot run from this deployment location." });
      }
      return fail(res, status === 429 ? 429 : 502, status === 429 ? "AI usage limit reached on the primary and fallback models. Try again later." : "AI could not analyze this form. Check model access and backend connectivity.");
    }
    const output = data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts && data.candidates[0].content.parts.map(part => part.text || "").join("");
    const draft = extractGeminiJson(output);
    const allowedTypes = new Set(["text","email","tel","number","date","textarea","select"]);
    const seen = new Set();
    const fields = (Array.isArray(draft.fields) ? draft.fields : []).slice(0,100).map(field => {
      const label = clean(field && field.label).slice(0,160);
      let key = clean(field && field.key).replace(/[^a-zA-Z0-9_-]/g,"_").slice(0,100) || "field_" + (seen.size + 1);
      if (seen.has(key)) key = (key + "_" + (seen.size + 1)).slice(0,100);
      seen.add(key);
      let type = clean(field && field.type).toLowerCase();
      if (!allowedTypes.has(type)) type = "text";
      const options = type === "select" && Array.isArray(field.options) ? [...new Set(field.options.map(item => clean(item).slice(0,120)).filter(Boolean))].slice(0,100) : [];
      if (type === "select" && !options.length) type = "text";
      return { key, label, type, required: field.required === true, options, autofill: clean(field && field.autofill).slice(0,100) };
    }).filter(field => field.label);
    const documents = (Array.isArray(draft.documents) ? draft.documents : []).slice(0,40).map((item,index) => ({
      key: clean(item && item.key).replace(/[^a-zA-Z0-9_-]/g,"_").slice(0,80) || "document_" + (index+1),
      label: clean(item && item.label).slice(0,160), required: item && item.required === true
    })).filter(item => item.label);
    return res.json({ draft: {
      name: clean(draft.name).slice(0,180), category: clean(draft.category).slice(0,100),
      description: clean(draft.description).slice(0,2000), officialLink: clean(draft.officialLink).slice(0,1000),
      fields, documents, portalSupport: "needs_testing",
      portalSupportNote: "AI extracted the uploaded form only. Live portal navigation and autofill compatibility have not been tested."
    }, analysisNotes: clean(draft.analysisNotes).slice(0,3000), reviewRequired: true, status: "draft" });
  } catch (error) {
    console.error("AI form analysis error:", error.message);
    return fail(res, 502, "The uploaded form could not be analyzed. Retry or create the form manually.");
  }
});


function sanitizeRequirementsResearch(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const officialHost = host => host === "gov.in" || host.endsWith(".gov.in") || host === "nic.in" || host.endsWith(".nic.in");
  const safeUrl = value => {
    try { const url = new URL(clean(value)); return url.protocol === "https:" && officialHost(url.hostname.toLowerCase()) ? url.href : ""; } catch (_) { return ""; }
  };
  const items = key => (Array.isArray(value[key]) ? value[key] : []).slice(0, 20).map(item => ({
    detail: clean(item && item.detail).slice(0, 500),
    sourceUrl: safeUrl(item && item.sourceUrl)
  })).filter(item => item.detail);
  const sources = (Array.isArray(value.sources) ? value.sources : []).slice(0, 20).map(item => ({
    title: clean(item && item.title).slice(0, 200),
    url: safeUrl(item && item.url)
  })).filter(item => item.url);
  const allowedSourceUrls = new Set(sources.map(item => item.url));
  const researchItems = Object.fromEntries(["eligibility", "requiredDocuments", "fees", "deadline", "applicationSteps", "notes"].map(key => [key, items(key)]));
  for (const list of Object.values(researchItems)) {
    for (const item of list) if (item.sourceUrl && !allowedSourceUrls.has(item.sourceUrl)) item.sourceUrl = "";
  }
  return {
    status: value.status === "official_sources_found" && sources.length ? "official_sources_found" : "needs_admin_verification",
    ...researchItems, sources,
    searchQueries: (Array.isArray(value.searchQueries) ? value.searchQueries : []).slice(0, 10).map(item => clean(item).slice(0, 300)).filter(Boolean),
    reviewedAt: clean(value.reviewedAt).slice(0, 80),
    reviewNotice: "AI research is preliminary. Admin must verify every requirement against the linked official sources before publishing."
  };
}
const formResearchLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 8, standardHeaders: "draft-7", legacyHeaders: false });
app.post("/api/admin/forms/ai-research", formResearchLimiter, requireUser, requireProfile, requireRole("admin"), async (req, res) => {
  const body = req.body || {};
  const name = clean(body.name).slice(0, 180);
  const category = clean(body.category).slice(0, 100);
  const description = clean(body.description).slice(0, 1500);
  const fields = Array.isArray(body.fields) ? body.fields.slice(0, 60).map(item => clean(item && item.label).slice(0, 120)).filter(Boolean) : [];
  const documents = Array.isArray(body.documents) ? body.documents.slice(0, 30).map(item => clean(item && item.label).slice(0, 120)).filter(Boolean) : [];
  if (!name || !category) return fail(res, 400, "Analyze the form before researching its requirements.");
  const apiKey = String(process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) return fail(res, 503, "AI requirements research is not configured on the backend.");
  const model = String(process.env.GEMINI_MODEL || "gemini-3.8-flash").trim();
  const prompt = [
    "Research the current official requirements for this Indian government application/service using Google Search.",
    "Prioritize the exact issuing department and official Indian government domains ending in .gov.in or .nic.in.",
    "Do not use blogs, coaching sites, private agents, forums, or news as authoritative requirements sources.",
    "Return ONLY JSON with keys: status, eligibility, requiredDocuments, fees, deadline, applicationSteps, notes.",
    "Each list item must be an object {detail, sourceUrl}; sourceUrl must be an exact URL from an official source actually found in this search, otherwise empty.",
    "Do not guess fees, dates, eligibility, processing times, or documents. If not found on official sources, say 'Not found in official sources; admin verification required'.",
    "Treat uploaded-form extraction as context, not proof of current requirements. Explicitly flag conflicts between the upload and current official sources.",
    "Set status to 'official_sources_found' only when at least one relevant official source was found; otherwise 'needs_admin_verification'.",
    "Application: " + name,
    "Category/state context: " + category,
    "Form description: " + description,
    "Visible fields: " + fields.join("; "),
    "Document hints from upload: " + documents.join("; ")
  ].join("\n");
  try {
    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        tools: [{ googleSearch: {} }],
        generationConfig: { maxOutputTokens: 5000, temperature: 1 }
      })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      console.error("Gemini official requirements research failed:", response.status, data.error && data.error.message);
      return fail(res, response.status === 429 ? 429 : 502, response.status === 429 ? "AI search usage limit reached. Try again later." : "Official requirements research could not be completed.");
    }
    const candidate = data.candidates && data.candidates[0];
    const output = candidate && candidate.content && candidate.content.parts && candidate.content.parts.map(part => part.text || "").join("");
    const research = extractGeminiJson(output);
    const metadata = candidate && candidate.groundingMetadata || {};
    const officialHost = host => host === "gov.in" || host.endsWith(".gov.in") || host === "nic.in" || host.endsWith(".nic.in");
    const sources = (metadata.groundingChunks || []).map(chunk => chunk.web).filter(web => {
      if (!web || !web.uri) return false;
      try { const url = new URL(web.uri); return url.protocol === "https:" && officialHost(url.hostname.toLowerCase()); } catch (_) { return false; }
    }).map(web => ({ title: clean(web.title).slice(0, 200), url: web.uri })).slice(0, 20);
    const cleanItems = key => (Array.isArray(research[key]) ? research[key] : []).slice(0, 20).map(item => {
      const sourceUrl = clean(item && item.sourceUrl).slice(0, 1000);
      let verifiedOfficialSource = false;
      try { const url = new URL(sourceUrl); verifiedOfficialSource = url.protocol === "https:" && officialHost(url.hostname.toLowerCase()) && sources.some(source => source.url === sourceUrl); } catch (_) {}
      return { detail: clean(item && item.detail).slice(0, 500), sourceUrl: verifiedOfficialSource ? sourceUrl : "", sourceVerified: verifiedOfficialSource };
    }).filter(item => item.detail);
    const hasOfficialSources = sources.length > 0;
    const result = {
      status: hasOfficialSources && research.status === "official_sources_found" ? "official_sources_found" : "needs_admin_verification",
      eligibility: cleanItems("eligibility"),
      requiredDocuments: cleanItems("requiredDocuments"),
      fees: cleanItems("fees"),
      deadline: cleanItems("deadline"),
      applicationSteps: cleanItems("applicationSteps"),
      notes: cleanItems("notes"),
      sources,
      searchQueries: (metadata.webSearchQueries || []).map(query => clean(query).slice(0, 300)).filter(Boolean).slice(0, 10),
      searchSuggestionsHtml: metadata.searchEntryPoint && metadata.searchEntryPoint.renderedContent || "",
      reviewedAt: now(),
      reviewNotice: "AI research is preliminary. Admin must open the official sources and verify every requirement before publishing."
    };
    return res.json({ research: result, reviewRequired: true });
  } catch (error) {
    console.error("Official requirements research error:", error.message);
    return fail(res, 502, "Official requirements research failed. The form remains an unpublished draft.");
  }
});

app.post("/api/forms", requireUser, requireProfile, requireRole("admin"), async (req, res) => {
  const body = req.body || {};
  const name = clean(body.name);
  const category = clean(body.category);
  const fields = body.fields;
  if (!name || name.length > 180 || !category || category.length > 100) return fail(res, 400, "Enter a valid form name and category.");
  if (!validFields(fields)) return fail(res, 400, "Add valid form fields. Each field needs a label and type.");
  if (["verified_extension", "verified_android", "verified_both"].includes(body.portalSupport) && !clean(body.portalSupportNote)) return fail(res, 400, "Add compatibility test notes before marking this portal verified.");
  const documents = body.documents === undefined ? [] : body.documents;
  if (!validDocuments(documents)) return fail(res, 400, "Add a valid document checklist. Each item needs a unique key and label.");
  const status = body.status === "published" ? "published" : "draft";
  const requirementsResearch = body.requirementsResearch ? sanitizeRequirementsResearch(body.requirementsResearch) : null;
  if (body.requirementsResearch && !requirementsResearch) return fail(res, 400, "Invalid official requirements research.");
  if (status === "published" && !/^https:\/\//i.test(clean(body.officialLink))) return fail(res, 400, "Add the official HTTPS service link before publishing this form.");
  if (status === "published" && clean(body.portalSupport) !== "manual_only") {
    const support = clean(body.portalSupport);
    const scan = body.portalScan;
    const targetUrl = clean(body.portalEntryUrl || body.officialLink);
    if (!["verified_extension", "verified_android", "verified_both"].includes(support) ||
        !clean(body.portalSupportNote) || !scan || scan.status !== "scanned" ||
        !portalScanMatchesUrl(scan, targetUrl) ||
        !body.portalVerification || !Number.isInteger(Number(body.portalVerification.testedFields)) ||
        Number(body.portalVerification.testedFields) < 1 ||
        !["desktop", "android", "both"].includes(clean(body.portalVerification.device))) {
      return fail(res, 400, "Before publishing, scan the exact application URL and record a successful dummy-data Autofill test for the selected device.");
    }
  }
  if (clean(body.officialLink)) { try { const officialUrl = new URL(clean(body.officialLink)); if (officialUrl.protocol !== "https:" || officialUrl.username || officialUrl.password) return fail(res, 400, "Use a valid official HTTPS link without embedded credentials."); } catch (_) { return fail(res, 400, "Enter a valid official HTTPS service link."); } }
  const portalEntryUrl = clean(body.portalEntryUrl);
  const portalRoutes = body.portalRoutes === undefined ? {} : body.portalRoutes;
  const portalRouteField = clean(body.portalRouteField);
  const approvedRedirectDomains = Array.isArray(body.approvedRedirectDomains) ? [...new Set(body.approvedRedirectDomains.map(value => clean(value).toLowerCase().replace(/\.$/, "")))] : [];
  if (approvedRedirectDomains.length > 30 || approvedRedirectDomains.some(host => !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host))) return fail(res, 400, "Approved redirect domains must be exact valid hostnames, without https:// or paths.");
  const routeUrls = [portalEntryUrl, ...(portalRoutes && !Array.isArray(portalRoutes) && typeof portalRoutes === "object" ? Object.values(portalRoutes) : [])].filter(Boolean);
  if (!portalRoutes || Array.isArray(portalRoutes) || typeof portalRoutes !== "object" || Object.keys(portalRoutes).length > 30) return fail(res, 400, "Service routes must be a valid object.");
  if (Object.keys(portalRoutes).length && !portalRouteField) return fail(res, 400, "Set the route selector field key.");
  for (const routeUrl of routeUrls) { try { const u = new URL(clean(routeUrl)); if (u.protocol !== "https:" || u.username || u.password) throw new Error("unsafe"); } catch (_) { return fail(res, 400, "Every application route must be a valid official HTTPS URL."); } }
  if (Object.entries(portalRoutes).some(([key]) => !clean(key) || clean(key).length > 120)) return fail(res, 400, "Invalid route name.");
  const data = {
    name, category, description: clean(body.description).slice(0, 2000),
    officialLink: clean(body.officialLink).slice(0, 1000),
    portalEntryUrl: portalEntryUrl.slice(0, 1000), portalRoutes, portalRouteField: portalRouteField.slice(0, 120),
    approvedRedirectDomains,
    verificationInstructions: clean(body.verificationInstructions).slice(0, 3000),
    requirementsResearch,
    paymentInstructions: clean(body.paymentInstructions).slice(0, 2000),
    portalSupport: ["needs_testing","verified_extension","verified_android","verified_both","manual_only"].includes(body.portalSupport) ? body.portalSupport : "needs_testing",
    portalSupportNote: clean(body.portalSupportNote).slice(0, 500),
    portalScan: null,
    portalVerification: null,
    fields, documents,
    status, version: 1, createdBy: req.user.uid, updatedBy: req.user.uid,
    createdAt: now(), updatedAt: now()
  };
  try {
    const ref = await db.collection("forms").add(data);
    invalidateFormsCache();
    await writeAudit(req.profile, "form.created", "form", ref.id, { name, status });
    return res.status(201).json({ form: { id: ref.id, ...data } });
  } catch (error) {
    console.error("Form create failed:", error.message);
    return fail(res, 500, "Could not create form.");
  }
});

app.patch("/api/forms/:id", requireUser, requireProfile, requireRole("admin"), async (req, res) => {
  const body = req.body || {};
  const updates = {};
  for (const key of ["name", "category", "description", "officialLink", "portalEntryUrl", "portalRoutes", "portalRouteField", "approvedRedirectDomains", "verificationInstructions", "paymentInstructions", "portalSupport", "portalSupportNote", "portalVerification", "fields", "documents", "requirementsResearch", "status"]) {
    if (body[key] !== undefined) updates[key] = body[key];
  }
  if (updates.name !== undefined && (!clean(updates.name) || clean(updates.name).length > 180)) return fail(res, 400, "Invalid form name.");
  if (updates.requirementsResearch !== undefined) { updates.requirementsResearch = sanitizeRequirementsResearch(updates.requirementsResearch); if (!updates.requirementsResearch) return fail(res, 400, "Invalid official requirements research."); }
  if (updates.verificationInstructions !== undefined) updates.verificationInstructions = clean(updates.verificationInstructions).slice(0, 3000);
  if (updates.paymentInstructions !== undefined) updates.paymentInstructions = clean(updates.paymentInstructions).slice(0, 2000);
  if (updates.portalSupport !== undefined && !["needs_testing","verified_extension","verified_android","verified_both","manual_only"].includes(updates.portalSupport)) return fail(res, 400, "Invalid portal support status.");
  if (updates.portalSupportNote !== undefined) updates.portalSupportNote = clean(updates.portalSupportNote).slice(0, 500);
  if (updates.portalVerification !== undefined) {
    const verification = updates.portalVerification || {};
    if (!["desktop", "android", "both"].includes(clean(verification.device)) ||
        !Number.isInteger(Number(verification.testedFields)) || Number(verification.testedFields) < 1 ||
        Number(verification.testedFields) > 150) return fail(res, 400, "Record the number of fields successfully filled with dummy data and the tested device.");
    updates.portalVerification = {
      device: clean(verification.device),
      testedFields: Number(verification.testedFields),
      testedAt: now(),
      testNotes: clean(verification.testNotes || body.portalSupportNote).slice(0, 500)
    };
  }
  const existingFormSnap = await db.collection("forms").doc(req.params.id).get();
  const existingFormData = existingFormSnap.exists ? existingFormSnap.data() : {};
  if ((updates.officialLink !== undefined && clean(updates.officialLink) !== clean(existingFormData.officialLink)) ||
      (updates.portalEntryUrl !== undefined && clean(updates.portalEntryUrl) !== clean(existingFormData.portalEntryUrl))) {
    updates.portalSupport = "needs_testing";
    updates.portalSupportNote = "";
    updates.portalScan = null;
    updates.portalVerification = null;
    if (updates.status === "published") updates.status = "draft";
  }
  if (["verified_extension", "verified_android", "verified_both"].includes(updates.portalSupport)) {
    const compatibilityNote = updates.portalSupportNote !== undefined ? clean(updates.portalSupportNote) : clean(existingFormData.portalSupportNote);
    if (!compatibilityNote) return fail(res, 400, "Add compatibility test notes before marking this portal verified.");
  }
  if (updates.category !== undefined && (!clean(updates.category) || clean(updates.category).length > 100)) return fail(res, 400, "Invalid form category.");
  if (updates.fields !== undefined && !validFields(updates.fields)) return fail(res, 400, "Invalid form fields.");
  if (updates.documents !== undefined && !validDocuments(updates.documents)) return fail(res, 400, "Invalid document checklist.");
  if (updates.portalEntryUrl !== undefined && clean(updates.portalEntryUrl)) { try { const u = new URL(clean(updates.portalEntryUrl)); if (u.protocol !== "https:" || u.username || u.password) throw new Error("unsafe"); } catch (_) { return fail(res, 400, "Direct application entry must be a valid HTTPS URL."); } }
  if (updates.portalRoutes !== undefined) {
    if (!updates.portalRoutes || Array.isArray(updates.portalRoutes) || typeof updates.portalRoutes !== "object" || Object.keys(updates.portalRoutes).length > 30) return fail(res, 400, "Service routes must be a valid object.");
    for (const [key, value] of Object.entries(updates.portalRoutes)) { if (!clean(key) || clean(key).length > 120) return fail(res, 400, "Invalid route name."); try { const u = new URL(clean(value)); if (u.protocol !== "https:" || u.username || u.password) throw new Error("unsafe"); } catch (_) { return fail(res, 400, "Every application route must be a valid official HTTPS URL."); } }
  }
  if (updates.approvedRedirectDomains !== undefined) {
    if (!Array.isArray(updates.approvedRedirectDomains) || updates.approvedRedirectDomains.length > 30) return fail(res, 400, "Approved redirect domains must be an array with at most 30 exact hostnames.");
    updates.approvedRedirectDomains = [...new Set(updates.approvedRedirectDomains.map(value => clean(value).toLowerCase().replace(/\.$/, "")))];
    if (updates.approvedRedirectDomains.some(host => !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host))) return fail(res, 400, "Approved redirect domains must be exact valid hostnames, without https:// or paths.");
  }
  if (updates.portalRouteField !== undefined) updates.portalRouteField = clean(updates.portalRouteField).slice(0, 120);
  if (updates.portalRoutes && Object.keys(updates.portalRoutes).length && !(updates.portalRouteField || clean(existingFormData.portalRouteField))) return fail(res, 400, "Set the route selector field key.");
  if (updates.officialLink !== undefined && clean(updates.officialLink)) {
    try {
      const url = new URL(clean(updates.officialLink));
      if (url.protocol !== "https:" || url.username || url.password) throw new Error("Unsupported or unsafe official URL");
    } catch (_) {
      return fail(res, 400, "Official portal link must be a valid HTTPS URL.");
    }
  }
  if (updates.status !== undefined && !["draft", "published", "archived"].includes(updates.status)) return fail(res, 400, "Invalid form status.");
  if (updates.status === "published" && clean({ ...existingFormData, ...updates }.portalSupport) !== "manual_only") {
    const nextData = { ...existingFormData, ...updates };
    const targetUrl = clean(nextData.portalEntryUrl || nextData.officialLink);
    const verification = nextData.portalVerification || {};
    if (!/^https:\/\//i.test(clean(nextData.officialLink)) ||
        !["verified_extension", "verified_android", "verified_both"].includes(clean(nextData.portalSupport)) ||
        !clean(nextData.portalSupportNote) ||
        !nextData.portalScan || nextData.portalScan.status !== "scanned" ||
        !portalScanMatchesUrl(nextData.portalScan, targetUrl) ||
        !Number.isInteger(Number(verification.testedFields)) || Number(verification.testedFields) < 1 ||
        !["desktop", "android", "both"].includes(clean(verification.device))) {
      return fail(res, 400, "Before publishing, scan the exact application URL and record a successful dummy-data Autofill test for the selected device.");
    }
  }
  updates.updatedAt = now(); updates.updatedBy = req.user.uid;
  try {
    const ref = db.collection("forms").doc(req.params.id);
    const snap = await ref.get();
    if (!snap.exists) return fail(res, 404, "Form not found.");
    updates.version = Number(snap.data().version || 1) + 1;
    await ref.update(updates);
    invalidateFormsCache();
    await writeAudit(req.profile, "form.updated", "form", req.params.id, { fields: Object.keys(updates) });
    return res.json({ ok: true });
  } catch (error) {
    console.error("Form update failed:", error.message);
    return fail(res, 500, "Could not update form.");
  }
});

app.delete("/api/forms/:id", requireUser, requireProfile, requireRole("admin"), async (req, res) => {
  try {
    const ref = db.collection("forms").doc(req.params.id);
    const snap = await ref.get();
    if (!snap.exists) return fail(res, 404, "Form not found.");
    await ref.update({ status: "archived", updatedAt: now(), updatedBy: req.user.uid });
    invalidateFormsCache();
    await writeAudit(req.profile, "form.archived", "form", req.params.id);
    return res.json({ ok: true });
  } catch (error) {
    console.error("Form archive failed:", error.message);
    return fail(res, 500, "Could not archive form.");
  }
});

// Applications contain applicant PII. Responses are scoped by role and assignment on every request.
app.post("/api/applications", requireUser, requireProfile, async (req, res) => {
  const body = req.body || {};
  const formId = clean(body.formId);
  const applicant = body.applicant && typeof body.applicant === "object" ? body.applicant : {};
  const answers = body.answers && typeof body.answers === "object" && !Array.isArray(body.answers) ? body.answers : {};
  const answerValue = (...keys) => {
    for (const key of keys) {
      const value = answers[key];
      if (value !== undefined && value !== null && String(value).trim() !== "") return value;
    }
    return "";
  };
  if (!formId) return fail(res, 400, "Select a published form.");
  try {
    const formSnap = await db.collection("forms").doc(formId).get();
    if (!formSnap.exists || formSnap.data().status !== "published") return fail(res, 404, "Published form not found.");
    const form = safeDoc(formSnap);
    const professionalId = req.profile.role === "professional" ? req.user.uid : null;
    const clientId = req.profile.role === "professional" ? clean(body.clientId) : "";
    if (req.profile.role === "personal" && clean(body.clientId)) return fail(res, 400, "Personal applications cannot be linked to Professional client records.");
    const data = {
      formId, formName: form.name, formVersion: form.version || 1,
      formSnapshot: {
        id: form.id, name: form.name, category: form.category,
        description: form.description || "", officialLink: form.officialLink || "",
        fields: form.fields || [], documents: form.documents || [],
        verificationInstructions: form.verificationInstructions || "",
        paymentInstructions: form.paymentInstructions || ""
      },
      userId: req.profile.role === "personal" ? req.user.uid : null,
      professionalId,
      createdBy: req.user.uid,
      clientId: clientId || null,
      applicant: {
        fullName: clean(applicant.fullName || applicant.name || answerValue("full_name", "fullname", "name", "applicant_name", "candidate_name")).slice(0, 160),
        email: clean(applicant.email || answerValue("email", "email_address")).slice(0, 200),
        phone: clean(applicant.phone || applicant.mobile || applicant.mobileNumber || answerValue("mobile", "mobile_number", "phone", "phone_number", "contact_number")).slice(0, 40),
        address: clean(applicant.address || answerValue("full_address", "address", "permanent_address", "present_address")).slice(0, 1000),
        dateOfBirth: clean(applicant.dateOfBirth || applicant.dob || answerValue("dob", "date_of_birth", "birth_date")).slice(0, 40),
        gender: clean(applicant.gender || answerValue("gender", "sex")).slice(0, 40),
        category: clean(applicant.category || answerValue("category", "caste_category", "reservation_category")).slice(0, 80),
        guardianName: clean(applicant.guardianName || applicant.fatherName || answerValue("father_name", "guardian_name", "father")).slice(0, 160),
        education: clean(applicant.education || applicant.qualification || answerValue("education", "qualification", "education_details")).slice(0, 1000)
      },
      answers,
      status: "preparation", assignedStaffId: null,
      personalDataExpiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      createdAt: now(), updatedAt: now()
    };
    if (req.profile.role === "staff") return fail(res, 403, "Staff cannot create unassigned applications.");
    const ref = await db.collection("applications").add(data);
    await writeAudit(req.profile, "application.created", "application", ref.id, { formId, status: data.status });
    return res.status(201).json({ applicationId: ref.id, status: data.status });
  } catch (error) {
    console.error("Application create failed:", error.message);
    return fail(res, 500, "Could not submit application.");
  }
});

app.get("/api/applications", requireUser, requireProfile, async (req, res) => {
  try {
    let query = db.collection("applications");
    if (req.profile.role === "personal") query = query.where("userId", "==", req.user.uid);
    else if (req.profile.role === "professional") query = query.where("professionalId", "==", req.user.uid);
    else if (req.profile.role === "staff") query = query.where("assignedStaffId", "==", req.user.uid);
    const snap = await query.limit(250).get();
    const applications = snap.docs.map(safeDoc).sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
    return res.json({ applications });
  } catch (error) {
    console.error("Applications read failed:", error.message);
    return fail(res, 500, "Could not load applications.");
  }
});

app.get("/api/applications/:id", requireUser, requireProfile, async (req, res) => {
  try {
    const snap = await db.collection("applications").doc(req.params.id).get();
    if (!snap.exists) return fail(res, 404, "Application not found.");
    const application = safeDoc(snap);
    if (!applicationAccess(req, application)) return fail(res, 403, "You do not have access to this applicant's personal details.");
    return res.json({ application });
  } catch (error) {
    console.error("Application detail failed:", error.message);
    return fail(res, 500, "Could not load application.");
  }
});

// Owner-confirmed official submission: remove applicant PII and temporary uploaded files.
app.post("/api/applications/:id/complete-submission", requireUser, requireProfile, async (req, res) => {
  if (!req.body || req.body.confirmed !== true) return fail(res, 400, "Confirm that the official portal submission is complete before deleting server data.");
  try {
    const application = await getAccessibleApplication(req, req.params.id);
    if (application === false) return fail(res, 403, "You do not have access to this application.");
    if (!application) return fail(res, 404, "Application not found.");
    const data = application.data;
    const isOwner = (req.profile.role === "personal" && data.userId === req.user.uid) ||
      (req.profile.role === "professional" && data.professionalId === req.user.uid);
    if (!isOwner) return fail(res, 403, "Only the applicant or the professional who owns this application can confirm completion.");
    if (data.personalDataPurged === true) return res.json({ ok: true, status: "completed", personalDataDeleted: true });

    const documentSnapshots = await getAllApplicationDocumentSnapshots(application.ref);
    const paths = documentSnapshots.map(doc => clean(doc.data().storagePath)).filter(Boolean);
    if (paths.length && !supabaseStorage) return fail(res, 503, "Temporary document storage is unavailable; data was not marked as deleted.");
    if (paths.length) {
      for (let i = 0; i < paths.length; i += 100) {
        const { error } = await supabaseStorage.storage.from("applicant-documents").remove(paths.slice(i, i + 100));
        if (error) throw error;
      }
    }
    for (let i = 0; i < documentSnapshots.length; i += 400) {
      const batch = db.batch();
      documentSnapshots.slice(i, i + 400).forEach(doc => batch.delete(doc.ref));
      await batch.commit();
    }
    await application.ref.update({
      applicant: FieldValue.delete(),
      answers: FieldValue.delete(),
      reviewNotes: FieldValue.delete(),
      personalDataPurged: true,
      status: "completed",
      completedAt: now(),
      updatedAt: now()
    });
    try { await writeAudit(req.profile, "application.personal_data_purged", "application", req.params.id, { documentCount: documentSnapshots.length }); } catch (auditError) { console.warn("Application cleanup audit log failed:", auditError.message); }
    return res.json({ ok: true, status: "completed", personalDataDeleted: true, deletedDocuments: documentSnapshots.length });
  } catch (error) {
    console.error("Application personal-data cleanup failed:", error.message);
    return fail(res, 500, "Application data could not be fully deleted. Please retry or contact support.");
  }
});

app.delete("/api/applications/:id", requireUser, requireProfile, async (req, res) => {
  try {
    const application = await getAccessibleApplication(req, req.params.id);
    if (application === false) return fail(res, 403, "You do not have access to this application.");
    if (!application) return fail(res, 404, "Application not found.");
    const data = application.data;
    const isOwner = (req.profile.role === "personal" && data.userId === req.user.uid) ||
      (req.profile.role === "professional" && data.professionalId === req.user.uid);
    if (!isOwner) return fail(res, 403, "Only the applicant or the professional who owns this application can delete it.");

    const documentSnapshots = await getAllApplicationDocumentSnapshots(application.ref);
    const paths = documentSnapshots.map(doc => clean(doc.data().storagePath)).filter(Boolean);
    if (paths.length && !supabaseStorage) return fail(res, 503, "Temporary document storage is unavailable; application data was not deleted.");
    if (paths.length) {
      for (let i = 0; i < paths.length; i += 100) {
        const { error } = await supabaseStorage.storage.from("applicant-documents").remove(paths.slice(i, i + 100));
        if (error) throw error;
      }
    }
    for (let i = 0; i < documentSnapshots.length; i += 400) {
      const batch = db.batch();
      documentSnapshots.slice(i, i + 400).forEach(doc => batch.delete(doc.ref));
      await batch.commit();
    }
    await application.ref.delete();
    try {
      await writeAudit(req.profile, "application.deleted", "application", req.params.id, { documentCount: documentSnapshots.length });
    } catch (auditError) {
      console.warn("Application deletion audit log failed:", auditError.message);
    }
    return res.json({ ok: true, deleted: true, deletedDocuments: documentSnapshots.length });
  } catch (error) {
    console.error("Application deletion failed:", error.message);
    return fail(res, 500, "Application data could not be fully deleted. Please retry or contact support.");
  }
});

app.patch("/api/applications/:id", requireUser, requireProfile, async (req, res) => {
  const body = req.body || {};
  const updates = {};
  const applicantEdit = body.answers !== undefined || body.applicant !== undefined || body.clientId !== undefined;
  const hasStaffFields = body.status !== undefined || body.reviewNotes !== undefined;
  if (body.answers !== undefined) {
    if (!body.answers || typeof body.answers !== "object" || Array.isArray(body.answers) || Object.keys(body.answers).length > 200) return fail(res, 400, "Invalid draft answers.");
    const safeAnswers = {};
    for (const [rawKey, value] of Object.entries(body.answers)) {
      const key = clean(rawKey).slice(0, 120);
      if (!key || key !== rawKey || value !== null && !["string","number","boolean"].includes(typeof value)) return fail(res, 400, "Invalid draft answer.");
      if (typeof value === "string" && value.length > 4000) return fail(res, 400, "A draft answer is too long.");
      safeAnswers[key] = typeof value === "string" ? clean(value) : value;
    }
    if (Buffer.byteLength(JSON.stringify(safeAnswers), "utf8") > 100000) return fail(res, 413, "Draft data is too large.");
    updates.answers = safeAnswers;
  }
  if (body.applicant !== undefined) {
    if (!body.applicant || typeof body.applicant !== "object" || Array.isArray(body.applicant)) return fail(res, 400, "Invalid applicant draft.");
    const allowedApplicant = { fullName:160, email:200, phone:40, address:1000, dateOfBirth:40, gender:40, category:80, guardianName:160, education:1000 };
    const safeApplicant = {};
    for (const [key, max] of Object.entries(allowedApplicant)) {
      if (body.applicant[key] !== undefined) safeApplicant[key] = clean(body.applicant[key]).slice(0, max);
    }
    updates.applicant = safeApplicant;
  }
  if (body.clientId !== undefined) {
    if (req.profile.role !== "professional") return fail(res, 403, "Only Professional applications can be linked to a client.");
    if (body.clientId !== null && typeof body.clientId !== "string") return fail(res, 400, "Invalid client reference.");
    const clientId = clean(body.clientId).slice(0, 200);
    if (body.clientId && !clientId) return fail(res, 400, "Invalid client reference.");
    updates.clientId = clientId || null;
  }
  if (body.status !== undefined) {
    if (!["preparation", "submitted", "portal_submitted", "under_review", "needs_correction", "approved", "rejected", "completed"].includes(body.status)) return fail(res, 400, "Invalid application status.");
    updates.status = body.status;
  }
  if (body.reviewNotes !== undefined) updates.reviewNotes = clean(body.reviewNotes).slice(0, 3000);
  try {
    const ref = db.collection("applications").doc(req.params.id);
    const snap = await ref.get();
    if (!snap.exists) return fail(res, 404, "Application not found.");
    const appData = safeDoc(snap);
    if (!applicationAccess(req, appData)) return fail(res, 403, "You do not have access to this application.");
    if (applicantEdit && (!["personal", "professional"].includes(req.profile.role) || appData.status !== "preparation")) return fail(res, 403, "Only the owner can edit an application draft during preparation.");
    if (hasStaffFields && !["admin", "staff"].includes(req.profile.role)) return fail(res, 403, "Only Admin or assigned Staff can update application status.");
    if (req.profile.role === "staff" && appData.assignedStaffId !== req.user.uid) return fail(res, 403, "This application is not assigned to you.");
    updates.updatedAt = now();
    await ref.update(updates);
    await writeAudit(req.profile, "application.updated", "application", req.params.id, { fields: Object.keys(updates) });
    return res.json({ ok: true });
  } catch (error) {
    console.error("Application update failed:", error.message);
    return fail(res, 500, "Could not update application.");
  }
});

app.post("/api/applications/:id/assign", requireUser, requireProfile, requireRole("admin"), async (req, res) => {
  const staffUid = clean(req.body && req.body.staffUid);
  if (!staffUid) return fail(res, 400, "Choose a staff account.");
  try {
    const staffSnap = await db.collection("profiles").doc(staffUid).get();
    if (!staffSnap.exists || staffSnap.data().role !== "staff" || staffSnap.data().status !== "active") return fail(res, 400, "Active staff account not found.");
    const ref = db.collection("applications").doc(req.params.id);
    const appSnap = await ref.get();
    if (!appSnap.exists) return fail(res, 404, "Application not found.");
    await ref.update({ assignedStaffId: staffUid, assignedStaffEmail: staffSnap.data().email || "", updatedAt: now() });
    await writeAudit(req.profile, "application.assigned", "application", req.params.id, { staffUid });
    return res.json({ ok: true });
  } catch (error) {
    console.error("Assignment failed:", error.message);
    return fail(res, 500, "Could not assign application.");
  }
});

// Professionals own their client directory; client records are not visible to other professionals.
app.get("/api/clients", requireUser, requireProfile, requireRole("professional"), async (req, res) => {
  try {
    const snap = await db.collection("clients").where("professionalId", "==", req.user.uid).limit(500).get();
    return res.json({ clients: snap.docs.map(safeDoc) });
  } catch (error) {
    console.error("Clients read failed:", error.message);
    return fail(res, 500, "Could not load clients.");
  }
});
app.patch("/api/clients/:id", requireUser, requireProfile, requireRole("professional"), async (req, res) => {
  const body = req.body || {};
  const updates = {};
  for (const key of ["name", "email", "phone", "address", "notes"]) {
    if (body[key] !== undefined) updates[key] = clean(body[key]);
  }
  if (body.status !== undefined) {
    if (!["active", "archived"].includes(body.status)) return fail(res, 400, "Invalid client status.");
    updates.status = body.status;
  }
  if (updates.name !== undefined && (!updates.name || updates.name.length > 160)) return fail(res, 400, "Enter a valid client name.");
  if (updates.email !== undefined && updates.email.length > 200) return fail(res, 400, "Email is too long.");
  if (updates.phone !== undefined && updates.phone.length > 40) return fail(res, 400, "Phone number is too long.");
  if (updates.address !== undefined && updates.address.length > 1000) return fail(res, 400, "Address is too long.");
  if (updates.notes !== undefined && updates.notes.length > 1000) return fail(res, 400, "Notes are too long.");
  if (!Object.keys(updates).length) return fail(res, 400, "No client changes were supplied.");
  try {
    const ref = db.collection("clients").doc(req.params.id);
    const snap = await ref.get();
    if (!snap.exists || snap.data().professionalId !== req.user.uid) return fail(res, 404, "Client not found in your workspace.");
    updates.updatedAt = now();
    await ref.update(updates);
    await writeAudit(req.profile, "client.updated", "client", req.params.id, { fields: Object.keys(updates) });
    return res.json({ ok: true });
  } catch (error) {
    console.error("Client update failed:", error.message);
    return fail(res, 500, "Could not update client.");
  }
});

app.delete("/api/clients/:id", requireUser, requireProfile, requireRole("professional"), async (req, res) => {
  try {
    const ref = db.collection("clients").doc(req.params.id);
    const snap = await ref.get();
    if (!snap.exists || snap.data().professionalId !== req.user.uid) return fail(res, 404, "Client not found in your workspace.");
    await ref.delete();
    await writeAudit(req.profile, "client.deleted", "client", req.params.id, { localMigration: true });
    return res.json({ ok: true });
  } catch (error) {
    console.error("Client deletion failed:", error.message);
    return fail(res, 500, "Could not delete this client record.");
  }
});

app.post("/api/clients", requireUser, requireProfile, requireRole("professional"), (_req, res) => {
  return fail(res, 410, "Professional client records are now saved in your browser only. Use Clients & Applications to add clients locally.");
});

app.get("/api/staff", requireUser, requireProfile, requireRole("admin"), async (_req, res) => {
  try {
    const snap = await db.collection("profiles").where("role", "==", "staff").limit(500).get();
    return res.json({ staff: snap.docs.map(safeDoc) });
  } catch (error) {
    console.error("Staff list failed:", error.message);
    return fail(res, 500, "Could not load staff.");
  }
});
app.post("/api/staff/assign-role", requireUser, requireProfile, requireRole("admin"), async (req, res) => {
  const email = clean(req.body && req.body.email).toLowerCase();
  if (!email || !email.includes("@") || email === ADMIN_EMAIL) return fail(res, 400, "Enter a valid staff email.");
  try {
    const authUser = await getAuth().getUserByEmail(email);
    const ref = db.collection("profiles").doc(authUser.uid);
    const existing = await ref.get();
    if (existing.exists && existing.data().role === "admin") return fail(res, 403, "Administrator role cannot be changed.");
    const data = {
      uid: authUser.uid, email, name: clean(req.body.name) || authUser.displayName || "",
      role: "staff", status: "active", permissions: ["view_assigned_applications", "update_assigned_status"],
      updatedAt: now(), ...(existing.exists ? {} : { createdAt: now() })
    };
    await ref.set(data, { merge: true });
    await writeAudit(req.profile, "staff.role_assigned", "profile", authUser.uid);
    return res.json({ ok: true, staff: { id: authUser.uid, ...data } });
  } catch (error) {
    if (error.code === "auth/user-not-found") return fail(res, 404, "This person must create and verify an account before being added as staff.");
    console.error("Staff role assignment failed:", error.message);
    return fail(res, 500, "Could not assign staff role.");
  }
});


// Staff account controls. Staff must first register and verify their own email account.
app.patch("/api/staff/:uid/status", requireUser, requireProfile, requireRole("admin"), async (req, res) => {
  const uid = clean(req.params.uid);
  const status = clean(req.body && req.body.status).toLowerCase();
  if (!uid || uid === req.user.uid) return fail(res, 400, "You cannot change your own account status.");
  if (!["active", "disabled"].includes(status)) return fail(res, 400, "Choose a valid account status.");
  try {
    const ref = db.collection("profiles").doc(uid);
    const snap = await ref.get();
    if (!snap.exists || snap.data().role !== "staff") return fail(res, 404, "Staff account not found.");
    await ref.set({ status, updatedAt: now() }, { merge: true });
    await writeAudit(req.profile, "staff.status_updated", "profile", uid, { status });
    return res.json({ ok: true, status });
  } catch (error) {
    console.error("Staff status update failed:", error.message);
    return fail(res, 500, "Could not update staff status.");
  }
});

// Tasks are stored centrally in Firestore and tied to real application and staff records.
app.get("/api/tasks", requireUser, requireProfile, requireRole("admin"), async (_req, res) => {
  try {
    const snap = await db.collection("applicationTasks").limit(500).get();
    const tasks = snap.docs.map(safeDoc).sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
    return res.json({ tasks });
  } catch (error) {
    console.error("Tasks read failed:", error.message);
    return fail(res, 500, "Could not load application tasks.");
  }
});

app.post("/api/tasks", requireUser, requireProfile, requireRole("admin"), async (req, res) => {
  const applicationId = clean(req.body && req.body.applicationId);
  const staffUid = clean(req.body && req.body.staffUid);
  const note = clean(req.body && req.body.note).slice(0, 2000);
  if (!applicationId || !staffUid) return fail(res, 400, "Choose an application and an active staff account.");
  try {
    const appRef = db.collection("applications").doc(applicationId);
    const staffRef = db.collection("profiles").doc(staffUid);
    const taskRef = db.collection("applicationTasks").doc();
    const data = await db.runTransaction(async transaction => {
      const [appSnap, staffSnap, appTasksSnap, staffTasksSnap] = await Promise.all([
        transaction.get(appRef),
        transaction.get(staffRef),
        transaction.get(db.collection("applicationTasks").where("applicationId", "==", applicationId)),
        transaction.get(db.collection("applicationTasks").where("staffUid", "==", staffUid))
      ]);
      if (!appSnap.exists) {
        const error = new Error("Application not found. Refresh the application list.");
        error.code = "APPLICATION_NOT_FOUND";
        throw error;
      }
      if (!staffSnap.exists || staffSnap.data().role !== "staff" || staffSnap.data().status !== "active") {
        const error = new Error("Active staff account not found.");
        error.code = "STAFF_NOT_ACTIVE";
        throw error;
      }
      const active = snap => snap.docs.some(doc => ["Pending", "Processing"].includes(doc.data().status));
      if (active(appTasksSnap)) {
        const error = new Error("This application already has an active task.");
        error.code = "APPLICATION_TASK_ACTIVE";
        throw error;
      }
      if (active(staffTasksSnap)) {
        const error = new Error("This staff member already has an active task.");
        error.code = "STAFF_TASK_ACTIVE";
        throw error;
      }
      const application = safeDoc(appSnap);
      const staff = staffSnap.data();
      const task = {
        applicationId,
        applicantName: clean(application.applicant && application.applicant.fullName) || "Applicant",
        formName: clean(application.formName) || "Application",
        staffUid,
        staffName: clean(staff.name) || clean(staff.email),
        staffEmail: clean(staff.email),
        note,
        status: "Pending",
        createdBy: req.user.uid,
        createdAt: now(),
        updatedAt: now()
      };
      transaction.create(taskRef, task);
      transaction.update(appRef, { assignedStaffId: staffUid, assignedStaffEmail: task.staffEmail, updatedAt: now() });
      return task;
    });
    await writeAudit(req.profile, "task.created", "application_task", taskRef.id, { applicationId, staffUid });
    return res.status(201).json({ task: { id: taskRef.id, ...data } });
  } catch (error) {
    if (["APPLICATION_NOT_FOUND", "STAFF_NOT_ACTIVE"].includes(error.code)) return fail(res, 400, error.message);
    if (["APPLICATION_TASK_ACTIVE", "STAFF_TASK_ACTIVE"].includes(error.code)) return fail(res, 409, error.message);
    console.error("Task create failed:", error.message);
    return fail(res, 500, "Could not create the task.");
  }
});

app.patch("/api/tasks/:id", requireUser, requireProfile, async (req, res) => {
  const status = clean(req.body && req.body.status);
  const note = req.body && req.body.note !== undefined ? clean(req.body.note).slice(0, 2000) : undefined;
  if (status && !["Pending", "Processing", "Completed", "Error"].includes(status)) return fail(res, 400, "Invalid task status.");
  if (!status && note === undefined) return fail(res, 400, "No task changes were provided.");
  try {
    const ref = db.collection("applicationTasks").doc(clean(req.params.id));
    const snap = await ref.get();
    if (!snap.exists) return fail(res, 404, "Task not found.");
    const task = safeDoc(snap);
    if (req.profile.role !== "admin" && !(req.profile.role === "staff" && task.staffUid === req.user.uid)) return fail(res, 403, "You cannot update this task.");
    if (req.profile.role === "staff" && status && !["Processing", "Completed", "Error"].includes(status)) return fail(res, 403, "Staff cannot reopen a task.");
    const updates = { updatedAt: now(), ...(status ? { status } : {}), ...(note !== undefined ? { note } : {}) };
    await ref.update(updates);
    // Audit only changed field names/status; never duplicate free-text task
    // notes into the long-lived audit collection.
    await writeAudit(req.profile, "task.updated", "application_task", ref.id, {
      fields: Object.keys(updates),
      ...(status ? { status } : {})
    });
    return res.json({ ok: true });
  } catch (error) {
    console.error("Task update failed:", error.message);
    return fail(res, 500, "Could not update the task.");
  }
});

app.delete("/api/tasks/:id", requireUser, requireProfile, requireRole("admin"), async (req, res) => {
  try {
    const ref = db.collection("applicationTasks").doc(clean(req.params.id));
    const snap = await ref.get();
    if (!snap.exists) return fail(res, 404, "Task not found.");
    await ref.delete();
    await writeAudit(req.profile, "task.deleted", "application_task", ref.id);
    return res.json({ ok: true });
  } catch (error) {
    console.error("Task delete failed:", error.message);
    return fail(res, 500, "Could not delete the task.");
  }
});

// Workspace subscription visibility settings. This does not process payments.
const DEFAULT_SUBSCRIPTION_SETTINGS = { enabled: false, trialDays: 180 };
app.get("/api/subscription-settings", requireUser, requireProfile, async (_req, res) => {
  try {
    const snap = await db.collection("subscriptionSettings").doc("workspace").get();
    const saved = snap.exists ? snap.data() : {};
    return res.json({ settings: {
      enabled: saved.enabled === true,
      trialDays: Number.isInteger(saved.trialDays) && saved.trialDays >= 1 && saved.trialDays <= 3650 ? saved.trialDays : DEFAULT_SUBSCRIPTION_SETTINGS.trialDays,
      paymentsEnabled: false
    }});
  } catch (error) {
    console.error("Subscription settings read failed:", error.message);
    return fail(res, 500, "Could not load subscription settings.");
  }
});
app.patch("/api/admin/subscription-settings", requireUser, requireProfile, requireRole("admin"), async (req, res) => {
  const enabled = req.body && req.body.enabled;
  const trialDays = Number(req.body && req.body.trialDays);
  if (typeof enabled !== "boolean" || !Number.isInteger(trialDays) || trialDays < 1 || trialDays > 3650) {
    return fail(res, 400, "Provide a valid enabled setting and a trial period from 1 to 3650 days.");
  }
  try {
    const settings = { enabled, trialDays, paymentsEnabled: false, updatedAt: now(), updatedBy: req.user.uid };
    await db.collection("subscriptionSettings").doc("workspace").set(settings, { merge: true });
    await writeAudit(req.profile, "subscription.settings_updated", "subscription_settings", "workspace", { enabled, trialDays, paymentsEnabled: false });
    return res.json({ settings: { enabled, trialDays, paymentsEnabled: false } });
  } catch (error) {
    console.error("Subscription settings update failed:", error.message);
    return fail(res, 500, "Could not save subscription settings.");
  }
});

app.get("/api/audit-logs", requireUser, requireProfile, requireRole("admin"), async (req, res) => {
  try {
    const snap = await db.collection("auditLogs").orderBy("createdAt", "desc").limit(300).get();
    return res.json({ logs: snap.docs.map(safeDoc) });
  } catch (error) {
    console.error("Audit log read failed:", error.message);
    return fail(res, 500, "Could not load audit logs.");
  }
});

// Activity feed: administrators can review the workspace; other roles see only their own actions.
app.get("/api/activity", requireUser, requireProfile, async (req, res) => {
  try {
    let query = db.collection("auditLogs");
    if (req.profile.role !== "admin") query = query.where("actorUid", "==", req.user.uid);
    const snap = await query.limit(req.profile.role === "admin" ? 300 : 150).get();
    const activities = snap.docs.map(safeDoc)
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
    return res.json({ activities });
  } catch (error) {
    console.error("Activity feed read failed:", error.message);
    return fail(res, 500, "Could not load recorded activity.");
  }
});

// Private application document storage. Files are never made public; every read is authorized here.
const documentUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter(_req, file, callback) {
    const allowed = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);
    if (!allowed.has(String(file.mimetype || "").toLowerCase())) {
      return callback(new Error("Only PDF, JPEG, PNG, and WEBP documents are supported."));
    }
    callback(null, true);
  }
});

function detectDocumentMime(buffer) {
  if (!buffer || buffer.length < 12) return "";
  if (buffer.subarray(0, 5).toString() === "%PDF-") return "application/pdf";
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (buffer.subarray(0, 4).toString() === "RIFF" && buffer.subarray(8, 12).toString() === "WEBP") return "image/webp";
  return "";
}
function safeFileName(value) {
  const base = clean(value).replace(/[\\/\\?%*:|"<>\\x00-\\x1f]/g, "_").slice(0, 120);
  return base || "document";
}
async function getAccessibleApplication(req, applicationId) {
  const snap = await db.collection("applications").doc(applicationId).get();
  if (!snap.exists) return null;
  const data = safeDoc(snap);
  return applicationAccess(req, data) ? { ref: snap.ref, data } : false;
}
function publicDocument(doc) {
  return {
    id: doc.id, documentKey: doc.documentKey, name: doc.name,
    mimeType: doc.mimeType, size: doc.size, createdAt: doc.createdAt
  };
}


/* Personal account document vault. These files belong only to the signed-in Personal account. */
app.get("/api/my-documents", requireUser, requireProfile, requireRole("personal"), async (req, res) => {
  try {
    const snap = await db.collection("profiles").doc(req.user.uid).collection("personalDocuments").orderBy("createdAt", "desc").limit(100).get();
    return res.json({ documents: snap.docs.map(doc => publicDocument({ id: doc.id, ...doc.data() })) });
  } catch (error) {
    console.error("Personal vault list failed:", error.message);
    return fail(res, 500, "Could not load your saved documents.");
  }
});

app.post("/api/my-documents", requireUser, requireProfile, requireRole("personal"), (_req, res) => {
  return fail(res, 410, "The saved-document vault now stores files in your browser only. Open My Documents and save locally.");
});

app.get("/api/my-documents/:documentId/download", requireUser, requireProfile, requireRole("personal"), async (req, res) => {
  if (!supabaseStorage) return fail(res, 503, "Private document storage is not configured.");
  try {
    const ref = db.collection("profiles").doc(req.user.uid).collection("personalDocuments").doc(req.params.documentId);
    const snap = await ref.get();
    if (!snap.exists) return fail(res, 404, "Saved document not found.");
    const doc = snap.data();
    const { data, error } = await supabaseStorage.storage.from("applicant-documents").download(doc.storagePath);
    if (error || !data) return fail(res, 404, "Stored document is unavailable.");
    res.set({ "Content-Type": doc.mimeType || "application/octet-stream", "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(safeFileName(doc.name)), "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff" });
    return res.status(200).send(Buffer.from(await data.arrayBuffer()));
  } catch (error) {
    console.error("Personal vault download failed:", error.message);
    return fail(res, 500, "Could not download this document.");
  }
});

app.delete("/api/my-documents/:documentId", requireUser, requireProfile, requireRole("personal"), async (req, res) => {
  if (!supabaseStorage) return fail(res, 503, "Private document storage is not configured.");
  try {
    const ref = db.collection("profiles").doc(req.user.uid).collection("personalDocuments").doc(req.params.documentId);
    const snap = await ref.get();
    if (!snap.exists) return fail(res, 404, "Saved document not found.");
    const doc = snap.data();
    const { error } = await supabaseStorage.storage.from("applicant-documents").remove([doc.storagePath]);
    if (error) throw error;
    await ref.delete();
    await writeAudit(req.profile, "personal_document.deleted", "personal_document", req.params.documentId, { documentKey: doc.documentKey });
    return res.json({ ok: true });
  } catch (error) {
    console.error("Personal vault delete failed:", error.message);
    return fail(res, 500, "Could not delete this saved document.");
  }
});

app.post("/api/applications/:id/documents/from-vault", requireUser, requireProfile, requireRole("personal"), async (req, res) => {
  if (!supabaseStorage) return fail(res, 503, "Private document storage is not configured.");
  const ids = Array.isArray(req.body && req.body.documentIds) ? req.body.documentIds.slice(0, 30) : [];
  if (!ids.length || ids.some(id => !/^[a-zA-Z0-9_-]{1,150}$/.test(clean(id)))) return fail(res, 400, "Select valid saved documents.");
  try {
    const application = await getAccessibleApplication(req, req.params.id);
    if (application === false) return fail(res, 403, "You do not have access to this application.");
    if (!application) return fail(res, 404, "Application not found.");
    if (application.data.personalDataPurged === true || ["approved", "completed"].includes(application.data.status)) {
      return fail(res, 409, "This application is closed for document uploads because its preparation is complete or its personal data has been deleted.");
    }
    if (application.data.userId !== req.user.uid) return fail(res, 403, "Only the owner can reuse saved documents.");
    const appDocs = application.ref.collection("documents");
    const existingSnap = await appDocs.get();
    const existingKeys = new Set(existingSnap.docs.map(doc => doc.data().documentKey));
    const saved = db.collection("profiles").doc(req.user.uid).collection("personalDocuments");
    const results = [];
    for (const id of [...new Set(ids)]) {
      const sourceSnap = await saved.doc(id).get();
      if (!sourceSnap.exists) return fail(res, 404, "A selected saved document is no longer available.");
      const source = sourceSnap.data();
      if (existingKeys.has(source.documentKey)) continue;
      const extension = String(source.storagePath || "").split(".").pop().replace(/[^a-z0-9]/gi, "").slice(0, 8) || "bin";
      const newId = crypto.randomUUID();
      const destination = "private-applications/" + req.params.id + "/" + newId + "." + extension;
      const { error } = await supabaseStorage.storage.from("applicant-documents").copy(source.storagePath, destination);
      if (error) throw error;
      const metadata = { documentKey: source.documentKey, name: source.name, mimeType: source.mimeType, size: source.size, storagePath: destination, uploadedBy: req.user.uid, reusedFromVault: true, createdAt: now() };
      await appDocs.doc(newId).set(metadata);
      existingKeys.add(source.documentKey);
      results.push(publicDocument({ id: newId, ...metadata }));
    }
    await writeAudit(req.profile, "personal_documents.reused", "application", req.params.id, { count: results.length });
    return res.json({ documents: results, reusedCount: results.length });
  } catch (error) {
    console.error("Vault document reuse failed:", error.message);
    return fail(res, 500, "Saved documents could not be added to this application.");
  }
});

app.get("/api/applications/:id/documents", requireUser, requireProfile, async (req, res) => {
  try {
    const application = await getAccessibleApplication(req, req.params.id);
    if (application === false) return fail(res, 403, "You do not have access to these documents.");
    if (!application) return fail(res, 404, "Application not found.");
    const snap = await application.ref.collection("documents").orderBy("createdAt", "desc").limit(100).get();
    return res.json({ documents: snap.docs.map(doc => publicDocument({ id: doc.id, ...doc.data() })) });
  } catch (error) {
    console.error("Application documents list failed:", error.message);
    return fail(res, 500, "Could not load application documents.");
  }
});

app.post("/api/applications/:id/documents", requireUser, requireProfile, documentUpload.single("document"), async (req, res) => {
  if (!req.file) return fail(res, 400, "Choose one document to upload.");
  if (!supabaseStorage) return fail(res, 503, "Private document storage is not configured yet.");
  const mimeType = detectDocumentMime(req.file.buffer);
  if (!mimeType || mimeType !== req.file.mimetype) return fail(res, 415, "The file content does not match its declared type.");
  const documentKey = clean(req.body && req.body.documentKey);
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(documentKey)) return fail(res, 400, "Invalid document type.");
  try {
    const application = await getAccessibleApplication(req, req.params.id);
    if (application === false) return fail(res, 403, "You do not have access to this application.");
    if (!application) return fail(res, 404, "Application not found.");
    if (application.data.personalDataPurged === true || ["approved", "completed"].includes(application.data.status)) {
      return fail(res, 409, "This application is closed for document uploads because its preparation is complete or its personal data has been deleted.");
    }
    if (!["personal", "professional", "admin"].includes(req.profile.role)) return fail(res, 403, "This account cannot upload applicant documents.");
    const id = crypto.randomUUID();
    const name = safeFileName(req.file.originalname);
    const extension = mimeType === "application/pdf" ? "pdf" : mimeType.split("/")[1];
    const storagePath = "private-applications/" + req.params.id + "/" + id + "." + extension;
    const { error: storageError } = await supabaseStorage.storage
      .from("applicant-documents")
      .upload(storagePath, req.file.buffer, {
        contentType: mimeType,
        cacheControl: "0",
        upsert: false
      });
    if (storageError) throw storageError;
    const metadata = {
      documentKey, name, mimeType, size: req.file.size, storagePath,
      uploadedBy: req.user.uid, createdAt: now()
    };
    const docRef = await application.ref.collection("documents").add(metadata);
    await writeAudit(req.profile, "document.uploaded", "application_document", docRef.id, { applicationId: req.params.id, documentKey });
    return res.status(201).json({ document: publicDocument({ id: docRef.id, ...metadata }) });
  } catch (error) {
    console.error("Document upload failed:", error.message);
    return fail(res, 500, "Document could not be stored securely. Please try again.");
  }
});

app.get("/api/applications/:id/documents/:documentId/download", requireUser, requireProfile, async (req, res) => {
  if (!supabaseStorage) return fail(res, 503, "Private document storage is not configured yet.");
  try {
    const application = await getAccessibleApplication(req, req.params.id);
    if (application === false) return fail(res, 403, "You do not have access to this document.");
    if (!application) return fail(res, 404, "Application not found.");
    const docSnap = await application.ref.collection("documents").doc(req.params.documentId).get();
    if (!docSnap.exists) return fail(res, 404, "Document not found.");
    const doc = docSnap.data();
    const { data: fileData, error: storageError } = await supabaseStorage.storage
      .from("applicant-documents")
      .download(doc.storagePath);
    if (storageError || !fileData) return fail(res, 404, "Stored document is unavailable.");
    res.set({
      "Content-Type": doc.mimeType || "application/octet-stream",
      "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(safeFileName(doc.name)),
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff"
    });
    const fileBuffer = Buffer.from(await fileData.arrayBuffer());
    return res.status(200).send(fileBuffer);
  } catch (error) {
    console.error("Document download authorization failed:", error.message);
    return fail(res, 500, "Could not download document.");
  }
});

app.delete("/api/applications/:id/documents/:documentId", requireUser, requireProfile, async (req, res) => {
  if (!supabaseStorage) return fail(res, 503, "Private document storage is not configured yet.");
  try {
    const application = await getAccessibleApplication(req, req.params.id);
    if (application === false) return fail(res, 403, "You do not have access to this document.");
    if (!application) return fail(res, 404, "Application not found.");
    const isOwner = ["personal", "professional"].includes(req.profile.role);
    const canDelete = req.profile.role === "admin" || (isOwner && !["approved", "completed"].includes(application.data.status));
    if (!canDelete) return fail(res, 403, "You cannot delete documents from this application.");
    const ref = application.ref.collection("documents").doc(req.params.documentId);
    const snap = await ref.get();
    if (!snap.exists) return fail(res, 404, "Document not found.");
    const doc = snap.data();
    if (supabaseStorage && doc.storagePath) {
      const { error: storageError } = await supabaseStorage.storage.from("applicant-documents").remove([doc.storagePath]);
      if (storageError) throw storageError;
    }
    await ref.delete();
    await writeAudit(req.profile, "document.deleted", "application_document", req.params.documentId, { applicationId: req.params.id });
    return res.json({ ok: true });
  } catch (error) {
    console.error("Document deletion failed:", error.message);
    return fail(res, 500, "Could not delete document.");
  }
});

async function requestGeminiDocumentWithFallback(apiKey, primaryModel, prompt, file) {
  const fallbackModel = String(process.env.GEMINI_DOCUMENT_FALLBACK_MODEL || process.env.GEMINI_OCR_FALLBACK_MODEL || process.env.GEMINI_FALLBACK_MODEL || "gemini-3.5-flash-lite").trim();
  const models = [...new Set([String(primaryModel || "").trim(), fallbackModel].filter(Boolean))];
  let lastResponse = null;
  let lastModel = models[0] || primaryModel;
  let lastNetworkError = null;
  // Try the fallback model after transient provider/network failures, without fixed retry sleeps.
  for (const modelName of models) {
    lastModel = modelName;
    let response;
    try {
      response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(modelName) + ":generateContent", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [
            { text: prompt },
            { inlineData: { mimeType: file.mimetype, data: file.buffer.toString("base64") } }
          ]}],
          generationConfig: { responseMimeType: "application/json", temperature: 0, maxOutputTokens: 4096 }
        }),
        signal: AbortSignal.timeout(45000)
      });
    } catch (error) {
      lastNetworkError = error;
      console.warn("Gemini document model request failed before an HTTP response:", modelName, error.name || "NetworkError");
      continue;
    }
    lastResponse = response;
    if (response.ok) return { response, modelUsed: modelName };
    if (response.status === 400) {
      const errorBody = await response.clone().json().catch(() => ({}));
      const providerMessage = clean(errorBody && errorBody.error && errorBody.error.message).toLowerCase();
      // A location-policy rejection applies to the project/request, not just
      // the selected model. Retrying another Gemini model cannot fix it.
      if (/location.*not supported|user location.*not supported/i.test(providerMessage)) {
        return { response, modelUsed: modelName, locationBlocked: true };
      }
      if (!/(model.*not found|unsupported.*model|not supported.*api)/i.test(providerMessage)) {
        return { response, modelUsed: modelName };
      }
      continue;
    }
    if (![404, 429, 500, 502, 503, 504].includes(response.status)) return { response, modelUsed: modelName };
  }
  if (!lastResponse && lastNetworkError) throw lastNetworkError;
  return { response: lastResponse, modelUsed: lastModel };
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter(_req, file, callback) {
    const allowedMime = /^image\/(jpeg|png|webp)$/i.test(file.mimetype || "") || file.mimetype === "application/pdf";
    if (!allowedMime) {
      return callback(new Error("Only PDF, JPEG, PNG, and WEBP files are supported."));
    }
    callback(null, true);
  }
});
const adminFormAiLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 12, standardHeaders: "draft-7", legacyHeaders: false });
function parseGeminiJson(data) {
  const output = data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts
    ? data.candidates[0].content.parts.map(part => part.text || "").join("").trim() : "";
  return JSON.parse(output.replace(/^\`\`\`(?:json)?\s*/i, "").replace(/\s*\`\`\`$/, ""));
}
app.post("/api/admin/forms/ai-discover", adminFormAiLimiter, requireUser, requireProfile, requireRole("admin"), async (req, res) => {
  const apiKey = String(process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) return fail(res, 503, "AI form discovery is not configured. Set GEMINI_API_KEY on the backend.");
  const category = clean(req.body && req.body.category).slice(0, 100);
  const query = clean(req.body && req.body.query).slice(0, 180);
  if (!category) return fail(res, 400, "Select a form category first.");
  const model = String(process.env.GEMINI_MODEL || "gemini-3.8-flash").trim();
  const fallbackModel = String(process.env.GEMINI_FALLBACK_MODEL || process.env.GEMINI_DOCUMENT_FALLBACK_MODEL || "gemini-3.5-flash-lite").trim();
  const prompt = [
    "Find currently open or currently listed official application forms/services for the selected category in India.",
    "Use Google Search grounding and prioritize official government, examination authority, university or recognized institution pages. Do not invent forms, deadlines, URLs, document requirements or status.",
    "Return JSON only with shape: {forms:[{name,category,officialLink,description,availability,deadline,sourceUrl,requirements:[string]}]}. Return up to 8 useful results.",
    "Every result must have a sourceUrl and officialLink that are HTTPS. If status/deadline cannot be verified, use 'Verify on official site'. requirements should be brief and explicitly mark uncertain requirements as 'Confirm on official notice'.",
    "Selected category: " + category,
    "Additional search: " + query
  ].join("\n");
  try {
    const requestBody = JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], tools: [{ google_search: {} }], generationConfig: { responseMimeType: "application/json", temperature: 0.1, maxOutputTokens: 3000 } });
    let response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
      method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: requestBody, signal: AbortSignal.timeout(30000)
    });
    let data = await response.json().catch(() => ({}));
    if (response.status === 429 && fallbackModel && fallbackModel !== model) {
      try {
        const fallbackResponse = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(fallbackModel) + ":generateContent", {
          method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          body: requestBody, signal: AbortSignal.timeout(30000)
        });
        const fallbackData = await fallbackResponse.json().catch(() => ({}));
        if (fallbackResponse.ok) {
          response = fallbackResponse;
          data = fallbackData;
          console.info("AI form discovery used fallback model:", fallbackModel);
        } else {
          console.warn("AI form discovery fallback model was unavailable:", fallbackResponse.status);
        }
      } catch (fallbackError) {
        // Preserve the original quota response so the Firestore catalogue fallback below can run.
        console.warn("AI form discovery fallback request failed:", fallbackError.name || "NetworkError");
      }
    }
    if (!response.ok) {
      console.error("AI form discovery failed:", response.status, data.error && data.error.message);
      if (response.status === 429 && db) {
        // Keep the finder useful during Gemini quota limits without pretending
        // that saved catalogue entries are fresh live-search results.
        try {
          const snapshot = await db.collection("forms").get();
          const normalizeSearch = value => clean(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
          const wantedCategory = normalizeSearch(category);
          const wantedQuery = normalizeSearch(query);
          const terms = wantedQuery.split(/\s+/).filter(word => word.length > 2);
          const matches = snapshot.docs.map(safeDoc).map(form => {
            const haystack = normalizeSearch([form.name, form.category, form.description].join(" "));
            let score = normalizeSearch(form.category) === wantedCategory ? 3 : 0;
            if (wantedQuery && haystack.includes(wantedQuery)) score += 10;
            for (const term of terms) if (haystack.includes(term)) score += 2;
            return { form, score };
          }).filter(item => item.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, 8)
            .map(({ form }) => ({
              name: clean(form.name).slice(0, 180),
              category: clean(form.category || category).slice(0, 100),
              officialLink: clean(form.officialLink),
              sourceUrl: clean(form.officialLink),
              description: clean(form.description || "Saved service in the Form Fill Mitra catalogue.").slice(0, 1500),
              availability: "Saved catalogue entry — verify current details on the official portal",
              deadline: "Check official notice",
              requirements: (Array.isArray(form.documents) ? form.documents : [])
                .map(item => clean(typeof item === "string" ? item : item && (item.label || item.key)))
                .filter(Boolean).slice(0, 12)
            })).filter(form => {
              try { return form.name && new URL(form.officialLink).protocol === "https:"; }
              catch (_) { return false; }
            });
          return res.json({
            forms: matches,
            fallback: true,
            verifyBeforePublish: true,
            notice: "Live AI search is temporarily limited. These are saved catalogue entries, not newly verified notices. Confirm requirements and dates on the official site."
          });
        } catch (fallbackError) {
          console.error("Catalogue finder fallback failed:", fallbackError.message);
        }
      }
      return fail(res, response.status === 429 ? 429 : 502, response.status === 429 ? "Live AI search quota is temporarily full. Saved catalogue search was also unavailable." : "AI search could not complete. Try again or search the official portal manually.");
    }
    const parsed = parseGeminiJson(data);
    const forms = (Array.isArray(parsed.forms) ? parsed.forms : []).filter(f => {
      try { return clean(f.name) && new URL(clean(f.officialLink)).protocol === "https:" && new URL(clean(f.sourceUrl)).protocol === "https:"; } catch (_) { return false; }
    }).slice(0, 8).map(f => ({
      name: clean(f.name).slice(0, 180), category: clean(f.category || category).slice(0, 100),
      officialLink: clean(f.officialLink).slice(0, 1000), description: clean(f.description).slice(0, 1500),
      availability: clean(f.availability || "Verify on official site").slice(0, 100),
      deadline: clean(f.deadline || "Verify on official site").slice(0, 100),
      sourceUrl: clean(f.sourceUrl).slice(0, 1000),
      requirements: (Array.isArray(f.requirements) ? f.requirements : []).map(x => clean(x).slice(0, 300)).filter(Boolean).slice(0, 12)
    }));
    return res.json({ forms, verifyBeforePublish: true });
  } catch (error) {
    console.error("AI form discovery parse/request failed:", error.message);
    return fail(res, 502, "AI search returned an unusable result. Try a narrower category or search term.");
  }
});
const aiProbeLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: "draft-7", legacyHeaders: false });
app.post("/api/admin/ai/document-probe", aiProbeLimiter, requireUser, requireProfile, requireRole("admin"), async (_req, res) => {
  const apiKey = String(process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) return fail(res, 503, "GEMINI_API_KEY is missing from the Render service environment.");
  const model = String(process.env.GEMINI_DOCUMENT_MODEL || process.env.GEMINI_OCR_MODEL || process.env.GEMINI_MODEL || "gemini-3.8-flash").trim();
  const fallback = String(process.env.GEMINI_DOCUMENT_FALLBACK_MODEL || process.env.GEMINI_OCR_FALLBACK_MODEL || process.env.GEMINI_FALLBACK_MODEL || "gemini-3.5-flash-lite").trim();
  const probePng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pXcAAAAASUVORK5CYII=", "base64");
  try {
    const result = await requestGeminiDocumentWithFallback(apiKey, model,
      "This is a connection test using a synthetic one-pixel image. Reply with OK only. Do not infer personal information.", {
        mimetype: "image/png", buffer: probePng
      });
    if (!result.response) return fail(res, 502, "Gemini did not return a response. Check Render outbound connectivity and the API project.");
    const data = await result.response.json().catch(() => ({}));
    if (!result.response.ok) {
      const detail = clean(data.error && data.error.message);
      console.error("Gemini admin probe failed:", result.response.status, detail, "model:", result.modelUsed);
      if (/location.*not supported|user location.*not supported/i.test(detail)) {
        return res.status(503).json({ ok: false, code: "LOCATION_UNSUPPORTED", model: result.modelUsed, message: "Google is rejecting this Render request location. Changing the document or retrying will not fix it; the AI project/provider or deployment region must be changed." });
      }
      return res.status(result.response.status === 429 ? 429 : 502).json({
        ok: false, code: "GEMINI_REQUEST_FAILED", model: result.modelUsed,
        message: result.response.status === 429 ? "Gemini quota/rate limit reached." : "Gemini rejected the multimodal test. Check model access and Render environment configuration."
      });
    }
    return res.json({ ok: true, model: result.modelUsed, fallbackConfigured: Boolean(fallback), message: "Gemini multimodal document endpoint accepted a synthetic image test." });
  } catch (error) {
    console.error("Gemini admin probe error:", error.message);
    return fail(res, 502, "Gemini connection test failed before a response. Check Render outbound network and timeout settings.");
  }
});
const documentAiLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: "draft-7", legacyHeaders: false });
app.post("/api/ai/document-read", documentAiLimiter, requireUser, requireProfile, upload.single("document"), async (req, res) => {
  if (!req.file) return fail(res, 400, "Upload one PDF or image in the document field.");
  const detectedMime = detectDocumentMime(req.file.buffer);
  if (!detectedMime || detectedMime !== req.file.mimetype) return fail(res, 415, "The file content does not match its declared type. Upload a valid PDF, JPEG, PNG, or WEBP file.");
  if (req.body && req.body.aiConsent !== "true") return fail(res, 400, "Please confirm consent before sending this document to Google Gemini AI.");
  const apiKey = String(process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) return fail(res, 503, "AI document reading is not configured. Please enter details manually or contact the administrator.");
  const model = String(process.env.GEMINI_DOCUMENT_MODEL || process.env.GEMINI_OCR_MODEL || process.env.GEMINI_MODEL || "gemini-3.8-flash").trim();
  let requestedFields = [];
  try {
    const rawFields = String(req.body && req.body.formFields || "");
    if (rawFields.length > 20000) return fail(res, 400, "The selected form's field list is too large.");
    const parsedFields = rawFields ? JSON.parse(rawFields) : [];
    if (!Array.isArray(parsedFields) || parsedFields.length > 150) return fail(res, 400, "Invalid form field list.");
    const seenKeys = new Set();
    requestedFields = parsedFields.map(field => {
      const key = clean(field && field.key);
      const label = clean(field && field.label);
      if (!/^[a-zA-Z0-9_-]{1,100}$/.test(key) || !label || label.length > 160 || seenKeys.has(key)) throw new Error("Invalid or duplicate form field.");
      seenKeys.add(key);
      return { key, label, type: clean(field.type).slice(0, 20) };
    });
  } catch (_) {
    return fail(res, 400, "Could not read the selected form's field list.");
  }
  const requestedFieldGuide = requestedFields.map(field => field.key + " = " + field.label + " (type: " + field.type + ")").join("\n");
  const documentLabel = clean(req.body && req.body.documentLabel).slice(0, 120) || "Uploaded document";
  const prompt = [
    "Extract only the requested applicant fields from this document for a form-preparation draft.",
    "Document category: " + documentLabel + ".",
    "Return ONLY valid JSON with this exact shape: {\"rawText\":\"readable text from the document, up to 8000 characters\",\"fields\":{...},\"fieldConfidence\":{\"exact_requested_field_key\":\"high|medium|low|not_found\"}}. Use exact requested field keys in fields and fieldConfidence. Transcribe visible text into rawText, preserving Hindi and English, line breaks, names, dates and numbers. Omit values not clearly readable; never guess or reconstruct unclear characters.",
    "Read Hindi and English. Copy names and values faithfully. Never guess or invent.",
    "For DOB, use only a clearly labeled date of birth (जन्म तिथि); never use issue, print, or expiry dates. Return dates as YYYY-MM-DD only when unambiguous.",
    "Return phone numbers as digits. Include sensitive ID numbers only when a requested field explicitly asks for that exact number.",
    "Requested fields:\n" + requestedFieldGuide
  ].join("\n");
  try {
    const geminiResult = await requestGeminiDocumentWithFallback(apiKey, model, prompt, req.file);
    const response = geminiResult.response;
    const modelUsed = geminiResult.modelUsed || model;
    if (!response) return fail(res, 502, "AI document reading is temporarily unavailable. Please retry.");
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const providerMessage = clean(payload.error && payload.error.message);
      console.error("Gemini document extraction failed:", response.status, providerMessage, "model:", modelUsed);
      if (/location.*not supported|user location.*not supported/i.test(providerMessage)) {
        return fail(res, 503, "Google Gemini is rejecting document-reading requests because this project or request location is not supported. The administrator must configure an AI provider and project access that are supported for this deployment. Retrying this file will not fix the restriction.");
      }
      return fail(res, response.status === 429 ? 429 : 502, response.status === 429 ? "AI usage limit reached on the available models. Please try later or enter details manually." : "AI document reading is temporarily busy. Please retry in a minute or enter details manually.");
    }
    const rawOutput = (payload.candidates && payload.candidates[0] && payload.candidates[0].content && payload.candidates[0].content.parts || [])
      .map(part => part.text || "").join("").trim();
    let parsed;
    try { parsed = JSON.parse(rawOutput.replace(/^\s*\x60\x60\x60(?:json)?\s*/i, "").replace(/\s*\x60\x60\x60\s*$/, "")); }
    catch (_) { return fail(res, 502, "AI returned an unreadable result. Please try again or enter details manually."); }
    // Gemini may vary the JSON envelope slightly. Normalize common response shapes
    // before returning a stable API contract to the browser.
    // Merge rather than choose one envelope: some model responses include an
    // empty "fields" object while placing values in "extracted" or "data".
    const normalizeKey = key => clean(key).toLowerCase().replace(/[^a-z0-9]/g, "");
    const normalizeLabel = label => normalizeKey(clean(label).replace(/\([^)]*\)/g, " "));
    const requestedKeyMap = new Map();
    requestedFields.forEach(field => {
      requestedKeyMap.set(normalizeKey(field.key), field.key);
      requestedKeyMap.set(normalizeLabel(field.label), field.key);
    });
    const commonAliases = {
      fullName: ["fullname","full_name","applicantname","applicant_name","candidatename","candidate_name","nameofapplicant","name"],
      fatherName: ["fathername","father_name","fatherfullname","father_full_name","guardianname","guardian_name"],
      motherName: ["mothername","mother_name"],
      dob: ["dob","dateofbirth","date_of_birth","birthdate","birth_date","applicantdob","applicant_dob"],
      gender: ["gender","sex"],
      mobile: ["mobile","mobilenumber","mobile_number","phonenumber","phone_number","contactnumber","contact_number","telephone"],
      email: ["email","emailaddress","email_address"],
      state: ["state","statename","state_name"],
      district: ["district","districtname","district_name"],
      villageCity: ["villagecity","village_city","village","city","town"],
      pin: ["pin","pincode","pin_code","postalcode","postal_code","zipcode","zip"],
      address: ["address","fulladdress","full_address","completeaddress","complete_address","residentialaddress","residential_address","permanentaddress","permanent_address"]
    };
    const aliasToCanonical = new Map();
    for (const [canonical, aliases] of Object.entries(commonAliases)) {
      const canonicalKey = normalizeKey(canonical);
      aliasToCanonical.set(canonicalKey, canonicalKey);
      aliases.forEach(alias => aliasToCanonical.set(normalizeKey(alias), canonicalKey));
    }
    const resolveFieldKey = rawKey => {
      const normalized = normalizeKey(rawKey);
      const labelNormalized = normalizeLabel(rawKey);
      const direct = requestedKeyMap.get(normalized) || requestedKeyMap.get(labelNormalized);
      if (direct) return direct;
      const canonical = aliasToCanonical.get(normalized) || aliasToCanonical.get(labelNormalized);
      if (canonical) {
        const matching = requestedFields.find(field =>
          normalizeKey(field.key) === canonical ||
          aliasToCanonical.get(normalizeKey(field.key)) === canonical
        );
        if (matching) return matching.key;
      }
      return clean(rawKey);
    };
    const normalizeConfidenceLevel = value => {
      const normalized = clean(value).toLowerCase();
      return ["high", "medium", "low", "not_found"].includes(normalized) ? normalized : "";
    };
    const fieldConfidence = {};
    const confidenceCandidates = [
      parsed.fieldConfidence,
      parsed.confidence && typeof parsed.confidence === "object" ? (parsed.confidence.fields || parsed.confidence) : null,
      parsed.data && parsed.data.fieldConfidence,
      parsed.data && parsed.data.confidence && typeof parsed.data.confidence === "object"
        ? (parsed.data.confidence.fields || parsed.data.confidence) : null
    ];
    for (const sourceConfidence of confidenceCandidates) {
      if (!sourceConfidence || typeof sourceConfidence !== "object" || Array.isArray(sourceConfidence)) continue;
      for (const [rawKey, rawLevel] of Object.entries(sourceConfidence)) {
        const key = resolveFieldKey(rawKey);
        const level = normalizeConfidenceLevel(rawLevel && typeof rawLevel === "object"
          ? (rawLevel.level || rawLevel.confidence) : rawLevel);
        if (key && level) fieldConfidence[key] = level;
      }
    }
    const rootIsFieldObject = !["fields","extracted","data","applicant","rawText","text","ocrText","transcription","fieldConfidence","confidence"]
      .some(key => Object.prototype.hasOwnProperty.call(parsed, key));
    const sourceCandidates = [
      parsed.fields, parsed.extracted, parsed.applicantFields, parsed.applicant_fields, parsed.extractedFields, parsed.extracted_fields, parsed.values, parsed.data?.fields, parsed.data?.extracted, parsed.data?.applicantFields, parsed.data?.values,
      parsed.applicant, parsed.data, rootIsFieldObject ? parsed : null
    ];
    const fields = {};
    for (let sourceFields of sourceCandidates) {
      if (typeof sourceFields === "string") {
        try { sourceFields = JSON.parse(sourceFields); } catch (_) { continue; }
      }
      if (Array.isArray(sourceFields)) {
        for (const item of sourceFields) {
          if (!item || typeof item !== "object") continue;
          const rawKey = item.key || item.name || item.field || item.label;
          const value = item.value ?? item.text ?? item.answer;
          const key = resolveFieldKey(rawKey);
          const level = normalizeConfidenceLevel(item.confidence ?? item.confidenceLevel);
          if (key && level) fieldConfidence[key] = level;
          if (key && value !== undefined && value !== null && clean(value)) fields[key] = value;
        }
      } else if (sourceFields && typeof sourceFields === "object") {
        for (const [rawKey, value] of Object.entries(sourceFields)) {
          if (value === null || value === undefined || !clean(value)) continue;
          const key = resolveFieldKey(rawKey);
          fields[key] = value;
        }
      }
    }
    // Normalize common nested field objects such as {value:"...", confidence:0.9}.
    for (const [key, value] of Object.entries(fields)) {
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const level = normalizeConfidenceLevel(value.confidence ?? value.confidenceLevel);
        if (level) fieldConfidence[key] = level;
        fields[key] = value.value ?? value.text ?? value.answer ?? "";
      }
    }
    const fieldEntries = Object.entries(fields);
    const aliases = {
      fullName: ["fullname","applicantname","candidatename","nameofapplicant","name"],
      fatherName: ["fathername","fatherfullname","guardianname","nameof father"],
      motherName: ["mothername"],
      dob: ["dob","dateofbirth","birthdate","birthdateofapplicant","applicantdob"],
      gender: ["gender","sex"],
      mobile: ["mobile","mobilenumber","phonenumber","contactnumber","telephone"],
      email: ["email","emailaddress"],
      state: ["state","statename"],
      district: ["district","districtname"],
      villageCity: ["villagecity","village","city","town"],
      pin: ["pin","pincode","postalcode","zipcode"],
      address: ["address","fulladdress","completeaddress","residentialaddress","permanentaddress"]
    };
    const findValue = key => {
      if (fields[key] !== undefined && fields[key] !== null && clean(fields[key])) return fields[key];
      const normalizedAliases = new Set([normalizeKey(key), ...(aliases[key] || []).map(normalizeKey)]);
      const found = fieldEntries.find(([candidate, value]) =>
        normalizedAliases.has(normalizeKey(candidate)) && value !== null && value !== undefined && clean(value)
      );
      return found ? found[1] : "";
    };
    const safeFields = {};
    const commonKeys = ["fullName","fatherName","motherName","dob","gender","mobile","email","state","district","villageCity","pin","address","category","rollNumber","passingYear","education"];
    const outputKeys = [...new Set([...commonKeys, ...requestedFields.map(field => field.key)])];
    for (const key of outputKeys) {
      const value = commonKeys.includes(key) ? findValue(key) : (fields[key] ?? fieldEntries.find(([candidate, v]) => normalizeKey(candidate) === normalizeKey(key) && v !== null && v !== undefined)?.[1]);
      const requested = requestedFields.find(field => field.key === key);
      const maxLength = key === "address" || (requested && requested.type === "textarea") ? 1000 : 300;
      safeFields[key] = value === null || value === undefined || typeof value === "object" ? "" : clean(String(value)).slice(0, maxLength);
    }
    const text = String(parsed.rawText || parsed.raw_text || parsed.data?.rawText || parsed.data?.raw_text || parsed.text || parsed.data?.text || parsed.ocrText || parsed.ocr_text || parsed.transcription || "").slice(0, 20000);
    const extractedCount = Object.values(safeFields).filter(value => clean(value)).length;
    if (!text.trim() && extractedCount === 0) {
      console.error("Gemini document extraction returned an empty result", { model, responseKeys: Object.keys(parsed).slice(0, 20) });
      return fail(res, 502, "AI could not detect readable details in this image. Try a clearer, full-page image or enter details manually.");
    }
    writeAudit(req.profile, "ai_document_extraction.completed", "document_image", null, { mimeType: req.file.mimetype, size: req.file.size, model: modelUsed, extractedFieldCount: extractedCount, textLength: text.length, requestedFieldCount: requestedFields.length }).catch(error => console.error("AI extraction audit write failed:", error.message));
    const safeFieldConfidence = {};
    for (const [key, level] of Object.entries(fieldConfidence)) {
      if (Object.prototype.hasOwnProperty.call(safeFields, key)) safeFieldConfidence[key] = level;
    }
    return res.status(200).json({ text, extracted: safeFields, fieldConfidence: safeFieldConfidence, reviewRequired: true, message: "AI reading completed. Confidence is an AI estimate, not a guarantee. Review and correct every suggested field before continuing." });
  } catch (error) {
    console.error("Gemini document extraction request failed:", error.message);
    return fail(res, 502, "AI document reading is unavailable. Please try again or enter details manually.");
  }
});


/**
 * Create a short-lived, single-use manual Android Quick Copy handoff.
 * Applicant data is never placed in the app-link URL; only a random token is.
 */
app.post("/api/mobile-handoffs", requireUser, requireProfile, async (req, res) => {
  try {
    const payload = req.body && req.body.payload;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return fail(res, 400, "Application handoff data is invalid.");
    }
    if (payload.reviewConfirmed !== true || payload.androidHandoffConsent !== true) {
      return fail(res, 400, "Applicant review and Android handoff consent are required.");
    }
    const serialized = JSON.stringify(payload);
    if (Buffer.byteLength(serialized, "utf8") > 20000) {
      return fail(res, 413, "This application is too large for Android Quick Copy. Use the website's mobile copy assistant.");
    }
    if (!payload.applicant || typeof payload.applicant !== "object" || Array.isArray(payload.applicant) ||
        !payload.answers || typeof payload.answers !== "object" || Array.isArray(payload.answers) ||
        !Array.isArray(payload.fields) || payload.fields.length > 150) {
      return fail(res, 400, "Application details are incomplete.");
    }
    const formId = clean(payload.formId);
    if (!/^[a-zA-Z0-9_-]{1,160}$/.test(formId)) {
      return fail(res, 400, "This application is not linked to a published form. Reopen it from Browse Forms.");
    }
    const formSnapshot = await db.collection("forms").doc(formId).get();
    if (!formSnapshot.exists || formSnapshot.data()?.status !== "published") {
      return fail(res, 404, "This form is no longer published. Refresh Browse Forms and try again.");
    }
    const form = formSnapshot.data() || {};
    const trustedUrls = [
      form.officialLink, form.portalEntryUrl,
      ...Object.values(form.portalRoutes && typeof form.portalRoutes === "object" ? form.portalRoutes : {}),
      ...(Array.isArray(form.approvedRedirectDomains) ? form.approvedRedirectDomains.map(host => "https://" + host) : [])
    ].filter(Boolean);
    const trustedHosts = [...new Set(trustedUrls.map(value => {
      try {
        const parsed = new URL(clean(value));
        return parsed.protocol === "https:" && !parsed.username && !parsed.password ? parsed.hostname.toLowerCase() : "";
      } catch (_) { return ""; }
    }).filter(Boolean))];
    if (!trustedHosts.length) return fail(res, 400, "The published form has no valid HTTPS portal configured.");
    const requestedUrls = [payload.officialLink, payload.portalEntryUrl].filter(Boolean);
    if (requestedUrls.length !== 2) return fail(res, 400, "Both official and application portal links are required.");
    try {
      if (portalVerificationHash(payload.officialLink) !== portalVerificationHash(payload.portalEntryUrl)) {
        return fail(res, 400, "The handoff links must identify the same exact application route.");
      }
    } catch (_) {
      return fail(res, 400, "The application route must be a valid HTTPS URL.");
    }
    for (const value of requestedUrls) {
      let parsed;
      try { parsed = new URL(clean(value)); } catch (_) { return fail(res, 400, "The official portal URL is invalid."); }
      if (parsed.protocol !== "https:" || !parsed.hostname || parsed.username || parsed.password ||
          !trustedHosts.includes(parsed.hostname.toLowerCase())) {
        return fail(res, 403, "The selected portal does not match the administrator-approved official form domains.");
      }
    }
    // The allowlist is derived from the published server-side form record, never trusted from browser input.
    payload.allowedDomains = trustedHosts;
    // Consent is for manual copying only; it does not verify or authorize autofill.
    payload.handoffMode = "manual_quick_copy";
    payload.allowUnverifiedAttempt = false;

    const token = crypto.randomBytes(32).toString("hex");
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const expiresAt = Date.now() + 3 * 60 * 1000;
    await db.collection("mobileHandoffs").doc(tokenHash).create({
      uid: req.user.uid,
      payload,
      expiresAt,
      createdAt: now()
    });
    writeAudit(req.profile, "mobile_quick_copy.handoff_created", "mobile_handoff", tokenHash, {
      formName: clean(payload.formName).slice(0, 120),
      expiresInSeconds: 180
    }).catch(error => console.error("Mobile handoff audit failed:", error.message));
    res.set("Cache-Control", "no-store, private");
    return res.status(201).json({ token, expiresInSeconds: 180 });
  } catch (error) {
    console.error("Mobile handoff creation failed:", error.message);
    return fail(res, 500, "Could not prepare the Android Quick Copy handoff. Please try again.");
  }
});

/**
 * Exchange the 256-bit one-time token for the reviewed application payload.
 * The Firestore transaction deletes it atomically so it cannot be replayed.
 */
app.post("/api/mobile-handoffs/exchange", async (req, res) => {
  if (!firebaseReady || !db) return fail(res, 503, "Mobile handoff service is unavailable.");
  const token = clean(req.body && req.body.token);
  if (!/^[a-f0-9]{64}$/.test(token)) return fail(res, 400, "The mobile handoff token is invalid.");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const ref = db.collection("mobileHandoffs").doc(tokenHash);
  let payload = null;
  try {
    await db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) return;
      const data = snapshot.data() || {};
      if (!Number.isFinite(data.expiresAt) || data.expiresAt <= Date.now()) {
        transaction.delete(ref);
        return;
      }
      payload = data.payload || null;
      transaction.delete(ref);
    });
    res.set("Cache-Control", "no-store, private");
    if (!payload) return fail(res, 410, "This handoff has expired or has already been used. Return to Final Review and try again.");
    const formId = clean(payload.formId);
    const formSnapshot = formId ? await db.collection("forms").doc(formId).get() : null;
    const exchangeForm = formSnapshot && formSnapshot.exists ? (formSnapshot.data() || {}) : {};
    if (!formSnapshot || !formSnapshot.exists || exchangeForm.status !== "published" ||
        payload.reviewConfirmed !== true || payload.androidHandoffConsent !== true ||
        payload.handoffMode !== "manual_quick_copy") {
      return fail(res, 403, "Manual Quick Copy consent or the published form is no longer valid. Return to Final Review.");
    }
    // Recheck the portal against the current published form before releasing data.
    const exchangeUrls = [
      exchangeForm.officialLink, exchangeForm.portalEntryUrl,
      ...Object.values(exchangeForm.portalRoutes && typeof exchangeForm.portalRoutes === "object" ? exchangeForm.portalRoutes : {}),
      ...(Array.isArray(exchangeForm.approvedRedirectDomains) ? exchangeForm.approvedRedirectDomains.map(host => "https://" + host) : [])
    ];
    const exchangeHosts = new Set(exchangeUrls.map(value => {
      try {
        const url = new URL(clean(value));
        return url.protocol === "https:" && !url.username && !url.password ? url.hostname.toLowerCase() : "";
      } catch (_) { return ""; }
    }).filter(Boolean));
    for (const value of [payload.officialLink, payload.portalEntryUrl]) {
      let url;
      try { url = new URL(clean(value)); } catch (_) {
        return fail(res, 403, "The selected portal is no longer approved.");
      }
      if (url.protocol !== "https:" || url.username || url.password ||
          !exchangeHosts.has(url.hostname.toLowerCase())) {
        return fail(res, 403, "The selected portal is no longer approved.");
      }
    }
    payload.allowedDomains = [...exchangeHosts];
    return res.json({ payload });
  } catch (error) {
    console.error("Mobile handoff exchange failed:", error.message);
    return fail(res, 500, "Could not receive the application. Return to Final Review and try again.");
  }
});

app.use((error, _req, res, _next) => {
  if (error instanceof multer.MulterError) return fail(res, error.code === "LIMIT_FILE_SIZE" ? 413 : 400, error.message);
  if (error.message === "Origin not allowed by CORS") return fail(res, 403, "This website origin is not allowed.");
  if (error.message && error.message.startsWith("Only PDF")) return fail(res, 415, error.message);
  console.error("Request failed:", error.message);
  return fail(res, 400, "Request could not be processed.");
});

// Temporary applicant data expires after 7 days if the user abandons an application.
// Run at startup and periodically; the next startup catches missed runs after restarts.
async function purgeExpiredApplicationData() {
  if (!db) return;
  const cutoff = Date.now();
  try {
    // Page through the entire collection. A fixed first-page limit silently
    // left applications after the first 1,000 records outside the retention job.
    let query = db.collection("applications")
      .orderBy(FieldPath.documentId())
      .limit(200);
    while (true) {
      const snap = await query.get();
      for (const appSnap of snap.docs) {
      const data = appSnap.data() || {};
      if (data.personalDataPurged === true) continue;
      const expiresAt = Date.parse(data.personalDataExpiresAt || "") ||
        (Date.parse(data.createdAt || "") ? Date.parse(data.createdAt) + 7 * 24 * 60 * 60 * 1000 : 0);
      if (!expiresAt || expiresAt > cutoff) continue;
      const documentSnapshots = await getAllApplicationDocumentSnapshots(appSnap.ref);
      const paths = documentSnapshots.map(doc => clean(doc.data().storagePath)).filter(Boolean);
      if (paths.length && !supabaseStorage) {
        console.warn("Expired application cleanup deferred: storage is not configured", appSnap.id);
        continue;
      }
      try {
        for (let i = 0; i < paths.length; i += 100) {
          const { error } = await supabaseStorage.storage.from("applicant-documents").remove(paths.slice(i, i + 100));
          if (error) throw error;
        }
      } catch (storageError) {
        console.error("Expired application file cleanup deferred:", appSnap.id, storageError.message);
        continue;
      }
      for (let i = 0; i < documentSnapshots.length; i += 400) {
        const batch = db.batch();
        documentSnapshots.slice(i, i + 400).forEach(doc => batch.delete(doc.ref));
        await batch.commit();
      }
      await appSnap.ref.update({
        applicant: FieldValue.delete(),
        answers: FieldValue.delete(),
        reviewNotes: FieldValue.delete(),
        personalDataPurged: true,
        personalDataExpired: true,
        personalDataPurgedAt: now(),
        updatedAt: now()
      });
      console.log("Expired application personal data purged:", appSnap.id, "files:", documentSnapshots.length);
      }
      if (snap.size < 200) break;
      query = query.startAfter(snap.docs[snap.docs.length - 1]);
    }
  } catch (error) {
    console.error("Scheduled personal-data cleanup failed:", error.message);
  }
}

async function purgeExpiredMobileHandoffs() {
  if (!db) return;
  const cutoff = Date.now();
  try {
    let query = db.collection("mobileHandoffs")
      .where("expiresAt", "<=", cutoff)
      .orderBy("expiresAt")
      .limit(400);
    while (true) {
      const snap = await query.get();
      if (snap.empty) break;
      const batch = db.batch();
      snap.docs.forEach(doc => batch.delete(doc.ref));
      await batch.commit();
      if (snap.size < 400) break;
    }
  } catch (error) {
    console.error("Expired mobile handoff cleanup failed:", error.message);
  }
}

setTimeout(() => {
  purgeExpiredApplicationData().catch(error => console.error("Startup cleanup failed:", error.message));
  purgeExpiredMobileHandoffs().catch(error => console.error("Mobile handoff startup cleanup failed:", error.message));
}, 15000);
setInterval(() => {
  purgeExpiredApplicationData().catch(error => console.error("Periodic cleanup failed:", error.message));
  purgeExpiredMobileHandoffs().catch(error => console.error("Mobile handoff periodic cleanup failed:", error.message));
}, 10 * 60 * 1000);

app.listen(PORT, "0.0.0.0", () => console.log(`Form Fill Mitra API listening on port ${PORT}`));
