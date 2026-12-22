(async () => {
  "use strict";
  if (window.__FFM_AUTOFILL_RUNNING__) return;
  window.__FFM_AUTOFILL_RUNNING__ = true;
  if (window.location.protocol !== "https:") {
    alert("Form Fill Mitra: Autofill is disabled on insecure HTTP pages. Open the official HTTPS portal.");
    window.__FFM_AUTOFILL_RUNNING__ = false;
    return;
  }

  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const { ffmPendingAutofill: payload } = await chrome.storage.local.get("ffmPendingAutofill");
  if (payload && (!payload.createdAt || Date.now() - payload.createdAt > 3 * 60 * 60 * 1000)) {
    await chrome.storage.local.remove("ffmPendingAutofill");
    alert("Form Fill Mitra: This application handoff expired for privacy. Return to Final Review and create a fresh handoff.");
    window.__FFM_AUTOFILL_RUNNING__ = false;
    return;
  }
  if (!payload || !payload.applicant || !payload.answers) {
    alert("Form Fill Mitra: No saved application data. Return to Form Fill Mitra and complete Final Review.");
    window.__FFM_AUTOFILL_RUNNING__ = false;
    return;
  }
  // Defense in depth: even an accidental script injection cannot fill an
  // unverified form without explicit one-time test consent.
  if (payload.portalSupport === "manual_only" ||
      (payload.autofillVerifiedForDevice !== true && payload.allowUnverifiedAttempt !== true)) {
    alert("Form Fill Mitra: Autofill is blocked because this portal is not verified for this device. Continue manually or return to Final Review.");
    window.__FFM_AUTOFILL_RUNNING__ = false;
    return;
  }
  try {
    const current = new URL(window.location.href);
    const intended = new URL(payload.portalEntryUrl || payload.officialLink);
    current.hash = "";
    intended.hash = "";
    current.searchParams.sort();
    intended.searchParams.sort();
    if (current.protocol !== "https:" || current.toString() !== intended.toString()) {
      alert("Form Fill Mitra: This is not the exact application route verified in Final Review. No fields were changed.");
      window.__FFM_AUTOFILL_RUNNING__ = false;
      return;
    }
  } catch (_) {
    alert("Form Fill Mitra: The verified HTTPS application route could not be confirmed. No fields were changed.");
    window.__FFM_AUTOFILL_RUNNING__ = false;
    return;
  }

  const norm = value => String(value ?? "")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\u0900-\u097f]+/g, "_").replace(/^_+|_+$/g, "");
  // Conservative matching: a field must match an exact normalized key or explicit alias.
  // Suffix/substring matching can confuse father_first_name with the applicant first_name.
  const matchesField = (candidate, key) => {
    const normalizedKey = norm(key);
    return Boolean(normalizedKey) && candidate === normalizedKey;
  };
  const data = { ...(payload.applicant || {}), ...(payload.answers || {}) };
  const dataEntries = Object.entries(data).map(([key, value]) => [norm(key), value]);
  const lookupData = key => {
    const normalized = norm(key);
    const entry = dataEntries.find(([candidate]) => candidate === normalized);
    return entry ? entry[1] : undefined;
  };
  const aliasGroups = {
    full_name: ["full_name", "fullname", "name", "applicant_name", "name_of_applicant", "candidate_name", "name_of_candidate", "आवेदक_का_नाम", "आवेदिका_का_नाम", "आवेदक_आवेदिका_का_नाम"],
    first_name: ["first_name", "first_name_as_per_aadhaar", "pan_first", "fname", "given_name", "प्रथम_नाम"],
    middle_name: ["middle_name", "middle_name_as_per_aadhaar", "pan_middle", "mname", "मध्य_नाम"],
    last_name: ["last_name", "last_name_as_per_aadhaar", "surname", "pan_last", "lname", "family_name", "उपनाम"],
    father_name: ["father_name", "fathername", "guardian_name", "name_of_father", "पिता_का_नाम"],
    mother_name: ["mother_name", "mothername", "mothers_name", "mother_s_name", "name_of_mother", "माता_का_नाम"],
    husband_name: ["husband_name", "husbandname", "पति_का_नाम"],
    mobile: ["mobile", "mobile_number", "phone", "phone_number", "contact_number", "मोबाइल_नंबर", "मोबाइल_संख्या"],
    email: ["email", "email_address", "ईमेल"],
    dob: ["dob", "date_of_birth", "dateofbirth", "birth_date", "birthdate", "जन्म_तिथि"],
    state: ["state", "state_name", "राज्य"], district: ["district", "district_name", "जिला"],
    subdivision: ["subdivision", "sub_division", "अनुमंडल"], block: ["block", "प्रखंड", "खंड"],
    ward: ["ward", "ward_no", "वार्ड_संख्या"], village: ["village", "town", "village_town", "ग्राम", "मोहल्ला"],
    post: ["post_office", "डाकघर"], police: ["police_station", "थाना"],
    pincode: ["pin", "pincode", "pin_code", "postal_code", "पिन_कोड"],
    gender: ["gender", "sex", "लिंग"], category: ["category", "caste_category", "श्रेणी"],
    address: ["address", "full_address", "complete_address", "permanent_address", "present_address", "पता"],
    subdivision: ["subdivision", "sub_division", "sub_division_name", "अनुमंडल"],
    block: ["block", "anchal", "circle", "प्रखंड", "अंचल"],
    ward: ["ward", "ward_number", "ward_no", "वार्ड_संख्या"],
    post_office: ["postoffice", "post_office", "पोस्ट_ऑफिस", "डाकघर"],
    police_station: ["policestation", "police_station", "थाना"],
    occupation: ["occupation", "profession", "व्यवसाय", "पेशा"],
    annual_family_income: ["annualfamilyincome", "annual_family_income", "family_income", "वार्षिक_आय"],
    tenth_board: ["tenthboard", "10thboard", "matric_board"],
    tenth_roll_number: ["tenthrollnumber", "10throllnumber", "matric_roll"],
    tenth_passing_year: ["tenthpassingyear", "10thpassingyear", "matric_year"],
    tenth_percentage: ["tenthpercentage", "10thpercentage", "matric_percentage"],
    twelfth_board: ["twelfthboard", "12thboard", "intermediate_board"],
    twelfth_roll_number: ["twelfthrollnumber", "12throllnumber", "intermediate_roll"],
    twelfth_passing_year: ["twelfthpassingyear", "12thpassingyear", "intermediate_year"],
    twelfth_percentage: ["twelfthpercentage", "12thpercentage", "intermediate_percentage"]
  };
  const relativeNameTokens = ["father", "mother", "guardian", "husband", "spouse", "parent",
    "son", "daughter", "child", "nominee", "representative"];
  function resolveProfileValue(key, label, autofill) {
    const candidates = [norm(key), norm(autofill), norm(label)].filter(Boolean);
    const hasRelativeNameClue = candidates.some(candidate =>
      relativeNameTokens.some(token => candidate.split("_").includes(token)));
    const applicantNameKeys = new Set(["name", "full_name", "fullname", "first_name", "firstname",
      "middle_name", "middlename", "last_name", "lastname", "surname", "given_name", "family_name"]);
    for (const candidate of [key, autofill, label]) {
      const normalized = norm(candidate);
      if (hasRelativeNameClue && applicantNameKeys.has(normalized)) continue;
      const direct = lookupData(candidate);
      if (direct != null && String(direct).trim()) return direct;
    }
    for (const [group, aliases] of Object.entries(aliasGroups)) {
      if (hasRelativeNameClue && ["full_name", "first_name", "middle_name", "last_name"].includes(group)) continue;
      const normalizedAliases = aliases.map(norm);
      if (candidates.some(candidate => normalizedAliases.includes(candidate) || candidate === norm(group))) {
        for (const alias of [group, ...aliases]) {
          const value = lookupData(alias);
          if (value != null && String(value).trim()) return value;
        }
      }
    }
    return undefined;
  }
  const aliases = {
    name: ["applicant name", "name of applicant", "candidate name", "name of candidate", "full name", "applicant full name", "आवेदक का नाम", "आवेदिका का नाम", "आवेदक / आवेदिका का नाम"],
    first_name: ["first name", "first name as per aadhaar", "pan first", "given name", "प्रथम नाम"],
    middle_name: ["middle name", "middle name as per aadhaar", "pan middle", "मध्य नाम"],
    last_name: ["last name", "last name as per aadhaar", "surname", "pan last", "family name", "उपनाम"],
    father_name: ["father name", "father's name", "name of father", "father full name", "पिता का नाम", "पिता"],
    mother_name: ["mother name", "mother's name", "name of mother", "mother full name", "माता का नाम", "माता"],
    husband: ["husband name", "name of husband", "पति का नाम"],
    mobile: ["mobile", "mobile number", "phone", "contact number", "मोबाइल संख्या", "मोबाइल नंबर"],
    email: ["email", "email address", "ईमेल"],
    dob: ["date of birth", "dob", "birth date", "जन्म तिथि"],
    state: ["state", "राज्य"], district: ["district", "जिला"], subdivision: ["sub division", "subdivision", "अनुमंडल"],
    block: ["block", "प्रखंड", "खंड"], ward: ["ward", "ward no", "वार्ड संख्या"], village: ["village", "town", "village town", "ग्राम", "मोहल्ला"],
    post: ["post office", "डाकघर"], police: ["police station", "थाना"], pincode: ["pin code", "pincode", "postal code", "पिन कोड"],
    gender: ["gender", "sex", "लिंग"], category: ["category", "caste category", "श्रेणी"], address: ["address", "full address", "पता"],
    occupation: ["occupation", "profession", "पेशा"], occupation_other: ["specify profession", "occupation other", "please specify", "उल्लिखित करें"],
    application_purpose: ["purpose of application", "application purpose", "purpose", "आवेदन का उद्देश्य"],
    income_govt_service: ["income from govt service", "income govt service", "सरकारी सेवा से आय"],
    income_agriculture: ["income from agriculture", "income agriculture", "कृषि से आय"],
    income_business: ["income from business", "income business", "व्यवसायिक आय"],
    income_other_sources: ["income from other sources", "income other sources", "अन्य स्रोतों से आय"],
    annual_family_income: ["total annual income", "annual family income", "total income", "कुल आय"],
    category: ["category", "caste category", "reservation category", "श्रेणी"],
    subdivision: ["sub division", "subdivision", "अनुमंडल"],
    block: ["block", "anchal", "circle", "प्रखंड", "अंचल"],
    ward: ["ward", "ward number", "ward no", "वार्ड संख्या"],
    post_office: ["post office", "डाकघर"],
    police_station: ["police station", "थाना"],
    occupation: ["occupation", "profession", "पेशा"],
    annual_family_income: ["annual family income", "family income", "वार्षिक आय"],
    tenth_board: ["10th board", "class 10 board", "matric board"],
    tenth_roll_number: ["10th roll number", "matric roll number"],
    tenth_passing_year: ["10th passing year", "matric passing year"],
    tenth_percentage: ["10th percentage", "matric percentage"],
    twelfth_board: ["12th board", "class 12 board", "intermediate board"],
    twelfth_roll_number: ["12th roll number", "intermediate roll number"],
    twelfth_passing_year: ["12th passing year", "intermediate passing year"],
    twelfth_percentage: ["12th percentage", "intermediate percentage"]
  };
  const fieldDefs = Array.isArray(payload.fields) ? payload.fields : [];

  function fieldClues(el) {
    const labels = [];
    if (el.labels) for (const label of el.labels) labels.push(label.innerText || label.textContent || "");
    const parentLabel = el.closest?.("label");
    if (parentLabel) labels.push(parentLabel.innerText || parentLabel.textContent || "");
    const id = el.getAttribute("id") || el.id;
    if (id && typeof document.querySelector === "function") {
      try {
        const explicit = document.querySelector('label[for="' + CSS.escape(id) + '"]');
        if (explicit) labels.push(explicit.innerText || explicit.textContent || "");
      } catch (_) {}
    }
    for (const attribute of ["aria-labelledby", "aria-describedby"]) {
      for (const ref of (el.getAttribute(attribute) || "").split(/\s+/).filter(Boolean)) {
        const node = document.getElementById?.(ref);
        if (node) labels.push(node.innerText || node.textContent || "");
      }
    }
    const group = el.closest?.(".form-group,.form-field,.field,.form-row,.input-group,.mb-3,.row,tr,fieldset,.control-group");
    if (group) {
      const groupLabel = group.querySelector?.("label,.form-label,.control-label,[data-label],legend,th");
      if (groupLabel && groupLabel !== el) labels.push(groupLabel.innerText || groupLabel.textContent || "");
      const cell = el.closest?.("td");
      if (cell && cell.previousElementSibling) labels.push(cell.previousElementSibling.innerText || cell.previousElementSibling.textContent || "");
      else if (!groupLabel && group.children && group.children.length <= 3) labels.push(group.innerText || group.textContent || "");
    }
    const prev = el.previousElementSibling;
    if (prev && /^(LABEL|SPAN|DIV|P|B|STRONG|TH|TD)$/.test(prev.tagName)) labels.push(prev.innerText || prev.textContent || "");
    return labels.filter(Boolean).join(" ");
  }
  function isSensitive(el, labels) {
    const clues = norm([el.name, el.id, el.type, el.getAttribute("autocomplete"), el.getAttribute("placeholder"), el.getAttribute("aria-label"), labels].filter(Boolean).join(" "));
    const hasNameClue = /(^|_)(name|first_name|middle_name|last_name|full_name)(_|$)/.test(clues);
    const hasAadhaarNumberClue = /(^|_)(aadhaar|aadhar)_(number|no|id)(_|$)|(^|_)(uid|uidai)_(number|no|id)(_|$)/.test(clues);
    const aadhaarOnlyClue = /(^|_)(aadhaar|aadhar)(_|$)/.test(clues) && !hasNameClue;
    const hasPanNumberClue = /(^|_)(pan)_(number|no|id)(_|$)/.test(clues);
    return hasAadhaarNumberClue || aadhaarOnlyClue || hasPanNumberClue ||
      /(^|_)(captcha|otp|one_time_code|security_code|password|passcode|ekyc|e_kyc|cvv|credit_card|debit_card|card_number|cardholder|transaction_pin|payment|bank_account|account_number|account_no|upi_id|ifsc|e_sign|esign|signature)(_|$)/.test(clues) ||
      el.type === "password" || el.type === "file" || el.type === "hidden" ||
      el.type === "submit" || el.type === "button" || el.type === "reset";
  }
  function findValue(el) {
    const labels = fieldClues(el);
    if (isSensitive(el, labels)) return undefined;
    const candidates = [el.name, el.id, el.getAttribute("placeholder"),
      el.getAttribute("aria-label"), labels].map(norm).filter(Boolean);
    for (const key of Object.keys(data)) {
      if (candidates.some(candidate => matchesField(candidate, key)) && data[key] != null && String(data[key]).trim()) return data[key];
    }
    for (const def of fieldDefs) {
      const key = norm(def.key || def.name || "");
      const label = norm(def.label || def.name || "");
      if (candidates.some(candidate => matchesField(candidate, key) || matchesField(candidate, label))) {
        const value = resolveProfileValue(def.key || def.name, def.label || def.name, def.autofill || def.autofillKey || "");
        if (value != null && String(value).trim()) return value;
      }
    }
    for (const [group, names] of Object.entries(aliases)) {
      if (names.some(alias => candidates.some(candidate => matchesField(candidate, alias)))) {
        const value = resolveProfileValue(group, labels, "");
        if (value != null && String(value).trim()) return value;
      }
    }
    return undefined;
  }
  function getControls() {
    return [...document.querySelectorAll("input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=file]):not([type=password]),select,textarea")]
      .filter(el => !el.disabled && el.getClientRects().length);
  }
  async function waitForFormReady() {
    // Government portals often render controls after their initial page load.
    // Wait for the visible control count to settle, with a bounded timeout.
    let previous = -1, stable = 0, controls = [];
    for (let elapsed = 0; elapsed < 3500; elapsed += 250) {
      controls = getControls();
      if (controls.length > 0 && controls.length === previous) stable++;
      else stable = 0;
      previous = controls.length;
      if (stable >= 2) break;
      await wait(250);
    }
    return getControls();
  }
  function setNativeValue(el, value) {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype :
      el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, String(value)); else el.value = String(value);
    for (const type of ["input", "change", "blur"]) {
      el.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
    }
  }
  const controls = await waitForFormReady();
  const preflight = controls.map(el => ({ el, value: findValue(el) }));
  const mappedCount = preflight.filter(item => item.value !== undefined).length;
  const requiredUnmatchedBeforeFill = preflight.filter(item => (item.el.required || item.el.getAttribute("aria-required") === "true") && item.value === undefined).length;
  const iframeCount = document.querySelectorAll("iframe").length;
  const capabilityStatus = mappedCount === 0 ? "NOT SUPPORTED" :
    (requiredUnmatchedBeforeFill > 0 || iframeCount > 0 ? "PARTIAL SUPPORT" : "SUPPORTED");

  const panel = document.createElement("section");
  panel.style.cssText = "position:fixed;z-index:2147483647;top:12px;right:12px;max-width:min(370px,92vw);background:#fff;color:#172033;border:2px solid #168b9b;border-radius:12px;padding:14px;box-shadow:0 8px 32px #0003;font:14px Arial;max-height:75vh;overflow:auto";
  panel.innerHTML = "<strong>Form Fill Mitra — Autofill</strong><p id='ffm-progress'>Checking portal compatibility…</p><button id='ffm-stop' type='button' style='padding:8px 12px'>Stop filling</button>";
  document.body.appendChild(panel);
  const progress = panel.querySelector("#ffm-progress");
  const stopButton = panel.querySelector("#ffm-stop");
  let cancelled = false;
  stopButton.addEventListener("click", () => {
    cancelled = true;
    stopButton.disabled = true;
    progress.textContent = "Stopping safely…";
  });

  const capabilityMessage = "Form Fill Mitra portal compatibility check\n\nStatus: " + capabilityStatus +
    "\nVisible fields: " + controls.length + "\nFields with matching saved data: " + mappedCount +
    "\nRequired fields without a match: " + requiredUnmatchedBeforeFill +
    (iframeCount ? "\nEmbedded frames detected: " + iframeCount + " (their fields may need manual entry)." : "") +
    "\n\nOnly matching, empty fields will be filled at a steady pace. Existing values will be preserved. Continue?";
  if (!confirm(capabilityMessage)) {
    panel.remove();
    window.__FFM_AUTOFILL_RUNNING__ = false;
    return;
  }

  let filled = 0, skippedExisting = 0, unmatched = 0, invalid = 0, verified = 0;
  const matched = [];
  for (let index = 0; index < preflight.length; index++) {
    if (cancelled) break;
    const { el, value } = preflight[index];
    progress.textContent = "Filling supported fields: " + (index + 1) + " / " + preflight.length;
    if (value === undefined) {
      if (el.required || el.getAttribute("aria-required") === "true") unmatched++;
      continue;
    }
    const isChoice = el.type === "checkbox" || el.type === "radio";
    const current = String(el.value ?? "").trim();
    const desired = String(value).trim();
    if (!isChoice && current && norm(current) !== norm(desired)) {
      skippedExisting++;
      continue;
    }
    if (el.type === "checkbox" || el.type === "radio") {
      const desiredNorm = norm(value);
      const optionText = norm(el.value + " " + (el.labels?.[0]?.innerText || ""));
      let shouldSelect;
      if (el.type === "radio") {
        // Radio choices must match exactly. Substring matching can confuse
        // values such as "Male" and "Female" and select the wrong answer.
        const optionValue = norm(el.value);
        const optionLabel = norm(el.labels?.[0]?.innerText || el.getAttribute("aria-label") || "");
        const positiveValues = ["true", "yes", "1", "हाँ", "हां"];
        const negativeValues = ["false", "no", "0", "नहीं", "नही"];
        shouldSelect = optionValue === desiredNorm || optionLabel === desiredNorm ||
          (positiveValues.includes(desiredNorm) && (positiveValues.includes(optionValue) || positiveValues.includes(optionLabel))) ||
          (negativeValues.includes(desiredNorm) && (negativeValues.includes(optionValue) || negativeValues.includes(optionLabel)));
      } else {
        shouldSelect = ["true", "yes", "1", "हाँ", "हां"].includes(desiredNorm) ||
          desiredNorm === optionText || optionText.includes(desiredNorm);
      }
      if (shouldSelect) {
        el.checked = true;
        for (const type of ["input", "change", "blur"]) {
          el.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
        }
        filled++;
        matched.push({ el, expected: true });
      } else if (el.required) unmatched++;
    } else if (el.tagName === "SELECT") {
      const wanted = norm(value);
      const findOption = () => [...el.options].find(option => norm(option.value) === wanted && norm(option.value)) ||
        [...el.options].find(option => norm(option.text) === wanted && norm(option.text)) ||
        [...el.options].find(option => norm(option.text).length > 1 && (norm(option.text).includes(wanted) || wanted.includes(norm(option.text))));
      let option = findOption();
      for (let retry = 0; !option && retry < 6 && !cancelled; retry++) {
        await wait(250);
        option = findOption();
      }
      if (option && !cancelled) {
        setNativeValue(el, option.value);
        filled++;
        matched.push({ el, expected: option.value });
      } else if (el.required) unmatched++;
    } else {
      let nextValue = String(value);
      if (el.type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(nextValue)) {
        const match = nextValue.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
        if (match) nextValue = match[3] + "-" + match[2].padStart(2, "0") + "-" + match[1].padStart(2, "0");
      }
      setNativeValue(el, nextValue);
      if (el.checkValidity && !el.checkValidity()) invalid++;
      filled++;
      matched.push({ el, expected: nextValue });
    }
    // A short, fixed pause lets dependent controls and framework event handlers settle.
    // It is for page stability, not to disguise automation or bypass portal restrictions.
    await wait(140);
  }

  verified = matched.filter(({ el, expected }) => {
    if (el.type === "checkbox" || el.type === "radio") return el.checked === Boolean(expected);
    return norm(el.value) === norm(expected);
  }).length;
  const mismatched = matched.length - verified;
  progress.textContent = (cancelled ? "Stopped by user. " : "Finished. ") +
    "Filled: " + filled + " | Verified: " + verified + " | Unmatched required: " + unmatched +
    " | Existing values preserved: " + skippedExisting + " | Mismatched: " + mismatched +
    " | Validation warnings: " + invalid +
    ". Review every field. CAPTCHA, OTP, payment, e-sign and final submission remain manual.";
  stopButton.textContent = "Close report";
  stopButton.disabled = false;
  stopButton.addEventListener("click", () => panel.remove(), { once: true });
  window.__FFM_AUTOFILL_DONE__ = true;
  window.__FFM_AUTOFILL_RUNNING__ = false;
})();