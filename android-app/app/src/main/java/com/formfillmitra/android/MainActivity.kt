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
            "Android Autofill: Form Fill Mitra is selected. IMPORTANT: Chrome has a separate opt-in. Tap ‘Enable in Chrome’ and choose ‘Autofill using another service’. Then open the portal, tap an applicant field, and select Form Fill Mitra from the suggestion."
        } else {
            "Android Autofill: Not selected yet. First tap ‘Enable Form Fill Mitra Autofill’ and select Form Fill Mitra in Android settings. Then enable it separately in Chrome."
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
                    connectTimeout = 12000
                    readTimeout = 12000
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
                    if (isFormFillAutofillEnabled()) {
                        val selectedFormName = payload.optString("formName", "selected service").ifBlank { "selected service" }.take(100)
                        status.text = "Application received. Android Autofill is selected. Chrome must also be set to “Autofill using another service”. On Android 13+, Form Fill Mitra may appear in the Autofill Fill Dialog when the official form opens. Select it once to fill matching fields. If the dialog does not appear, tap an applicant field and choose Form Fill Mitra from the normal Autofill suggestion. Review every filled value."
                        Toast.makeText(this, "Application ready. Opening the citizen service page.", Toast.LENGTH_LONG).show()
                        openExternalPortal(portal)
                    } else {
                        val selectedFormName = payload.optString("formName", "selected service").ifBlank { "selected service" }.take(100)
                        status.text = "Application for $selectedFormName received and saved securely. First tap ‘Enable Form Fill Mitra Autofill’ and select Form Fill Mitra in Android settings. Return here, then tap ‘Open Last Official Portal’."
                        Toast.makeText(this, "Enable Form Fill Mitra Autofill first.", Toast.LENGTH_LONG).show()
                    }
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
            text = "Your forms, documents and applications — all in the same Form Fill Mitra workspace."
            textSize = 15f
            setTextColor(0xFF526579.toInt())
            setPadding(0, 0, 0, dp(20))
        })
        root.addView(button("Open Form Fill Mitra Workspace") {
            CustomTabsIntent.Builder().setShowTitle(true).build()
                .launchUrl(this, Uri.parse(WEBSITE_URL))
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
            text = "How it works\n1. Upload documents and complete the review on the website.\n2. Tap “Open in Form Fill Mitra App” on Final Review.\n3. Enable Form Fill Mitra in Android Autofill settings.\n4. In Chrome, open Settings > Autofill services and choose “Autofill using another service”.\n5. On Android 13+, look for the Form Fill Mitra Autofill Fill Dialog when the official form opens and select it once. If it does not appear, tap an applicant field and select Form Fill Mitra from the normal suggestion. Review each filled value."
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
            } else if (!isFormFillAutofillEnabled()) {
                status.text = "Autofill is not enabled yet. Tap ‘Enable Form Fill Mitra Autofill’, select Form Fill Mitra in Android settings, return here, then open the portal."
                Toast.makeText(this, "Enable Form Fill Mitra Autofill first.", Toast.LENGTH_LONG).show()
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
            "FILL_DIALOG_READY" -> "A Fill Dialog response was prepared for Android 13+. The system/browser may show it when the page opens; if it does not, tap an applicant field to use the standard Autofill suggestion."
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
                "\nTemporary handoff expires in 3 hours. Select Form Fill Mitra on the official portal to fill matching fields together."
        } catch (_: Exception) {
            "Saved application data could not be read. Clear it and prepare the application again."
        }
    }

    private fun isApprovedPortal(url: String, payload: JSONObject): Boolean {
        val host = Uri.parse(url).host?.lowercase()?.trimEnd('.') ?: return false
        val domains = payload.optJSONArray("allowedDomains") ?: return false
        return (0 until domains.length()).any { index ->
            val allowed = domains.optString(index).lowercase().trim().trimEnd('.')
            allowed.isNotBlank() && (host == allowed || host.endsWith(".$allowed"))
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
        startActivity(Intent(Intent.ACTION_VIEW, parsed))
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
