import * as React from 'react';
import { Download, FileSpreadsheet, FileText, Loader2, Plus, StickyNote } from 'lucide-react';
import { api, refresh, type Doc, type Meeting } from '@/api';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ConfirmDelete, Empty, Markdown } from '@/components/common';
import { SheetEditor, SheetTable } from '@/components/Sheet';
import { cn } from '@/lib/utils';
import { ago } from '@/lib/format';

const BoardCanvas = React.lazy(() => import('@/components/Board'));
export const KIND_LABEL = { doc: 'Document', sheet: 'Spreadsheet', board: 'Whiteboard' } as const;

export const DocIcon = ({ kind, className }: { kind: Doc['kind']; className?: string }) =>
  kind === 'sheet' ? <FileSpreadsheet className={className} /> : kind === 'board' ? <StickyNote className={className} /> : <FileText className={className} />;

const LABEL: Record<string, string> = { pdf: 'PDF', xlsx: 'Excel', csv: 'CSV', md: 'Markdown', png: 'PNG', svg: 'SVG' };
export const formatsOf = (d: Doc) => ({ sheet: ['xlsx', 'csv', 'pdf', 'md'], board: ['png', 'svg', 'pdf'], doc: ['pdf', 'md'] })[d.kind];

export const BoardLoading = () => <div className="grid h-full place-items-center text-muted-foreground"><Loader2 className="size-5 animate-spin" /></div>;
function Exports({ m, d }: { m: Meeting; d: Doc }) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      {formatsOf(d).map((f) => (
        <Button key={f} variant="outline" size="sm" className="h-8 px-2.5" asChild>
          <a href={`/api/meetings/${m.id}/docs/${d.id}/export?format=${f}&name=${encodeURIComponent(d.title)}`} download><Download />{LABEL[f]}</a>
        </Button>
      ))}
    </div>
  );
}

function Editor({ m, d }: { m: Meeting; d: Doc }) {
  const [mode, setMode] = React.useState<'preview' | 'edit'>('preview');
  const [title, setTitle] = React.useState(d.title);
  const [markdown, setMarkdown] = React.useState(d.markdown);
  const [rows, setRows] = React.useState(d.rows);
  const [state, setState] = React.useState<'' | 'saving' | 'saved'>('');
  const timer = React.useRef<number>(undefined);
  // Follow Maeve's edits while you're not typing.
  React.useEffect(() => { if (state !== 'saving') { setTitle(d.title); setMarkdown(d.markdown); setRows(d.rows); } }, [d.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = (body: Partial<Pick<Doc, 'title' | 'markdown' | 'rows' | 'board'>> | { board: { elements: unknown[] } }) => {
    setState('saving'); clearTimeout(timer.current);
    timer.current = window.setTimeout(async () => { await api(`meetings/${m.id}/docs/${d.id}`, { method: 'PUT', body }); await refresh(); setState('saved'); }, 500);
  };

  return (
    <Card className="min-w-0 overflow-hidden rounded-xl">
      <div className="flex flex-col gap-3 border-b px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <DocIcon kind={d.kind} className="size-4 text-clay" />
          <input value={title} aria-label="Title" onChange={(e) => { setTitle(e.target.value); save({ title: e.target.value }); }}
            className="min-w-0 flex-1 bg-transparent font-serif text-xl font-medium outline-none" />
          <ConfirmDelete iconOnly label={d.kind === 'sheet' ? 'Delete spreadsheet' : 'Delete document'}
            onConfirm={async () => { await api(`meetings/${m.id}/docs/${d.id}`, { method: 'DELETE' }); await refresh(); }} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {d.kind !== 'board' && <div className="inline-flex rounded-lg bg-muted p-0.5 text-sm">
            {(['preview', 'edit'] as const).map((x) => (
              <button key={x} onClick={() => setMode(x)} className={cn('rounded-md px-3 py-1 capitalize transition-colors', mode === x ? 'bg-card shadow-sm' : 'text-muted-foreground hover:text-foreground')}>{x}</button>
            ))}
          </div>}
          <span className="text-xs text-muted-foreground">{state === 'saving' ? 'Saving…' : state === 'saved' ? 'Saved' : `Updated ${ago(d.updatedAt)}`}</span>
          <div className="ml-auto flex flex-wrap items-center gap-1">
            <Exports m={m} d={d} />
          </div>
        </div>
      </div>
      {d.kind === 'board' ? (
        // Remount when Maeve redraws the board (elements reset), not while you draw.
        <div className="h-[70vh] min-h-[480px]">
          <React.Suspense fallback={<BoardLoading />}>
            <BoardCanvas key={d.board.elements ? d.id : `${d.id}-${d.updatedAt}`} board={d.board} editable onSave={(elements) => save({ board: { elements } })} />
          </React.Suspense>
        </div>
      ) : <div className="px-5 py-5 sm:px-8">
        {d.kind === 'sheet' ? (
          mode === 'edit' ? <SheetEditor rows={rows} onChange={(r) => { setRows(r); save({ rows: r }); }} /> : <SheetTable rows={rows} />
        ) : mode === 'edit' ? (
          <textarea value={markdown} onChange={(e) => { setMarkdown(e.target.value); save({ markdown: e.target.value }); }} spellCheck
            placeholder="Write in markdown, or ask Maeve to draft something." aria-label="Document text"
            className="block min-h-[55vh] w-full resize-y bg-transparent font-mono text-sm leading-relaxed outline-none" />
        ) : markdown.trim() ? (
          <Markdown className="mx-auto max-w-3xl">{markdown}</Markdown>
        ) : (
          <p className="text-sm text-muted-foreground">Empty. Switch to Edit to write.</p>
        )}
      </div>}
    </Card>
  );
}

/** Every document and spreadsheet in a meeting: list on the left, the open one on the right. */
export function DocumentsPanel({ m, initial }: { m: Meeting; initial?: string }) {
  const [sel, setSel] = React.useState(initial);
  const docs = [...m.docs].sort((a, b) => b.updatedAt - a.updatedAt);
  const current = docs.find((d) => d.id === sel) ?? docs[0];
  const create = async (kind: Doc['kind']) => {
    const d = await api<Doc>(`meetings/${m.id}/docs`, { method: 'POST', body: { kind } });
    await refresh(); setSel(d.id);
  };
  const newButtons = (
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" size="sm" onClick={() => create('doc')}><Plus />Document</Button>
      <Button variant="outline" size="sm" onClick={() => create('sheet')}><Plus />Spreadsheet</Button>
      <Button variant="outline" size="sm" onClick={() => create('board')}><Plus />Whiteboard</Button>
    </div>
  );
  if (!docs.length) {
    return (
      <Empty icon={<FileText />} title="No documents yet">
        <p>In the call, say “Maeve, draft a project plan”, “Maeve, make a spreadsheet of the tasks” or “Maeve, put our ideas on a whiteboard”. They show up here.</p>
        <div className="mt-4 flex justify-center">{newButtons}</div>
      </Empty>
    );
  }
  return (
    <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
      <div className="flex flex-col gap-3">
        <nav className="flex flex-col gap-1" aria-label="Documents">
          {docs.map((d) => (
            <button key={d.id} onClick={() => setSel(d.id)}
              className={cn('flex items-start gap-2.5 rounded-lg px-3 py-2 text-left transition-colors', current?.id === d.id ? 'bg-card shadow-sm ring-1 ring-border' : 'hover:bg-muted')}>
              <DocIcon kind={d.kind} className="mt-0.5 size-4 shrink-0 text-clay" />
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">{d.title}</span>
                <span className="block text-xs text-muted-foreground">{KIND_LABEL[d.kind]} · {ago(d.updatedAt)}</span>
              </span>
            </button>
          ))}
        </nav>
        {newButtons}
      </div>
      {current && <Editor key={current.id} m={m} d={current} />}
    </div>
  );
}
