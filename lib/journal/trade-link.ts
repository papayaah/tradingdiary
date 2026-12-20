export function journalHref(date: string, account?: string | null, symbol?: string | null) {
  const pretty = date.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
  const params = new URLSearchParams();
  if (account) params.set('account', account);
  if (symbol) params.set('symbol', symbol);
  return `/journal/${pretty}${params.size ? '?' + params : ''}`;
}

// Rebuild links from known journal fields. Never navigate to a model-supplied URL directly.
export function parseJournalHref(raw: string) {
  const match = raw.replaceAll('&amp;', '&').match(/^\/journal(?:\/(\d{4}-\d{2}-\d{2}))?\?([^#\s]+)$/);
  if (!match) return null;
  const params = new URLSearchParams(match[2]);
  const date = (match[1] ?? params.get('date') ?? '').replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const dt = new Date(date + 'T00:00:00Z');
  if (!Number.isFinite(dt.getTime()) || dt.toISOString().slice(0, 10) !== date) return null;
  return journalHref(date, params.get('account'), params.get('symbol'));
}
