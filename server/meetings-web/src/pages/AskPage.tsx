import * as React from 'react';
import { api, type AskEntry } from '@/api';
import { ChatThread } from '@/components/ChatThread';
import { ConfirmDelete } from '@/components/common';

export function AskPage() {
  const [log, setLog] = React.useState<AskEntry[] | null>(null);
  React.useEffect(() => { api<AskEntry[]>('ask').then(setLog, () => setLog([])); }, []);
  if (!log) return null;
  return (
    <div className="flex h-[calc(100dvh-49px)] flex-col md:h-dvh">
      <div className="flex items-center justify-between px-5 pt-5 sm:px-8">
        <h1 className="font-serif text-lg font-medium">Ask Maeve</h1>
        {log.length > 0 && <ConfirmDelete label="Clear chat" confirmLabel="Clear chat?" onConfirm={async () => { await api('ask', { method: 'DELETE' }); setLog([]); }} />}
      </div>
      <ChatThread
        className="flex-1"
        messages={log}
        onSend={async (question) => { const e = await api<AskEntry>('ask', { method: 'POST', body: { question } }); setLog((l) => [...(l ?? []), e]); }}
        greeting="What would you like to know?"
        suggestions={['What did I commit to this week?', 'Summarize my last meeting', 'List open action items by owner', 'What decisions have we made so far?']}
        placeholder="Ask about any of your meetings…"
        hint="Maeve reads every meeting's notes, action items and documents"
      />
    </div>
  );
}
