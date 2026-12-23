// Timezone lookup (lat/lon -> IANA zone) via the tz-lookup UMD bundle,
// loaded globally in index.html. Falls back to the browser's own zone --
// with a visible warning from the caller -- if that global isn't present.

export function timezoneFor(lat, lon) {
  if (typeof window !== 'undefined' && typeof window.tzlookup === 'function') {
    try {
      return { timeZone: window.tzlookup(lat, lon), guessed: false };
    } catch {
      // fall through
    }
  }
  return { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, guessed: true };
}

export function formatLocal(date, timeZone) {
  if (!date) return '—';
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}
