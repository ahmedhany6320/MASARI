import { useState } from 'react';
import { View } from 'react-native';
import {
  analyzeCardStatement,
  base64Decode,
  parseAmount,
  readStatementFile,
  type StatementAnalysis,
  type StatementTx,
} from '../domain';
import { formatShortDate } from '../i18n';
import { useLocalization, usePalette } from '../store/selectors';
import { useLedger } from '../store/useLedger';
import { SPACE } from '../theme/tokens';
import { DayPicker, TextField } from './fields';
import { Body, Button, Caption, Card, Row, Title } from './ui';

/** A 'YYYY-MM-DD' day as a local date (never parsed as a string). */
function dayDate(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

type PickerModule = typeof import('expo-document-picker');
type FsModule = typeof import('expo-file-system/legacy');

/**
 * Loaded lazily: an APK built before these modules existed throws on require,
 * and an over-the-air update must not take the card screen down with it.
 */
function loadModules(): { picker: PickerModule; fs: FsModule } | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const picker = require('expo-document-picker') as PickerModule;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('expo-file-system/legacy') as FsModule;
    if (typeof picker.getDocumentAsync !== 'function' || typeof fs.readAsStringAsync !== 'function') return null;
    return { picker, fs };
  } catch {
    return null;
  }
}

/**
 * "Import bank statement" on the card screen: pick the file the bank app
 * exported, see what it says, and set the card from it in one tap.
 *
 * Nothing is applied without that tap, and the figures shown are exactly the
 * figures written.
 */
export function StatementImport() {
  const p = usePalette();
  const { t, money, num, lang } = useLocalization();
  const applyCardStatement = useLedger((s) => s.applyCardStatement);
  const cardSetup = useLedger((s) => s.ledger.cardSetup);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [txs, setTxs] = useState<StatementTx[] | null>(null);
  const [result, setResult] = useState<StatementAnalysis | null>(null);
  const [closeDay, setCloseDay] = useState<number | null>(null);
  const [instBal, setInstBal] = useState('');
  const [instMo, setInstMo] = useState('');
  const [applied, setApplied] = useState(false);

  async function pick() {
    setError(null);
    setApplied(false);
    const mods = loadModules();
    if (!mods) {
      setError(t('stNeedsUpdate'));
      return;
    }
    let uri: string | null = null;
    try {
      const res = await mods.picker.getDocumentAsync({
        type: ['application/vnd.ms-excel', 'text/csv', 'text/comma-separated-values', 'application/octet-stream', '*/*'],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (res.canceled || !res.assets?.[0]) return;
      uri = res.assets[0].uri;
      setBusy(true);
      const b64 = await mods.fs.readAsStringAsync(uri, { encoding: mods.fs.EncodingType.Base64 });
      const bytes = base64Decode(b64);
      if (!bytes) throw new Error('unreadable');
      const parsed = readStatementFile(bytes);
      if (parsed.txs.length === 0) {
        setError(t('stEmpty'));
        return;
      }
      const analysis = analyzeCardStatement(parsed.txs, new Date());
      setTxs(parsed.txs);
      setResult(analysis);
      setCloseDay(analysis.closeDay);
      setInstBal(cardSetup?.instBal ? String(cardSetup.instBal) : '');
      setInstMo(cardSetup?.instMo ? String(cardSetup.instMo) : '');
    } catch {
      setError(t('stUnreadable'));
    } finally {
      setBusy(false);
      // The copy made for reading holds every transaction: it does not stay.
      if (uri) mods.fs.deleteAsync(uri, { idempotent: true }).catch(() => {});
    }
  }

  function chooseCloseDay(d: number) {
    setCloseDay(d);
    if (txs) setResult(analyzeCardStatement(txs, new Date(), d));
  }

  function apply() {
    if (!result || closeDay == null || result.statement == null || result.unbilled == null) return;
    applyCardStatement({
      closeDay,
      dueDay: result.dueDay,
      statement: result.statement,
      unbilled: result.unbilled,
      instBal: parseAmount(instBal) ?? 0,
      instMo: parseAmount(instMo) ?? 0,
    });
    setApplied(true);
    setTxs(null);
    setResult(null);
  }

  const ready = result != null && closeDay != null && result.statement != null && result.unbilled != null;

  return (
    <Card>
      <Title>{t('stImportT')}</Title>
      <Caption>{t('stImportS')}</Caption>
      <View style={{ marginTop: SPACE.md }}>
        <Button label={busy ? t('stReading') : t('stPick')} onPress={() => void pick()} disabled={busy} />
      </View>
      {error ? <Body style={{ marginTop: SPACE.sm, color: p.negative }}>{error}</Body> : null}
      {applied ? <Body style={{ marginTop: SPACE.sm, color: p.positive }}>{t('stApplied')}</Body> : null}

      {result ? (
        <View style={{ marginTop: SPACE.lg }}>
          <Body style={{ fontWeight: '700', marginBottom: SPACE.sm }}>{t('stResultT')}</Body>
          <Row
            label={t('stPeriod')}
            value={`${formatShortDate(dayDate(result.from), lang)} – ${formatShortDate(dayDate(result.to), lang)}`}
          />
          <Row label={t('stCount')} value={num(result.count)} />
          {result.lastPayment ? (
            <Row
              label={t('stLastPayment')}
              value={`${money(result.lastPayment.amount)} · ${formatShortDate(dayDate(result.lastPayment.date), lang)}`}
            />
          ) : null}
          {result.dueDay != null ? <Row label={t('stDueDay')} value={num(result.dueDay)} /> : null}

          {result.closeDay == null && closeDay == null ? (
            <View style={{ marginTop: SPACE.md }}>
              <Caption>{t('stCloseUnknown')}</Caption>
              <DayPicker label={t('stCloseDay')} value={closeDay} onChange={chooseCloseDay} />
            </View>
          ) : (
            <Row label={t('stCloseDay')} value={num(closeDay ?? 0)} />
          )}

          {result.statement != null ? (
            <Row label={t('stStatement')} value={money(result.statement)} valueColor={p.negative} />
          ) : null}
          {result.unbilled != null ? <Row label={t('stUnbilled')} value={money(result.unbilled)} /> : null}
          {result.statementPartial ? (
            <Caption style={{ marginTop: SPACE.sm, color: p.warn }}>{t('stPartial')}</Caption>
          ) : null}

          <Caption style={{ marginTop: SPACE.md }}>{t('stInstNote')}</Caption>
          <TextField label={t('instBal')} value={instBal} onChange={setInstBal} numeric />
          <TextField label={t('instMo')} value={instMo} onChange={setInstMo} numeric />

          <View style={{ marginTop: SPACE.md }}>
            <Button label={t('stApply')} onPress={apply} disabled={!ready} />
          </View>
        </View>
      ) : null}
    </Card>
  );
}
