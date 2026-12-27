# Masari — security, in plain language

Masari holds a person's whole financial picture. This page says what is
protected, against whom, how, and — just as important — what is **not**
protected. It is written to be read by the owner, not only by programmers.

Version: app 1.1.0 (runtime 1.1.0).

---

## 1. Where your data lives

| Place | What is there | Who can read it |
|---|---|---|
| **Your phone** | The whole ledger, settings, sign-in session | Only Masari, and it is **encrypted** (section 3) |
| **Supabase (cloud)** — only if you sign in | A copy of the ledger | Only your account, enforced by the database itself (section 5) |
| **GitHub / Expo** | The app's code. **Never your data.** | — |
| **Exchange-rate websites** | Nothing about you (section 6) | — |

Nothing leaves the phone unless you sign in. There are no analytics, no
advertising SDKs, no crash reporters that phone home.

---

## 2. Who we are protecting against

| Threat | Protected? | How |
|---|---|---|
| Someone picks up your **unlocked** phone and opens Masari | ✅ if the app lock is on | Fingerprint / phone PIN on every open and after a timeout you choose (0, 1 or 5 min) |
| Someone glances at the **recent-apps** screen, or a screenshot / screen recording | ✅ (setting on by default) | Android `FLAG_SECURE`: the app shows blank there and cannot be captured |
| A **repair shop**, a lost phone with a cable attached, a rooted phone, a phone backup file | ✅ | The ledger on disk is encrypted; the key is in the phone's hardware-backed keystore, which does not hand it out |
| Your data sitting in **Google's phone backup** | ✅ | Android backup is turned off for Masari (`allowBackup: false`) |
| Another Masari user, or anyone with the public app key, reading **your cloud rows** | ✅ | Row-level security: the database refuses every row whose owner is not the signed-in user |
| Someone who steals your **cloud password** | ❌ | They can read your cloud copy. Use a unique password. |
| Malware with full control of an **unlocked, rooted** phone while Masari is open | ❌ | Nothing in an app can stop that |
| Someone who knows your **phone PIN** | ❌ | The app lock accepts the phone PIN as the fallback (that is what makes it usable) |
| **Supabase staff** / a court order to Supabase | ❌ | The cloud copy is protected by access control, not by end-to-end encryption |

---

## 3. Encryption on the phone

- Every value Masari saves (the ledger **and** the cloud sign-in session) is
  encrypted with **XChaCha20-Poly1305** (an authenticated cipher: a changed
  byte is detected, not silently accepted) before it touches the disk.
- The **256-bit key** is made on the phone from the system's secure random
  source the first time Masari saves, and is stored only in the **Android
  Keystore** (via `expo-secure-store`). It is never written to the normal app
  storage, never sent anywhere, and never included in a backup.
- The ledger is compressed before it is encrypted, so years of records stay
  small enough for the phone's storage limits.
- Code: `src/domain/cryptoEnvelope.ts` (the rules, unit-tested) and
  `src/lib/secureStorage.ts` (plugging in the real disk, keystore and cipher).

### Upgrading from 1.0.0 (no data loss)

1.0.0 saved the ledger **unencrypted**. 1.1.0 reads that save exactly as it
is, and the next time anything changes it writes it back encrypted. The
pre-upgrade save is kept, encrypted, as one "previous session" copy. Nothing
is deleted along the way. (Tested with the real zustand storage layer in
`cryptoEnvelope.storage.test.ts`.)

### If the key is ever missing

This happens when the app's data is moved to another phone (device-to-device
transfer), or in the rare case a phone's keystore is wiped. The data is still
there but cannot be read without its key. Masari then:

1. **does not delete or overwrite it** — saving is blocked;
2. immediately keeps a second copy under a backup name;
3. shows a screen that says so, with **Try again** and **Start fresh (the
   old data stays kept)**.

The way to get your data onto a new phone is therefore the **cloud backup**
(or a backup file you exported). This is the price of the key never leaving
the phone.

### Where encryption does not apply

- **Web** (if the app is ever opened in a browser): there is no keystore, so
  data is stored as before, unencrypted. The settings screen says so.
- If the phone's keystore refuses to keep a key, Masari stores data
  unencrypted rather than risk losing it, and the settings screen says so.

---

## 4. App lock and screen privacy

- **App lock** (More → Security & privacy): asks for the fingerprint, falling
  back to the phone's own PIN / pattern / password. It always locks on a cold
  start; after the app has been in the background it locks again once the
  timeout you picked has passed. Nothing of the app is drawn until the first
  unlock, and the screen is covered the moment the app leaves the foreground,
  so no numbers flash on return.
- It is switched on only after a successful test unlock, so nobody locks
  themselves out.
- If the phone has **no screen lock at all**, Masari says so plainly and does
  not pretend to lock: an app lock without a phone lock protects nothing.
- **Hide in recent apps** (on by default) also blocks screenshots of Masari.

---

## 5. The cloud (Supabase)

- Optional. Without sign-in, nothing is uploaded.
- When signed in, **automatic backup** uploads the ledger about 25 seconds
  after your last change and when you leave the app. It **never downloads by
  itself**; replacing what is on the phone is always a button you press and
  confirm.
- The first automatic upload for an account is allowed only if that account's
  cloud copy is empty — so signing in on a fresh phone can never overwrite a
  good cloud copy with an empty ledger.
- The database: every table has **row-level security enabled and forced**,
  with owner-only read / insert / update / delete rules
  (`supabase/migrations/0001_init.sql`). `0004_security_hardening.sql`
  re-asserts this and **refuses to run** if any table in the public schema is
  missing it.
- The app ships only the public "anon" key, which is designed to be public.
  The powerful "service_role" key must never be put in the app or in GitHub.
- Passwords are handled by Supabase Auth (hashed there); Masari never stores
  your password, only the session token — encrypted, see section 3.

---

## 6. Exchange rate

Once a day at most, Masari asks a public price list for the dirham→pound rate
(`open.er-api.com`; fallback: the open-source currency-api served from
jsDelivr / Cloudflare Pages). The request carries **no account, no
identifier, no ledger data** — only the fact that some phone asked for today's
rate (the website sees the phone's IP address, as with any web request). A
rate that moves more than 20 % in a day is accepted only if two independent
sources agree. Turn "Update automatically" off and Masari never makes this
request, and never changes a rate you typed.

---

## 7. Calendar

Masari asks only for **read** access to the phone's calendar, and only when
you tap "Allow". It looks for words like "سفر" / "flight" / "عشا" / "dinner"
to **suggest** travel or outing days. It never changes a day by itself. Event
titles stay on the phone. The write permission is explicitly blocked in the
app's manifest.

---

## 8. Updates and builds

- Code changes reach the phone as updates downloaded over HTTPS from Expo
  (`u.expo.dev`), only to the app version (runtime) they were built for. They
  are not additionally code-signed (an EAS feature this project does not use),
  so the security of updates rests on the Expo account: protect its password
  and `EXPO_TOKEN`.
- The GitHub workflows have read-only access to the repository, pin every
  third-party action to an exact commit, never print secrets, and refuse to
  publish code that fails its type-check or tests.
- The only secret the owner adds is `EXPO_TOKEN` (expo.dev → Account settings
  → Access tokens). If it ever leaks, delete it on that page and make a new
  one; it cannot read your ledger, which is not on Expo.

---

## 9. What you can do

1. Turn the **app lock** on.
2. Give the phone a **screen lock** (PIN or pattern) if it has none.
3. Use a **unique password** for the cloud account.
4. Keep **cloud backup** on, or export a backup file now and then — it is the
   only way back if the phone is lost.
5. Never share `EXPO_TOKEN` or the Supabase **service_role** key.
