import { useEffect, useState } from 'react';
import { Alert, Switch, View } from 'react-native';
import { getCalendarAccess, requestCalendarAccess, type CalendarAccess } from '../lib/deviceCalendar';
import {
  discardLockedCopy,
  recoverLockedCopy,
  useSecureStorageStatus,
  type SecureStorageStatus,
} from '../lib/secureStorage';
import type { StringKey } from '../i18n';
import { useLocalization, usePalette } from '../store/selectors';
import { useLedger } from '../store/useLedger';
import { SPACE } from '../theme/tokens';
import { authenticateOwner, getDeviceSecurity, isScreenPrivacyAvailable } from './AppLock';
import { Body, Button, Caption, Card, Title } from './ui';

const LOCK_CHOICES: { ms: number; key: StringKey }[] = [
  { ms: 0, key: 'plLockNow' },
  { ms: 60_000, key: 'plLock1m' },
  { ms: 300_000, key: 'plLock5m' },
];

function encryptionKey(s: SecureStorageStatus): StringKey {
  if (s.state === 'encrypted') return 'plEncOn';
  if (s.state === 'locked') return 'plEncLocked';
  if (s.state === 'idle') return 'plEncIdle';
  switch (s.plainReason) {
    case 'legacy-pending':
      return 'plEncPending';
    case 'no-vault':
      return 'plEncNoVault';
    case 'self-test-failed':
      return 'plEncSelfTest';
    default:
      return 'plEncUnusable';
  }
}

/**
 * Security & privacy settings (spec §11): app lock and its timeout, screen
 * privacy, the encryption-at-rest status, and read-only calendar access.
 * Mounted on the More tab.
 */
export function SecuritySettings() {
  const p = usePalette();
  const { t, rtl } = useLocalization();

  const lockOn = useLedger((s) => s.settings.biometricLock);
  const lockAfterMs = useLedger((s) => s.settings.lockAfterMs);
  const hide = useLedger((s) => s.settings.hideInSwitcher);
  const setBiometricLock = useLedger((s) => s.setBiometricLock);
  const setLockAfterMs = useLedger((s) => s.setLockAfterMs);
  const setHideInSwitcher = useLedger((s) => s.setHideInSwitcher);
  const storage = useSecureStorageStatus();

  const [busy, setBusy] = useState(false);
  const [noSecurity, setNoSecurity] = useState(false);
  const [calendar, setCalendar] = useState<CalendarAccess | null>(null);
  const privacyAvailable = isScreenPrivacyAvailable();

  useEffect(() => {
    let alive = true;
    void getDeviceSecurity().then((d) => alive && setNoSecurity(d === 'none'));
    void getCalendarAccess().then((a) => alive && setCalendar(a));
    return () => {
      alive = false;
    };
  }, []);

  async function toggleLock(next: boolean) {
    if (!next) {
      setBiometricLock(false);
      return;
    }
    setBusy(true);
    try {
      // Prove it works BEFORE turning it on, so nobody locks themselves out.
      const outcome = await authenticateOwner(t('plLockConfirm'), t('plCancel'));
      if (outcome === 'ok') {
        setNoSecurity(false);
        setBiometricLock(true);
      } else if (outcome === 'no-security') {
        setNoSecurity(true);
        Alert.alert(t('plNoSecurityT'), t('plNoSecurityB'));
      }
    } finally {
      setBusy(false);
    }
  }

  async function retryLockedCopy() {
    setBusy(true);
    try {
      if (await recoverLockedCopy()) {
        await useLedger.persist.rehydrate();
        Alert.alert(t('plEncT'), t('plLockedCopyRestored'));
      } else {
        Alert.alert(t('plEncT'), t('plRecoverStillLocked'));
      }
    } finally {
      setBusy(false);
    }
  }

  function deleteLockedCopy() {
    Alert.alert(t('plLockedCopyDeleteT'), t('plLockedCopyDeleteB'), [
      { text: t('plCancel'), style: 'cancel' },
      { text: t('plLockedCopyDelete'), style: 'destructive', onPress: () => void discardLockedCopy() },
    ]);
  }

  const row = (label: string, value: boolean, onChange: (v: boolean) => void, disabled = false) => (
    <View
      style={{
        flexDirection: rtl ? 'row-reverse' : 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: SPACE.md,
      }}
    >
      <Body style={{ flexShrink: 1 }}>{label}</Body>
      <Switch
        value={value}
        onValueChange={onChange}
        disabled={disabled}
        trackColor={{ true: p.accent, false: p.faint }}
        accessibilityLabel={label}
      />
    </View>
  );

  return (
    <Card>
      <Title>{t('plSecT')}</Title>

      {/* App lock */}
      <View style={{ paddingVertical: SPACE.md }}>
        {row(t('plLockToggle'), lockOn, (v) => void toggleLock(v), busy)}
        <Caption>{t('plLockToggleHint')}</Caption>
        {noSecurity && !lockOn && <Caption style={{ color: p.warn, marginTop: SPACE.xs }}>{t('plNoSecurityB')}</Caption>}
        {lockOn && (
          <View style={{ marginTop: SPACE.md }}>
            <Caption>{t('plLockAfter')}</Caption>
            <View style={{ flexDirection: rtl ? 'row-reverse' : 'row', gap: SPACE.sm, marginTop: SPACE.xs }}>
              {LOCK_CHOICES.map((c) => (
                <View key={c.ms} style={{ flex: 1 }}>
                  <Button
                    label={t(c.key)}
                    variant={lockAfterMs === c.ms ? 'primary' : 'secondary'}
                    onPress={() => setLockAfterMs(c.ms)}
                  />
                </View>
              ))}
            </View>
          </View>
        )}
      </View>

      {/* Screen privacy */}
      <View style={{ paddingVertical: SPACE.md }}>
        {row(t('plHideToggle'), hide !== false, setHideInSwitcher, !privacyAvailable)}
        <Caption>{privacyAvailable ? t('plHideHint') : t('plNeedsNewApk')}</Caption>
      </View>

      {/* Encryption at rest */}
      <View style={{ paddingVertical: SPACE.md }}>
        <Body>{t('plEncT')}</Body>
        <Caption style={{ color: storage.state === 'encrypted' ? p.positive : storage.state === 'idle' ? p.sub : p.warn }}>
          {t(encryptionKey(storage))}
        </Caption>
        {storage.writeFailed && <Caption style={{ color: p.negative }}>{t('plEncWriteFailed')}</Caption>}
        {storage.hasLockedCopy && storage.state !== 'locked' && (
          <View style={{ marginTop: SPACE.sm, gap: SPACE.sm }}>
            <Caption style={{ color: p.warn }}>{t('plLockedCopy')}</Caption>
            <Button label={t('plLockedCopyRetry')} variant="secondary" onPress={() => void retryLockedCopy()} disabled={busy} />
            <Button label={t('plLockedCopyDelete')} variant="secondary" onPress={deleteLockedCopy} disabled={busy} />
          </View>
        )}
      </View>

      {/* Calendar: read-only suggestions */}
      <View style={{ paddingVertical: SPACE.md }}>
        <Body>{t('plCalT')}</Body>
        <Caption>{t('plCalHint')}</Caption>
        {calendar === 'unavailable' && <Caption style={{ marginTop: SPACE.xs }}>{t('plNeedsNewApk')}</Caption>}
        {calendar === 'granted' && <Caption style={{ color: p.positive, marginTop: SPACE.xs }}>{t('plCalGranted')}</Caption>}
        {calendar === 'denied' && <Caption style={{ color: p.warn, marginTop: SPACE.xs }}>{t('plCalDenied')}</Caption>}
        {calendar === 'undetermined' && (
          <View style={{ marginTop: SPACE.sm }}>
            <Button
              label={t('plCalAllow')}
              variant="secondary"
              onPress={() => void requestCalendarAccess().then(setCalendar)}
            />
          </View>
        )}
      </View>
    </Card>
  );
}
