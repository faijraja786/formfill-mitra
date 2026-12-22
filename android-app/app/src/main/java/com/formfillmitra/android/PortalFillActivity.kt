package com.formfillmitra.android

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.ViewGroup
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONArray
import org.json.JSONObject

class PortalFillActivity : Activity() {
    private lateinit var store: ProfileStore
    private lateinit var webView: WebView
    private lateinit var status: TextView
    private lateinit var fillButton: Button
    private lateinit var payload: JSONObject
    private val allowedDomains = mutableSetOf<String>()
    private var pageReady = false
    private var fillInProgress = false
    private var fillRunId = 0
    private val reportHandler = Handler(Looper.getMainLooper())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = ProfileStore(this)
        val raw = store.pendingApplication()
        if (raw.isBlank()) { finish(); return }
        payload = runCatching { JSONObject(raw) }.getOrElse {
            store.clearPendingApplication()
            finish()
            return
        }
        val domains = payload.optJSONArray("allowedDomains") ?: JSONArray()
        for (i in 0 until domains.length()) {
            domains.optString(i).lowercase().trim().trimEnd('.')
                .takeIf { it.isNotBlank() }?.let(allowedDomains::add)
        }
        val initialUrl = intent.getStringExtra("portal_url")
            ?: payload.optString("portalEntryUrl").ifBlank { payload.optString("officialLink") }
        if (!isAllowedHttps(initialUrl)) { finish(); return }
        render(initialUrl)
    }

    private fun render(initialUrl: String) {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(0xFFF5FAFF.toInt())
            setPadding(dp(12), dp(10), dp(12), dp(8))
        }
        setContentView(root)
        root.addView(TextView(this).apply {
            text = "Form Fill Mitra — Official Portal"
            textSize = 18f
            setTextColor(0xFF111827.toInt())
        })
        status = TextView(this).apply {
            text = "Opening the administrator-approved portal. Review the page before filling."
            textSize = 13f
            setTextColor(0xFF334155.toInt())
            setPadding(0, dp(6), 0, dp(8))
        }
        root.addView(status)
        fillButton = Button(this).apply {
            text = "Fill supported fields now"
            isEnabled = false
            setOnClickListener { startPacedFill() }
        }
        root.addView(fillButton, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ))
        root.addView(Button(this).apply {
            text = "Optional Chrome fallback — manual suggestions only"
            setOnClickListener {
                android.app.AlertDialog.Builder(this@PortalFillActivity)
                    .setTitle("Chrome fallback")
                    .setMessage("This leaves Form Fill Mitra. Chrome may show a Form Fill Mitra suggestion only after you tap a field; it will NOT automatically fill the page. Stay here for the in-app automatic filling.")
                    .setNegativeButton("Stay in Form Fill Mitra", null)
                    .setPositiveButton("Open Chrome") { _, _ ->
                        val target = Uri.parse(webView.url ?: initialUrl)
                        val chromeIntent = Intent(Intent.ACTION_VIEW, target).setPackage("com.android.chrome")
                        try {
                            startActivity(chromeIntent)
                        } catch (_: Exception) {
                            startActivity(Intent(Intent.ACTION_VIEW, target))
                        }
                    }
                    .show()
            }
        }, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ))
        root.addView(Button(this).apply {
            text = "Optional Chrome fallback settings — suggestions only, not automatic filling"
            setOnClickListener {
                try {
                    startActivity(
                        Intent(Settings.ACTION_REQUEST_SET_AUTOFILL_SERVICE)
                            .setData(Uri.parse("package:$packageName"))
                    )
                } catch (_: Exception) {
                    status.text = "Open Android Settings > Passwords & accounts > Autofill service and select Form Fill Mitra. This only enables optional Chrome suggestions; in-app automatic filling does not need it."
                }
            }
        }, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ))

        webView = WebView(this)
        webView.settings.javaScriptEnabled = true
        webView.settings.domStorageEnabled = true
        webView.settings.allowFileAccess = false
        webView.settings.allowContentAccess = false
        webView.settings.javaScriptCanOpenWindowsAutomatically = false
        webView.settings.setSupportMultipleWindows(false)
        webView.webChromeClient = WebChromeClient()
        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val target = request.url.toString()
                if (isAllowedHttps(target)) return false
                status.text = "This page redirected outside the approved portal domains. Open it in Chrome if expected. Autofill is disabled on unapproved domains."
                return true
            }
            override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
                fillRunId += 1
                fillInProgress = false
                pageReady = false
                fillButton.isEnabled = false
                status.text = "Loading official portal…"
            }
            override fun onPageFinished(view: WebView, url: String) {
                val approvedDomain = isAllowedHttps(url)
                val exactVerifiedRoute = isVerifiedRoute(url)
                val unverifiedTrialAllowed = payload.optBoolean("allowUnverifiedAttempt", false)
                val serviceDetailsOnly = isServiceDescriptionPage(url)
                pageReady = approvedDomain && (exactVerifiedRoute || unverifiedTrialAllowed) && !serviceDetailsOnly
                fillButton.isEnabled = pageReady
                when {
                    !approvedDomain -> status.text = "Autofill is disabled because this page is not on the approved domain list."
                    serviceDetailsOnly -> status.text = "Service details page loaded. Tap Apply / Apply Online on the official page. Autofill becomes available only on the actual application page."
                    !exactVerifiedRoute && unverifiedTrialAllowed -> {
                        fillButton.text = "Try filling supported fields (unverified)"
                        status.text = "Application route is not yet verified. You may manually tap the button to attempt matching fields on this approved HTTPS domain. Nothing is submitted; review every value."
                    }
                    !exactVerifiedRoute -> status.text = "This page is not the exact route verified in Final Review. Autofill is disabled; complete it manually."
                    else -> {
                        fillButton.text = "Fill supported fields now"
                        status.text = "Verified application page loaded. Checking supported fields…"
                        fillButton.postDelayed({
                            if (pageReady && !isFinishing && !isDestroyed &&
                                isAllowedHttps(webView.url.orEmpty()) &&
                                isVerifiedRoute(webView.url.orEmpty()) &&
                                !isServiceDescriptionPage(webView.url.orEmpty())) {
                                startPacedFill()
                            }
                        }, 350L)
                    }
                }
            }
        }
                root.addView(webView, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f
        ))
        webView.loadUrl(initialUrl)
    }

    private fun isAllowedHttps(raw: String): Boolean {
        val uri = runCatching { Uri.parse(raw) }.getOrNull() ?: return false
        if (uri.scheme != "https" || uri.host.isNullOrBlank() || !uri.userInfo.isNullOrBlank()) return false
        val host = uri.host!!.lowercase().trimEnd('.')
        return allowedDomains.any { host == it }
    }

    private fun canonicalPortalUrl(raw: String): String? {
        val uri = runCatching { Uri.parse(raw) }.getOrNull() ?: return null
        if (uri.scheme != "https" || uri.host.isNullOrBlank() || !uri.userInfo.isNullOrBlank()) return null
        val builder = uri.buildUpon().clearQuery().fragment(null)
        for (name in uri.queryParameterNames.toList().sorted()) {
            uri.getQueryParameters(name).forEach { value -> builder.appendQueryParameter(name, value) }
        }
        return builder.build().toString()
    }

    private fun isVerifiedRoute(raw: String): Boolean {
        val expected = payload.optString("portalEntryUrl").ifBlank { payload.optString("officialLink") }
        val currentCanonical = canonicalPortalUrl(raw) ?: return false
        val expectedCanonical = canonicalPortalUrl(expected) ?: return false
        return currentCanonical == expectedCanonical
    }

    private fun isServiceDescriptionPage(raw: String): Boolean {
        val uri = runCatching { Uri.parse(raw) }.getOrNull() ?: return false
        return uri.host.equals("serviceonline.bihar.gov.in", ignoreCase = true) &&
            uri.path.equals("/getServiceDesc.html", ignoreCase = true)
    }

    private fun startPacedFill() {
        val currentUrl = webView.url.orEmpty()
        val exactVerifiedRoute = isVerifiedRoute(currentUrl)
        val unverifiedTrialAllowed = payload.optBoolean("allowUnverifiedAttempt", false)
        if (!pageReady || !isAllowedHttps(currentUrl) || (!exactVerifiedRoute && !unverifiedTrialAllowed) || isServiceDescriptionPage(currentUrl)) {
            status.text = "Autofill is available only on the approved HTTPS application page."
            return
        }
        if (fillInProgress) {
            status.text = "The current Autofill check is already running. Please wait for its result."
            return
        }
        fillInProgress = true
        val runId = ++fillRunId
        fillButton.isEnabled = false
        status.text = "Checking visible form fields…"
        val quotedPayload = JSONObject.quote(payload.toString())
        status.text = "Filling matching fields… Please wait for the portal check."
        val script = """
            document.documentElement.removeAttribute("data-ffm-autofill-report");
            (async function() {
              const payload = JSON.parse($quotedPayload);
              const data = Object.assign({}, payload.applicant || {}, payload.answers || {});
              const norm = value => String(value == null ? "" : value)
                .replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase()
                .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
                .replace(/[^a-z0-9\u0900-\u097f]+/g, "_").replace(/^_+|_+$/g, "");
              // Exact normalized matches only; never map a relative's name to the applicant's name.
              const matchesField = (candidate, key) => {
                const normalizedKey = norm(key);
                return Boolean(normalizedKey) && candidate === normalizedKey;
              };
              const aliases = {
                full_name:["full_name","fullname","applicant_name","name_of_applicant","candidate_name","आवेदक_का_नाम","आवेदिका_का_नाम"],
                first_name:["first_name","first_name_as_per_aadhaar","pan_first","fname","given_name","प्रथम_नाम"],
                middle_name:["middle_name","middle_name_as_per_aadhaar","pan_middle","mname","मध्य_नाम"],
                last_name:["last_name","last_name_as_per_aadhaar","surname","pan_last","lname","family_name","उपनाम"],
                father_name:["father_name","fathername","guardian_name","name_of_father","पिता_का_नाम"],
                mother_name:["mother_name","mothername","name_of_mother","माता_का_नाम"],
                husband_name:["husband_name","husbandname","पति_का_नाम"],
                mobile:["mobile","mobile_number","phone","phone_number","contact_number","मोबाइल_नंबर"],
                email:["email","email_address","ईमेल"], dob:["dob","date_of_birth","birth_date","birthdate","जन्म_तिथि"],
                state:["state","state_name","राज्य"], district:["district","district_name","जिला"],
                subdivision:["subdivision","sub_division","अनुमंडल"], block:["block","प्रखंड","खंड"],
                village:["village","village_name","village_town","village_city","town","city","ग्राम"],
                post_office:["post_office","postoffice","डाकघर"], police_station:["police_station","policestation","थाना"],
                ward:["ward","ward_number","ward_no","वार्ड_संख्या"],
                pincode:["pincode","pin_code","postal_code","पिन_कोड"],
                gender:["gender","sex","लिंग"], category:["category","caste_category","श्रेणी"],
                pan_application_type:["pan_application_type","application_type","pan_type"],
                applicant_category:["applicant_category","applicant_type","pan_applicant_category"],
                is_indian_citizen:["is_indian_citizen","citizen_of_india","whether_citizen_of_india","indian_citizen"],
                address:["address","full_address","permanent_address","present_address","पता"],
                occupation:["occupation","profession","पेशा"],
                annual_family_income:["annual_family_income","annualfamilyincome","family_income","total_annual_income","total_income","कुल_आय"],
                tenth_board:["tenth_board","tenthboard","10th_board","matric_board"],
                tenth_roll_number:["tenth_roll_number","tenthrollnumber","10th_roll_number","matric_roll"],
                tenth_passing_year:["tenth_passing_year","tenthpassingyear","10th_passing_year","matric_year"],
                tenth_percentage:["tenth_percentage","tenthpercentage","10th_percentage","matric_percentage"],
                twelfth_board:["twelfth_board","twelfthboard","12th_board","intermediate_board"],
                twelfth_roll_number:["twelfth_roll_number","twelfthrollnumber","12th_roll_number","intermediate_roll"],
                twelfth_passing_year:["twelfth_passing_year","twelfthpassingyear","12th_passing_year","intermediate_year"],
                twelfth_percentage:["twelfth_percentage","twelfthpercentage","12th_percentage","intermediate_percentage"]
              };
              const defs = Array.isArray(payload.fields) ? payload.fields : [];
              const getLabels = el => {
                const doc = el.ownerDocument || document;
                const out = [];
                if (el.labels) for (const label of el.labels) out.push(label.innerText || label.textContent || "");
                const parent = el.closest("label");
                if (parent) out.push(parent.innerText || parent.textContent || "");
                for (const id of (el.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean)) {
                  const node = doc.getElementById(id);
                  if (node) out.push(node.innerText || node.textContent || "");
                }
                for (const id of (el.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean)) {
                  const node = doc.getElementById(id);
                  if (node) out.push(node.innerText || node.textContent || "");
                }
                if (el.id) {
                  const explicit = doc.querySelector('label[for="' + CSS.escape(el.id) + '"]');
                  if (explicit) out.push(explicit.innerText || explicit.textContent || "");
                }
                const group = el.closest(".form-group,.form-field,.field,.form-row,.input-group,.mb-3,.row,tr,td,fieldset");
                if (group) {
                  const label = group.querySelector("label,.form-label,.control-label,[data-label],legend,th");
                  if (label && label !== el) out.push(label.innerText || label.textContent || "");
                  const cells = group.querySelectorAll("td,th");
                  if (cells.length > 1) {
                    const cell = el.closest("td");
                    const index = cell ? Array.from(cells).indexOf(cell) : -1;
                    if (index > 0) out.push(cells[index - 1].innerText || cells[index - 1].textContent || "");
                  }
                }
                const previous = el.previousElementSibling;
                if (previous && /^(LABEL|SPAN|B|STRONG)$/i.test(previous.tagName)) {
                  out.push(previous.innerText || previous.textContent || "");
                }
                return out.filter(Boolean).join(" ");
              };
              const valueFor = el => {
                const label = getLabels(el);
                const clues = norm([el.name,el.id,el.placeholder,el.getAttribute("aria-label"),el.getAttribute("autocomplete"),label].filter(Boolean).join(" "));
                const hasNameClue = /(^|_)(name|first_name|middle_name|last_name|full_name)(_|$)/.test(clues);
                const hasAadhaarNumberClue = /(^|_)(aadhaar|aadhar)_(number|no|id)(_|$)|(^|_)(uid|uidai)_(number|no|id)(_|$)/.test(clues);
                const aadhaarOnlyClue = /(^|_)(aadhaar|aadhar)(_|$)/.test(clues) && !hasNameClue;
                const hasPanNumberClue = /(^|_)(pan)_(number|no|id)(_|$)/.test(clues);
                if (hasAadhaarNumberClue || aadhaarOnlyClue || hasPanNumberClue || /(^|_)(captcha|otp|one_time_code|security_code|password|passcode|ekyc|e_kyc|cvv|credit_card|debit_card|card_number|cardholder|transaction_pin|payment|bank_account|account_number|account_no|upi_id|ifsc|e_sign|esign|signature)(_|$)/.test(clues)) return undefined;
                const candidates = [el.name,el.id,el.placeholder,el.getAttribute("aria-label"),label].map(norm).filter(Boolean);
                // A generic first_name/name attribute must not override a label
                // identifying the field as a relative's name (father, guardian, etc.).
                const relativeNameTokens = ["father","mother","guardian","husband","spouse","parent",
                  "son","daughter","child","nominee","representative"];
                const applicantNameKeys = new Set(["name","full_name","fullname","applicant_name","name_of_applicant",
                  "candidate_name","first_name","firstname","middle_name","middlename","last_name","lastname",
                  "surname","given_name","family_name","fname","mname","lname","pan_first","pan_middle","pan_last"]);
                const hasRelativeNameClue = relativeNameTokens.some(token => new RegExp("(^|_)" + token + "(_|$)").test(clues));
                if (hasRelativeNameClue && candidates.some(candidate => applicantNameKeys.has(candidate))) return undefined;
                for (const key of Object.keys(data)) {
                  if (candidates.some(candidate => matchesField(candidate, key)) && data[key] != null && String(data[key]).trim()) return data[key];
                }
                for (const def of defs) {
                  const keys = [def.key,def.name,def.label,def.autofill,def.autofillKey].filter(Boolean).map(norm);
                  if (keys.some(key => candidates.some(candidate => matchesField(candidate, key)))) {
                    for (const key of [def.key,def.name,def.autofill,def.autofillKey,def.label]) {
                      const match = Object.keys(data).find(k => norm(k) === norm(key));
                      if (match && String(data[match]).trim()) return data[match];
                    }
                  }
                }
                for (const [group,names] of Object.entries(aliases)) {
                  if (names.some(name => candidates.some(candidate => matchesField(candidate, name)))) {
                    const match = Object.keys(data).find(k => [group,...names].some(name => norm(k) === norm(name)));
                    if (match && String(data[match]).trim()) return data[match];
                  }
                }
                return undefined;
              };
              const documents = [];
              const roots = [];
              const seenRoots = new Set();
              const frameStats = { total: 0, accessible: 0, inaccessible: 0 };
              const collectShadowRoots = root => {
                if (!root || seenRoots.has(root)) return;
                seenRoots.add(root);
                roots.push(root);
                let nodes = [];
                try { nodes = Array.from(root.querySelectorAll("*")); } catch (_) {}
                for (const node of nodes) {
                  try { if (node.shadowRoot) collectShadowRoots(node.shadowRoot); } catch (_) {}
                }
              };
              const collectDocuments = (doc, depth) => {
                if (!doc || depth > 5 || documents.includes(doc)) return;
                documents.push(doc);
                collectShadowRoots(doc);
                let frames = [];
                try { frames = Array.from(doc.querySelectorAll("iframe,frame")); } catch (_) {}
                frameStats.total += frames.length;
                for (const frame of frames) {
                  try {
                    const child = frame.contentDocument || (frame.contentWindow && frame.contentWindow.document);
                    if (child && child.documentElement) {
                      frameStats.accessible++;
                      collectDocuments(child, depth + 1);
                    } else {
                      frameStats.inaccessible++;
                    }
                  } catch (_) {
                    frameStats.inaccessible++;
                  }
                }
              };
              const collect = () => {
                documents.length = 0;
                roots.length = 0;
                seenRoots.clear();
                frameStats.total = 0;
                frameStats.accessible = 0;
                frameStats.inaccessible = 0;
                collectDocuments(document, 0);
                const selector = "input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=file]):not([type=password]),select,textarea";
                return roots.flatMap(root => {
                  try {
                    return Array.from(root.querySelectorAll(selector))
                      .filter(el => !el.disabled && el.getClientRects().length);
                  } catch (_) {
                    return [];
                  }
                });
              };
              let previous = -1, stable = 0, controls = [];
              for (let elapsed=0; elapsed<12000; elapsed+=250) {
                controls = collect();
                if (controls.length > 0 && controls.length === previous) stable++; else stable=0;
                previous = controls.length;
                if (stable >= 3) break;
                await new Promise(resolve => setTimeout(resolve,250));
              }
              controls = collect();
              const matches = controls.map(el => ({el,value:valueFor(el)}));
              const mapped = matches.filter(item => item.value !== undefined);
              const setNativeValue = (el, value) => {
                const win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
                const proto = el.tagName === "TEXTAREA" ? win.HTMLTextAreaElement.prototype :
                  el.tagName === "SELECT" ? win.HTMLSelectElement.prototype : win.HTMLInputElement.prototype;
                const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
                if (setter) setter.call(el, String(value)); else el.value = String(value);
                for (const type of ["input", "change", "blur"]) {
                  el.dispatchEvent(new win.Event(type, { bubbles: true, composed: true }));
                }
              };
              let filled=0, skipped=0, unmatched=0, invalid=0, verified=0;
              const expectedValues = new Map();
              for (const item of matches) {
                const el = item.el, value = item.value;
                if (value === undefined) { if (el.required || el.getAttribute("aria-required") === "true") unmatched++; continue; }
                const isChoice = el.type === "checkbox" || el.type === "radio";
                const current = String(el.value ?? "").trim();
                const selectedOption = el.tagName === "SELECT" ? el.options[el.selectedIndex] : null;
                const placeholderSelect = el.tagName === "SELECT" && (!current || (el.selectedIndex === 0 && /select|choose|please|^--/i.test(selectedOption?.text || "")));
                if (!isChoice && current && !placeholderSelect) {
                  if (norm(current) !== norm(value)) skipped++;
                  continue;
                }
                if (isChoice) {
                  const wanted = (Array.isArray(value) ? value : [value]).map(norm).filter(Boolean);
                  const optionValues = [el.value, ...(el.labels ? Array.from(el.labels).map(label => label.innerText || label.textContent || "") : []), getLabels(el)]
                    .map(norm).filter(Boolean);
                  const normalizedChoice = typeof value === "string" ? value.trim().toLowerCase() : value;
                  const affirmative = [true, "true", "yes", "1", "हाँ", "हां"].includes(normalizedChoice);
                  const negative = [false, "false", "no", "0", "नहीं", "नही"].includes(normalizedChoice);
                  const booleanChoice = affirmative || negative;
                  const shouldCheck = el.type === "radio"
                    ? wanted.some(item => optionValues.includes(item))
                    : (booleanChoice ? affirmative : wanted.some(item => optionValues.includes(item)));
                  if (!shouldCheck) continue;
                  el.checked = true;
                  const win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
                  for (const type of ["input", "change", "blur"]) {
                    el.dispatchEvent(new win.Event(type, { bubbles: true, composed: true }));
                  }
                  expectedValues.set(el, true);
                  filled++;
                  await new Promise(resolve => setTimeout(resolve, 160));
                  continue;
                }
                let nextValue = String(value);
                if (el.tagName === "SELECT") {
                  const wanted = norm(value);
                  const findOption = () => Array.from(el.options).find(o => norm(o.value) === wanted && norm(o.value)) ||
                    Array.from(el.options).find(o => norm(o.text) === wanted && norm(o.text));
                  let option = findOption();
                  for (let retry = 0; !option && retry < 8; retry++) {
                    await new Promise(resolve => setTimeout(resolve, 250));
                    option = findOption();
                  }
                  if (!option) { if (el.required || el.getAttribute("aria-required") === "true") unmatched++; continue; }
                  nextValue = option.value;
                } else if (el.type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(nextValue)) {
                  const match = nextValue.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
                  if (match) nextValue = match[3] + "-" + match[2].padStart(2, "0") + "-" + match[1].padStart(2, "0");
                }
                setNativeValue(el, nextValue);
                expectedValues.set(el, nextValue);
                if (el.checkValidity && !el.checkValidity()) invalid++;
                filled++;
                await new Promise(resolve => setTimeout(resolve, 160));
              }
              for (const [el, expected] of expectedValues) {
                const actual = el.tagName === "SELECT"
                  ? String(el.value ?? "")
                  : String(el.value ?? "");
                if ((el.type === "checkbox" || el.type === "radio") ? el.checked === Boolean(expected) : norm(actual) === norm(expected)) verified++;
              }
              const blockedFrames = frameStats.inaccessible > 0;
              const resultStatus = mapped.length === 0
                ? (blockedFrames ? "PARTIAL_SUPPORT" : "NOT_SUPPORTED")
                : (unmatched || blockedFrames ? "PARTIAL_SUPPORT" : "SUPPORTED");
              return JSON.stringify({
                status: resultStatus,
                visible: controls.length, mapped: mapped.length, filled: filled, verified: verified,
                unmatched: unmatched, skipped: skipped, invalid: invalid,
                iframeCount: frameStats.total, accessibleFrames: frameStats.accessible,
                inaccessibleFrames: frameStats.inaccessible,
                pageTitle: String(document.title || "").slice(0, 120),
                pageUrl: String(location.href || "").slice(0, 240)
              });
            })().then(function(report) {
              document.documentElement.setAttribute("data-ffm-autofill-report", report);
            }).catch(function(error) {
              document.documentElement.setAttribute("data-ffm-autofill-report", JSON.stringify({
                status: "ERROR", error: String(error && error.message || error)
              }));
            });
            "FFM_STARTED";
        """.trimIndent()
        webView.evaluateJavascript(script) {
            if (runId == fillRunId) pollAutofillReport(0, runId)
        }
    }

    private fun pollAutofillReport(attempt: Int, runId: Int) {
        if (runId != fillRunId || !::webView.isInitialized || isFinishing || isDestroyed) return
        val readReport = "(function(){return document.documentElement ? document.documentElement.getAttribute('data-ffm-autofill-report') : null;})()"
        webView.evaluateJavascript(readReport) { raw ->
            if (runId != fillRunId) return@evaluateJavascript
            val encoded = runCatching {
                org.json.JSONTokener(raw ?: "null").nextValue() as? String
            }.getOrNull()
            val decoded = encoded?.let { value ->
                if (value.trimStart().startsWith("{")) value
                else runCatching {
                    String(android.util.Base64.decode(value, android.util.Base64.DEFAULT), Charsets.UTF_8)
                }.getOrNull()
            }
            if (!decoded.isNullOrBlank()) {
                webView.evaluateJavascript("document.documentElement.removeAttribute('data-ffm-autofill-report');", null)
                // Store JSON object text once; also accept the older double-encoded form.
                val report = runCatching { JSONObject(decoded) }.getOrElse {
                    runCatching {
                        val nested = org.json.JSONTokener(decoded).nextValue() as? String
                        if (nested.isNullOrBlank()) null else JSONObject(nested)
                    }.getOrNull()
                }
                if (report == null) {
                    status.text = "The portal returned an unreadable Autofill report. Review every field manually; nothing was submitted."
                } else if (report.optString("status") == "ERROR") {
                    status.text = "Autofill could not complete: " + report.optString("error", "portal script error") + ". Review the portal manually."
                } else {
                    val frameSummary = if (report.optInt("iframeCount") > 0) {
                        "\nEmbedded frames: " + report.optInt("iframeCount") +
                            " · Same-origin scanned: " + report.optInt("accessibleFrames") +
                            " · Cross-origin/unavailable: " + report.optInt("inaccessibleFrames")
                    } else ""
                    val pageSummary = report.optString("pageTitle").takeIf { it.isNotBlank() }
                        ?.let { "\nPage: " + it }.orEmpty()
                    val visibleFields = report.optInt("visible")
                    val inaccessibleFrames = report.optInt("inaccessibleFrames")
                    val noFieldsHint = if (visibleFields == 0) {
                        "\nNo editable fields were detected after waiting up to 12 seconds. On PAN, open the official Form 93 application for an Indian citizen; on ServicePlus, tap Apply / Apply Online. If the actual form is visible but fields remain undetected, that portal needs a specific integration and cannot be claimed as supported." +
                            if (inaccessibleFrames > 0) "\nSome embedded fields are outside WebView access because they are in a protected or cross-origin frame. Complete those fields manually or use the clearly labelled optional Chrome suggestion fallback." else ""
                    } else if (inaccessibleFrames > 0) {
                        "\nSome embedded fields are outside WebView access because they are in a protected or cross-origin frame. Complete those fields manually or use the clearly labelled optional Chrome suggestion fallback."
                    } else ""
                    status.text = "Portal check: " + report.optString("status") +
                        "\nVisible: " + report.optInt("visible") + " · Matched: " + report.optInt("mapped") +
                        "\nFilled: " + report.optInt("filled") + " · Verified: " + report.optInt("verified") +
                        "\nRequired unmatched: " + report.optInt("unmatched") + " · Existing values preserved: " + report.optInt("skipped") +
                        "\nValidation warnings: " + report.optInt("invalid") +
                        frameSummary + pageSummary + noFieldsHint +
                        "\nReview every field. CAPTCHA, OTP, payment, e-sign and final submission remain manual."
                }
                fillInProgress = false
                fillButton.isEnabled = pageReady && !isServiceDescriptionPage(webView.url.orEmpty())
            } else if (attempt < 60) {
                reportHandler.postDelayed({ pollAutofillReport(attempt + 1, runId) }, 400L)
            } else {
                status.text = "The portal did not return an Autofill result in time. Some fields may not be supported; review the page manually."
                fillInProgress = false
                fillButton.isEnabled = pageReady && !isServiceDescriptionPage(webView.url.orEmpty())
            }
        }
    }

    override fun onDestroy() {
        if (::webView.isInitialized) {
            webView.stopLoading()
            webView.loadUrl("about:blank")
            webView.clearHistory()
            webView.removeAllViews()
            webView.destroy()
        }
        super.onDestroy()
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
}