/**
 * Strings owned by the "platform" workstream.
 *
 * Kept apart from `ar.ts` / `en.ts` so several people can add copy at once
 * without colliding in one 800-line object. Add a key to BOTH tables; the
 * English table is typed against the Arabic one, so a missing translation is a
 * compile error rather than a blank label on a phone.
 *
 * Keys start with `pl` so they can never clash with another part.
 */
export const platformAr = {
  // ---- App lock ------------------------------------------------------------
  plLockTitle: 'مصاري مقفول',
  plLockHint: 'افتحه ببصمتك أو بقفل شاشة الموبايل.',
  plUnlock: 'افتح',
  plUnlockPrompt: 'افتح مصاري',
  plUnlockFailed: 'ماتفتحش. جرّب تاني.',
  plCancel: 'إلغاء',
  plNoSecurityT: 'موبايلك مالوش قفل شاشة',
  plNoSecurityB:
    'قفل مصاري بيستخدم بصمتك أو رمز قفل الموبايل. موبايلك دلوقتي مافيهوش أي واحد منهم، فالقفل مش هيقدر يحمي حاجة. اعمل قفل شاشة من إعدادات الموبايل، وبعدين شغّل قفل مصاري تاني.',
  plContinueNoLock: 'كمّل من غير قفل',

  // ---- Saved data that cannot be opened -----------------------------------
  plRecoverT: 'مش قادرين نفتح بياناتك المحفوظة',
  plRecoverKeyMissing:
    'البيانات اللي على الموبايل ده متشفّرة، ومفتاحها مش موجود. ده بيحصل لو الموبايل اتعمله استرجاع، أو البيانات اتنقلت من موبايل تاني.',
  plRecoverVaultError: 'خزنة المفاتيح في الموبايل مش بترد دلوقتي. غالباً حاجة مؤقتة — جرّب تاني.',
  plRecoverCannotDecrypt: 'المفتاح اللي على الموبايل مش بيفتح البيانات دي.',
  plRecoverUnsupported: 'البيانات دي اتحفظت بنسخة أحدث من مصاري. نزّل آخر نسخة من التطبيق.',
  plRecoverMalformed: 'ملف البيانات المحفوظ بايظ.',
  plRecoverReadFailed: 'الموبايل مش قادر يقرا ملف البيانات دلوقتي. جرّب تاني، أو اقفل التطبيق وافتحه.',
  plRecoverSafe: 'ولا حاجة اتمسحت. مصاري مش هيحفظ أي حاجة فوق البيانات دي لحد ما تختار.',
  plRecoverTip:
    'لو عندك نسخة على السحابة أو ملف نسخة احتياطية: اختار «ابدأ من جديد»، وبعدها رجّع نسختك من صفحة «المزيد».',
  plRecoverRetry: 'جرّب تاني',
  plRecoverFresh: 'ابدأ من جديد (والقديمة تفضل محفوظة)',
  plRecoverFreshConfirmT: 'تبدأ من جديد؟',
  plRecoverFreshConfirmB:
    'هتبدأ بدفتر فاضي على الموبايل ده. البيانات القديمة هتفضل محفوظة جوه الموبايل زي ما هي، ومش هتتمسح.',
  plRecoverFreshGo: 'ابدأ من جديد',
  plRecoverFreshFailed: 'ماقدرناش نعمل نسخة من البيانات القديمة، فماغيّرناش أي حاجة.',
  plRecoverStillLocked: 'لسه مش قادرين نفتحها.',

  // ---- Security settings ---------------------------------------------------
  plSecT: 'الأمان والخصوصية',
  plLockToggle: 'قفل التطبيق',
  plLockToggleHint: 'بيطلب بصمتك أو قفل الموبايل لما تفتح مصاري، ولما ترجعله بعد ما تسيبه.',
  plLockAfter: 'يقفل تاني لو سبته',
  plLockNow: 'على طول',
  plLock1m: 'دقيقة',
  plLock5m: '٥ دقايق',
  plLockConfirm: 'أكّد إنك إنت عشان نشغّل القفل',
  plLockUnavailable: 'القفل مش متاح على الجهاز ده.',
  plHideToggle: 'إخفاء مصاري في التطبيقات المفتوحة',
  plHideHint: 'شاشة مصاري بتظهر فاضية في قائمة التطبيقات المفتوحة، ومش هينفع حد ياخد منها سكرين شوت.',
  plNeedsNewApk: 'الخاصية دي محتاجة تنزّل الـ APK الجديد.',
  plEncT: 'تشفير البيانات على الموبايل',
  plEncOn: 'شغّال: بياناتك متشفّرة، ومفتاحها في خزنة الموبايل الآمنة وبس.',
  plEncPending: 'هيتشفّر أول ما تعمل أي تغيير.',
  plEncNoVault: 'الجهاز ده مالوش خزنة مفاتيح، فالبيانات محفوظة من غير تشفير.',
  plEncUnusable: 'خزنة المفاتيح مش شغالة دلوقتي، فالبيانات بتتحفظ من غير تشفير عشان ماتضيعش.',
  plEncSelfTest: 'التشفير مااشتغلش صح على الجهاز ده، فالبيانات بتتحفظ من غير تشفير عشان ماتضيعش.',
  plEncLocked: 'البيانات المحفوظة مقفولة ومش متقريّة.',
  plEncIdle: 'لسه بيتحمّل…',
  plEncWriteFailed: 'آخر حفظ ماوصلش لذاكرة الموبايل. هنحاول تاني مع أي تغيير.',
  plLockedCopy: 'فيه نسخة قديمة من بياناتك مش قادرين نفتحها، ومحفوظة على الموبايل.',
  plLockedCopyRetry: 'جرّب تفتحها',
  plLockedCopyRestored: 'رجعت! بياناتك القديمة اتفتحت.',
  plLockedCopyDelete: 'امسحها نهائي',
  plLockedCopyDeleteT: 'تمسح النسخة القديمة؟',
  plLockedCopyDeleteB: 'المسح نهائي ومش هينفع ترجّعها تاني.',
  plCalT: 'اقتراحات من تقويم الموبايل',
  plCalHint:
    'مصاري بيقرا مواعيدك بس — مش بيضيف ولا بيعدّل ولا بيمسح — عشان يقترح أيام الخروج والسفر. المواعيد مش بتطلع بره الموبايل، وعمره ما بيغيّر يوم لوحده.',
  plCalAllow: 'اسمح بقراءة التقويم',
  plCalGranted: 'مسموح',
  plCalDenied: 'مرفوض. تقدر تسمح من إعدادات الموبايل ← التطبيقات ← مصاري ← الأذونات.',

  // ---- Automatic cloud backup ---------------------------------------------
  plAutoT: 'نسخ احتياطي تلقائي',
  plAutoOn: 'بيرفع نسخة بعد آخر تغيير بحوالي ٢٥ ثانية، ولما تقفل التطبيق. عمره ما بيكتب فوق اللي على الموبايل.',
  plAutoLast: 'آخر نسخة',
  plAutoNever: 'لسه',
  plAutoPushing: 'بيرفع دلوقتي…',
  plAutoWaiting: 'فيه تغييرات هتترفع بعد شوية.',
  plAutoNeedsChoice:
    'حسابك على السحابة فيه نسخة قبل كده. عشان مانكتبش فوقها، النسخ التلقائي واقف لحد ما تختار: «استرجاع» لو عايز النسخة اللي على السحابة، أو «رفع» لو عايز بيانات الموبايل ده هي اللي تتحفظ.',
  plAutoError: 'آخر محاولة فشلت',
  plAutoCheckFailed: 'ماقدرناش نوصل للسحابة. هنحاول تاني مع التغيير الجاي.',
  plAutoLocked: 'واقف: البيانات المحفوظة على الموبايل مقفولة.',
  plAutoSignIn: 'سجّل دخول عشان النسخ التلقائي يشتغل.',

  // ---- Live rate -----------------------------------------------------------
  plFxT: 'سعر الدرهم بالجنيه',
  plFxAuto: 'تحديث تلقائي من النت',
  plFxAutoHint: 'مرة في اليوم بالكتير. لو قفلته، السعر اللي بتكتبه بإيدك مش هيتغيّر أبداً.',
  plFxRate: 'السعر',
  plFxAsOf: 'بتاريخ',
  plFxStale: 'قديم',
  plFxStaleNote: 'السعر ده قديم — ماقدرناش نجيب سعر أحدث. اتأكد منه قبل ما تحوّل.',
  plFxManual: 'مكتوب بإيدك',
  plFxNever: 'لسه ماجبناش سعر من النت.',
  plFxUpdateNow: 'حدّث دلوقتي',
  plFxChecking: 'بيجيب السعر…',
  plFxFailed: 'ماقدرناش نجيب سعر جديد دلوقتي (النت؟).',
  plFxRejected: 'السعر اللي جه من النت كان غريب، فرفضناه وسيبنا القديم.',
  plFxPrivacy: 'الطلب ده مافيهوش أي بيانات عنك ولا عن فلوسك.',
} as const;

export const platformEn: Record<keyof typeof platformAr, string> = {
  plLockTitle: 'Masari is locked',
  plLockHint: "Unlock with your fingerprint or your phone's screen lock.",
  plUnlock: 'Unlock',
  plUnlockPrompt: 'Unlock Masari',
  plUnlockFailed: "Didn't unlock. Try again.",
  plCancel: 'Cancel',
  plNoSecurityT: 'Your phone has no screen lock',
  plNoSecurityB:
    "Masari's lock uses your fingerprint or your phone's screen-lock PIN. This phone has neither right now, so the lock cannot protect anything. Set a screen lock in the phone's settings, then turn Masari's lock on again.",
  plContinueNoLock: 'Continue without the lock',

  plRecoverT: "Your saved data can't be opened",
  plRecoverKeyMissing:
    "The data on this phone is encrypted and its key is missing. This happens when a phone is restored, or its data was moved over from another phone.",
  plRecoverVaultError: "The phone's keystore isn't answering right now. Usually temporary — try again.",
  plRecoverCannotDecrypt: "The key on this phone doesn't open this data.",
  plRecoverUnsupported: 'This data was saved by a newer version of Masari. Install the latest version.',
  plRecoverMalformed: 'The saved data file is damaged.',
  plRecoverReadFailed: "The phone can't read the data file right now. Try again, or close and reopen the app.",
  plRecoverSafe: 'Nothing has been deleted. Masari will not save anything over this data until you choose.',
  plRecoverTip:
    'If you have a cloud copy or a backup file: choose "Start fresh", then restore your copy from the More tab.',
  plRecoverRetry: 'Try again',
  plRecoverFresh: 'Start fresh (the old data stays kept)',
  plRecoverFreshConfirmT: 'Start fresh?',
  plRecoverFreshConfirmB:
    'You will start with an empty ledger on this phone. The old data stays stored on the phone exactly as it is; it is not deleted.',
  plRecoverFreshGo: 'Start fresh',
  plRecoverFreshFailed: "Couldn't make a copy of the old data, so nothing was changed.",
  plRecoverStillLocked: "Still can't open it.",

  plSecT: 'Security & privacy',
  plLockToggle: 'App lock',
  plLockToggleHint: 'Asks for your fingerprint or screen lock when you open Masari, and when you come back to it.',
  plLockAfter: 'Lock again when away for',
  plLockNow: 'Immediately',
  plLock1m: '1 minute',
  plLock5m: '5 minutes',
  plLockConfirm: "Confirm it's you to turn the lock on",
  plLockUnavailable: 'App lock is not available on this device.',
  plHideToggle: 'Hide Masari in recent apps',
  plHideHint: 'Masari shows blank in the recent-apps list, and screenshots of it are blocked.',
  plNeedsNewApk: 'This needs the new APK.',
  plEncT: 'On-phone encryption',
  plEncOn: "On: your data is encrypted; its key lives only in the phone's secure keystore.",
  plEncPending: 'Will be encrypted on your next change.',
  plEncNoVault: 'This device has no keystore, so data is stored unencrypted.',
  plEncUnusable: "The keystore isn't working right now, so data is saved unencrypted rather than lost.",
  plEncSelfTest: "Encryption didn't work correctly on this device, so data is saved unencrypted rather than lost.",
  plEncLocked: 'The saved data is locked and cannot be read.',
  plEncIdle: 'Still loading…',
  plEncWriteFailed: "The last save didn't reach the phone's storage. It will retry on your next change.",
  plLockedCopy: "An older copy of your data that can't be opened is kept on this phone.",
  plLockedCopyRetry: 'Try to open it',
  plLockedCopyRestored: 'Recovered! Your old data opened.',
  plLockedCopyDelete: 'Delete it for good',
  plLockedCopyDeleteT: 'Delete the old copy?',
  plLockedCopyDeleteB: 'This is permanent and cannot be undone.',
  plCalT: 'Suggestions from your phone calendar',
  plCalHint:
    'Masari only reads your events — it never adds, edits or deletes any — to suggest outing and travel days. Events never leave the phone, and it never changes a day by itself.',
  plCalAllow: 'Allow reading the calendar',
  plCalGranted: 'Allowed',
  plCalDenied: 'Denied. You can allow it in the phone settings → Apps → Masari → Permissions.',

  plAutoT: 'Automatic backup',
  plAutoOn: 'Uploads a copy about 25 seconds after your last change, and when you leave the app. It never overwrites what is on the phone.',
  plAutoLast: 'Last backup',
  plAutoNever: 'Not yet',
  plAutoPushing: 'Uploading…',
  plAutoWaiting: 'Changes will upload shortly.',
  plAutoNeedsChoice:
    'Your cloud account already holds a copy. So as not to overwrite it, automatic backup is paused until you choose: "Restore" to use the cloud copy, or "Upload" to make this phone\'s data the saved copy.',
  plAutoError: 'Last attempt failed',
  plAutoCheckFailed: "Couldn't reach the cloud. It will retry with your next change.",
  plAutoLocked: "Paused: the data saved on this phone is locked.",
  plAutoSignIn: 'Sign in to turn automatic backup on.',

  plFxT: 'AED → EGP rate',
  plFxAuto: 'Update automatically',
  plFxAutoHint: 'At most once a day. Turn it off and a rate you type in is never changed.',
  plFxRate: 'Rate',
  plFxAsOf: 'As of',
  plFxStale: 'old',
  plFxStaleNote: "This rate is old — a newer one couldn't be fetched. Check it before you transfer.",
  plFxManual: 'Typed by hand',
  plFxNever: 'No rate fetched from the internet yet.',
  plFxUpdateNow: 'Update now',
  plFxChecking: 'Fetching the rate…',
  plFxFailed: "Couldn't fetch a new rate right now (internet?).",
  plFxRejected: 'The rate from the internet looked wrong, so it was rejected and the old one kept.',
  plFxPrivacy: 'This request carries nothing about you or your money.',
};
