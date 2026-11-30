package com.formfillmitra.android

import android.app.assist.AssistStructure
import android.os.CancellationSignal
import android.service.autofill.AutofillService
import android.service.autofill.Dataset
import android.service.autofill.FillCallback
import android.service.autofill.FillRequest
import android.service.autofill.FillResponse
import android.service.autofill.SaveCallback
import android.service.autofill.SaveRequest
import android.view.autofill.AutofillId
import android.view.autofill.AutofillValue
import android.widget.RemoteViews
import org.json.JSONObject
import java.text.Normalizer

class FormFillAutofillService : AutofillService() {
    override fun onFillRequest(
        request: FillRequest,
        cancellationSignal: CancellationSignal,
        callback: FillCallback
    ) {
        try {
            val store = ProfileStore(this)
            val raw = store.pendingApplication()
            val savedAt = store.pendingApplicationSavedAt()
            val pending = if (raw.isNotBlank() && savedAt > 0L &&
                System.currentTimeMillis() - savedAt <= 3 * 60 * 60 * 1000L
            ) JSONObject(raw) else null

            val profile = store.load()
            val structure = request.fillContexts.lastOrNull()?.structure
            if (structure == null) {
                callback.onSuccess(null)
                return
            }

            val fields = mutableListOf<Pair<AutofillId, String>>()
            for (i in 0 until structure.windowNodeCount) {
                collectFields(structure.getWindowNodeAt(i).rootViewNode, pending, profile, fields)
            }
            if (fields.isEmpty()) {
                callback.onSuccess(null)
                return
            }

            val dataset = Dataset.Builder(presentation("Fill with Form Fill Mitra"))
            fields.forEach { (id, value) ->
                dataset.setValue(id, AutofillValue.forText(value), presentation(value.take(32)))
            }
            callback.onSuccess(FillResponse.Builder().addDataset(dataset.build()).build())
        } catch (_: Exception) {
            callback.onSuccess(null)
        }
    }

    override fun onSaveRequest(request: SaveRequest, callback: SaveCallback) {
        callback.onSuccess()
    }

    private fun collectFields(
        node: AssistStructure.ViewNode,
        payload: JSONObject?,
        profile: UserProfile,
        output: MutableList<Pair<AutofillId, String>>
    ) {
        val id = node.autofillId
        if (id != null) {
            val value = valueForNode(node, payload, profile)
            if (!value.isNullOrBlank() && output.none { it.first == id }) {
                output.add(id to value)
            }
        }
        for (i in 0 until node.childCount) {
            collectFields(node.getChildAt(i), payload, profile, output)
        }
    }

    private fun valueForNode(
        node: AssistStructure.ViewNode,
        payload: JSONObject?,
        profile: UserProfile
    ): String? {
        val clues = buildString {
            append(node.autofillHints?.joinToString(" ") ?: "")
            append(" ")
            append(node.idEntry ?: "")
            append(" ")
            append(node.hint ?: "")
            append(" ")
            append(node.text?.toString() ?: "")
        }
        val normalized = normalize(clues)
        val values = linkedMapOf<String, String>()

        payload?.optJSONObject("applicant")?.let { addJsonValues(values, it) }
        payload?.optJSONObject("answers")?.let { addJsonValues(values, it) }

        val definitions = payload?.optJSONArray("fields")
        if (definitions != null) {
            for (i in 0 until definitions.length()) {
                val def = definitions.optJSONObject(i) ?: continue
                val keys = listOf("key", "name", "label", "autofill", "autofillKey")
                    .map { normalize(def.optString(it, "")) }.filter { it.isNotBlank() }
                if (keys.any { key -> normalized.contains(key) || key.contains(normalized) && normalized.isNotBlank() }) {
                    for (key in listOf("key", "name", "autofill", "autofillKey")) {
                        val sourceKey = def.optString(key, "")
                        val value = findValue(values, sourceKey)
                        if (!value.isNullOrBlank()) return value
                    }
                    val labelValue = findValue(values, def.optString("label", ""))
                    if (!labelValue.isNullOrBlank()) return labelValue
                }
            }
        }

        if (normalized.contains("first_name") || normalized.contains("firstname") || normalized.contains("given_name")) {
            return findValue(values, "first_name") ?: findValue(values, "firstName")
                ?: findValue(values, "full_name")?.substringBefore(" ")?.takeIf { it.isNotBlank() }
                ?: profile.fullName.substringBefore(" ").takeIf { it.isNotBlank() }
        }
        if (normalized.contains("last_name") || normalized.contains("lastname") || normalized.contains("surname")) {
            return findValue(values, "last_name") ?: findValue(values, "lastName")
                ?: findValue(values, "full_name")?.substringAfter(" ", "")?.takeIf { it.isNotBlank() }
                ?: profile.fullName.substringAfter(" ", "").takeIf { it.isNotBlank() }
        }
        val aliases = listOf(
            listOf("first_name", "firstname", "given_name", "fname", "प्रथम_नाम"),
            listOf("last_name", "lastname", "surname", "family_name", "lname", "उपनाम"),
            listOf("full_name", "fullname", "applicant_name", "candidate_name", "student_name", "name_of_applicant", "आवेदक_का_नाम"),
            listOf("father_name", "fathername", "guardian_name", "पिता_का_नाम"),
            listOf("mother_name", "mothername", "माता_का_नाम"),
            listOf("husband_name", "पति_का_नाम"),
            listOf("email", "email_address", "ईमेल"),
            listOf("mobile", "mobile_number", "phone", "phone_number", "contact_number", "tel"),
            listOf("dob", "date_of_birth", "birth_date", "जन्म_तिथि"),
            listOf("gender", "sex", "लिंग"),
            listOf("category", "caste_category", "श्रेणी"),
            listOf("address", "full_address", "permanent_address", "present_address", "पता"),
            listOf("village", "town", "ग्राम", "मोहल्ला"),
            listOf("post_office", "डाकघर"),
            listOf("police_station", "थाना"),
            listOf("block", "प्रखंड"),
            listOf("subdivision", "sub_division", "अनुमंडल"),
            listOf("district", "जिला"),
            listOf("city", "town", "शहर"),
            listOf("state", "province", "राज्य"),
            listOf("pincode", "pin_code", "postal_code", "zip", "पिन_कोड")
        )
        for (group in aliases) {
            if (group.any { normalized.contains(it) }) {
                for (alias in group) {
                    val value = findValue(values, alias)
                    if (!value.isNullOrBlank()) return value
                }
                val fallback = when (group.first()) {
                    "email" -> profile.email
                    "mobile" -> profile.phone
                    "address" -> profile.address
                    "city" -> profile.city
                    "state" -> profile.state
                    "pincode" -> profile.postalCode
                    "full_name" -> profile.fullName
                    else -> ""
                }
                if (fallback.isNotBlank()) return fallback
            }
        }

        return null
    }

    private fun addJsonValues(target: MutableMap<String, String>, source: JSONObject) {
        val keys = source.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            val value = source.opt(key)
            if (value != null && value != JSONObject.NULL && value !is JSONObject && value !is org.json.JSONArray) {
                val text = value.toString().trim()
                if (text.isNotEmpty()) target[key] = text
            }
        }
    }

    private fun findValue(values: Map<String, String>, key: String): String? {
        val wanted = normalize(key)
        if (wanted.isBlank()) return null
        return values.entries.firstOrNull { normalize(it.key) == wanted }?.value
    }

    private fun normalize(value: String): String =
        Normalizer.normalize(value, Normalizer.Form.NFD)
            .replace(Regex("\\p{Mn}+"), "")
            .lowercase()
            .replace(Regex("[^a-z0-9\\u0900-\\u097f]+"), "_")
            .trim('_')

    private fun presentation(label: String) =
        RemoteViews(packageName, android.R.layout.simple_list_item_1).apply {
            setTextViewText(android.R.id.text1, label.ifBlank { "Form Fill Mitra" })
        }
}
