import * as React from 'react';
import { ListChecks, Loader2, MessageCircle, Sparkles, Video, X } from 'lucide-react';
import { api, navigate, refresh, useMeetings, useRoute, type Meeting } from '@/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Link, MaeveLogo } from '@/components/common';
import { cn } from '@/lib/utils';
import { notesOf, titleOf } from '@/lib/format';

export function JoinForm({ onDone }: { onDone?: () => void }) {
  const [url, setUrl] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  return (
    <form className="flex flex-col gap-2" onSubmit={async (e) => {
      e.preventDefault(); setBusy(true); setError('');
      try {
        const m = await api<Meeting>('meetings', { method: 'POST', body: { meetingUrl: url.trim() } });
        setUrl(''); await refresh(); navigate(`/m/${m.id}`); onDone?.();
      } catch (err) {
        setError(/Unsupported|https/.test((err as Error).message) ? 'Use a Google Meet, Zoom or Teams link.' : "Couldn't start the bot. Try again.");
      } finally { setBusy(false); }
    }}>
      <Input value={url} onChange={(e) => setUrl(e.target.value)} required placeholder="Paste a meeting link" className="h-9 bg-card" />
      <Button type="submit" size="sm" disabled={busy} className="w-full">
        {busy ? <Loader2 className="animate-spin" /> : <MaeveLogo className="size-5" />}
        Add Maeve to call
      </Button>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </form>
  );
}

function NavItem({ to, icon, label, count, active }: { to: string; icon: React.ReactNode; label: string; count?: number; active: boolean }) {
  return (
    <Link to={to} className={cn('flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition-colors [&_svg]:size-4',
      active ? 'bg-card font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:bg-accent hover:text-foreground')}>
      {icon}<span className="flex-1">{label}</span>
      {!!count && <span className="text-xs tabular-nums text-muted-foreground">{count}</span>}
    </Link>
  );
}

export function Sidebar({ open, onClose }: { open: boolean; onClose: () => void }) {
  const route = useRoute();
  const ms = useMeetings() ?? [];
  const live = ms.filter((m) => m.status !== 'ended');
  const openItems = ms.reduce((n, m) => n + (notesOf(m)?.action_items.filter((a) => !m.done?.[a.task]).length ?? 0), 0);
  const artifacts = ms.reduce((n, m) => n + m.docs.length + (m.recap ? 1 : 0), 0);
  const path = route.split('?')[0];

  return (
    <>
      <div className={cn('fixed inset-0 z-30 bg-black/30 md:hidden', open ? 'block' : 'hidden')} onClick={onClose} />
      <aside className={cn(
        'fixed inset-y-0 left-0 z-40 flex w-72 flex-col gap-6 border-r bg-muted px-4 py-5 transition-transform md:sticky md:top-0 md:h-dvh md:w-64 md:translate-x-0',
        open ? 'translate-x-0' : '-translate-x-full',
      )} onClick={(e) => { if ((e.target as HTMLElement).closest('a')) onClose(); }}>
        <div className="flex items-center justify-between px-1">
          <Link to="/" className="flex items-center gap-2">
            <MaeveLogo className="size-5" />
            <span className="font-serif text-xl font-medium tracking-tight">Meetings</span>
          </Link>
          <button className="md:hidden" onClick={onClose} aria-label="Close menu"><X className="size-5" /></button>
        </div>

        <JoinForm onDone={onClose} />

        <nav className="flex flex-col gap-0.5">
          <NavItem to="/" icon={<Video />} label="Meetings" count={ms.length} active={path === '/' || path.startsWith('/m/')} />
          <NavItem to="/artifacts" icon={<Sparkles />} label="Artifacts" count={artifacts} active={path === '/artifacts'} />
          <NavItem to="/actions" icon={<ListChecks />} label="Action items" count={openItems} active={path === '/actions'} />
          <NavItem to="/ask" icon={<MessageCircle />} label="Ask Maeve" active={path === '/ask'} />
        </nav>

        {live.length > 0 && (
          <section className="flex flex-col gap-1">
            <h2 className="px-2.5 text-xs font-medium text-muted-foreground">In a call now</h2>
            {live.map((m) => (
              <Link key={m.id} to={`/m/${m.id}`} className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm hover:bg-accent">
                <span className="size-1.5 shrink-0 rounded-full bg-clay animate-[live-pulse_1.6s_ease-in-out_infinite]" />
                <span className="truncate">{titleOf(m)}</span>
              </Link>
            ))}
          </section>
        )}

        <section className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
          <h2 className="px-2.5 text-xs font-medium text-muted-foreground">Recent</h2>
          {ms.filter((m) => m.status === 'ended').slice(0, 12).map((m) => (
            <Link key={m.id} to={`/m/${m.id}`} className={cn('truncate rounded-lg px-2.5 py-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-foreground',
              path === `/m/${m.id}` && 'bg-accent text-foreground')}>
              {titleOf(m)}
            </Link>
          ))}
        </section>

        <p className="px-1 text-[11px] leading-snug text-muted-foreground">Works with Google Meet, Zoom and Teams. Tell everyone Maeve is taking notes before she joins.</p>
      </aside>
    </>
  );
}
