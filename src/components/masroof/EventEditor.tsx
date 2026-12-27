import { useCallback, useMemo, useState } from 'react';
import { Alert } from 'react-native';
import { parseAmount, ymd, type PlanEvent } from '../../domain';
import { useLocalization } from '../../store/selectors';
import { useLedger } from '../../store/useLedger';
import { Chips, Sheet, TextField } from '../fields';
import { Caption } from '../ui';
import { DateField } from './DateField';
import { isYmd } from './format';

/**
 * Adding or editing a "case": a trip, a ticket, an emergency.
 *
 * The owner's words were that these must be easy to add and must not disturb
 * the arithmetic — so the form is the event and nothing else: what, when, how
 * much, which way, and whether it is a plan or already happened. A group name
 * ties several into one thing ("the Egypt trip": ticket + spending money),
 * which is what lets the app answer "when you are back, you will have X".
 *
 * The form state lives in a hook rather than in the sheet so the calendar can
 * host the same fields inside its own day sheet instead of stacking a second
 * modal on top of the first.
 */

export interface EventDraft {
  title: string;
  date: string;
  amount: string;
  direction: PlanEvent['direction'];
  status: PlanEvent['status'];
  group: string;
  note: string;
}

export function blankDraft(date?: string, group?: string | null): EventDraft {
  return {
    title: '',
    date: date && isYmd(date) ? date : ymd(new Date()),
    amount: '',
    direction: 'out',
    status: 'planned',
    group: group ?? '',
    note: '',
  };
}

export function draftOf(e: PlanEvent): EventDraft {
  return {
    title: e.title,
    date: isYmd(e.date) ? e.date : ymd(new Date()),
    amount: String(e.amount),
    direction: e.direction,
    status: e.status,
    group: e.group ?? '',
    note: e.note ?? '',
  };
}

/** The event a draft describes, or `null` while it is incomplete. */
export function eventOf(d: EventDraft): Omit<PlanEvent, 'id'> | null {
  const amount = parseAmount(d.amount);
  const title = d.title.trim();
  if (!title || amount == null || !(amount > 0) || !isYmd(d.date)) return null;
  return {
    title,
    date: d.date,
    amount,
    direction: d.direction,
    status: d.status,
    group: d.group.trim() || null,
    note: d.note.trim() || null,
  };
}

export function useEventDraft(initial?: EventDraft) {
  const [draft, setDraft] = useState<EventDraft>(() => initial ?? blankDraft());
  const patch = useCallback((p: Partial<EventDraft>) => setDraft((d) => ({ ...d, ...p })), []);
  const event = useMemo(() => eventOf(draft), [draft]);
  return { draft, setDraft, patch, event, valid: event != null };
}

/** The form itself, without a sheet around it. */
export function EventFields({
  draft,
  patch,
  groups,
}: {
  draft: EventDraft;
  patch: (p: Partial<EventDraft>) => void;
  /** Existing group names, offered as one-tap choices. */
  groups: string[];
}) {
  const { t } = useLocalization();
  const today = ymd(new Date());
  return (
    <>
      <TextField
        label={t('mzEvTitle')}
        value={draft.title}
        onChange={(title) => patch({ title })}
        placeholder={t('mzEvTitlePh')}
      />
      <TextField
        label={t('mzEvAmount')}
        hint={t('mzEvAmountHint')}
        value={draft.amount}
        onChange={(amount) => patch({ amount })}
        numeric
        big
      />
      <Chips
        label={t('mzEvDirection')}
        options={[
          { id: 'out', label: t('mzEvOut') },
          { id: 'in', label: t('mzEvIn') },
        ]}
        value={draft.direction}
        onChange={(direction) => patch({ direction })}
      />
      <DateField label={t('mzEvDate')} value={draft.date} onChange={(date) => patch({ date })} />
      <Chips
        label={t('mzEvStatus')}
        hint={draft.status === 'actual' ? t('mzEvActualHint') : t('mzEvPlannedHint')}
        options={[
          { id: 'planned', label: t('mzEvPlanned') },
          { id: 'actual', label: t('mzEvActual') },
        ]}
        value={draft.status}
        onChange={(status) => patch({ status })}
      />
      {draft.status === 'planned' && draft.date < today ? <Caption>{t('mzEvPastPlanned')}</Caption> : null}
      <TextField
        label={t('mzEvGroup')}
        hint={t('mzEvGroupHint')}
        value={draft.group}
        onChange={(group) => patch({ group })}
        placeholder={t('mzEvGroupPh')}
      />
      {groups.length > 0 ? (
        <Chips
          options={groups.map((g) => ({ id: g, label: g }))}
          value={groups.includes(draft.group.trim()) ? draft.group.trim() : null}
          onChange={(group) => patch({ group })}
        />
      ) : null}
      <TextField
        label={t('mzEvNote')}
        value={draft.note}
        onChange={(note) => patch({ note })}
        multiline
      />
    </>
  );
}

/** Every distinct group name in use, in first-seen order. */
export function groupNames(events: PlanEvent[] | undefined): string[] {
  const seen = new Set<string>();
  for (const e of events ?? []) {
    const g = e.group?.trim();
    if (g) seen.add(g);
  }
  return Array.from(seen);
}

/**
 * The add/edit sheet. `editing` is the event being changed, or `null` to add
 * one; `seed` pre-fills a new event (a date from the calendar, a group from
 * the list it was added under).
 */
export function EventSheet({
  visible,
  editing,
  seed,
  onClose,
}: {
  visible: boolean;
  editing: PlanEvent | null;
  seed?: { date?: string; group?: string | null };
  onClose: () => void;
}) {
  const { t } = useLocalization();
  const events = useLedger((s) => s.ledger.events);
  const addEvent = useLedger((s) => s.addEvent);
  const updateEvent = useLedger((s) => s.updateEvent);
  const removeEvent = useLedger((s) => s.removeEvent);

  // Re-seeded each time the sheet opens, keyed on what it opened for — so
  // closing an edit and opening "add" never shows the previous event's text.
  const key = visible ? (editing ? `e:${editing.id}` : `n:${seed?.date ?? ''}:${seed?.group ?? ''}`) : 'closed';
  return (
    <EventSheetBody
      key={key}
      visible={visible}
      editing={editing}
      seed={seed}
      groups={groupNames(events)}
      onClose={onClose}
      onSave={(e) => {
        if (editing) updateEvent(editing.id, e);
        else addEvent(e);
        onClose();
      }}
      onDelete={
        editing
          ? () =>
              Alert.alert(t('mzEvDeleteT'), t('mzEvDeleteB'), [
                { text: t('cancel'), style: 'cancel' },
                {
                  text: t('mzEvDelete'),
                  style: 'destructive',
                  onPress: () => {
                    removeEvent(editing.id);
                    onClose();
                  },
                },
              ])
          : undefined
      }
    />
  );
}

function EventSheetBody({
  visible,
  editing,
  seed,
  groups,
  onClose,
  onSave,
  onDelete,
}: {
  visible: boolean;
  editing: PlanEvent | null;
  seed?: { date?: string; group?: string | null };
  groups: string[];
  onClose: () => void;
  onSave: (e: Omit<PlanEvent, 'id'>) => void;
  onDelete?: () => void;
}) {
  const { t } = useLocalization();
  const { draft, patch, event, valid } = useEventDraft(
    editing ? draftOf(editing) : blankDraft(seed?.date, seed?.group),
  );
  return (
    <Sheet
      visible={visible}
      title={editing ? t('mzEvEditT') : t('mzEvAddT')}
      onClose={onClose}
      onSubmit={() => {
        if (event) onSave(event);
      }}
      submitLabel={editing ? t('mzSave') : t('mzEvAddBtn')}
      canSubmit={valid}
      destructive={onDelete ? { label: t('mzEvDelete'), onPress: onDelete } : undefined}
    >
      <EventFields draft={draft} patch={patch} groups={groups} />
    </Sheet>
  );
}
