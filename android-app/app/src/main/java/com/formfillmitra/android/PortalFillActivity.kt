package com.formfillmitra.android

import android.app.Activity
import android.content.Intent
import android.os.Bundle

// Legacy entry point: all portal access is now user-controlled through Quick Copy.
class PortalFillActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        startActivity(Intent(this, QuickCopyActivity::class.java))
        finish()
    }
}
