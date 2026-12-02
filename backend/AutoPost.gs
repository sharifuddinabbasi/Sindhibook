// =====================================================================
//  AutoPost.gs  -  Har 1 ghantay mai AI se Islamic post (Admin: Sindhi World Book)
//  Aayat / Hadees / Dua  ->  SIRF TEXT post (tasveer nahi).
//  Arabic rasm-ul-khat: Indo-Pak (Pakistani) mushaf wala - jazm U+06E1, khanjari alif U+0670.
//  Ayat: Quran API (Surah 1-2 prelive mai, poora Quran production mai); baqi sab AI + sakht checks.
//  Post ka tareeqa:  Arabic (mukammal aeraab)  ->  hawala  ->  Sindhi  ->  Urdu  ->  English
//  Apps Script mai AutoPost.gs ka poora purana code hata kar ye paste karein.
// =====================================================================

// ---- Settings ----
// Free Gemini models: pehla chalay ga, na chalay to agla try hoga (Google naam/limits badalta rehta hai)
const AI_MODELS = ["gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-2.5-flash"];
const ADMIN_NAME = "Sindhi World Book";
const POSTS_COLLECTION = "posts";      // Firestore collection (index.html se confirm karein)
const START_HOUR = 0;                   // Is ghantay se post shuru (0-23)
const END_HOUR = 24;                    // Is ghantay tak (24 = poora din)

const MAX_ARABIC_LETTERS = 260;         // Isse lamba Arabic matan reject (Ayat ul Kursi ~180 harf hai)
const MIN_HARAKAT_RATIO = 0.8;          // Itna aeraab (harkat/harf) na ho to AI ka jawab reject (pehle 0.6 tha)
const POST_TEXT_MAX = 2000;             // Post ke text ki hadd (database mai poora save hota hai)
const PUSH_TEXT_MAX = 1200;             // Push ke zariye phone ko itna text jata hai (push ka 4KB data limit)

const KINDS = ["aayat", "hadees", "dua"];
const TOPICS = [
  "Sabr", "Shukr", "Namaz", "Walidain se husn-e-sulook", "Sachai", "Imandari", "Ilm ki fazilat",
  "Mu'af karna", "Sadqa aur madad", "Jumma", "Zikr aur istighfar", "Tawakkul", "Achay akhlaq",
  "Padosi ke huqooq", "Rizq-e-halal", "Akhirat ki tayyari", "Rahmat-e-Ilahi", "Tauba",
  "Rozana ki masnoon dua (subah/shaam/khana/safar/sone se pehle)", "Insaaf aur amanat"
];

/** EK BAAR chala dein: har 1 ghantay ka trigger. */
function setupHourlyTrigger() {
  stopAutoPosting();
  ScriptApp.newTrigger("autoPostIslamic").timeBased().everyHours(1).create();
  Logger.log("Trigger set: har 1 ghantay mai post hogi.");
}

function stopAutoPosting() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "autoPostIslamic") ScriptApp.deleteTrigger(t);
  });
}

/** Pehle haath se chala kar test karein (1 post). Pehli baar Google permission maangay ga: Allow karein. */
function testOnePost() { autoPostIslamic(true); }

function autoPostIslamic(force) {
  const hour = Number(Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "H"));
  if (force !== true && (hour < START_HOUR || hour >= END_HOUR)) return;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    const props = PropertiesService.getScriptProperties();
    const adminUid = props.getProperty("ADMIN_UID");
    if (!adminUid) throw new Error("Script Property ADMIN_UID set nahi hai");

    let recent = [];
    try { recent = JSON.parse(props.getProperty("AI_RECENT_POSTS") || "[]"); } catch (e) {}

    const kind = KINDS[Math.floor(Math.random() * KINDS.length)];
    const topic = TOPICS[Math.floor(Math.random() * TOPICS.length)];
    const item = generateIslamicItem(kind, topic, recent);

    // Post ka text: Arabic -> hawala (Arabic ke neeche) -> Sindhi -> Urdu -> English
    const text = (
      item.arabic.replace(/\s*\n\s*/g, " ") + "\n" +
      "📖 " + item.reference + "\n\n" +
      item.sindhi + "\n\n" +
      item.urdu + "\n\n" +
      item.english
    ).slice(0, POST_TEXT_MAX);

    const postId = "ai_" + Date.now();
    const nowMs = Date.now();
    const timeText = Utilities.formatDate(new Date(nowMs), Session.getScriptTimeZone(), "dd MMM yyyy, hh:mm a");

    savePostToFirestore(postId, adminUid, text, nowMs, timeText);
    sendPostPushToAll(postId, adminUid, text, nowMs, timeText);

    recent.push(item.reference + " | " + item.sindhi.slice(0, 50));
    props.setProperty("AI_RECENT_POSTS", JSON.stringify(recent.slice(-30)));
    Logger.log("Post ho gayi: " + postId);
  } finally {
    lock.releaseLock();
  }
}

// ---------------- AI se Aayat / Hadees / Dua ----------------
function countArabicLetters(s) { return (String(s).match(/[\u0621-\u064A\u0671]/g) || []).length; }
function countHarakat(s) { return (String(s).match(/[\u064B-\u0655\u0670\u06E1]/g) || []).length; }

// Har lafz ka aakhri harf: agar us par koi harkat nahi (aur wo ا و ي ى nahi) to lafz "adhoora" hai.
// Ye wahi galti pakadta hai jaise "إِنَّك" (kaaf par zabar gayab). Wapas: adhoore lafzon ki list.
function wordsMissingFinalMark(s) {
  const out = [];
  String(s).split(/\s+/).forEach(function (w) {
    // sirf harf aur harkat rakhein (waqf/ayat ke nishan hata dein)
    const word = w.replace(/[^\u0621-\u064A\u0671\u064B-\u0655\u0670\u06E1]/g, "");
    if (!word) return;
    const last = word.charAt(word.length - 1);
    if (/[\u064B-\u0655\u0670\u06E1]/.test(last)) return;          // aakhri cheez harkat hai: theek
    if (/[\u0627\u0648\u064A\u0649\u0671]/.test(last)) return;   // ا و ي ى ٱ: madd/lambay harf, harkat zaroori nahi
    if (word.length < 2) return;                                    // akela harf (jaise و) chhor dein
    out.push(word);
  });
  return out;
}

const GREETING_RE = /صباح الخير|صبح بخير|صبح جو سلام|good\s*morning/i;

// Poore jawab ko parakhta hai. "" = theek, warna wajah.
function checkItem(item, kind, arabicTrusted) {
  if (!arabicTrusted) {
    const ar = item.arabic;
    const letters = countArabicLetters(ar);
    if (letters < 3) return "arabic khali";
    if (letters > MAX_ARABIC_LETTERS) return "arabic bohat lamba (" + letters + ")";
    if (/[A-Za-z]/.test(ar)) return "arabic mai angrezi harf";
    const bare = String(ar).replace(/[ً-ْٰ]/g, "");
    if (GREETING_RE.test(bare)) return "arabic mai salam/good morning";
    const ratio = countHarakat(ar) / letters;
    if (ratio < MIN_HARAKAT_RATIO) return "aeraab poora nahi (" + ratio.toFixed(2) + ")";
    const missing = wordsMissingFinalMark(ar);
    if (missing.length > 0) return "aakhri harkat gayab (" + missing.slice(0, 3).join("، ") + ")";
  } else if (countArabicLetters(item.arabic) < 3) return "arabic khali";
  if (kind === "aayat" && !/\d+\s*[:\-]\s*\d+/.test(item.reference)) return "aayat ka hawala (surah:aayat number) nahi";
  if (countArabicLetters(item.sindhi) < 3) return "sindhi tarjuma khali";
  if (countArabicLetters(item.urdu) < 3) return "urdu tarjuma khali";
  if (!/[A-Za-z]{3}/.test(item.english)) return "english tarjuma khali";
  if (/[؀-ۿ]/.test(item.english)) return "english mai arabic harf";
  if (GREETING_RE.test(item.sindhi + " " + item.urdu + " " + item.english)) return "tarjume mai greeting";
  return "";
}

// Sirf mehfooz aur pakki durustian: Madinah wala sukoon (U+0652) -> Indo-Pak jazm (U+06E1), tatweel hata dena, faltu jagah hatana.
// Allah ke naam ki har ghalat/alag likhawat (jaise الۡلَهِ ya اللَّهِ) ko aik hi saaf shakal mai badal deta hai:
// plain ا ل ل ه (font khud upar ka shadda/khadi alif wala nishan banata hai). Aakhri harkat (zer/zabar/pesh) baqi rehti hai.
function normalizeAllah_(s) {
  const M = "[\\u064B-\\u0655\\u0670\\u06D6-\\u06ED]*";
  return String(s).replace(new RegExp("\\u0627" + M + "\\u0644" + M + "\\u0644" + M + "\\u0647", "g"), "\u0627\u0644\u0644\u0647");
}

function normalizeIndoPak(s) {
  return normalizeAllah_(String(s)
    .replace(/\u0652/g, "\u06E1"))
    .replace(/\u0640/g, "")
    .replace(/[\u200B-\u200F\u202A-\u202E]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function generateIslamicItem(kind, topic, recent) {
  const key = PropertiesService.getScriptProperties().getProperty("GEMINI_API_KEY");
  if (!key) throw new Error("Script Property GEMINI_API_KEY set nahi hai");

  const kindText = { aayat: "ONE Quran verse (ayah)", hadees: "ONE authentic hadith (Sahih Bukhari/Muslim preferred)", dua: "ONE authentic dua from Quran or Sahih hadith" }[kind];
  const system =
    "You prepare Islamic content for the app 'Sindhi World Book'. Return " + kindText + " related to the given topic. " +
    "STRICT ACCURACY: choose only very famous, well-known items whose exact Arabic wording and reference you know with certainty. Never invent or alter anything. " +
    "The 'arabic' field must contain ONLY the Arabic text of the ayah/hadith/dua, written with COMPLETE tashkeel (aeraab) on every letter, " +
    "Write it in the INDO-PAK (Pakistani / Quran.com 'text_indopak') script and spelling, NOT the Madinah/Uthmani script: " +
    "use the small jazm sign \u06E1 (ۡ) for sukoon and never \u0652 (ْ); use the small dagger alif \u0670 (ٰ) as in الرَّحۡمٰنِ; " +
    "write a final long 'aa' as dagger alif plus ى (لَعَلٰى), not ىٰ; write a hamza-on-alif at the start of a word as a plain ا with its vowel (وَاِنَّكَ, not وَإِنَّك); " +
    "also keep fatha, kasra, damma, tanween, shadda and madd exactly where the Indo-Pak mushaf has them. " +
    "Two verified examples of the exact style wanted: 68:4 = وَاِنَّكَ لَعَلٰى خُلُقٍ عَظِيۡمٍ  and  1:1 = بِسۡمِ اللهِ الرَّحۡمٰنِ الرَّحِيۡمِ . " +
    "EVERY word must carry its final vowel mark (for example the final kaf of 'innaka' must have fatha, and tanween must be written wherever the standard text has it). Re-check each word against the standard mushaf text before answering. If you are not 100% sure of the exact wording and marks, choose a different, more famous item. " +
    "NO greeting of any kind (no salam, no good morning, no 'sabah bakhair') anywhere in the answer, no bismillah unless it is part of the item itself, " +
    "no explanation, and no Sindhi/English/Urdu words or numbers inside the 'arabic' field. " +
    "Reference must be precise (e.g. 'سورة البقرة 2:153' or 'صحيح بخاري 6018'); if unsure of the number, give only the book name. " +
    "Give three faithful translations of the same text: " +
    "'sindhi' in SINDHI (Arabic script, سنڌي, using Sindhi letters and words), " +
    "'urdu' in URDU (اردو, Arabic script), " +
    "'english' in plain ENGLISH. Each translation must be simple, respectful and faithful to the meaning. " +
    "Non-sectarian, no politics, no fatwa. Choose a well-known item: arabic under 70 words, each translation under 600 characters. " +
    'Respond with ONLY a JSON object in this exact shape: {"arabic":"...","sindhi":"...","urdu":"...","english":"...","reference":"..."}';
  const user = "Topic: " + topic + "\nDo not repeat these recent items:\n- " + (recent.length ? recent.join("\n- ") : "(none)");

  let lastErr = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    for (let i = 0; i < AI_MODELS.length; i++) {
      const resp = UrlFetchApp.fetch(
        "https://generativelanguage.googleapis.com/v1beta/models/" + AI_MODELS[i] + ":generateContent",
        {
          method: "post", contentType: "application/json",
          headers: { "x-goog-api-key": key },
          payload: JSON.stringify({
            system_instruction: { parts: [{ text: system }] },
            contents: [{ role: "user", parts: [{ text: user }] }],
            generationConfig: { responseMimeType: "application/json", maxOutputTokens: 3000, temperature: 0.5 }
          }),
          muteHttpExceptions: true
        }
      );
      if (resp.getResponseCode() !== 200) {
        lastErr = AI_MODELS[i] + " " + resp.getResponseCode() + ": " + resp.getContentText().slice(0, 300);
        continue; // agla model try karein
      }
      try {
        const body = JSON.parse(resp.getContentText());
        const parts = (((body.candidates || [])[0] || {}).content || {}).parts || [];
        const raw = parts.map(function (p) { return p.text || ""; }).join("").trim();
        const obj = JSON.parse(raw.replace(/```json|```/g, "").trim());
        // Ghalat zaban ke harf (Hindi/Devanagari wagairah) wali post reject: translation mai lafz toot jata hai
        if (/[\u0900-\u0DFF]/.test(String(obj.sindhi || "") + String(obj.urdu || "") + String(obj.english || ""))) {
          lastErr = AI_MODELS[i] + ": translation mai ghalat zaban ke harf";
          continue;
        }
        if (obj.arabic && obj.sindhi && obj.urdu && obj.english && obj.reference) {
          const item = {
            arabic: normalizeIndoPak(obj.arabic),
            sindhi: String(obj.sindhi).trim(),
            urdu: String(obj.urdu).trim(),
            english: String(obj.english).trim(),
            reference: String(obj.reference).trim()
          };
          let bad = "";
          let trusted = false;
          if (kind === "aayat" && quranApiConfigured_()) {
            const q = useQuranApiText_(item);        // Arabic Quran API se (Indo-Pak); AI ka Arabic sirf mel khane ke liye
            bad = q.bad;
            trusted = q.trusted;
          }
          if (!bad) bad = checkItem(item, kind, trusted);
          if (!bad && !trusted) bad = verifyArabicWithAI(item, kind, key, i);
          if (!bad) return item;
          lastErr = AI_MODELS[i] + ": " + bad;
        } else {
          lastErr = AI_MODELS[i] + ": jawab adhoora";
        }
      } catch (e) {
        lastErr = AI_MODELS[i] + ": jawab parh nahi saka (" + e.message + ")";
      }
    }
  }
  throw new Error("AI se theek jawab nahi mila. " + lastErr);
}

// Doosra AI (agla model) Arabic ko dobara parakhta hai. Ye 100% zamanat nahi, magar galtiyan kam karta hai.
// Verifier chalay na to post nahi rukti (sirf log mai likha jata hai).
function verifyArabicWithAI(item, kind, key, genIndex) {
  const model = AI_MODELS[(genIndex + 1) % AI_MODELS.length];
  const what = kind === "aayat" ? "the Quran verse " + item.reference + " as printed in the standard Indo-Pak mushaf (Pakistani 15-line / Quran.com text_indopak: jazm \u06E1, dagger alif \u0670)"
                                : "the text of " + item.reference + " as in the authentic source";
  const prompt =
    "Check this Arabic text against " + what + ". Compare EVERY word and EVERY mark (fatha, kasra, damma, tanween, shadda, sukoon, madd, small alif). " +
    "Say exact=false if any word, letter or mark is missing, extra or wrong, or if you are not sure. " +
    'Reply ONLY with JSON: {"exact":true,"problem":""} or {"exact":false,"problem":"short reason"}.\n\nText:\n' + item.arabic;
  try {
    const resp = UrlFetchApp.fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent",
      {
        method: "post", contentType: "application/json",
        headers: { "x-goog-api-key": key },
        payload: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: "application/json", maxOutputTokens: 400, temperature: 0 }
        }),
        muteHttpExceptions: true
      }
    );
    if (resp.getResponseCode() !== 200) { Logger.log("verify skipped: " + model + " " + resp.getResponseCode()); return ""; }
    const body = JSON.parse(resp.getContentText());
    const parts = (((body.candidates || [])[0] || {}).content || {}).parts || [];
    const raw = parts.map(function (p) { return p.text || ""; }).join("").replace(/```json|```/g, "").trim();
    const v = JSON.parse(raw);
    if (v.exact === false) return "verify nakam: " + String(v.problem || "").slice(0, 120);
    return "";
  } catch (e) {
    Logger.log("verify skipped: " + e.message);
    return "";
  }
}

// ---------------- Quran Foundation API: ayat ka Indo-Pak Arabic text ----------------
// Script Properties: QURAN_CLIENT_ID, QURAN_CLIENT_SECRET (zaroori), QURAN_ENV = "prelive" ya "production" (khali = prelive).
// Properties set na hon to ayat purane tareeqe (AI ka Arabic) se banti rahegi.
const QF_ENVS = {
  prelive:    { auth: "https://prelive-oauth2.quran.foundation", api: "https://apis-prelive.quran.foundation" },
  production: { auth: "https://oauth2.quran.foundation",        api: "https://apis.quran.foundation" }
};
const QF_SCOPES = ["content.quran.read", "content"];   // naye credentials ko pehla, purane ko doosra scope chalta hai
const QF_MIN_MATCH = 0.85;                             // AI ke Arabic aur API ke text ka itna mel zaroori

// Production ke liye alag Script Properties (QURAN_PROD_CLIENT_ID / QURAN_PROD_CLIENT_SECRET) rakh sakte hain,
// taaki prelive wali (QURAN_CLIENT_ID / QURAN_CLIENT_SECRET) bani rahein. Prod wali na hon to purani hi use hongi.
function quranCreds_() {
  const p = PropertiesService.getScriptProperties();
  if (quranEnvName_() === "production") {
    const pid = p.getProperty("QURAN_PROD_CLIENT_ID");
    const psecret = p.getProperty("QURAN_PROD_CLIENT_SECRET");
    if (pid && psecret) return { id: pid, secret: psecret };
  }
  return { id: p.getProperty("QURAN_CLIENT_ID"), secret: p.getProperty("QURAN_CLIENT_SECRET") };
}

function quranApiConfigured_() {
  const c = quranCreds_();
  return !!(c.id && c.secret);
}

function quranEnvName_() {
  const e = PropertiesService.getScriptProperties().getProperty("QURAN_ENV") || "prelive";
  return QF_ENVS[e] ? e : "prelive";
}

function getQuranToken_(forceNew) {
  const props = PropertiesService.getScriptProperties();
  const envName = quranEnvName_();
  const cache = CacheService.getScriptCache();
  const cacheKey = "qf_token_" + envName;
  if (!forceNew) { const hit = cache.get(cacheKey); if (hit) return hit; }
  const creds = quranCreds_();
  const id = creds.id;
  const secret = creds.secret;
  let lastErr = "";
  for (let i = 0; i < QF_SCOPES.length; i++) {
    const r = UrlFetchApp.fetch(QF_ENVS[envName].auth + "/oauth2/token", {
      method: "post",
      contentType: "application/x-www-form-urlencoded",
      headers: { Authorization: "Basic " + Utilities.base64Encode(id + ":" + secret) },
      payload: "grant_type=client_credentials&scope=" + encodeURIComponent(QF_SCOPES[i]),
      muteHttpExceptions: true
    });
    const code = r.getResponseCode();
    if (code === 200) {
      const b = JSON.parse(r.getContentText());
      if (b.access_token) {
        cache.put(cacheKey, b.access_token, Math.max(60, Math.min(3300, (Number(b.expires_in) || 3600) - 300)));
        return b.access_token;
      }
    }
    lastErr = QF_SCOPES[i] + " " + code + ": " + r.getContentText().slice(0, 200);
    if (code !== 400) break;      // 400 = scope nahi mila: agla scope try karein
  }
  throw new Error("Quran token nahi mila. " + lastErr);
}

function cleanQuranText_(t) {
  return String(t || "").replace(/[\u200B-\u200F\u202A-\u202E]/g, "").replace(/\s+/g, " ").trim();
}

// Do raaste: (1) seedha Indo-Pak endpoint, (2) agar wo na chalay to "by_key". Dono band hon to dono ki wajah ek saath.
function fetchIndoPakAyah_(verseKey) {
  const id = quranCreds_().id;
  const apiBase = QF_ENVS[quranEnvName_()].api;
  const paths = [
    "/content/api/v4/quran/verses/indopak?verse_key=" + verseKey,
    "/content/api/v4/verses/by_key/" + verseKey + "?fields=text_indopak"
  ];
  const errors = [];
  for (let k = 0; k < paths.length; k++) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = getQuranToken_(attempt === 1);
      const r = UrlFetchApp.fetch(apiBase + paths[k], {
        headers: { "x-auth-token": token, "x-client-id": id },
        muteHttpExceptions: true
      });
      const code = r.getResponseCode();
      if (code === 401 && attempt === 0) continue;       // token purana: naya le kar ek baar phir
      if (code !== 200) { errors.push("[" + (k + 1) + "] " + code + ": " + r.getContentText().slice(0, 150)); break; }
      const body = JSON.parse(r.getContentText()) || {};
      const v = (body.verses && body.verses[0]) || body.verse || {};
      const text = cleanQuranText_(v.text_indopak);
      if (text) return text;
      errors.push("[" + (k + 1) + "] 200 magar text_indopak khali");
      break;
    }
  }
  throw new Error("Quran API " + errors.join(" | "));
}

// Arabic ko sirf bunyadi harf mai badal kar mawazna ke liye (harkat/hamza/ya ke farq nazar-andaz)
function arabicSkeleton_(s) {
  return String(s)
    .replace(/[\u0622\u0623\u0625\u0671]/g, "\u0627")
    .replace(/[\u0649\u06CC]/g, "\u064A")
    .replace(/\u0629/g, "\u0647")
    .replace(/\u06A9/g, "\u0643")
    .replace(/[^\u0621-\u064A]/g, "");
}

function similarity_(a, b) {
  if (!a.length || !b.length) return 0;
  let prev = [];
  for (let j = 0; j <= b.length; j++) prev.push(j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur.push(Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1)));
    }
    prev = cur;
  }
  return 1 - prev[b.length] / Math.max(a.length, b.length);
}

function latinDigits_(s) {
  return String(s)
    .replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
    .replace(/[\u06F0-\u06F9]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); });
}

// Wapas: { bad: wajah ya "", trusted: true agar item.arabic ab API ka Indo-Pak text hai }.
// PRELIVE mai sirf Surah 1 aur 2 ka data hai: baqi surahs ke liye API chhor kar AI wala sakht tareeqa chalta hai (trusted=false).
// PRODUCTION mai API na chalay to post reject hoti hai (galat text nahi jata).
function useQuranApiText_(item) {
  const ref = latinDigits_(item.reference);
  if (/\d+\s*[:：]\s*\d+\s*[-–—]\s*\d+/.test(ref)) return { bad: "aayat ka hawala range hai (sirf ek aayat chahiye)", trusted: false };
  const m = ref.match(/(\d{1,3})\s*[:：]\s*(\d{1,3})/);
  if (!m) return { bad: "aayat ka hawala (surah:aayat) nahi mila", trusted: false };
  if (quranEnvName_() === "prelive" && Number(m[1]) > 2) return { bad: "", trusted: false };
  let text;
  try { text = fetchIndoPakAyah_(m[1] + ":" + m[2]); }
  catch (e) { return { bad: "Quran API: " + e.message, trusted: false }; }
  if (!text) return { bad: "Quran API ne text nahi diya (" + m[1] + ":" + m[2] + ")", trusted: false };
  const match = similarity_(arabicSkeleton_(item.arabic), arabicSkeleton_(text));
  if (match < QF_MIN_MATCH) return { bad: "hawala aur AI ki aayat mel nahi khatin (" + match.toFixed(2) + ")", trusted: false };
  item.arabic = text;
  return { bad: "", trusted: true };
}

/** Haath se chala kar dekhein. Prelive mai sirf 1:1 aur 2:255 chalengi; 68:4 sirf production mai (wahan NAKAM aana normal hai). */
function testQuranApi() {
  Logger.log("Environment: " + quranEnvName_());
  ["1:1", "2:255", "68:4"].forEach(function (key) {
    try { Logger.log(key + " -> " + fetchIndoPakAyah_(key)); }
    catch (e) { Logger.log(key + " NAKAM: " + e.message); }
  });
}

// ---------------- Firestore + Push ----------------
function savePostToFirestore(postId, adminUid, text, nowMs, timeText) {
  const url = "https://firestore.googleapis.com/v1/projects/" + FIREBASE_PROJECT_ID +
    "/databases/(default)/documents/" + POSTS_COLLECTION + "?documentId=" + encodeURIComponent(postId);
  const fields = {
    authorId:    { stringValue: adminUid },
    authorName:  { stringValue: ADMIN_NAME },
    text:        { stringValue: text },
    image:       { nullValue: null },
    imageFileId: { nullValue: null },
    driveIndex:  { integerValue: "0" },
    privacy:     { stringValue: "public" },
    timeText:    { stringValue: timeText },
    likes:       { arrayValue: {} },
    unlikes:     { arrayValue: {} },
    comments:    { arrayValue: {} },
    edited:      { booleanValue: false },
    createdAt:   { timestampValue: new Date(nowMs).toISOString() },
    createdAtMs: { integerValue: String(nowMs) },
    updatedAtMs: { integerValue: String(nowMs) }   // phones fetch only posts changed since their last sync
  };
  const r = UrlFetchApp.fetch(url, {
    method: "post", contentType: "application/json",
    headers: { Authorization: "Bearer " + getFcmAccessToken() },
    payload: JSON.stringify({ fields: fields }), muteHttpExceptions: true
  });
  if (r.getResponseCode() !== 200) throw new Error("Firestore error " + r.getResponseCode() + ": " + r.getContentText());
}

function sendPostPushToAll(postId, adminUid, text, nowMs, timeText) {
  const fields = {
    type: "post", postId: postId, imageUrl: "", authorId: adminUid, authorName: ADMIN_NAME,
    text: text.slice(0, PUSH_TEXT_MAX), privacy: "public", imageFileId: "",
    createdAtMs: String(nowMs), timeText: timeText,
    msgId: postId, senderName: ADMIN_NAME, messageText: text.slice(0, 150)
  };
  const r = UrlFetchApp.fetch(
    "https://fcm.googleapis.com/v1/projects/" + FIREBASE_PROJECT_ID + "/messages:send",
    {
      method: "post", contentType: "application/json",
      headers: { Authorization: "Bearer " + getFcmAccessToken() },
      payload: JSON.stringify({ message: { topic: POST_TOPIC, webpush: { headers: { Urgency: "normal", TTL: "86400" } }, android: { priority: "HIGH", ttl: "86400s", notification: { title: ADMIN_NAME, body: text.slice(0, 150), channel_id: "default" } }, data: fields } }),
      muteHttpExceptions: true
    }
  );
  if (r.getResponseCode() !== 200) console.error("post push " + r.getResponseCode() + ": " + r.getContentText());
}
