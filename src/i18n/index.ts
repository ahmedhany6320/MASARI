import { ar as baseAr, type StringKey as BaseKey } from './ar';
import { en as baseEn } from './en';
import { masroofAr, masroofEn } from './parts/masroof';
import { notifyAr, notifyEn } from './parts/notify';
import { platformAr, platformEn } from './parts/platform';
import { statementAr, statementEn } from './parts/statement';
import type { Lang } from '../domain/types';

/*
 * The base tables plus one part per workstream. Parts exist so copy for
 * different areas can be written in parallel without everyone editing the
 * same object; a key defined in a part overrides nothing — keys are unique
 * across files, and a clash is a type error on the spread below.
 */
export const ar = { ...baseAr, ...masroofAr, ...notifyAr, ...platformAr, ...statementAr } as const;
export type StringKey = BaseKey | keyof typeof masroofAr | keyof typeof notifyAr | keyof typeof platformAr | keyof typeof statementAr;
export const en: Record<StringKey, string> = { ...baseEn, ...masroofEn, ...notifyEn, ...platformEn, ...statementEn };

export const STRINGS: Record<Lang, Record<StringKey, string>> = { ar, en };

export const MONTHS: Record<Lang, string[]> = {
  ar: [
    'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
    'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
  ],
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
};

/** Arabic is written right-to-left; every layout decision keys off this. */
export function isRtl(lang: Lang): boolean {
  return lang === 'ar';
}

/** Returns a lookup bound to one language. */
export function translator(lang: Lang) {
  const table = STRINGS[lang];
  return (key: StringKey): string => table[key];
}

/** Short date, ordered the way each language reads it. */
export function formatShortDate(d: Date, lang: Lang): string {
  const month = MONTHS[lang][d.getMonth()] ?? '';
  return lang === 'ar' ? `${d.getDate()} ${month}` : `${month} ${d.getDate()}`;
}
