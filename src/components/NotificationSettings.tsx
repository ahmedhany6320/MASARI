import { useEffect, useState } from 'react';
import { Alert, Linking, Switch, View } from 'react-native';
import { MEAL_TIME_DEFAULTS, morningMessage, shiftClock, type MealTimeKey } from '../domain';
import { notificationSnapshot } from '../hooks/useNotificationSync';
import {
  canNotify,
  getPermissionState,
  requestPermission,
  rescheduleAll,
  sendTestNotification,
  type PermissionState,
} from '../lib/notifications';
import { useLocalization, usePalette } from '../store/selectors';
import { useLedger, type Reminders } from '../store/useLedger';
import { SPACE } from '../theme/tokens';
import { Body, Button, Caption, Card, Title } from './ui';

const HOURS = [6, 7, 8, 9, 10, 11, 12] as const;
const EVENING_HOURS = [18, 19, 20, 21, 22, 23] as const;
const LEAD_DAYS = [1, 2, 3, 5] as const;
const pad = (n: number) => String(n).padStart(2, '0');

/**
 * Notification settings.
 *
 * The permission state drives what is shown: there is no point offering
 * toggles for notifications the OS will refuse to deliver, and a denied
 * permission can only be undone in system settings, so that case gets a link
 * rather than a button that would silently do nothing.
 *
 * The order follows the day: privacy first (it governs everything below),
 * then morning, purchases, meals, log prompts, the evening close, and the
 * occasional ones — cash, card, commitments, payday, the dream.
 */
export function NotificationSettings() {
  const p = usePalette();
  const { t, lang, rtl } = useLocalization();

  const ledger = useLedger((s) => s.ledger);
  const fxRate = useLedger((s) => s.settings.fxRate);
  const reminders = useLedger((s) => s.settings.reminders);
  const setReminders = useLedger((s) => s.setReminders);
  const setMasroof = useLedger((s) => s.setMasroof);
  const privateOn = ledger.masroof?.privateNotifications === true;

  const [perm, setPerm] = useState<PermissionState>('undetermined');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void getPermissionState().then(setPerm);
  }, []);

  /** The test sends what tomorrow morning will actually look like, when it can. */
  function testContent() {
    const now = new Date();
    const snap = notificationSnapshot(ledger, fxRate, now);
    return snap.state && snap.state.health !== 'unset'
      ? morningMessage(snap.state, lang, { private: privateOn })
      : null;
  }

  async function enable() {
    setBusy(true);
    try {
      const next = await requestPermission(lang);
      setPerm(next);
      if (next === 'granted') {
        const now = new Date();
        await rescheduleAll(ledger, fxRate, lang, reminders, now, notificationSnapshot(ledger, fxRate, now));
        await sendTestNotification(ledger, fxRate, lang, now, testContent());
      }
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setBusy(true);
    try {
      await sendTestNotification(ledger, fxRate, lang, new Date(), testContent());
    } catch {
      Alert.alert(t('appName'), t('notifFailed'));
    } finally {
      setBusy(false);
    }
  }

  const dir = rtl ? ('row-reverse' as const) : ('row' as const);

  const row = (label: string, hint: string, value: boolean, onChange: (v: boolean) => void) => (
    <View style={{ paddingVertical: SPACE.md }}>
      <View style={{ flexDirection: dir, justifyContent: 'space-between', alignItems: 'center', gap: SPACE.md }}>
        <Body style={{ flexShrink: 1 }}>{label}</Body>
        <Switch
          value={value}
          onValueChange={onChange}
          disabled={perm !== 'granted'}
          trackColor={{ true: p.accent, false: p.faint }}
          accessibilityLabel={label}
        />
      </View>
      <Caption>{hint}</Caption>
    </View>
  );

  const choicePicker = (
    label: string,
    options: readonly number[],
    current: number,
    format: (n: number) => string,
    onPick: (n: number) => void,
  ) => (
    <View style={{ paddingVertical: SPACE.sm }}>
      <Caption>{label}</Caption>
      <View style={{ flexDirection: dir, flexWrap: 'wrap', gap: SPACE.sm, marginTop: SPACE.sm }}>
        {options.map((h) => (
          <Button
            key={h}
            label={format(h)}
            variant={h === current ? 'primary' : 'secondary'}
            onPress={() => onPick(h)}
          />
        ))}
      </View>
    </View>
  );

  const hourPicker = (label: string, hours: readonly number[], current: number, onPick: (h: number) => void) =>
    choicePicker(label, hours, current, (h) => `${pad(h)}:00`, onPick);

  /** A value with earlier / later buttons — fifteen minutes, or an hour. */
  const stepper = (label: string, value: string, onEarlier: () => void, onLater: () => void) => (
    <View
      style={{
        flexDirection: dir,
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: SPACE.sm,
        paddingVertical: SPACE.xs,
      }}
    >
      <Body style={{ flexShrink: 1 }}>{label}</Body>
      <View style={{ flexDirection: dir, alignItems: 'center', gap: SPACE.sm }}>
        <Button label={t('nfEarlier')} variant="secondary" onPress={onEarlier} />
        <Body style={{ minWidth: 56, textAlign: 'center' }}>{value}</Body>
        <Button label={t('nfLater')} variant="secondary" onPress={onLater} />
      </View>
    </View>
  );

  const mealTime = (label: string, key: MealTimeKey) => {
    const value = reminders[key] || MEAL_TIME_DEFAULTS[key];
    const set = (minutes: number) => setReminders({ [key]: shiftClock(value, minutes) } as Partial<Reminders>);
    return stepper(label, value, () => set(-15), () => set(15));
  };

  const hourStepper = (label: string, value: number, onChange: (h: number) => void, min: number, max: number) =>
    stepper(
      label,
      `${pad(value)}:00`,
      () => onChange(Math.max(min, value - 1)),
      () => onChange(Math.min(max, value + 1)),
    );

  return (
    <Card>
      <Title>{t('notifT')}</Title>

      {!canNotify() ? (
        // Expo Go on Android strips the notification module. Say so plainly
        // rather than showing a toggle that cannot work — the app itself is
        // fine, the container it is running in is the limitation.
        <Caption>{t('notifNeedsBuild')}</Caption>
      ) : perm === 'granted' ? (
        <Caption>{t('notifGrantedNative')}</Caption>
      ) : perm === 'denied' ? (
        <>
          <Caption>{t('notifDeniedNative')}</Caption>
          <View style={{ marginTop: SPACE.md }}>
            <Button label={t('openSettings')} variant="secondary" onPress={() => void Linking.openSettings()} />
          </View>
        </>
      ) : (
        <>
          <Caption>{t('notifIntroNative')}</Caption>
          <View style={{ marginTop: SPACE.md }}>
            <Button label={t('notifEnable')} onPress={() => void enable()} disabled={busy} />
          </View>
        </>
      )}

      {canNotify() && perm === 'granted' && (
        <View style={{ marginTop: SPACE.md }}>
          {/* First, because it governs the wording of everything below. */}
          {row(t('nfPrivate'), t('nfPrivateHint'), privateOn, (v) => setMasroof({ privateNotifications: v }))}

          {row(t('nfMorning'), t('nfMorningHint'), reminders.morning, (v) => setReminders({ morning: v }))}
          {reminders.morning &&
            hourPicker(t('notifTime'), HOURS, reminders.morningHour, (h) => setReminders({ morningHour: h }))}

          {row(t('nfAfterSpend'), t('nfAfterSpendHint'), reminders.afterSpend, (v) => setReminders({ afterSpend: v }))}

          {row(t('nfMeals'), t('nfMealsHint'), reminders.meals, (v) => setReminders({ meals: v }))}
          {reminders.meals && (
            <View style={{ paddingBottom: SPACE.sm }}>
              {mealTime(t('nfBreakfast'), 'breakfastAt')}
              {mealTime(t('nfLunch'), 'lunchAt')}
              {mealTime(t('nfDinner'), 'dinnerAt')}
              {mealTime(t('nfOuting'), 'outingAt')}
              {mealTime(t('nfIftar'), 'iftarAt')}
              {mealTime(t('nfSuhoor'), 'suhoorAt')}
              <Caption>{t('nfFastTimesHint')}</Caption>
            </View>
          )}

          {/* The one that matters most: every figure in the app is only as
              good as what was actually entered. */}
          {row(t('notifLog'), t('notifLogHint'), reminders.logSpending, (v) => setReminders({ logSpending: v }))}
          {reminders.logSpending && (
            <View style={{ paddingBottom: SPACE.sm }}>
              {choicePicker(t('notifEvery'), [1, 2, 3, 4], reminders.logEveryHours, (h) => `${h} ${t('notifHours')}`, (h) =>
                setReminders({ logEveryHours: h }),
              )}
              {hourStepper(t('nfLogFrom'), reminders.logFromHour, (h) => setReminders({ logFromHour: h }), 5, reminders.logToHour)}
              {hourStepper(t('nfLogTo'), reminders.logToHour, (h) => setReminders({ logToHour: h }), reminders.logFromHour, 23)}
            </View>
          )}

          {row(t('nfEvening'), t('nfEveningHint'), reminders.evening, (v) => setReminders({ evening: v }))}
          {reminders.evening &&
            hourPicker(t('notifTime'), EVENING_HOURS, reminders.eveningHour, (h) => setReminders({ eveningHour: h }))}

          {row(t('nfCash'), t('nfCashHint'), reminders.weeklyCash, (v) => setReminders({ weeklyCash: v }))}

          {row(t('nfCard'), t('nfCardHint'), reminders.cardWarnings, (v) => setReminders({ cardWarnings: v }))}
          {reminders.cardWarnings &&
            choicePicker(t('nfLeadDays'), LEAD_DAYS, reminders.autoDebitLeadDays, (d) => `${d} ${t('nfDaysUnit')}`, (d) =>
              setReminders({ autoDebitLeadDays: d }),
            )}

          {row(t('notifCommit'), t('nfCommitHint'), reminders.commitments, (v) => setReminders({ commitments: v }))}
          {row(t('nfPayday'), t('nfPaydayHint'), reminders.payday, (v) => setReminders({ payday: v }))}
          {row(t('nfDream'), t('nfDreamHint'), reminders.dream, (v) => setReminders({ dream: v }))}

          <View style={{ marginTop: SPACE.md }}>
            <Button label={t('notifTest')} variant="secondary" onPress={() => void test()} disabled={busy} />
          </View>
        </View>
      )}
    </Card>
  );
}
