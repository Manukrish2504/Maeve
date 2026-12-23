import * as React from 'react';
import { FileText, ListChecks, MessageCircle, Search, Video } from 'lucide-react';
import { api, refresh, useMeetings, type Meeting } from '@/api';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { ConfirmDelete, Empty, Link, PageHeader, People, Status } from '@/components/common';
import { cn } from '@/lib/utils';
import { duration, failed, fmtDate, notesOf, platform, speakers, titleOf } from '@/lib/format';

export const deleteMeeting = async (id: string) => { await api(`meetings/${id}`, { method: 'DELETE' }); await refresh(); };

function MeetingCard({ m }: { m: Meeting }) {
  const n = notesOf(m);
  const items = n?.action_items.length ?? 0;
  return (
    <Link to={`/m/${m.id}`} className="group block focus-visible:outline-none">
      <Card className={cn('relative flex h-full flex-col rounded-xl transition-all duration-200 group-hover:-translate-y-0.5 group-hover:shadow-md group-focus-visible:ring-2 group-focus-visible:ring-ring',
        m.status === 'live' && 'border-clay/50')}>
        <CardHeader className="gap-1 pb-3">
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5"><Video className="size-3.5" />{platform(m.meetingUrl)} · {fmtDate(m.startedAt)}</span>
            <Status m={m} />
          </div>
          <CardTitle className="pr-6 font-serif text-lg font-medium leading-snug">{titleOf(m)}</CardTitle>
          <CardDescription className="line-clamp-2">
            {failed(m) ? "Maeve couldn't get into this call. Open it to try again."
              : n?.summary ?? (m.status === 'ended' ? 'Nothing was said while Maeve was here.' : 'Notes appear here as people talk.')}
          </CardDescription>
        </CardHeader>
        {!!n?.notes.length && (
          <CardContent className="pb-4 text-sm">
            <ol className="flex flex-col gap-1 text-foreground/85">
              {n.notes.slice(0, 3).map((x, i) => (
                <li key={i} className="flex gap-2"><span className="tabular-nums text-muted-foreground">{i + 1}.</span><span className="truncate">{x}</span></li>
              ))}
            </ol>
          </CardContent>
        )}
        <CardFooter className="mt-auto justify-between gap-3 border-t px-6 py-3">
          <People names={speakers(m)} />
          <div className="ml-auto flex items-center gap-3 text-xs text-muted-foreground [&_svg]:size-3.5">
            {duration(m) && <span>{duration(m)}</span>}
            {!!m.docs.length && <span className="flex items-center gap-1" title="Documents"><FileText />{m.docs.length}</span>}
            {!!items && <span className="flex items-center gap-1" title="Action items"><ListChecks />{items}</span>}
            {!!m.qa.length && <span className="flex items-center gap-1" title="Questions asked"><MessageCircle />{m.qa.length}</span>}
          </div>
        </CardFooter>
        <div className="absolute right-3 top-9 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
          <ConfirmDelete iconOnly onConfirm={() => deleteMeeting(m.id)} label="Delete meeting" />
        </div>
      </Card>
    </Link>
  );
}

export function MeetingsPage() {
  const ms = useMeetings();
  const [q, setQ] = React.useState('');
  if (!ms) return null;
  const match = (m: Meeting) => !q || [titleOf(m), notesOf(m)?.summary, ...speakers(m), ...m.docs.map((d) => d.title)].join(' ').toLowerCase().includes(q.toLowerCase());
  const live = ms.filter((m) => m.status !== 'ended' && match(m));
  const past = ms.filter((m) => m.status === 'ended' && match(m));

  return (
    <div className="mx-auto w-full max-w-6xl px-5 py-8 sm:px-8 sm:py-10">
      <PageHeader title="Meetings" subtitle="Maeve joins your calls, takes notes, answers questions and drafts docs.">
        {ms.length > 0 && (
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search meetings" className="h-9 w-56 bg-card pl-9" />
          </div>
        )}
      </PageHeader>

      {!ms.length && (
        <Empty icon={<Video />} title="No meetings yet">
          Paste a Google Meet, Zoom or Teams link in the sidebar. Maeve joins as a participant with her mascot on the video tile.
        </Empty>
      )}

      {live.length > 0 && (
        <section className="mb-10">
          <h2 className="mb-3 text-sm font-medium text-muted-foreground">Happening now</h2>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{live.map((m) => <MeetingCard key={m.id} m={m} />)}</div>
        </section>
      )}

      {past.length > 0 && (
        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-medium text-muted-foreground">Past meetings</h2>
            <ConfirmDelete label="Delete all" confirmLabel={`Delete ${past.length} meetings?`}
              onConfirm={async () => { await Promise.all(past.map((m) => api(`meetings/${m.id}`, { method: 'DELETE' }))); await refresh(); }} />
          </div>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{past.map((m) => <MeetingCard key={m.id} m={m} />)}</div>
        </section>
      )}

      {ms.length > 0 && !live.length && !past.length && <p className="text-sm text-muted-foreground">No meetings match “{q}”.</p>}
    </div>
  );
}
