/**
 * Strings owned by the "platform" workstream.
 *
 * Kept apart from `ar.ts` / `en.ts` so several people can add copy at once
 * without colliding in one 800-line object. Add a key to BOTH tables; the
 * English table is typed against the Arabic one, so a missing translation is a
 * compile error rather than a blank label on a phone.
 */
export const platformAr = {
} as const;

export const platformEn: Record<keyof typeof platformAr, string> = {
};
