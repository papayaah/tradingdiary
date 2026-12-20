import { describe, expect, it } from 'vitest';
import { journalHref, parseJournalHref } from './trade-link';

describe('journal trade navigation', () => {
  it('preserves account, symbol and trading day in both answer formats', () => {
    const href = journalHref('20210104', 'ibkr:example', 'XPEV');
    expect(href).toBe('/journal/2021-01-04?account=ibkr%3Aexample&symbol=XPEV');
    expect(parseJournalHref('/journal?account=ibkr%3Aexample&amp;date=20210104&amp;symbol=XPEV')).toBe(href);
    expect(parseJournalHref(href)).toBe(href);
    expect(parseJournalHref(journalHref('20210304', 'a+b', 'ABC 12/13'))).toBe('/journal/2021-03-04?account=a%2Bb&symbol=ABC+12%2F13');
  });
  it('rejects unsafe destinations and nonexistent dates', () => {
    for (const url of ['javascript:alert(1)', '//example.org/journal?date=20210104', '/journal/2021-02-29?symbol=XPEV', '/login?date=20210104']) {
      expect(parseJournalHref(url)).toBeNull();
    }
  });
});
