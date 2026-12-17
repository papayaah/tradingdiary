import { expect, it, vi } from 'vitest';
import type { TransactionRecord } from '@/lib/db/schema';
import { fxRate } from '@/lib/trading/pnl';
import { priceConfirmations } from './confirmation-fx';

it('converts native confirmation P&L using one account-base table', async () => {
  const fills = ['KRW', 'HKD', 'USD'].map(currency => ({ currency, accountId: 'a' } as TransactionRecord));
  const lookup = vi.fn(async () => ({
    baseCurrency: 'USD', rates: { KRW: 1348.25, HKD: 7.834 },
    provider: 'exchange-rate-api' as const, rateDate: '2026-12-17',
  }));
  await priceConfirmations(fills, new Map([['a', 'USD']]), lookup);
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(8702.8 * fxRate(fills[0])).toBeCloseTo(6.45, 2);
  expect(1211.92 * fxRate(fills[1])).toBeCloseTo(154.7, 1);
  expect(fxRate(fills[2])).toBe(1);
  await expect(priceConfirmations([{ ...fills[0], currency: 'JPY' }], new Map([['a', 'USD']]), lookup))
    .rejects.toThrow('Missing confirmation FX rate');
});
