import {
  addDays,
  type DayKind,
  type Lang,
  type MasroofSettings,
  type MasroofState,
  type Suggestion,
} from '../../domain';
import type { StringKey } from '../../i18n';
import { SLOT_LABEL, daysWord, fill } from './format';

/**
 * Turning the engine's state into sentences.
 *
 * The engine emits numbers and machine-readable hints; this is where they
 * become the app's voice. Two registers, and the choice between them is made
 * here and nowhere else: `calm` when he is inside the figure (warm, short,
 * brotherly) and `firm` when he is over it or the month does not fit (direct,
 * the number first, no cushioning). A screen only has to colour the line.
 */

export type Tone = 'calm' | 'firm';

export interface Line {
  text: string;
  tone: Tone;
}

export interface Words {
  t: (key: StringKey) => string;
  money: (n: number) => string;
  lang: Lang;
}

/** Below this an amount is rounding, not something to explain. */
const NOTICEABLE = 0.5;

const WHY_KIND: Record<DayKind, StringKey> = {
  work: 'mzWhyWork',
  fast: 'mzWhyFast',
  home: 'mzWhyHome',
  outing: 'mzWhyOuting',
  travel: 'mzWhyTravel',
};

/**
 * The one line under the figure: why today's allowance is what it is.
 *
 * Ordered by how much the reader needs to know it. A month that does not fit
 * outranks everything; a figure pinned at the floor outranks a figure merely
 * reduced; and only when nothing is bending the number does the line fall
 * back to describing the day itself.
 */
export function whyLine(state: MasroofState, w: Words): Line {
  const d = state.today;
  if (state.health === 'short') {
    return { tone: 'firm', text: fill(w.t('mzWhyShort'), { x: w.money(state.shortBy) }) };
  }
  if (d.absorbed > NOTICEABLE) {
    return { tone: 'firm', text: fill(w.t('mzWhyFloor'), { x: w.money(d.absorbed) }) };
  }
  if (d.recovering > NOTICEABLE) {
    // `recovering` is planned − allowance, whatever took it: an earlier
    // overspend being paid back, or a cycle squeezed to fit. They are
    // different stories and get different sentences.
    const repaying = state.deficit - d.over > NOTICEABLE;
    const key: StringKey = !repaying && state.health === 'tight' ? 'mzWhyTight' : 'mzWhyRecovering';
    return { tone: 'calm', text: fill(w.t(key), { x: w.money(d.recovering) }) };
  }
  if (state.health === 'tight') return { tone: 'calm', text: w.t('mzWhyTightPlain') };
  return { tone: 'calm', text: w.t(WHY_KIND[d.kind]) };
}

/**
 * What happens to today's overspend, said plainly: where it is being spread
 * and what tomorrow looks like because of it. `null` when there is nothing to
 * say yet (not over, or the choice is still his to make).
 */
export function overSpreadLine(state: MasroofState, settings: MasroofSettings, w: Words): string | null {
  const d = state.today;
  if (!(d.over > 0)) return null;
  if (state.pending != null && state.pending.date === d.date) return null;

  const tomorrow = state.days.find((x) => x.date === addDays(d.date, 1));
  const choice = settings.overspendPolicy === 'ask' ? settings.overspendChoices[d.date] : settings.overspendPolicy;

  if (choice === 'goal') {
    return tomorrow
      ? fill(w.t('mzOverSpreadGoal'), { t: w.money(tomorrow.allowance) })
      : w.t('mzOverSpreadGoalLast');
  }
  if (!tomorrow) return w.t('mzOverLastDay');
  const vars = { t: w.money(tomorrow.allowance), p: w.money(tomorrow.planned) };
  // At the floor the days cannot give any more back: the spread is real on
  // paper, but the goal is what pays. Saying "spread over the month" there
  // would be a comfort the arithmetic does not support.
  if (tomorrow.absorbed > NOTICEABLE) return fill(w.t('mzOverSpreadFloor'), vars);
  return fill(w.t(choice === 'week' ? 'mzOverSpreadWeek' : 'mzOverSpreadMonth'), vars);
}

/** One engine suggestion as a sentence, or `null` when it has nothing to add. */
export function suggestionLine(s: Suggestion, w: Words): Line | null {
  const amount = s.amount != null && s.amount > NOTICEABLE ? w.money(s.amount) : null;
  const slot = s.slot ? w.t(SLOT_LABEL[s.slot]) : '';
  switch (s.kind) {
    case 'skip-optional-meal':
      return amount ? { tone: 'calm', text: fill(w.t('mzSugSkip'), { slot, x: amount }) } : null;
    case 'slot-overspent':
      return amount
        ? { tone: 'firm', text: fill(w.t('mzSugSlotOver'), { slot, x: amount }) }
        : { tone: 'firm', text: fill(w.t('mzSugSlotOverPlain'), { slot }) };
    case 'ahead':
      if (s.days != null && s.days >= 1) {
        return { tone: 'calm', text: fill(w.t('mzSugAheadDays'), { days: daysWord(s.days, w.lang) }) };
      }
      return amount ? { tone: 'calm', text: fill(w.t('mzSugAhead'), { x: amount }) } : null;
    case 'behind':
      if (s.days != null && s.days >= 1) {
        return { tone: 'firm', text: fill(w.t('mzSugBehindDays'), { days: daysWord(s.days, w.lang) }) };
      }
      return amount ? { tone: 'firm', text: fill(w.t('mzSugBehind'), { x: amount }) } : null;
    case 'on-track':
      return { tone: 'calm', text: w.t('mzSugOnTrack') };
    case 'tight-cycle':
      return amount
        ? { tone: 'firm', text: fill(w.t('mzSugShort'), { x: amount }) }
        : { tone: 'calm', text: w.t('mzWhyTightPlain') };
    case 'set-base':
      return { tone: 'calm', text: w.t('mzSugSetBase') };
    default:
      return null;
  }
}

/**
 * The single extra hint worth showing under the "why" line.
 *
 * The engine may emit several; Home has room for one. A hint that repeats
 * what the "why" line already said (the month is tight, a deficit is being
 * recovered) is dropped in favour of one that suggests something to DO.
 */
export function topSuggestion(state: MasroofState, w: Words): Line | null {
  const order: Suggestion['kind'][] = ['slot-overspent', 'skip-optional-meal', 'ahead', 'on-track'];
  for (const kind of order) {
    const s = state.suggestions.find((x) => x.kind === kind);
    if (!s) continue;
    // "Skip dinner" after dinner has plainly been bought is noise.
    if (kind === 'skip-optional-meal' && state.today.over > 0) continue;
    if (kind === 'on-track' && state.today.over > 0) continue;
    const line = suggestionLine(s, w);
    if (line) return line;
  }
  return null;
}

/** "Good morning" by the clock — the only greeting that needs no name. */
export function greetingKey(now: Date): StringKey {
  const h = now.getHours();
  if (h < 5) return 'mzGreetNight';
  if (h < 12) return 'mzGreetMorning';
  if (h < 17) return 'mzGreetNoon';
  return 'mzGreetEvening';
}
