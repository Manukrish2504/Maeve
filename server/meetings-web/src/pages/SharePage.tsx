import * as React from 'react';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Markdown, MaeveLogo } from '@/components/common';
import { BoardLoading, DocIcon, KIND_LABEL } from '@/components/Documents';
import { BASE, type Board } from '@/api';

const BoardCanvas = React.lazy(() => import('@/components/Board'));
const BoardSvg = React.lazy(() => import('@/components/Board').then((m) => ({ default: m.BoardSvg })));
import { SheetTable } from '@/components/Sheet';
import { ago } from '@/lib/format';
import { cn } from '@/lib/utils';

type Shared = { title: string; kind: 'doc' | 'sheet' | 'board'; markdown: string; rows: string[][]; board: Board; updatedAt: number; formats: string[] };
const LABEL: Record<string, string> = { pdf: 'PDF', xlsx: 'Excel', csv: 'CSV', md: 'Markdown', png: 'PNG', svg: 'SVG' };

/** What meeting participants see when they open a document link. Read-only, refreshes while Maeve edits. */
export function SharePage({ token, print }: { token: string; print: boolean }) {
  const [d, setD] = React.useState<Shared | null>(null);
  const [error, setError] = React.useState('');
  React.useEffect(() => {
    const load = () => fetch(`${BASE}/share-api/${token}`).then(async (r) => {
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      setD(j); setError('');
    }).catch((e) => setError(e.message || "Couldn't load this document."));
    load();
    if (print) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [token, print]);
  React.useEffect(() => { if (d) document.title = d.title; }, [d?.title]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error && !d) return <div className="grid min-h-dvh place-items-center p-6 text-center text-muted-foreground">{error}</div>;
  if (!d) return null;
  return (
    // Boards mark themselves ready once their SVG is drawn (exports wait for it).
    <div className={print ? 'bg-white text-black' : 'min-h-dvh'} data-doc-ready={d.kind === 'board' ? undefined : ''}>
      {!print && (
        <header className="sticky top-0 z-10 border-b bg-background/90 backdrop-blur">
          <div className={cn('mx-auto flex flex-wrap items-center gap-3 px-5 py-3', d.kind === 'board' ? 'max-w-7xl' : 'max-w-4xl')}>
            <MaeveLogo className="size-5" />
            <span className="text-sm text-muted-foreground">Shared by Maeve from a meeting</span>
            <div className="ml-auto flex flex-wrap gap-1.5">
              {d.formats.map((f) => (
                <Button key={f} variant="outline" size="sm" className="h-8 px-2.5" asChild>
                  <a href={`${BASE}/share-api/${token}/export?format=${f}`} download><Download />{LABEL[f]}</a>
                </Button>
              ))}
            </div>
          </div>
        </header>
      )}
      <main className={print ? 'px-2' : cn('mx-auto px-5 py-10', d.kind === 'board' ? 'max-w-7xl' : 'max-w-4xl')}>
        <div className="mb-6 flex items-center gap-2 text-sm text-muted-foreground print:hidden">
          <DocIcon kind={d.kind} className="size-4 text-clay" />{KIND_LABEL[d.kind]} · updated {ago(d.updatedAt)}
        </div>
        {d.kind === 'board' ? (
          <>
            <h1 className="mb-6 font-serif text-3xl font-medium tracking-tight">{d.title}</h1>
            <React.Suspense fallback={<BoardLoading />}>
              {print ? <BoardSvg board={d.board} /> : (
                <div className="h-[75vh] overflow-hidden rounded-xl border">
                  <BoardCanvas key={d.updatedAt} board={d.board} editable={false} />
                </div>
              )}
            </React.Suspense>
          </>
        ) : d.kind === 'sheet' ? (
          <>
            <h1 className="mb-6 font-serif text-3xl font-medium tracking-tight">{d.title}</h1>
            <SheetTable rows={d.rows} />
          </>
        ) : (
          <Markdown>{/^#\s/m.test(d.markdown) ? d.markdown : `# ${d.title}\n\n${d.markdown}`}</Markdown>
        )}
      </main>
    </div>
  );
}
