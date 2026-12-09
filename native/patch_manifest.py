path = "android/app/src/main/AndroidManifest.xml"
s = open(path, encoding="utf-8").read()

if "xmlns:tools" not in s:
    s = s.replace("<manifest ", '<manifest xmlns:tools="http://schemas.android.com/tools" ', 1)

for pm in ["USE_FULL_SCREEN_INTENT", "WAKE_LOCK", "VIBRATE"]:
    if "android.permission." + pm not in s:
        s = s.replace("</manifest>", '    <uses-permission android:name="android.permission.%s" />\n</manifest>' % pm)

svc = """
        <service android:name=".CallMessagingService" android:exported="false">
            <intent-filter>
                <action android:name="com.google.firebase.MESSAGING_EVENT" />
            </intent-filter>
        </service>
        <service android:name="com.capacitorjs.plugins.pushnotifications.MessagingService" tools:node="remove" />
        <receiver android:name=".CallActionReceiver" android:exported="false" />
"""
if "CallMessagingService" not in s:
    s = s.replace("</application>", svc + "    </application>")

open(path, "w", encoding="utf-8").write(s)
print("Call manifest patched")
