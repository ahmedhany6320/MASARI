import { Platform } from 'react-native';
import { hintsForEvents, type CalendarEventLite, type CalendarHint } from '../domain/calendarHints';

/**
 * The phone's own calendar — READ ONLY, and only to suggest day kinds
 * (spec §9). Nothing here creates, edits or deletes an event (the APK does not
 * even hold WRITE_CALENDAR; app.json blocks it), and event titles never leave
 * the phone: they are matched against a keyword list in memory and dropped.
 *
 * Every entry point is safe when the native module is missing (an APK built
 * before expo-calendar was added, or web): it reports `unavailable` instead of
 * throwing.
 */

type CalendarModule = typeof import('expo-calendar');

let mod: CalendarModule | null | undefined;
function load(): CalendarModule | null {
  if (mod !== undefined) return mod;
  if (Platform.OS === 'web') {
    mod = null;
    return mod;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const m = require('expo-calendar') as CalendarModule;
    mod = m && typeof m.getEventsAsync === 'function' ? m : null;
  } catch {
    mod = null;
  }
  return mod;
}

export type CalendarAccess = 'granted' | 'denied' | 'undetermined' | 'unavailable';

async function available(m: CalendarModule): Promise<boolean> {
  try {
    return await m.isAvailableAsync();
  } catch {
    return false;
  }
}

/** Current permission, without asking. */
export async function getCalendarAccess(): Promise<CalendarAccess> {
  const m = load();
  if (!m || !(await available(m))) return 'unavailable';
  try {
    const p = await m.getCalendarPermissionsAsync();
    return p.granted ? 'granted' : p.canAskAgain === false ? 'denied' : (p.status as CalendarAccess) ?? 'undetermined';
  } catch {
    return 'unavailable';
  }
}

/** Shows the system prompt (read access only). */
export async function requestCalendarAccess(): Promise<CalendarAccess> {
  const m = load();
  if (!m || !(await available(m))) return 'unavailable';
  try {
    const p = await m.requestCalendarPermissionsAsync();
    return p.granted ? 'granted' : 'denied';
  } catch {
    return 'unavailable';
  }
}

/**
 * Events between `from` and `to` from every calendar on the phone, reduced to
 * title and times. Returns [] without permission — it never prompts.
 */
export async function readDeviceEvents(from: Date, to: Date): Promise<CalendarEventLite[]> {
  const m = load();
  if (!m || (await getCalendarAccess()) !== 'granted') return [];
  try {
    const calendars = await m.getCalendarsAsync(m.EntityTypes?.EVENT);
    const ids = calendars.map((c) => c.id).filter(Boolean);
    if (ids.length === 0) return [];
    const events = await m.getEventsAsync(ids, from, to);
    return events.map((e) => ({
      title: typeof e.title === 'string' ? e.title : '',
      start: new Date(e.startDate as string | Date).getTime(),
      end: new Date(e.endDate as string | Date).getTime(),
      allDay: Boolean(e.allDay),
    }));
  } catch {
    return [];
  }
}

/**
 * Suggested day kinds per local date (YYYY-MM-DD) for the range. Suggestions
 * only: the caller shows them and the owner decides. Empty without permission.
 */
export async function suggestDayKinds(from: Date, to: Date): Promise<Record<string, CalendarHint>> {
  return hintsForEvents(await readDeviceEvents(from, to));
}
