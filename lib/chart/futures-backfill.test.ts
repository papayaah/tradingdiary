import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db/server', () => ({ db: {} }));
vi.mock('./futures-bars', () => ({ loadFuturesDay: vi.fn() }));

const { planFuturesBackfill } = await import('./futures-backfill');

const now = new Date('2026-12-25T12:00:00Z');

describe('planFuturesBackfill', () => {
  it('queues each traded contract day once, oldest contract first, skipping stocks and saved days', () => {
    const jobs = planFuturesBackfill(
      [
        { symbol: 'MNQH7', companyName: 'MNQ 19MAR27', date: '20261224' },
        { symbol: 'MNQH7', companyName: 'MNQ 19MAR27', date: '20261224' },
        { symbol: '017H', companyName: 'K200 11MAR27', date: '20261223' },
        { symbol: 'MCAF7', companyName: 'MCA 18JAN27', date: '20261222' },
        { symbol: 'MCAF7', companyName: 'MCA 18JAN27', date: '20261223' },
        { symbol: 'IREN', companyName: 'IREN LTD', date: '20261224' },
      ],
      new Set(['MCA:202701|20261223']),
      '20261225',
      now,
    );
    expect(jobs.map((j) => `${j.contract} ${j.date}`)).toEqual([
      'MCA:202701 20261222',
      'K200:202703 20261223',
      'MNQ:202703 20261224',
    ]);
    expect(jobs[1].symbol).toBe('K200H27');
  });

  it('skips today, which is still trading, and contracts past IBKR history', () => {
    const jobs = planFuturesBackfill(
      [
        { symbol: 'MNQH7', companyName: 'MNQ 19MAR27', date: '20261225' },
        { symbol: 'MNQH0', companyName: 'MNQ 20MAR20', date: '20200210' },
      ],
      new Set(),
      '20261225',
      now,
    );
    expect(jobs).toEqual([]);
  });
});
