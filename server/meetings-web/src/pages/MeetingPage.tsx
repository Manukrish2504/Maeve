import * as React from 'react';
import { ArrowLeft, Download, ExternalLink, FileText, LogOut, Pencil, RotateCw, Sparkles } from 'lucide-react';
import { api, navigate, refresh, useMeeting, type Meeting } from '@/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Transcript, type TranscriptSegment } from '@/components/ui/transcript';
import { ChatThread } from '@/components/ChatThread';
import { DocumentsPanel } from '@/components/Documents';
import { ConfirmDelete, Empty, Link, People, Status } from '@/components/common';
import { deleteMeeting } from '@/pages/MeetingsPage';
import { cn } from '@/lib/utils';
import { download, duration, failed, fmtDate, notesOf, platform, speakers, titleOf } from '@/lib/format';

const patch = async (id: string, body: object) => { await api(`meetings/${id}`, { method: 'PATCH', body }); await refresh(); };

function Title({ m }: { m: Meeting }) {
  const [editing, setEditing] = React.useState(false);
  const [value, setValue] = React.useState('');
  if (editing) {
    return (
      <input autoFocus value={value} onChange={(e) => setValue(e.target.value)}
        onBlur={() => { setEditing(false); if (value.trim() !== titleOf(m)) patch(m.id, { title: value }); }}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setEditing(false); }}
        className="w-full rounded-md bg-transparent font-serif text-3xl font-medium tracking-tight outline-none ring-2 ring-ring/40" />
    );
  }
  return (
    <button type="button" onClick={() => { setValue(titleOf(m)); setEditing(true); }} title="Rename"
      className="group flex items-center gap-2 text-left font-serif text-3xl font-medium tracking-tight">
      {titleOf(m)}<Pencil className="size-4 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
    </button>
  );
}

function ActionList({ m }: { m: Meeting }) {
  const items = notesOf(m)?.action_items ?? [];
  if (!items.length) return <p className="text-sm text-muted-foreground">No action items yet.</p>;
  return (
    <ul className="flex flex-col gap-1">
      {items.map((a) => {
        const done = !!m.done?.[a.task];
        return (
          <li key={a.task}>
            <label className="flex cursor-pointer items-start gap-3 rounded-lg p-2 -mx-2 hover:bg-muted">
              <input type="checkbox" checked={done} onChange={() => patch(m.id, { done: { [a.task]: !done } })}
                className="mt-0.5 size-4 shrink-0 accent-[var(--clay)]" />
              <span className="flex-1 text-sm">
                <span className={cn(done && 'text-muted-foreground line-through')}>{a.task}</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">{a.owner}</span>
              </span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}

function SummaryTab({ m }: { m: Meeting }) {
  const n = notesOf(m);
  if (!n) {
    return (
      <Empty icon={<Sparkles />} title={m.status === 'ended' ? 'No notes for this meeting' : 'Listening…'}>
        {failed(m) ? `Maeve didn't make it into this call, so there's nothing to summarize. ${m.error ?? ''}`
          : m.status === 'ended' ? 'Nothing was said while Maeve was in the call.'
            : 'Maeve refreshes the summary, key points and action items about every 45 seconds while people talk.'}
      </Empty>
    );
  }
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
      <div className="flex flex-col gap-4">
        <Card className="rounded-xl">
          <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
            <CardTitle className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{m.recap ? 'Recap' : 'Summary so far'}</CardTitle>
            {m.recap && <ConfirmDelete label="Delete recap" onConfirm={() => patch(m.id, { recap: null })} />}
          </CardHeader>
          <CardContent><p className="font-serif text-lg leading-relaxed">{n.summary}</p></CardContent>
        </Card>
        {!!n.notes.length && (
          <Card className="rounded-xl">
            <CardHeader className="pb-3"><CardTitle className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Key points</CardTitle></CardHeader>
            <CardContent>
              <ol className="flex list-decimal flex-col gap-2 pl-5 text-[0.9375rem] leading-relaxed marker:text-muted-foreground">
                {n.notes.map((x, i) => <li key={i}>{x}</li>)}
              </ol>
            </CardContent>
          </Card>
        )}
      </div>
      <Card className="h-fit rounded-xl">
        <CardHeader className="pb-3"><CardTitle className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Action items</CardTitle></CardHeader>
        <CardContent><ActionList m={m} /></CardContent>
      </Card>
    </div>
  );
}

function TranscriptTab({ m }: { m: Meeting }) {
  const segments = React.useMemo<TranscriptSegment[]>(() => [
    ...m.transcript.map((l, i) => ({ id: `t${i}`, role: 'user' as const, speaker: l.speaker, text: l.text, at: l.t - m.startedAt })),
    ...m.qa.map((x, i) => ({ id: `a${i}`, role: 'assistant' as const, speaker: 'Maeve', text: x.answer, at: x.t - m.startedAt })),
  ].sort((a, b) => a.at - b.at), [m]);
  const text = m.transcript.map((l) => `[${new Date(l.t - m.startedAt).toISOString().slice(14, 19)}] ${l.speaker}: ${l.text}`).join('\n');
  return (
    <Card className="flex h-[min(68vh,720px)] flex-col overflow-hidden rounded-xl">
      <div className="flex items-center justify-between border-b px-4 py-2">
        <span className="text-xs text-muted-foreground">{m.transcript.length} lines · from the call's live captions</span>
        {!!m.transcript.length && (
          <Button variant="ghost" size="sm" onClick={() => download(`${titleOf(m)} transcript.txt`, text)}><Download />Download</Button>
        )}
      </div>
      <Transcript
        segments={segments} layout="inline" follow={m.status !== 'ended'} userLabel="Speaker" assistantLabel="Maeve"
        label="Meeting transcript"
        empty={<p className="text-sm text-muted-foreground">{m.status === 'ended' ? 'No one spoke while Maeve was here.' : 'Waiting for someone to speak…'}</p>}
      />
    </Card>
  );
}

function AskTab({ m }: { m: Meeting }) {
  return (
    <Card className="flex h-[max(440px,calc(100dvh-300px))] flex-col overflow-hidden rounded-xl">
      <ChatThread
        className="flex-1"
        messages={m.qa.map((x, i) => ({
          id: String(i), question: x.question, answer: x.answer, t: x.t, asker: x.asker,
          docs: (x.docs ?? []).map((id) => m.docs.find((d) => d.id === id)).filter((d) => !!d).map((d) => ({ ...d, href: `/m/${m.id}?tab=documents&doc=${d.id}` })),
        }))}
        onSend={async (question) => { await api(`meetings/${m.id}/ask`, { method: 'POST', body: { question } }); await refresh(); }}
        greeting="What do you want to know about this meeting?"
        suggestions={['Summarize the key decisions', 'Make a spreadsheet of who owns what', 'Draft a follow-up email', 'What questions are still open?']}
        placeholder="Ask about this meeting…"
        hint="Maeve reads the transcript, notes and documents"
      />
    </Card>
  );
}

export function MeetingPage({ id, tab, doc }: { id: string; tab: string; doc?: string }) {
  const m = useMeeting(id);
  const [leaving, setLeaving] = React.useState(false);
  if (m === undefined) return null;
  if (m === null) {
    return (
      <div className="mx-auto w-full max-w-3xl px-5 py-16">
        <Empty icon={<FileText />} title="This meeting is gone"><Link to="/" className="text-clay underline">Back to meetings</Link></Empty>
      </div>
    );
  }
  const setTab = (t: string) => history.replaceState(null, '', `/m/${id}${t === 'summary' ? '' : `?tab=${t}`}`);

  return (
    <div className="mx-auto w-full max-w-6xl px-5 py-6 sm:px-8 sm:py-8">
      <Link to="/" className="mb-5 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" />Meetings</Link>

      <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <Title m={m} />
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
            <Status m={m} />
            <span>{platform(m.meetingUrl)}</span>
            <span>{fmtDate(m.startedAt)}</span>
            {duration(m) && <span>{duration(m)}</span>}
            <People names={speakers(m)} max={6} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {m.status !== 'ended' && (
            <Button size="sm" disabled={leaving} onClick={async () => { setLeaving(true); try { await api(`meetings/${id}/leave`, { method: 'POST' }); await refresh(); } finally { setLeaving(false); } }}>
              <LogOut />{leaving ? 'Writing recap…' : 'Share recap & leave'}
            </Button>
          )}
          {failed(m) && (
            <Button size="sm" onClick={async () => { const n = await api<Meeting>('meetings', { method: 'POST', body: { meetingUrl: m.meetingUrl } }); await refresh(); navigate(`/m/${n.id}`); }}>
              <RotateCw />Try again
            </Button>
          )}
          {failed(m) && /meet\.google/.test(m.meetingUrl) && (
            // Meet turns away anonymous guests from automated browsers: sign Maeve's meeting browser into a Google account once.
            <Button variant="outline" size="sm" onClick={() => api('meetings/login', { method: 'POST' }).catch((e) => console.error(e))}>Sign in to Google</Button>
          )}
          <Button variant="outline" size="sm" asChild><a href={m.meetingUrl} target="_blank" rel="noreferrer"><ExternalLink />Open call</a></Button>
          <ConfirmDelete label="Delete" confirmLabel="Delete meeting?" variant="outline" onConfirm={async () => { await deleteMeeting(id); navigate('/'); }} />
        </div>
      </header>

      <Tabs defaultValue={tab === 'document' ? 'documents' : ['summary', 'transcript', 'documents', 'ask'].includes(tab) ? tab : 'summary'} onValueChange={setTab}>
        <TabsList className="mb-4">
          <TabsTrigger value="summary">Summary</TabsTrigger>
          <TabsTrigger value="transcript">Transcript</TabsTrigger>
          <TabsTrigger value="documents" className="gap-1.5">Documents{!!m.docs.length && <span className="rounded-full bg-clay-soft px-1.5 text-xs text-clay">{m.docs.length}</span>}</TabsTrigger>
          <TabsTrigger value="ask">Ask Maeve</TabsTrigger>
        </TabsList>
        <TabsContent value="summary"><SummaryTab m={m} /></TabsContent>
        <TabsContent value="transcript"><TranscriptTab m={m} /></TabsContent>
        <TabsContent value="documents"><DocumentsPanel m={m} initial={doc} /></TabsContent>
        <TabsContent value="ask"><AskTab m={m} /></TabsContent>
      </Tabs>
    </div>
  );
}
