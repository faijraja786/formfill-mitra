package com.formfillmitra.android

import android.app.assist.AssistStructure
import android.content.Context
import android.net.Uri
import android.os.CancellationSignal
import android.text.InputType
import android.service.autofill.AutofillService
import android.service.autofill.Dataset
import android.service.autofill.FillCallback
import android.service.autofill.FillRequest
import android.service.autofill.FillResponse
import android.service.autofill.SaveCallback
import android.service.autofill.SaveRequest
import android.view.View
import android.view.autofill.AutofillId
import android.view.autofill.AutofillValue
import android.widget.RemoteViews
import org.json.JSONObject
import java.text.Normalizer
import java.time.LocalDate
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

class FormFillAutofillService : AutofillService() {
    override fun onFillRequest(
        request: FillRequest,
        cancellationSignal: CancellationSignal,
        callback: FillCallback
    ) {
        var nodeCount = 0
        var autofillableCount = 0
        var matchedCount = 0
        var hasPayload = false
        try {
            val store = ProfileStore(this)
            val raw = store.pendingApplication()
            val savedAt = store.pendingApplicationSavedAt()
            val handoffIsFresh = raw.isNotBlank() && savedAt > 0L &&
                System.currentTimeMillis() - savedAt <= 3 * 60 * 60 * 1000L
            if (raw.isNotBlank() && !handoffIsFresh) store.clearPendingApplication()
            val pending = if (handoffIsFresh) JSONObject(raw) else null
            hasPayload = pending != null

            val profile = store.load()
            val structure = request.fillContexts.lastOrNull()?.structure
            if (structure == null) {
                recordDiagnostic(nodeCount, autofillableCount, matchedCount, hasPayload, "NO_STRUCTURE")
                callback.onSuccess(null)
                return
            }

            val allowedDomains = pending?.optJSONArray("allowedDomains")
                ?.let { array -> (0 until array.length()).mapNotNull { normalizeDomain(array.optString(it)) }.toSet() }
                .orEmpty()
            if (allowedDomains.isEmpty()) {
                recordDiagnostic(nodeCount, autofillableCount, matchedCount, hasPayload, "NO_TRUSTED_DOMAIN")
                callback.onSuccess(null)
                return
            }

            val fields = mutableListOf<Triple<AutofillId, AutofillValue, String>>()
            val htmlLabels = mutableMapOf<String, String>()
            for (i in 0 until structure.windowNodeCount) {
                val root = structure.getWindowNodeAt(i).rootViewNode
                nodeCount += countNodes(root)
                autofillableCount += countAutofillableNodes(root)
                collectHtmlLabels(root, htmlLabels)
            }
            for (i in 0 until structure.windowNodeCount) {
                val root = structure.getWindowNodeAt(i).rootViewNode
                collectFields(root, pending, profile, htmlLabels, fields, allowedDomains, normalizeDomain(root.webDomain))
            }
            matchedCount = fields.size
            if (fields.isEmpty()) {
                recordDiagnostic(nodeCount, autofillableCount, matchedCount, hasPayload, if (hasPayload) "NO_FIELD_MATCH" else "NO_PENDING_DATA")
                callback.onSuccess(null)
                return
            }

            val dataset = Dataset.Builder(presentation("Fill with Form Fill Mitra"))
            fields.forEach { (id, value, label) ->
                dataset.setValue(id, value, presentation(label.take(32)))
            }
            recordDiagnostic(nodeCount, autofillableCount, matchedCount, hasPayload, "DATASET_READY")
            callback.onSuccess(FillResponse.Builder().addDataset(dataset.build()).build())
        } catch (error: Exception) {
            recordDiagnostic(nodeCount, autofillableCount, matchedCount, hasPayload, "ERROR", error.javaClass.simpleName)
            callback.onSuccess(null)
        }
    }

    private fun recordDiagnostic(
        nodes: Int, eligible: Int, matched: Int, payload: Boolean,
        result: String, error: String = ""
    ) {
        // Counts and coarse status only. Never persist field labels, entered values, or document data.
        getSharedPreferences("ffm_autofill_diagnostics", Context.MODE_PRIVATE).edit()
            .putLong("last_request_at", System.currentTimeMillis())
            .putInt("last_node_count", nodes)
            .putInt("last_autofillable_count", eligible)
            .putInt("last_matched_count", matched)
            .putBoolean("last_payload_present", payload)
            .putString("last_result", result)
            .putString("last_error", error.take(80))
            .apply()
    }

    private fun countNodes(node: AssistStructure.ViewNode): Int {
        var count = 1
        for (i in 0 until node.childCount) count += countNodes(node.getChildAt(i))
        return count
    }

    private fun countAutofillableNodes(node: AssistStructure.ViewNode): Int {
        var count = if (node.autofillId != null && node.autofillType != View.AUTOFILL_TYPE_NONE) 1 else 0
        for (i in 0 until node.childCount) count += countAutofillableNodes(node.getChildAt(i))
        return count
    }

    override fun onSaveRequest(request: SaveRequest, callback: SaveCallback) {
        callback.onSuccess()
    }

    private fun collectFields(
        node: AssistStructure.ViewNode,
        payload: JSONObject?,
        profile: UserProfile,
        htmlLabels: Map<String, String>,
        output: MutableList<Triple<AutofillId, AutofillValue, String>>,
        allowedDomains: Set<String>,
        inheritedDomain: String?
    ) {
        val domain = normalizeDomain(node.webDomain) ?: inheritedDomain
        val id = node.autofillId
        if (id != null && domain != null && isTrustedDomain(domain, allowedDomains) && !isSensitiveNode(node)) {
            val text = valueForNode(node, payload, profile, htmlLabels)
            val value = text?.takeIf { it.isNotBlank() }?.let { toAutofillValue(node, it) }
            if (value != null && output.none { it.first == id }) output.add(Triple(id, value, text))
        }
        for (i in 0 until node.childCount) {
            collectFields(node.getChildAt(i), payload, profile, htmlLabels, output, allowedDomains, domain)
        }
    }

    private fun normalizeDomain(raw: String?): String? {
        val value = raw?.trim().orEmpty()
        if (value.isBlank()) return null
        val parsed = runCatching { Uri.parse(if ("://" in value) value else "https://$value") }.getOrNull()
        return parsed?.host?.lowercase()?.trimEnd('.')?.takeIf { it.isNotBlank() }
    }

    private fun isTrustedDomain(domain: String, allowed: Set<String>): Boolean =
        allowed.any { domain == it }

    private fun isSensitiveNode(node: AssistStructure.ViewNode): Boolean {
        val variation = node.inputType and InputType.TYPE_MASK_VARIATION
        val passwordVariation = variation == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
            variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD ||
            variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD ||
            variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD
        if (passwordVariation) return true
        val clues = buildString {
            append(node.autofillHints?.joinToString(" ") ?: ""); append(" ")
            append(node.idEntry ?: ""); append(" "); append(node.hint ?: " "); append(" ")
            append(node.contentDescription ?: " "); append(" ")
            node.htmlInfo?.attributes?.forEach { append(it.first); append(" "); append(it.second); append(" ") }
        }.let(::normalize)
        val hasNameClue = listOf("name", "first_name", "middle_name", "last_name", "full_name")
            .any { hasTokenPhrase(clues, it) }
        val hasAadhaarNumberClue = listOf(
            "aadhaar_number", "aadhaar_no", "aadhaar_id",
            "aadhar_number", "aadhar_no", "aadhar_id",
            "uid_number", "uidai_number"
        ).any { hasTokenPhrase(clues, it) }
        val aadhaarOnlyClue = (hasTokenPhrase(clues, "aadhaar") || hasTokenPhrase(clues, "aadhar")) && !hasNameClue
        val hasPanNumberClue = listOf("pan_number", "pan_no", "pan_id").any { hasTokenPhrase(clues, it) }
        return hasAadhaarNumberClue || aadhaarOnlyClue || hasPanNumberClue ||
            listOf("password", "one_time_code", "otp", "captcha", "security_code", "passcode",
                "ekyc", "e_kyc", "credit_card_number", "debit_card_number", "cc_number", "cvv",
                "cardholder", "payment", "bank_account", "account_number", "account_no",
                "upi_id", "ifsc", "transaction_pin", "e_sign", "esign", "signature")
                .any { hasTokenPhrase(clues, it) }
    }

    private fun collectHtmlLabels(node: AssistStructure.ViewNode, labels: MutableMap<String, String>) {
        val html = node.htmlInfo
        if (html?.tag?.equals("label", ignoreCase = true) == true) {
            val target = html.attributes?.firstOrNull { it.first.equals("for", ignoreCase = true) }?.second
            val labelText = collectNodeText(node).trim()
            if (!target.isNullOrBlank() && labelText.isNotBlank()) labels[target] = labelText
        }
        for (i in 0 until node.childCount) collectHtmlLabels(node.getChildAt(i), labels)
    }

    private fun collectNodeText(node: AssistStructure.ViewNode): String {
        val own = node.text?.toString().orEmpty()
        val children = (0 until node.childCount).joinToString(" ") { collectNodeText(node.getChildAt(it)) }
        return listOf(own, children).filter { it.isNotBlank() }.joinToString(" ")
    }

    private fun toAutofillValue(node: AssistStructure.ViewNode, value: String): AutofillValue? {
        return when (node.autofillType) {
            View.AUTOFILL_TYPE_TEXT -> AutofillValue.forText(value)
            View.AUTOFILL_TYPE_DATE -> parseDateMillis(value)?.let { AutofillValue.forDate(it) }
            View.AUTOFILL_TYPE_LIST -> {
                val options = node.autofillOptions?.map { it.toString() }.orEmpty()
                val selected = options.indexOfFirst { normalize(it) == normalize(value) }
                if (selected >= 0) AutofillValue.forList(selected) else null
            }
            View.AUTOFILL_TYPE_TOGGLE -> AutofillValue.forToggle(
                normalize(value) in listOf("yes", "true", "1", "on", "हाँ", "हां")
            )
            else -> null
        }
    }

    private fun parseDateMillis(value: String): Long? {
        val formats = listOf(
            DateTimeFormatter.ISO_LOCAL_DATE,
            DateTimeFormatter.ofPattern("dd/MM/yyyy"),
            DateTimeFormatter.ofPattern("dd-MM-yyyy"),
            DateTimeFormatter.ofPattern("MM/dd/yyyy")
        )
        for (format in formats) {
            try {
                return LocalDate.parse(value.trim(), format).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
            } catch (_: Exception) { }
        }
        return null
    }

    private fun valueForNode(
        node: AssistStructure.ViewNode,
        payload: JSONObject?,
        profile: UserProfile,
        htmlLabels: Map<String, String>
    ): String? {
        val rawHints = node.autofillHints?.toList().orEmpty()
        val clues = buildString {
            append(rawHints.joinToString(" ")); append(" ")
            append(node.idEntry ?: ""); append(" ")
            append(node.hint ?: ""); append(" ")
            append(node.contentDescription ?: ""); append(" ")
            append(node.className ?: ""); append(" ")
            append(node.text?.toString() ?: ""); append(" ")
            append(node.webDomain ?: ""); append(" ")
            node.htmlInfo?.attributes?.forEach { attribute ->
                if (attribute.first.equals("id", true) || attribute.first.equals("name", true)) {
                    append(htmlLabels[attribute.second] ?: ""); append(" ")
                }
                append(attribute.first); append(" "); append(attribute.second); append(" ")
            }
            append(htmlLabels[node.idEntry ?: ""] ?: "")
        }
        val normalized = normalize(clues)
        val relativeNameTokens = listOf("father", "mother", "guardian", "husband", "spouse", "parent",
            "son", "daughter", "child", "nominee", "representative")
        val hasRelativeNameClue = relativeNameTokens.any { hasTokenPhrase(normalized, it) }
        val hasNameClue = listOf("name", "first_name", "middle_name", "last_name", "full_name")
            .any { hasTokenPhrase(normalized, it) }
        val hasAadhaarNumberClue = listOf(
            "aadhaar_number", "aadhaar_no", "aadhaar_id",
            "aadhar_number", "aadhar_no", "aadhar_id",
            "uid_number", "uidai_number"
        ).any { hasTokenPhrase(normalized, it) }
        val aadhaarOnlyClue = (hasTokenPhrase(normalized, "aadhaar") || hasTokenPhrase(normalized, "aadhar")) && !hasNameClue
        if (hasAadhaarNumberClue || aadhaarOnlyClue ||
            listOf("captcha", "otp", "password", "ekyc", "e_kyc").any { hasTokenPhrase(normalized, it) }) return null
        val values = linkedMapOf<String, String>()
        payload?.optJSONObject("applicant")?.let { addJsonValues(values, it) }
        payload?.optJSONObject("answers")?.let { addJsonValues(values, it) }

        // Do not map Android's generic "name" hint to an applicant name.
        // On government portals it may belong to father/guardian/nominee fields.
        // Applicant names are matched only from explicit page labels/IDs or form schema.
        val semanticHints = listOf(
            "givenname" to listOf("first_name", "firstname"),
            "familyname" to listOf("last_name", "lastname", "surname"),
            "emailaddress" to listOf("email", "email_address"),
            "phonenumber" to listOf("mobile", "mobile_number", "phone", "phone_number"),
            "postaladdress" to listOf("address", "full_address", "permanent_address"),
            "postalcode" to listOf("pincode", "pin_code", "postal_code", "zip"),
            "birthdate" to listOf("dob", "date_of_birth", "birth_date"),
            "gender" to listOf("gender", "sex")
        )
        for (hint in rawHints.map { normalize(it).replace("_", "") }) {
            if (hasRelativeNameClue && hint in listOf("givenname", "familyname")) continue
            val aliases = semanticHints.firstOrNull { it.first == hint }?.second ?: continue
            aliases.forEach { alias -> findValue(values, alias)?.takeIf { it.isNotBlank() }?.let { return it } }
            val fallback = when (hint) {
                "emailaddress" -> profile.email
                "phonenumber" -> profile.phone
                "postaladdress" -> profile.address
                "postalcode" -> profile.postalCode
                else -> ""
            }
            if (fallback.isNotBlank()) return fallback
        }

        val definitions = payload?.optJSONArray("fields")
        if (definitions != null && normalized.isNotBlank()) {
            for (i in 0 until definitions.length()) {
                val def = definitions.optJSONObject(i) ?: continue
                val keys = listOf("key", "name", "label", "autofill", "autofillKey")
                    .map { normalize(def.optString(it, "")) }.filter { it.length >= 3 }
                val definitionIsRelativeName = keys.any { key ->
                    relativeNameTokens.any { token -> hasTokenPhrase(key, token) }
                }
                val definitionTargetsApplicantName = keys.any { key ->
                    key in listOf("first_name", "firstname", "given_name", "last_name", "lastname", "surname", "full_name", "fullname")
                }
                if (hasRelativeNameClue && definitionTargetsApplicantName && definitionIsRelativeName) continue
                if (keys.any { key -> hasTokenPhrase(normalized, key) }) {
                    for (key in listOf("key", "name", "autofill", "autofillKey")) {
                        findValue(values, def.optString(key, ""))?.takeIf { it.isNotBlank() }?.let { return it }
                    }
                    findValue(values, def.optString("label", ""))?.takeIf { it.isNotBlank() }?.let { return it }
                }
            }
        }

        val aliases = listOf(
            listOf("first_name", "firstname", "given_name", "fname", "प्रथम_नाम"),
            listOf("last_name", "lastname", "surname", "family_name", "lname", "उपनाम"),
            listOf("full_name", "fullname", "person_name", "applicant_name", "candidate_name", "student_name", "name_of_applicant", "आवेदक_का_नाम"),
            listOf("father_name", "fathername", "father", "guardian_name", "पिता_का_नाम"),
            listOf("mother_name", "mothername", "माता_का_नाम"),
            listOf("husband_name", "पति_का_नाम"),
            listOf("email", "email_address", "emailaddress", "ईमेल"),
            listOf("mobile", "mobile_number", "phone", "phone_number", "phonenumber", "contact_number", "tel"),
            listOf("dob", "date_of_birth", "birth_date", "birthdate", "जन्म_तिथि"),
            listOf("gender", "sex", "लिंग"),
            listOf("category", "caste_category", "श्रेणी"),
            listOf("address", "full_address", "permanent_address", "present_address", "postal_address", "पता"),
            listOf("mother_name", "mothername", "name_of_mother", "माता_का_नाम"),
            listOf("husband_name", "husbandname", "name_of_husband", "पति_का_नाम"),
            listOf("village", "village_name", "village_town", "ग्राम", "मोहल्ला"),
            listOf("post_office", "postoffice", "डाकघर"),
            listOf("police_station", "policestation", "थाना"),
            listOf("ward_no", "ward_number", "ward", "वार्ड_संख्या"),
            listOf("block", "block_circle", "circle", "anchal", "प्रखंड", "अंचल"),
            listOf("subdivision", "sub_division", "sub_division_name", "अनुमंडल"),
            listOf("district", "district_name", "जिला"),
            listOf("city", "town", "शहर"),
            listOf("state", "province", "राज्य"),
            listOf("pincode", "pin_code", "postal_code", "postalcode", "zip", "पिन_कोड"),
            listOf("occupation", "profession", "व्यवसाय", "पेशा"),
            listOf("occupation_other", "specify_profession", "please_specify", "उल्लिखित_करें"),
            listOf("application_purpose", "purpose_of_application", "purpose", "आवेदन_का_उद्देश्य"),
            listOf("income_govt_service", "income_from_govt_service", "government_service_income", "सरकारी_सेवा_से_आय"),
            listOf("income_agriculture", "income_from_agriculture", "कृषि_से_आय"),
            listOf("income_business", "income_from_business", "व्यवसायिक_आय"),
            listOf("income_other_sources", "income_from_other_sources", "other_income", "अन्य_स्रोतों_से_आय"),
            listOf("annual_family_income", "total_annual_income", "total_income", "कुल_आय")
        )
        for (group in aliases) {
            val isApplicantNameGroup = group.first() in listOf("first_name", "last_name", "full_name")
            if (hasRelativeNameClue && isApplicantNameGroup) continue
            if (group.any { hasTokenPhrase(normalized, normalize(it)) }) {
                for (alias in group) findValue(values, alias)?.takeIf { it.isNotBlank() }?.let { return it }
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

    private fun hasTokenPhrase(clues: String, phrase: String): Boolean {
        if (clues.isBlank() || phrase.isBlank()) return false
        return ("_" + normalize(clues) + "_").contains("_" + normalize(phrase) + "_")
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
        Normalizer.normalize(
            Regex("([a-z0-9])([A-Z])").replace(value) { match ->
                "${match.groupValues[1]}_${match.groupValues[2]}"
            }, Normalizer.Form.NFD
        )
            .replace(Regex("\\p{Mn}+"), "")
            .lowercase()
            .replace(Regex("[^a-z0-9\\u0900-\\u097f]+"), "_")
            .trim('_')

    private fun presentation(label: String) =
        RemoteViews(packageName, android.R.layout.simple_list_item_1).apply {
            setTextViewText(android.R.id.text1, label.ifBlank { "Form Fill Mitra" })
        }
}
