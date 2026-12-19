import { openDB, type IDBPDatabase } from 'idb';
import type { TradingDiaryDB } from './schema';

let dbPromise: Promise<IDBPDatabase<TradingDiaryDB>> | null = null;

export function getDB(): Promise<IDBPDatabase<TradingDiaryDB>> {
  if (!dbPromise) {
    dbPromise = openDB<TradingDiaryDB>('tradingdiary', 10, {
      upgrade(db, oldVersion) {
        if (!db.objectStoreNames.contains('accounts')) {
          db.createObjectStore('accounts', { keyPath: 'accountId' });
        }

        if (!db.objectStoreNames.contains('transactions')) {
          const txStore = db.createObjectStore('transactions', { keyPath: 'tradeId' });
          txStore.createIndex('by-date', 'date');
          txStore.createIndex('by-symbol', 'symbol');
          txStore.createIndex('by-date-symbol', ['date', 'symbol']);
          txStore.createIndex('by-accountId', 'accountId');
        }

        if (!db.objectStoreNames.contains('positions')) {
          const posStore = db.createObjectStore('positions', {
            keyPath: 'id',
            autoIncrement: true,
          });
          posStore.createIndex('by-accountId', 'accountId');
          posStore.createIndex('by-symbol', 'symbol');
        }

        if (!db.objectStoreNames.contains('dailyNotes')) {
          db.createObjectStore('dailyNotes', { keyPath: ['date', 'accountId'] });
        }

        if (!db.objectStoreNames.contains('tradeAIReviews')) {
          // AI trade reviews — stored separately from human notes so they never clobber
          // user input. Indexed by tradeGroupId (now the flat-to-flat trade-group key).
          const reviewStore = db.createObjectStore('tradeAIReviews', { keyPath: 'id' });
          reviewStore.createIndex('by-tradeGroup', 'tradeGroupId');
        }

        if (oldVersion < 3 && db.objectStoreNames.contains('tradeNotes')) {
          db.deleteObjectStore('tradeNotes');
        }
        if (!db.objectStoreNames.contains('tradeNotes')) {
          db.createObjectStore('tradeNotes', { keyPath: 'tradeGroupKey' });
        }

        if (!db.objectStoreNames.contains('cashFlows')) {
          // Cash flows (deposits/withdrawals/interest/dividends/fees) — tracked
          // separately from trades so account equity isn't conflated with them.
          const cashStore = db.createObjectStore('cashFlows', { keyPath: 'id' });
          cashStore.createIndex('by-accountId', 'accountId');
        }

        if (!db.objectStoreNames.contains('tags')) {
          // Reusable categorized tags applied to trades.
          db.createObjectStore('tags', { keyPath: 'id' });
        }

        if (!db.objectStoreNames.contains('importBatches')) {
          // Import history — one record per import action, holding the exact
          // execution ids it created so a batch can be undone in isolation.
          const batchStore = db.createObjectStore('importBatches', { keyPath: 'id' });
          batchStore.createIndex('by-accountId', 'accountId');
        }

        if (!db.objectStoreNames.contains('strategies')) {
          // Reusable strategies / playbooks linked to trades.
          db.createObjectStore('strategies', { keyPath: 'id' });
        }

        // Summary rows and completion markers form one derived cache.
        if (oldVersion < 9 || !db.objectStoreNames.contains('daySummaries') ||
            !db.objectStoreNames.contains('daySummaryMeta')) {
          if (db.objectStoreNames.contains('daySummaryMeta')) db.deleteObjectStore('daySummaryMeta');
          if (db.objectStoreNames.contains('daySummaries')) db.deleteObjectStore('daySummaries');
          const summaryStore = db.createObjectStore('daySummaries', {
            keyPath: ['accountId', 'date'],
          });
          summaryStore.createIndex('by-accountId', 'accountId');
          db.createObjectStore('daySummaryMeta', { keyPath: 'accountId' });
        }
      },
      // This tab holds an older DB version and is blocking another tab that wants
      // to upgrade — release our connection so the upgrade can proceed instead of
      // hanging every DB operation across tabs.
      blocking() {
        console.warn('Trading Diary: closing DB connection so another tab can upgrade.');
        dbPromise?.then((db) => db.close()).catch(() => {});
        dbPromise = null;
      },
      // This tab cannot open because another tab holds an older version open.
      blocked() {
        console.warn('Trading Diary: database upgrade is blocked by another open tab — close other tabs to continue.');
      },
      // The connection was closed unexpectedly (e.g. by the block handler above).
      terminated() {
        dbPromise = null;
      },
    });
  }
  return dbPromise;
}
