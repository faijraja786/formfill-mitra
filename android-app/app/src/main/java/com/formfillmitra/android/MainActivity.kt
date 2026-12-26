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
                    if (!isFinishing && !isDestroyed) {
                        status.text = "Reviewed application received. Confirm the details in the app before copying or opening the portal."
                        startActivity(Intent(this, QuickCopyActivity::class.java))
                    }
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
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(24), dp(20), dp(24))
        }
        setContentView(ScrollView(this).apply { addView(root) })
        root.addView(TextView(this).apply {
            text = "Form Fill Mitra"
            textSize = 26f
        })
        root.addView(TextView(this).apply {
            text = "Independent assistance platform, not a government service. Review your application on the website, then open the reviewed summary in the app."
            textSize = 16f
        })
        status = TextView(this).apply { text = "Open Final Review to prepare a temporary application." }
        root.addView(status)
        root.addView(button("Open Form Fill Mitra Workspace") {
            CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(this, Uri.parse(WEBSITE_URL))
        })
        root.addView(button("Open Reviewed Application / Copy Helper") {
            startActivity(Intent(this, QuickCopyActivity::class.java))
        })
        root.addView(button("Clear Temporary Application Data") {
            store.clearPendingApplication()
            status.text = "Temporary application data cleared."
        })
    }

    private fun isApprovedPortal(url: String, payload: JSONObject): Boolean {
        val host = Uri.parse(url).host?.lowercase()?.trimEnd('.') ?: return false
        val domains = payload.optJSONArray("allowedDomains") ?: return false
        return (0 until domains.length()).any { index ->
            val allowed = domains.optString(index).lowercase().trim().trimEnd('.')
            allowed.isNotBlank() && host == allowed
        }
    }

    private fun button(label: String, action: () -> Unit) = Button(this).apply {
        text = label
        layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        )
        setOnClickListener { action() }
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
}
