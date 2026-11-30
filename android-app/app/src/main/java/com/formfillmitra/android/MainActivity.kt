package com.formfillmitra.android

import android.app.Activity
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
import java.util.Base64

class MainActivity : Activity() {
    private lateinit var store: ProfileStore
    private lateinit var status: TextView

    companion object {
        private const val WEBSITE_URL = "https://form-fill-mitra.web.app/"
        private const val MAX_HANDOFF_BYTES = 24000
        private const val MAX_HANDOFF_AGE_MS = 3 * 60 * 60 * 1000L
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = ProfileStore(this)
        render()
        handleHandoff(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleHandoff(intent)
    }

    private fun handleHandoff(incoming: Intent?) {
        val uri = incoming?.data ?: return
        if (uri.scheme != "formfillmitra" || uri.host != "handoff") return
        try {
            val encoded = uri.getQueryParameter("payload") ?: throw IllegalArgumentException("Application handoff data is missing.")
            val decoded = String(Base64.getUrlDecoder().decode(encoded), Charsets.UTF_8)
            if (decoded.toByteArray(Charsets.UTF_8).size > MAX_HANDOFF_BYTES) {
                throw IllegalArgumentException("This application has too many fields for a secure mobile handoff. Please use the website's manual assistant.")
            }
            val payload = JSONObject(decoded)
            val portal = payload.optString("officialLink", "")
            val scheme = Uri.parse(portal).scheme
            if (scheme != "https" && scheme != "http") {
                throw IllegalArgumentException("The official portal link is invalid. Open it from Form Fill Mitra after reviewing the application.")
            }
            if (!payload.has("applicant") || !payload.has("answers")) {
                throw IllegalArgumentException("Application details are incomplete. Return to Final Review and try again.")
            }
            store.savePendingApplication(decoded)
            status.text = "Application received securely on this device. Open the official portal and choose Form Fill Mitra from the Autofill suggestion."
            Toast.makeText(this, "Application ready for Autofill", Toast.LENGTH_LONG).show()
            openExternalPortal(portal)
        } catch (error: Exception) {
            status.text = error.message ?: "Could not receive this application."
            Toast.makeText(this, status.text, Toast.LENGTH_LONG).show()
        }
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
        root.addView(TextView(this).apply {
            text = "How it works\n1. Upload documents and complete the review on the website.\n2. Tap “Open in Form Fill Mitra App” on Final Review.\n3. The official portal opens; choose Form Fill Mitra once to fill all matching fields together."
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
                    status.text = "The temporary application handoff expired. Return to the website and prepare it again."
                } else openExternalPortal(payload.optString("officialLink", ""))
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

    private fun openExternalPortal(url: String) {
        val parsed = Uri.parse(url)
        if (parsed.scheme != "https" && parsed.scheme != "http") return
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
