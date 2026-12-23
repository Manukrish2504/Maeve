import { useSyncExternalStore } from 'react';

export type Line = { speaker: string; text: string; t: number };
export type ActionItem = { owner: string; task: string };
export type Notes = { title?: string; summary: string; notes: string[]; action_items: ActionItem[] };
export type QA = { asker: string; question: string; answer: string; t: number; docs?: string[] };
export type BoardNode = { id: string; kind: 'sticky' | 'rectangle' | 'ellipse' | 'diamond' | 'text' | 'frame'; text: string; x: number; y: number; width: number; height: number; color: string };
export type Board = { nodes: BoardNode[]; edges: { from: string; to: string; label: string }[]; elements: unknown[] | null };
export type Doc = { id: string; token: string; url: string; kind: 'doc' | 'sheet' | 'board'; title: string; markdown: string; rows: string[][]; board: Board; createdAt: number; updatedAt: number };
export type Meeting = {
  id: string; meetingUrl: string; status: 'joining' | 'live' | 'ended';
  startedAt: number; endedAt?: number; title?: string; error?: string;
  transcript: Line[]; notes: Notes | null; recap: Notes | null;
  docs: Doc[]; qa: QA[]; done?: Record<string, boolean>;
};
export type AskEntry = { id: string; question: string; answer: string; t: number };

// Served by Maeve Core under /meetings/. The app's web view sets window.MAEVE_TOKEN before the page loads (MeetingsView.swift);
// every /api call carries it as the bearer header, like the native screens do.
export const BASE = '/meetings';
const token = (): string => (window as { MAEVE_TOKEN?: string }).MAEVE_TOKEN ?? '';
export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const r = await fetch('/api/' + path, {
    method: opts.method ?? 'GET',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token()}` },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message || j.error || r.statusText);
  return j as T;
}

// ---------- shared meetings store: one poll for the whole app ----------
// ponytail: polls the full list every 3s (it's a local server); move to a list SSE if it grows.
let meetings: Meeting[] | null = null;
const listeners = new Set<() => void>();
let timer: number | undefined;
export async function refresh() {
  try { meetings = await api<Meeting[]>('meetings'); listeners.forEach((l) => l()); } catch { /* keep last */ }
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  if (!timer) { refresh(); timer = window.setInterval(refresh, 3000); }
  return () => { listeners.delete(l); if (!listeners.size) { clearInterval(timer); timer = undefined; } };
};
export const useMeetings = () => useSyncExternalStore(subscribe, () => meetings);

/** One meeting, from the shared 3 s poll. */
export function useMeeting(id: string) {
  const list = useMeetings();
  return list === null ? undefined : (list.find((m) => m.id === id) ?? null); // undefined = still loading
}

// ---------- tiny router ----------
const routeListeners = new Set<() => void>();
const onPop = () => routeListeners.forEach((l) => l());
window.addEventListener('popstate', onPop);
// App routes are written without the /meetings prefix ("/", "/m/<id>", "/s/<token>"); the address bar carries it.
export const navigate = (to: string) => { history.pushState(null, '', BASE + to); onPop(); window.scrollTo(0, 0); };
export const useRoute = () => useSyncExternalStore((l) => { routeListeners.add(l); return () => routeListeners.delete(l); },
  () => (location.pathname.slice(BASE.length) || '/') + location.search);
