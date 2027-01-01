import { describe, expect, it } from 'vitest';
import { chartSymbol, expiredFuturesContracts, futuresContractKey, futuresHistoryExpired, parseFuturesSymbol } from './futures-symbol';

describe('broker futures symbols', () => {
  it.each([
    ['FDXM 20261218 M', 'FDXM', '20261218'],
    ['FDXM 20260918 M', 'FDXM', '20260918'],
    ['MINZ6', 'MIN', '202612'],
    ['FCEV6', 'FCE', '202610'],
    ['MNQZ26', 'MNQ', '202612'],
    ['M2KU6', 'M2K', '202609'],
  ])('preserves the expiry of %s', (symbol, root, contractMonth) => {
    expect(parseFuturesSymbol(symbol, '20261009')).toEqual({ root, contractMonth, hasFuturesNotation: true });
  });

  it('resolves a one-digit year relative to the historical trade date', () => {
    expect(parseFuturesSymbol('MNQZ9', '20190501').contractMonth).toBe('201912');
  });

  it.each(['MNQ=F', '/MNQ', 'MNQ.C.0'])('keeps %s continuous without inventing an expiry', (symbol) => {
    expect(parseFuturesSymbol(symbol)).toEqual({ root: 'MNQ', hasFuturesNotation: true });
  });

  it('does not classify normal stock symbols as futures', () => {
    expect(parseFuturesSymbol(' aapl ')).toEqual({ root: 'AAPL', hasFuturesNotation: false });
  });
});

describe('chartSymbol', () => {
  it('charts an opaque exchange code by the contract IBKR describes', () => {
    expect(chartSymbol('017H', 'K200 11MAR27')).toBe('K200H27');
    expect(chartSymbol('162030019', 'N225M 12MAR27')).toBe('N225MH27');
    expect(parseFuturesSymbol(chartSymbol('162030019', 'N225M 12MAR27'), '20261223')).toEqual({
      root: 'N225M',
      contractMonth: '202703',
      hasFuturesNotation: true,
    });
  });

  it('leaves recognizable futures and stocks unchanged', () => {
    expect(chartSymbol('MNQH7', 'MNQ 19MAR27')).toBe('MNQH7');
    expect(chartSymbol('AAPL', 'APPLE INC')).toBe('AAPL');
    expect(chartSymbol('IREN')).toBe('IREN');
  });
});

describe('futures history', () => {
  it('reads dated contract codes from the description', () => {
    expect(chartSymbol('MHI', 'MHIQ6 · 28AUG26')).toBe('MHIQ6');
  });

  it('keys contracts by root and month', () => {
    expect(futuresContractKey('N225MH27', '20261223')).toBe('N225M:202703');
    expect(futuresContractKey('K200 20270311')).toBe('K200:202703');
    expect(futuresContractKey('MNQ=F')).toBeNull();
    expect(futuresContractKey('AAPL')).toBeNull();
  });

  it('marks contracts past IBKR history as expired', () => {
    const now = new Date('2026-12-25T00:00:00Z');
    expect(futuresHistoryExpired('MNQ:202503', now)).toBe(false);
    expect(futuresHistoryExpired('MNQ:202409', now)).toBe(true);
    expect(futuresHistoryExpired('MNQ:202003', now)).toBe(true);
  });

  it('lists distinct contracts that are past IBKR history', () => {
    const now = new Date('2026-12-25T00:00:00Z');
    expect(expiredFuturesContracts([
      { symbol: 'MNQH0', companyName: 'MNQ 20MAR20', date: '20200210' },
      { symbol: 'MNQH0', companyName: 'MNQ 20MAR20', date: '20200211' },
      { symbol: 'MNQH7', companyName: 'MNQ 19MAR27', date: '20261224' },
      { symbol: 'AAPL', companyName: 'APPLE INC', date: '20200210' },
    ], now)).toEqual(['MNQ:202003']);
  });
});

describe('chartSymbol across IBKR description shapes', () => {
  it.each([
    ['017H', 'K200 11MAR27', 'K200H27'],
    ['162030019', 'N225M 12MAR27', 'N225MH27'],
    ['MHI', 'MHIQ6 · 28AUG26', 'MHIQ6'],
    ['1OZG7', '1OZ FEB27', '1OZG7'],
    ['1OZZ6', '1OZ DEC26', '1OZZ6'],
    ['N225M', '161090019 · 11SEP26', 'N225MU26'],
    ['DAX', 'FDXM 20260918 M · 18SEP26', 'FDXMU26'],
    ['MHGH7', 'MHG MAR27', 'MHGH7'],
    ['MCAF7', 'MCA 18JAN27', 'MCAF7'],
  ])('%s / %s → %s', (symbol, description, expected) => {
    expect(chartSymbol(symbol, description)).toBe(expected);
    expect(futuresContractKey(chartSymbol(symbol, description), '20261224')).not.toBeNull();
  });

  it.each([
    ['AAPL', 'APPLE INC'],
    ['SEA', 'SEA LTD-ADR'],
    ['1810', 'XIAOMI CORP-CLASS B'],
    ['0700.HK', 'TENCENT HOLDINGS'],
    ['912797RS8', 'B 09/03/26'],
    ['AUD.HKD', 'AUD.HKD'],
    ['SOXL', 'DIREX DAIL SEMI BU 3X ET-USD'],
  ])('leaves %s (%s) as a non-futures symbol', (symbol, description) => {
    expect(chartSymbol(symbol, description)).toBe(symbol);
    expect(futuresContractKey(chartSymbol(symbol, description), '20261224')).toBeNull();
  });
});

