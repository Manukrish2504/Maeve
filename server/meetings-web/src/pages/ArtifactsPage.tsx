import * as React from 'react';
import { Sparkles } from 'lucide-react';
import { api, refresh, useMeetings, type Doc, type Meeting } from '@/api';
import { Card, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ConfirmDelete, Empty, Link, PageHeader } from '@/components/common';
import { DocIcon } from '@/components/Documents';
import { ago, fmtDate, plain, titleOf } from '@/lib/format';

type Artifact = { key: string; kind: Doc['kind'] | 'recap'; m: Meeting; doc?: Doc; title: string; preview: string; t: number };

const artifactsOf = (ms: Meeting[]): Artifact[] => ms.flatMap((m) => [
  ...m.docs.map((d) => ({
    key: d.id, kind: d.kind, m, doc: d, title: d.title, t: d.updatedAt,
    preview: d.kind === 'sheet' ? `${Math.max(0, d.rows.length - 1)} rows · ${(d.rows[0] ?? []).join(', ')}`
      : d.kind === 'board' ? d.board.nodes.map((n) => n.text).filter(Boolean).join(' · ') || 'Whiteboard'
        : plain(d.markdown),
  })),
  ...(m.recap ? [{ key: `${m.id}-recap`, kind: 'recap' as const, m, title: `Recap: ${titleOf(m)}`, preview: m.recap.summary, t: m.endedAt ?? m.startedAt }] : []),
]).sort((a, b) => b.t - a.t);

const KIND = { doc: 'Document', sheet: 'Spreadsheet', board: 'Whiteboard', recap: 'Recap' };

function ArtifactCard({ a }: { a: Artifact }) {
  const items = a.kind === 'recap' ? a.m.recap!.action_items.length : 0;
  const to = a.doc ? `/m/${a.m.id}?tab=documents&doc=${a.doc.id}` : `/m/${a.m.id}`;
  return (
    <Link to={to} className="group block focus-visible:outline-none">
      <Card className="flex h-full flex-col rounded-xl transition-all duration-200 group-hover:-translate-y-0.5 group-hover:shadow-md group-focus-visible:ring-2 group-focus-visible:ring-ring">
        <CardHeader className="gap-2 pb-4">
          <div className="flex items-center gap-2.5">
            <span className="grid size-8 place-items-center rounded-lg bg-clay-soft text-clay">
              {a.kind === 'recap' ? <Sparkles className="size-4" /> : <DocIcon kind={a.kind} className="size-4" />}
            </span>
            <span className="text-xs font-medium text-muted-foreground">{KIND[a.kind]}</span>
          </div>
          <CardTitle className="font-serif text-lg font-medium leading-snug">{a.title}</CardTitle>
          <CardDescription className="line-clamp-4 leading-relaxed">{a.preview || 'Empty'}</CardDescription>
        </CardHeader>
        <CardFooter className="mt-auto justify-between gap-1 border-t px-6 py-2 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1 truncate">{titleOf(a.m)} · {a.doc ? `edited ${ago(a.t)}` : fmtDate(a.t)}{items ? ` · ${items} action items` : ''}</span>
          <ConfirmDelete iconOnly label={`Delete ${KIND[a.kind].toLowerCase()}`}
            onConfirm={async () => {
              if (a.doc) await api(`meetings/${a.m.id}/docs/${a.doc.id}`, { method: 'DELETE' });
              else await api(`meetings/${a.m.id}`, { method: 'PATCH', body: { recap: null } });
              await refresh();
            }} />
        </CardFooter>
      </Card>
    </Link>
  );
}

export function ArtifactsPage() {
  const ms = useMeetings();
  const [kind, setKind] = React.useState('all');
  if (!ms) return null;
  const all = artifactsOf(ms);
  const shown = all.filter((a) => kind === 'all' || a.kind === kind);
  return (
    <div className="mx-auto w-full max-w-6xl px-5 py-8 sm:px-8 sm:py-10">
      <PageHeader title="Artifacts" subtitle="Documents, spreadsheets, whiteboards and recaps Maeve made in your meetings.">
        <Tabs value={kind} onValueChange={setKind}>
          <TabsList>
            <TabsTrigger value="all">All</TabsTrigger>
            <TabsTrigger value="doc">Documents</TabsTrigger>
            <TabsTrigger value="sheet">Spreadsheets</TabsTrigger>
            <TabsTrigger value="board">Whiteboards</TabsTrigger>
            <TabsTrigger value="recap">Recaps</TabsTrigger>
          </TabsList>
        </Tabs>
      </PageHeader>
      {shown.length ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{shown.map((a) => <ArtifactCard key={a.key} a={a} />)}</div>
      ) : (
        <Empty icon={<Sparkles />} title={all.length ? 'Nothing here' : 'No artifacts yet'}>
          In a call, say “Maeve, draft a project plan” or “Maeve, make a spreadsheet of the tasks”. They show up here, and recaps appear when a meeting ends.
        </Empty>
      )}
    </div>
  );
}
