import { checkDayReplay } from './replay-reconciliation';
import { aggregateByDay } from './aggregator';
import { buildReplay } from '../trade-replay/model';
import { describe, expect, it } from 'vitest';
import type { TransactionRecord } from '../db/schema';
import { boundary, campaignFills, campaigns, completedDayGroups, touchesDay } from './campaigns';

function fill(id: string, day: string, qty: number): TransactionRecord {
  return {
    accountId: 'a', symbol: 'NVDA', tradeId: id, date: day, time: '10:00:00',
    quantity: Math.abs(qty), side: qty > 0 ? 'BUYTOOPEN' : 'SELLTOCLOSE',
    price: 10, totalValue: Math.abs(qty) * 10, commission: Math.abs(qty) / 10,
    currency: 'USD', companyName: 'Nvidia', orderType: 'MKT', exchanges: 'NASDAQ',
    multiplier: 1, feeMultiplier: 1,
  };
}

describe('journal campaigns', () => {
  const history = [fill('1', '20261216', 10), fill('2', '20261217', -4),
    fill('3', '20261218', -6), fill('4', '20261218', 2)];
  it('finds the same ordered fills from every day and separates reentry', () => {
    const groups = campaigns([...history].reverse(), []);
    for (const day of ['20261216', '20261217', '20261218']) {
      expect(campaignFills(groups.find(g => touchesDay(g, day))!)).toEqual(history.slice(0, 3));
    }
    expect(groups.filter(g => touchesDay(g, '20261218'))).toHaveLength(2);
    expect(groups[1][0].isOpen).toBe(true);
    expect(campaignFills(campaigns(history, [boundary(groups[0][0], groups[1][0])])[0])).toEqual(history);
  });

  it('anchors overnight executions to the broker day', () => {
    const [group] = campaigns([{ ...history[0], tradeDate: '20261217' }], []);
    expect(touchesDay(group, '20261216')).toBe(false);
    expect(touchesDay(group, '20261217')).toBe(true);
  });

  it('splits reversal amounts and exports the original once when linked', () => {
    const reversal = fill('2', '20261217', -15);
    const [long, short] = campaigns([history[0], reversal], []);
    expect(campaignFills(long)[1]).toMatchObject({ quantity: 10, totalValue: 100, commission: 1 });
    expect(campaignFills(short)[0]).toMatchObject({ quantity: 5, totalValue: 50, commission: 0.5 });
    expect(campaignFills([...long, ...short])).toEqual([history[0], reversal]);
  });
});

it('isolates a balanced day from an unmatched historic closing sale', () => {
  const groups = campaigns([
    fill('1', '20260924', -440),
    fill('2', '20261217', 200), fill('3', '20261217', 800),
    fill('4', '20261217', -1000),
  ], []);
  const matches = groups.filter(g => touchesDay(g, '20261217'));
  expect(matches).toHaveLength(1);
  expect(matches[0][0]).toMatchObject({ openedDate:'20261217', closedDate:'20261217', side:'LONG', executions:3 });
});

it('preserves a real short across a long gap', () => {
  const groups = campaigns([
    { ...fill('1', '20260924', -440), side:'SELLTOOPEN' },
    { ...fill('2', '20261217', 440), side:'BUYTOCLOSE' },
  ], []);
  expect(groups).toHaveLength(1);
  expect(groups[0][0]).toMatchObject({ openedDate:'20260924', closedDate:'20261217', side:'SHORT' });
});

it('replays all closed trades on the broker day, including the prior evening', () => {
  const day = '20261218';
  const rows = [384.56, -25.44, 189.56].flatMap((pnl, i) => {
    const date = i ? day : '20261217';
    return [{ ...fill(String(i*2),date,1), tradeDate:day },
      { ...fill(String(i*2+1),date,-1), tradeDate:day, realizedPnL:pnl }];
  });
  const groups = completedDayGroups(campaigns(rows, []), day);
  expect(groups).toHaveLength(3);
  expect(buildReplay(groups).points.at(-1)?.net).toBeCloseTo(548.68);
  expect(completedDayGroups(campaigns([fill('1','20261217',1), fill('2',day,-1)], []), day)).toEqual([]);
});

it('checks the complete day before allowing single-trade or daily replays', () => {
  const day = '20261217';
  const history = [fill('1', day, 10), fill('2', day, -10), fill('3', day, 5), fill('4', day, -5)];
  const row = aggregateByDay(history)[0].trades[0];
  const groups = completedDayGroups(campaigns(history, []), day);
  expect(checkDayReplay(row, groups)).toBe('matched');
  expect(checkDayReplay(row, groups.slice(0, 1))).toBe('coverage');
  expect(checkDayReplay({ ...row, transactionIds: ['wrong'] }, groups)).toBe('coverage');
  expect(checkDayReplay({ ...row, isOpen: true }, groups)).toBe('position');
  expect(checkDayReplay({ ...row, netPnL: row.netPnL + 1 }, groups)).toBe('pnl');
  expect(checkDayReplay({ ...row, nativeNetPnL: row.nativeNetPnL! + 1 }, groups)).toBe('pnl');
  expect(checkDayReplay(row, [])).toBe('not-comparable');
});
