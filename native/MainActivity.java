package com.sindhiworldbook.app;

import android.content.Intent;
import android.os.Build;
import android.os.Bundle;

import androidx.core.app.NotificationManagerCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        applyCallFlags(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        applyCallFlags(intent);
    }

    // Show over the lock screen and wake the screen ONLY when opened from a call notification
    private void applyCallFlags(Intent i) {
        if (i != null && i.hasExtra("swb_call_id") && Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        // App is on screen now: the web call screen takes over, stop the native ringing
        NotificationManagerCompat.from(this).cancel(CallMessagingService.NOTIF_ID);
    }

    @Override
    protected void onStop() {
        super.onStop();
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(false);
            setTurnScreenOn(false);
        }
    }
}
