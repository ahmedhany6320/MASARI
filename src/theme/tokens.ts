import type { DayKind } from '../domain/masroof/types';
import type { Theme } from '../domain/types';

/**
 * Design tokens carried over from the prototype's CSS custom properties, so
 * the app keeps the look the user already designed rather than restarting
 * from a framework default.
 *
 * Semantic names only — components never hardcode a hex value, which is what
 * makes the dark theme a one-line swap instead of an audit.
 */
export interface Palette {
  /** Page background. */
  bg: string;
  /** Card and sheet background. */
  surface: string;
  /** Slightly recessed surface, for nested rows. */
  surfaceMuted: string;
  /** Primary text. */
  ink: string;
  /** Secondary text. */
  sub: string;
  /** Hairlines and dividers. */
  faint: string;
  /** Brand accent. */
  accent: string;
  /** Accent for emphasis on the current background. */
  accentDeep: string;
  /** Tinted accent background. */
  accentWash: string;
  /** Money coming in / on track. */
  positive: string;
  /** Money going out / over budget. */
  negative: string;
  /** Approaching a limit. */
  warn: string;
  /** Text drawn on top of the accent. */
  onAccent: string;

  /** Tinted backgrounds behind the three status colours. */
  positiveWash: string;
  warnWash: string;
  negativeWash: string;
  /**
   * The firm colour: an allowance that has been exceeded. Deeper than
   * `negative` (which is merely "money going out") and deliberately NOT the
   * brand red, so the logo colour never reads as a telling-off.
   */
  over: string;
  overWash: string;
  /** Text drawn on top of `over`. */
  onOver: string;

  /** One hue per kind of day — see `KindHue`. */
  kinds: Record<DayKind, KindHue>;
}

/**
 * A day kind's colour, in the four roles it is ever used in.
 *
 * The app gives each kind of day its own hue and uses it everywhere that day
 * appears — the ring on Home, the chip, the calendar cell — so "a violet day"
 * means fasting without a word being read. The hues sit apart from the status
 * colours on purpose: blue, violet, cyan, magenta and olive leave green, amber
 * and crimson free to mean good, careful and over, and leave the orange-red
 * of the logo to the brand.
 *
 *   work    blue     the steady weekday
 *   fast    violet   dusk; iftar and suhoor
 *   home    cyan     indoors, quiet
 *   outing  magenta  the loud one
 *   travel  olive    away from the routine altogether
 *
 * Contrast, checked for both themes: `ink` on `wash` ≥ 5.9:1, `on` on `solid`
 * ≥ 4.6:1, `solid` against the card surface ≥ 4.5:1.
 */
export interface KindHue {
  /** Ring, dots, filled chips. */
  solid: string;
  /** Text and glyphs on `wash` or on the plain surface. */
  ink: string;
  /** Tinted background: the hero card, calendar cells, quiet chips. */
  wash: string;
  /** Text on `solid`. */
  on: string;
}

export const LIGHT: Palette = {
  bg: '#f3f2f2',
  surface: '#fdfcfc',
  surfaceMuted: '#f8f4f4',
  ink: '#201e1d',
  sub: '#6f6b68',
  faint: '#dedad7',
  accent: '#ec3013',
  accentDeep: '#9e3526',
  accentWash: '#fff2ef',
  positive: '#1f7a5c',
  negative: '#c94b39',
  // Darkened from #b06a12: amber text on a card was sitting at 4.2:1.
  warn: '#9a5a0a',
  onAccent: '#ffffff',

  positiveWash: '#e3f4ec',
  warnWash: '#fdf1dc',
  negativeWash: '#fdece8',
  over: '#b3261e',
  overWash: '#fde8e5',
  onOver: '#ffffff',

  kinds: {
    work: { solid: '#2f5fe0', ink: '#1f44ad', wash: '#e8eeff', on: '#ffffff' },
    fast: { solid: '#7b3fe4', ink: '#5a26b8', wash: '#f1eaff', on: '#ffffff' },
    home: { solid: '#0a7f99', ink: '#07647a', wash: '#e0f4f8', on: '#ffffff' },
    outing: { solid: '#d4247a', ink: '#a3155a', wash: '#ffe9f3', on: '#ffffff' },
    travel: { solid: '#557a00', ink: '#405c00', wash: '#eef5d8', on: '#ffffff' },
  },
};

export const DARK: Palette = {
  bg: '#171615',
  surface: '#201e1d',
  surfaceMuted: '#2d2b2b',
  ink: '#f3f2f2',
  sub: '#a8a29d',
  faint: '#3a3733',
  accent: '#f2593f',
  accentDeep: '#ff9d8b',
  accentWash: '#2d2b2b',
  positive: '#5fc39b',
  negative: '#ff9784',
  warn: '#e0a45c',
  onAccent: '#171615',

  positiveWash: '#1b3229',
  warnWash: '#3a2c17',
  negativeWash: '#3a211d',
  over: '#ff8a75',
  overWash: '#42201b',
  onOver: '#2b0d09',

  // Not the light hues dimmed: each is re-chosen lighter and a little less
  // saturated, so it glows on a dark card instead of vibrating against it.
  kinds: {
    work: { solid: '#7f9bff', ink: '#a9bbff', wash: '#232a45', on: '#12162a' },
    fast: { solid: '#a987ff', ink: '#c6b0ff', wash: '#2c2445', on: '#1a1230' },
    home: { solid: '#45c2d9', ink: '#7fd8e8', wash: '#17323a', on: '#06222a' },
    outing: { solid: '#ff6fb1', ink: '#ff9cc8', wash: '#3f1f30', on: '#2e0b1c' },
    travel: { solid: '#a9cf4a', ink: '#c3e078', wash: '#2a3316', on: '#1a2206' },
  },
};

export function paletteFor(theme: Theme): Palette {
  return theme === 'dark' ? DARK : LIGHT;
}

/**
 * Applies alpha to a `#rrggbb` token.
 *
 * For the handful of places that need a colour quieter than its wash — the
 * undrained part of the ring, a calendar cell outside the cycle. The palette
 * itself stays opaque so contrast can be reasoned about.
 */
export function withAlpha(hex: string, alpha: number): string {
  const a = Math.round(Math.max(0, Math.min(1, alpha)) * 255)
    .toString(16)
    .padStart(2, '0');
  return `${hex.slice(0, 7)}${a}`;
}

/** Digits that hold their column: every figure that lines up with another. */
export const TABULAR = { fontVariant: ['tabular-nums'] as 'tabular-nums'[] };

/** Spacing scale, in points. */
export const SPACE = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

export const RADIUS = {
  sm: 8,
  md: 12,
  lg: 18,
  pill: 999,
} as const;

/**
 * Type scale, in points.
 *
 * Sized up from the original port after real use: Arabic script carries more
 * detail per glyph than Latin at the same point size, and this is read at
 * arm's length, often in a shop. `micro` is the floor — nothing meaningful
 * should be smaller than this.
 */
export const FONT = {
  micro: 12,
  small: 14,
  body: 16,
  title: 20,
  large: 26,
  /** The Safe Spend Limit itself — the one number the whole app exists to show. */
  hero: 48,
} as const;
