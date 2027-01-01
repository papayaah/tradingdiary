import { describe, expect, it } from 'vitest';
import { confirmationRange, parseConfirmations } from './confirmations';
import { buildJournalPayload } from './sync';
import { detectAndParseBroker } from '@/lib/import/registry';

const header = 'HEADER,CONF,ClientAccountID,TradeID,Symbol,Buy/Sell,Quantity,Price,Date/Time,TradeDate,Commission,Code,LevelOfDetail';
const row = 'DATA,CONF,U1,123,FCEF7,SELL,-1,8060.5,20261216;223100,20261217,-1.23,C;P,EXECUTION';

describe('IBKR dual feeds', () => {
  it('keeps the previous session across Manila midnight and year rollover', () => {
    expect(confirmationRange(new Date('2026-12-31T16:20:00Z'))).toEqual({
      from: '20261231', to: '20270101', next: '20270102',
    });
  });

  it('matches an overnight close even with different order IDs and corrected fees', async () => {
    const confirmation = buildJournalPayload(await parseConfirmations([header, row, row].join('\n')));
    const activity = await detectAndParseBroker({
      filename: 'activity.csv',
      content: 'ClientAccountID,TransactionID,TradeID,Symbol,Buy/Sell,Quantity,TradePrice,DateTime,TradeDate,IBCommission\nU1,999,123,FCEF7,SELL,-1,8060.5,20261216;223100,20261217,-1.24',
    });
    expect(confirmation.executions).toHaveLength(1);
    expect(confirmation.executions[0]).toMatchObject({
      tradeId: buildJournalPayload(activity!.transactions).executions[0].tradeId,
      side: 'SELLTOCLOSE', date: '20261216', tradeDate: '20261217', time: '22:31:00',
    });
  });

  it('keeps identical fills with distinct IDs or accounts', async () => {
    const result = buildJournalPayload(await parseConfirmations([
      header, row, row.replace('123', '124'), row.replace('U1', 'U2'),
    ].join('\n')));
    expect(new Set(result.executions.map(t => t.tradeId)).size).toBe(3);
  });

  it('refuses ambiguous fills without TradeID', async () => {
    const rows = await parseConfirmations([header, row.replace('123', '')].join('\n'));
    expect(() => buildJournalPayload(rows)).toThrow('TradeID');
  });
});
