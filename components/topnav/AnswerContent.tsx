'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { LoaderCircle, Sparkles } from 'lucide-react';
import { useJournalAI } from '@/contexts/JournalAIContext';

function renderInline(text: string, keyBase: string): ReactNode[] {
  // Split on ** … ** for bold; odd segments are emphasized.
  return text.split(/\*\*/).map((part, i) =>
    i % 2 === 1 ? <strong key={`${keyBase}-b${i}`}>{part}</strong> : <span key={`${keyBase}-t${i}`}>{part}</span>,
  );
}

/** Minimal markdown: paragraphs, `*`/`-` bullet lists, and **bold** inline. */
function SimpleMarkdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  let list: string[] = [];
  let key = 0;

  const flushList = () => {
    if (!list.length) return;
    const items = list;
    list = [];
    const id = key++;
    blocks.push(
      <ul key={`ul${id}`} className="my-2 list-disc space-y-1 pl-5">
        {items.map((item, i) => (
          <li key={i}>{renderInline(item, `ul${id}-${i}`)}</li>
        ))}
      </ul>,
    );
  };

  for (const rawLine of text.split('\n')) {
    const line = rawLine.trimEnd();
    const bullet = line.match(/^\s*[*-]\s+(.*)$/);
    if (bullet) {
      list.push(bullet[1]);
      continue;
    }
    flushList();
    if (line.trim() === '') continue;
    const id = key++;
    blocks.push(
      <p key={`p${id}`} className="my-2 leading-relaxed">
        {renderInline(line, `p${id}`)}
      </p>,
    );
  }
  flushList();

  return <div className="text-[14.5px] text-ink">{blocks}</div>;
}

/** The AI answer body (loading / answer / error), shared by the dropdown and the
 * floating panel so they render identically. */
export default function AnswerContent() {
  const { status, question, answer, error, history, followUp } = useJournalAI();
  const [draft, setDraft] = useState('');
  const latest = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (history.length) latest.current?.scrollIntoView({ block: 'nearest' });
  }, [history.length, status]);

  return (
    <>
      {history.map((turn, index) => (
        <div key={index} className="mb-4 border-b border-card-border pb-3">
          <p className="text-sm text-muted">{turn.question}</p>
          <SimpleMarkdown text={turn.answer} />
        </div>
      ))}
      <div ref={latest}>
        <p className="mb-2 text-sm text-muted">{question}</p>
        {status === 'loading' && (
          <div role="status" className="flex items-center gap-2 text-sm text-muted">
            <LoaderCircle size={16} className="animate-spin" /> Reading your trades…
          </div>
        )}
        {status === 'answer' && answer && (
          <>
            <SimpleMarkdown text={answer.answer} />
            <div className="mt-3 flex items-center gap-1.5 text-xs text-muted">
              <Sparkles size={13} className="text-profit" /> Grounded on your real trades
            </div>
          </>
        )}
        {status === 'error' && <div role="alert" className="text-sm text-loss">{error}</div>}
        <form
          className="mt-4 flex gap-2 border-t border-card-border pt-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!draft.trim() || status === 'loading') return;
            followUp(draft);
            setDraft('');
          }}
        >
          <input
            aria-label="Ask a follow-up"
            placeholder="Ask a follow-up…"
            value={draft}
            maxLength={2000}
            onChange={(event) => setDraft(event.target.value)}
            className="min-w-0 flex-1 rounded-md border border-card-border bg-background px-2 py-1.5 text-sm text-foreground"
          />
          <button type="submit" disabled={!draft.trim() || status === 'loading'} className="rounded-md border border-card-border px-2 py-1.5 text-sm text-foreground disabled:opacity-50">
            Send
          </button>
        </form>
      </div>
    </>
  );
}
