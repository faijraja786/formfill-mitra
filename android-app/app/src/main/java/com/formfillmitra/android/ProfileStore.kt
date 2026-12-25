package com.formfillmitra.android

import android.content.Context
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

data class UserProfile(
    val fullName: String = "",
    val email: String = "",
    val phone: String = "",
    val address: String = "",
    val city: String = "",
    val state: String = "",
    val postalCode: String = ""
)

class ProfileStore(context: Context) {
    companion object {
        const val HANDOFF_MAX_AGE_MS = 3 * 60 * 60 * 1000L
    }

    private val prefs = EncryptedSharedPreferences.create(
        context,
        "ffm_private_profile",
        MasterKey.Builder(context).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build(),
        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
    )

    fun load() = UserProfile(
        fullName = prefs.getString("full_name", "").orEmpty(),
        email = prefs.getString("email", "").orEmpty(),
        phone = prefs.getString("phone", "").orEmpty(),
        address = prefs.getString("address", "").orEmpty(),
        city = prefs.getString("city", "").orEmpty(),
        state = prefs.getString("state", "").orEmpty(),
        postalCode = prefs.getString("postal_code", "").orEmpty()
    )

    fun save(p: UserProfile) {
        prefs.edit().putString("full_name", p.fullName.trim())
            .putString("email", p.email.trim()).putString("phone", p.phone.trim())
            .putString("address", p.address.trim()).putString("city", p.city.trim())
            .putString("state", p.state.trim()).putString("postal_code", p.postalCode.trim())
            .apply()
    }

    fun pendingApplication(): String = prefs.getString("pending_application_json", "").orEmpty()

    fun savePendingApplication(json: String) {
        prefs.edit()
            .putString("pending_application_json", json)
            .putLong("pending_application_saved_at", System.currentTimeMillis())
            .apply()
    }

    fun pendingApplicationSavedAt(): Long = prefs.getLong("pending_application_saved_at", 0L)

    fun clearPendingApplication() {
        prefs.edit()
            .remove("pending_application_json")
            .remove("pending_application_saved_at")
            .apply()
    }

    fun clear() {
        prefs.edit().clear().apply()
    }
}
