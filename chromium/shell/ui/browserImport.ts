import type { DetectedBrowser, ImportResult } from '../../shared/types';
import { t, tMessage, tn } from '../../shared/i18n.ts';

/** What a detected browser has to bring over, as the tour and Settings › Import list it. */
export function browserDetail(b: DetectedBrowser) {
  const parts = [b.hasBookmarks && t('bookmarks'), b.hasHistory && t('history'), b.hasCookies && t('logins')].filter((p): p is string => !!p);
  const what = (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} ${t('&')} ${parts[parts.length - 1]}` : parts[0]) ?? t('Data');
  return `${what[0].toUpperCase()}${what.slice(1)}${b.profiles > 1 ? ` · ${tn('{n} profile', '{n} profiles', b.profiles)}` : ''}`;
}

/** What an import brought over and anything that went wrong along the way, or the first thing that went wrong. */
export function importSummary(r: ImportResult) {
  const parts = [
    r.bookmarks && tn('{n} bookmark', '{n} bookmarks', r.bookmarks),
    r.history && tn('{n} page', '{n} pages', r.history),
    r.cookies && tn('{n} cookie', '{n} cookies', r.cookies),
  ].filter(Boolean);
  const warnings = r.warnings.map(tMessage);
  if (!parts.length) return warnings[0] ?? t('Nothing to import');
  return warnings.length ? `${parts.join(' · ')}. ${warnings.join(' ')}` : parts.join(' · ');
}

/** The import's message when macOS keeps Safari's files from Flecha (native-host/browserImport.ts). */
export const needsFullDiskAccess = (message: string | undefined) => !!message && /Full Disk Access/i.test(message);
