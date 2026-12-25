package com.formfillmitra.android

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PersistableBundle
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.browser.customtabs.CustomTabsIntent
import org.json.JSONObject

class QuickCopyActivity : Activity() {
    private lateinit var store: ProfileStore
    private lateinit var status: TextView
    private lateinit var rows: LinearLayout
    private lateinit var open: Button
    private lateinit var clear: Button
    private var portal: String? = null
    private val expiryCheck = object : Runnable {
        override fun run() {
            refresh()
            if (portal != null) status.postDelayed(this, 1000L)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = ProfileStore(this)
        setContentView(R.layout.activity_quick_copy)
        status = findViewById(R.id.quick_status)
        rows = findViewById(R.id.quick_rows)
        open = findViewById(R.id.quick_open)
        clear = findViewById(R.id.quick_clear)
        open.setOnClickListener {
            val url = validPortal() ?: run { refresh(); return@setOnClickListener }
            try {
                CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(this, Uri.parse(url))
            } catch (_: Exception) {
                Toast.makeText(this, "No browser available. Please install or enable a browser.", Toast.LENGTH_LONG).show()
            }
        }
        clear.setOnClickListener {
            store.clearPendingApplication()
            refresh()
            Toast.makeText(this, "Temporary application data cleared.", Toast.LENGTH_SHORT).show()
        }
        refresh()
    }

    override fun onResume() {
        super.onResume()
        status.removeCallbacks(expiryCheck)
        expiryCheck.run()
    }

    override fun onPause() {
        status.removeCallbacks(expiryCheck)
        super.onPause()
    }

    private fun validPortal(): String? {
        val saved = store.pendingApplicationSavedAt()
        val now = System.currentTimeMillis()
        if (saved <= 0 || now < saved || now - saved >= ProfileStore.HANDOFF_MAX_AGE_MS) return null
        val payload = runCatching { JSONObject(store.pendingApplication()) }.getOrNull() ?: return null
        val url = payload.optString("portalEntryUrl").ifBlank { payload.optString("officialLink") }
        val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return null
        if (uri.scheme != "https" || uri.host.isNullOrBlank() || !uri.userInfo.isNullOrBlank()) return null
        if (uri.host.equals("serviceonline.bihar.gov.in", true) && uri.path.orEmpty().trimEnd('/') == "/officials") return null
        val domains = payload.optJSONArray("allowedDomains") ?: return null
        if ((0 until domains.length()).none { domains.optString(it).trim().trimEnd('.').equals(uri.host?.trimEnd('.'), true) }) return null
        return url
    }

    private fun refresh() {
        val raw = store.pendingApplication()
        val saved = store.pendingApplicationSavedAt()
        val now = System.currentTimeMillis()
        val expired = saved <= 0 || now < saved || now - saved >= ProfileStore.HANDOFF_MAX_AGE_MS
        if (raw.isBlank() || expired) {
            if (raw.isNotBlank()) store.clearPendingApplication()
            portal = null
            rows.removeAllViews()
            open.isEnabled = false
            clear.isEnabled = false
            status.text = if (raw.isBlank()) "No temporary application. Return to Final Review to prepare it." else "Temporary data expired. Return to Final Review and try again."
            findViewById<TextView>(R.id.quick_service).text = "Quick Copy Helper"
            return
        }
        val payload = runCatching { JSONObject(raw) }.getOrNull()
        if (payload == null) {
            store.clearPendingApplication()
            refresh()
            return
        }
        portal = validPortal()
        open.isEnabled = portal != null
        clear.isEnabled = true
        val minutes = ((ProfileStore.HANDOFF_MAX_AGE_MS - (now - saved) + 59999) / 60000)
        status.text = if (portal == null) "Portal link unavailable. Return to Final Review." else "Temporary data active — expires in $minutes minute(s)."
        val service = findViewById<TextView>(R.id.quick_service)
        val name = payload.optString("formName", "Application")
        if (service.text.toString() == name && rows.childCount > 0) return
        service.text = name
        rows.removeAllViews()
        val applicant = payload.optJSONObject("applicant") ?: JSONObject()
        val answers = payload.optJSONObject("answers") ?: JSONObject()
        val fields = payload.optJSONArray("fields")
        val labels = mutableMapOf<String, String>()
        if (fields != null) for (i in 0 until fields.length()) {
            val field = fields.optJSONObject(i) ?: continue
            val key = field.optString("key").ifBlank { field.optString("name") }
            if (key.isNotBlank()) labels[key] = field.optString("label").ifBlank { key }
        }
        val values = linkedMapOf<String, String>()
        for (obj in listOf(applicant, answers)) {
            val keys = obj.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                val value = obj.opt(key)
                if (value is String || value is Number || value is Boolean) {
                    val text = value.toString().trim()
                    if (text.isNotBlank()) values[key] = text
                }
            }
        }
        for ((key, value) in values) {
            val label = labels[key] ?: key.replace('_', ' ').replace(Regex("([a-z])([A-Z])"), "$1 $2")
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(0, 12, 0, 12)
            }
            row.addView(TextView(this).apply { text = "$label: $value"; textSize = 16f })
            row.addView(Button(this).apply {
                text = "Copy"
                contentDescription = "Copy $label"
                setOnClickListener {
                    if (validPortal() == null) { refresh(); return@setOnClickListener }
                    val clip = ClipData.newPlainText(label, value)
                    if (Build.VERSION.SDK_INT >= 33) {
                        clip.description.extras = PersistableBundle().apply {
                            putBoolean("android.content.extra.IS_SENSITIVE", true)
                        }
                    }
                    (getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(clip)
                    Toast.makeText(this@QuickCopyActivity, "Copied $label", Toast.LENGTH_SHORT).show()
                }
            })
            rows.addView(row)
        }
    }
}
