import type { TransactionRecord } from '@/lib/db/schema';
import { getExchangeRateTable } from '@/lib/fx/exchange-rate-api';

// One published rate per account currency for the entire intraday report.
// Final Activity rows replace these estimates with IBKR's rates.
export async function priceConfirmations(
  fills: TransactionRecord[], currencies: Map<string, string>,
  lookup = getExchangeRateTable,
) {
  const tables = new Map<string, Awaited<ReturnType<typeof lookup>>>();
  for (const fill of fills) {
    const target = currencies.get(fill.accountId)?.toUpperCase();
    if (!target) throw new Error('Missing Flex account currency');
    const source = fill.currency.toUpperCase();
    fill.fxAccountCurrency = target;
    if (source === target) {
      fill.fxRateToAccount = 1;
      fill.fxRateDate = fill.tradeDate ?? fill.date;
      fill.fxRateProvider = 'ibkr';
      continue;
    }
    const table = tables.get(target) ?? await lookup(target);
    tables.set(target, table);
    const rate = table.rates[source];
    if (!Number.isFinite(rate) || rate <= 0) throw new Error('Missing confirmation FX rate');
    fill.fxRateToAccount = 1 / rate;
    fill.fxRateDate = table.rateDate.replaceAll('-', '');
    fill.fxRateProvider = table.provider;
  }
}
