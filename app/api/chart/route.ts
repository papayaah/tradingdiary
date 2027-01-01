import { NextRequest, NextResponse } from 'next/server';
import { effectiveProviderName, getActiveProvider } from '@/lib/chart/providers';
import { parseScannerControl, readScannerControl } from '@/lib/scanner/control';
import { isCryptoMarketDataEnabled, isCryptoMarketDataSymbol } from '@/lib/features/market-data';
import { FUTURES_HISTORY_EXPIRED, loadFuturesDay } from '@/lib/chart/futures-bars';
import { INTERVAL_SECONDS, resampleCandles } from '@/lib/chart/multi-day';

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const symbol = searchParams.get('symbol');
  const date = searchParams.get('date'); // YYYYMMDD
  const interval = searchParams.get('interval') || '5m';

  if (!symbol || !date) {
    return NextResponse.json({ error: 'symbol and date required' }, { status: 400 });
  }
  if (!isCryptoMarketDataEnabled() && isCryptoMarketDataSymbol(symbol)) {
    return NextResponse.json({ error: 'Crypto market data is temporarily unavailable' }, { status: 404 });
  }

  try {
    // Intraday charts of a dated futures contract come from saved 1m bars when possible.
    const day = INTERVAL_SECONDS[interval] && interval !== '1D' ? await loadFuturesDay(symbol, date) : null;
    if (day?.status === 'expired') {
      return NextResponse.json({ candles: [], unavailable: 'expired', error: FUTURES_HISTORY_EXPIRED });
    }
    if (day) {
      const candles = interval === '1m' ? day.candles : resampleCandles(day.candles, interval);
      return NextResponse.json({ candles, provider: day.source });
    }

    const control = await readScannerControl().catch(() => parseScannerControl(null));
    const provider = getActiveProvider(symbol, {
      preferredEquitiesProvider: control.providers.equity,
      preferredCryptoProvider: control.providers.crypto,
      // Trade/replay charts need the broker contract and historical trade day,
      // rather than a continuous Yahoo proxy or the scanner's live feed setting.
      preferredFuturesProvider: 'ibkr',
    });
    const candles = await provider.fetchCandles(symbol, date, interval);

    return NextResponse.json({ 
      candles,
      provider: effectiveProviderName(provider)
    }, {
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0',
      },
    });
  } catch (error) {
    console.error('Chart API error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to fetch chart data' },
      { status: 500 }
    );
  }
}
