import type { DayKind, MasroofSettings } from './types';

/**
 * Starting settings for the allowance engine.
 *
 * These are STRUCTURE, not money: weights, ratios and a weekly rhythm are
 * reasonable to propose, and every one is editable. No amount is defaulted —
 * `baseDaily` stays null until the user sets it or the app learns it, because
 * a figure nobody chose is exactly what the product contract forbids.
 *
 * The week pattern is deliberately neutral (work days, a weekend). The owner's
 * own rhythm — fasting Mondays and Thursdays — is chosen in setup, not assumed
 * for everyone who installs the app.
 */
export function defaultMasroofSettings(): MasroofSettings {
  const weekPattern: DayKind[] = ['outing', 'work', 'work', 'work', 'work', 'home', 'outing'];
  return {
    baseDaily: null,
    floorRatio: 0.6,
    weekPattern,
    dayOverrides: {},
    weights: { work: 1, fast: 0.45, home: 0.8, outing: 1.8, travel: 1 },
    mealRatios: {
      work: [
        { slot: 'breakfast', ratio: 0.25 },
        { slot: 'lunch', ratio: 0.45 },
        { slot: 'dinner', ratio: 0.3, optional: true },
      ],
      fast: [
        { slot: 'iftar', ratio: 0.65 },
        { slot: 'suhoor', ratio: 0.35 },
      ],
      home: [{ slot: 'groceries', ratio: 1 }],
      outing: [
        { slot: 'outing', ratio: 0.6 },
        { slot: 'meals', ratio: 0.4 },
      ],
      travel: [{ slot: 'meals', ratio: 1 }],
    },
    overspendPolicy: 'month',
    overspendChoices: {},
    payday: 1,
    cardCap: { startCap: null, startCycle: null, stepDown: 0.15, floor: 0, pinned: null },
    cashDay: 1,
    privateNotifications: false,
  };
}

/** Fills anything a saved settings object lacks, so old saves keep loading. */
export function withMasroofDefaults(saved: Partial<MasroofSettings> | null | undefined): MasroofSettings {
  const d = defaultMasroofSettings();
  if (!saved) return d;
  return {
    ...d,
    ...saved,
    weights: { ...d.weights, ...(saved.weights ?? {}) },
    mealRatios: { ...d.mealRatios, ...(saved.mealRatios ?? {}) },
    cardCap: { ...d.cardCap, ...(saved.cardCap ?? {}) },
    dayOverrides: { ...(saved.dayOverrides ?? {}) },
    overspendChoices: { ...(saved.overspendChoices ?? {}) },
    weekPattern:
      Array.isArray(saved.weekPattern) && saved.weekPattern.length === 7
        ? saved.weekPattern
        : d.weekPattern,
  };
}
