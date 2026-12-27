#!/usr/bin/env node
/**
 * Turns the JSON that `eas build --json --no-wait` prints into the few lines
 * the owner actually needs: where to watch the build and where the APK will
 * appear. Written to the job summary by build.yml.
 *
 * It must never fail the job. By the time this runs the build has already
 * been accepted by Expo; a summary that cannot be written is an inconvenience,
 * not a failed build — so every path ends by printing the project's builds
 * page, which is always correct.
 */
import { readFileSync } from 'node:fs';

const FALLBACK_OWNER = 'ahany6320';
const FALLBACK_SLUG = 'masari';

/** EAS sometimes prefixes its JSON with human-readable lines. */
function parseLoose(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    const start = text.search(/[[{]/);
    if (start < 0) return null;
    try {
      return JSON.parse(text.slice(start));
    } catch {
      return null;
    }
  }
}

function readAppJson() {
  try {
    return JSON.parse(readFileSync(new URL('../../app.json', import.meta.url), 'utf8')).expo ?? {};
  } catch {
    return {};
  }
}

const expo = readAppJson();
const owner = expo.owner || FALLBACK_OWNER;
const slug = expo.slug || FALLBACK_SLUG;
const buildsPage = `https://expo.dev/accounts/${encodeURIComponent(owner)}/projects/${encodeURIComponent(slug)}/builds`;

let build = null;
try {
  const parsed = parseLoose(readFileSync(process.argv[2], 'utf8'));
  const rows = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
  build = rows.find((b) => b && typeof b.id === 'string') ?? null;
} catch {
  build = null;
}

const lines = [];
lines.push('## 📦 الـ APK بيتبني دلوقتي على Expo');
lines.push('');
if (build) {
  const account = build.project?.ownerAccount?.name || owner;
  const project = build.project?.slug || slug;
  const page = `https://expo.dev/accounts/${encodeURIComponent(account)}/projects/${encodeURIComponent(project)}/builds/${encodeURIComponent(build.id)}`;
  lines.push(`**افتح صفحة البناء:** ${page}`);
} else {
  lines.push(`**افتح صفحة البناءات (أول واحد فوق هو الجديد):** ${buildsPage}`);
}
lines.push('');
lines.push(`- نسخة التطبيق: \`${expo.version ?? '?'}\` · رقم البناء (versionCode): \`${expo.android?.versionCode ?? '?'}\` · runtime: \`${expo.runtimeVersion ?? '?'}\``);
lines.push('- البناء بياخد من 10 لـ 30 دقيقة، وممكن يقف في الطابور شوية قبل ما يبدأ. مش لازم تسيب الصفحة مفتوحة.');
lines.push('- لما يخلص هتلاقي في الصفحة زرار **Install** و **QR**. افتح الصفحة من الموبايل أو صوّر الـ QR، ونزّل الملف.');
lines.push('- **ركّبه فوق التطبيق القديم. متحذفش القديم** — الحذف بيمسح بياناتك اللي على الموبايل.');
lines.push('');
lines.push(`كل البناءات: ${buildsPage}`);
console.log(lines.join('\n'));
