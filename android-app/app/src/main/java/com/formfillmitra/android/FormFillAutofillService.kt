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

class FormFillAutofillService : AutofillService() {
    override fun onFillRequest(request: FillRequest, cancellationSignal: CancellationSignal, callback: FillCallback) {
        try {
            val profile = ProfileStore(this).load()
            val structure = request.fillContexts.lastOrNull()?.structure
            if (structure == null) {
                callback.onSuccess(null)
                return
            }
            val ids = mutableMapOf<String, AutofillId>()
            for (i in 0 until structure.windowNodeCount) {
                collectFields(structure.getWindowNodeAt(i).rootViewNode, ids)
            }
            val dataset = Dataset.Builder(presentation("Fill with Form Fill Mitra"))
            var count = 0
            ids.forEach { (key, id) ->
                val value = valueFor(key, profile)
                if (!value.isNullOrBlank()) {
                    dataset.setValue(id, AutofillValue.forText(value), presentation(labelFor(key)))
                    count++
                }
            }
            if (count == 0) callback.onSuccess(null)
            else callback.onSuccess(FillResponse.Builder().addDataset(dataset.build()).build())
        } catch (_: Exception) {
            callback.onSuccess(null)
        }
    }

    override fun onSaveRequest(request: SaveRequest, callback: SaveCallback) {
        callback.onSuccess()
    }

    private fun collectFields(node: AssistStructure.ViewNode, ids: MutableMap<String, AutofillId>) {
        val id = node.autofillId
        val key = classify(node)
        if (id != null && key != null && !ids.containsKey(key)) ids[key] = id
        for (i in 0 until node.childCount) collectFields(node.getChildAt(i), ids)
    }

    private fun classify(node: AssistStructure.ViewNode): String? {
        val hints = node.autofillHints?.joinToString(" ")?.lowercase().orEmpty()
        val clues = listOf(node.idEntry, node.hint, node.text?.toString())
            .filterNotNull().joinToString(" ").lowercase()
        val s = "$hints $clues"
        return when {
            s.contains("email") -> "email"
            s.contains("phone") || s.contains("mobile") || s.contains("tel") -> "phone"
            s.contains("postal") || s.contains("zip") || s.contains("pin code") || s.contains("pincode") -> "postal_code"
            s.contains("address") || s.contains("street") -> "address"
            s.contains("city") || s.contains("town") || s.contains("district") -> "city"
            s.contains("state") || s.contains("province") -> "state"
            s.contains("name") && !s.contains("username") && !s.contains("filename") -> "full_name"
            else -> null
        }
    }

    private fun valueFor(key: String, p: UserProfile): String? = when (key) {
        "full_name" -> p.fullName
        "email" -> p.email
        "phone" -> p.phone
        "address" -> p.address
        "city" -> p.city
        "state" -> p.state
        "postal_code" -> p.postalCode
        else -> null
    }

    private fun labelFor(key: String) = when (key) {
        "full_name" -> "Name"
        "email" -> "Email"
        "phone" -> "Phone"
        "address" -> "Address"
        "city" -> "City"
        "state" -> "State"
        "postal_code" -> "PIN code"
        else -> "Details"
    }

    private fun presentation(label: String) =
        RemoteViews(packageName, android.R.layout.simple_list_item_1).apply {
            setTextViewText(android.R.id.text1, label)
        }
}
