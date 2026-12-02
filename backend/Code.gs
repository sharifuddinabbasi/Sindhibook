const DRIVE_FOLDER_ID = ""; // Optional: Apni Google Drive folder ID yahan likhein (ya khali chhor dein)
const FIREBASE_PROJECT_ID = "sindhi-world-book";
// Public web API key of the main project (same as in index.html), used to check the user's login
const FIREBASE_WEB_API_KEY = "AIzaSyDCBKKetL3qfC-pwMa9ytWCkfrEMq5yNCM";
const ADMIN_EMAIL = "sindhiworldbook@gmail.com";
// Second project that holds chat messages. Its key goes in Script Property CHAT_SERVICE_ACCOUNT (never in code)
const CHAT_PROJECT_ID = "sindhi-message";
// Third project that holds notifications and history. Its key goes in Script Property NOTIFY_SERVICE_ACCOUNT (never in code)
const NOTIFY_PROJECT_ID = "sindhi-notify";

// Verification links must be https. If you list hosts here, only those hosts are allowed
// (leave empty = any https host; the email only ever goes to the signed-in user's own address).
const ALLOWED_LINK_HOSTS = [];
const MAX_UPLOAD_BASE64_CHARS = 30 * 1024 * 1024; // ~22 MB file
const MAX_PUSH_TOKENS = 20;
const POST_TOPIC = "all_posts";
const MAX_POST_TOKENS = 300;
const UPLOADS_PER_MINUTE = 20;   // per user
const PUSHES_PER_MINUTE = 40;    // per user

// FCM Service Account credentials (Script Properties mein bhi set kar sakte hain)
const FCM_CLIENT_EMAIL = "";
const FCM_PRIVATE_KEY = "";

function authorizeMailPermission() {
  const quota = MailApp.getRemainingDailyQuota();
  Logger.log("Mail permission authorized! Remaining daily email quota: " + quota);
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({ status: "error", message: "Empty request body" });
    }

    const data = JSON.parse(e.postData.contents);

    // 0. Chat login: check the main login, then issue a pass for the chat project
    if (data.action === "chat_token") {
      return jsonResponse({ status: "success", token: createChatToken(data.idToken) });
    }
    // One call returns the passes for the chat project and the notification project (login is checked only once)
    if (data.action === "project_tokens") {
      return jsonResponse({ status: "success", tokens: createProjectTokens(data.idToken) });
    }

    // ---- Everything below needs a valid login (data.idToken) ----
    const me = verifyUser(data.idToken);

    // 1. Delete file from Google Drive
    if (data.action === "delete") {
      if (!data.fileId) {
        return jsonResponse({ status: "error", message: "Missing fileId" });
      }
      const target = DriveApp.getFileById(data.fileId);
      // Only files uploaded by the app (shared by link) may be deleted
      if (!isSharedByLink(target)) {
        return jsonResponse({ status: "error", message: "Not an app file" });
      }
      // Only the uploader (or the admin) may delete. Old files without an owner tag: admin only.
      if (!me.isAdmin && target.getDescription() !== "owner:" + me.uid) {
        return jsonResponse({ status: "error", message: "Not your file" });
      }
      target.setTrashed(true);
      return jsonResponse({ status: "deleted", fileId: data.fileId });
    }

    // 2. Send Styled HTML Verification Email (only to the signed-in user's own address)
    if (data.action === "send_verification_email") {
      if (!data.email || !data.verifyUrl) {
        return jsonResponse({ status: "error", message: "Missing email or verifyUrl" });
      }
      if (String(data.email).trim().toLowerCase() !== String(me.email || "").toLowerCase()) {
        throw new Error("Email does not match your account");
      }
      assertAllowedLink(data.verifyUrl);
      rateLimit("verify_" + me.uid, 60);
      const htmlBody = buildStyledSindhiEmail(
        "Verify Your Email",
        data.name || "User",
        "Welcome to Sindhi World Book! Please click the button below to verify your email address and activate your account.",
        "Verify My Account",
        data.verifyUrl
      );
      MailApp.sendEmail({
        to: me.email,
        subject: "Verify Your Email - Sindhi World Book",
        htmlBody: htmlBody
      });
      return jsonResponse({ status: "sent" });
    }

    // 4. Send FCM Push Notification
    if (data.action === "send_fcm_push") {
      countLimit("push_" + me.uid, PUSHES_PER_MINUTE, 60);
      const tokens = Array.isArray(data.tokens) ? data.tokens.filter(Boolean).slice(0, MAX_PUSH_TOKENS) : [];
      if (tokens.length === 0) {
        return jsonResponse({ status: "error", message: "No FCM tokens provided" });
      }
      const pushRes = sendFcmV1Messages(
        tokens,
        String(data.senderName || "Sindhi World Book").slice(0, 80),
        String(data.messageText || "New message received").slice(0, 300),
        data.msgId || ""
      );
      return jsonResponse({
        status: "sent",
        codes: pushRes.codes,
        results: pushRes.results
      });
    }

    // 3. Topic subscription: every signed-in phone joins "all_posts" so one push reaches everybody
    if (data.action === "topic_subscribe") {
      const tok = String(data.token || "");
      if (!tok || tok.length > 500) throw new Error("Missing token");
      countLimit("topic_" + me.uid, 20, 60);
      const api = data.subscribe === false ? "batchRemove" : "batchAdd";
      const r = UrlFetchApp.fetch("https://iid.googleapis.com/iid/v1:" + api, {
        method: "post",
        contentType: "application/json",
        headers: { Authorization: "Bearer " + getFcmAccessToken(), access_token_auth: "true" },
        payload: JSON.stringify({ to: "/topics/" + POST_TOPIC, registration_tokens: [tok] }),
        muteHttpExceptions: true
      });
      if (r.getResponseCode() !== 200) console.error("topic_subscribe failed " + r.getResponseCode() + ": " + r.getContentText());
      return jsonResponse({ status: r.getResponseCode() === 200 ? "ok" : "error", code: r.getResponseCode() });
    }

    // 3b. New post: silent copy to other phones (the phone saves it, no notification is shown).
    // Public post -> everybody (topic). Private post -> only the friend tokens sent by the app.
    if (data.action === "send_post_push") {
      countLimit("postpush_" + me.uid, 10, 60);
      if (data.kind === "comment") return jsonResponse({ status: "error", message: "Comment push is off" });
      const postId = String(data.postId || "").slice(0, 60);
      if (!postId) throw new Error("Missing postId");
      let imageUrl = String(data.imageUrl || "");
      if (imageUrl && imageUrl.indexOf("https://lh3.googleusercontent.com/d/") !== 0) imageUrl = "";
      const name = String(data.senderName || "Sindhi World Book").slice(0, 60);
      const text = String(data.text || "").slice(0, 800);
      const isPublic = data.privacy === "public";
      const fields = {
        type: "post", postId: postId, imageUrl: imageUrl, authorId: me.uid, authorName: name, text: text,
        privacy: isPublic ? "public" : "private",
        imageFileId: String(data.imageFileId || "").slice(0, 80),
        createdAtMs: String(Number(data.createdAtMs) || Date.now()),
        timeText: String(data.timeText || "").slice(0, 60),
        msgId: postId, senderName: name, messageText: text
      };
      const accessToken = getFcmAccessToken();
      const sendUrl = "https://fcm.googleapis.com/v1/projects/" + FIREBASE_PROJECT_ID + "/messages:send";
      const webpush = { headers: { Urgency: "normal", TTL: "86400" } };
      const postTokens = Array.isArray(data.tokens) ? data.tokens.filter(Boolean).slice(0, MAX_POST_TOKENS) : [];
      let messages;
      if (postTokens.length) {
        messages = postTokens.map(function (t) { return { token: t, webpush: webpush, data: fields }; });
      } else if (isPublic) {
        messages = [{ topic: POST_TOPIC, webpush: webpush, data: fields }];
      } else {
        return jsonResponse({ status: "error", message: "No tokens" });
      }
      const responses = UrlFetchApp.fetchAll(messages.map(function (m) {
        return {
          url: sendUrl, method: "post", contentType: "application/json",
          headers: { Authorization: "Bearer " + accessToken },
          payload: JSON.stringify({ message: m }), muteHttpExceptions: true
        };
      }));
      const codes = responses.map(function (r) { return r.getResponseCode(); });
      codes.forEach(function (c, i) { if (c !== 200) console.error("post push " + c + ": " + responses[i].getContentText()); });
      return jsonResponse({ status: "sent", codes: codes });
    }

    // 4b. Read a file back (voice messages, chat photos, videos, documents)
    if (data.action === "get_file") {
      if (!data.fileId) {
        return jsonResponse({ status: "error", message: "Missing fileId" });
      }
      const f = DriveApp.getFileById(data.fileId);
      const mt = String(f.getMimeType() || "");
      // Voice messages as before; other types only if the app uploaded them (shared by link)
      if (mt.indexOf("audio/") !== 0 && !isSharedByLink(f)) {
        return jsonResponse({ status: "error", message: "File not allowed" });
      }
      return jsonResponse({
        status: "success",
        mimeType: mt,
        base64: Utilities.base64Encode(f.getBlob().getBytes())
      });
    }

    // 5. Upload Base64 Image to Google Drive
    if (data.base64) {
      countLimit("up_" + me.uid, UPLOADS_PER_MINUTE, 60);
      const raw = String(data.base64);
      if (raw.length > MAX_UPLOAD_BASE64_CHARS) {
        return jsonResponse({ status: "error", message: "File too large" });
      }
      const cleanBase64 = raw.includes(",") ? raw.split(",")[1] : raw;
      const mimeType = String(data.mimeType || "image/jpeg");
      if (!/^(image|audio|video)\/[\w.+-]+$|^application\/pdf$/.test(mimeType)) {
        return jsonResponse({ status: "error", message: "File type not allowed" });
      }
      const fileName = String(data.fileName || ("upload_" + Date.now() + ".jpg")).slice(0, 120);
      const bytes = Utilities.base64Decode(cleanBase64);
      const blob = Utilities.newBlob(bytes, mimeType, fileName);

      const file = DRIVE_FOLDER_ID
        ? DriveApp.getFolderById(DRIVE_FOLDER_ID).createFile(blob)
        : DriveApp.createFile(blob);

      file.setDescription("owner:" + me.uid);
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      const fileId = file.getId();
      const viewUrl = "https://lh3.googleusercontent.com/d/" + fileId;

      return jsonResponse({
        status: "success",
        url: viewUrl,
        fileId: fileId
      });
    }

    return jsonResponse({ status: "error", message: "Unsupported action" });
  } catch (err) {
    return jsonResponse({ status: "error", message: err.message || String(err) });
  }
}

// Checks the Firebase login (idToken) with Google. Result is cached for 5 minutes.
function verifyUser(idToken) {
  if (!idToken || typeof idToken !== "string") throw new Error("Login required");
  const cache = CacheService.getScriptCache();
  const key = "auth_" + Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, idToken)
  ).slice(0, 40);
  const now = Math.floor(Date.now() / 1000);
  const hit = cache.get(key);
  if (hit) {
    const cached = JSON.parse(hit);
    if (cached.exp > now) return cached;
  }

  const lookup = UrlFetchApp.fetch(
    "https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + FIREBASE_WEB_API_KEY,
    { method: "post", contentType: "application/json", payload: JSON.stringify({ idToken: idToken }), muteHttpExceptions: true }
  );
  const found = JSON.parse(lookup.getContentText());
  if (lookup.getResponseCode() !== 200 || !found.users || !found.users[0]) {
    throw new Error("Login required");
  }
  const user = found.users[0];
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new Error("Login required");
  const claims = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(padBase64(parts[1]))).getDataAsString());
  if (claims.aud !== FIREBASE_PROJECT_ID || claims.sub !== user.localId || user.disabled || !(claims.exp > now)) {
    throw new Error("Login not valid");
  }
  const isAdminUser = String(user.email || "").toLowerCase() === ADMIN_EMAIL;
  if (!isAdminUser) {
    // Blocked users lose access to everything (a missing profile, e.g. new signup, is fine)
    const pr = UrlFetchApp.fetch(
      "https://firestore.googleapis.com/v1/projects/" + FIREBASE_PROJECT_ID + "/databases/(default)/documents/users/" + encodeURIComponent(user.localId),
      { headers: { Authorization: "Bearer " + idToken }, muteHttpExceptions: true }
    );
    if (pr.getResponseCode() === 200) {
      const f = (JSON.parse(pr.getContentText()).fields || {}).blocked;
      if (f && f.booleanValue === true) throw new Error("Account blocked");
    }
  }
  const info = {
    uid: user.localId,
    email: String(user.email || ""),
    isAdmin: String(user.email || "").toLowerCase() === ADMIN_EMAIL,
    exp: Math.min(claims.exp, now + 300)
  };
  cache.put(key, JSON.stringify(info), 300);
  return info;
}

function rateLimit(key, seconds) {
  const cache = CacheService.getScriptCache();
  const k = "rl_" + Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, key)
  ).slice(0, 40);
  if (cache.get(k)) throw new Error("Too many requests, please wait a minute");
  cache.put(k, "1", seconds);
}

// Allows at most `max` calls per `seconds` for a key (locked, so parallel calls cannot slip through)
function countLimit(key, max, seconds) {
  const lock = LockService.getScriptLock();
  lock.waitLock(5000);
  try {
    const cache = CacheService.getScriptCache();
    const k = "cl_" + Utilities.base64EncodeWebSafe(
      Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, key)
    ).slice(0, 40);
    const n = Number(cache.get(k) || 0);
    if (n >= max) throw new Error("Too many requests, please wait");
    cache.put(k, String(n + 1), seconds);
  } finally {
    lock.releaseLock();
  }
}

function assertAllowedLink(url) {
  const m = String(url || "").match(/^https:\/\/([^\/?#:@]+)(?:[\/?#:]|$)/i);
  if (!m) throw new Error("Link not allowed");
  if (ALLOWED_LINK_HOSTS.length && ALLOWED_LINK_HOSTS.indexOf(m[1].toLowerCase()) === -1) {
    throw new Error("Link not allowed");
  }
}

function isSharedByLink(file) {
  return file.getSharingAccess() === DriveApp.Access.ANYONE_WITH_LINK;
}

// 1) Google confirms the login belongs to the main project, the account is not blocked and is verified
function verifyForPass_(idToken) {
  if (!idToken) throw new Error("Missing idToken");
  const lookup = UrlFetchApp.fetch(
    "https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + FIREBASE_WEB_API_KEY,
    { method: "post", contentType: "application/json", payload: JSON.stringify({ idToken: idToken }), muteHttpExceptions: true }
  );
  const found = JSON.parse(lookup.getContentText());
  if (lookup.getResponseCode() !== 200 || !found.users || !found.users[0]) {
    throw new Error("Login check failed: " + ((found.error && found.error.message) || lookup.getResponseCode()));
  }
  const user = found.users[0];
  const claims = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(padBase64(idToken.split(".")[1]))).getDataAsString());
  if (claims.aud !== FIREBASE_PROJECT_ID || claims.sub !== user.localId || user.disabled) {
    throw new Error("Login not valid");
  }
  const isAdmin = String(user.email || "").toLowerCase() === ADMIN_EMAIL;

  const profileResp = UrlFetchApp.fetch(
    "https://firestore.googleapis.com/v1/projects/" + FIREBASE_PROJECT_ID + "/databases/(default)/documents/users/" + encodeURIComponent(user.localId),
    { headers: { Authorization: "Bearer " + idToken }, muteHttpExceptions: true }
  );
  if (profileResp.getResponseCode() !== 200) {
    throw new Error("Could not read user profile: " + profileResp.getResponseCode());
  }
  const fields = JSON.parse(profileResp.getContentText()).fields || {};
  const flag = (name) => Boolean(fields[name] && fields[name].booleanValue === true);
  if (flag("blocked") && !isAdmin) throw new Error("Account blocked");
  if (!user.emailVerified && !flag("emailVerifiedCustom")) throw new Error("Email not verified");
  return { uid: user.localId, isAdmin: isAdmin };
}

// 2) Sign a pass with the other project's service account (key kept in a Script Property)
function signProjectPass_(propName, projectId, uid, isAdmin) {
  const saJson = PropertiesService.getScriptProperties().getProperty(propName);
  if (!saJson) throw new Error(propName + " property is missing");
  let sa;
  try {
    sa = JSON.parse(saJson);
  } catch (e) {
    throw new Error(propName + " is not valid JSON (paste the full .json file text)");
  }
  if (sa.project_id !== projectId) throw new Error(propName + " belongs to the wrong project");

  const now = Math.floor(Date.now() / 1000);
  const header = webSafe(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = webSafe(JSON.stringify({
    iss: sa.client_email,
    sub: sa.client_email,
    aud: "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit",
    iat: now,
    exp: now + 3600,
    uid: uid,
    claims: { admin: isAdmin }
  }));
  const toSign = header + "." + body;
  const signature = Utilities.computeRsaSha256Signature(toSign, sa.private_key);
  return toSign + "." + webSafe(signature);
}

function createChatToken(idToken) {
  const v = verifyForPass_(idToken);
  return signProjectPass_("CHAT_SERVICE_ACCOUNT", CHAT_PROJECT_ID, v.uid, v.isAdmin);
}

// Passes for every extra project in one answer. A project whose key is missing returns an empty pass (the others still work).
function createProjectTokens(idToken) {
  const v = verifyForPass_(idToken);
  const out = { chat: "", notify: "" };
  try { out.chat = signProjectPass_("CHAT_SERVICE_ACCOUNT", CHAT_PROJECT_ID, v.uid, v.isAdmin); } catch (e) { out.chatError = String(e.message || e); }
  try { out.notify = signProjectPass_("NOTIFY_SERVICE_ACCOUNT", NOTIFY_PROJECT_ID, v.uid, v.isAdmin); } catch (e) { out.notifyError = String(e.message || e); }
  return out;
}

/** Run once by hand: checks that the Notify key is saved correctly (shows only the project name). */
function checkNotifyKey() {
  const saJson = PropertiesService.getScriptProperties().getProperty("NOTIFY_SERVICE_ACCOUNT");
  if (!saJson) { Logger.log("NOTIFY_SERVICE_ACCOUNT property is missing"); return; }
  const sa = JSON.parse(saJson);
  Logger.log("Project: " + sa.project_id + (sa.project_id === NOTIFY_PROJECT_ID ? " (OK)" : " (WRONG)"));
}

function webSafe(value) {
  return Utilities.base64EncodeWebSafe(value).replace(/=+$/, "");
}

function padBase64(text) {
  return text + "===".slice((text.length + 3) % 4);
}

// Run once from the editor to check the chat key. It never prints the key.
function checkChatSetup() {
  const sa = JSON.parse(PropertiesService.getScriptProperties().getProperty("CHAT_SERVICE_ACCOUNT") || "{}");
  Logger.log("Project: " + sa.project_id + (sa.project_id === CHAT_PROJECT_ID ? " (OK)" : " (WRONG or missing)"));
  Logger.log("Private key found: " + (String(sa.private_key || "").indexOf("BEGIN PRIVATE KEY") !== -1 ? "YES" : "NO"));
}

function buildStyledSindhiEmail(titleText, recipientName, messageText, buttonLabel, actionUrl) {
  return `
    <div style="background:#F4EFE6; padding:24px; font-family:'Segoe UI',Arial,sans-serif;">
      <div style="max-width:460px; margin:0 auto; background:#FFFFFF; border:2px solid #D4AF37; border-radius:12px; overflow:hidden; box-shadow:0 6px 18px rgba(20,40,75,0.15);">
        <div style="height:10px; background:linear-gradient(90deg,#14284B,#8B1E24,#14284B);"></div>
        <div style="background:#14284B; color:#FFFFFF; padding:16px 20px; text-align:center;">
          <div style="font-size:12px; letter-spacing:1px; color:#D4AF37; font-weight:bold;">❖ SINDHI WORLD BOOK ❖</div>
          <h2 style="margin:6px 0 0; font-size:20px; color:#FFFFFF;">${escapeHtmlText(titleText)}</h2>
        </div>
        <div style="padding:22px 20px; color:#1A1A1A; line-height:1.6; font-size:14px;">
          <p style="margin:0 0 12px; font-weight:bold; color:#14284B;">Hello ${escapeHtmlText(recipientName)},</p>
          <p style="margin:0 0 18px; color:#444;">${escapeHtmlText(messageText)}</p>
          <div style="text-align:center; margin:20px 0;">
            <a href="${escapeHtmlText(actionUrl)}" style="display:inline-block; background:linear-gradient(135deg,#8B1E24,#5E1116); color:#FFFFFF; text-decoration:none; padding:12px 26px; border-radius:24px; font-weight:bold; font-size:14px; border:1.5px solid #D4AF37;">
              ${escapeHtmlText(buttonLabel)}
            </a>
          </div>
          <p style="margin:14px 0 0; font-size:12px; color:#666; word-break:break-all;">
            If the button does not open, copy this link:<br>
            <a href="${escapeHtmlText(actionUrl)}" style="color:#14284B;">${escapeHtmlText(actionUrl)}</a>
          </p>
        </div>
        <div style="background:#F4EFE6; padding:12px 16px; text-align:center; font-size:11.5px; color:#654321; border-top:1px solid #E5DEC9;">
          Sindhi World Book · Traditional Colors of Sindh
        </div>
      </div>
    </div>
  `;
}

function escapeHtmlText(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getFcmCredentials() {
  const props = PropertiesService.getScriptProperties();
  let clientEmail = FCM_CLIENT_EMAIL || props.getProperty("FCM_CLIENT_EMAIL");
  let rawKey = FCM_PRIVATE_KEY || props.getProperty("FCM_PRIVATE_KEY");

  // Easiest option: paste the whole service-account .json file text into ONE property: FCM_SERVICE_ACCOUNT
  const saJson = props.getProperty("FCM_SERVICE_ACCOUNT");
  if ((!clientEmail || !rawKey) && saJson) {
    let sa;
    try {
      sa = JSON.parse(saJson);
    } catch (e) {
      throw new Error("FCM_SERVICE_ACCOUNT is not valid JSON (paste the full .json file text)");
    }
    clientEmail = clientEmail || sa.client_email;
    rawKey = rawKey || sa.private_key;
  }

  if (!clientEmail || !rawKey) {
    throw new Error("FCM Service Account credentials missing");
  }
  return { clientEmail: clientEmail, privateKey: String(rawKey).replace(/\\n/g, "\n") };
}

function getFcmAccessToken() {
  // Reuse the token for ~50 minutes so every message is faster and more reliable
  const cache = CacheService.getScriptCache();
  const cached = cache.get("fcm_access_token2");
  if (cached) return cached;

  const cred = getFcmCredentials();
  const nowSec = Math.floor(Date.now() / 1000);

  const header = Utilities.base64EncodeWebSafe(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claimSet = Utilities.base64EncodeWebSafe(JSON.stringify({
    iss: cred.clientEmail,
    scope: "https://www.googleapis.com/auth/firebase.messaging https://www.googleapis.com/auth/cloud-platform",
    aud: "https://oauth2.googleapis.com/token",
    iat: nowSec,
    exp: nowSec + 3600
  }));

  const toSign = header + "." + claimSet;
  const sigBytes = Utilities.computeRsaSha256Signature(toSign, cred.privateKey);
  const jwt = toSign + "." + Utilities.base64EncodeWebSafe(sigBytes);

  const tokenResp = UrlFetchApp.fetch("https://oauth2.googleapis.com/token", {
    method: "post",
    contentType: "application/x-www-form-urlencoded",
    payload: {
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt
    },
    muteHttpExceptions: true
  });

  const tokenJson = JSON.parse(tokenResp.getContentText());
  if (!tokenJson.access_token) {
    throw new Error("Failed to get OAuth token: " + tokenResp.getContentText());
  }
  cache.put("fcm_access_token2", tokenJson.access_token, 3000);
  return tokenJson.access_token;
}

// Run this from the Apps Script editor (select checkFcmSetup > Run) to test the credentials.
// It never prints the private key.
function checkFcmSetup() {
  const cred = getFcmCredentials();
  Logger.log("Service account email: " + cred.clientEmail);
  Logger.log("Private key found: " + (cred.privateKey.indexOf("BEGIN PRIVATE KEY") !== -1 ? "YES" : "NO (key looks wrong)"));
  const cache = CacheService.getScriptCache();
  cache.remove("fcm_access_token");
  const token = getFcmAccessToken();
  Logger.log(token ? "SUCCESS: Google accepted the credentials. Push will work." : "FAILED: no token");
}

function sendFcmV1Messages(tokens, senderName, messageText, msgId, extraData) {
  const accessToken = getFcmAccessToken();
  const url = `https://fcm.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/messages:send`;
  const codes = [];
  const results = [];

  tokens.forEach((token) => {
    const resp = UrlFetchApp.fetch(url, {
      method: "post",
      contentType: "application/json",
      headers: { Authorization: "Bearer " + accessToken },
      payload: JSON.stringify({
        message: {
          token: token,
          // Data-only message: the service worker (sw.js) shows ONE notification itself.
          // (A "notification" block here would make Chrome show a second, duplicate one.)
          webpush: {
            headers: { Urgency: "high", TTL: "86400" }
          },
          // Android app only: system shows the notification even when the app is closed
          android: {
            priority: "HIGH",
            ttl: "86400s",
            notification: {
              title: String(senderName || "Sindhi World Book"),
              body: String(messageText || "").slice(0, 150),
              channel_id: "default"
            }
          },
          data: Object.assign({}, extraData || {}, {
            msgId: String(msgId || ""),
            senderName: String(senderName || ""),
            messageText: String(messageText || "")
          })
        }
      }),
      muteHttpExceptions: true
    });
    const code = resp.getResponseCode();
    codes.push(code);
    results.push({ token: token, code: code, body: resp.getContentText() });
  });

  return { codes: codes, results: results };
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
