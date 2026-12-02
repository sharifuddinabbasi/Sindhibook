# Sindhi World Book - APK / Play Store build

## Pehli baar ka setup (sirf ek baar)

### A) Push notifications ke liye google-services.json
1. console.firebase.google.com > project **sindhi-world-book** > Project settings > Your apps > **Add app > Android**.
2. Package name bilkul yeh likhein: `com.sindhiworldbook.app`  (baqi sab skip karein).
3. **google-services.json** download karein aur is project ke ROOT folder mein rakh dein (`package.json` ke saath).

### B) Signed release ke liye secrets (Play Store ke liye)
`GITHUB_SECRETS.txt` kholein, us mein likhe 4 secrets GitHub repository ki
Settings > Secrets and variables > Actions mein add karein.

### C) Backend (Google Apps Script)
`backend/Code.gs` aur `backend/AutoPost.gs` ko apne Apps Script project mein purane code ki jagah paste karein
aur **Deploy > Manage deployments > Edit > New version > Deploy** karein.
(Isse Android phone par app band hone par bhi notification aayegi. Web users par koi farq nahi.)

## Build
1. Poora folder GitHub repository mein upload karein (`.github` folder samet).
2. Actions tab mein build chalti hai (6-10 minute).
3. Artifacts:
   - `SindhiWorldBook-debug-apk` : testing ke liye APK (hamesha banti hai)
   - `SindhiWorldBook-signed-release` : signed `.apk` + `.aab` (jab secrets set hon). `.aab` Play Store par upload hoti hai.

`index.html` mein tabdeeli karni ho to `www/index.html` badal kar commit karein, nayi APK ban jayegi.
