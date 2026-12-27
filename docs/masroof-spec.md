# مصروف — the product contract (v2)

Agreed with the owner on 2026-12-27 through five rounds of questions. This
file is the single source of intent. Where code and this file disagree, this
file wins until the owner says otherwise.

## 1. The one idea

The app hands the user a daily allowance — a **مصروف**, the word a parent uses
for a child's pocket money. "يا أحمد، دول بتوعك النهاردة." The app is
responsible for the arithmetic; the user is responsible only for living inside
the figure. Every other screen exists to explain or protect that one number.

The allowance is sized so the user reaches his dream. Exceeding it must be
*felt* (the goal visibly moves), but handled with grace: one bad day is
absorbed across the rest of the month, not charged to tomorrow.

## 2. The user (real facts, not defaults — never hard-code these)

- Lives in the UAE, paid monthly on the 1st, walks to work (no transport cost).
- Normal work day: buys breakfast and lunch out; dinner is optional.
- Fasts Mondays and Thursdays (iftar + suhoor only → cheaper day).
- Friday at home. Saturday and Sunday are outing days (more expensive).
- Typical normal-day need: roughly 40–50 AED. He does not know the exact
  figure and wants the app to own it.
- Credit card: Emirates NBD. The bank auto-debits the **full statement** on
  the 1st. He wants to use it less: a monthly card cap, plus a **weekly cash
  withdrawal** that *is* the week's allowance. If the wallet is not on him he
  still pays by card; the app counts it and warns as the cap approaches. The
  cap should step down over time.
- Commitments: rent on the 1st, internet/phone on the 17th, AI subscriptions.
  No debts to people.
- Dream: 1,000,000 EGP, target April 2027, the larger dream being marriage. He
  accepts it may not be reached and wants the honest reachable figure.
- He logs each purchase at the moment it happens, *if* reminded well.

## 3. Day kinds

`work | fast | home | outing | travel`

A weekly pattern assigns a kind to each weekday (default for this user: Mon &
Thu `fast`, Fri `home`, Sat & Sun `outing`, the rest `work`). Any single date
can be overridden (he fasted on a Tuesday; this Saturday he stayed in). The
morning notification lets him confirm or change today's kind in one tap.

Each kind has a **weight** relative to a normal work day (`work = 1`). Defaults:
`fast 0.45, home 0.8, work 1, outing 1.8, travel 1`. Weights are settings, not
constants.

## 4. The allowance engine (`src/domain/masroof/`)

Pure, clock-injected, no I/O. Works on the **salary cycle** (payday → day
before next payday).

### 4.1 The base figure

`baseDaily` is what a normal work day costs. Source, in order: the user's
explicit setting → the learned figure from his own history (robust statistic,
only with enough density; see `floor.ts`) → nothing (the app asks).

`floorDaily` is the least a work day can be squeezed to (default 60% of base).
The floor is inviolable: when arithmetic wants less, the floor wins and the
goal absorbs the difference, visibly.

### 4.2 Planned day

`planned(d) = baseDaily × weight(kind(d))`

### 4.3 Running the cycle (sequential, deterministic)

Carry a deficit `D` (starts at 0, or at a declared opening figure). For each
day `d` from cycle start to today:

```
window(d)   = remaining days the deficit is spread over, per policy:
              'month' → d .. last day of cycle   (DEFAULT)
              'week'  → d .. end of d's week (week starts Monday), then any
                         remainder rolls into the next week
share(d)    = D × weight(d) / Σ weight(window(d))
allowance(d)= max(floor(d), planned(d) − share(d))        floor(d)=floorDaily×weight(d)
absorbed(d) = max(0, floor(d) − (planned(d) − share(d)))   ← charged to the goal

delta = allowance(d) − spent(d)
delta < 0  → overspend: D += −delta
delta ≥ 0  → the day closed under: recovered = share(d) is retired from D;
             saved(d) = delta → SWEPT (see §5). It is NOT added to later days.
```

Notes that are load-bearing:
- Today is *open*: its `saved` is not swept until the day ends. While open,
  `remaining = allowance − spentToday`, `over = max(0, spentToday − allowance)`.
- 'ask' policy: the engine computes the 'month' result and exposes the
  alternatives (`ifWeek`, `ifMonth`, `ifGoal`) so the UI can ask; the user's
  choice per overspend is stored against that date.
- Only **discretionary** spending counts (`classify.isDiscretionary`).
  Commitment settlements, card payments, transfers never touch the allowance.
- Changing a day's kind re-runs the cycle; nothing is stored that the engine
  could derive.

### 4.4 Meals

Today's allowance is split into meal budgets by kind:
- `work`: breakfast 25%, lunch 45%, dinner 30% (dinner marked optional)
- `fast`: iftar 65%, suhoor 35%
- `home`: one figure for groceries/delivery
- `outing`: outing 60%, meals 40%
Ratios are settings. The engine also emits **suggestions**: e.g. when the goal
is behind plan, "skip dinner tonight → +X to the dream"; when a meal slot is
overspent, what is left for the remaining slots.

### 4.5 Is the plan affordable?

`cyclePlan = Σ planned(d)` over the cycle. The cash-flow engine
(`evaluateFinancialState`) says what the cycle can actually afford after
commitments, the card statement, events and the reserve. If the plan exceeds
it, days are scaled toward the floor and the state is `tight`; below the floor
it is `short` and says by how much. The goal gets what the plan leaves.

## 5. Where saved money goes — "debt first"

`saved` is swept in this order: (1) outstanding card debt beyond the current
cycle's own spending, (2) the steering goal. The sweep is a *plan*, shown as
"راحوا للكارت / للحلم"; it becomes real when the card is paid or the transfer
is made.

## 6. Card and cash (`src/domain/cardPlan.ts`)

- `cardCap`: monthly ceiling on discretionary card spending. Starts from the
  user's recent real card usage and steps down each cycle (default −15%) to a
  floor (default 0 = card for emergencies only). The user can pin it.
- `weeklyCash`: at the start of each week (Monday) the app says "اسحب X كاش" —
  X = Σ allowance for that week, less what the cap still allows on card, less
  cash already in hand. Withdrawals are `wd` transactions and already move
  bank→cash correctly.
- Paying by card when cash was the plan is allowed; it counts against the cap
  and the allowance alike (one purchase, counted once), with warnings at 70%,
  90%, 100% of the cap.
- Statement lifecycle: reuse `statement.ts`. Auto-debit of the full statement
  on the due day is a predicted bank outflow; the app warns N days before if
  the bank balance will not cover it.

## 7. Events / "cases" and the timeline (`src/domain/timeline.ts`)

An **event** is a dated one-off, planned or already happened:
`{ id, title, date, amountAed, direction: 'out'|'in', kind: 'planned'|'actual', goalImpact }`
Examples: "تذكرة مصر أبريل 2027 — 1,800", "مصاريف النزلة — 6,000", "إيجار شقة",
"ظرف طارئ — بعت 2,000".

`projectTo(date)` answers "وانا نازل يوم كذا هيبقى معايا كام؟" and "لما أرجع دبي
هيبقى معايا كام؟": bank, cash, card owed, net, and the goal's standing on that
date, month by month, with every event applied on its date. Adding, editing or
deleting an event re-derives everything; the allowance changes only if the
current cycle's affordability changes.

**Daily goal indicators** (shown every day):
- projected amount at the target date at the current pace, in EGP and AED
- the reachable figure vs the dream (honest gap)
- ahead/behind plan, in days and in money
- what today did: "+X للحلم" or "−X، الحلم اتأخر N يوم"

## 8. Notifications (the product's voice)

Tone: **جدع وقت الالتزام، حازم وقت الغلط** — warm Egyptian Arabic when on
track, direct and unsoftened when over. English parity.

- Morning: today's allowance + meal split, with action buttons
  `صايم | عادي | خروجة` that change today's kind without opening the app.
- After every logged purchase: "فاضلك X لآخر اليوم" (or the firm variant).
- Meal-time nudges with the slot's budget.
- Log reminders through the day (existing cadence).
- Evening close: what was saved and where it went, or what was exceeded and
  how it was spread.
- Monday: weekly cash withdrawal amount.
- Card cap at 70/90/100%. Statement auto-debit warning. Commitments (1st, 17th).
- Payday: the new cycle's plan.

## 9. Calendar

An in-app month view: each day shows its kind, planned allowance, what was
spent, and events. Tap a day to change its kind or add an event. Optionally
reads the device calendar (permission-gated) to *suggest* outing/travel days;
it never changes a day silently.

## 10. Online

- OTA updates (exists).
- Cloud: automatic backup of the whole ledger document after changes
  (debounced), restore on a new phone. Reuses `ledgers.doc`.
- Live AED→EGP rate, refreshed daily, with the last good rate cached and the
  rate's date shown. A stale rate is labelled, never silently used as fresh.

## 11. Security (the owner calls this "very sensitive")

- App lock on launch and on return from background (biometric, with device
  credential fallback); lock timeout setting.
- Local data encrypted at rest (key in the platform keystore).
- Hide amounts in the app switcher / screenshots (FLAG_SECURE on Android).
- No amounts in notification text when "private notifications" is on.
- Cloud rows protected by RLS; nothing leaves the phone unless signed in.
- No analytics, no third-party SDKs that phone home.

## 12. UI direction

Lively and colourful; the designer chooses. Home is one thing: today's
allowance, big, with a ring that drains as he spends, the meal split under it,
one line of "why", and the dream indicator. Everything else is a tap away.

## 13. Build & delivery

GitHub Actions: on every push to the release branch, publish an OTA update;
build an APK when native inputs change (or on manual dispatch). The owner adds
one secret (`EXPO_TOKEN`) once.
