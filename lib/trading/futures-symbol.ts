export interface ParsedFuturesSymbol {
  root: string;
  contractMonth?: string;
  hasFuturesNotation: boolean;
}

const MONTH_CODES = 'FGHJKMNQUVXZ';
const DATED_CONTRACT = /^((?=[0-9]*[A-Z])[A-Z0-9]{1,6}?)([FGHJKMNQUVXZ])(\d{1,2})$/;
const IBKR_LOCAL_CONTRACT = /^([A-Z][A-Z0-9]{0,5})\s+(\d{8})(?:\s+[A-Z0-9]+)?$/;

/** Read the broker's contract identity without discarding its expiry. */
export function parseFuturesSymbol(rawSymbol: string, referenceDate?: string): ParsedFuturesSymbol {
  let symbol = rawSymbol.trim().toUpperCase();
  const localContract = symbol.match(IBKR_LOCAL_CONTRACT);
  if (localContract) {
    return { root: localContract[1], contractMonth: localContract[2], hasFuturesNotation: true };
  }

  const hasFuturesNotation = symbol.startsWith('/') || symbol.endsWith('=F') || symbol.includes('.C.0');
  if (symbol.startsWith('/')) symbol = symbol.slice(1);
  symbol = symbol.replace(/=F$/, '').replace(/\.C\.0.*$/, '');
  const datedContract = symbol.match(DATED_CONTRACT);
  if (!datedContract) return { root: symbol, hasFuturesNotation };

  // One-digit years are relative to the trade's date, rather than today's
  // front month, so an old imported contract retains its original identity.
  const referenceYear = referenceDate && /^\d{8}$/.test(referenceDate)
    ? Number(referenceDate.slice(0, 4))
    : new Date().getUTCFullYear();
  const yearDigits = datedContract[3];
  const cycle = yearDigits.length === 1 ? 10 : 100;
  const baseYear = Math.floor(referenceYear / cycle) * cycle + Number(yearDigits);
  const year = [baseYear - cycle, baseYear, baseYear + cycle]
    .sort((a, b) => Math.abs(a - referenceYear) - Math.abs(b - referenceYear))[0];
  const month = String(MONTH_CODES.indexOf(datedContract[2]) + 1).padStart(2, '0');
  return {
    root: datedContract[1],
    contractMonth: `${year}${month}`,
    hasFuturesNotation: true,
  };
}

const MONTH_NAMES = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const ROOT = '[A-Z0-9]*[A-Z][A-Z0-9]*';
const DESCRIBED_DAY = new RegExp(`^(${ROOT})\\s+\\d{2}([A-Z]{3})(\\d{2})$`); // K200 11MAR27
const DESCRIBED_MONTH = new RegExp(`^(${ROOT})\\s+([A-Z]{3})(\\d{2})$`); // 1OZ FEB27
const TRAILING_DAY = /\b\d{2}([A-Z]{3})(\d{2})$/; // 161090019 · 11SEP26
const BARE_ROOT = new RegExp(`^${ROOT}$`);

function contractCode(root: string, monthName: string, year: string): string | null {
  const month = MONTH_NAMES.indexOf(monthName);
  return month < 0 ? null : `${root}${MONTH_CODES[month]}${year}`;
}

/**
 * Symbol to request chart bars for. IBKR reports some futures by an opaque local
 * code ("017H", "162030019") or a bare root, but its description names the
 * contract in one of a few shapes. Contracts are requested by month: a described
 * day can be settlement rather than IBKR's last trade date.
 */
export function chartSymbol(symbol: string, companyName?: string): string {
  const raw = symbol.trim().toUpperCase();
  if (parseFuturesSymbol(raw).hasFuturesNotation) return symbol;
  const description = (companyName ?? '').trim().toUpperCase();
  const lead = description.split(/\s*·\s*/)[0];
  const firstToken = lead.split(/\s+/)[0];

  // "MHIQ6 · 28AUG26": a dated contract code.
  if (DATED_CONTRACT.test(firstToken) && parseFuturesSymbol(firstToken).hasFuturesNotation) return firstToken;
  // "FDXM 20260918 M · 18SEP26": IBKR's local contract name.
  const local = parseFuturesSymbol(lead.split(/\s+/).slice(0, 2).join(' '));
  if (local.hasFuturesNotation && local.contractMonth) {
    const month = Number(local.contractMonth.slice(4, 6));
    return `${local.root}${MONTH_CODES[month - 1]}${local.contractMonth.slice(2, 4)}`;
  }
  const described = description.match(DESCRIBED_DAY) ?? description.match(DESCRIBED_MONTH);
  if (described) return contractCode(described[1], described[2], described[3]) ?? symbol;
  // "N225M" with "161090019 · 11SEP26": the symbol is the root, the description dates it.
  const trailing = description.match(TRAILING_DAY);
  if (trailing && BARE_ROOT.test(raw) && description.includes('·')) {
    return contractCode(raw, trailing[1], trailing[2]) ?? symbol;
  }
  return symbol;
}

// IBKR serves expired futures for roughly two years; allow a little slack before giving up.
const HISTORY_MONTHS = 26;

/** Stable storage key for a dated futures contract ("N225M:202703"), or null. */
export function futuresContractKey(symbol: string, referenceDate?: string): string | null {
  const { root, contractMonth, hasFuturesNotation } = parseFuturesSymbol(symbol, referenceDate);
  if (!hasFuturesNotation || !contractMonth) return null;
  return `${root}:${contractMonth.slice(0, 6)}`;
}

/** True when a contract expired too long ago for IBKR to still serve its bars. */
export function futuresHistoryExpired(contractKey: string, now = new Date()): boolean {
  const month = contractKey.split(':')[1];
  if (!/^\d{6}$/.test(month)) return false;
  const expiry = Number(month.slice(0, 4)) * 12 + Number(month.slice(4, 6)) - 1;
  const today = now.getUTCFullYear() * 12 + now.getUTCMonth();
  return today - expiry > HISTORY_MONTHS;
}

/** Distinct traded contracts whose bars IBKR no longer serves. */
export function expiredFuturesContracts(
  fills: readonly { symbol: string; companyName?: string; date: string }[],
  now = new Date(),
): string[] {
  const expired = new Set<string>();
  for (const fill of fills) {
    const contract = futuresContractKey(chartSymbol(fill.symbol, fill.companyName), fill.date);
    if (contract && futuresHistoryExpired(contract, now)) expired.add(contract);
  }
  return [...expired];
}
