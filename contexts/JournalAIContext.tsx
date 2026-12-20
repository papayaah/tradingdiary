'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { authClient } from '@/lib/auth-client';
import { useAccount } from '@/contexts/AccountContext';
import { useAIManagementContextOptional } from '@/packages/ai-connect/src/components';
import type { JournalAssistantResponse } from '@/lib/ai/journal-assistant-contract';
import type { LLMProvider } from '@/packages/ai-connect/src/types';

const DRAFT_KEY = 'tradingdiary:assistant-draft';

type Status = 'idle' | 'loading' | 'answer' | 'error';

interface JournalAIState {
  status: Status;
  question: string;
  answer: JournalAssistantResponse | null;
  error: string;
  // True while the search dropdown is open and showing the answer inline. The
  // floating panel only appears once this goes false (the user navigated away).
  minimized: boolean;
  setMinimized: (value: boolean) => void;
  dropdownOpen: boolean;
  setDropdownOpen: (open: boolean) => void;
  ask: (question: string) => void;
  dismiss: () => void;
  history: JournalTurn[];
  followUp: (question: string) => void;
}

type JournalTurn = { question: string; answer: string };

const JournalAIContext = createContext<JournalAIState | null>(null);

/**
 * Holds the journal-assistant question/answer so the result lives in a floating
 * panel independent of the search dropdown — a ~10s answer survives clicking
 * away, and dismisses only on its own close. Reuses the real
 * `/api/ai/journal-assistant` endpoint.
 */
export function JournalAIProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { data: session, isPending } = authClient.useSession();
  const { selectedAccountId } = useAccount();
  const aiContext = useAIManagementContextOptional();

  const scope = JSON.stringify([session?.user.id, selectedAccountId]);
  const [threadScope, setThreadScope] = useState(scope);
  const [history, setHistory] = useState<JournalTurn[]>([]);
  const [status, setStatus] = useState<Status>('idle');
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<JournalAssistantResponse | null>(null);
  const [error, setError] = useState('');
  const [minimized, setMinimized] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);

  const request = useRef<AbortController | null>(null);

  useEffect(() => () => request.current?.abort(), [scope]);

  const signedIn = Boolean(session?.user);

  const resetThread = useCallback(() => {
    setMinimized(false);
    setHistory([]);
    setStatus('idle');
    setAnswer(null);
    setError('');
    setQuestion('');
  }, []);

  if (!isPending && threadScope !== scope) {
    setThreadScope(scope);
    resetThread();
  }

  const dismiss = useCallback(() => {
    request.current?.abort();
    resetThread();
  }, [resetThread]);

  const ask = useCallback(async (raw: string, followUp = false) => {
    const content = raw.trim();
    // One question at a time — a second request while loading would burn another
    // credit for no benefit.
    if (!content || isPending || status === 'loading') return;
    if (!signedIn) {
      sessionStorage.setItem(DRAFT_KEY, content);
      router.push(`/login?returnTo=${encodeURIComponent(pathname || '/calendar')}`);
      return;
    }

    const previous = followUp
      ? answer ? [...history, { question, answer: answer.answer }] : history
      : [];
    setHistory(previous);
    setQuestion(content);
    setAnswer(null);
    setError('');
    setMinimized(false);
    setStatus('loading');

    const controller = new AbortController();
    request.current = controller;
    const config = aiContext?.config;
    // Local development uses the Gemini key configured on the dev server.
    const custom = process.env.NODE_ENV !== 'development' && config?.type === 'custom-llm'
      ? config.customLLM
      : undefined;
    try {
      const response = await fetch('/api/ai/journal-assistant', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(custom?.apiKey ? { 'x-api-key': custom.apiKey } : {}),
          ...(custom?.provider ? { 'x-provider': custom.provider } : {}),
          ...(custom?.model ? { 'x-model': custom.model } : {}),
        },
        body: JSON.stringify({
          messages: [
            ...previous.slice(-4).flatMap(turn => [
              { role: 'user', content: turn.question },
              { role: 'assistant', content: turn.answer.slice(0, 2_000) },
            ]),
            { role: 'user', content },
          ],
          selectedAccountId,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
      });
      const body = (await response.json().catch(() => ({}))) as Partial<JournalAssistantResponse> & {
        error?: string;
        code?: string;
      };
      if (controller.signal.aborted) return;
      if (response.status === 401 && body.code === 'AI_AUTHENTICATION_REQUIRED') {
        sessionStorage.setItem(DRAFT_KEY, content);
        router.push(`/login?returnTo=${encodeURIComponent(pathname || '/calendar')}`);
        return;
      }
      if (!response.ok || !body.answer || !body.grounding) {
        throw new Error(body.error || 'The journal assistant could not answer that question.');
      }
      const assistantResponse = body as JournalAssistantResponse;
      setAnswer(assistantResponse);
      setStatus('answer');
      if (assistantResponse.usage && aiContext?.recordUsage) {
        aiContext.recordUsage(assistantResponse.provider as LLMProvider, assistantResponse.model, {
          inputTokens: assistantResponse.usage.promptTokens,
          outputTokens: assistantResponse.usage.completionTokens,
          totalTokens: assistantResponse.usage.totalTokens,
        });
      }
    } catch (caught) {
      if (controller.signal.aborted) return;
      setError(caught instanceof Error ? caught.message : 'The journal assistant is unavailable.');
      setStatus('error');
    }
  }, [isPending, status, signedIn, router, pathname, aiContext, selectedAccountId, answer, history, question]);

  // After a sign-in redirect, answer the question that was saved before leaving.
  useEffect(() => {
    if (!signedIn) return;
    const draft = sessionStorage.getItem(DRAFT_KEY);
    if (draft) {
      sessionStorage.removeItem(DRAFT_KEY);
      void ask(draft);
    }
  }, [signedIn, ask]);

  return (
    <JournalAIContext.Provider value={{ minimized, setMinimized, status, question, answer, error, dropdownOpen, setDropdownOpen, ask, dismiss, history, followUp: (content) => void ask(content, true) }}>
      {children}
    </JournalAIContext.Provider>
  );
}

export function useJournalAI() {
  const ctx = useContext(JournalAIContext);
  if (!ctx) throw new Error('useJournalAI must be used within a JournalAIProvider');
  return ctx;
}
