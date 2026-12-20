'use client';

import { useEffect, useRef } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import PaperDayView from '@/components/journal/PaperDayView';
import { useAccount } from '@/contexts/AccountContext';

export default function JournalDayPage() {
  const params = useParams();
  const search = useSearchParams();
  const date = Array.isArray(params.date) ? params.date[0] : params.date ?? '';
  const account = search.get('account');
  const symbol = search.get('symbol');
  const { accounts, isLoading, selectedAccountId, setSelectedAccountId } = useAccount();
  const target = JSON.stringify([date, account, symbol]);
  const applied = useRef<string | null>(null);
  const available = !account || accounts.some(a => a.accountId === account);

  useEffect(() => {
    if (isLoading || !available || applied.current === target) return;
    applied.current = target;
    if (account && selectedAccountId !== account) setSelectedAccountId(account);
  }, [account, available, isLoading, selectedAccountId, setSelectedAccountId, target]);

  if (account && !isLoading && !available) return <p role="alert">This journal account is unavailable.</p>;
  if (account && account !== selectedAccountId && (isLoading || !selectedAccountId)) return null;
  return <PaperDayView key={target + selectedAccountId} dateParam={date}
    targetSymbol={!account || account === selectedAccountId ? symbol : null} />;
}
