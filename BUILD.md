# مصاري — دليل التحميل والتحديث

النسخة: **1.1.0**

> **الخلاصة في سطرين:** هتعمل خطوة واحدة مرة واحدة (تضيف مفتاح في GitHub)،
> وبعدها مش هتكتب أي أمر تاني. التحديثات بتوصل الموبايل لوحدها.

---

# الجزء الأول: الإعداد — مرة واحدة بس

محتاج حسابين عندك أصلاً: **expo.dev** و **GitHub**. كل اللي جاي بيتعمل من
المتصفح، من غير أي برامج.

## خطوة 1 — هات مفتاح من Expo

1. افتح **expo.dev** وسجّل دخول بحسابك (`ahany6320`).
2. اضغط على **صورتك** فوق على اليمين.
3. اختار **Account settings**.
4. من القايمة اللي على الشمال اختار **Access tokens**.
5. اضغط **Create token**.
6. اكتب أي اسم (مثلاً `github`) واضغط **Generate**.
7. هيظهرلك مفتاح طويل. **انسخه دلوقتي** — مش هيظهر تاني.

> المفتاح ده زي كلمة سر. متبعتوش لحد ومتحطوش في أي مكان غير الخطوة الجاية.

## خطوة 2 — حطه في GitHub

1. افتح صفحة المشروع على GitHub: **github.com/ahmedhany6320/MASARI**
2. اضغط **Settings** (آخر تبويب فوق).
3. من القايمة اللي على الشمال: **Secrets and variables** ← **Actions**.
4. اضغط الزرار الأخضر **New repository secret**.
5. في خانة **Name** اكتب بالظبط (حروف كبيرة):

   ```
   EXPO_TOKEN
   ```

6. في خانة **Secret** الصق المفتاح اللي نسخته.
7. اضغط **Add secret**.

خلاص. دي كل الخطوة الإجبارية.

## خطوة 3 (اختيارية) — النسخ السحابي

لو عايز بياناتك تتحفظ أونلاين وترجع على أي موبايل، ضيف مفتاحين كمان **بنفس
الطريقة بتاعة خطوة 2** (New repository secret لكل واحد):

| Name (اكتبه بالظبط) | القيمة منين |
|---|---|
| `EXPO_PUBLIC_SUPABASE_URL` | supabase.com ← مشروعك ← **Project Settings** ← **API** ← **Project URL** |
| `EXPO_PUBLIC_SUPABASE_ANON_KEY` | نفس الصفحة ← **Project API keys** ← المفتاح اللي اسمه **anon / public** |

⚠️ خد المفتاح اللي اسمه **anon** بس. المفتاح اللي اسمه **service_role**
متحطوش في أي مكان أبداً — ده بيفتح كل حاجة.

من غير المفتاحين دول التطبيق شغال كامل على الموبايل، بس من غير نسخ سحابي.

> تقدر تحطهم في تبويب **Variables** بدل **Secrets** (نفس الصفحة) — الاتنين
> شغالين. القيمتين دول مش سرّيين أصلاً (بيتحطوا جوه التطبيق)؛ اللي بيحمي
> بياناتك هو إن كل صف في قاعدة البيانات مقفول على صاحبه بس.

**لو مشروع Supabase لسه جديد** (أول مرة): افتح supabase.com ← مشروعك ←
**SQL Editor** ← **New query**، والصق محتوى كل ملف من الملفات دي **بالترتيب**
واضغط **Run** بعد كل واحد:

1. `supabase/migrations/0001_init.sql`
2. `supabase/migrations/0002_scheduling.sql`
3. `supabase/migrations/0003_ledger_document.sql`
4. `supabase/migrations/0004_security_hardening.sql`

لو المشروع كان شغال قبل كده، شغّل **رقم 4 بس**. لو طلعلك خطأ أحمر فيه
«Row-level security is OFF» ابعتلي صورته — معناه إن فيه جدول مش محمي.

### كل مفتاح بيتحط فين وبيستخدم في إيه

| الاسم | فين | إجباري؟ | بيستخدم في |
|---|---|---|---|
| `EXPO_TOKEN` | GitHub ← Settings ← Secrets and variables ← Actions ← **Secrets** | ✅ أيوه | إرسال التحديثات وبناء الـ APK (الاتنين) |
| `EXPO_PUBLIC_SUPABASE_URL` | نفس المكان (Secrets **أو** Variables) | اختياري | النسخ السحابي — بيتحط في التحديثات، وبيتنسخ لـ Expo عشان الـ APK |
| `EXPO_PUBLIC_SUPABASE_ANON_KEY` | نفس المكان (Secrets **أو** Variables) | اختياري | نفس اللي فوق |

مش محتاج تحط أي حاجة على موقع Expo بإيدك: GitHub بينسخ قيم Supabase لـ
Expo لوحده وقت بناء الـ APK.

## خطوة 4 — نزّل النسخة الجديدة من التطبيق (1.1.0)

النسخة دي فيها حاجات جديدة جوه التطبيق نفسه (تشفير البيانات، منع تصوير
الشاشة، قراية التقويم)، فلازم **APK جديد مرة واحدة**. التطبيق القديم (1.0.0)
مش هيستقبل تحديثات تاني لحد ما تركّب الجديد.

**قبل أي حاجة — خد نسخة احتياطية:**
افتح مصاري ← **المزيد** ← **تصدير نسخة احتياطية** ← شارك النص لنفسك (واتساب
لنفسك، أو إيميل). دي احتياط بس، المفروض متحتاجهاش.

**بعدين:**

1. افتح صفحة المشروع على GitHub ← تبويب **Actions**.
2. من القايمة اللي على الشمال اختار **Build APK**.
3. لو لقيت محاولة جديدة شغالة أو خلصت (علامة ✓ خضرا) — افتحها. لو مفيش، أو
   آخر واحدة حمرا: اضغط **Run workflow** ← **Run workflow** (الزرار الأخضر).
4. استنى دقيقتين تلاتة لحد ما تبقى ✓ خضرا، وافتحها.
5. هتلاقي تحت عنوان **«الـ APK بيتبني دلوقتي على Expo»** لينك. افتحه.
6. دي صفحة البناء على Expo. البناء بياخد من 10 لـ 30 دقيقة (وممكن يستنى في
   الطابور قبلها). مش لازم تسيبها مفتوحة.
7. لما يخلص: افتح نفس اللينك **من الموبايل** واضغط **Install**، أو صوّر الـ
   **QR** بكاميرا الموبايل. نزّل الملف واضغط عليه.

### ⚠️ أهم حاجة في الدليل ده كله

**ركّب الجديد فوق القديم. متحذفش التطبيق القديم.**

حذف التطبيق بيمسح بياناتك اللي على الموبايل. لما تركّب فوقه، بياناتك بتفضل
زي ما هي، والتطبيق بيشفّرها لوحده أول ما تعمل أي تغيير.

لو أندرويد قالك «التطبيق لم يتم تثبيته» أو «تعارض مع حزمة موجودة»:
**متحذفش حاجة** وابعتلي صورة الرسالة.

**لو أندرويد منعك من التثبيت أصلاً:**
- هيقولك «التثبيت من مصادر غير معروفة»
- اضغط **Settings** ← فعّل السماح للمتصفح
- ارجع واضغط Install تاني

---

# الجزء التاني: بعد كده — ولا حاجة

كل تعديل بيتعمل على التطبيق بيتبعت للموبايل **لوحده**. مفيش أمر تكتبه.

## على الموبايل

1. اقفل مصاري **قفل كامل** — اسحبه من قايمة التطبيقات المفتوحة، مش بس Home.
2. افتحه (بينزّل التحديث في الخلفية، مش هتشوف حاجة).
3. اقفله تاني.
4. افتحه (دلوقتي التحديث اشتغل).

**ليه مرتين؟** عشان التطبيق ميعطّلكش وهو فاتح. بينزّل في الخلفية المرة
الأولى، وبيشغّل الجديد المرة اللي بعدها.

## إزاي تتأكد إن التحديث اتبعت

GitHub ← تبويب **Actions** ← **OTA update**:

- ✓ خضرا = التحديث اتبعت. افتحها هتلاقي مكتوب **«التحديث اتبعت»** ووصفه.
- ✗ حمرا = فيه حاجة وقفته. افتحها واقرا أول سطر في الملخص، أو ابعتلي صورة.
  التطبيق اللي على موبايلك مش بيتأثر — بيفضل على آخر نسخة سليمة.

---

# الجزء التالت: إمتى تحتاج APK جديد؟

**نادر.** بس في الحالات دي:

| الحالة | محتاج APK جديد؟ |
|---|---|
| تغيير في الحسابات أو الأرقام | ❌ لأ — بيوصل لوحده |
| شاشة جديدة أو تعديل شكل | ❌ لأ — بيوصل لوحده |
| تغيير نصوص أو ترجمة | ❌ لأ — بيوصل لوحده |
| **تغيير اللوجو أو أيقونة التطبيق** | ✅ أيوه |
| **إضافة صلاحية** (كاميرا، تقويم، موقع...) | ✅ أيوه |
| **إضافة حاجة بتلمس التليفون نفسه** | ✅ أيوه |

في الحالات دي GitHub بيبدأ بناء الـ APK **لوحده**. انت بس تجيبه:

**من GitHub:** Actions ← **Build APK** ← افتح آخر محاولة ← اللينك اللي في
الملخص.

**أو من Expo مباشرة:** افتح
**expo.dev/accounts/ahany6320/projects/masari/builds**
← أول واحد فوق هو الأحدث ← **Install** أو **QR**.

وبرضه: **ركّبه فوق القديم، متحذفش القديم.**

ولو عايز تبني APK بإيدك في أي وقت: Actions ← **Build APK** ← **Run workflow**.

---

# لو حاجة مشيت غلط

### علامة حمرا ومكتوب «ناقص مفتاح Expo (EXPO_TOKEN)»

المفتاح مش متضاف أو اسمه مكتوب غلط. ارجع لـ **خطوة 1 و 2** فوق، وبعدين افتح
المحاولة الحمرا واضغط **Re-run all jobs**.

### علامة حمرا في خطوة اسمها Typecheck أو Run the tests

دي مش غلطتك. معناها إن التعديل نفسه فيه مشكلة، والنظام رفض يبعته لموبايلك
(وده المطلوب). ابعتلي صورة.

### التحديث اتبعت (✓ خضرا) بس مش ظاهر على الموبايل

1. اتأكد إنك قافل التطبيق **قفل كامل**، مش مصغّره.
2. افتح واقفل مرتين.
3. اتأكد إن النت شغال.
4. لو لسه: غالباً الـ APK اللي على موبايلك أقدم من المطلوب. افتح ملخص
   التحديث على GitHub، هتلاقي رقم جنب كلمة **runtime**. لو التطبيق عندك أقدم
   منه، نزّل APK جديد (الجزء التالت).

### فتحت التطبيق ولقيت شاشة «مش قادرين نفتح بياناتك المحفوظة»

ده بيحصل لو البيانات اتنقلت لموبايل جديد (نقل من موبايل لموبايل): البيانات
اتنقلت بس **مفتاح التشفير مابيتنقلش** (ده مقصود، للأمان). بياناتك القديمة
لسه محفوظة ومحدش مسحها، ومصاري مش هيكتب فوقها.

1. اضغط **جرّب تاني** الأول.
2. لو مانفعش: اضغط **ابدأ من جديد (والقديمة تفضل محفوظة)**.
3. بعدها: **المزيد** ← سجّل دخول ← **استرجاع من السحابة**، أو رجّع نسختك من
   ملف النسخة الاحتياطية.

عشان كده النسخ السحابي مهم: هو الطريقة اللي بياناتك بترجع بيها على موبايل
جديد. (نسخ جوجل الاحتياطية متقفلة للتطبيق ده عن قصد، لأن نسخة متشفّرة من غير
مفتاحها مالهاش لازمة، وماينفعش بيانات فلوسك تتخزن عند حد تاني من غير ما تعرف.)

### الـ build فشل على Expo

افتح صفحة البناء على Expo، انزل لآخر سطر أحمر، وابعتهولي.

### الأمان في التطبيق نفسه

من **المزيد** ← **الأمان والخصوصية**:

- **قفل التطبيق:** بصمة أو قفل شاشة الموبايل. تختار يقفل تاني «على طول» أو
  بعد «دقيقة» أو «٥ دقايق» لو سبته. لو موبايلك مالوش قفل شاشة، التطبيق هيقولك
  كده بصراحة بدل ما يعمل قفل وهمي.
- **إخفاء مصاري في التطبيقات المفتوحة:** شغّال من الأول. بيخلي الشاشة تظهر
  فاضية ويمنع السكرين شوت.
- **التشفير:** شغّال لوحده. مكتوب حالته هناك.
- **اقتراحات التقويم:** مصاري بيقرا مواعيدك بس عشان يقترح أيام خروج وسفر.
  مش بيكتب في التقويم خالص.

### تفاصيل الأمان

كل اللي بيتحمي وإزاي، وإيه اللي مش بيتحمي، في `docs/security.md`.

---

# الجزء الرابع: الطريقة اليدوية (احتياطي بس)

مش هتحتاجها طول ما GitHub شغال. موجودة لو GitHub واقع أو عايز تبعت حاجة من
جهازك. بتتعمل من **Command Prompt** جوه فولدر المشروع.

```bash
# مرة واحدة
npm install
npx eas-cli login

# اتأكد إن كل حاجة سليمة (لازم كله passed، من غير أي failed)
npm test

# ابعت تحديث للنسخة الحالية
npx eas-cli update --branch preview --platform android --message "وصف التعديل"

# ابني APK
npx eas-cli build --platform android --profile preview
```

لو قالك «not linked to your EAS project»:

```bash
npx eas-cli init
```

اختار **masari** الموجود. ❌ متختارش «create a new project».

> **ملحوظة عن `npm run send-update`:** الأمر القديم ده بيبعت التحديث لكل
> النسخ القديمة كمان، ومنها 1.0.0 اللي مافيهاش الحاجات الجديدة. الأحسن
> تستخدم الأمر اللي فوق (`npx eas-cli update ...`) اللي بيبعت للنسخة الحالية
> بس.

---

# English quick reference

**One-time setup (owner, in the browser):**

1. expo.dev → avatar → Account settings → Access tokens → Create token → copy.
2. GitHub repo → Settings → Secrets and variables → Actions → New repository
   secret → name `EXPO_TOKEN`, value = the token.
3. Optional, for cloud backup: secrets (or variables) `EXPO_PUBLIC_SUPABASE_URL`
   and `EXPO_PUBLIC_SUPABASE_ANON_KEY`. Never the service-role key.
4. Install APK 1.1.0 once: Actions → Build APK → open the run → follow the
   link in the summary → Install. **Install over the old app; never uninstall
   first** — uninstalling deletes the on-device ledger.

**After that:** every push to `claude/masari-fintech-mobile-hvfwnj` runs
`.github/workflows/update.yml`: `npm ci` → typecheck → tests → `eas update
--branch preview --platform android`. Nothing to type. On the phone: fully
close, open, close, open.

**New APK:** `.github/workflows/build.yml` runs on manual dispatch and when
`app.json`, `eas.json`, `package.json`, `package-lock.json`, `assets/**` or
`plugins/**` change. It starts an EAS build with `--no-wait` and writes the
build page link to the job summary. Builds are also listed at
`expo.dev/accounts/ahany6320/projects/masari/builds`.

**The rule for whoever changes the code:** an OTA update reaches exactly the
APKs whose `runtimeVersion` equals the one in `app.json`. Any change to native
code — a new native package, a new permission, a config plugin — MUST bump
`runtimeVersion` (`npm run pin-runtime <next>`) and `android.versionCode`, so
JavaScript that expects the new native code is never delivered to an APK that
lacks it. CI publishes to the pinned runtime only; it deliberately does not
use `scripts/send-update.mjs`, which broadcasts to every runtime ever used.

**1.0.0 → 1.1.0** added `expo-crypto`, `expo-screen-capture` and
`expo-calendar` (plus the pure-JS `@noble/ciphers` and `fflate`), blocked
`WRITE_CALENDAR`, and set `android.allowBackup: false`, hence the bump. A phone still on the 1.0.0 APK receives no
further updates until 1.1.0 is installed over it.
