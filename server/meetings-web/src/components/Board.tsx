// Whiteboards, drawn with Excalidraw (MIT). Lazy-loaded: the editor is a few MB.
import * as React from 'react';
import { Excalidraw, convertToExcalidrawElements, exportToSvg } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import type { Board, BoardNode } from '@/api';

type Elements = ReturnType<typeof convertToExcalidrawElements>;

const PALETTE: Record<string, [fill: string, stroke: string]> = {
  yellow: ['#fff3bf', '#e8b400'], pink: ['#ffdeeb', '#d6336c'], blue: ['#d0ebff', '#1c7ed6'], green: ['#d3f9d8', '#2f9e44'],
  orange: ['#ffe8cc', '#e8590c'], purple: ['#e5dbff', '#7048e8'], gray: ['#f1f3f5', '#868e96'], white: ['#ffffff', '#495057'],
};
// Helvetica (2) is a system font, so text is measured correctly before Excalidraw's own fonts load.
const FONT = 2;
const inside = (n: BoardNode, f: BoardNode) => {
  const cx = n.x + n.width / 2, cy = n.y + n.height / 2;
  return cx > f.x && cx < f.x + f.width && cy > f.y && cy < f.y + f.height;
};

/** Maeve's nodes + edges as an Excalidraw scene: stickies, shapes, frames and bound arrows. */
export function boardElements(b: Board): Elements {
  if (b.elements) return b.elements as Elements;
  const frames = b.nodes.filter((n) => n.kind === 'frame');
  const byId = new Map(b.nodes.map((n) => [n.id, n]));
  // Arrows run edge to edge along the main direction, not centre to centre through the boxes.
  const ends = (a: BoardNode, b: BoardNode) => {
    const [ax, ay, bx, by] = [a.x + a.width / 2, a.y + a.height / 2, b.x + b.width / 2, b.y + b.height / 2];
    const g = 6;
    return Math.abs(bx - ax) >= Math.abs(by - ay)
      ? (bx > ax ? [a.x + a.width + g, ay, b.x - g, by] : [a.x - g, ay, b.x + b.width + g, by])
      : (by > ay ? [ax, a.y + a.height + g, bx, b.y - g] : [ax, a.y - g, bx, b.y + b.height + g]);
  };
  const skeleton = [
    ...b.nodes.filter((n) => n.kind !== 'frame').map((n) => {
      const [fill, stroke] = PALETTE[n.color] ?? PALETTE.white;
      const customData = { kind: n.kind, color: n.color };
      if (n.kind === 'text') return { type: 'text' as const, id: n.id, x: n.x, y: n.y, text: n.text, fontSize: 28, fontFamily: FONT, strokeColor: '#1e1e1e', customData };
      return {
        type: n.kind === 'sticky' ? ('rectangle' as const) : n.kind, id: n.id, x: n.x, y: n.y, width: n.width, height: n.height,
        backgroundColor: fill, strokeColor: n.kind === 'sticky' ? fill : stroke, fillStyle: 'solid' as const, strokeWidth: 1, roughness: n.kind === 'sticky' ? 0 : 1,
        roundness: { type: 3 as const }, customData, label: n.text ? { text: n.text, fontSize: n.kind === 'sticky' ? 17 : 19, fontFamily: FONT, strokeColor: '#1e1e1e' } : undefined,
      };
    }),
    ...b.edges.filter((e) => byId.has(e.from) && byId.has(e.to)).map((e) => {
      const [x1, y1, x2, y2] = ends(byId.get(e.from)!, byId.get(e.to)!);
      return { type: 'arrow' as const, x: x1, y: y1, width: x2 - x1, height: y2 - y1, strokeColor: '#495057', roughness: 0, start: { id: e.from }, end: { id: e.to }, label: e.label ? { text: e.label, fontSize: 15, fontFamily: FONT } : undefined };
    }),
    ...frames.map((f) => ({ type: 'frame' as const, id: f.id, x: f.x, y: f.y, width: f.width, height: f.height, name: f.text,
      children: b.nodes.filter((n) => n.kind !== 'frame' && inside(n, f)).map((n) => n.id) })),
  ];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return convertToExcalidrawElements(skeleton as any, { regenerateIds: false });
}

const dark = () => document.documentElement.classList.contains('dark');
const signature = (els: readonly { id: string; version: number }[]) => els.map((e) => `${e.id}:${e.version}`).join(',');

/** The whiteboard canvas. Editable in the dashboard (saves as you draw), view-only on shared links. */
export default function BoardCanvas({ board, editable, onSave }: { board: Board; editable: boolean; onSave?: (elements: unknown[]) => void }) {
  const elements = React.useMemo(() => boardElements(board), [board]);
  const last = React.useRef<string | null>(null);
  const timer = React.useRef<number>(undefined);
  return (
    <div className="h-full w-full">
      <Excalidraw
        // Open fitted to the whole board.
        excalidrawAPI={(api) => setTimeout(() => api.scrollToContent(undefined, { fitToContent: true, animate: false }), 60)}
        initialData={{ elements, appState: { viewBackgroundColor: dark() ? '#161618' : '#ffffff' }, scrollToContent: true }}
        viewModeEnabled={!editable}
        theme={dark() ? 'dark' : 'light'}
        UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, export: false, saveAsImage: editable } }}
        onChange={(els) => {
          if (!editable || !onSave) return;
          const sig = signature(els);
          if (last.current === null) { last.current = sig; return; } // first render is not an edit
          if (sig === last.current) return;
          last.current = sig;
          clearTimeout(timer.current);
          timer.current = window.setTimeout(() => onSave(JSON.parse(JSON.stringify(els))), 800);
        }}
      />
    </div>
  );
}

/** Static SVG of the board, for printing and image export. Marks itself ready when drawn. */
export function BoardSvg({ board }: { board: Board }) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    let live = true;
    exportToSvg({ elements: boardElements(board), appState: { exportBackground: true, viewBackgroundColor: '#ffffff' }, files: null, exportPadding: 24 })
      .then((svg: SVGSVGElement) => {
        if (!live || !ref.current) return;
        svg.removeAttribute('width'); svg.style.width = '100%'; svg.style.height = 'auto';
        ref.current.replaceChildren(svg);
        ref.current.setAttribute('data-doc-ready', '');
      });
    return () => { live = false; };
  }, [board]);
  return <div ref={ref} data-board-svg="" className="w-full" />;
}
