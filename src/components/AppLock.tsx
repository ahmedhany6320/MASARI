import * as LocalAuthentication from 'expo-local-authentication';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, AppState, Platform, ScrollView, StyleSheet, View } from 'react-native';
import {
  retrySecureStorage,
  startFreshSecureStorage,
  useSecureStorageStatus,
  type SecureStorageStatus,
} from '../lib/secureStorage';
import type { StringKey } from '../i18n';
import { useLocalization, usePalette } from '../store/selectors';
import { useLedger } from '../store/useLedger';
import { SPACE } from '../theme/tokens';
import { Body, Button, Caption, Title } from './ui';

// ---------------------------------------------------------------------------
// Screen privacy (FLAG_SECURE on Android; app-switcher blur on iOS).
// ---------------------------------------------------------------------------

type ScreenCaptureModule = typeof import('expo-screen-capture');
let screenCapture: ScreenCaptureModule | null | undefined;

function loadScreenCapture(): ScreenCaptureModule | null {
  if (screenCapture !== undefined) return screenCapture;
  if (Platform.OS === 'web') {
    screenCapture = null;
    return null;
  }
  try {
    // Loaded lazily: on an APK built without the native module, requiring it
    // throws — and this file must never stop the app from opening.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    screenCapture = require('expo-screen-capture') as ScreenCaptureModule;
  } catch {
    screenCapture = null;
  }
  return screenCapture;
}

/** False on web, or on an APK that predates expo-screen-capture. */
export function isScreenPrivacyAvailable(): boolean {
  return loadScreenCapture() != null;
}

const PRIVACY_TAG = 'masari-privacy';

async function applyScreenPrivacy(on: boolean): Promise<void> {
  const sc = loadScreenCapture();
  if (!sc) return;
  try {
    if (on) await sc.preventScreenCaptureAsync(PRIVACY_TAG);
    else await sc.allowScreenCaptureAsync(PRIVACY_TAG);
  } catch {
    // Not fatal: the setting simply has no effect on this device.
  }
  if (Platform.OS === 'ios') {
    try {
      if (on) await sc.enableAppSwitcherProtectionAsync(0.9);
      else await sc.disableAppSwitcherProtectionAsync();
    } catch {
      // Older module without app-switcher protection.
    }
  }
}

// ---------------------------------------------------------------------------
// Device security.
// ---------------------------------------------------------------------------

export type DeviceSecurity = 'biometric' | 'passcode' | 'none' | 'unknown';

/** What the phone can authenticate with. Never throws. */
export async function getDeviceSecurity(): Promise<DeviceSecurity> {
  try {
    const level = await LocalAuthentication.getEnrolledLevelAsync();
    if (level === LocalAuthentication.SecurityLevel.NONE) return 'none';
    if (level === LocalAuthentication.SecurityLevel.SECRET) return 'passcode';
    return 'biometric';
  } catch {
    try {
      const [hw, enrolled] = await Promise.all([
        LocalAuthentication.hasHardwareAsync(),
        LocalAuthentication.isEnrolledAsync(),
      ]);
      return hw && enrolled ? 'biometric' : 'unknown';
    } catch {
      return 'unknown';
    }
  }
}

export type AuthOutcome = 'ok' | 'failed' | 'no-security';

/** One biometric prompt, falling back to the phone's PIN / pattern / password. */
export async function authenticateOwner(prompt: string, cancel: string): Promise<AuthOutcome> {
  if ((await getDeviceSecurity()) === 'none') return 'no-security';
  try {
    const res = await LocalAuthentication.authenticateAsync({
      promptMessage: prompt,
      cancelLabel: cancel,
      // The device credential is the fallback, so a wet finger is an
      // inconvenience rather than a lockout.
      disableDeviceFallback: false,
    });
    if (res.success) return 'ok';
    if (res.error === 'not_enrolled' || res.error === 'passcode_not_set' || res.error === 'not_available') {
      return 'no-security';
    }
    return 'failed';
  } catch {
    return 'failed';
  }
}

// ---------------------------------------------------------------------------
// The gate.
// ---------------------------------------------------------------------------

/**
 * Wraps the whole app (mounted in app/_layout.tsx after hydration).
 *
 * In order:
 *   1. If the saved ledger exists but cannot be opened (encryption key
 *      missing, unreadable disk …), shows the recovery screen INSTEAD of the
 *      app — the app would otherwise be showing an empty ledger as if it were
 *      real. See src/lib/secureStorage.ts.
 *   2. Applies screen privacy (`hideInSwitcher`).
 *   3. With the app lock on: nothing of the app is mounted until the first
 *      unlock of this launch; afterwards, going to the background covers it at
 *      once, and coming back after `lockAfterMs` asks again.
 */
export function AppLock({ children }: { children: ReactNode }) {
  const storage = useSecureStorageStatus();
  const hide = useLedger((s) => s.settings.hideInSwitcher);

  useEffect(() => {
    void applyScreenPrivacy(hide !== false);
  }, [hide]);

  if (storage.state === 'locked') return <StorageRecovery status={storage} />;
  return <LockGate>{children}</LockGate>;
}

function LockGate({ children }: { children: ReactNode }) {
  const enabled = useLedger((s) => s.settings.biometricLock);
  const lockAfterMs = useLedger((s) => s.settings.lockAfterMs);
  const setBiometricLock = useLedger((s) => s.setBiometricLock);
  const { t } = useLocalization();
  const p = usePalette();

  // Read once: a lock switched on later in Settings does not lock the screen
  // the owner is looking at; a cold start with it on always does.
  const [locked, setLocked] = useState(enabled);
  const [mounted, setMounted] = useState(!enabled);
  const [covered, setCovered] = useState(false);
  const [failed, setFailed] = useState(false);
  const [noSecurity, setNoSecurity] = useState(false);

  const backgroundedAt = useRef<number | null>(null);
  const prompting = useRef(false);
  const lockAfter = useRef(lockAfterMs);
  lockAfter.current = lockAfterMs;

  // Turning the lock off releases everything immediately.
  useEffect(() => {
    if (!enabled) {
      setLocked(false);
      setCovered(false);
      setMounted(true);
      setNoSecurity(false);
      backgroundedAt.current = null;
    }
  }, [enabled]);

  const authenticate = useCallback(async () => {
    // Two prompts at once make the OS cancel both.
    if (prompting.current) return;
    prompting.current = true;
    setFailed(false);
    try {
      const outcome = await authenticateOwner(t('plUnlockPrompt'), t('plCancel'));
      if (outcome === 'ok') {
        setLocked(false);
        setMounted(true);
        setNoSecurity(false);
        backgroundedAt.current = null;
      } else if (outcome === 'no-security') {
        setNoSecurity(true);
      } else {
        setFailed(true);
      }
    } finally {
      prompting.current = false;
    }
  }, [t]);

  // Ask as soon as the lock engages while the app is in front.
  useEffect(() => {
    if (enabled && locked && AppState.currentState === 'active') void authenticate();
  }, [enabled, locked, authenticate]);

  useEffect(() => {
    if (!enabled) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        // The PIN screen of the fallback is a separate system activity, so
        // asking for it sends this app to the background. That must not
        // count as leaving — or "lock immediately" would loop forever.
        if (prompting.current) return;
        if (backgroundedAt.current == null) backgroundedAt.current = Date.now();
        // Cover at once, so the frame shown on return is never the ledger.
        setCovered(true);
        return;
      }
      if (state === 'active') {
        const since = backgroundedAt.current;
        backgroundedAt.current = null;
        if (since != null && Date.now() - since >= lockAfter.current) setLocked(true);
        setCovered(false);
      }
    });
    return () => sub.remove();
  }, [enabled]);

  const showCover = enabled && (locked || covered);

  return (
    <View style={{ flex: 1, backgroundColor: p.bg }}>
      {mounted && (
        <View
          style={{ flex: 1, opacity: showCover ? 0 : 1 }}
          pointerEvents={showCover ? 'none' : 'auto'}
          accessibilityElementsHidden={showCover}
          importantForAccessibility={showCover ? 'no-hide-descendants' : 'auto'}
        >
          {children}
        </View>
      )}
      {showCover && (
        <View style={[StyleSheet.absoluteFill, styles.cover, { backgroundColor: p.bg }]}>
          <Title>{noSecurity ? t('plNoSecurityT') : t('plLockTitle')}</Title>
          {locked && (
            <>
              <Caption style={{ marginTop: SPACE.sm, textAlign: 'center' }}>
                {noSecurity ? t('plNoSecurityB') : t('plLockHint')}
              </Caption>
              {failed && !noSecurity && (
                <Body style={{ color: p.negative, marginTop: SPACE.md, textAlign: 'center' }}>{t('plUnlockFailed')}</Body>
              )}
              <View style={{ marginTop: SPACE.xl, alignSelf: 'stretch', gap: SPACE.sm }}>
                {noSecurity ? (
                  <Button
                    label={t('plContinueNoLock')}
                    onPress={() => {
                      // Honest about it: the phone cannot authenticate anyone,
                      // so the lock is turned off rather than pretending.
                      setBiometricLock(false);
                    }}
                  />
                ) : (
                  <Button label={t('plUnlock')} onPress={() => void authenticate()} />
                )}
              </View>
            </>
          )}
        </View>
      )}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Recovery screen for saved data that cannot be opened.
// ---------------------------------------------------------------------------

function reasonKey(reason: SecureStorageStatus['lockReason']): StringKey {
  switch (reason) {
    case 'key-missing':
      return 'plRecoverKeyMissing';
    case 'vault-error':
      return 'plRecoverVaultError';
    case 'cannot-decrypt':
      return 'plRecoverCannotDecrypt';
    case 'unsupported-version':
      return 'plRecoverUnsupported';
    case 'read-failed':
      return 'plRecoverReadFailed';
    default:
      return 'plRecoverMalformed';
  }
}

function StorageRecovery({ status }: { status: SecureStorageStatus }) {
  const { t } = useLocalization();
  const p = usePalette();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  async function retry() {
    setBusy(true);
    setNote(null);
    try {
      if (await retrySecureStorage()) {
        await useLedger.persist.rehydrate();
      } else {
        setNote(t('plRecoverStillLocked'));
      }
    } finally {
      setBusy(false);
    }
  }

  function startFresh() {
    Alert.alert(t('plRecoverFreshConfirmT'), t('plRecoverFreshConfirmB'), [
      { text: t('plCancel'), style: 'cancel' },
      {
        text: t('plRecoverFreshGo'),
        style: 'destructive',
        onPress: () => {
          void (async () => {
            setBusy(true);
            try {
              if (!(await startFreshSecureStorage())) setNote(t('plRecoverFreshFailed'));
            } finally {
              setBusy(false);
            }
          })();
        },
      },
    ]);
  }

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: p.bg }}
      contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: SPACE.xl }}
    >
      <Title>{t('plRecoverT')}</Title>
      <Body style={{ marginTop: SPACE.md }}>{t(reasonKey(status.lockReason))}</Body>
      <Body style={{ marginTop: SPACE.md, color: p.positive }}>{t('plRecoverSafe')}</Body>
      <Caption style={{ marginTop: SPACE.md }}>{t('plRecoverTip')}</Caption>
      {note && <Body style={{ marginTop: SPACE.md, color: p.negative }}>{note}</Body>}
      <View style={{ marginTop: SPACE.xl, gap: SPACE.sm }}>
        <Button label={t('plRecoverRetry')} onPress={() => void retry()} disabled={busy} />
        <Button label={t('plRecoverFresh')} variant="secondary" onPress={startFresh} disabled={busy} />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  cover: { alignItems: 'center', justifyContent: 'center', padding: SPACE.xl },
});
