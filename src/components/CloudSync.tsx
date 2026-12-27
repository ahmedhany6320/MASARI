import { useState } from 'react';
import { Alert, Switch, TextInput, View } from 'react-native';
import { isFxStale } from '../domain/fx';
import { applyCachedLiveRate, refreshLiveRateNow } from '../hooks/useLiveFx';
import { signIn, signOut, signUp, useAuth } from '../lib/auth';
import { markLinked, useCloudBackupStatus } from '../lib/cloudBackup';
import { useFxStatus } from '../lib/fxRate';
import { useSecureStorageStatus } from '../lib/secureStorage';
import { isSupabaseConfigured } from '../lib/supabase';
import { pullLedger, pushLedger } from '../lib/sync';
import { useLocalization, usePalette } from '../store/selectors';
import { useLedger } from '../store/useLedger';
import { FONT, SPACE } from '../theme/tokens';
import { Body, Button, Caption, Card, Row, Title } from './ui';

/**
 * Cloud sync and account.
 *
 * Sync is strictly additive here: with no backend configured, or nobody signed
 * in, the app carries on working entirely offline. That is why this renders a
 * plain explanation rather than an error when Supabase is absent.
 */
export function CloudSync() {
  return (
    <>
      <CloudAccount />
      <LiveFxCard />
    </>
  );
}

function formatWhen(ms: number, lang: 'ar' | 'en'): string {
  return new Date(ms).toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDay(ms: number, lang: 'ar' | 'en'): string {
  return new Date(ms).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/** Status of the automatic backup, shown under the account. */
function AutoBackupStatus() {
  const p = usePalette();
  const { t, lang } = useLocalization();
  const status = useCloudBackupStatus();
  const locked = useSecureStorageStatus((s) => s.state === 'locked');

  let line: { text: string; color?: string } | null = null;
  if (locked) line = { text: t('plAutoLocked'), color: p.warn };
  else if (status.state === 'needs-choice') line = { text: t('plAutoNeedsChoice'), color: p.warn };
  else if (status.state === 'pushing') line = { text: t('plAutoPushing') };
  else if (status.state === 'waiting') line = { text: t('plAutoWaiting') };
  else if (status.state === 'error') {
    const detail = status.lastError === 'check-failed' ? t('plAutoCheckFailed') : (status.lastError ?? '');
    line = { text: `${t('plAutoError')}: ${detail}`, color: p.negative };
  }

  return (
    <View style={{ marginTop: SPACE.md }}>
      <Body>{t('plAutoT')}</Body>
      <Caption>{t('plAutoOn')}</Caption>
      <Row
        label={t('plAutoLast')}
        value={status.lastOkAt ? formatWhen(status.lastOkAt, lang) : t('plAutoNever')}
        valueColor={status.lastOkAt ? p.positive : p.sub}
      />
      {line && <Caption style={{ color: line.color ?? p.sub, marginTop: SPACE.xs }}>{line.text}</Caption>}
    </View>
  );
}

/** The live AED→EGP rate (spec §10): source date, staleness, automatic on/off. */
function LiveFxCard() {
  const p = usePalette();
  const { t, lang, num, rtl } = useLocalization();
  const fxRate = useLedger((s) => s.settings.fxRate);
  const fxAuto = useLedger((s) => s.settings.fxAuto);
  const fxUpdatedAt = useLedger((s) => s.settings.fxUpdatedAt);
  const setFxAuto = useLedger((s) => s.setFxAuto);
  const fx = useFxStatus();
  const [tapped, setTapped] = useState(false);

  const live = fxAuto && fxUpdatedAt != null;
  const stale = live && isFxStale(fxUpdatedAt, Date.now());

  return (
    <Card>
      <Title>{t('plFxT')}</Title>
      <View
        style={{
          flexDirection: rtl ? 'row-reverse' : 'row',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: SPACE.md,
          marginTop: SPACE.sm,
        }}
      >
        <Body style={{ flexShrink: 1 }}>{t('plFxAuto')}</Body>
        <Switch
          value={fxAuto}
          onValueChange={(v) => {
            setFxAuto(v);
            if (v) void applyCachedLiveRate();
          }}
          trackColor={{ true: p.accent, false: p.faint }}
          accessibilityLabel={t('plFxAuto')}
        />
      </View>
      <Caption>{t('plFxAutoHint')}</Caption>
      <Row label={t('plFxRate')} value={num(fxRate)} valueColor={stale ? p.warn : p.ink} />
      {live ? (
        <Row
          label={t('plFxAsOf')}
          value={`${formatDay(fxUpdatedAt as number, lang)}${stale ? ` · ${t('plFxStale')}` : ''}`}
          valueColor={stale ? p.warn : p.sub}
        />
      ) : (
        <Caption style={{ marginTop: SPACE.xs }}>{fxAuto ? t('plFxNever') : t('plFxManual')}</Caption>
      )}
      {stale && <Caption style={{ color: p.warn, marginTop: SPACE.xs }}>{t('plFxStaleNote')}</Caption>}
      {fxAuto && fx.checking && <Caption style={{ marginTop: SPACE.xs }}>{t('plFxChecking')}</Caption>}
      {fxAuto && !fx.checking && tapped && fx.lastFailure && (
        <Caption style={{ color: p.warn, marginTop: SPACE.xs }}>
          {fx.lastFailure === 'no-quote' ? t('plFxFailed') : t('plFxRejected')}
        </Caption>
      )}
      {fxAuto && (
        <View style={{ marginTop: SPACE.md }}>
          <Button
            label={t('plFxUpdateNow')}
            variant="secondary"
            disabled={fx.checking}
            onPress={() => {
              setTapped(true);
              void refreshLiveRateNow();
            }}
          />
        </View>
      )}
      <Caption style={{ marginTop: SPACE.sm }}>{t('plFxPrivacy')}</Caption>
    </Card>
  );
}

function CloudAccount() {
  const p = usePalette();
  const { t, rtl } = useLocalization();
  const { user, loading } = useAuth();

  const ledger = useLedger((s) => s.ledger);
  const settings = useLedger((s) => s.settings);
  const replaceAll = useLedger((s) => s.replaceAll);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [lastSync, setLastSync] = useState<string | null>(null);

  if (!isSupabaseConfigured) {
    return (
      <Card>
        <Title>{t('cloudT')}</Title>
        <Caption>{t('cloudOffline')}</Caption>
      </Card>
    );
  }

  async function doSignIn(mode: 'in' | 'up') {
    setBusy(true);
    try {
      const res = mode === 'in' ? await signIn(email, password) : await signUp(email, password);
      if (!res.ok) {
        Alert.alert(t('cloudT'), res.error ?? t('syncFailed'));
        return;
      }
      if (res.needsConfirmation) Alert.alert(t('cloudT'), t('confirmEmail'));
      setPassword('');
    } finally {
      setBusy(false);
    }
  }

  async function doPush() {
    setBusy(true);
    try {
      const res = await pushLedger(ledger, {
        lang: settings.lang,
        theme: settings.theme,
        fxRate: settings.fxRate,
        onboarded: settings.onboarded,
      });
      if (!res.ok) {
        Alert.alert(t('cloudT'), res.error ?? t('syncFailed'));
        return;
      }
      setLastSync(new Date().toLocaleString(settings.lang === 'ar' ? 'ar-EG' : 'en-GB'));
      // An upload by hand is the owner's choice of which copy wins, so it
      // also lets automatic backup start for this account.
      if (user) void markLinked(user.id, true);
      if (res.skipped) Alert.alert(t('cloudT'), `${t('syncSkipped')} ${res.skipped}`);
    } finally {
      setBusy(false);
    }
  }

  async function doPull() {
    setBusy(true);
    try {
      const { result, error } = await pullLedger(ledger);
      if (error) {
        Alert.alert(t('cloudT'), error);
        return;
      }
      if (!result) {
        Alert.alert(t('cloudT'), t('cloudEmpty'));
        return;
      }
      // Overwriting the device is the one destructive operation here, so it is
      // always confirmed — never silent.
      Alert.alert(t('pullConfirmT'), t('pullConfirmS'), [
        { text: t('cancel'), style: 'cancel' },
        {
          text: t('cloudPull'),
          style: 'destructive',
          onPress: () => {
            replaceAll(result.ledger, result.settings);
            // Phone and cloud now hold the same ledger: safe to back up automatically.
            if (user) void markLinked(user.id);
            setLastSync(new Date().toLocaleString(settings.lang === 'ar' ? 'ar-EG' : 'en-GB'));
            // The cloud copy predates the ledger document, so parts of what
            // just landed came from this phone rather than from the account.
            // Say so — a sync that quietly half-worked is worse than one that
            // explains itself.
            if (!result.complete) Alert.alert(t('cloudT'), t('pullPartial'));
          },
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  const input = (
    value: string,
    onChange: (s: string) => void,
    placeholder: string,
    secure = false,
  ) => (
    <TextInput
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor={p.sub}
      autoCapitalize="none"
      autoCorrect={false}
      keyboardType={secure ? 'default' : 'email-address'}
      secureTextEntry={secure}
      style={{
        fontSize: FONT.body,
        color: p.ink,
        borderBottomWidth: 1,
        borderColor: p.faint,
        paddingVertical: SPACE.sm,
        marginTop: SPACE.sm,
        textAlign: rtl ? 'right' : 'left',
      }}
      accessibilityLabel={placeholder}
    />
  );

  return (
    <Card>
      <Title>{t('cloudT')}</Title>

      {loading ? (
        <Caption>{t('loading')}</Caption>
      ) : user ? (
        <>
          <Caption>{t('signedInAs')}</Caption>
          <Body>{user.email}</Body>
          {lastSync && <Row label={t('lastSync')} value={lastSync} />}
          <AutoBackupStatus />
          <View style={{ marginTop: SPACE.md, gap: SPACE.sm }}>
            <Button label={t('cloudPush')} onPress={() => void doPush()} disabled={busy} />
            <Button label={t('cloudPull')} variant="secondary" onPress={() => void doPull()} disabled={busy} />
            <Button label={t('signOut')} variant="secondary" onPress={() => void signOut()} disabled={busy} />
          </View>
        </>
      ) : (
        <>
          <Caption>{t('cloudIntroNative')}</Caption>
          <Caption style={{ marginTop: SPACE.xs }}>{t('plAutoSignIn')}</Caption>
          {input(email, setEmail, t('emailPh'))}
          {input(password, setPassword, t('passwordPh'), true)}
          <View style={{ marginTop: SPACE.md, gap: SPACE.sm }}>
            <Button label={t('signIn')} onPress={() => void doSignIn('in')} disabled={busy || !email || !password} />
            <Button
              label={t('signUp')}
              variant="secondary"
              onPress={() => void doSignIn('up')}
              disabled={busy || !email || !password}
            />
          </View>
        </>
      )}
    </Card>
  );
}
