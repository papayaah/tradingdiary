// Persistent IBKR Gateway connection for the scanner. Holds ONE socket to the
// headless IB Gateway (see docker-compose.ibkr.yml), resolves futures to their
// active contracts and equities to SMART-routed stock contracts, and pulls
// historical bars. A sliding-window pacing guard keeps us under
// IBKR's ~60-requests/10-min historical limit; on breach we throw so the
// provider factory falls back to Yahoo.
//
// Historical bars need no real-time market-data subscription, so this works
// today. Real-time streaming (reqRealTimeBars) is a later phase.

import { IBApi, EventName, SecType, type BarSizeSetting, type Contract } from '@stoqey/ib';
import type { OHLCCandle } from './types';
import { futuresRoot } from './providers';
import { parseFuturesSymbol } from '@/lib/trading/futures-symbol';
import { BROKER_SOURCE_TIMEZONE, etWallClockToEpochSeconds } from './execution-time';

const HOST = process.env.IBKR_GATEWAY_HOST || '127.0.0.1';
const PORT = Number(process.env.IBKR_GATEWAY_PORT || 4001);
const BASE_CLIENT_ID = Number(process.env.IBKR_CLIENT_ID || 7);
// Rotate the clientId across reconnects. When the gateway restarts (nightly auto
// restart or a re-auth), the old clientId can stay "in use" on the gateway for a
// while, so immediately reconnecting with the SAME id yields a dead/zombie socket
// (the bug that forced manual scanner restarts). Cycling through a few ids sidesteps
// the stale registration so the reconnect is clean. Step of 10 keeps each role's ids
// disjoint by last digit (scanner 7,17…, web 8,18…, local dev 101,111…). The range is
// wide because a flaky link can strand several ids at once.
const CLIENT_ID_ROTATION = 50;
const MAX_RECONNECT_ATTEMPTS = 3;

// A down gateway fails instantly (connection refused), so this timeout only
// guards rare hangs. Kept under the scanner's per-fetch budget
// (SCANNER_FETCH_TIMEOUT_MS, default 15s) so the FallbackProvider still reaches
// Yahoo within the same tick, but high enough for a cold first connect
// (the persistent singleton pays this once at startup, not per scan).
const CONNECT_TIMEOUT_MS = 8_000;
const REQUEST_TIMEOUT_MS = 10_000;
// Two sessions of 1-minute bars from Asian exchanges can take IBKR well over 10s.
const HISTORY_TIMEOUT_MS = 60_000;
const PACING_WINDOW_MS = 10 * 60 * 1000;
// IBKR's hard 60/10min historical limit applies ONLY to bars of 30s or smaller;
// 1-min-and-larger bars have no hard cap, only soft throttling. So gate small
// bars tightly (stay under 60/10min) but allow a much higher rate for >=1min
// bars, which is what the scanner uses — otherwise a large watchlist can never
// refresh often enough to keep candles fresh. This is the final safety valve
// below the per-scope budget/quota gate.
const PACING_MAX_SMALL_BARS = 50; // <=30s bars: respect IBKR's hard limit
const PACING_MAX_LARGE_BARS = 700; // >=1min bars: soft-throttle only

/** IBKR hard-paces only sub-minute bars; treat second-resolution bars as small. */
function isSmallBarInterval(interval: string | undefined): boolean {
  return !!interval && interval.endsWith('s');
}

const CLIENT_ID_IN_USE = 326;
const NO_DEFINITION = /No security definition/i;
const NON_CHART_VENUES = new Set(['QBALGO']);
const CLIENT_ID_IN_USE_MESSAGE = 'IBKR client id in use';

/** IB "info" codes that are connection-status noise, not real errors. */
const BENIGN_CODES = new Set([2104, 2106, 2107, 2108, 2158, 2103, 2100, 2119, 2168, 2169]);

// A few roots whose IBKR request `symbol` differs from the common ticker.
// e.g. CME Bitcoin futures are requested as BRR (trading class BTC), not BTC.
const IBKR_SYMBOL_ALIAS: Record<string, string> = {
  BTC: 'BRR', // CME Bitcoin future (symbol=BRR, localSymbol=BTCU6, tradingClass=BTC)
  SIL: 'SI', // Micro Silver shares SI's symbol; tradingClass selects the micro contract.
  FDAX: 'DAX', // EUREX DAX 40 Index Future (symbol=DAX in IBKR)
  FDXM: 'DAX', FDXS: 'DAX',
  MIN: 'FTMIB',
  FGBL: 'GBL', // EUREX Euro-Bund Future (symbol=GBL in IBKR)
  FSTX: 'ESTX50', // EUREX Euro Stoxx 50 Future (symbol=ESTX50 in IBKR)
  FSMI: 'SMI', // EUREX Swiss Market Index Future (symbol=SMI in IBKR)
  FCE: 'CAC40', // Euronext Paris CAC 40 Index Future (symbol=CAC40 in IBKR)
  FESX: 'ESTX50', // EUREX Euro Stoxx 50 (trading class FESX)
  FIB: 'FTMIB', // IDEM FTSE MIB (trading class FIB)
  AP: 'SPI', // ASX SPI 200 (trading class AP)
  CN: 'XINA50', // SGX FTSE China A50 (trading class CN)
};

// Contract routing for roots that do not trade as USD-denominated CME futures.
const EXCHANGE_BY_ROOT: Record<string, string> = {
  GC: 'COMEX', MGC: 'COMEX', SI: 'COMEX', SIL: 'COMEX', HG: 'COMEX',
  CL: 'NYMEX', MCL: 'NYMEX', NG: 'NYMEX', QM: 'NYMEX', RB: 'NYMEX', HO: 'NYMEX',
  YM: 'CBOT', MYM: 'CBOT', ZB: 'CBOT', ZN: 'CBOT', ZF: 'CBOT', ZT: 'CBOT',
  ZC: 'CBOT', ZS: 'CBOT', ZW: 'CBOT',
  // European index futures (accept both the EUREX product code and the IBKR symbol).
  DAX: 'EUREX', FDAX: 'EUREX', // DAX 40 (Germany, EUR)
  FDXM: 'EUREX', FDXS: 'EUREX',
  MIN: 'IDEM',
  ESTX50: 'EUREX', FSTX: 'EUREX', FESX: 'EUREX', // EURO STOXX 50 (Eurozone, EUR)
  FIB: 'IDEM',
  AP: 'SNFE',
  CN: 'SGX',
  SMI: 'EUREX', FSMI: 'EUREX', // SMI (Switzerland, CHF)
  IBEX35: 'MEFF', // IBEX 35 (Spain, EUR)
  CAC40: 'MONEP', FCE: 'MONEP', // CAC 40 (France, EUR)
  GBL: 'EUREX', FGBL: 'EUREX',
  Z: 'ICEEU',
  K200: 'KSE',
  N225: 'OSE.JPN', N225M: 'OSE.JPN', N225MC: 'OSE.JPN', // Nikkei 225 large / mini / micro (Osaka, JPY)
  HSI: 'HKFE', MHI: 'HKFE', MCA: 'HKFE', // MCA = MSCI China A50 Connect (USD)
  SPI: 'SNFE',
  SSG: 'SGX',
};

const CURRENCY_BY_ROOT: Record<string, string> = {
  DAX: 'EUR', FDAX: 'EUR',
  FDXM: 'EUR', FDXS: 'EUR', MIN: 'EUR',
  ESTX50: 'EUR', FSTX: 'EUR', FESX: 'EUR', FIB: 'EUR',
  AP: 'AUD',
  SMI: 'CHF', FSMI: 'CHF',
  IBEX35: 'EUR',
  CAC40: 'EUR', FCE: 'EUR',
  GBL: 'EUR', FGBL: 'EUR',
  Z: 'GBP',
  NIY: 'JPY',
  K200: 'KRW',
  N225: 'JPY', N225M: 'JPY', N225MC: 'JPY',
  HSI: 'HKD', MHI: 'HKD',
  SPI: 'AUD',
  SSG: 'SGD',
};

const BAR_SIZE_BY_INTERVAL: Record<string, string> = {
  '5s': '5 secs', '10s': '10 secs', '15s': '15 secs', '30s': '30 secs',
  '1m': '1 min', '2m': '2 mins', '3m': '3 mins', '5m': '5 mins',
  '10m': '10 mins', '15m': '15 mins', '30m': '30 mins',
  '1h': '1 hour', '2h': '2 hours', '4h': '4 hours', '1d': '1 day',
};

function exchangeForRoot(root: string): string {
  return EXCHANGE_BY_ROOT[root.toUpperCase()] || 'CME';
}

const TRADING_CLASS_BY_ROOT: Record<string, string> = {
  SI: 'SI', SIL: 'SIL',
  DAX: 'FDAX', FDAX: 'FDAX', FDXM: 'FDXM', FDXS: 'FDXS', MIN: 'MIN',
  FESX: 'FESX', FIB: 'FIB', AP: 'AP', CN: 'CN',
};

export function ibkrContractSpecForRoot(root: string): Pick<Contract, 'symbol' | 'exchange' | 'currency' | 'tradingClass'> {
  const normalizedRoot = root.toUpperCase();
  return {
    symbol: IBKR_SYMBOL_ALIAS[normalizedRoot] ?? normalizedRoot,
    exchange: exchangeForRoot(normalizedRoot),
    currency: CURRENCY_BY_ROOT[normalizedRoot] ?? 'USD',
    ...(TRADING_CLASS_BY_ROOT[normalizedRoot] ? { tradingClass: TRADING_CLASS_BY_ROOT[normalizedRoot] } : {}),
  };
}

/** A journal chart must request the actual dated FUT, including expired trades. */
export function ibkrFuturesContractSpecForDate(symbol: string, dateStr: string): Contract {
  const { root, contractMonth } = parseFuturesSymbol(symbol, dateStr);
  return {
    ...ibkrContractSpecForRoot(root),
    secType: SecType.FUT,
    includeExpired: true,
    ...(contractMonth ? { lastTradeDateOrContractMonth: contractMonth } : {}),
  };
}

/** SMART-routed US equity contract used for stock chart data. */
export function ibkrEquityContractSpec(symbol: string): Pick<Contract, 'symbol' | 'secType' | 'exchange' | 'currency'> {
  return {
    symbol: symbol.toUpperCase().trim(),
    secType: SecType.STK,
    exchange: 'SMART',
    currency: 'USD',
  };
}

/**
 * Normalize an IBKR historical bar time to epoch seconds. Intraday bars arrive as
 * epoch-second strings (formatDate=2); daily bars arrive as "YYYYMMDD" trading
 * dates. Without this, daily-bar times parse as tiny numbers (~1970).
 */
function parseBarTime(raw: string | number): number {
  const s = String(raw).trim();
  if (/^\d{8}$/.test(s)) {
    const year = Number(s.slice(0, 4));
    const month = Number(s.slice(4, 6)) - 1;
    const day = Number(s.slice(6, 8));
    return Math.floor(Date.UTC(year, month, day) / 1000);
  }
  return Number(s);
}

function barSizeForInterval(interval: string): string {
  const size = BAR_SIZE_BY_INTERVAL[interval];
  if (!size) throw new Error(`IBKR: unsupported interval "${interval}"`);
  return size;
}

/** How much history to request so the recent window is comfortably filled. */
function durationForInterval(interval: string): string {
  if (interval.endsWith('s')) return '3600 S';
  if (interval.endsWith('h')) return '10 D';
  if (interval === '1d') return '6 M';
  return '2 D'; // minute bars
}

/**
 * End of the broker's New York trading day, sent using IBKR's UTC notation.
 * An explicit US/Eastern suffix is rejected for some European contracts with
 * error 10314; UTC works across exchanges while preserving the same instant.
 */
export function ibkrEndOfDayUtc(dateStr: string): string {
  const y = parseInt(dateStr.slice(0, 4));
  const m = parseInt(dateStr.slice(4, 6)) - 1;
  const d = parseInt(dateStr.slice(6, 8));
  const next = new Date(Date.UTC(y, m, d + 1));
  const yyyy = next.getUTCFullYear();
  const mm = String(next.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(next.getUTCDate()).padStart(2, '0');
  const end = etWallClockToEpochSeconds(`${yyyy}${mm}${dd}`, '00:00:00');
  if (end === null) throw new Error('IBKR: invalid historical trade date');
  const utc = new Date(end * 1000).toISOString();
  return `${utc.slice(0, 10).replaceAll('-', '')}-${utc.slice(11, 19)}`;
}

const BROKER_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: BROKER_SOURCE_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit',
});

/** YYYYMMDD in the broker's execution timezone. */
function nyDate(date = new Date()): string {
  const p = BROKER_DATE_FORMATTER.formatToParts(date);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? '';
  return `${g('year')}${g('month')}${g('day')}`;
}

interface PendingDetails {
  contracts: Contract[];
  referenceDate: string;
  resolve: (c: Contract) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}
interface PendingHistory {
  bars: OHLCCandle[];
  resolve: (b: OHLCCandle[]) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

class IbkrClient {
  private ib: IBApi | null = null;
  private ready: Promise<void> | null = null;
  private nextReqId = 1;
  private readonly detailReqs = new Map<number, PendingDetails>();
  private readonly historyReqs = new Map<number, PendingHistory>();
  private readonly contractCache = new Map<string, { contract: Contract; day: string }>();
  private readonly equityContractCache = new Map<string, Contract>();
  private readonly datedContractCache = new Map<string, Contract>();
  private readonly requestTimes: number[] = [];
  private connectSeq = 0;

  private connect(): Promise<void> {
    if (this.ready) return this.ready;
    // Fresh clientId each (re)connect so a stale registration on the gateway
    // (after its nightly restart/re-auth) doesn't hand us a zombie socket.
    const clientId = BASE_CLIENT_ID + (this.connectSeq++ % CLIENT_ID_ROTATION) * 10;
    this.ready = new Promise<void>((resolve, reject) => {
      const ib = new IBApi({ host: HOST, port: PORT, clientId });
      this.ib = ib;

      const timer = setTimeout(() => {
        reject(new Error(`IBKR connect timeout (${HOST}:${PORT})`));
        this.teardown();
      }, CONNECT_TIMEOUT_MS);

      // Ready only once the API handshake completes; the gateway can accept the
      // socket and then drop it (e.g. a client id still held by a dead connection).
      ib.once(EventName.nextValidId, () => { clearTimeout(timer); resolve(); });

      ib.on(EventName.error, (err: unknown, code: number, reqId: number) => {
        if (BENIGN_CODES.has(code)) return;
        // A dropped connection can leave its client id registered on the gateway.
        if (code === CLIENT_ID_IN_USE) {
          clearTimeout(timer);
          reject(new Error(CLIENT_ID_IN_USE_MESSAGE));
          this.teardown();
          return;
        }
        const message = `IBKR error ${code}: ${String(err).slice(0, 160)}`;
        // Route the error to whichever request owns reqId; else it's fatal-ish.
        const d = this.detailReqs.get(reqId);
        if (d) { clearTimeout(d.timer); this.detailReqs.delete(reqId); d.reject(new Error(message)); return; }
        const h = this.historyReqs.get(reqId);
        if (h) { clearTimeout(h.timer); this.historyReqs.delete(reqId); h.reject(new Error(message)); return; }
      });

      ib.on(EventName.contractDetails, (reqId: number, details: { contract: Contract }) => {
        this.detailReqs.get(reqId)?.contracts.push(details.contract);
      });
      ib.on(EventName.contractDetailsEnd, (reqId: number) => {
        const req = this.detailReqs.get(reqId);
        if (!req) return;
        clearTimeout(req.timer);
        this.detailReqs.delete(reqId);
        // For a FUT request IBKR returns every listed month; pick the nearest
        // non-expired one. For a CONTFUT request it returns the single resolved
        // continuous (active/most-liquid) contract — which may not carry a
        // month field — so fall back to the first contract when none match the
        // expiry filter, rather than failing.
        // An exchange-free lookup can also return IBKR's algo venue, which has no chart data.
        const listed = req.contracts.filter((c) => !NON_CHART_VENUES.has(String(c.exchange)));
        const candidates = listed.length ? listed : req.contracts;
        const future = candidates
          .filter((c) => c.lastTradeDateOrContractMonth && String(c.lastTradeDateOrContractMonth) >= req.referenceDate)
          .sort((a, b) => String(a.lastTradeDateOrContractMonth).localeCompare(String(b.lastTradeDateOrContractMonth)));
        const chosen = future[0] ?? candidates[0];
        if (!chosen) { req.reject(new Error('IBKR: no active contract')); return; }
        req.resolve(chosen);
      });

      ib.on(
        EventName.historicalData,
        (reqId: number, time: string, open: number, high: number, low: number, close: number, volume: number) => {
          const req = this.historyReqs.get(reqId);
          if (!req) return;
          if (String(time).startsWith('finished')) {
            clearTimeout(req.timer);
            this.historyReqs.delete(reqId);
            req.resolve(req.bars);
            return;
          }
          // Intraday bars come back as epoch seconds (formatDate=2); DAILY bars
          // come back as "YYYYMMDD" strings, so normalize both. IBKR sends -1 for
          // empty OHLC.
          if (open >= 0 && close >= 0) {
            req.bars.push({ time: parseBarTime(time), open, high, low, close, volume: volume >= 0 ? volume : 0 });
          }
        },
      );

      ib.on(EventName.disconnected, () => {
        clearTimeout(timer);
        reject(new Error('IBKR disconnected'));
        this.teardown();
      });
      ib.connect();
    });
    return this.ready;
  }

  private teardown() {
    for (const [, d] of this.detailReqs) { clearTimeout(d.timer); d.reject(new Error('IBKR disconnected')); }
    for (const [, h] of this.historyReqs) { clearTimeout(h.timer); h.reject(new Error('IBKR disconnected')); }
    this.detailReqs.clear();
    this.historyReqs.clear();
    try { this.ib?.disconnect(); } catch { /* ignore */ }
    this.ib = null;
    this.ready = null;
  }

  private takePacingSlot(interval?: string) {
    const now = Date.now();
    while (this.requestTimes.length && now - this.requestTimes[0] > PACING_WINDOW_MS) this.requestTimes.shift();
    const limit = isSmallBarInterval(interval) ? PACING_MAX_SMALL_BARS : PACING_MAX_LARGE_BARS;
    if (this.requestTimes.length >= limit) {
      throw new Error(`IBKR pacing guard: ${this.requestTimes.length} reqs in window (limit ${limit})`);
    }
    this.requestTimes.push(now);
  }

  /** One reqContractDetails round-trip for an IBKR contract description. */
  private async requestContractDetails(label: string, contract: Contract, referenceDate = nyDate()): Promise<Contract> {
    await this.connect();
    this.takePacingSlot();
    const reqId = this.nextReqId++;
    return new Promise<Contract>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.detailReqs.delete(reqId);
        reject(new Error(`IBKR contractDetails timeout for ${label}`));
      }, REQUEST_TIMEOUT_MS);
      this.detailReqs.set(reqId, { contracts: [], referenceDate, resolve, reject, timer });
      this.ib!.reqContractDetails(reqId, contract);
    });
  }

  private requestFuturesContract(root: string, secType: SecType): Promise<Contract> {
    return this.requestContractDetails(root, { ...ibkrContractSpecForRoot(root), secType });
  }

  /**
   * Resolve the contract to fetch bars from, cached per NY day (auto-rollover).
   *
   * Prefer the CONTINUOUS future (CONTFUT): IBKR maps it to the currently
   * active/most-liquid contract — the same one TWS charts by default — so
   * products whose nearest-expiry month is a thin serial/expiring contract
   * (gold, silver) return dense data instead of a near-empty chart. Fall back to
   * nearest-expiry FUT if CONTFUT is unavailable, so index futures (whose nearest
   * quarterly already IS the active contract) never regress.
   */
  private async qualifyActiveContract(root: string): Promise<Contract> {
    const today = nyDate();
    const cached = this.contractCache.get(root);
    if (cached && cached.day === today) return cached.contract;

    let contract: Contract;
    try {
      contract = await this.requestFuturesContract(root, SecType.CONTFUT);
    } catch {
      contract = await this.requestFuturesContract(root, SecType.FUT);
    }
    this.contractCache.set(root, { contract, day: today });
    return contract;
  }

  /** Resolve and cache a SMART-routed stock contract. */
  private async qualifyEquityContract(symbol: string): Promise<Contract> {
    const normalized = symbol.toUpperCase().trim();
    const cached = this.equityContractCache.get(normalized);
    if (cached) return cached;

    const contract = await this.requestContractDetails(normalized, ibkrEquityContractSpec(normalized));
    this.equityContractCache.set(normalized, contract);
    return contract;
  }

  private async qualifyFuturesContractForDate(symbol: string, dateStr: string): Promise<Contract> {
    const cacheKey = `${symbol.trim().toUpperCase()}|${dateStr}`;
    const cached = this.datedContractCache.get(cacheKey);
    if (cached) return cached;
    const spec = ibkrFuturesContractSpecForDate(symbol, dateStr);
    let contract: Contract;
    try {
      contract = await this.requestContractDetails(symbol, spec, dateStr);
    } catch (err) {
      if (!(err instanceof Error && NO_DEFINITION.test(err.message))) throw err;
      // A root missing from the routing tables defaults to CME; let IBKR find
      // the exchange that actually lists the contract instead.
      const lookup: Contract = {
        symbol: spec.symbol,
        secType: spec.secType,
        includeExpired: true,
        lastTradeDateOrContractMonth: spec.lastTradeDateOrContractMonth,
      };
      contract = await this.requestContractDetails(symbol, lookup, dateStr);
    }
    this.datedContractCache.set(cacheKey, contract);
    return contract;
  }

  private async fetchHistoricalCandles(
    contract: Contract,
    label: string,
    interval: string,
    endDateTime = '',
    durationOverride?: string,
  ): Promise<OHLCCandle[]> {
    const barSize = barSizeForInterval(interval);
    const duration = durationOverride ?? durationForInterval(interval);
    await this.connect();
    this.takePacingSlot(interval);
    const reqId = this.nextReqId++;
    const bars = await new Promise<OHLCCandle[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.historyReqs.delete(reqId);
        reject(new Error(`IBKR historicalData timeout for ${label} ${interval}`));
      }, HISTORY_TIMEOUT_MS);
      this.historyReqs.set(reqId, { bars: [], resolve, reject, timer });
      this.ib!.reqHistoricalData(reqId, contract, endDateTime, duration, barSize as BarSizeSetting, 'TRADES', 0, 2, false);
    });
    bars.sort((a, b) => a.time - b.time);
    return bars;
  }

  /**
   * Self-heal: a connect/request timeout, disconnect, or stuck socket otherwise
   * leaves a zombie connection (clientId registered but dead) that never
   * recovers without a manual restart — exactly what we hit after a gateway
   * re-auth. Drop it so the next call reconnects fresh. A request that failed
   * only because the socket was already dead is retried once on a new one. The
   * pacing guard is not a connection fault, so a healthy socket is left alone.
   */
  private async withConnection<T>(request: () => Promise<T>, attempt = 0): Promise<T> {
    try {
      return await request();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('pacing guard')) throw err;
      this.teardown();
      // Each reconnect uses the next client id, so a stale registration is skipped.
      const retryable = message === 'IBKR disconnected' || message === CLIENT_ID_IN_USE_MESSAGE;
      if (retryable && attempt < MAX_RECONNECT_ATTEMPTS) return this.withConnection(request, attempt + 1);
      throw err;
    }
  }

  async fetchRecentCandles(symbol: string, interval: string): Promise<OHLCCandle[]> {
    // Compute bar size first so an unsupported interval fails fast, before we
    // touch (and would then needlessly reset) a healthy connection.
    barSizeForInterval(interval);
    const root = futuresRoot(symbol);
    return this.withConnection(async () => {
      const contract = await this.qualifyActiveContract(root);
      return this.fetchHistoricalCandles(contract, root, interval);
    });
  }

  async fetchEquityCandles(symbol: string, interval: string): Promise<OHLCCandle[]> {
    // Validate before touching a healthy connection, matching the futures path.
    barSizeForInterval(interval);
    const normalized = symbol.toUpperCase().trim();
    return this.withConnection(async () => {
      const contract = await this.qualifyEquityContract(normalized);
      return this.fetchHistoricalCandles(contract, normalized, interval);
    });
  }

  async fetchFuturesCandlesForDate(symbol: string, interval: string, dateStr: string): Promise<OHLCCandle[]> {
    barSizeForInterval(interval);
    const endDateTime = ibkrEndOfDayUtc(dateStr);
    return this.withConnection(async () => {
      const contract = await this.qualifyFuturesContractForDate(symbol, dateStr);
      // IBKR counts futures sessions: 1 D ending at NY midnight can contain
      // only the next session's overnight bars. Fetch both sessions, then keep
      // the execution's calendar date so daytime fills have matching candles.
      const bars = await this.fetchHistoricalCandles(contract, symbol, interval, endDateTime, '2 D');
      return bars.filter((bar) => {
        const instant = new Date(bar.time * 1000);
        // IBKR daily bars carry a session date, parsed as UTC midnight.
        const day = interval === '1d'
          ? instant.toISOString().slice(0, 10).replaceAll('-', '')
          : nyDate(instant);
        return day === dateStr;
      });
    });
  }

  /**
   * Fetch a SPECIFIC trading day's bars (YYYYMMDD, exchange-local). Used by the
   * journal/replay chart, which must show the candles for a past trade date — not
   * the most recent session. Anchors reqHistoricalData's endDateTime to the end
   * of that ET day, expressed in UTC, so IBKR returns that day rather than "now".
   */
  async fetchEquityCandlesForDate(symbol: string, interval: string, dateStr: string): Promise<OHLCCandle[]> {
    barSizeForInterval(interval);
    const normalized = symbol.toUpperCase().trim();
    const endDateTime = ibkrEndOfDayUtc(dateStr);
    return this.withConnection(async () => {
      const contract = await this.qualifyEquityContract(normalized);
      return this.fetchHistoricalCandles(contract, normalized, interval, endDateTime, '1 D');
    });
  }
}

let singleton: IbkrClient | null = null;

/** Lazy shared client for the current process (scanner worker holds one socket). */
export function getIbkrClient(): IbkrClient {
  if (!singleton) singleton = new IbkrClient();
  return singleton;
}

/** True when the gateway is configured for this process. */
export function ibkrConfigured(): boolean {
  return Boolean(process.env.IBKR_GATEWAY_HOST) || process.env.IBKR_ENABLED === 'true';
}
