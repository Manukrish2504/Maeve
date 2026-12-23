import * as React from 'react';
import { ArrowUp, Check, Copy } from 'lucide-react';
import { Conversation, ConversationContent, ScrollToBottom } from '@/components/ui/transcript';
import { Link, Markdown, MaeveLogo } from '@/components/common';
import { DocIcon, KIND_LABEL } from '@/components/Documents';
import { cn } from '@/lib/utils';
import { ago } from '@/lib/format';

export type ChatMessage = { id: string; question: string; answer: string; t: number; asker?: string; docs?: { id: string; title: string; kind: 'doc' | 'sheet' | 'board'; href: string }[] };

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = React.useState(false);
  return (
    <button type="button" aria-label="Copy" title="Copy"
      onClick={() => navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1200); })}
      className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground [&_svg]:size-3.5">
      {done ? <Check /> : <Copy />}
    </button>
  );
}

function UserTurn({ text, asker }: { text: string; asker?: string }) {
  return (
    <div data-slot="message" data-role="user" className="flex flex-col items-end gap-1">
      {asker && asker !== 'You' && <span className="px-1 text-xs text-muted-foreground">{asker} · in the call</span>}
      <div className="max-w-[85%] rounded-2xl rounded-br-md bg-muted px-4 py-2.5 text-[0.9375rem] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
        {text}
      </div>
    </div>
  );
}

function MaeveTurn({ text, t, docs }: { text: string; t: number; docs?: ChatMessage['docs'] }) {
  return (
    <div data-slot="message" data-role="assistant" className="group flex gap-3">
      <MaeveLogo className="mt-1 size-5" />
      <div className="min-w-0 flex-1">
        <Markdown className="text-[0.9375rem]">{text}</Markdown>
        {!!docs?.length && (
          <div className="mt-3 flex flex-wrap gap-2">
            {docs.map((d) => (
              <Link key={d.id} to={d.href} className="flex items-center gap-2 rounded-xl border bg-card px-3 py-2 text-sm shadow-sm transition-colors hover:border-clay/40">
                <DocIcon kind={d.kind} className="size-4 text-clay" />
                <span className="max-w-60 truncate font-medium">{d.title}</span>
                <span className="text-xs text-muted-foreground">{KIND_LABEL[d.kind]}</span>
              </Link>
            ))}
          </div>
        )}
        <div className="mt-1 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
          <CopyButton text={text} />
          <span className="text-xs text-muted-foreground">{ago(t)}</span>
        </div>
      </div>
    </div>
  );
}

function Thinking() {
  return (
    <div className="flex items-center gap-3" aria-live="polite">
      <MaeveLogo className="size-5" thinking />
      <span className="bg-[linear-gradient(90deg,var(--muted-foreground)_30%,var(--foreground)_50%,var(--muted-foreground)_70%)] bg-[length:200%_100%] bg-clip-text text-sm text-transparent animate-[shimmer_1.6s_linear_infinite]">
        Thinking…
      </span>
    </div>
  );
}

/** A Maeve-style chat: thread of turns, suggestions when empty, composer pinned at the bottom. */
export function ChatThread({ messages, onSend, greeting, suggestions, placeholder, hint, className }: {
  messages: ChatMessage[];
  onSend: (text: string) => Promise<unknown>;
  greeting: string;
  suggestions: string[];
  placeholder: string;
  hint?: string;
  className?: string;
}) {
  const [draft, setDraft] = React.useState('');
  const [pending, setPending] = React.useState<string | null>(null);
  const [error, setError] = React.useState('');
  const box = React.useRef<HTMLTextAreaElement>(null);

  const send = async (text: string) => {
    const q = text.trim();
    if (!q || pending) return;
    setPending(q); setDraft(''); setError('');
    try { await onSend(q); } catch (e) { setError((e as Error).message || 'Something went wrong. Try again.'); setDraft(q); }
    finally { setPending(null); box.current?.focus(); }
  };

  // Grow the composer with its text, up to ~8 lines.
  React.useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [draft]);

  const empty = !messages.length && !pending;
  const composer = (
    <div className="mx-auto w-full max-w-[720px] px-4 sm:px-6">
      {error && <p className="mb-2 text-sm text-destructive">{error}</p>}
      <form
        onSubmit={(e) => { e.preventDefault(); send(draft); }}
        className="rounded-2xl border bg-card p-2.5 text-left shadow-[0_1px_2px_rgb(0_0_0/0.04),0_4px_16px_-4px_rgb(0_0_0/0.08)] transition-colors focus-within:border-clay/50"
      >
        <textarea
          ref={box} rows={empty ? 2 : 1} value={draft} placeholder={placeholder} aria-label="Message Maeve" autoFocus={empty}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(draft); } }}
          className="block max-h-[200px] w-full resize-none bg-transparent px-2 py-1.5 text-[0.9375rem] outline-none placeholder:text-muted-foreground"
        />
        <div className="flex items-center justify-between gap-2 pl-2">
          <span className="truncate text-xs text-muted-foreground">{hint}</span>
          <button type="submit" disabled={!draft.trim() || !!pending} aria-label="Send"
            className="grid size-8 shrink-0 place-items-center rounded-lg bg-clay text-white transition-[opacity,transform] hover:opacity-90 active:scale-95 disabled:opacity-35 [&_svg]:size-4">
            <ArrowUp strokeWidth={2.25} />
          </button>
        </div>
      </form>
    </div>
  );

  if (empty) {
    return (
      <div className={cn('flex min-h-0 flex-col items-center justify-center gap-6 py-10 text-center', className)}>
        <div className="flex items-center gap-3">
          <MaeveLogo className="size-12" />
          <h2 className="font-serif text-3xl font-medium tracking-tight">{greeting}</h2>
        </div>
        {composer}
        <div className="flex max-w-xl flex-wrap justify-center gap-2 px-4">
          {suggestions.map((s) => (
            <button key={s} type="button" onClick={() => send(s)}
              className="rounded-full border bg-card px-3.5 py-1.5 text-sm text-muted-foreground transition-colors hover:border-clay/40 hover:text-foreground">
              {s}
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className={cn('flex min-h-0 flex-col', className)}>
      <Conversation className="flex-1">
        <ConversationContent label="Chat with Maeve" className="gap-7 pt-6">
          {messages.map((m) => (
            <React.Fragment key={m.id}>
              <UserTurn text={m.question} asker={m.asker} />
              <MaeveTurn text={m.answer} t={m.t} docs={m.docs} />
            </React.Fragment>
          ))}
          {pending && (<><UserTurn text={pending} /><Thinking /></>)}
        </ConversationContent>
        <ScrollToBottom />
      </Conversation>
      <div className="pb-4">{composer}
        <p className="mt-2 text-center text-[11px] text-muted-foreground">Maeve can make mistakes. Check important details.</p>
      </div>
    </div>
  );
}
