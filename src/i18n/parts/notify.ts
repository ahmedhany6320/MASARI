/**
 * Strings owned by the "notify" workstream.
 *
 * Kept apart from `ar.ts` / `en.ts` so several people can add copy at once
 * without colliding in one 800-line object. Add a key to BOTH tables; the
 * English table is typed against the Arabic one, so a missing translation is a
 * compile error rather than a blank label on a phone.
 *
 * These are the SETTINGS strings. The notifications' own words live in
 * `src/domain/notifyMasroof.ts`, next to the logic that chooses them, where
 * they are tested.
 */
export const notifyAr = {
  nfPrivate: 'إشعارات من غير أرقام',
  nfPrivateHint:
    'مفيش ولا رقم يظهر في نص أي إشعار — لا مبلغ ولا نسبة ولا عدد أيام. هتعرف إن في حاجة تشوفها، والأرقام جوه التطبيق بس.',
  nfMorning: 'مصروف الصبح',
  nfMorningHint:
    'مصروف النهاردة وتقسيمه على الوجبات، بزراير «صايم / عادي / خروجة» تغيّر نوع اليوم بلمسة. لو ميعاد الفطار أبدر، بيوصلك قبله بربع ساعة.',
  nfAfterSpend: 'بعد كل مصروف',
  nfAfterSpendHint: 'أول ما تسجّل مصروف: فاضلك كام لآخر اليوم. ولو عدّيت: بكام، وهتتعوّض إزاي.',
  nfMeals: 'تذكير الوجبات',
  nfMealsHint: 'وقت كل وجبة بميزانيتها من مصروف اليوم. مبيوصلش لو سجّلت الوجبة قبلها بشوية.',
  nfBreakfast: 'الفطار',
  nfLunch: 'الغدا',
  nfDinner: 'العشا',
  nfOuting: 'الخروجة',
  nfIftar: 'الإفطار — يوم الصيام',
  nfSuhoor: 'السحور — يوم الصيام',
  nfFastTimesHint:
    'مواعيد الإفطار والسحور انت اللي بتحددها؛ مصاري مش بيحسب مواعيد الصلاة. عدّلها كل ما المغرب والفجر يتحركوا.',
  nfEarlier: 'أبدر',
  nfLater: 'أتأخر',
  nfLogFrom: 'من الساعة',
  nfLogTo: 'لحد الساعة',
  nfEvening: 'قفلة اليوم',
  nfEveningHint: 'بالليل: وفّرت كام ورايحين فين — الكارت الأول وبعدين الحلم. ولو عدّيت: بكام، ومصروف بكرة.',
  nfCash: 'سحب كاش الأسبوع',
  nfCashHint: 'يوم السحب: تسحب كام عشان يكفي مصروف الأسبوع.',
  nfCard: 'تحذيرات الكارت',
  nfCardHint: 'لما الكارت يوصل 70% و90% و100% من سقفه، وقبل ما البنك يسحب الكشف — وكل يوم لو الرصيد مش مكفّي.',
  nfLeadDays: 'التحذير قبل سحب الكشف بـ',
  nfDaysUnit: 'يوم',
  nfPayday: 'يوم الراتب',
  nfPaydayHint: 'خطة الشهر الجديد ومصروف يوم الشغل.',
  nfDream: 'أخبار الحلم',
  nfDreamHint: 'لما الحلم يسبق خطته أو يتأخر عنها — مرة واحدة، مش كل يوم.',
  nfCommitHint: 'قبل الالتزام بـ ٣ أيام وبيوم، ويوم استحقاقه.',
} as const;

export const notifyEn: Record<keyof typeof notifyAr, string> = {
  nfPrivate: 'Notifications without figures',
  nfPrivateHint:
    'No number appears in any notification — no amount, no percentage, no day count. You will know there is something to look at; the figures stay inside the app.',
  nfMorning: 'Morning allowance',
  nfMorningHint:
    "Today's allowance and its meal split, with Fasting / Normal / Going out buttons that change the kind of day in one tap. If breakfast is earlier, it arrives a quarter of an hour before it.",
  nfAfterSpend: 'After each purchase',
  nfAfterSpendHint: "As soon as you log a purchase: what's left until the end of the day. If you're over: by how much, and how it will be made up.",
  nfMeals: 'Meal reminders',
  nfMealsHint: "At each meal's time, with its budget from today's allowance. Skipped if you logged the meal shortly before.",
  nfBreakfast: 'Breakfast',
  nfLunch: 'Lunch',
  nfDinner: 'Dinner',
  nfOuting: 'Outing',
  nfIftar: 'Iftar — fasting days',
  nfSuhoor: 'Suhoor — fasting days',
  nfFastTimesHint:
    'You set the iftar and suhoor times; Masari does not compute prayer times. Adjust them as maghrib and fajr move through the year.',
  nfEarlier: 'Earlier',
  nfLater: 'Later',
  nfLogFrom: 'From',
  nfLogTo: 'Until',
  nfEvening: 'Day close',
  nfEveningHint: "In the evening: what you saved and where it goes — the card first, then the dream. If you're over: by how much, and tomorrow's allowance.",
  nfCash: 'Weekly cash',
  nfCashHint: "On cash day: how much to withdraw to cover the week's allowance.",
  nfCard: 'Card warnings',
  nfCardHint: "When the card reaches 70%, 90% and 100% of its cap, and before the bank takes the statement — every day if the balance won't cover it.",
  nfLeadDays: 'Warn before the statement debit by',
  nfDaysUnit: 'days',
  nfPayday: 'Payday',
  nfPaydayHint: "The new month's plan and what a work day gets.",
  nfDream: 'Dream updates',
  nfDreamHint: 'When the dream moves ahead of its plan or falls behind it — once, not every day.',
  nfCommitHint: 'Three days and one day before each commitment, and on the day.',
};
