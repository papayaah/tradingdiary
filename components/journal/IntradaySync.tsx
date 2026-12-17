'use client';

import { useEffect, useEffectEvent, useState } from 'react';
import { useJournalSync } from './JournalSyncProvider';
import { fetchFlexConnection } from '@/lib/ibkr-flex/client-sync';
import { authClient } from '@/lib/auth-client';

export default function IntradaySync() {
  const { data: session } = authClient.useSession();
  const userId = session?.user.id;
  const { syncNow } = useJournalSync();
  const refreshJournal = useEffectEvent(() => syncNow());
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!userId) return;
    let active = true;
    let busy = false;
    async function refresh() {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const connection = await fetchFlexConnection();
        if (!active || !connection?.confirmationQueryId) return;
        const response = await fetch('/api/import/ibkr-flex/confirmations', { method: 'POST' });
        if (!active) return;
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (!active) return;
        setMessage(result.activity === 'error' || result.activity === 'action_required'
          ? 'Activity sync failed. Intraday fills are still preliminary.'
          : 'Intraday fills are preliminary until Activity syncs.');
        refreshJournal();
      } catch {
        if (active) setMessage('Intraday sync unavailable. Check IBKR settings.');
      } finally {
        busy = false;
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 300_000);
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [userId]);
  return userId && message ? <p role="status" className="text-center text-xs text-muted py-1">{message}</p> : null;
}
