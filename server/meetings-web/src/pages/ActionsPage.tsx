import * as React from 'react';
import { ListChecks } from 'lucide-react';
import { api, refresh, useMeetings } from '@/api';
import { Card } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Empty, Link, PageHeader, Person } from '@/components/common';
import { cn } from '@/lib/utils';
import { fmtDate, notesOf, titleOf } from '@/lib/format';

export function ActionsPage() {
  const ms = useMeetings();
  const [show, setShow] = React.useState('open');
  if (!ms) return null;
  const groups = ms.map((m) => ({ m, items: (notesOf(m)?.action_items ?? []).map((a) => ({ ...a, done: !!m.done?.[a.task] })) })).filter((g) => g.items.length);
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  const done = groups.reduce((n, g) => n + g.items.filter((a) => a.done).length, 0);
  const visible = groups.map((g) => ({ ...g, items: g.items.filter((a) => show === 'all' || (show === 'done') === a.done) })).filter((g) => g.items.length);

  return (
    <div className="mx-auto w-full max-w-4xl px-5 py-8 sm:px-8 sm:py-10">
      <PageHeader title="Action items" subtitle={total ? `${total - done} open · ${done} done, across ${groups.length} meetings` : 'Follow-ups Maeve caught in your meetings.'}>
        <Tabs value={show} onValueChange={setShow}>
          <TabsList>
            <TabsTrigger value="open">Open</TabsTrigger>
            <TabsTrigger value="done">Done</TabsTrigger>
            <TabsTrigger value="all">All</TabsTrigger>
          </TabsList>
        </Tabs>
      </PageHeader>
      {visible.length ? (
        <div className="flex flex-col gap-4">
          {visible.map(({ m, items }) => (
            <Card key={m.id} className="rounded-xl">
              <Link to={`/m/${m.id}`} className="flex items-baseline justify-between gap-3 border-b px-5 py-3 hover:bg-muted/50">
                <span className="font-serif text-base font-medium">{titleOf(m)}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{fmtDate(m.startedAt)}</span>
              </Link>
              <ul className="divide-y">
                {items.map((a) => (
                  <li key={a.task}>
                    <label className="flex cursor-pointer items-center gap-3 px-5 py-3 hover:bg-muted/40">
                      <input type="checkbox" checked={a.done} className="size-4 shrink-0 accent-[var(--clay)]"
                        onChange={async () => { await api(`meetings/${m.id}`, { method: 'PATCH', body: { done: { [a.task]: !a.done } } }); await refresh(); }} />
                      <span className={cn('flex-1 text-sm', a.done && 'text-muted-foreground line-through')}>{a.task}</span>
                      <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                        <Person name={a.owner} className="size-6 ring-0" />
                        <span className="hidden sm:inline">{a.owner}</span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      ) : (
        <Empty icon={<ListChecks />} title={total ? (show === 'open' ? 'All caught up' : 'Nothing here') : 'No action items yet'}>
          {total ? 'Every follow-up in this view is handled.' : 'When someone commits to something in a call, Maeve adds it here with an owner.'}
        </Empty>
      )}
    </div>
  );
}
