import * as React from 'react';
import { Plus, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { square } from '@/lib/sheet';

/** Read-only table: header row first. */
export function SheetTable({ rows, className }: { rows: string[][]; className?: string }) {
  const [head = [], ...body] = square(rows);
  if (!rows.length) return <p className="text-sm text-muted-foreground">Empty spreadsheet.</p>;
  return (
    <div className={cn('overflow-x-auto rounded-lg border', className)}>
      <table className="w-full border-collapse text-sm">
        <thead className="bg-muted">
          <tr>{head.map((c, i) => <th key={i} className="border-b px-3 py-2 text-left font-semibold whitespace-nowrap">{c}</th>)}</tr>
        </thead>
        <tbody>
          {body.map((r, i) => (
            <tr key={i} className="even:bg-muted/40">
              {r.map((c, j) => <td key={j} className="border-t px-3 py-2 align-top">{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Editable grid. Calls onChange with the full rows on every edit. */
export function SheetEditor({ rows, onChange }: { rows: string[][]; onChange: (rows: string[][]) => void }) {
  const grid = square(rows.length ? rows : [['']]);
  const set = (i: number, j: number, v: string) => onChange(grid.map((r, a) => (a === i ? r.map((c, b) => (b === j ? v : c)) : r)));
  const btn = 'inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground [&_svg]:size-3.5';
  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full border-collapse text-sm">
          <tbody>
            {grid.map((r, i) => (
              <tr key={i} className={cn('group', i === 0 && 'bg-muted font-semibold')}>
                {r.map((c, j) => (
                  <td key={j} className="min-w-32 border p-0">
                    <input value={c} onChange={(e) => set(i, j, e.target.value)} aria-label={`Row ${i + 1}, column ${j + 1}`}
                      className="w-full bg-transparent px-3 py-2 outline-none focus:bg-clay-soft/60" />
                  </td>
                ))}
                <td className="w-8 border-0 p-0 text-center">
                  {grid.length > 1 && (
                    <button type="button" aria-label={`Delete row ${i + 1}`} onClick={() => onChange(grid.filter((_, a) => a !== i))}
                      className="invisible rounded p-1 text-muted-foreground hover:text-destructive group-hover:visible"><X className="size-3.5" /></button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex gap-1">
        <button type="button" className={btn} onClick={() => onChange([...grid, grid[0].map(() => '')])}><Plus />Row</button>
        <button type="button" className={btn} onClick={() => onChange(grid.map((r, i) => [...r, i === 0 ? `Column ${r.length + 1}` : '']))}><Plus />Column</button>
        {grid[0].length > 1 && <button type="button" className={btn} onClick={() => onChange(grid.map((r) => r.slice(0, -1)))}><X />Last column</button>}
      </div>
    </div>
  );
}
