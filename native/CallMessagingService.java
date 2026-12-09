package com.sindhiworldbook.app;

import android.app.ActivityManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import com.capacitorjs.plugins.pushnotifications.MessagingService;
import com.google.firebase.messaging.RemoteMessage;

import java.util.List;
import java.util.Map;

/**
 * Incoming call push (data-only FCM message with type=call) -> full-screen ringing notification.
 * Every other push is passed to the normal Capacitor push plugin.
 */
public class CallMessagingService extends MessagingService {
    public static final int NOTIF_ID = 7777;
    private static final String CHANNEL_ID = "swb_calls_v1";

    @Override
    public void onMessageReceived(RemoteMessage message) {
        Map<String, String> d = message.getData();
        boolean isCall = "call".equals(d.get("type"))
                || (d.get("callId") != null && message.getNotification() == null);

        if (!isCall || appInForeground()) {
            // Normal push, or app already open (the web code shows its own call screen)
            super.onMessageReceived(message);
            return;
        }
        try {
            showCallNotification(d);
        } catch (Exception e) {
            super.onMessageReceived(message);
        }
    }

    private boolean appInForeground() {
        try {
            ActivityManager am = (ActivityManager) getSystemService(Context.ACTIVITY_SERVICE);
            List<ActivityManager.RunningAppProcessInfo> list = am.getRunningAppProcesses();
            if (list == null) return false;
            for (ActivityManager.RunningAppProcessInfo p : list) {
                if (p.processName.equals(getPackageName())) {
                    return p.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND;
                }
            }
        } catch (Exception ignored) { }
        return false;
    }

    private void showCallNotification(Map<String, String> d) {
        String callId = d.get("callId") == null ? "" : d.get("callId");
        String name = d.get("senderName") == null ? "Sindhi World Book" : d.get("senderName");
        String text = d.get("messageText") == null ? "Incoming Voice Call..." : d.get("messageText");

        Uri ringtone = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
        long[] vibration = new long[]{0, 1000, 800, 1000, 800};

        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL_ID) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "Incoming calls", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("Incoming voice and video calls");
            ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            ch.enableVibration(true);
            ch.setVibrationPattern(vibration);
            AudioAttributes aa = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build();
            ch.setSound(ringtone, aa);
            nm.createNotificationChannel(ch);
        }

        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;

        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        open.putExtra("swb_call_id", callId);
        PendingIntent openPi = PendingIntent.getActivity(this, 1001, open, flags);

        Intent decline = new Intent(this, CallActionReceiver.class);
        PendingIntent declinePi = PendingIntent.getBroadcast(this, 1002, decline, flags);

        int icon = getResources().getIdentifier("ic_stat_swb", "drawable", getPackageName());
        if (icon == 0) icon = android.R.drawable.sym_call_incoming;

        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(icon)
                .setContentTitle(name)
                .setContentText(text)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setAutoCancel(true)
                .setTimeoutAfter(45000)
                .setSound(ringtone)
                .setVibrate(vibration)
                .setContentIntent(openPi)
                .setFullScreenIntent(openPi, true)
                .addAction(0, "Decline", declinePi)
                .addAction(0, "Answer", openPi);

        Notification n = b.build();
        n.flags |= Notification.FLAG_INSISTENT; // keep ringing until answered / dismissed / timeout
        try {
            NotificationManagerCompat.from(this).notify(NOTIF_ID, n);
        } catch (SecurityException ignored) { }
    }
}
