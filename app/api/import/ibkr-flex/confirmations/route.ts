import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { getFlexConnection } from '@/lib/ibkr-flex/repository';
import { syncIbkrFlexConnection } from '@/lib/ibkr-flex/sync';
import { syncConfirmations } from '@/lib/ibkr-flex/confirmations';

export async function POST(request: NextRequest) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) return NextResponse.json({}, { status: 401 });
  try {
    const imported = await syncConfirmations(session.user.id);
    // A local dev server may have no scheduler. The existing Activity claim
    // also protects against concurrent refreshes and scheduled runs.
    const connection = await getFlexConnection(session.user.id);
    if (connection?.confirmationQueryId && connection.status !== 'action_required' &&
        Date.parse(connection.nextSyncAt + 'Z') <= Date.now()) {
      const activity = await syncIbkrFlexConnection(session.user.id);
      return NextResponse.json({ imported, activity: activity.status });
    }
    return NextResponse.json({ imported });
  } catch {
    return NextResponse.json({ error: 'Confirmation sync failed. Check your IBKR query settings.' }, { status: 502 });
  }
}
