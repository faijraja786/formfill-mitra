package com.formfillmitra.android

import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.browser.customtabs.CustomTabsIntent
import org.json.JSONObject
import java.net.URL
import javax.net.ssl.HttpsURLConnection

class MainActivity : Activity() {
    private lateinit var store: ProfileStore
    private lateinit var status: TextView
    private lateinit var autofillSetupStatus: TextView
    private lateinit var autofillDiagnosticsStatus: TextView

    companion object {
        private const val WEBSITE_URL = "https://form-fill-mitra.web.app/"
        private const val API_URL = "https://form-fill-mitra-api-oregon.onrender.com"
        private const val MAX_HANDOFF_AGE_MS = 3 * 60 * 60 * 1000L
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = ProfileStore(this)
        render()
        handleHandoff(intent)
    }

    override fun onResume() {
        super.onResume()
        if (::autofillSetupStatus.isInitialized) updateAutofillSetupStatus()
        if (::autofillDiagnosticsStatus.isInitialized) updateAutofillDiagnostics()
    }

    private fun isFormFillAutofillEnabled(): Boolean {
        val selectedService = Settings.Secure.getString(contentResolver, "autofill_service").orEmpty()
        return selectedService.split(":").any { component ->
            ComponentName.unflattenFromString(component.trim())?.packageName == packageName
        }
    }

    private fun updateAutofillSetupStatus() {
        val selectedService = Settings.Secure.getString(contentResolver, "autofill_service").orEmpty()
        val enabled = selectedService.split(":").any { component ->
            ComponentName.unflattenFromString(component.trim())?.packageName == packageName
        }
        autofillSetupStatus.text = if (enabled) {
            "Android Autofill fallback: Form Fill Mitra is selected. The in-app portal autofill works without this setting. For the optional Chrome fallback, also choose ‘Autofill using another service’ in Chrome."
        } else {
            "Android Autofill fallback: Not enabled. This is optional for the in-app portal autofill. Enable it only if you want to use Chrome as a fallback."
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleHandoff(intent)
    }

    private fun handleHandoff(incoming: Intent?) {
        val uri = incoming?.data ?: return
        if (uri.scheme != "formfillmitra" || uri.host != "handoff") return
        val token = uri.getQueryParameter("token") ?: run {
            status.text = "Application handoff token is missing. Return to Final Review and try again."
            return
        }
        if (!Regex("^[a-f0-9]{64}$").matches(token)) {
            status.text = "Application handoff token is invalid. Return to Final Review and try again."
            return
        }
        status.text = "Receiving your reviewed application securely…"
        Thread {
            var connection: HttpsURLConnection? = null
            try {
                val endpoint = URL("$API_URL/api/mobile-handoffs/exchange")
                connection = (endpoint.openConnection() as HttpsURLConnection).apply {
                    requestMethod = "POST"
                    doOutput = true
                    connectTimeout = 45000
                    readTimeout = 45000
                    setRequestProperty("Accept", "application/json")
                    setRequestProperty("Content-Type", "application/json")
                    setRequestProperty("Cache-Control", "no-store")
                }
                connection.outputStream.bufferedWriter(Charsets.UTF_8).use { writer ->
                    writer.write(JSONObject().put("token", token).toString())
                }
                val code = connection.responseCode
                val stream = if (code in 200..299) connection.inputStream else connection.errorStream
                val responseText = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
                if (code !in 200..299) {
                    val message = try { JSONObject(responseText).optString("error", "The handoff expired or was already used.") }
                        catch (_: Exception) { "The handoff expired or was already used." }
                    throw IllegalStateException(message)
                }
                val payload = JSONObject(responseText).optJSONObject("payload")
                    ?: throw IllegalStateException("The application data could not be read.")
                val decoded = payload.toString()
                val portal = payload.optString("portalEntryUrl").ifBlank { payload.optString("officialLink", "") }
                val parsedPortal = Uri.parse(portal)
                if (parsedPortal.scheme != "https" || parsedPortal.host.isNullOrBlank() || !parsedPortal.userInfo.isNullOrBlank()) {
                    throw IllegalStateException("Only secure HTTPS official portal links are supported.")
                }
                if (!isApprovedPortal(portal, payload)) {
                    throw IllegalStateException("This portal domain is not in the administrator-approved form catalogue. No applicant data was saved or filled.")
                }
                if (!payload.has("applicant") || !payload.has("answers")) {
                    throw IllegalStateException("Application details are incomplete. Return to Final Review and try again.")
                }
                store.savePendingApplication(decoded)
                runOnUiThread {
                    val selectedFormName = payload.optString("formName", "selected service")
                        .ifBlank { "selected service" }.take(100)
                    val unverifiedTrial = payload.optBoolean("allowUnverifiedAttempt", false)
                    status.text = if (unverifiedTrial) {
                        "Application for $selectedFormName received. This route is not verified. After the application page opens, tap “Try filling supported fields (unverified)” only if you choose to test it. Nothing is submitted; review every value."
                    } else {
                        "Application for $selectedFormName received. Opening the verified portal inside Form Fill Mitra. Supported empty fields are checked and filled after the exact application page loads. Review every value; unsupported fields must be completed manually."
                    }
                    Toast.makeText(this, "Application ready. Opening the official portal.", Toast.LENGTH_LONG).show()
                    openExternalPortal(portal)
                    updateAutofillSetupStatus()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    status.text = error.message ?: "Could not receive this application."
                    Toast.makeText(this, status.text, Toast.LENGTH_LONG).show()
                }
            } finally {
                connection?.disconnect()
            }
        }.start()
    }

    private fun startAutofillDemo() {
        val demoUrl = "https://form-fill-mitra.web.app/autofill-test.html"
        val applicant = JSONObject()
            .put("full_name", "Demo Applicant")
            .put("father_name", "Sample Father")
            .put("mobile", "0000000000")
            .put("email", "demo@example.invalid")
            .put("dob", "2000-01-02")
            .put("gender", "Other")
            .put("state", "Bihar")
            .put("district", "Demo District")
            .put("occupation", "Student")
            .put("pincode", "000000")
            .put("address", "Demo Address, Bihar")
        val demoPayload = JSONObject()
            .put("formName", "Autofill Demo — fictional data")
            .put("portalEntryUrl", demoUrl)
            .put("officialLink", demoUrl)
            .put("allowedDomains", org.json.JSONArray().put("form-fill-mitra.web.app"))
            .put("applicant", applicant)
            .put("answers", JSONObject())
            .put("fields", org.json.JSONArray())
        store.savePendingApplication(demoPayload.toString())
        status.text = "Fictional demo data prepared. Opening the local compatibility test page inside Form Fill Mitra."
        openExternalPortal(demoUrl)
    }

    private fun render() {
        val scroll = ScrollView(this)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(22), dp(28), dp(22), dp(28))
            setBackgroundColor(0xFFF5FAFF.toInt())
        }
        scroll.addView(root)
        setContentView(scroll)

        root.addView(TextView(this).apply {
            text = "Form Fill Mitra"
            textSize = 29f
            setTextColor(0xFF1769B8.toInt())
            setPadding(0, 0, 0, dp(8))
        })
        root.addView(TextView(this).apply {
            text = "Your forms, documents and applications — with supported form fields filled inside the app."
            textSize = 15f
            setTextColor(0xFF526579.toInt())
            setPadding(0, 0, 0, dp(20))
        })
        root.addView(button("Open Form Fill Mitra Workspace") {
            CustomTabsIntent.Builder().setShowTitle(true).build()
                .launchUrl(this, Uri.parse(WEBSITE_URL))
        })
        root.addView(button("Run Autofill Demo — fictional data only") {
            startAutofillDemo()
        })
        root.addView(button("Enable Form Fill Mitra Autofill") {
            startActivity(Intent(Settings.ACTION_REQUEST_SET_AUTOFILL_SERVICE).apply {
                data = Uri.parse("package:$packageName")
            })
        })

        autofillSetupStatus = TextView(this).apply {
            textSize = 13f
            setTextColor(0xFF526579.toInt())
            setPadding(0, 0, 0, dp(14))
        }
        root.addView(autofillSetupStatus)
        updateAutofillSetupStatus()
        autofillDiagnosticsStatus = TextView(this).apply {
            textSize = 13f
            setTextColor(0xFF34495E.toInt())
            setPadding(0, 0, 0, dp(18))
        }
        root.addView(autofillDiagnosticsStatus)
        updateAutofillDiagnostics()
        root.addView(button("Refresh Autofill Diagnostics") { updateAutofillDiagnostics() })
        root.addView(button("Enable Form Fill Mitra in Chrome") {
            val chromeSettings = Intent(Intent.ACTION_APPLICATION_PREFERENCES).apply {
                addCategory(Intent.CATEGORY_DEFAULT)
                addCategory(Intent.CATEGORY_APP_BROWSER)
                addCategory(Intent.CATEGORY_PREFERENCE)
                setPackage("com.android.chrome")
            }
            try {
                startActivity(chromeSettings)
            } catch (_: Exception) {
                Toast.makeText(
                    this,
                    "In Chrome open ⋮ > Settings > Autofill services > select ‘Autofill using another service’.",
                    Toast.LENGTH_LONG
                ).show()
                packageManager.getLaunchIntentForPackage("com.android.chrome")?.let { startActivity(it) }
            }
        })
        root.addView(TextView(this).apply {
            text = "How it works\n1. Upload documents and complete the single review screen on the website.\n2. Tap “Open in Form Fill Mitra App” on Final Review.\n3. The approved portal opens inside this app.\n4. When the actual editable form loads, supported empty fields are checked and filled automatically. Use “Fill supported fields now” only to retry.\n5. Fields inside protected or cross-origin frames may need manual entry. Chrome Autofill suggestions are optional and are not silent automatic filling. CAPTCHA, OTP, payment, e-sign and final submission stay manual."
            textSize = 14f
            setTextColor(0xFF34495E.toInt())
            setPadding(0, dp(18), 0, dp(18))
        })
        status = TextView(this).apply {
            textSize = 14f
            setTextColor(0xFF176B48.toInt())
            text = pendingSummary()
            setPadding(0, dp(8), 0, dp(12))
        }
        root.addView(status)
        root.addView(button("Open Last Official Portal") {
            val raw = store.pendingApplication()
            if (raw.isBlank()) {
                Toast.makeText(this, "Complete an application on the website first.", Toast.LENGTH_SHORT).show()
            } else {
                val payload = JSONObject(raw)
                val savedAt = store.pendingApplicationSavedAt()
                if (savedAt <= 0L || System.currentTimeMillis() - savedAt > MAX_HANDOFF_AGE_MS) {
                    store.clearPendingApplication()
                    status.text = "The temporary application handoff expired. Return to Final Review and prepare it again."
                } else {
                    val portal = payload.optString("portalEntryUrl").ifBlank { payload.optString("officialLink", "") }
                    if (isApprovedPortal(portal, payload)) openExternalPortal(portal)
                    else status.text = "The saved portal is not in the administrator-approved domain list. Return to the website and contact the administrator."
                }
            }
        })
        root.addView(button("Clear Temporary Application Data") {
            store.clearPendingApplication()
            status.text = "Temporary application data cleared from this device."
            Toast.makeText(this, "Cleared", Toast.LENGTH_SHORT).show()
        })
        root.addView(TextView(this).apply {
            text = "Your website account, forms, documents, OCR, Personal and Professional workspaces, and Admin tools remain on the existing Form Fill Mitra website. Application handoff data is encrypted on this device and expires after 3 hours. Review every field. CAPTCHA, OTP, payment, e-sign and final submission remain manual on the official portal."
            textSize = 12f
            setTextColor(0xFF718096.toInt())
            setPadding(0, dp(22), 0, 0)
        })
    }

    private fun updateAutofillDiagnostics() {
        if (!::autofillDiagnosticsStatus.isInitialized) return
        val d = getSharedPreferences("ffm_autofill_diagnostics", MODE_PRIVATE)
        val lastAt = d.getLong("last_request_at", 0L)
        if (lastAt == 0L) {
            autofillDiagnosticsStatus.text = "Autofill diagnostics: No field request has reached Form Fill Mitra yet. Open the official form, tap an editable applicant field, then return here and refresh."
            return
        }
        val result = d.getString("last_result", "UNKNOWN").orEmpty()
        val error = d.getString("last_error", "").orEmpty()
        val payload = d.getBoolean("last_payload_present", false)
        val nodes = d.getInt("last_node_count", 0)
        val eligible = d.getInt("last_autofillable_count", 0)
        val matched = d.getInt("last_matched_count", 0)
        val explanation = when (result) {
            "DATASET_READY" -> "A dataset was prepared. If it did not appear, the browser/Android Autofill UI did not display the response."
            "NO_FIELD_MATCH" -> "Android called the service, but no page fields matched the saved application."
            "NO_PENDING_DATA" -> "Android called the service, but no unexpired application data was available."
            "NO_STRUCTURE" -> "Android called the service without a readable page structure."
            "ERROR" -> "The service encountered an internal error: $error."
            else -> "Last request result: $result."
        }
        autofillDiagnosticsStatus.text =
            "Autofill diagnostics (counts only)\nResult: $result\nTemporary application data: ${if (payload) "available" else "not available"}\nPage nodes: $nodes · Autofill-capable: $eligible · Matched: $matched\n$explanation"
    }

    private fun pendingSummary(): String {
        val raw = store.pendingApplication()
        if (raw.isBlank()) return "No application is waiting for Autofill yet."
        val savedAt = store.pendingApplicationSavedAt()
        if (savedAt <= 0L || System.currentTimeMillis() - savedAt > MAX_HANDOFF_AGE_MS) {
            store.clearPendingApplication()
            return "The previous temporary application has expired."
        }
        return try {
            val payload = JSONObject(raw)
            "Ready: " + payload.optString("formName", "Application") +
                (if (payload.optBoolean("allowUnverifiedAttempt", false))
                    "\\nTemporary handoff expires in 3 hours. The route is unverified; tap the manual test button after the application page loads."
                 else
                    "\\nTemporary handoff expires in 3 hours. Open the exact verified route inside this app; supported empty fields are checked and filled.")
        } catch (_: Exception) {
            "Saved application data could not be read. Clear it and prepare the application again."
        }
    }

    private fun isApprovedPortal(url: String, payload: JSONObject): Boolean {
        val host = Uri.parse(url).host?.lowercase()?.trimEnd('.') ?: return false
        val domains = payload.optJSONArray("allowedDomains") ?: return false
        return (0 until domains.length()).any { index ->
            val allowed = domains.optString(index).lowercase().trim().trimEnd('.')
            allowed.isNotBlank() && host == allowed
        }
    }

    private fun openExternalPortal(url: String) {
        val parsed = Uri.parse(url)
        if (parsed.scheme != "https" || parsed.host.isNullOrBlank() || !parsed.userInfo.isNullOrBlank()) {
            status.text = "The saved official portal link is invalid. Return to Final Review and prepare the application again."
            return
        }
        if (parsed.host == "serviceonline.bihar.gov.in" && parsed.path.orEmpty().trimEnd('/') == "/officials") {
            status.text = "Blocked an officer-only ServicePlus URL. Return to Final Review; Form Fill Mitra must open the citizen service page instead."
            return
        }
        startActivity(Intent(this, PortalFillActivity::class.java).putExtra("portal_url", parsed.toString()))
    }

    private fun button(label: String, action: () -> Unit) = Button(this).apply {
        text = label
        setTextColor(0xFFFFFFFF.toInt())
        setBackgroundColor(0xFF2798E8.toInt())
        setPadding(dp(12), dp(8), dp(12), dp(8))
        layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { bottomMargin = dp(10) }
        setOnClickListener { action() }
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
}
