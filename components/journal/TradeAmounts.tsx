import { formatCurrency } from '@/lib/currency';
import type { AggregatedTrade } from '@/lib/trading/aggregator';
import { getTradePnlDisplay } from '@/lib/trading/pnl-display';

export default function TradeAmounts({ trade, currency, highlight = false }: { trade: AggregatedTrade; currency: string; highlight?: boolean }) {
  const amount = getTradePnlDisplay(trade, currency, false);
  return (
    <span className="inline-flex shrink-0 flex-col items-end gap-1 whitespace-nowrap text-right align-top font-hand tabular-nums">
      <span className={highlight ? 'relative isolate text-[1.1rem] leading-6 text-ink' : undefined}>
        {highlight && (
          <span
            aria-hidden="true"
            className="absolute -inset-x-1.5 inset-y-0.5 -z-10 -rotate-1"
            style={{
              background: amount.primaryAmount >= 0 ? 'var(--hl-green)' : 'var(--hl-red)',
              borderRadius: '42% 58% 54% 46% / 62% 48% 60% 44%',
            }}
          />
        )}
        {formatCurrency(amount.primaryAmount, amount.primaryCurrency)}
      </span>
      {amount.isConverted && (
        <span className="text-[0.8rem] leading-4 text-ink-soft">
          {trade.fxRateToAccount && trade.accountCurrency === currency
            ? formatCurrency(amount.secondaryAmount!, currency)
            : 'FX pending'}
        </span>
      )}
    </span>
  );
}
