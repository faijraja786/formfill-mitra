package com.formfillmitra.android

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import android.net.Uri
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast

class MainActivity : Activity() {
    private lateinit var store: ProfileStore
    private val fields = linkedMapOf<String, EditText>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = ProfileStore(this)
        render()
    }

    private fun render() {
        val scroll = ScrollView(this)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(24), dp(20), dp(24))
        }
        scroll.addView(root)
        setContentView(scroll)
        root.addView(TextView(this).apply {
            text = "Form Fill Mitra"
            textSize = 26f
            setTextColor(0xFF1769AA.toInt())
        })
        root.addView(TextView(this).apply {
            text = "Save details on this device. Android may offer matching details on supported forms."
            textSize = 15f
            setPadding(0, dp(8), 0, dp(16))
        })
        val p = store.load()
        addField(root, "full_name", "Full name", p.fullName)
        addField(root, "email", "Email", p.email)
        addField(root, "phone", "Phone", p.phone)
        addField(root, "address", "Address", p.address)
        addField(root, "city", "City", p.city)
        addField(root, "state", "State", p.state)
        addField(root, "postal_code", "PIN code", p.postalCode)
        root.addView(button("Save details") {
            store.save(readProfile())
            Toast.makeText(this, "Saved securely on this device", Toast.LENGTH_SHORT).show()
        })
        root.addView(button("Enable Form Fill Mitra Autofill") {
            startActivity(Intent(Settings.ACTION_REQUEST_SET_AUTOFILL_SERVICE).apply {
                data = Uri.parse("package:$packageName")
            })
        })
        root.addView(button("Clear saved details") {
            store.clear()
            fields.values.forEach { it.setText("") }
            Toast.makeText(this, "Saved details cleared", Toast.LENGTH_SHORT).show()
        })
        root.addView(TextView(this).apply {
            text = "Profile data is encrypted and stored locally. This starter does not upload it. Autofill depends on browser and portal support. CAPTCHA, OTP, payment and final submission remain manual."
            textSize = 13f
            setPadding(0, dp(18), 0, 0)
        })
    }

    private fun addField(root: LinearLayout, key: String, label: String, value: String) {
        root.addView(TextView(this).apply {
            text = label
            textSize = 14f
            setPadding(0, dp(8), 0, dp(4))
        })
        val edit = EditText(this).apply {
            setText(value)
            hint = label
            textSize = 16f
            isSingleLine = true
        }
        fields[key] = edit
        root.addView(edit, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, dp(52)
        ))
    }

    private fun readProfile() = UserProfile(
        fullName = fields["full_name"]?.text.toString(),
        email = fields["email"]?.text.toString(),
        phone = fields["phone"]?.text.toString(),
        address = fields["address"]?.text.toString(),
        city = fields["city"]?.text.toString(),
        state = fields["state"]?.text.toString(),
        postalCode = fields["postal_code"]?.text.toString()
    )

    private fun button(label: String, action: () -> Unit) = Button(this).apply {
        text = label
        setOnClickListener { action() }
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
}
