import { create } from 'zustand';
import { uuid } from '../lib/id';
import { secureStorage } from '../lib/secureStorage';
import { createJSONStorage, persist } from 'zustand/middleware';
import {
  cycleKey,
  DEFAULT_FX_RATE,
  emptyLedger,
  LEDGER_SCHEMA_VERSION,
  migrateState,
  cardCapCycle,
  recordSettlement,
  withMasroofDefaults,
  type DayKind,
  type MasroofSettings,
  type OverspendChoice,
  type PlanEvent,
  normalizeAmount,
  normalizeMagnitude,
  type Account,
  type CardConfig,
  type CardSetup,
  type Commitment,
  type Goal,
  type Lang,
  type Ledger,
  type OvertimeEntry,
  type Person,
  type PlannedTransfer,
  type Receivable,
  type SalaryStatus,
  type Theme,
  type Tx,
  type TxType,
  cardFromStatement,
} from '../domain';

/**
 * When the scheduled local notifications fire, and which ones.
 *
 * Satisfies `NotifyReminders` in `src/domain/notifyMasroof.ts`, which is what
 * the scheduler reads. Keys added here are filled from the defaults for old
 * saves by the persist `merge` below, so adding one needs no migration.
 */
export interface Reminders {
  /** Morning brief: today's allowance and meal split (or, before the مصروف is set up, the safe-spend limit). */
  morning: boolean;
  morningHour: number;
  /** Evening close: what was saved and where it went, or what was exceeded and how it is spread. */
  evening: boolean;
  eveningHour: number;
  /** Heads-up on commitments falling due. */
  commitments: boolean;
  /** Frequent prompts to record spending while it is still remembered. */
  logSpending: boolean;
  /** Hours between those prompts. */
  logEveryHours: number;
  /** The window they fire in, inclusive. */
  logFromHour: number;
  logToHour: number;
  /** Meal-time nudges with the slot's budget. */
  meals: boolean;
  /** Meal times, 'HH:MM' 24-hour. Iftar and suhoor are clock times he sets — not computed prayer times. */
  breakfastAt: string;
  lunchAt: string;
  dinnerAt: string;
  iftarAt: string;
  suhoorAt: string;
  outingAt: string;
  /** "What's left today" right after each logged purchase. */
  afterSpend: boolean;
  /** The weekly cash withdrawal, on the cash day. */
  weeklyCash: boolean;
  /** Card cap at 70/90/100% and the statement auto-debit warning. */
  cardWarnings: boolean;
  /** Days before the auto-debit that the warning starts. */
  autoDebitLeadDays: number;
  /** The new cycle's plan on payday. */
  payday: boolean;
  /** A line when the dream moves ahead of, or falls behind, its plan. */
  dream: boolean;
}

/** Settings live alongside the ledger but are deliberately not part of it. */
export interface Settings {
  lang: Lang;
  theme: Theme;
  /** EGP per AED. */
  fxRate: number;
  onboarded: boolean;
  /** Require device biometrics on launch. */
  biometricLock: boolean;
  reminders: Reminders;
  /**
   * How long the app may sit in the background before it locks again:
   * 0 (at once), 60 000 (1 min) or 300 000 (5 min). Only read when
   * `biometricLock` is on. A cold start always locks.
   */
  lockAfterMs: number;
  /** Blank the app in the recent-apps screen and block screenshots (FLAG_SECURE). */
  hideInSwitcher: boolean;
  /** Refresh `fxRate` from the internet once a day. Off = the rate is only ever typed in. */
  fxAuto: boolean;
  /** When the live rate in `fxRate` was published (epoch ms); null if never fetched. */
  fxUpdatedAt: number | null;
}

export interface LedgerStore {
  ledger: Ledger;
  settings: Settings;
  /** False until the persisted state has been read back from disk. */
  hydrated: boolean;

  setLang: (lang: Lang) => void;
  setTheme: (theme: Theme) => void;
  setFxRate: (rate: number) => void;
  setBiometricLock: (on: boolean) => void;
  setLockAfterMs: (ms: number) => void;
  setHideInSwitcher: (on: boolean) => void;
  setFxAuto: (on: boolean) => void;
  setFxUpdatedAt: (ts: number | null) => void;
  setReminders: (patch: Partial<Reminders>) => void;
  completeOnboarding: (init: Partial<Ledger>) => void;

  addTx: (tx: Omit<Tx, 'id'>) => void;
  removeTx: (id: string) => void;
  /** Quick-add: the common case of recording a spend. */
  spend: (args: { amt: number; cat?: string | null; acct?: Account; memo?: string }) => void;

  setBase: (base: number) => void;
  setBankOpen: (amt: number) => void;
  setCashOpen: (amt: number | null) => void;

  addCommitment: (c: Omit<Commitment, 'id'>) => void;
  updateCommitment: (id: string, patch: Partial<Commitment>) => void;
  /** Mark a commitment settled (or not) FOR THE CURRENT CYCLE. */
  setCommitmentPaid: (id: string, paid: boolean) => void;
  /**
   * Settle a commitment for this cycle at what it ACTUALLY cost, recording the
   * payment so it appears in history. The difference from the planned figure
   * flows to the goal.
   */
  settleCommitment: (id: string, actual: number, acct?: Account) => void;
  /** Mark this cycle's planned transfer as satisfied by what was really sent. */
  setTransferSent: (id: string, sent: boolean) => void;
  /**
   * Creates the standard obligations for a ledger that has none.
   *
   * These are seeded at onboarding, but anyone who set the app up before they
   * existed has an empty list — and an empty list is not "no obligations", it
   * is the salary reporting itself as entirely free and the goal quietly
   * swallowing rent money. Additive and safe to call twice: it adds only what
   * is missing.
   */
  removeCommitment: (id: string) => void;

  addGoal: (g: Omit<Goal, 'id'>) => void;
  updateGoal: (id: string, patch: Partial<Goal>) => void;
  removeGoal: (id: string) => void;

  addPerson: (p: Omit<Person, 'id'>) => void;
  updatePerson: (id: string, patch: Partial<Person>) => void;
  removePerson: (id: string) => void;

  addReceivable: (r: Omit<Receivable, 'id'>) => void;
  updateReceivable: (id: string, patch: Partial<Receivable>) => void;
  removeReceivable: (id: string) => void;
  /** Marks a receivable arrived, posting the money into an account. */
  receiveReceivable: (id: string, actual: number, acct: Account) => void;

  addPlannedTransfer: (t: Omit<PlannedTransfer, 'id'>) => void;
  removePlannedTransfer: (id: string) => void;
  /** Records an executed international transfer, moving money out of the bank. */
  sendTransfer: (args: {
    amt: number;
    fee?: number;
    rate?: number;
    to?: string;
    purpose?: string;
    memo?: string;
    goalId?: string;
    egp?: number;
  }) => void;

  addOvertime: (e: Omit<OvertimeEntry, 'id'>) => void;
  removeOvertime: (id: string) => void;

  setCardSetup: (setup: CardSetup | null) => void;
  setCardConfig: (cfg: Partial<CardConfig>) => void;
  /** Reconciles the card, logging the correction as an auditable entry. */
  reconcileCard: (delta: number, reason: string) => void;
  /**
   * Brings the card in line with a bank statement: the close and due days,
   * what the closed statement still asks for and what has been spent since.
   * Installment figures are kept unless given.
   */
  applyCardStatement: (s: {
    closeDay: number;
    dueDay: number | null;
    statement: number;
    unbilled: number;
    instBal?: number;
    instMo?: number;
  }) => void;
  /** Records a payment against the card statement. */
  payCard: (amt: number, acct: Account) => void;

  setSalaryStatus: (status: SalaryStatus, actual?: number | null) => void;
  /**
   * Declares the real position right now and starts counting from here,
   * instead of demanding weeks of back-filled history.
   */
  startFromToday: (snapshot: {
    bank: number;
    cash: number | null;
    cardStatement: number;
    cardUnbilled: number;
    instBal: number;
    instMo: number;
    spentThisCycle: number;
  }) => void;
  setSavingsTarget: (target: number | null) => void;
  /** Choose which goal steers spending. `null` restores the default. */
  setSteeringGoal: (id: string | null) => void;

  // ---- مصروف: the daily allowance (docs/masroof-spec.md) -------------------
  /** Merge a change into the allowance settings, creating them if absent. */
  setMasroof: (patch: Partial<MasroofSettings>) => void;
  /** Override one date's kind; `null` returns it to the weekly pattern. */
  setDayKind: (date: string, kind: DayKind | null) => void;
  /** Record how one overspent day is to be recovered ('ask' policy). */
  setOverspendChoice: (date: string, choice: OverspendChoice) => void;
  addEvent: (e: Omit<PlanEvent, 'id'>) => void;
  updateEvent: (id: string, patch: Partial<Omit<PlanEvent, 'id'>>) => void;
  removeEvent: (id: string) => void;
  /** The least the user can live on per day — goals may never breach it. */
  setMinDailySpend: (amount: number | null) => void;
  /** The top of the living band: a balanced day rather than a tight one. */
  setComfortDailySpend: (amount: number | null) => void;
  /** Cash reserve held liquid against irregular spending. */
  setBufferTarget: (amount: number | null) => void;
  /** How a goal is pursued: fixed amount+date, stretch the date, or fix the date. */
  setGoalMode: (goalId: string, mode: 'fixed' | 'stretch' | 'horizon') => void;
  /** Choose whether the daily limit is sized from the salary or the balance. */
  setSslBasis: (basis: 'salary' | 'balance' | 'goal') => void;

  addCategory: (ar: string, en: string) => void;
  removeCategory: (id: string) => void;

  /** Settles money owed to or by a person. */
  settlePerson: (id: string, amt: number, acct: Account) => void;

  setBudget: (catId: string, amount: number | null) => void;
  learnRule: (merchant: string, catId: string) => void;

  /** Wipes everything back to a blank ledger. */
  reset: () => void;
  /** Replaces local state wholesale — used by restore and by cloud pull. */
  replaceAll: (ledger: Ledger, settings?: Partial<Settings>) => void;
}

const DEFAULT_SETTINGS: Settings = {
  lang: 'ar',
  theme: 'light',
  fxRate: DEFAULT_FX_RATE,
  onboarded: false,
  biometricLock: false,
  lockAfterMs: 60_000,
  hideInSwitcher: true,
  fxAuto: true,
  fxUpdatedAt: null,
  reminders: {
    morning: true,
    morningHour: 9,
    evening: true,
    eveningHour: 21,
    commitments: true,
    logSpending: true,
    logEveryHours: 2,
    logFromHour: 9,
    logToHour: 23,
    meals: true,
    breakfastAt: '08:30',
    lunchAt: '13:00',
    dinnerAt: '20:00',
    iftarAt: '18:00',
    suhoorAt: '04:00',
    outingAt: '17:00',
    afterSpend: true,
    weeklyCash: true,
    cardWarnings: true,
    autoDebitLeadDays: 3,
    payday: true,
    dream: true,
  },
};

/**
 * Ids are UUIDs rather than readable prefixed strings, because they are used
 * verbatim as Postgres primary keys during sync — see `src/lib/id.ts`.
 */
function newId(): string {
  return uuid();
}

/**
 * The ledger store.
 *
 * Offline-first on purpose: this is the source of truth on the device, and it
 * is fully functional with no account and no network. Cloud sync, when it is
 * configured, pushes from here — it is never required for the app to work,
 * which matters for a finance app people open in a shop with bad signal.
 *
 * Note that no derived figure is stored. Balances, the card position and the
 * safe spend limit are always recomputed from the ledger by `src/domain`, so
 * they can never drift out of sync with the transactions behind them.
 */
export const useLedger = create<LedgerStore>()(
  persist(
    (set, get) => ({
      ledger: emptyLedger(uuid),
      settings: { ...DEFAULT_SETTINGS },
      hydrated: false,

      setLang: (lang) => set((s) => ({ settings: { ...s.settings, lang } })),
      setTheme: (theme) => set((s) => ({ settings: { ...s.settings, theme } })),
      setFxRate: (fxRate) =>
        set((s) => ({ settings: { ...s.settings, fxRate: fxRate > 0 ? fxRate : s.settings.fxRate } })),
      setBiometricLock: (biometricLock) => set((s) => ({ settings: { ...s.settings, biometricLock } })),
      setLockAfterMs: (ms) =>
        set((s) => ({
          settings: { ...s.settings, lockAfterMs: Number.isFinite(ms) && ms >= 0 ? Math.round(ms) : s.settings.lockAfterMs },
        })),
      setHideInSwitcher: (hideInSwitcher) => set((s) => ({ settings: { ...s.settings, hideInSwitcher } })),
      setFxAuto: (fxAuto) => set((s) => ({ settings: { ...s.settings, fxAuto } })),
      setFxUpdatedAt: (fxUpdatedAt) => set((s) => ({ settings: { ...s.settings, fxUpdatedAt } })),
      setReminders: (patch) =>
        set((s) => ({ settings: { ...s.settings, reminders: { ...s.settings.reminders, ...patch } } })),

      completeOnboarding: (init) =>
        set((s) => ({
          ledger: { ...s.ledger, ...init },
          settings: { ...s.settings, onboarded: true },
        })),

      addTx: (tx) =>
        set((s) => ({
          // Newest first: every screen that shows transactions wants that order,
          // and sorting at render time would repeat the work on every frame.
          ledger: {
            ...s.ledger,
            tx: [
              {
                ...tx,
                // The single gate every recorded amount passes through:
                // rounded to the minor unit so binary drift never
                // accumulates, and a magnitude — because every type but one
                // carries its direction itself, so a typed minus sign would
                // make an expense raise the balance. `adjust` is the
                // exception: a reconciliation genuinely goes either way, and
                // its sign is the whole point.
                amt: tx.type === 'adjust' ? normalizeAmount(tx.amt) : normalizeMagnitude(tx.amt),
                ...(tx.back == null ? {} : { back: normalizeMagnitude(tx.back) }),
                ...(tx.fee == null ? {} : { fee: normalizeMagnitude(tx.fee) }),
                id: newId(),
              },
              ...s.ledger.tx,
            ],
          },
        })),

      removeTx: (id) =>
        set((s) => ({ ledger: { ...s.ledger, tx: s.ledger.tx.filter((t) => t.id !== id) } })),

      spend: ({ amt, cat, acct = 'card', memo }) => {
        const type: TxType = 'expense';
        get().addTx({ ts: Date.now(), type, cat: cat ?? null, acct, amt, m: memo, mEn: memo });
      },

      setBase: (base) => set((s) => ({ ledger: { ...s.ledger, base } })),
      setBankOpen: (bankOpen) => set((s) => ({ ledger: { ...s.ledger, bankOpen } })),
      setCashOpen: (cashOpen) => set((s) => ({ ledger: { ...s.ledger, cashOpen } })),

      addCommitment: (c) =>
        set((s) => ({ ledger: { ...s.ledger, commits: [...s.ledger.commits, { ...c, id: newId() }] } })),
      settleCommitment: (id, actual, acct = 'bank') => {
        const c = get().ledger.commits.find((k) => k.id === id);
        if (!c) return;
        const now = Date.now();
        const cycle = cycleKey(new Date(now));

        // Recorded as a real expense, tagged with the commitment so the daily
        // allowance does not charge it a second time.
        get().addTx({
          ts: now,
          type: 'expense',
          acct,
          amt: actual,
          m: c.ar,
          mEn: c.en,
          commitId: id,
        });
        const txId = get().ledger.tx[0]?.id;

        set((st) => ({
          ledger: {
            ...st.ledger,
            commits: st.ledger.commits.map((k) =>
              k.id === id
                ? // Appended to the series rather than written over it.
                  // Settling October used to overwrite September, so the
                  // month a bill came in under plan — and the money that
                  // sent to the goal — stopped being answerable the moment
                  // the next month was ticked.
                  recordSettlement(k, { cycle, actual, ts: now, txId })
                : k,
            ),
          },
        }));
      },

      setTransferSent: (id, sent) =>
        set((st) => ({
          ledger: {
            ...st.ledger,
            planTf: st.ledger.planTf.map((tf) =>
              tf.id === id ? { ...tf, sentFor: sent ? cycleKey(new Date()) : null } : tf,
            ),
          },
        })),

      setCommitmentPaid: (id, paid) =>
        set((st) => ({
          ledger: {
            ...st.ledger,
            commits: st.ledger.commits.map((k) =>
              k.id === id
                ? {
                    ...k,
                    // Stamping the cycle is what lets the flag expire by
                    // itself; `paidMonth` is kept in step only so an older
                    // build reading this save still sees something sensible.
                    paidFor: paid ? cycleKey(new Date()) : null,
                    paidMonth: paid,
                  }
                : k,
            ),
          },
        })),

      updateCommitment: (id, patch) =>
        set((s) => ({
          ledger: {
            ...s.ledger,
            commits: s.ledger.commits.map((c) => (c.id === id ? { ...c, ...patch } : c)),
          },
        })),
      removeCommitment: (id) =>
        set((s) => ({ ledger: { ...s.ledger, commits: s.ledger.commits.filter((c) => c.id !== id) } })),

      addGoal: (g) =>
        set((s) => ({ ledger: { ...s.ledger, goals: [...s.ledger.goals, { ...g, id: newId() }] } })),
      updateGoal: (id, patch) =>
        set((s) => ({
          ledger: { ...s.ledger, goals: s.ledger.goals.map((g) => (g.id === id ? { ...g, ...patch } : g)) },
        })),
      removeGoal: (id) =>
        set((s) => ({ ledger: { ...s.ledger, goals: s.ledger.goals.filter((g) => g.id !== id) } })),

      addPerson: (p) =>
        set((s) => ({ ledger: { ...s.ledger, people: [...s.ledger.people, { ...p, id: newId() }] } })),
      updatePerson: (id, patch) =>
        set((s) => ({
          ledger: { ...s.ledger, people: s.ledger.people.map((p) => (p.id === id ? { ...p, ...patch } : p)) },
        })),
      removePerson: (id) =>
        set((s) => ({ ledger: { ...s.ledger, people: s.ledger.people.filter((p) => p.id !== id) } })),

      // ---- receivables ----------------------------------------------------
      addReceivable: (r) =>
        set((s) => ({ ledger: { ...s.ledger, recv: [...s.ledger.recv, { ...r, id: newId() }] } })),
      updateReceivable: (id, patch) =>
        set((s) => ({
          ledger: { ...s.ledger, recv: s.ledger.recv.map((r) => (r.id === id ? { ...r, ...patch } : r)) },
        })),
      removeReceivable: (id) =>
        set((s) => ({ ledger: { ...s.ledger, recv: s.ledger.recv.filter((r) => r.id !== id) } })),

      receiveReceivable: (id, actual, acct) => {
        const r = get().ledger.recv.find((x) => x.id === id);
        if (!r) return;
        // Expected money only enters the balance once it has actually arrived,
        // and at the amount that actually arrived — not the estimate.
        get().addTx({
          ts: Date.now(),
          type: 'income',
          acct,
          amt: actual,
          m: r.ar,
          mEn: r.en,
        });
        get().updateReceivable(id, { status: 'received', actual });
      },

      // ---- transfers ------------------------------------------------------
      addPlannedTransfer: (t) =>
        set((s) => ({ ledger: { ...s.ledger, planTf: [...s.ledger.planTf, { ...t, id: newId() }] } })),
      removePlannedTransfer: (id) =>
        set((s) => ({ ledger: { ...s.ledger, planTf: s.ledger.planTf.filter((t) => t.id !== id) } })),

      sendTransfer: ({ amt, fee, rate, to, purpose, memo, goalId, egp }) => {
        // The fee leaves the bank alongside the transfer, so the ledger records
        // the full amount that actually left. Storing the fee separately keeps
        // it reportable without a second entry to reconcile.
        get().addTx({
          ts: Date.now(),
          type: 'remit',
          amt: amt + (fee ?? 0),
          m: memo ?? to,
          mEn: memo ?? to,
          purpose: purpose ?? 'other',
          fee: fee && fee > 0 ? fee : undefined,
          // The rate is frozen at send time: history must not be rewritten
          // every time the exchange rate moves.
          rate,
          to,
        });
        // A transfer earmarked for a goal also credits that goal, in the goal's
        // own currency — otherwise the money would leave the bank and vanish
        // from the plan entirely.
        if (goalId) {
          const g = get().ledger.goals.find((x) => x.id === goalId);
          if (g) {
            const egpGoal = g.currency ? g.currency === 'EGP' : g.id === 'egypt';
            get().updateGoal(goalId,
              egpGoal && egp != null
                ? { extEgp: (g.extEgp ?? 0) + egp }
                : { alloc: g.alloc + amt },
            );
          }
        }
      },

      // ---- overtime -------------------------------------------------------
      addOvertime: (e) =>
        set((s) => ({ ledger: { ...s.ledger, otEntries: [...s.ledger.otEntries, { ...e, id: newId() }] } })),
      removeOvertime: (id) =>
        set((s) => ({ ledger: { ...s.ledger, otEntries: s.ledger.otEntries.filter((e) => e.id !== id) } })),

      // ---- card -----------------------------------------------------------
      setCardSetup: (cardSetup) =>
        set((s) => ({
          ledger: {
            ...s.ledger,
            // Stamped on save so the installment plan can amortise from a
            // known start. Without it the balance stays frozen at its opening
            // figure however many months are paid.
            cardSetup: cardSetup ? { ...cardSetup, setupAt: Date.now() } : null,
          },
        })),
      setCardConfig: (cfg) =>
        set((s) => ({ ledger: { ...s.ledger, cardCfg: { ...s.ledger.cardCfg, ...cfg } } })),

      reconcileCard: (delta, reason) =>
        set((s) => ({
          ledger: {
            ...s.ledger,
            cardAdj: s.ledger.cardAdj + delta,
            cardAdjNote: reason.trim() || s.ledger.cardAdjNote || null,
          },
        })),

      applyCardStatement: (figures) =>
        set((s) => ({
          ledger: { ...s.ledger, ...cardFromStatement(s.ledger, figures, Date.now()), cardAdjNote: null },
        })),

      payCard: (amt, acct) => {
        get().addTx({ ts: Date.now(), type: 'ccpay', acct, amt, m: 'سداد البطاقة', mEn: 'Card payment' });
      },

      // ---- salary ---------------------------------------------------------
      setSalaryStatus: (salStatus, salActual) =>
        set((s) => ({
          ledger: {
            ...s.ledger,
            salStatus,
            salActual: salActual ?? s.ledger.salActual,
            // Stamping the cycle is what makes the flag expire by itself.
            // Without it, ticking September's salary left the app claiming
            // every later salary had landed too.
            salFor: salStatus === 'received' ? cycleKey(new Date()) : null,
          },
        })),
      setSavingsTarget: (savTarget) => set((s) => ({ ledger: { ...s.ledger, savTarget } })),

      /*
       * Which goal steers spending. Without an explicit choice the app takes
       * the first dated goal, which is fine with one goal and arbitrary with
       * several — and the goal screen would then render a different goal from
       * the one the daily limit was actually working toward.
       */
      setSteeringGoal: (steerGoalId) =>
        set((s) => ({ ledger: { ...s.ledger, steerGoalId } })),

      // ---- مصروف ----------------------------------------------------------
      /*
       * Every write goes through `withMasroofDefaults`, so a ledger that has
       * never had allowance settings gets a complete object on first touch
       * rather than a partial one the engine would have to defend against.
       */
      setMasroof: (patch) =>
        set((s) => {
          const next = withMasroofDefaults({ ...(s.ledger.masroof ?? {}), ...patch });
          /*
           * The card cap steps down once per cycle counted from the cycle it
           * was switched on. With no start stamped, every cycle reads as the
           * first and the cap never moves — so the first write stamps it.
           */
          if (next.cardCap.startCycle == null) {
            next.cardCap = {
              ...next.cardCap,
              startCycle: cardCapCycle(next.payday, new Date()),
            };
          }
          return { ledger: { ...s.ledger, masroof: next } };
        }),
      setDayKind: (date, kind) =>
        set((s) => {
          const m = withMasroofDefaults(s.ledger.masroof);
          const dayOverrides = { ...m.dayOverrides };
          if (kind == null) delete dayOverrides[date];
          else dayOverrides[date] = kind;
          return { ledger: { ...s.ledger, masroof: { ...m, dayOverrides } } };
        }),
      setOverspendChoice: (date, choice) =>
        set((s) => {
          const m = withMasroofDefaults(s.ledger.masroof);
          return {
            ledger: {
              ...s.ledger,
              masroof: { ...m, overspendChoices: { ...m.overspendChoices, [date]: choice } },
            },
          };
        }),
      addEvent: (e) =>
        set((s) => ({
          ledger: {
            ...s.ledger,
            events: [
              ...(s.ledger.events ?? []),
              { ...e, amount: normalizeMagnitude(e.amount), id: newId() },
            ],
          },
        })),
      updateEvent: (id, patch) =>
        set((s) => ({
          ledger: {
            ...s.ledger,
            events: (s.ledger.events ?? []).map((e) =>
              e.id === id
                ? {
                    ...e,
                    ...patch,
                    ...(patch.amount == null ? {} : { amount: normalizeMagnitude(patch.amount) }),
                  }
                : e,
            ),
          },
        })),
      removeEvent: (id) =>
        set((s) => ({
          ledger: { ...s.ledger, events: (s.ledger.events ?? []).filter((e) => e.id !== id) },
        })),

      setComfortDailySpend: (amount) =>
        set((st) => ({
          ledger: {
            ...st.ledger,
            comfortDailySpend: amount != null && amount > 0 ? amount : null,
          },
        })),

      setBufferTarget: (amount) =>
        set((st) => ({
          ledger: {
            ...st.ledger,
            bufferTarget: amount != null && amount > 0 ? amount : null,
          },
        })),

      setMinDailySpend: (minDailySpend) =>
        set((s) => ({
          ledger: {
            ...s.ledger,
            minDailySpend: minDailySpend != null && minDailySpend > 0 ? minDailySpend : null,
          },
        })),

      setSslBasis: (sslBasis) => set((st) => ({ ledger: { ...st.ledger, sslBasis } })),

      setGoalMode: (goalId, mode) =>
        set((s) => ({
          ledger: { ...s.ledger, goalMode: { ...(s.ledger.goalMode ?? {}), [goalId]: mode } },
        })),

      startFromToday: (snap) =>
        set((s) => ({
          ledger: {
            ...s.ledger,
            bankOpen: snap.bank,
            cashOpen: snap.cash,
            cardSetup: {
              stmt0: snap.cardStatement,
              unbilled0: snap.cardUnbilled,
              instBal: snap.instBal,
              instMo: snap.instMo,
            },
            cardAdj: 0,
            // History is kept for analytics but stops moving balances: the
            // figures above already include everything that came before.
            tx: s.ledger.tx.map((x) => ({ ...x, post: false })),
            baseline: { ts: Date.now(), cycleSpentBefore: snap.spentThisCycle },
            lastRecStr: new Date().toISOString().slice(0, 10),
          },
        })),

      // ---- categories -----------------------------------------------------
      addCategory: (ar, en) =>
        set((s) => ({
          ledger: { ...s.ledger, cats: [...s.ledger.cats, { id: newId(), ar, en: en || ar }] },
        })),
      removeCategory: (id) =>
        set((s) => {
          const budgets = { ...s.ledger.budgets };
          delete budgets[id];
          return {
            ledger: {
              ...s.ledger,
              cats: s.ledger.cats.filter((c) => c.id !== id),
              budgets,
              // Spending history outlives its category: the entries stay, they
              // just lose the label. Deleting them would silently rewrite the
              // month's totals.
              tx: s.ledger.tx.map((x) => (x.cat === id ? { ...x, cat: null } : x)),
            },
          };
        }),

      // ---- people ---------------------------------------------------------
      settlePerson: (id, amt, acct) => {
        const person = get().ledger.people.find((p) => p.id === id);
        if (!person) return;
        // Paying someone you owe is money out; being repaid is money in.
        get().addTx({
          ts: Date.now(),
          type: person.dir === 'owe' ? 'debtpay' : 'income',
          acct,
          amt,
          m: `${person.dir === 'owe' ? 'سداد' : 'استلام من'} — ${person.name}`,
          mEn: `${person.dir === 'owe' ? 'Payment' : 'Received from'} — ${person.name}`,
          personId: id,
        });
        get().updatePerson(id, { out: Math.max(0, person.out - amt) });
      },

      setBudget: (catId, amount) =>
        set((s) => {
          const budgets = { ...s.ledger.budgets };
          // Removing the key is not the same as storing zero: zero is a real
          // budget of nothing, absent means "not budgeted".
          if (amount == null) delete budgets[catId];
          else budgets[catId] = amount;
          return { ledger: { ...s.ledger, budgets } };
        }),

      learnRule: (merchant, catId) =>
        set((s) => ({
          ledger: { ...s.ledger, rules: { ...s.ledger.rules, [merchant.trim().toLowerCase()]: catId } },
        })),

      reset: () => set({ ledger: emptyLedger(uuid), settings: { ...DEFAULT_SETTINGS } }),

      replaceAll: (ledger, settings) =>
        set((s) => ({ ledger, settings: { ...s.settings, ...settings } })),
    }),
    {
      name: 'masari.ledger.v1',
      // Sealed at rest; a save written unencrypted by an older build is read
      // as-is and sealed on the next write. See src/lib/secureStorage.ts.
      storage: createJSONStorage(() => secureStorage),
      partialize: (s) => ({ ledger: s.ledger, settings: s.settings }),
      /**
       * The schema version of the save this build writes.
       *
       * Saves written before versioning have none, which zustand reads as 0 —
       * exactly the version the first migration expects, so existing phones
       * upgrade without special handling.
       */
      version: LEDGER_SCHEMA_VERSION,
      /**
       * Schema changes live in an ordered chain in `domain/migrate.ts`, where
       * they are pure and tested, rather than as fix-ups inside `merge`.
       *
       * The difference is not tidiness. A fix-up in `merge` runs on every
       * launch, so the one correcting a stale `sslBasis` also undid that same
       * choice when the user later made it deliberately. A migration runs
       * once, against the version that needed it.
       */
      migrate: (persisted, from) => migrateState(persisted, from) as never,
      /**
       * Zustand's default merge is shallow, so a ledger saved by an older
       * build would replace `settings` wholesale and drop any key added since
       * — leaving, say, `settings.reminders` undefined and crashing on first
       * read. Filling from the defaults per level keeps old saves loadable as
       * the shape grows. Shape-filling only: no schema repair belongs here.
       */
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<LedgerStore>;
        const savedLedger = { ...(saved.ledger ?? {}) };

        return {
          ...current,
          ...saved,
          ledger: { ...current.ledger, ...savedLedger },
          settings: {
            ...current.settings,
            ...(saved.settings ?? {}),
            reminders: {
              ...current.settings.reminders,
              ...(saved.settings?.reminders ?? {}),
            },
          },
        };
      },
      // Runs after the persisted state has been read back. Flipping `hydrated`
      // only here lets the UI hold a splash rather than flashing an empty
      // ledger over the user's real data for a frame. Safe to reference
      // `useLedger` from inside its own initializer because this callback fires
      // asynchronously, long after the binding is assigned.
      onRehydrateStorage: () => () => {
        useLedger.setState({ hydrated: true });
      },
    },
  ),
);
