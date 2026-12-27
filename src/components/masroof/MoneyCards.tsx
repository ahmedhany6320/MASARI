import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { commitmentsDue, parseAmount, type CardPlan, type Commitment } from '../../domain';
import { useLocalization, usePalette } from '../../store/selectors';
import { useLedger } from '../../store/useLedger';
import { FONT, RADIUS, SPACE, TABULAR } from '../../theme/tokens';
import { Sheet, TextField } from '../fields';
import { Button, Caption, Meter } from '../ui';
import { daysWord, fill, formatDay } from './format';

/**
 * The compact cards under the allowance: the card cap, the week's cash, and
 * the next thing that will leave the bank. Each is one glance and one tap —
 * they exist to protect the figure above them, not to compete with it.
 */

/** The card cap as a bar, with the auto-debit underneath. */
export function CardCapBar({ plan, onPress }: { plan: CardPlan; onPress?: () => void }) {
  const p = usePalette();
  const { t, money, rtl, lang } = useLocalization();
  const align = { textAlign: rtl ? ('right' as const) : ('left' as const) };
  const row = { flexDirection: rtl ? ('row-reverse' as const) : ('row' as const) };

  // A cap of zero with no source is "not known yet", never "you are over".
  const unknown = plan.capSource === 'none';
  const emergencyOnly = !unknown && plan.cap <= 0;
  const left = Math.max(0, plan.cap - plan.used);
  const beyond = Math.max(0, plan.used - plan.cap);

  const color =
    unknown || plan.level === 'ok' ? p.positive : plan.level === 'warn' ? p.warn : p.over;

  const line = unknown
    ? t('mzCapUnknown')
    : emergencyOnly
      ? plan.used > 0
        ? fill(t('mzCapEmergencyUsed'), { x: money(plan.used) })
        : t('mzCapEmergency')
      : plan.level === 'over'
        ? beyond > 0.5
          ? fill(t('mzCapOver'), { x: money(beyond) })
          : t('mzCapAt')
        : plan.level === 'high'
          ? fill(t('mzCapHigh'), { x: money(left) })
          : plan.level === 'warn'
            ? fill(t('mzCapWarn'), { x: money(left) })
            : fill(t('mzCapOk'), { x: money(left) });

  const debit = plan.autoDebit;
  const debitLine =
    debit.amount > 0.5
      ? debit.daysAway < 0
        ? fill(t('mzDebitPast'), { x: money(debit.amount) })
        : debit.daysAway === 0
          ? fill(t('mzDebitToday'), { x: money(debit.amount) })
          : fill(t('mzDebitLine'), {
              x: money(debit.amount),
              date: formatDay(debit.date, lang),
              days: daysWord(debit.daysAway, lang),
            })
      : null;

  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole="button"
      accessibilityLabel={`${t('mzCapTitle')}. ${line}`}
      style={({ pressed }) => [
        styles.card,
        { backgroundColor: p.surface, borderColor: p.faint, opacity: pressed ? 0.85 : 1 },
      ]}
    >
      <View style={[styles.header, row]}>
        <Text style={[styles.title, { color: p.ink }]}>💳 {t('mzCapTitle')}</Text>
        <Text style={[styles.value, { color: p.ink }, TABULAR]}>
          {unknown ? money(plan.used) : `${money(plan.used)} / ${money(plan.cap)}`}
        </Text>
      </View>

      {!unknown && plan.cap > 0 ? (
        <View style={{ marginTop: SPACE.md }}>
          <Meter ratio={plan.ratio} color={color} />
        </View>
      ) : null}

      <Text
        style={[
          styles.note,
          { color: plan.level === 'ok' || unknown ? p.sub : color, fontWeight: plan.level === 'ok' || unknown ? '400' : '700' },
          align,
        ]}
      >
        {line}
      </Text>

      {!unknown && plan.capSource !== 'pinned' && Math.abs(plan.nextCap - plan.cap) > 0.5 ? (
        <Text style={[styles.note, { color: p.sub }, align]}>
          {fill(t('mzCapNext'), { x: money(plan.nextCap) })}
        </Text>
      ) : null}

      {debitLine ? (
        <Text style={[styles.note, { color: p.sub }, align]}>{debitLine}</Text>
      ) : null}
      {debit.amount > 0.5 && !debit.covered ? (
        <Text style={[styles.note, { color: p.over, fontWeight: '700' }, align]}>
          {fill(t('mzDebitShort'), { x: money(debit.shortBy) })}
        </Text>
      ) : null}
      {plan.carriedDebt > 0.5 ? (
        <Text style={[styles.note, { color: p.sub }, align]}>
          {fill(t('mzCarriedDebt'), { x: money(plan.carriedDebt) })}
        </Text>
      ) : null}
    </Pressable>
  );
}

/**
 * "Withdraw X in cash."
 *
 * Shown only when there is something to withdraw. The button does not assume
 * he took exactly the suggested amount — ATMs, and people, round — so it
 * opens a sheet with the figure filled in and editable, and what is recorded
 * is what he says he took.
 */
export function CashWithdrawCard({ plan }: { plan: CardPlan }) {
  const p = usePalette();
  const { t, money, rtl } = useLocalization();
  const addTx = useLedger((s) => s.addTx);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');

  if (!(plan.withdrawNow > 0)) return null;

  const amount = parseAmount(draft);
  const valid = amount != null && amount > 0;

  function record() {
    if (!valid || amount == null) return;
    addTx({ ts: Date.now(), type: 'wd', amt: amount, m: 'سحب كاش', mEn: 'Cash withdrawal' });
    setOpen(false);
  }

  const align = { textAlign: rtl ? ('right' as const) : ('left' as const) };

  return (
    <View style={[styles.card, { backgroundColor: p.accentWash, borderColor: p.accent }]}>
      <Text style={[styles.label, { color: p.accentDeep }, align]}>💵 {t('mzCashTitle')}</Text>
      <Text style={[styles.big, { color: p.ink }, align, TABULAR]}>
        {fill(t('mzCashWithdraw'), { x: money(plan.withdrawNow) })}
      </Text>
      <Text style={[styles.note, { color: p.sub }, align]}>
        {plan.cashInHand > 0.5
          ? fill(t('mzCashWhyHand'), { w: money(plan.weekPlanned), h: money(plan.cashInHand) })
          : fill(t('mzCashWhy'), { w: money(plan.weekPlanned) })}
      </Text>
      <View style={{ marginTop: SPACE.md }}>
        <Button
          label={t('mzCashDone')}
          onPress={() => {
            // Filled once, on opening: the plan changing underneath an open
            // sheet must not overwrite what is being typed.
            setDraft(String(Math.round(plan.withdrawNow)));
            setOpen(true);
          }}
        />
      </View>

      <Sheet
        visible={open}
        title={t('mzCashSheetT')}
        onClose={() => setOpen(false)}
        onSubmit={record}
        submitLabel={t('mzCashSheetSave')}
        canSubmit={valid}
      >
        <TextField
          label={t('mzCashSheetAmount')}
          hint={t('mzCashSheetHint')}
          value={draft}
          onChange={setDraft}
          numeric
          big
        />
      </Sheet>
    </View>
  );
}

export interface Obligation {
  commit: Commitment;
  amount: number;
  /** Days from today; negative when its day passed unticked this month. */
  daysAway: number;
  overdue: boolean;
}

/**
 * The next commitment that will take money, looking past the end of the
 * month.
 *
 * `commitmentsDue` describes the current calendar month only, which is right
 * for "what does this salary owe" and wrong for "what is next": on the 27th,
 * with everything ticked, it has nothing to say — while rent is four days
 * away. So anything already settled (or already past and settled) is read at
 * its next occurrence instead.
 */
export function nextObligation(commits: Commitment[], now: Date): Obligation | null {
  const items = commitmentsDue(commits, now).items;
  let best: Obligation | null = null;
  const consider = (o: Obligation) => {
    if (best == null) best = o;
    else if (o.overdue !== best.overdue ? o.overdue : o.daysAway < best.daysAway) best = o;
  };

  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  for (const it of items) {
    const c = it.commit;
    const amt = c.amt ?? 0;
    if (c.paused || amt <= 0 || c.day == null) continue;

    if (it.state === 'overdue') {
      consider({ commit: c, amount: amt, daysAway: it.daysAway ?? -1, overdue: true });
      continue;
    }
    if ((it.state === 'upcoming' || it.state === 'today') && it.daysAway != null) {
      consider({ commit: c, amount: amt, daysAway: it.daysAway, overdue: false });
      continue;
    }
    if (it.state === 'paid') {
      // Settled for this month: its next date is next month's, clamped so the
      // 31st still lands inside a short month.
      const y = now.getFullYear();
      const m = now.getMonth() + 1;
      const last = new Date(y, m + 1, 0).getDate();
      const due = new Date(y, m, Math.min(Math.max(1, c.day), last));
      const daysAway = Math.round((due.getTime() - today.getTime()) / 864e5);
      consider({ commit: c, amount: amt, daysAway, overdue: false });
    }
  }
  return best;
}

export function NextObligationCard({ commits, onPress }: { commits: Commitment[]; onPress?: () => void }) {
  const p = usePalette();
  const { t, money, rtl, lang } = useLocalization();
  const next = nextObligation(commits, new Date());
  if (next == null) return null;

  const when = next.overdue
    ? t('mzOblOverdue')
    : next.daysAway === 0
      ? t('mzOblToday')
      : next.daysAway === 1
        ? t('mzOblTomorrow')
        : fill(t('mzOblIn'), { days: daysWord(next.daysAway, lang) });

  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole="button"
      accessibilityLabel={`${t('mzOblTitle')}: ${next.commit[lang]}, ${money(next.amount)}, ${when}`}
      style={({ pressed }) => [
        styles.card,
        { backgroundColor: p.surface, borderColor: p.faint, opacity: pressed ? 0.85 : 1 },
      ]}
    >
      <View style={[styles.header, { flexDirection: rtl ? 'row-reverse' : 'row' }]}>
        <View style={{ flex: 1 }}>
          <Caption>🗓️ {t('mzOblTitle')}</Caption>
          <Text
            style={[styles.title, { color: p.ink, textAlign: rtl ? 'right' : 'left', marginTop: 2 }]}
            numberOfLines={1}
          >
            {next.commit[lang]}
          </Text>
        </View>
        <View style={{ alignItems: rtl ? 'flex-start' : 'flex-end' }}>
          <Text style={[styles.value, { color: p.ink }, TABULAR]}>{money(next.amount)}</Text>
          <Text
            style={{
              color: next.overdue ? p.warn : next.daysAway <= 1 ? p.accentDeep : p.sub,
              fontSize: FONT.small,
              fontWeight: next.overdue || next.daysAway <= 1 ? '700' : '400',
            }}
          >
            {when}
          </Text>
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: RADIUS.lg, borderWidth: StyleSheet.hairlineWidth, padding: SPACE.lg, marginBottom: SPACE.md },
  header: { alignItems: 'center', justifyContent: 'space-between', gap: SPACE.md },
  title: { fontSize: FONT.body, fontWeight: '800' },
  value: { fontSize: FONT.body, fontWeight: '700' },
  label: { fontSize: FONT.small, fontWeight: '700' },
  big: { fontSize: FONT.large, fontWeight: '800', marginTop: SPACE.xs },
  note: { fontSize: FONT.small, lineHeight: FONT.small * 1.5, marginTop: SPACE.sm },
});
